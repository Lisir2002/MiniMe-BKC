// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAgentInfer — 端侧模型沙箱推理 PoC（对标研究 R4，探索性）。
 *
 * 把"推理"当成又一个核外脚本放进 guest 沙箱，与 Agent 共用同一
 * 租约 / capability / 审计 / kill-switch 治理（对标 Google 把模型放在
 * 浏览器进程内、受 Chrome 策略管辖的路线差异点）。
 *
 * 止损线（写死在报告 §R4）：只做最小模型可行性验证——选一个小型结构化
 * 抽取/分类模型，不投入大模型。**本模块的 inferBackend 是可注入接口**：
 *   - dev/test：synthetic 后端（纯 JS 规则分类器，xpcshell 可充分回归）
 *   - 目标环境：guestBackend（复用 BKCSandboxScripts.runCollectorExtract /
 *     runAdShieldJudge 的 session.run 通道，在 guest 内执行）
 * 两者输出同一 {label, confidence, fields, latencyMs, backend} 契约，
 * 替换后端不改上层治理链路。
 *
 * 验收点：① PoC 端到端跑通 ② 推理全程审计（agent.infer*）③ kill-switch
 * 能同时终止 Agent 会话与模型会话（同一 onSessionEnd 钩子）。
 */

/** 带 rpcCode 的错误（分发层原样透传）。 */
function inferError(code, message) {
  const e = new Error(message);
  e.rpcCode = code;
  return e;
}

/** 默认 synthetic 后端：轻量关键词打分分类器（最小可行性验证用）。 */
export function syntheticInferBackend(opts = {}) {
  const rules = opts.rules ?? [
    { label: "greeting", weight: 1, words: ["你好", "您好", "hello", "hi", "嗨"] },
    { label: "complaint", weight: 1, words: ["投诉", "差评", "退款", "坏了", "complain", "refund", "broken"] },
    { label: "purchase", weight: 1, words: ["购买", "下单", "价格", "buy", "order", "price"] },
  ];
  return {
    id: "synthetic",
    infer(input) {
      const text = String(input?.text ?? "").toLowerCase();
      const scores = new Map();
      for (const r of rules) {
        let s = 0;
        for (const w of r.words) {
          if (text.includes(w.toLowerCase())) s += r.weight;
        }
        scores.set(r.label, s);
      }
      let best = "neutral", bestScore = 0;
      for (const [label, s] of scores) {
        if (s > bestScore) { best = label; bestScore = s; }
      }
      const total = [...scores.values()].reduce((a, b) => a + b, 0);
      return {
        label: best,
        confidence: total ? Number((bestScore / total).toFixed(4)) : 0,
        fields: {},
      };
    },
  };
}

/**
 * 创建推理运行时。
 *
 * @param {object} opts
 *   @param {object} [opts.backend] 推理后端，需 {id, infer(input)->object}
 *   @param {Function} [opts.audit] 审计回调 (event)=>void
 *   @param {AbortSignal} [opts.signal] 外部中止信号（guest 会话 kill）
 * @returns {object} runtime
 */
export function createInferRuntime(opts = {}) {
  const backend = opts.backend ?? syntheticInferBackend();
  const audit = opts.audit ?? null;
  const externalSignal = opts.signal ?? null;
  const emit = (event, detail) => {
    try { audit?.({ event, ts: Date.now(), ...detail }); } catch { /* 审计不影响主链路 */ }
  };

  const state = {
    active: 0,
    killed: 0,
    totalInferences: 0,
    sessions: new Map(), // sessionId -> {createdAt, aborted}
    backend: backend.id ?? "custom",
  };

  function assertLive() {
    if (externalSignal?.aborted) {
      throw inferError("E_INFER_KILLED", "inference runtime aborted by kill-switch");
    }
  }

  return {
    get status() {
      return { ...state, sessions: [...state.sessions.keys()] };
    },

    /** 绑定一个推理会话（由 Agent attach 触发；会话生命周期随 Agent）。 */
    openSession(sessionId) {
      assertLive();
      const id = String(sessionId ?? "");
      if (!id) throw inferError("E_INVALID", "sessionId required");
      state.sessions.set(id, { createdAt: Date.now(), aborted: false });
      emit("agent.infer-session", { session: id, backend: state.backend });
      return id;
    },

    /**
     * 执行一次推理。input: {text, fields?}；返回统一契约 + 审计。
     * 同步契约：dev synthetic 后端同步；guest 后端由宿主在准备阶段
     * 预先裁决后以同步事实注入（与 content 工具面同式），不在 act 路径
     * 触发异步 guest 执行。
     */
    infer(sessionId, input) {
      assertLive();
      const id = String(sessionId ?? "");
      const rec = state.sessions.get(id);
      if (!rec) throw inferError("E_NO_SESSION", `inference session ${id} not open`);
      if (rec.aborted) throw inferError("E_INFER_KILLED", `inference session ${id} aborted`);
      const text = String(input?.text ?? "");
      if (!text) throw inferError("E_INVALID", "input.text required");
      if (text.length > 64 * 1024) throw inferError("E_INVALID", "input.text exceeds 64KB");
      const started = Date.now();
      let result;
      try {
        result = backend.infer({ text, fields: input?.fields ?? null });
      } catch (e) {
        emit("agent.infer-error", { session: id, backend: state.backend,
          message: String(e?.message ?? e).slice(0, 160) });
        throw inferError("E_INFER_FAILED", String(e?.message ?? e));
      }
      const latencyMs = Date.now() - started;
      state.totalInferences++;
      const out = {
        label: String(result?.label ?? "neutral"),
        confidence: Number.isFinite(result?.confidence) ? result.confidence : 0,
        fields: result?.fields ?? {},
        latencyMs,
        backend: state.backend,
      };
      emit("agent.infer", { session: id, backend: state.backend,
        label: out.label, confidence: out.confidence, latencyMs });
      return out;
    },

    /**
     * kill-switch：终止单个推理会话（与 Agent revoke 同一 onSessionEnd 钩子调用）。
     */
    killSession(sessionId, reason = "kill-switch") {
      const id = String(sessionId ?? "");
      const rec = state.sessions.get(id);
      if (!rec || rec.aborted) return false;
      rec.aborted = true;
      state.active = Math.max(0, state.active - 1);
      state.killed++;
      emit("agent.infer-killed", { session: id, reason, backend: state.backend });
      return true;
    },

    /** 终止全部推理会话。 */
    killAll(reason = "kill-switch-all") {
      let n = 0;
      for (const id of [...state.sessions.keys()]) {
        if (this.killSession(id, reason)) n++;
      }
      return n;
    },

    /** 与 Agent plane 的 onSessionEnd 钩子对接：Agent 会话终止 → 模型会话同终止。 */
    wireToPlane(plane) {
      const origDetach = plane.detach.bind(plane);
      plane.detach = (sessionId, reason) => {
        const killed = this.killSession(sessionId, `agent-detach:${reason}`);
        const r = origDetach(sessionId, reason);
        if (killed) emit("agent.infer-kill-linked", { session: sessionId, reason });
        return r;
      };
      const origRevokeAll = plane.revokeAll.bind(plane);
      plane.revokeAll = reason => {
        this.killAll(`agent-revoke-all:${reason}`);
        return origRevokeAll(reason);
      };
      return plane;
    },
  };
}

/**
 * 把推理能力注册为 Agent 工具（capability "infer"，默认不给，与 eval 同策略）。
 * handler 复用工具注册表的统一 scope/capability/审计通道。
 */
export function installInferTools(registry, runtime) {
  const defs = [
    ["infer.classify", "infer", "在 guest 沙箱内用小型分类器对文本分类（结构化输出）", args => {
      const sid = String(args.session ?? "");
      return runtime.infer(sid, { text: String(args.text ?? "") });
    }],
    ["infer.extract", "infer", "在 guest 沙箱内从文本抽取结构化字段（JSON schema 约束）", args => {
      const sid = String(args.session ?? "");
      return runtime.infer(sid, {
        text: String(args.text ?? ""),
        fields: args.fields ?? null,
      });
    }],
  ];
  for (const [name, capability, description, handler] of defs) {
    registry.register(name, { name, capability, description, kind: "infer", handler });
  }
  return defs.map(d => d[0]);
}

// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAgentBiDi — WebDriver BiDi 最小适配层（对标研究 R5，探索性 PoC）。
 *
 * 目标：让一个现成 BiDi 客户端能连到我们的 Agent plane，尤其拿到
 * **a11y 快照**——这块恰好是 Chrome BiDi（chromium-bidi 翻译层）不支持、
 * 而我们原生就有的反向输出能力 [报告 §R5]。
 *
 * 止损线（写死在报告 §R5）：
 *   - 只做最小子集，不做全协议；**不做 CDP 兼容层**（红线）。
 *   - 传输仍复用我们的行分隔 JSON-RPC over loopback TCP（serveAgentPlane），
 *     BiDi 只作为"命令/事件语义"适配，不另起 WebSocket 传输栈。
 *
 * 映射（BiDi command → plane）：
 *   session.new            → plane.attach(token from capabilities)
 *   session.end            → plane.detach / revoke
 *   bkc.getA11ySnapshot    → session.rpc("snapshot")  ← 我们的扩展命令
 *   bkc.performAgentAction → session.rpc("act")
 *   script.evaluate        → session.rpc("eval")
 *   bkc.subscribe          → 订阅审计事件（BiDi event 风格）
 *
 * 本模块是纯逻辑（不持有 Gecko 服务、不碰 socket），便于 xpcshell 充分回归；
 * 传输层把一条 BiDi 消息交给 dispatch()，拿回 BiDi 风格响应。
 */

/** BiDi 风格错误（W3C BiDi error.code 用 kebab-case 字符串）。 */
function bidiError(code, message) {
  return { error: { code, message } };
}

/** 我们内部 rpcCode → BiDi error code。 */
function toBidiErrorCode(rpcCode) {
  const map = {
    E_AUTH: "invalid argument",
    E_DISABLED: "invalid argument",
    E_BUSY: "session not created",
    E_SCOPE: "invalid argument",
    E_CAP: "invalid argument",
    E_STALE_REF: "stale element reference",
    E_NO_TOOL: "unknown command",
    E_DETACHED: "session not created",
    E_INVALID: "invalid argument",
  };
  return map[rpcCode] ?? "unknown error";
}

/**
 * 创建 BiDi 适配器。
 *
 * @param {object} plane createAgentPlane 实例
 * @param {object} [opts]
 *   @param {Array<string>} [opts.defaultContexts] 令牌未指定时的默认 context
 *   @param {Array<string>} [opts.defaultCapabilities] 默认授予能力
 * @returns {object} adapter {dispatch, events, status}
 */
export function createBidiAdapter(plane, opts = {}) {
  const bidiSessions = new Map(); // bidiSessionId -> {agentSession, eventNames}
  const eventQueue = [];          // BiDi event 风格 {method, params}
  let seq = 0;

  const nextId = prefix => `${prefix}-${(++seq).toString(36)}`;

  return {
    /** 拉取并清空待投递的 BiDi 事件（传输层轮询推送给客户端）。 */
    drainEvents() {
      return eventQueue.splice(0, eventQueue.length);
    },

    get status() {
      return {
        bidiSessions: [...bidiSessions.keys()],
        agentSessions: [...bidiSessions.values()].map(s => s.agentSession?.id),
      };
    },

    /**
     * 处理一条 BiDi 命令。
     * @param {object} msg {id, method, params}
     * @returns {object} {id, result} 或 {id, error}
     */
    dispatch(msg) {
      const id = msg?.id ?? null;
      const method = String(msg?.method ?? "");
      const params = msg?.params ?? {};

      // ---- session.new --------------------------------------------------
      if (method === "session.new") {
        const caps = params.capabilities ?? {};
        const token = caps.alwaysMatch?.bkc?.token
          ?? caps.bkc?.token
          ?? params.token;
        if (!token) return { id, ...bidiError("invalid argument", "session.new requires bkc token in capabilities") };
        const contexts = caps.alwaysMatch?.bkc?.contexts
          ?? caps.bkc?.contexts
          ?? opts.defaultContexts
          ?? [];
        const capabilities = caps.alwaysMatch?.bkc?.capabilities
          ?? caps.bkc?.capabilities
          ?? opts.defaultCapabilities
          ?? [];
        const r = plane.attach({ token, agent: "bidi-client", transport: "bidi" });
        if (!r.ok) return { id, error: { code: toBidiErrorCode(r.error.code), message: r.error.message } };
        // attach 的令牌里已带 contexts/capabilities，这里做一致性回显。
        const bidiId = nextId("bidi");
        bidiSessions.set(bidiId, { agentSession: r.session, eventNames: new Set() });
        return { id, result: {
          sessionId: bidiId,
          capabilities: {
            bkc: {
              contexts: r.session.contexts ?? contexts,
              capabilities: r.session.capabilities ?? capabilities,
              backend: r.session.backend,
            },
          },
        } };
      }

      // ---- 会话查表（后续命令都要 sessionId） ---------------------------
      const sid = String(params.sessionId ?? "");
      const rec = bidiSessions.get(sid);
      if (!rec) return { id, ...bidiError("invalid session id", `unknown bidi session ${sid}`) };

      if (method === "session.end") {
        const reason = params.reason ?? "bidi-session-end";
        if (reason === "kill-switch") plane.revoke(rec.agentSession.id, "bidi-kill-switch");
        else plane.detach(rec.agentSession.id, reason);
        bidiSessions.delete(sid);
        return { id, result: {} };
      }

      // ---- bkc.getA11ySnapshot：我们的反向输出王牌 ----------------------
      if (method === "bkc.getA11ySnapshot") {
        const r = rec.agentSession.rpc("snapshot", {
          context: String(params.context ?? rec.agentSession.contexts[0] ?? ""),
          compact: params.compact === true,
          delta: params.delta === true,
          omitBounds: params.omitBounds !== false,
          maxDepth: Number(params.maxDepth ?? 0) || 0,
        });
        if (!r.ok) return { id, error: { code: toBidiErrorCode(r.error.code), message: r.error.message } };
        return { id, result: { nodes: r.result } };
      }

      // ---- bkc.performAgentAction：a11y 动作回写 ------------------------
      if (method === "bkc.performAgentAction") {
        const op = String(params.op ?? "");
        const r = rec.agentSession.rpc("act", {
          context: String(params.context ?? rec.agentSession.contexts[0] ?? ""),
          op,
          ref: params.ref,
          value: params.value,
          key: params.key,
          dy: params.dy,
          url: params.url,
          restore: params.restore === true,
        });
        if (!r.ok) return { id, error: { code: toBidiErrorCode(r.error.code), message: r.error.message } };
        return { id, result: r.result };
      }

      // ---- script.evaluate：eval（受 capability 治理） ------------------
      if (method === "script.evaluate") {
        const expression = String(params.expression ?? params.script?.source ?? "");
        const context = String(params.context ?? rec.agentSession.contexts[0] ?? "");
        const r = rec.agentSession.rpc("eval", { context, expression });
        if (!r.ok) return { id, error: { code: toBidiErrorCode(r.error.code), message: r.error.message } };
        return { id, result: { result: { type: "number", value: r.result.value } } };
      }

      // ---- bkc.subscribe：审计事件订阅（BiDi event 风格） --------------
      if (method === "bkc.subscribe") {
        const events = Array.isArray(params.events) ? params.events : [];
        for (const e of events) rec.eventNames.add(String(e));
        return { id, result: { subscribed: [...rec.eventNames] } };
      }

      // ---- 明确不支持的：CDP 兼容层是红线 ------------------------------
      if (method === "cdp.getSession" || method.startsWith("cdp.")) {
        return { id, ...bidiError("unknown command", "CDP compatibility is an explicit non-goal") };
      }

      return { id, ...bidiError("unknown command", `unsupported BiDi method ${method}`) };
    },

    /**
     * 把一条审计记录转成已订阅的 BiDi event，压入事件队列。
     * 传输层调用它把 plane 的审计流接入 BiDi 事件通道。
     */
    pushAuditEvent(auditRecord) {
      const event = auditRecord?.event;
      if (!event) return false;
      let pushed = false;
      for (const rec of bidiSessions.values()) {
        if (!rec.eventNames.has(event) && !rec.eventNames.has("*")) continue;
        eventQueue.push({
          method: event,
          params: { ...auditRecord, sessionId: rec.agentSession.id },
        });
        pushed = true;
      }
      return pushed;
    },
  };
}

/**
 * 协议 schema（可独立对接文档的数据源）。
 * 列出本适配层支持的命令与返回值，外部客户端据此对接。
 */
export const BIDI_SCHEMA = Object.freeze({
  protocol: "WebDriver BiDi subset + bkc.* extensions",
  transport: "newline-delimited JSON-RPC over loopback TCP (reuse serveAgentPlane)",
  commands: [
    { method: "session.new", params: ["capabilities.bkc.token"], returns: ["sessionId", "capabilities.bkc"] },
    { method: "session.end", params: ["sessionId", "reason?"], returns: ["{}"] },
    { method: "bkc.getA11ySnapshot", params: ["sessionId", "context", "compact?", "delta?", "maxDepth?"], returns: ["nodes"] },
    { method: "bkc.performAgentAction", params: ["sessionId", "op", "context", "ref?", "value?", "restore?"], returns: ["action result"] },
    { method: "script.evaluate", params: ["sessionId", "expression", "context?"], returns: ["result"] },
    { method: "bkc.subscribe", params: ["sessionId", "events[]"], returns: ["subscribed[]"] },
  ],
  events: ["agent.snapshot", "agent.act", "agent.tool", "agent.refused", "agent.infer",
    "agent.infer-killed", "agent.revoked", "agent.stale-ref"],
  nonGoals: ["cdp.*（红线：不自建 CDP 兼容层）", "全协议实现", "另起 WebSocket 传输栈"],
  differentiator: "a11y 快照原生可用——Chrome 的 chromium-bidi 不支持 Accessibility 整类",
});

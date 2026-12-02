// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAgent — Agent 控制面（无障碍大模型接管）。
 *
 * 定位与信任模型见 docs/BKC-AGENT-PLANE-DESIGN.md。一句话：
 *   信任边界从"每动作确认"转移到"接入时认证"——令牌即授权，接入后
 *   动作零摩擦（trusted 语义），但审计/范围/可拔线三条底线不豁免。
 *
 * 三层：
 *   令牌层   issueToken（一次性、TTL、pref 总门控）
 *   会话层   attach/detach/revoke + context 独占租约（同一页面同时
 *            只有一个大脑）+ scope/capabilities 绑定（不可中途扩权）
 *   分发层   行分隔 JSON-RPC：snapshot/act/eval，逐请求过 scope 与
 *            能力检查；ref-id 寻址，过期 ref 显式 E_STALE_REF
 *
 * context backend 可插拔（与 Content 帧源注册表同式）：
 *   synthetic（内置）——内存合成页面模型，快照/行动/eval 全闭环，
 *     generation 机制真实产生 stale-ref；协议回归用。
 *   生产 a11y/input 后端（"dom"）由 BKCSandboxAgentA11y 实现并注册，
 *   真机验收受完整浏览器上下文环境约束；切换只替换注册项。
 *
 * 本文件运行在 Gecko chrome 特权上下文，Services 走全局（与兄弟模块
 * 同约定）。
 */

const {
  compressTree, snapshotStats, diffTree, countNodes: countTreeNodes,
  buildRecoveryIndex, recoverRef,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentSnapshot.sys.mjs"
);
const {
  createAgentToolRegistry, createContentFacts, installContentTools,
  installWebMcpTools, probeWebMcpTools,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentTools.sys.mjs"
);
const {
  createInferRuntime, syntheticInferBackend, installInferTools,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentInfer.sys.mjs"
);

const AGENT_PREF_PREFIX = "bkc.sandbox.agent.";
const RPC_LINE_LIMIT = 256 * 1024;

// ---- 能力清单 ------------------------------------------------------------
// eval 不在默认集：读页面 ≠ 改页面，写路径必须显式声明。

const DEFAULT_CAPABILITIES = [
  "snapshot", "click", "fill", "select", "press", "scroll", "navigate",
];
// 内容/WebMCP/推理能力默认不给（与 eval 同策略）：注册工具 ≠ 授予能力。
const TOOL_CAPABILITIES = [
  "content.read", "content.image", "content.video", "webmcp", "infer",
];
const ALL_CAPABILITIES = [...DEFAULT_CAPABILITIES, "eval", ...TOOL_CAPABILITIES];
const MAX_SCOPE_CONTEXTS = 4;

// 工具注册表：进程级、与 plane 实例无关（工具是"能力目录"，会话持能力）。
const gAgentTools = createAgentToolRegistry();

/** 注册 Agent 工具（登记不等于授权；capability 由 issueToken 单独授予）。 */
export function registerAgentTool(name, spec) {
  return gAgentTools.register(name, spec);
}

/** 工具目录实例（诊断/测试用；list 会按 capabilities 过滤）。 */
export function agentToolRegistry() {
  return gAgentTools;
}

/** 把"沙箱+采集"能力注册为 Agent 工具（providers 为同步只读事实源）。 */
export function installAgentContentTools(providers = {}) {
  return installContentTools(gAgentTools, providers);
}

/** 创建内容事实容器（宿主准备阶段填值，工具只读）。 */
export function createAgentContentFacts() {
  return createContentFacts();
}

/** 直接用事实容器安装内容工具（生产/测试统一入口）。 */
export function installAgentContentFacts(facts) {
  return installContentTools(gAgentTools, facts.providers());
}

/** 把站点 WebMCP 工具注册为 context-local Agent 工具。 */
export function installAgentWebMcpTools(contextId, descriptors, invoker) {
  return installWebMcpTools(gAgentTools, contextId, descriptors, invoker);
}

/** 清理某 context 的站点工具（导航/注销时防 stale）。 */
export function unregisterAgentContextTools(contextId) {
  return gAgentTools.unregisterContext(contextId);
}

export { probeWebMcpTools };

// ---- 端侧推理（R4）与 BiDi 适配（R5）工厂 ---------------------------------

/** 创建推理运行时（默认 synthetic 后端；目标环境注入 guest 后端）。 */
export function createAgentInfer(opts = {}) {
  return createInferRuntime(opts);
}

/** 把推理能力注册为 Agent 工具（capability "infer"，默认不给）。 */
export function installAgentInferTools(runtime) {
  return installInferTools(gAgentTools, runtime);
}

export { syntheticInferBackend };

/** 创建 BiDi 最小适配层（命令语义适配，复用 serveAgentPlane 的传输）。 */
export function createAgentBiDi(plane, opts = {}) {
  const { createBidiAdapter } = ChromeUtils.importESModule(
    "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentBiDi.sys.mjs"
  );
  return createBidiAdapter(plane, opts);
}

// ---- 随机令牌 ------------------------------------------------------------

/** 64 hex 字符（32 字节 CSPRNG）。generateRandomBytes 返回字节数组。 */
function randomHex(nBytes) {
  const gen = Cc["@mozilla.org/security/random-generator;1"].createInstance(
    Ci.nsIRandomGenerator
  );
  return gen
    .generateRandomBytes(nBytes)
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---- context backend 注册表（可插拔） --------------------------------------

const gContextBackends = new Map();

/**
 * 注册 context backend：
 *   snapshot(contextId) -> {url, title, generation, root(ref 树)}
 *   act(contextId, op, params) -> result
 *   eval?(contextId, expression) -> value
 * 生产 a11y 快照 / 输入合成后端由 BKCSandboxAgentA11y 注册为 "dom"。
 */
export function registerContextBackend(name, impl) {
  gContextBackends.set(name, impl);
}

/**
 * synthetic backend：内存合成页面模型。两个 context：
 *   ctx-main —— 登录页（textbox×2 + button + link），click/fill 落到
 *     节点状态，navigate 重置树并清空 ref 表（真实 stale-ref）；
 *   ctx-other —— 单按钮页，供 scope 越界测试。
 * eval 是受限计算器（数字四则白名单）——明示不在 chrome 上下文执行
 * 任意表达式。
 */
registerContextBackend("synthetic", (() => {
  // ref-id 全局单调递增、永不重置：导航重建树后旧 ref 必然换号——
  // stale-ref 检测建立在"ref 绝不复用"之上（快照-行动循环可靠性地基）。
  let refSeq = 1000;
  const contexts = new Map(); // contextId -> {url,title,generation,nodes,byRef}

  function bounds(x, y, w, h) {
    return { x, y, width: w, height: h };
  }

  function node(ref, role, name, extra = {}) {
    return { ref, role, name, states: extra.states ?? [], bounds: extra.bounds ?? bounds(0, 0, 0, 0),
      ...(extra.value !== undefined ? { value: extra.value } : {}), children: extra.children ?? [] };
  }

  function buildLoginPage() {
    const next = () => "r" + (++refSeq);
    const heading = node(next(), "heading", "欢迎", { bounds: bounds(8, 8, 200, 32) });
    const user = node(next(), "textbox", "用户名",
      { value: "", states: ["focusable", "editable"], bounds: bounds(8, 48, 240, 28) });
    const pass = node(next(), "textbox", "密码",
      { value: "", states: ["focusable", "editable"], bounds: bounds(8, 84, 240, 28) });
    const btn = node(next(), "button", "登录",
      { states: ["focusable", "clickable"], bounds: bounds(8, 120, 88, 32) });
    const link = node(next(), "link", "帮助",
      { states: ["focusable"], bounds: bounds(8, 160, 48, 24) });
    const root = node("r1", "document", "示例页",
      { states: ["focusable"], bounds: bounds(0, 0, 800, 600), children: [heading, user, pass, btn, link] });
    const byRef = new Map();
    for (const n of [root, heading, user, pass, btn, link]) byRef.set(n.ref, n);
    return { url: "https://example.test/", title: "示例页", generation: 1, root, byRef, clicks: 0,
      recoveryIndex: null, previousRecoveryIndex: null,
      lastTree: null, lastGen: 0, lastRestored: null };
  }

  function buildOtherPage() {
    const next = () => "r" + (++refSeq);
    const btn = node(next(), "button", "仅按钮", { states: ["clickable"], bounds: bounds(0, 0, 60, 28) });
    const root = node(next(), "document", "另一页", { children: [btn] });
    const byRef = new Map([[root.ref, root], [btn.ref, btn]]);
    return { url: "https://other.test/", title: "另一页", generation: 1, root, byRef, clicks: 0,
      recoveryIndex: null, previousRecoveryIndex: null,
      lastTree: null, lastGen: 0, lastRestored: null };
  }

  contexts.set("ctx-main", buildLoginPage());
  contexts.set("ctx-other", buildOtherPage());

  /**
   * ref 解析：先查当前 ref 表；未命中且调用方显式 request restore 时，
   * 用「导航前结构索引」把旧 ref 恢复到新树。恢复失败仍返回 null →
   * 上层显式 E_STALE_REF，绝不静默猜点。
   */
  function resolveNode(c, ref, allowRestore) {
    let n = c.byRef.get(String(ref));
    // 与生产 dom backend 一致：必须先 snapshot 新树建立当前索引，
    // 未观察新状态时不接受 restore（避免大脑盲操作）。
    if (!n && allowRestore && c.previousRecoveryIndex && c.recoveryIndex) {
      const restored = recoverRef(c.previousRecoveryIndex, c.recoveryIndex, ref);
      if (restored) {
        n = c.byRef.get(restored);
        if (n) c.lastRestored = { original: String(ref), resolved: restored };
      }
    }
    return n ?? null;
  }

  return {
    snapshot(contextId, opts = {}) {
      const c = contexts.get(contextId);
      if (!c) throw rpcError("E_SCOPE", `unknown context ${contextId}`);
      const rawRoot = c.root;
      c.recoveryIndex = buildRecoveryIndex(rawRoot);
      const full = {
        context: contextId, url: c.url, title: c.title,
        generation: c.generation, root: rawRoot,
      };
      // 增量基线只在同 generation 内可比；跨 generation 强制全量快照。
      if (opts.delta && c.lastTree && c.lastGen === c.generation) {
        const changes = diffTree(c.lastTree, rawRoot);
        return { ...full, delta: true, baseGeneration: c.lastGen,
          changes, unchanged: countTreeNodes(rawRoot) - changes.filter(x => x.op !== "remove").length };
      }
      c.lastTree = JSON.parse(JSON.stringify(rawRoot));
      c.lastGen = c.generation;
      if (opts.compact) {
        const root = compressTree(rawRoot, opts);
        return { ...full, root, stats: snapshotStats(rawRoot, root) };
      }
      return full;
    },
    /** 取走并清除最近一次恢复记录（供分发层审计，降级可见）。 */
    consumeRestore(contextId) {
      const c = contexts.get(contextId);
      if (!c?.lastRestored) return null;
      const r = c.lastRestored;
      c.lastRestored = null;
      return r;
    },
    act(contextId, op, params) {
      const c = contexts.get(contextId);
      if (!c) throw rpcError("E_SCOPE", `unknown context ${contextId}`);
      const resolve = ref => resolveNode(c, ref, params.restore === true);
      switch (op) {
        case "click": {
          const n = resolve(params.ref);
          if (!n) throw rpcError("E_STALE_REF", `ref ${params.ref} not in generation ${c.generation}`);
          if (n.role === "button") { c.clicks++; n.clickCount = c.clicks; }
          n.states = [...new Set([...n.states, "focused"])];
          return { clicked: n.ref, clicks: n.role === "button" ? c.clicks : undefined };
        }
        case "fill": {
          const n = resolve(params.ref);
          if (!n) throw rpcError("E_STALE_REF", `ref ${params.ref} not in generation ${c.generation}`);
          if (n.role !== "textbox") throw rpcError("E_INVALID", `ref ${params.ref} is not editable (${n.role})`);
          const v = String(params.value ?? "");
          if (v.length > 4096) throw rpcError("E_INVALID", "fill value over 4096 chars");
          n.value = v;
          return { filled: n.ref, length: v.length };
        }
        case "select": {
          const n = resolve(params.ref);
          if (!n) throw rpcError("E_STALE_REF", `ref ${params.ref} not in generation ${c.generation}`);
          n.value = String(params.value ?? "");
          return { selected: n.ref, value: n.value };
        }
        case "press": {
          const n = params.ref ? resolve(params.ref) : c.root;
          if (params.ref && !n) throw rpcError("E_STALE_REF", `ref ${params.ref} not in generation ${c.generation}`);
          return { pressed: String(params.key ?? "") };
        }
        case "scroll": {
          return { scrolledDy: Number(params.dy ?? 0) };
        }
        case "navigate": {
          const url = String(params.url ?? "");
          if (!/^https?:\/\/[^\s]+$/.test(url)) throw rpcError("E_INVALID", `navigate url invalid: ${url}`);
          // 页面替换：generation 重置、ref 表清空。保留导航前索引供
          // 显式 restore 使用；未请求 restore 时旧 ref 仍一律 E_STALE_REF。
          const fresh = buildLoginPage();
          fresh.url = url;
          fresh.previousRecoveryIndex = c.recoveryIndex;
          contexts.set(contextId, fresh);
          return { navigated: url, generation: fresh.generation };
        }
        default:
          throw rpcError("E_INVALID", `unknown op ${op}`);
      }
    },
    eval(contextId, expression) {
      // 受限计算器：synthetic 后端只放行数字四则运算。
      if (!/^[\d\s+\-*/().]+$/.test(expression)) {
        throw rpcError("E_INVALID", "synthetic eval only allows arithmetic");
      }
      // eslint-disable-next-line no-new-func —— 白名单正则已拦截字母与符号
      return new Function(`return (${expression});`)();
    },
  };
})());

/** 构造带 code 的 RPC 错误（分发层原样透传给 client）。 */
function rpcError(code, message) {
  const e = new Error(message);
  e.rpcCode = code;
  return e;
}

// ---- 令牌与租约 -----------------------------------------------------------

const gTokens = new Map();   // token -> {scope, capabilities, backend, label, expiresAt, used}

/**
 * 一次性能力令牌。pref bkc.sandbox.agent.enabled 总门控（默认拒绝）。
 *
 * @param {object} spec
 * @param {string[]} spec.contexts 授权 context 清单（1-4 条，独占租约）
 * @param {string[]} [spec.capabilities] 能力清单（缺省 = 快照+交互，无 eval）
 * @param {string} [spec.backend="synthetic"]
 * @param {number} [spec.ttlMs=30000]
 * @param {string} [spec.label] 签发标签（进审计）
 * @returns {{token, contexts, capabilities, backend, expiresAt}}
 */
export function issueToken(spec = {}) {
  const audit = spec.audit ?? null;
  const emit = (event, detail) => {
    try { audit?.({ event, ts: Date.now(), ...detail }); } catch { /* 审计不影响主链路 */ }
  };
  if (!Services.prefs.getBoolPref(`${AGENT_PREF_PREFIX}enabled`, false)) {
    emit("agent.denied", { phase: "issue", reason: "pref-disabled" });
    throw new Error("BKC agent: disabled by pref (bkc.sandbox.agent.enabled)");
  }
  const contexts = [...new Set(spec.contexts ?? [])].filter(c => typeof c === "string" && c);
  if (!contexts.length || contexts.length > MAX_SCOPE_CONTEXTS) {
    throw new Error(
      `BKC agent: scope.contexts must be 1-${MAX_SCOPE_CONTEXTS} non-empty strings`
    );
  }
  const capabilities = [...new Set(spec.capabilities ?? DEFAULT_CAPABILITIES)];
  for (const cap of capabilities) {
    if (!ALL_CAPABILITIES.includes(cap)) {
      throw new Error(`BKC agent: unknown capability ${cap}`);
    }
  }
  const backend = spec.backend ?? "synthetic";
  if (!gContextBackends.has(backend)) {
    throw new Error(`BKC agent: unknown context backend ${backend}`);
  }
  const ttlMs = Math.max(0, Math.min(spec.ttlMs ?? 30000, 300000));
  const token = randomHex(32);
  const expiresAt = Date.now() + ttlMs;
  gTokens.set(token, {
    contexts, capabilities, backend, expiresAt,
    label: String(spec.label ?? "agent"),
    used: false,
  });
  emit("agent.token-issued", {
    label: String(spec.label ?? "agent"),
    contexts, capabilities, backend, ttlMs,
  });
  return { token, contexts, capabilities, backend, expiresAt };
}

// ---- Agent 控制面 ---------------------------------------------------------

/**
 * 创建 agent 控制面实例。一般进程内一个实例；测试可多实例隔离。
 *
 * @param {object} [opts]
 * @param {Function} [opts.audit] 审计回调（Host recorder 同式）
 */
export function createAgentPlane(opts = {}) {
  const audit = opts.audit ?? null;
  const emit = (event, detail) => {
    try { audit?.({ event, ts: Date.now(), ...detail }); } catch { /* 审计不影响主链路 */ }
  };
  // 会话/租约随 plane 实例（多实例互不串扰；令牌为进程级签发登记）
  const gSessions = new Map(); // sessionId -> session handle
  const gLeases = new Map();   // contextId -> sessionId

  const plane = {
    /** 实例内会话/租约状态快照（diagnostics 用）。 */    get status() {
      return {
        enabled: Services.prefs.getBoolPref(`${AGENT_PREF_PREFIX}enabled`, false),
        sessions: [...gSessions.values()].map(s => ({
          id: s.id, agent: s.agent, contexts: s.contexts,
          capabilities: s.capabilities, backend: s.backend,
          attachedAt: s.attachedAt, transport: s.transport,
        })),
        leases: Object.fromEntries(gLeases),
      };
    },

    /**
     * attach：令牌验证（存在/未用/未过期）→ 租约仲裁 → 建会话。
     * 返回 {ok, session?} 或 {ok:false, error}（不抛，方便 RPC 直通）。
     */
    attach({ token, agent = "agent", transport = "inproc" } = {}) {
      const deny = (code, reason) => {
        emit("agent.denied", { phase: "attach", agent, reason });
        return { ok: false, error: { code, message: `attach denied: ${reason}` } };
      };
      if (!Services.prefs.getBoolPref(`${AGENT_PREF_PREFIX}enabled`, false)) {
        return deny("E_DISABLED", "pref-disabled");
      }
      const maxSessions = Math.max(1,
        Services.prefs.getIntPref(`${AGENT_PREF_PREFIX}maxSessions`, 2));
      if (gSessions.size >= maxSessions) {
        return deny("E_BUSY", "max-sessions");
      }
      const rec = token && gTokens.get(token);
      if (!rec) return deny("E_AUTH", "unknown-token");
      if (rec.used) return deny("E_AUTH", "token-already-used");
      if (Date.now() > rec.expiresAt) return deny("E_AUTH", "token-expired");
      // context 独占租约：任一冲突整单拒绝
      for (const ctx of rec.contexts) {
        const holder = gLeases.get(ctx);
        if (holder && gSessions.has(holder)) {
          return deny("E_BUSY", `context-busy:${ctx}`);
        }
      }
      rec.used = true;
      const id = "as-" + randomHex(6);
      const session = {
        id, agent: String(agent).slice(0, 64), transport,
        contexts: rec.contexts, capabilities: rec.capabilities,
        backend: rec.backend, attachedAt: Date.now(),
        detached: false,
        eventCounts: { snapshot: 0, act: 0, eval: 0, refused: 0, staleRef: 0 },
      };
      for (const ctx of rec.contexts) gLeases.set(ctx, id);
      gSessions.set(id, session);

      const backendImpl = gContextBackends.get(session.backend);
      session.detach = reason => plane.detach(id, reason);
      session.rpc = (method, params) =>
        dispatch(session, backendImpl, method, params ?? {});
      emit("agent.attach", { id, agent: session.agent, contexts: session.contexts,
        capabilities: session.capabilities, backend: session.backend, transport });
      return { ok: true, session };
    },

    /** 主动拔线：释放租约、销毁会话（幂等）。 */
    detach(sessionId, reason = "explicit") {
      const s = gSessions.get(sessionId);
      if (!s) return false;
      gSessions.delete(sessionId);
      for (const [ctx, holder] of [...gLeases]) {
        if (holder === sessionId) gLeases.delete(ctx);
      }
      s.detached = true;
      emit("agent.detach", { id: sessionId, agent: s.agent, reason });
      return true;
    },

    /** kill switch：强制拔线（审计语义区分于正常 detach）。 */
    revoke(sessionId, reason = "kill-switch") {
      const s = gSessions.get(sessionId);
      if (!s) return false;
      plane.detach(sessionId, reason);
      emit("agent.revoked", { id: sessionId, agent: s.agent });
      return true;
    },

    revokeAll(reason = "kill-switch") {
      for (const id of [...gSessions.keys()]) plane.revoke(id, reason);
    },
  };

  function dispatch(session, backendImpl, method, params) {
      const refuse = (op, reason) => {
        session.eventCounts.refused++;
        emit("agent.refused", { id: session.id, op, reason });
        return { ok: false, error: { code: "E_SCOPE", message: `${op} refused: ${reason}` } };
      };
      try {
        if (session.detached) throw rpcError("E_DETACHED", "session detached");
        switch (method) {
          case "ping":
            return { ok: true, result: { pong: true, id: session.id } };
          case "snapshot": {
            const ctx = String(params.context ?? "");
            if (!session.contexts.includes(ctx)) return refuse("snapshot", `context ${ctx} not in scope`);
            const snap = backendImpl.snapshot(ctx, {
              compact: params.compact === true,
              delta: params.delta === true,
              omitBounds: params.omitBounds !== false,
              maxDepth: Number(params.maxDepth ?? 0) || 0,
            });
            // 工具目录随快照下发（按会话能力过滤），大脑据此选轨：
            // 有 webmcp 工具优先用；无则回退 a11y 快照-行动循环。
            const tools = gAgentTools.list(session.capabilities, ctx);
            session.eventCounts.snapshot++;
            emit("agent.snapshot", { id: session.id, context: ctx,
              generation: snap.generation,
              nodes: snap.root ? countNodes(snap.root) : (snap.changes?.length ?? 0),
              compact: !!snap.stats, delta: !!snap.delta,
              savedRatio: snap.stats?.savedRatio ?? null,
              tools: tools.length });
            return { ok: true, result: { ...snap, tools } };
          }
          case "act": {
            const op = String(params.op ?? "");
            const ctx = String(params.context ?? "");

            // ---- 工具轨：content.* / webmcp.* ----
            // 与 a11y 动作共用同一 scope/capability/审计通道；注册 ≠ 授权。
            if (op === "tool") {
              const toolName = String(params.tool ?? "");
              const tool = gAgentTools.get(toolName);
              if (!tool) throw rpcError("E_NO_TOOL", `unknown tool ${toolName}`);
              if (!session.capabilities.includes(tool.capability)) {
                session.eventCounts.refused++;
                emit("agent.refused", { id: session.id, op, tool: toolName,
                  reason: `capability ${tool.capability} not granted` });
                return { ok: false, error: { code: "E_CAP",
                  message: `capability ${tool.capability} not granted` } };
              }
              if (!session.contexts.includes(ctx)) return refuse(op, `context ${ctx} not in scope`);
              let toolResult;
              try {
                toolResult = gAgentTools.invoke(toolName, params.args ?? {},
                  { context: ctx, session: session.id });
              } catch (e) {
                // 工具失败必须可见：大脑据此回退 a11y 轨，不静默失败。
                if (e.rpcCode === "E_TOOL_FAILED" || e.rpcCode === "E_NO_CONTENT") {
                  emit("agent.tool-error", { id: session.id, tool: toolName,
                    context: ctx, code: e.rpcCode,
                    message: String(e.message ?? e).slice(0, 160) });
                }
                throw e;
              }
              session.eventCounts.act++;
              emit("agent.tool", { id: session.id, tool: toolName, kind: tool.kind,
                context: ctx, capability: tool.capability });
              emit("agent.act", { id: session.id, op, tool: toolName,
                context: ctx, result: toolResult });
              return { ok: true, result: toolResult };
            }

            if (!ALL_CAPABILITIES.includes(op)) throw rpcError("E_INVALID", `unknown op ${op}`);
            if (!session.capabilities.includes(op)) {
              session.eventCounts.refused++;
              emit("agent.refused", { id: session.id, op, reason: `capability ${op} not granted` });
              return { ok: false, error: { code: "E_CAP",
                message: `capability ${op} not granted` } };
            }
            if (!session.contexts.includes(ctx)) return refuse(op, `context ${ctx} not in scope`);
            const result = backendImpl.act(ctx, op, params);
            // 恢复句柄命中必须可见：单独审计，不混在 act 里静默通过。
            const restored = backendImpl.consumeRestore?.(ctx) ?? null;
            if (restored) {
              emit("agent.ref-restored", { id: session.id, context: ctx, op,
                original: restored.original, resolved: restored.resolved });
            }
            session.eventCounts.act++;
            emit("agent.act", { id: session.id, op, context: ctx,
              ref: params.ref ?? null, result, restored });
            return { ok: true,
              result: restored && result && typeof result === "object"
                ? { ...result, restored } : result };
          }
          case "eval": {
            if (!session.capabilities.includes("eval")) {
              session.eventCounts.refused++;
              emit("agent.refused", { id: session.id, op: "eval", reason: "capability eval not granted" });
              return { ok: false, error: { code: "E_CAP", message: "capability eval not granted" } };
            }
            const ctx = String(params.context ?? "");
            if (!session.contexts.includes(ctx)) return refuse("eval", `context ${ctx} not in scope`);
            const value = backendImpl.eval(ctx, String(params.expression ?? ""));
            session.eventCounts.eval++;
            emit("agent.eval", { id: session.id, context: ctx, value });
            return { ok: true, result: { value } };
          }
          default:
            throw rpcError("E_UNKNOWN", `unknown method ${method}`);
        }
      } catch (e) {
        if (e.rpcCode === "E_STALE_REF") session.eventCounts.staleRef++;
        emit(e.rpcCode === "E_STALE_REF" ? "agent.stale-ref" : "agent.rpc-error",
          { id: session.id, method, code: e.rpcCode ?? "E_INTERNAL",
            message: String(e.message ?? e).slice(0, 120) });
        return { ok: false,
          error: { code: e.rpcCode ?? "E_INTERNAL", message: String(e.message ?? e) } };
      }
  }
  return plane;
}

function countNodes(n) {
  return 1 + (n.children ?? []).reduce((a, c) => a + countNodes(c), 0);
}

// ---- TCP 通道（行分隔 JSON-RPC，回环 only） ---------------------------------

/**
 * 启动回环 JSON-RPC server。连接生命周期 = 会话生命周期：
 *   首请求必须是 attach（带令牌）；连接关闭自动 detach 名下会话。
 * 返回 {port, close()}。
 *
 * @param {object} plane createAgentPlane 实例
 * @param {Function} [audit] 审计回调（server 级事件）
 */
export function serveAgentPlane(plane, audit = null) {
  const emit = (event, detail) => {
    try { audit?.({ event, ts: Date.now(), ...detail }); } catch {}
  };
  const srv = Cc["@mozilla.org/network/server-socket;1"].createInstance(
    Ci.nsIServerSocket
  );
  srv.init(0, true, 4); // 端口 0 = 内核分配；第二参 true = loopbackOnly
  const conns = new Set();

  srv.asyncListen({
    onSocketAccepted: (_socket, transport) => {
      const conn = { transport, session: null, buf: "", closing: false };
      conns.add(conn);
      const ins = transport.openInputStream(0, 0, 0)
        .QueryInterface(Ci.nsIAsyncInputStream);
      const outs = transport.openOutputStream(
        Ci.nsITransport.OPEN_UNBUFFERED, 0, 0
      ).QueryInterface(Ci.nsIAsyncOutputStream);

      const write = obj => {
        try {
          // nsIOutputStream.write 按"字节"计数，JSON 可能含非 ASCII
          // （中文节点名）——必须显式 UTF-8 编码，否则中文字符截断损坏。
          const bytes = new TextEncoder().encode(JSON.stringify(obj) + "\n");
          let bin = "";
          for (const b of bytes) bin += String.fromCharCode(b);
          outs.write(bin, bin.length);
        } catch { /* 连接已死，close 回调里清理 */ }
      };

      const onLine = line => {
        if (line.length > RPC_LINE_LIMIT) { close(); return; }
        let msg;
        try { msg = JSON.parse(line); } catch {
          write({ id: null, ok: false, error: { code: "E_INVALID", message: "bad json" } });
          return;
        }
        const id = msg.id ?? null;
        // 首请求必须是 attach；attach 只允许一次（连接绑定单会话）
        if (!conn.session) {
          if (msg.method !== "attach") {
            write({ id, ok: false, error: { code: "E_AUTH", message: "first request must be attach" } });
            return;
          }
          const r = plane.attach({
            token: msg.params?.token, agent: msg.params?.agent ?? "agent",
            transport: "tcp",
          });
          if (!r.ok) { write({ id, ok: false, error: r.error }); close(); return; }
          conn.session = r.session;
          write({ id, ok: true, result: { sessionId: r.session.id,
            contexts: r.session.contexts, capabilities: r.session.capabilities } });
          return;
        }
        if (msg.method === "attach") {
          write({ id, ok: false, error: { code: "E_INVALID", message: "already attached" } });
          return;
        }
        const r = conn.session.rpc(msg.method, msg.params ?? {});
        write({ id, ...r });
      };

      function close() {
        if (conn.closing) return;
        conn.closing = true;
        conns.delete(conn);
        if (conn.session) plane.detach(conn.session.id, "connection-closed");
        try { ins.close(); } catch {}
        try { transport.close(Cr.NS_OK); } catch {}
      }

      const pump = () => ins.asyncWait({
        QueryInterface: ChromeUtils.generateQI(["nsIAsyncInputStreamWaitCallback"]),
        onInputStreamReady() {
          let chunk;
          try {
            chunk = readN(ins, ins.available());
          } catch (e) {
            close();
            return;
          }
          conn.buf += new TextDecoder().decode(chunk);
          let idx;
          while ((idx = conn.buf.indexOf("\n")) >= 0) {
            const line = conn.buf.slice(0, idx).trim();
            conn.buf = conn.buf.slice(idx + 1);
            if (line) onLine(line);
          }
          if (!conn.closing) pump();
        },
      }, 0, 0, Services.tm.currentThread);

      pump();
      conn._write = write;
      conn._close = close;
    },
    onStoppedListening: (_socket, _status) => {
      // close() 主动停止时有 server-closed 审计；异常停止也靠逐连接清理
    },
  });

  function readN(stream, n) {
    const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream
    );
    bis.setInputStream(stream);
    return new Uint8Array(bis.readByteArray(n));
  }

  return {
    port: srv.port,
    close() {
      emit("agent.server-closed", {});
      for (const c of [...conns]) c._close?.();
      try { srv.close(); } catch {}
    },
  };
}

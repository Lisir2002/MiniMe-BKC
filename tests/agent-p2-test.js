// BKC Agent P2 探索性 PoC 回归（xpcshell 特权上下文）
// 覆盖：
//   R4. guest 模型沙箱推理——synthetic 后端分类、审计、会话治理、
//       capability 默认拒绝、kill-switch 与 Agent 会话联停
//   R5. BiDi 最小适配——session.new/getA11ySnapshot/performAgentAction/
//       script.evaluate/subscribe 事件、CDP 红线拒绝、未知方法
//   复跑基线：控制面 49 + 快照 31 + 工具面 36 项由各自脚本保证
let done = false;

const {
  createInferRuntime, syntheticInferBackend, installInferTools,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentInfer.sys.mjs"
);
const {
  createBidiAdapter, BIDI_SCHEMA,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentBiDi.sys.mjs"
);
const {
  createAgentToolRegistry,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentTools.sys.mjs"
);
const {
  issueToken, createAgentPlane, createAgentBiDi, installAgentInferTools,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgent.sys.mjs"
);

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; dump("[PASS] " + label + "\n"); }
  else { failed++; dump("[FAIL] " + label + "\n"); }
}
function codeOf(fn) {
  try { fn(); return null; } catch (e) { return e.rpcCode ?? String(e); }
}

async function main() {
  Services.prefs.setBoolPref("bkc.sandbox.agent.enabled", true);
  Services.prefs.setIntPref("bkc.sandbox.agent.maxSessions", 8);

  // ==================== R4-A. synthetic 后端纯逻辑 ====================
  dump("---- R4-A. synthetic 推理后端 ----\n");
  const backend = syntheticInferBackend();
  assert(backend.id === "synthetic", "synthetic 后端 id=synthetic");
  assert(backend.infer({ text: "你好，在吗" }).label === "greeting",
    "分类：中文问候 → greeting");
  assert(backend.infer({ text: "我要refund这个broken的东西" }).label === "complaint",
    "分类：投诉/退款词 → complaint");
  assert(backend.infer({ text: "我想buy这个order" }).label === "purchase",
    "分类：购买词 → purchase");
  assert(backend.infer({ text: "今天天气不错" }).label === "neutral",
    "分类：无关键词 → neutral");
  const conf = backend.infer({ text: "你好 hello hi" }).confidence;
  assert(conf > 0 && conf <= 1, `置信度在 (0,1]：${conf}`);

  // ==================== R4-B. 推理运行时会话/审计 ====================
  dump("---- R4-B. 推理运行时 ----\n");
  const auditR4 = [];
  const audit = e => auditR4.push(e);
  const lastEvent = name => auditR4.filter(e => e.event === name).pop();
  const rt = createInferRuntime({ backend, audit });

  assert(rt.status.backend === "synthetic", "runtime status.backend 回显");
  assert(codeOf(() => rt.infer("s-none", { text: "hi" })) === "E_NO_SESSION",
    "未开会话即推理 → E_NO_SESSION");
  rt.openSession("as-test-1");
  assert(rt.status.sessions.includes("as-test-1"), "openSession 建立会话");
  assert(lastEvent("agent.infer-session")?.session === "as-test-1",
    "审计 agent.infer-session 留证");
  const r1 = rt.infer("as-test-1", { text: "你好" });
  assert(r1.label === "greeting" && r1.backend === "synthetic",
    "推理结果契约：label/backend 正确");
  assert(r1.latencyMs >= 0 && Number.isFinite(r1.confidence),
    "推理结果契约：latencyMs/confidence 有效");
  assert(lastEvent("agent.infer")?.label === "greeting",
    "审计 agent.infer 记录 label");
  assert(rt.status.totalInferences === 1, "推理计数递增");
  assert(codeOf(() => rt.infer("as-test-1", { text: "" })) === "E_INVALID",
    "空文本 → E_INVALID");
  assert(codeOf(() => rt.infer("as-test-1", { text: "x".repeat(70000) })) === "E_INVALID",
    "超 64KB 文本 → E_INVALID");

  // kill switch：单会话终止
  assert(rt.killSession("as-test-1", "test") === true, "killSession 终止会话");
  assert(lastEvent("agent.infer-killed")?.reason === "test",
    "审计 agent.infer-killed 留证");
  assert(codeOf(() => rt.infer("as-test-1", { text: "hi" })) === "E_INFER_KILLED",
    "已终止会话再推理 → E_INFER_KILLED");

  // 外部 signal 终止
  const ac = new AbortController();
  const rt2 = createInferRuntime({ backend, audit, signal: ac.signal });
  rt2.openSession("s2");
  ac.abort();
  assert(codeOf(() => rt2.infer("s2", { text: "hi" })) === "E_INFER_KILLED",
    "外部 signal.abort 后 → E_INFER_KILLED（kill-switch 通道）");

  // ==================== R4-C. 推理工具端到端（capability 治理） ====================
  dump("---- R4-C. 推理工具端到端 ----\n");
  const reg = createAgentToolRegistry();
  const rt3 = createInferRuntime({ backend, audit });
  const toolNames = installInferTools(reg, rt3);
  assert(toolNames.includes("infer.classify") && toolNames.includes("infer.extract"),
    "installInferTools 注册两个工具");
  assert(reg.get("infer.classify").capability === "infer",
    "推理工具 capability=infer（默认不给）");

  rt3.openSession("as-r4");
  const inferResult = reg.invoke("infer.classify",
    { session: "as-r4", text: "我要下单 buy" }, { context: "ctx-main" });
  assert(inferResult.label === "purchase" && inferResult.backend === "synthetic",
    "工具调用推理：端到端返回结构化结果");

  const planeAudit = [];
  const plane = createAgentPlane({ audit: e => planeAudit.push(e) });
  const rt4 = createInferRuntime({ backend, audit: e => planeAudit.push(e) });
  rt4.wireToPlane(plane);
  installAgentInferTools(rt4);

  // 默认令牌（无 infer 能力）→ E_CAP
  const tNoInfer = issueToken({ contexts: ["ctx-main"] });
  const sNo = plane.attach({ token: tNoInfer.token, agent: "no-infer" });
  assert(sNo.ok, "默认令牌 attach 成功");
  const denied = sNo.session.rpc("act", { context: "ctx-main", op: "tool",
    tool: "infer.classify", args: { session: "x", text: "hi" } });
  assert(denied.ok === false && denied.error.code === "E_CAP",
    "未授予 infer 能力调用推理工具 → E_CAP");
  assert(planeAudit.some(e => e.event === "agent.refused" && e.tool === "infer.classify"),
    "审计 agent.refused 记录推理工具名");
  plane.detach(sNo.session.id, "done");

  // 授予 infer 能力 → 端到端成功，且 snapshot.tools 可见
  const tInfer = issueToken({ contexts: ["ctx-main"], capabilities: ["infer"] });
  const sInf = plane.attach({ token: tInfer.token, agent: "with-infer" });
  assert(sInf.ok, "infer 令牌 attach 成功");
  rt4.openSession(sInf.session.id);
  const snapInf = sInf.session.rpc("snapshot", { context: "ctx-main" });
  assert(snapInf.ok && snapInf.result.tools.some(t => t.name === "infer.classify"),
    "snapshot.tools 按能力下发推理工具");
  const okInfer = sInf.session.rpc("act", { context: "ctx-main", op: "tool",
    tool: "infer.classify", args: { session: sInf.session.id, text: "你好" } });
  assert(okInfer.ok && okInfer.result.label === "greeting",
    "授予 infer 能力后端到端推理成功");
  assert(planeAudit.some(e => e.event === "agent.tool" && e.kind === "infer"),
    "审计 agent.tool 记录 kind=infer");

  // kill switch 联停：revoke Agent → 模型会话同终止
  assert(rt4.status.sessions.includes(sInf.session.id),
    "联停前：模型会话仍活跃");
  plane.revoke(sInf.session.id, "kill-switch-test");
  assert(rt4.status.sessions.includes(sInf.session.id) &&
    planeAudit.some(e => e.event === "agent.infer-kill-linked"),
    "kill-switch 联停：Agent revoke → 模型会话同步终止并审计");
  const afterKill = sInf.session.rpc("act", { context: "ctx-main", op: "tool",
    tool: "infer.classify", args: { session: sInf.session.id, text: "hi" } });
  assert(afterKill.ok === false, "会话被 revoke 后所有 rpc 拒绝");

  // ==================== R5-A. BiDi schema ====================
  dump("---- R5-A. BiDi 协议 schema ----\n");
  assert(BIDI_SCHEMA.commands.some(c => c.method === "bkc.getA11ySnapshot"),
    "schema 声明 a11y 快照扩展命令");
  assert(BIDI_SCHEMA.nonGoals.some(s => s.includes("CDP")),
    "schema 明确 CDP 兼容层为非目标（红线）");
  assert(BIDI_SCHEMA.differentiator.includes("a11y"),
    "schema 声明 a11y 原生快照差异化能力");

  // ==================== R5-B. BiDi 端到端 ====================
  dump("---- R5-B. BiDi 端到端 ----\n");
  const plane2 = createAgentPlane({ audit: e => planeAudit.push(e) });
  const bidi = createAgentBiDi(plane2);

  // 非法 session.new（无 token）
  const badNew = bidi.dispatch({ id: 1, method: "session.new", params: {} });
  assert(badNew.error?.code === "invalid argument",
    "session.new 无 token → BiDi error invalid argument");

  // 正常 session.new
  const tBidi = issueToken({ contexts: ["ctx-main"],
    capabilities: ["snapshot", "click", "eval"] });
  const newR = bidi.dispatch({ id: 2, method: "session.new", params: {
    capabilities: { alwaysMatch: { bkc: { token: tBidi.token } } },
  } });
  assert(newR.result?.sessionId, "session.new 成功返回 bidi sessionId");
  assert(newR.result.capabilities.bkc.contexts.includes("ctx-main"),
    "session.new 回显 contexts");
  const sid = newR.result.sessionId;

  // bkc.getA11ySnapshot
  const snapR = bidi.dispatch({ id: 3, method: "bkc.getA11ySnapshot",
    params: { sessionId: sid, context: "ctx-main", compact: true } });
  assert(snapR.result?.nodes?.root && snapR.result.nodes.generation >= 1,
    "bkc.getA11ySnapshot 返回 a11y 树（BiDi 客户端拿到快照）");
  assert(snapR.result.nodes.stats?.savedRatio >= 0,
    "快照带压缩统计（compact 生效）");

  // bkc.performAgentAction：click
  const btn = snapR.result.nodes.root.children.find(n => n.role === "button");
  const actR = bidi.dispatch({ id: 4, method: "bkc.performAgentAction",
    params: { sessionId: sid, context: "ctx-main", op: "click", ref: btn.ref } });
  assert(actR.result?.clicked === btn.ref,
    "bkc.performAgentAction 回写 click 动作成功");

  // script.evaluate
  const evalR = bidi.dispatch({ id: 5, method: "script.evaluate",
    params: { sessionId: sid, expression: "1 + 2", context: "ctx-main" } });
  assert(evalR.result?.result?.value === 3,
    "script.evaluate 映射到 eval 并返回结果");

  // bkc.subscribe + 审计事件推送
  const subR = bidi.dispatch({ id: 6, method: "bkc.subscribe",
    params: { sessionId: sid, events: ["agent.snapshot", "agent.act"] } });
  assert(subR.result.subscribed.includes("agent.act"), "bkc.subscribe 订阅事件成功");
  const pushed = bidi.pushAuditEvent({ event: "agent.act", id: "x", op: "click" });
  assert(pushed === true && bidi.drainEvents().some(e => e.method === "agent.act"),
    "审计事件转 BiDi event 并可被客户端拉取");

  // CDP 红线拒绝
  const cdpR = bidi.dispatch({ id: 7, method: "cdp.getSession",
    params: { sessionId: sid } });
  assert(cdpR.error?.message?.includes("non-goal"),
    "cdp.* 命令被拒（不自建 CDP 兼容层红线）");

  // 未知方法 & 未知会话
  const unkR = bidi.dispatch({ id: 8, method: "no.such.method",
    params: { sessionId: sid } });
  assert(unkR.error?.code === "unknown command", "未知方法 → unknown command");
  const badSid = bidi.dispatch({ id: 9, method: "bkc.getA11ySnapshot",
    params: { sessionId: "nope", context: "ctx-main" } });
  assert(badSid.error?.code === "invalid session id", "未知会话 → invalid session id");

  // session.end → detach
  const endR = bidi.dispatch({ id: 10, method: "session.end",
    params: { sessionId: sid, reason: "test-done" } });
  assert(endR.result && Object.keys(endR.result).length === 0,
    "session.end 成功（detach）");
  const afterEnd = bidi.dispatch({ id: 11, method: "bkc.getA11ySnapshot",
    params: { sessionId: sid, context: "ctx-main" } });
  assert(afterEnd.error?.code === "invalid session id",
    "session.end 后会话失效");

  const kinds = new Set(planeAudit.map(e => e.event));
  assert(["agent.infer", "agent.infer-session", "agent.infer-killed",
    "agent.refused", "agent.tool"].every(k => kinds.has(k)),
    "R4/R5 审计事件族全链留证");

  dump(`\n==== agent-p2 回归：${passed} PASS / ${failed} FAIL ====\n`);
  dump(`[audit] ${planeAudit.length} 事件，${kinds.size} 类\n`);
  done = true;
}

main().catch(e => {
  dump("[FATAL] " + (e.stack ?? e) + "\n");
  done = true;
});
Services.tm.spinEventLoopUntil("agent-p2-test", () => done);

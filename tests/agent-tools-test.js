// BKC Agent P1 工具面回归（xpcshell 特权上下文）
// 覆盖：
//   A. 工具注册表纯逻辑——能力/context 过滤、未知工具、scope 越界、
//      失败归一、内容事实只读、路径穿越拒绝、WebMCP 探测
//   B. 端到端——默认不授权（E_CAP + 审计）、内容工具读取已裁决事实、
//      snapshot.tools 按能力过滤、WebMCP 优先轨、失败 E_TOOL_FAILED
//      且可回退 a11y、scope 越界
let done = false;

const {
  createAgentToolRegistry, createContentFacts, installContentTools,
  installWebMcpTools, probeWebMcpTools,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentTools.sys.mjs"
);
const {
  issueToken, createAgentPlane, createAgentContentFacts,
  installAgentContentFacts, installAgentWebMcpTools,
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
  // ==================== A. 工具注册表纯逻辑 ====================
  dump("---- A. 工具注册表纯逻辑 ----\n");
  const reg = createAgentToolRegistry();
  reg.register("t.echo", { capability: "content.read", kind: "content",
    description: "echo", handler: a => a.value });
  assert(reg.invoke("t.echo", { value: 42 }, { context: "c" }) === 42,
    "工具调用：handler 返回值透传");
  assert(reg.list(["content.read"], "c").some(t => t.name === "t.echo"),
    "list：已授权工具可见");
  assert(!reg.list([], "c").some(t => t.name === "t.echo"),
    "list：未授权能力不泄露工具目录");
  assert(codeOf(() => reg.invoke("unknown.tool", {}, { context: "c" })) === "E_NO_TOOL",
    "未知工具 → E_NO_TOOL");
  assert(reg.size === 1, "注册表计数正确");

  // WebMCP context 绑定
  installWebMcpTools(reg, "ctx-a", [
    { name: "bookFlight", description: "订票" },
  ], (name, args) => ({ booked: name, to: args.to }));
  assert(reg.list(["webmcp"], "ctx-a").some(t => t.name === "webmcp.bookFlight"),
    "WebMCP 工具按注册 context 可见");
  assert(!reg.list(["webmcp"], "ctx-b").some(t => t.name === "webmcp.bookFlight"),
    "WebMCP 工具对别的 context 不可见（scope 隔离）");
  assert(reg.invoke("webmcp.bookFlight", { to: "北京" }, { context: "ctx-a" }).to === "北京",
    "WebMCP 工具调用：args 透传给站点 invoker");
  assert(codeOf(() => reg.invoke("webmcp.bookFlight", {}, { context: "ctx-b" })) === "E_SCOPE",
    "工具 scope 越界 → E_SCOPE");
  assert(reg.unregisterContext("ctx-a") === 1 &&
    !reg.list(["webmcp"], "ctx-a").some(t => t.name === "webmcp.bookFlight"),
    "unregisterContext 清理该 context 工具（防 stale）");

  installWebMcpTools(reg, "ctx-a", [{ name: "boom" }], () => { throw new Error("site failed"); });
  assert(codeOf(() => reg.invoke("webmcp.boom", {}, { context: "ctx-a" })) === "E_TOOL_FAILED",
    "站点工具抛错 → E_TOOL_FAILED（降级可见）");

  // 内容事实与工具
  const facts = createContentFacts();
  facts.setFile("docs/a.txt", "BKC-CONTENT-42");
  facts.setImage("cam0", { width: 4, height: 4, mean: 128 });
  const reg2 = createAgentToolRegistry();
  installContentTools(reg2, facts.providers());
  assert(reg2.invoke("content.readFile", { path: "docs/a.txt" }, { context: "c" }) === "BKC-CONTENT-42",
    "content.readFile 读取已裁决事实");
  assert(reg2.invoke("content.listMounts", {}, { context: "c" }).includes("docs"),
    "content.listMounts 从文件路径推导挂载点");
  assert(reg2.invoke("content.imageStats", { source: "cam0" }, { context: "c" }).width === 4,
    "content.imageStats 读取已准备图像事实");
  assert(codeOf(() => reg2.invoke("content.readFile", { path: "../../etc/passwd" }, { context: "c" })) === "E_INVALID",
    "路径穿越（..）→ E_INVALID");
  assert(codeOf(() => reg2.invoke("content.readFile", { path: "/etc/passwd" }, { context: "c" })) === "E_INVALID",
    "绝对路径 → E_INVALID（只读沙箱内）");
  assert(codeOf(() => reg2.invoke("content.readFile", { path: "none" }, { context: "c" })) === "E_NO_CONTENT",
    "无已准备内容 → E_NO_CONTENT");

  // WebMCP 探测（防御性，兼容演进中的规范）
  const fakeWin = { navigator: { modelContext: {
    tools: [{ name: "t1", description: "d1" }],
    invoke: (n, a) => ({ n, a }),
  } } };
  const probe = probeWebMcpTools(fakeWin);
  assert(probe.present && probe.descriptors.length === 1 &&
    probe.invoker("t1", { x: 1 }).n === "t1",
    "probeWebMcpTools：探测工具描述并构造 invoker");
  assert(probeWebMcpTools({}).present === false,
    "无 navigator.modelContext → present=false（自然回退 a11y）");

  // ==================== B. 端到端 ====================
  dump("---- B. 端到端（Agent plane + 工具轨） ----\n");
  Services.prefs.setBoolPref("bkc.sandbox.agent.enabled", true);
  Services.prefs.setIntPref("bkc.sandbox.agent.maxSessions", 8);
  const auditEvents = [];
  const audit = e => auditEvents.push(e);
  const plane = createAgentPlane({ audit });
  const lastEvent = name => auditEvents.filter(e => e.event === name).pop();

  const facts2 = createAgentContentFacts();
  facts2.setFile("docs/a.txt", "BKC-CONTENT-42");
  facts2.setImage("cam0", { width: 4, height: 4, mean: 128 });
  installAgentContentFacts(facts2);
  installAgentWebMcpTools("ctx-main", [
    { name: "sum", description: "求和" },
  ], (name, args) => Number(args.a) + Number(args.b));

  // 默认令牌：无任何工具能力
  const t1 = issueToken({ contexts: ["ctx-main"], audit });
  const s1 = plane.attach({ token: t1.token }).session;
  const snap1 = s1.rpc("snapshot", { context: "ctx-main" });
  assert(snap1.ok && Array.isArray(snap1.result.tools) && snap1.result.tools.length === 0,
    "默认令牌 snapshot.tools=[]（内容/WebMCP 能力默认不给）");
  const deny = s1.rpc("act", { context: "ctx-main", op: "tool",
    tool: "content.readFile", args: { path: "docs/a.txt" } });
  assert(deny.ok === false && deny.error.code === "E_CAP",
    "未授予 content.read → 工具调用 E_CAP");
  assert(lastEvent("agent.refused")?.tool === "content.readFile",
    "审计 agent.refused 带工具名（拒绝可见）");
  plane.detach(s1.id, "phase-1-done");

  // 授予内容能力
  const t2 = issueToken({ contexts: ["ctx-main"],
    capabilities: ["snapshot", "content.read", "content.image"], audit });
  const s2 = plane.attach({ token: t2.token }).session;
  const snap2 = s2.rpc("snapshot", { context: "ctx-main" });
  const names2 = snap2.result.tools.map(t => t.name);
  assert(names2.includes("content.readFile") && names2.includes("content.imageStats"),
    "snapshot.tools 列出已授权内容工具");
  assert(!names2.includes("webmcp.sum"),
    "未授权 webmcp 能力的站点工具不出现在工具目录");
  const read = s2.rpc("act", { context: "ctx-main", op: "tool",
    tool: "content.readFile", args: { path: "docs/a.txt" } });
  assert(read.ok && read.result === "BKC-CONTENT-42",
    "内容工具端到端读取已裁决事实");
  const img = s2.rpc("act", { context: "ctx-main", op: "tool",
    tool: "content.imageStats", args: { source: "cam0" } });
  assert(img.ok && img.result.width === 4,
    "图像统计工具端到端读取事实");
  const unknown = s2.rpc("act", { context: "ctx-main", op: "tool", tool: "no.such.tool" });
  assert(unknown.ok === false && unknown.error.code === "E_NO_TOOL",
    "端到端未知工具 → E_NO_TOOL");
  assert(auditEvents.some(e => e.event === "agent.tool" && e.kind === "content"),
    "审计 agent.tool 记录 kind=content");
  plane.detach(s2.id, "phase-2-done");

  // WebMCP 优先轨 + 失败降级
  const t3 = issueToken({ contexts: ["ctx-main"],
    capabilities: ["snapshot", "click", "webmcp"], audit });
  const s3 = plane.attach({ token: t3.token }).session;
  const snap3 = s3.rpc("snapshot", { context: "ctx-main" });
  assert(snap3.result.tools.some(t => t.name === "webmcp.sum"),
    "授予 webmcp 后 snapshot.tools 含站点工具");
  const call = s3.rpc("act", { context: "ctx-main", op: "tool",
    tool: "webmcp.sum", args: { a: 2, b: 3 } });
  assert(call.ok && call.result === 5,
    "WebMCP 工具优先轨调用成功（2+3=5）");
  assert(lastEvent("agent.tool")?.kind === "webmcp",
    "审计 agent.tool kind=webmcp");

  installAgentWebMcpTools("ctx-main", [{ name: "boom" }], () => { throw new Error("site failed"); });
  const fail = s3.rpc("act", { context: "ctx-main", op: "tool", tool: "webmcp.boom" });
  assert(fail.ok === false && fail.error.code === "E_TOOL_FAILED",
    "站点工具失败 → E_TOOL_FAILED（不静默）");
  assert(lastEvent("agent.tool-error")?.code === "E_TOOL_FAILED",
    "审计 agent.tool-error 单独留证（降级可见）");
  const btn = snap3.result.root.children.find(n => n.role === "button");
  const back = s3.rpc("act", { context: "ctx-main", op: "click", ref: btn.ref });
  assert(back.ok, "工具失败后回退 a11y 轨仍可用（双轨降级闭环）");
  const outScope = s3.rpc("act", { context: "ctx-other", op: "tool",
    tool: "webmcp.sum", args: { a: 1, b: 1 } });
  assert(outScope.ok === false && outScope.error.code === "E_SCOPE",
    "工具 scope 越界 → E_SCOPE");
  plane.detach(s3.id, "test-done");

  const kinds = new Set(auditEvents.map(e => e.event));
  assert(["agent.refused", "agent.tool", "agent.tool-error", "agent.act"]
    .every(k => kinds.has(k)), "审计新事件族全链留证");

  dump(`\n==== agent-tools 回归：${passed} PASS / ${failed} FAIL ====\n`);
  dump(`[audit] ${auditEvents.length} 事件，${kinds.size} 类\n`);
  done = true;
}

main().catch(e => {
  dump("[FATAL] " + (e.stack ?? e) + "\n");
  done = true;
});
Services.tm.spinEventLoopUntil("agent-tools-test", () => done);

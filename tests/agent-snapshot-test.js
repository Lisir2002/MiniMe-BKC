// BKC Agent 感知增强回归（xpcshell 特权上下文）
// 覆盖：
//   A. 纯函数层——压缩率 ≥40% / 交互节点召回 100% / 文本上卷 /
//      容器穿透 / bounds 省略 / maxDepth 折叠 / 增量 add·update·remove /
//      恢复句柄命中·撞号消歧·签名不存在·数量歧义一律拒绝
//   B. 端到端层——compact/delta 参数透传 / 审计字段 / 导航后旧 ref
//      必须 E_STALE_REF / 显式 restore 命中且单独审计 / restore 失败不静默
let done = false;

const {
  compressTree, snapshotStats, diffTree, countNodes,
  buildRecoveryIndex, recoverRef,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentSnapshot.sys.mjs"
);
const { issueToken, createAgentPlane } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgent.sys.mjs"
);

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; dump("[PASS] " + label + "\n"); }
  else { failed++; dump("[FAIL] " + label + "\n"); }
}
function collect(root) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    out.push(n);
    for (const c of n.children ?? []) walk(c);
  })(root);
  return out;
}
const bounds = (x, y, w, h) => ({ x, y, width: w, height: h });

function fixture() {
  return {
    ref: "r1", role: "document", name: "示例页", states: [],
    bounds: bounds(0, 0, 800, 600),
    children: [
      { ref: "r2", role: "generic", states: [], bounds: bounds(0, 0, 800, 40),
        children: [
          { ref: "r3", role: "statictext", name: "欢迎使用系统",
            states: [], bounds: bounds(8, 8, 200, 20), children: [] },
        ] },
      { ref: "r4", role: "textbox", name: "用户名", value: "",
        states: ["focusable", "editable"], bounds: bounds(8, 48, 240, 28), children: [] },
      { ref: "r5", role: "textbox", name: "密码",
        states: ["focusable", "editable"], bounds: bounds(8, 84, 240, 28), children: [] },
      { ref: "r6", role: "button", name: "登录",
        states: ["focusable"], bounds: bounds(8, 120, 88, 32), children: [] },
      { ref: "r7", role: "link", name: "帮助",
        states: ["focusable"], bounds: bounds(8, 160, 48, 24), children: [] },
    ],
  };
}

async function main() {
  // ==================== A. 纯函数层 ====================
  dump("---- A. snapshot 纯函数 ----\n");
  const raw = fixture();
  const rawNodes = collect(raw);
  const compact = compressTree(raw);
  const stats = snapshotStats(raw, compact);

  assert(stats.savedRatio >= 0.4,
    `压缩率 ≥40%（实测 ${(stats.savedRatio * 100).toFixed(1)}%，${stats.rawBytes}→${stats.compactBytes} 字节）`);
  assert(stats.rawNodes === 7 && stats.keptNodes === 5,
    "节点数 7→5（文本叶子上卷 + 容器穿透）");

  const compactNodes = collect(compact);
  const interactiveRefs = rawNodes
    .filter(n => n.states?.some(s => ["focusable", "editable", "clickable"].includes(s)))
    .map(n => n.ref);
  const compactRefs = new Set(compactNodes.map(n => n.ref));
  assert(interactiveRefs.length === 4 &&
    interactiveRefs.every(r => compactRefs.has(r)),
    "交互节点召回 100%（textbox×2 + button + link 全在）");

  assert(typeof compact.text === "string" && compact.text.includes("欢迎使用系统"),
    "文本上卷：StaticText 内容进入父节点 text，不丢语义");
  assert(!compactNodes.some(n => n.role === "generic" || n.role === "statictext"),
    "噪音节点折叠：generic 容器与 statictext 均不出现在快照中");
  assert(compactNodes.every(n => n.bounds === undefined),
    "compact 默认省略 bounds（act 优先 a11y 动作，坐标仅后备）");

  const withBounds = compressTree(raw, { omitBounds: false });
  assert(collect(withBounds).some(n => !!n.bounds),
    "omitBounds:false 时保留 bounds（可回退坐标点击）");

  const deep = { ref: "d1", role: "document", name: "深树", states: [], children: [] };
  let cur = deep;
  for (let i = 0; i < 5; i++) {
    // 带 name 避免被当作无语义容器穿透——专门验证 maxDepth 折叠分支
    const n = { ref: "d" + (i + 2), role: "generic", name: "第" + (i + 1) + "层",
      states: [], children: [] };
    cur.children.push(n);
    cur = n;
  }
  const folded = compressTree(deep, { maxDepth: 1 });
  assert(JSON.stringify(folded).includes("collapsed"),
    "maxDepth=1 触发子树折叠为 collapsed 计数");

  // 增量：同一棵树无变化 → 空 changes；改值 / 新增 / 删除 → 分类正确
  const noChange = diffTree(raw, fixture());
  assert(noChange.length === 0, "增量：同树无变化 → changes=[]");
  const changed = fixture();
  changed.children[1].value = "alice";
  const oneUpdate = diffTree(raw, changed);
  assert(oneUpdate.length === 1 && oneUpdate[0].op === "update" &&
    oneUpdate[0].ref === "r4",
    "增量：单节点值变化 → 1 条 update（ref=r4）");
  const grown = fixture();
  grown.children.pop(); // 删除 r7（帮助链接）
  grown.children.push({ ref: "r8", role: "button", name: "新增",
    states: ["focusable"], children: [] });
  const diffAdd = diffTree(raw, grown);
  assert(diffAdd.some(c => c.op === "add" && c.ref === "r8") &&
    diffAdd.some(c => c.op === "remove" && c.ref === "r7"),
    "增量：新增 r8 / 删除 r7 → add + remove 分类正确");

  // 恢复句柄：跨导航 ref 全换，按结构签名恢复
  const oldIndex = buildRecoveryIndex(raw);
  const rebuilt = fixture();
  collect(rebuilt).forEach((n, i) => { n.ref = "x" + (i + 1); });
  const newIndex = buildRecoveryIndex(rebuilt);
  assert(recoverRef(oldIndex, newIndex, "r6") === "x6",
    "恢复句柄：旧 r6（登录按钮）跨导航恢复到新树 x6");

  // 撞号消歧：两个同名按钮按文档序恢复，不串位
  const dupOld = fixture();
  dupOld.children.push({ ref: "r9", role: "button", name: "登录",
    states: ["focusable"], children: [] });
  const dupNew = JSON.parse(JSON.stringify(dupOld));
  collect(dupNew).forEach((n, i) => { n.ref = "y" + (i + 1); });
  const dupIdxOld = buildRecoveryIndex(dupOld);
  const dupIdxNew = buildRecoveryIndex(dupNew);
  const recoveredFirst = recoverRef(dupIdxOld, dupIdxNew, "r6");
  const recoveredSecond = recoverRef(dupIdxOld, dupIdxNew, "r9");
  assert(recoveredFirst !== recoveredSecond &&
    recoveredFirst === "y6" && recoveredSecond === "y8",
    "撞号消歧：两个同名按钮按文档序分别恢复，不串位");

  assert(recoverRef(oldIndex, newIndex, "r999") === null,
    "恢复失败：签名不存在 → null（上层显式 E_STALE_REF）");
  // 同名按钮从 2 个变成 1 个 → 签名歧义，必须拒绝而非任选其一
  const fewerDup = { ref: "z1", role: "document", name: "示例页", states: [], children: [
    { ref: "z2", role: "button", name: "登录", states: ["focusable"], children: [] },
  ] };
  assert(recoverRef(dupIdxOld, buildRecoveryIndex(fewerDup), "r6") === null,
    "恢复失败：同签名数量变化（歧义）→ null，宁可拒绝不猜");

  // ==================== B. 端到端层 ====================
  dump("---- B. 端到端（synthetic backend） ----\n");
  Services.prefs.setBoolPref("bkc.sandbox.agent.enabled", true);
  Services.prefs.setIntPref("bkc.sandbox.agent.maxSessions", 8);
  const auditEvents = [];
  const audit = e => auditEvents.push(e);
  const plane = createAgentPlane({ audit });
  const tok = issueToken({ contexts: ["ctx-main"], audit });
  const att = plane.attach({ token: tok.token });
  assert(att.ok === true, "attach 成功");
  const s = att.session;
  const lastEvent = name => auditEvents.filter(e => e.event === name).pop();

  const snap0 = s.rpc("snapshot", { context: "ctx-main" });
  assert(snap0.ok && snap0.result.stats === undefined && !!snap0.result.root,
    "默认 snapshot 返回完整树（无压缩统计），向后兼容");
  const btn0 = snap0.result.root.children.find(n => n.role === "button");

  const snapC = s.rpc("snapshot", { context: "ctx-main", compact: true });
  assert(snapC.ok && !!snapC.result.stats &&
    snapC.result.stats.savedRatio > 0,
    `compact 参数透传：返回 stats（savedRatio=${snapC.result.stats?.savedRatio}）`);
  assert(lastEvent("agent.snapshot")?.compact === true &&
    typeof lastEvent("agent.snapshot")?.savedRatio === "number",
    "审计 agent.snapshot 带 compact/savedRatio");

  const snapCB = s.rpc("snapshot", { context: "ctx-main", compact: true,
    omitBounds: false });
  assert(snapCB.result.root.children.some(n => !!n.bounds),
    "omitBounds:false 端到端生效");

  const d0 = s.rpc("snapshot", { context: "ctx-main", delta: true });
  assert(d0.ok && d0.result.delta === true && Array.isArray(d0.result.changes),
    "delta 参数透传：返回 changes 数组");

  const fillRes = s.rpc("act", { context: "ctx-main", op: "fill",
    ref: snap0.result.root.children.find(n => n.name === "用户名").ref,
    value: "snapshot-agent" });
  assert(fillRes.ok && fillRes.result.filled, "fill 修改节点值");
  const d1 = s.rpc("snapshot", { context: "ctx-main", delta: true });
  assert(d1.result.changes.length === 1 && d1.result.changes[0].op === "update",
    "增量快照只返回 fill 造成的 1 条 update");

  // 导航：旧 ref 默认必须失效；未观察新树时 restore 也不生效
  const nav = s.rpc("act", { context: "ctx-main", op: "navigate",
    url: "https://example.test/next" });
  assert(nav.ok, "navigate 成功");
  const stale = s.rpc("act", { context: "ctx-main", op: "click", ref: btn0.ref });
  assert(stale.ok === false && stale.error.code === "E_STALE_REF",
    "导航后旧 ref → E_STALE_REF（回归保护，不清静默点）");
  const earlyRestore = s.rpc("act", { context: "ctx-main", op: "click",
    ref: btn0.ref, restore: true });
  assert(earlyRestore.ok === false && earlyRestore.error.code === "E_STALE_REF",
    "未快照新树时 restore 不生效（禁止盲恢复）");

  const newSnap = s.rpc("snapshot", { context: "ctx-main" });
  assert(newSnap.ok && newSnap.result.generation === 1,
    "导航后重新 snapshot，建立当前树结构索引");
  const restored = s.rpc("act", { context: "ctx-main", op: "click",
    ref: btn0.ref, restore: true });
  assert(restored.ok === true && restored.result.restored?.original === btn0.ref &&
    !!restored.result.restored?.resolved,
    `显式 restore 命中：旧 ${btn0.ref} → 新 ${restored.result.restored?.resolved}`);
  assert(lastEvent("agent.ref-restored")?.original === btn0.ref,
    "审计 agent.ref-restored 单独留证（降级可见）");

  const badRestore = s.rpc("act", { context: "ctx-main", op: "click",
    ref: "r-does-not-exist", restore: true });
  assert(badRestore.ok === false && badRestore.error.code === "E_STALE_REF",
    "restore 失败 → E_STALE_REF，不静默猜点");

  const e1 = lastEvent("agent.ref-restored");
  assert(e1 && e1.original !== e1.resolved,
    "恢复句柄换号：original ≠ resolved（ref-id 单调不复用）");

  plane.detach(s.id, "test-done");
  dump(`\n==== agent-snapshot 回归：${passed} PASS / ${failed} FAIL ====\n`);
  dump(`[compression] ${stats.rawBytes} → ${stats.compactBytes} 字节，节省 ${(stats.savedRatio * 100).toFixed(1)}%\n`);
  dump(`[audit] ${auditEvents.length} 事件，含 agent.ref-restored\n`);
  done = true;
}

main().catch(e => {
  dump("[FATAL] " + (e.stack ?? e) + "\n");
  done = true;
});
Services.tm.spinEventLoopUntil("agent-snapshot-test", () => done);

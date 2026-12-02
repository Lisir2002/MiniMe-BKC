/* Any copyright is dedicated to the Public Domain.
 * BKC agent 控制面真浏览器端到端：BKCSandboxAgent（协议/令牌/租约/审计）
 * + BKCSandboxAgentA11y（生产 "dom" backend）在真实 tab 上全链闭环。
 *   snapshot（真实 a11y 树）→ act click（a11y 原生动作）→ act fill
 *   （EditableText）→ eval（页面主体）→ navigate（ref 全换号 stale）
 *   → 审计全链。
 */
"use strict";

const { issueToken, createAgentPlane } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgent.sys.mjs"
);
const { registerAgentContext, unregisterAgentContext } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentA11y.sys.mjs"
);

const TEST_URL = "data:text/html,<html><body>" +
  "<button id='b' onclick=\"document.getElementById('out').textContent='clicked'\">点我</button>" +
  "<input id='i' value=''>" +
  "<div id='out'></div>" +
  "<script>window.__counter=42;</script>" +
  "</body></html>";

add_task(async function test_bkc_agent_plane_real_browser() {
  Services.prefs.setBoolPref("bkc.sandbox.agent.enabled", true);
  const a11y = Cc["@mozilla.org/accessibilityService;1"].getService(
    Ci.nsIAccessibilityService);

  const auditEvents = [];
  const plane = createAgentPlane({ audit: e => auditEvents.push(e) });

  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, TEST_URL);
  const browser = tab.linkedBrowser;
  const contentWin = browser.contentWindow;

  // context 登记（声明式授权，登记前对 agent 不存在）
  registerAgentContext("ctx-tab", contentWin);

  // 令牌 → attach（trusted 语义：接入即全权，审计不豁免）
  const token = issueToken({
    contexts: ["ctx-tab"],
    capabilities: ["snapshot", "click", "fill", "navigate", "eval"],
    backend: "dom",
    label: "browser-e2e",
    audit: e => auditEvents.push(e),
  });
  const attached = plane.attach({ token: token.token, agent: "browser-agent" });
  ok(attached.ok, "agent attach with dom backend");
  const s = attached.session;

  // snapshot：真实 a11y 树 + ref 寻址
  let snap = null;
  await BrowserTestUtils.waitForCondition(() => {
    try { snap = s.rpc("snapshot", { context: "ctx-tab" }); return snap.ok; }
    catch { return false; }
  }, "snapshot via real a11y tree", 200, 50);
  ok(snap.ok, "snapshot ok（真实 a11y 树可建）");
  const refs = [];
  (function walk(n) {
    refs.push(n);
    (n.children ?? []).forEach(walk);
  })(snap.result.root);
  const btnNode = refs.find(n => n.role === "button" &&
    String(n.name ?? "").includes("点我"));
  const inputNode = refs.find(n => n.role === "entry");
  ok(btnNode, "snapshot: button accessible with ref " + btnNode?.ref);
  ok(inputNode, "snapshot: input accessible with ref " + inputNode?.ref);

  // act click：a11y 原生动作 → 页面状态变化
  const rClick = s.rpc("act", { context: "ctx-tab", op: "click", ref: btnNode.ref });
  ok(rClick.ok && rClick.result.via === "a11y-doAction",
    "act click via a11y native action");
  await BrowserTestUtils.waitForCondition(() =>
    contentWin.document.getElementById("out").textContent === "clicked",
    "click took effect", 200, 50);

  // act fill：EditableText 原生填表
  const rFill = s.rpc("act", { context: "ctx-tab", op: "fill",
    ref: inputNode.ref, value: "bkc-agent" });
  ok(rFill.ok && rFill.result.via === "a11y-EditableText", "act fill via EditableText");
  await BrowserTestUtils.waitForCondition(() =>
    contentWin.document.getElementById("i").value === "bkc-agent",
    "fill took effect", 200, 50);

  // eval：页面主体求值
  const rEval = s.rpc("eval", { context: "ctx-tab", expression: "window.__counter * 2" });
  ok(rEval.ok && rEval.result.value === 84, "page-principal eval: 42*2=84");

  // eval 未授权时拒绝（另一会话验证能力边界）
  const t2 = issueToken({ contexts: ["ctx-tab"], capabilities: ["snapshot"] });
  // ctx-tab 被占，先 detach 再接
  plane.detach(s.id, "test-phase");
  registerAgentContext("ctx-tab", contentWin);
  const a2 = plane.attach({ token: t2.token, agent: "no-eval-agent" });
  ok(a2.ok, "second agent attach after lease release");
  const rEvalDeny = a2.session.rpc("eval", { context: "ctx-tab", expression: "1" });
  ok(rEvalDeny.ok === false && rEvalDeny.error.code === "E_CAP",
    "eval without capability → E_CAP");
  plane.detach(a2.session.id, "test-phase");
  registerAgentContext("ctx-tab", contentWin);

  // 第三会话（click 能力）验证 navigate → stale ref
  const t3 = issueToken({ contexts: ["ctx-tab"],
    capabilities: ["snapshot", "click", "navigate"] });
  const a3 = plane.attach({ token: t3.token, agent: "nav-agent" });
  ok(a3.ok, "third agent attach");
  const snapA = a3.session.rpc("snapshot", { context: "ctx-tab" });
  const oldBtnRef = (function find(n) {
    if (n.role === "button") return n.ref;
    for (const c of n.children ?? []) { const r = find(c); if (r) return r; }
    return null;
  })(snapA.result.root);
  ok(oldBtnRef, "third session snapshot has button ref");
  const rNav = a3.session.rpc("act", { context: "ctx-tab", op: "navigate",
    url: TEST_URL + "&nav=1" });
  ok(rNav.ok, "navigate accepted");
  await BrowserTestUtils.waitForCondition(() =>
    browser.currentURI.spec.endsWith("&nav=1"), "navigation done", 200, 100);
  const rStale = a3.session.rpc("act", { context: "ctx-tab", op: "click",
    ref: oldBtnRef });
  ok(rStale.ok === false && rStale.error.code === "E_STALE_REF",
    "old ref after navigation → E_STALE_REF（ref 换号，绝不静默错点）");

  // 审计全链
  const kinds = new Set(auditEvents.map(e => e.event));
  for (const k of ["agent.token-issued", "agent.attach", "agent.snapshot",
    "agent.act", "agent.eval", "agent.refused", "agent.stale-ref",
    "agent.detach"]) {
    ok(kinds.has(k), "audit " + k + " present");
  }

  plane.revokeAll("test-end");
  unregisterAgentContext("ctx-tab");
  gBrowser.removeTab(tab);
});

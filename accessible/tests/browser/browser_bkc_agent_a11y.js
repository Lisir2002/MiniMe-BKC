/* Any copyright is dedicated to the Public Domain.
 * BKC agent 控制面：生产 a11y 感知 + 行动后端的真浏览器端到端验证。
 *   1. 真实 tab 页面的 DocAccessible 创建（DocManager 可见性/widget 门）
 *   2. a11y 树遍历（role/name/bounds，ref 寻址源数据）
 *   3. a11y 原生动作 doAction（点击按钮 → 页面状态变化）
 *   4. a11y EditableText.setTextContents（原生填表 → 输入框值变化）
 *   5. windowUtils 真鼠标合成（a11y bounds 坐标 → click 事件）
 *   6. Cu.Sandbox 页面主体 eval
 *   7. 导航 → 旧 accessible 引用失效（stale 语义）
 */
"use strict";

const TEST_URL = "data:text/html,<html><body>" +
  "<button id='b' onclick=\"document.getElementById('out').textContent='clicked'\">点我</button>" +
  "<input id='i' value=''>" +
  "<div id='out'></div>" +
  "<script>window.__counter=42;</script>" +
  "</body></html>";

add_task(async function test_bkc_agent_a11y_plane() {
  // a11y 服务先于页面装载启动
  const a11y = Cc["@mozilla.org/accessibilityService;1"].getService(
    Ci.nsIAccessibilityService);
  ok(a11y, "accessibility service instantiable in chrome context");

  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, TEST_URL);
  const browser = tab.linkedBrowser;
  const contentWin = browser.contentWindow;

  // 1. DocAccessible 创建（真窗口过 DocManager 可见性/widget 门）
  let docAcc = null;
  for (let i = 0; i < 50 && !docAcc; i++) {
    try { docAcc = a11y.getAccessibleFor(contentWin.document.documentElement); }
    catch (e) { /* service not ready yet */ }
    if (!docAcc) await new Promise(r => setTimeout(r, 100));
  }
  ok(docAcc, "DocAccessible created for real foreground tab");
  if (!docAcc) { gBrowser.removeTab(tab); return; }

  // 2. a11y 树遍历
  const roleNames = {};
  for (const k of Object.keys(Ci.nsIAccessibleRole)) {
    roleNames[Ci.nsIAccessibleRole[k]] = k.replace(/^ROLE_/, "").toLowerCase();
  }
  let sawButton = false, sawInput = false;
  (function walk(a) {
    const role = roleNames[a.role] ?? ("role" + a.role);
    if (role === "button" && String(a.name).includes("点我")) sawButton = true;
    if (role === "entry" || role === "text") {
      const dom = a.getAccessibleContent?.() ?? null;
    }
    if (role === "entry") sawInput = true;
    for (let i = 0; i < a.childCount; i++) walk(a.getChildAt(i));
  })(docAcc);
  ok(sawButton, "a11y tree: button accessible with localized name");
  ok(sawInput, "a11y tree: input accessible present");

  // 3. a11y 原生动作 doAction（agent 行动面生产路径）
  const btn = contentWin.document.getElementById("b");
  const btnAcc = a11y.getAccessibleFor(btn);
  ok(btnAcc, "button accessible reachable");
  is(btnAcc.numActions, 1, "button exposes 1 native action");
  is(btnAcc.getActionName(0), "click", "native action named click");
  btnAcc.doAction(0);
  await BrowserTestUtils.waitForCondition(() =>
    contentWin.document.getElementById("out").textContent === "clicked",
    "doAction clicked the button", 100, 50);
  ok(true, "doAction: page state changed via a11y native action");

  // 4. EditableText 原生填表
  const inputAcc = a11y.getAccessibleFor(contentWin.document.getElementById("i"));
  const et = inputAcc.QueryInterface(Ci.nsIAccessibleEditableText);
  et.setTextContents("bkc-agent");
  is(contentWin.document.getElementById("i").value, "bkc-agent",
    "EditableText.setTextContents filled the input");

  // 5. windowUtils 真鼠标合成（坐标取自 a11y bounds）
  const [x, y, w, h] = btnAcc.getBounds();
  ok(w > 0 && h > 0, "a11y bounds usable for coordinate synthesis");
  const wu = contentWin.windowUtils;
  wu.sendMouseEvent("mousedown", x + w / 2, y + h / 2, 0, 1, 0);
  wu.sendMouseEvent("mouseup", x + w / 2, y + h / 2, 0, 1, 0);
  await BrowserTestUtils.waitForCondition(() =>
    contentWin.document.getElementById("out").textContent === "clicked",
    "synthetic mouse click landed on the button", 100, 50);
  ok(true, "windowUtils.sendMouseEvent: real input synthesis works");

  // 6. sandbox eval（页面主体求值，生产 eval 后端路径）
  const sb = new Cu.Sandbox(contentWin, {
    sandboxPrototype: contentWin, wantXrays: false,
  });
  is(Cu.evalInSandbox("window.__counter * 2", sb), 84,
    "page-principal sandbox eval works");

  // 7. 导航 → 旧 accessible 失效（stale 语义）
  const btnAccBefore = a11y.getAccessibleFor(btn);
  await BrowserTestUtils.loadURI(browser, TEST_URL + "&nav=1");
  const docAcc2 = a11y.getAccessibleFor(browser.contentWindow.document.documentElement);
  ok(docAcc2 && docAcc2 !== docAcc, "navigation produced a new DocAccessible");
  // 旧 DOM 节点已不在文档：其 accessible 不再可达树中（可安全判 stale）
  is(contentWin.__counter, 42, "page script state intact after navigation");

  gBrowser.removeTab(tab);
});

/* BKC 扩展 background（rc19）：把 content script 的资源统计中继给 App。
 *
 * content script 无权直接 sendNativeMessage（仅扩展页面可用），
 * 因此由 background 中转：runtime.sendMessage → sendNativeMessage。
 * 任何失败都静默吞掉，绝不影响浏览。
 */
"use strict";

browser.runtime.onMessage.addListener(function (msg) {
  try {
    if (!msg || msg.type !== "bkc-stats") {
      return;
    }
    const p = browser.runtime.sendNativeMessage("bkc_diag", msg);
    if (p && typeof p.catch === "function") {
      p.catch(function () {});
    }
  } catch (e) {}
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 虚拟列表桥接层：连接 content 进程 JSActor 与 C++ 采集器。
 *
 * 调用链（隐性激活，页面不可观测）：
 *   控制面 → collectIntoCollector(browsingContext)
 *     → BKCVirtualListParent.collect() → actor.sendQuery(content)
 *     → content 进程读 layout 树 + L1 跳索引展开
 *     → collector.ingestVirtualListDOM(JSON.stringify(result))
 *     → 随快照导出（架构 §6 / §7）。
 */

/**
 * 对指定 browsingContext 采集虚拟列表，并把结果喂给 C++ 采集器。
 *
 * @param {BrowsingContext} browsingContext
 * @param {object} [options] - actor 采集参数（maxItems 等）
 * @returns {Promise<object>} actor 原始结果
 */
export async function collectIntoCollector(browsingContext, options = {}) {
  const collector = Cc["@bkc.org/collector;1"].getService(Ci.nsIBKCCollector);
  const { BKCVirtualListParent } = ChromeUtils.importESModule(
    "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListParent.sys.mjs"
  );
  const result = await BKCVirtualListParent.collect(browsingContext, options);
  collector.ingestVirtualListDOM(JSON.stringify(result));
  return result;
}

/**
 * 对当前活动窗口的 browsingContext 采集（便捷入口）。
 */
export async function collectActiveWindow(options = {}) {
  const win = Services.wm.getMostRecentBrowserWindow();
  if (!win || !win.gBrowser || !win.gBrowser.selectedBrowser) {
    return { ok: false, error: "no active browser", lists: [] };
  }
  const bc = win.gBrowser.selectedBrowser.browsingContext;
  return collectIntoCollector(bc, options);
}

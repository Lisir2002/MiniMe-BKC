/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC DOM 事件桥接层：连接 content 进程 JSActor 与 C++ 采集器（架构 §7）。
 *
 * 调用链（隐性激活，页面不可观测）：
 *   控制面 → startEventCapture(bc)  → actor handleEvent 缓冲真实交互
 *        → drainEventsIntoCollector(bc)
 *        → BKCDOMEventParent.drain() → collector.ingestDOMEvents(JSON)
 *        → collector.buildBehaviorGraph() 用 DOM 事件优先归因。
 */

const COLLECTOR_CONTRACT = "@bkc.org/collector;1";

function getCollector() {
  return Cc[COLLECTOR_CONTRACT].getService(Ci.nsIBKCCollector);
}

function parentModule() {
  return ChromeUtils.importESModule(
    "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventParent.sys.mjs"
  ).BKCDOMEventParent;
}

/** 开始对指定 browsingContext 捕获 DOM 事件。 */
export async function startEventCapture(browsingContext) {
  const Parent = parentModule();
  return Parent.start(browsingContext);
}

/** 停止捕获（之后事件不再缓冲）。 */
export async function stopEventCapture(browsingContext) {
  const Parent = parentModule();
  return Parent.stop(browsingContext);
}

/**
 * 拉取 content 进程缓冲的事件，回流给 C++ 采集器。
 * @returns {Promise<object>} { ok, count, events }
 */
export async function drainEventsIntoCollector(browsingContext) {
  const Parent = parentModule();
  const result = await Parent.drain(browsingContext);
  const events = result?.events || [];
  const payload = { ok: result?.ok !== false, events };
  try {
    getCollector().ingestDOMEvents(JSON.stringify(payload));
  } catch (_) {
    return { ok: false, count: 0, events, error: "ingest failed" };
  }
  return { ok: payload.ok, count: events.length, events };
}

/** 便捷入口：对当前活动窗口开始捕获。 */
export function startActiveWindowCapture() {
  const win = Services.wm.getMostRecentBrowserWindow();
  const bc = win?.gBrowser?.selectedBrowser?.browsingContext;
  return bc ? startEventCapture(bc) : Promise.resolve({ ok: false, error: "no active browser" });
}

/** 便捷入口：拉取当前活动窗口事件并回流。 */
export function drainActiveWindowIntoCollector() {
  const win = Services.wm.getMostRecentBrowserWindow();
  const bc = win?.gBrowser?.selectedBrowser?.browsingContext;
  return bc
    ? drainEventsIntoCollector(bc)
    : Promise.resolve({ ok: false, count: 0, events: [] });
}

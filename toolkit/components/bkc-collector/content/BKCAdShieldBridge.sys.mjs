/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 广告净化桥接层（v8 架构 §5.6）：连接 content 进程 JSActor 与 C++ 采集器。
 *
 * 调用链：
 *   控制面 → scanIntoCollector(browsingContext)
 *     → BKCAdShieldParent.scan() → actor.sendQuery(content)
 *     → content 进程扫描候选 + 语境错位判定（浏览模式 kill 即隐藏）
 *     → collector.ingestAdShield(JSON.stringify(report))
 *     → 随快照 v8 的 ads 段导出。
 */

import {
  scanCandidates,
  extractCandidatesFromHTML,
} from "moz-src:///toolkit/components/bkc-collector/content/BKCAdShield.sys.mjs";

/**
 * 从 browsingContext 扫描广告候选并 ingest 进采集器。
 * @param {BrowsingContext} browsingContext
 * @param {object} [options] { mode: 'kill'|'flag-only', limit }
 * @returns {Promise<object>} actor 扫描报告
 */
export async function scanIntoCollector(browsingContext, options = {}) {
  const collector = Cc["@bkc.org/collector;1"].getService(Ci.nsIBKCCollector);
  const { BKCAdShieldParent } = ChromeUtils.importESModule(
    "moz-src:///toolkit/components/bkc-collector/content/BKCAdShieldParent.sys.mjs"
  );
  const report = await BKCAdShieldParent.scan(browsingContext, options);
  try {
    collector.activate();
    collector.ingestAdShield(JSON.stringify(report));
  } catch (e) {
    report.ingestError = String(e);
  }
  return report;
}

/**
 * 便捷入口：当前活动窗口。
 */
export async function scanActiveWindow(options = {}) {
  const win = Services.wm.getMostRecentBrowserWindow();
  if (!win || !win.gBrowser || !win.gBrowser.selectedBrowser) {
    return { ok: false, error: "no active browser", results: [] };
  }
  const bc = win.gBrowser.selectedBrowser.browsingContext;
  return scanIntoCollector(bc, options);
}

/**
 * 无浏览器窗口场景（采集管线/测试）：从 HTML 文本直接扫描并 ingest。
 * 用内核 DOMParser 解析，几何信号缺失时由文本/结构证据兜底。
 * @param {string} htmlText 页面 HTML
 * @param {object} [pageInfo] { url, title? }
 * @returns {object} 扫描报告
 */
export function scanHTMLIntoCollector(htmlText, pageInfo = {}) {
  const collector = Cc["@bkc.org/collector;1"].getService(Ci.nsIBKCCollector);
  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  // 无布局环境：宽高属性已在 extractCandidatesFromHTML 中近似；插桩/外链
  // 用简单启发补齐（body 直接子级块 + 外域链接）。
  const cands = extractCandidatesFromHTML(htmlText).map((c) => {
    if (!c.insertedInFlow && c.href) {
      try {
        const u = new URL(c.href, pageInfo.url || "https://page.invalid/");
        c.foreignLink = pageInfo.url ? u.host !== new URL(pageInfo.url).host : true;
      } catch (_) {}
    }
    return c;
  });
  const text = (doc.body && doc.body.textContent || "").slice(0, 8000);
  const report = scanCandidates(cands, { title: pageInfo.title || doc.title || "", text, url: pageInfo.url || "" });
  try {
    collector.activate();
    collector.ingestAdShield(JSON.stringify({ ok: true, source: "html-scan", ...report }));
  } catch (e) {
    report.ingestError = String(e);
  }
  return report;
}

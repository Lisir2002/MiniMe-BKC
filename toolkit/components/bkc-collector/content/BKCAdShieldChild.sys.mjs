/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 广告净化 JSWindowActor（content 进程侧，v8 架构 §5.6）。
 *
 * 运行在 content 进程特权沙箱：扫描插桩式广告候选（块级 a>img / iframe），
 * 按语境错位矩阵判定；kill 判定在真实布局下隐藏 DOM（浏览模式用户功能），
 * 全部候选与证据链回流 C++ 采集器（采集模式旁路打标）。
 * 词库判定全本地运行，不上传任何页面数据。
 */

import {
  scanCandidates,
} from "moz-src:///toolkit/components/bkc-collector/content/BKCAdShield.sys.mjs";

/** 候选选择器：插桩式广告块的典型形态。 */
const CANDIDATE_SELECTORS = [
  "a > img",           // <a><img></a> 横幅（以 a 为候选容器）
  "a img:first-child", // img 在 a 内非首位（含按钮文案）
  "iframe",            // 第三方框架注入
];

/** 内容语义标签：插桩判定的「内容流间隙」参照物。 */
const CONTENT_TAGS = new Set([
  "H1", "H2", "H3", "H4", "H5", "H6", "P", "UL", "OL", "TABLE", "ARTICLE",
]);

/**
 * 候选是否插在内容流间隙：前后兄弟是内容语义块（截图场景：横幅夹在
 * 章节目录与章节列表之间）。
 */
function insertedInFlow(el) {
  const prev = el.previousElementSibling;
  const next = el.nextElementSibling;
  const isContent = (n) => n && CONTENT_TAGS.has(n.tagName);
  if (isContent(prev) && isContent(next)) {
    return true;
  }
  // 横幅与内容块相邻（一侧内容块、一侧也是块级元素）也计插桩。
  if (isContent(prev) && next) {
    return true;
  }
  if (isContent(next) && prev) {
    return true;
  }
  return false;
}

/** 读取一个候选元素 → 快照（几何用真实布局）。 */
function snapshotFromElement(el, hostHost) {
  const rect = el.getBoundingClientRect();
  const img = el.tagName === "IFRAME" ? null : el.querySelector("img");
  const href = el.getAttribute && el.getAttribute("href") || "";
  let foreignLink = false;
  try {
    if (href) {
      const u = new URL(href, el.ownerDocument.location.href);
      foreignLink = u.host !== hostHost;
    }
  } catch (_) {}
  return {
    tag: el.tagName === "IFRAME" ? "iframe" : el.tagName.toLowerCase() + "-img",
    text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200),
    alt: img ? img.getAttribute("alt") || "" : "",
    title: el.getAttribute ? el.getAttribute("title") || "" : "",
    href,
    imgSrc: img ? img.getAttribute("src") || "" : "",
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    insertedInFlow: insertedInFlow(el),
    foreignLink,
    // 供隐藏用：actor 内部字段，不进快照 JSON。
    __el: el,
  };
}

export class BKCAdShieldChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    switch (name) {
      case "BKCAdShield:Scan": {
        const doc = this.document;
        if (!doc || !doc.body) {
          return { ok: false, error: "no document", report: null };
        }
        try {
          const hostHost = doc.location ? doc.location.host : "";
          // 收集候选（去重：a>img 与 a img:first-child 可能命中同一 a）。
          const seen = new Set();
          const cands = [];
          for (const sel of CANDIDATE_SELECTORS) {
            let found = [];
            try {
              found = doc.querySelectorAll(sel);
            } catch (_) {
              continue;
            }
            for (const imgEl of found) {
              const el = imgEl.tagName === "IFRAME" ? imgEl : imgEl.closest("a") || imgEl.parentElement;
              if (!el || seen.has(el) || el === doc.body) {
                continue;
              }
              seen.add(el);
              if (cands.length < (data?.limit ?? 150)) {
                cands.push(snapshotFromElement(el, hostHost));
              }
            }
          }
          // 宿主语境：标题 + 正文样本。
          const pageInfo = {
            title: doc.title || "",
            text: (doc.body.textContent || "").slice(0, 8000),
            url: doc.location ? doc.location.href : "",
          };
          const report = scanCandidates(cands, pageInfo);
          // 浏览模式执行：kill 判定隐藏（用户可感知，这是查杀的本职）。
          let hidden = 0;
          if (data?.mode !== "flag-only") {
            report.candidates.forEach((r, i) => {
              if (r.verdict === "kill") {
                const el = cands[i]?.__el;
                if (el) {
                  try {
                    el.style.setProperty("display", "none", "important");
                    hidden++;
                  } catch (_) {}
                }
              }
            });
          }
          // 剥离内部字段后回流（IPC 可序列化）。
          const cleanCands = cands.map(({ __el, ...rest }) => rest);
          return {
            ok: true,
            hostCategory: report.hostCategory,
            hostEvidence: report.hostEvidence,
            summary: report.summary,
            candidates: cleanCands,
            results: report.candidates,
            hidden,
          };
        } catch (e) {
          return { ok: false, error: String(e), report: null };
        }
      }
      case "BKCAdShield:Ping":
        return { ok: true, pong: true };
    }
    return { ok: false, error: "unknown message: " + name, report: null };
  }
}

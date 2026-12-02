/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 原始直链 JSWindowActor（content 进程侧，v7 架构 §5.4）。
 *
 * 运行在 content 进程特权沙箱：只读搜索结果容器的 DOM 属性（mu/data-url/
 * data-href 等），提取搜索引擎藏在属性里的真实落地直链。
 * 不写 DOM、不注入页面脚本、不发额外网络请求，页面 JS 完全不可观测。
 * JSActor 由 Gecko 内置 WindowGlobal actor 机制承载，页面 JS 无法枚举/访问。
 */

import { extractDirectLinks } from "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLink.sys.mjs";

/**
 * 常见的搜索结果容器选择器（覆盖主流搜索引擎 + 通用兜底）。
 */
const RESULT_SELECTORS = [
  "#content_left .c-container", // 百度 PC
  ".result",                     // Google / 通用
  "[data-hveid]",                // Google
  ".b_algo",                     // Bing
  ".result, .vrwrap",            // 搜狗
  "[data-url], [mu], [data-href]", // 通用：带直链属性的元素
];

/**
 * 从真实 DOM 读取一个结果容器 → 节点快照（只读 getAttribute）。
 */
function snapshotFromElement(el) {
  const attrs = {};
  // 只读取与直链相关的属性，避免把整页属性带过 IPC。
  const names = [
    "mu",
    "data-url",
    "data-href",
    "data-original",
    "data-sourceurl",
    "data-link",
    "url",
    "u",
    "data-rawurl",
    "data-tools",
  ];
  for (const n of names) {
    const v = el.getAttribute && el.getAttribute(n);
    if (v) {
      attrs[n] = v;
    }
  }
  // <h3><a> 的可见标题与 href（href 通常是中转链接，作为 sourceUrl）。
  const a = el.querySelector ? el.querySelector("h3 a, a") : null;
  const title = a
    ? (a.textContent || "").replace(/\s+/g, " ").trim()
    : (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160);
  const href = a ? a.getAttribute("href") || "" : "";
  return { title, attrs, href };
}

export class BKCDirectLinkChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    switch (name) {
      case "BKCDirectLink:Extract": {
        const doc = this.document;
        if (!doc) {
          return { ok: false, error: "no document", links: [] };
        }
        try {
          // 去重后的结果元素集合（一个元素可能命中多个选择器）。
          const elements = new Set();
          for (const sel of RESULT_SELECTORS) {
            let found = [];
            try {
              found = doc.querySelectorAll(sel);
            } catch (_) {
              continue;
            }
            for (const el of found) {
              elements.add(el);
            }
          }
          const snapshots = [];
          for (const el of elements) {
            snapshots.push(snapshotFromElement(el));
            if (snapshots.length >= (data?.limit ?? 200) * 2) {
              break;
            }
          }
          const result = extractDirectLinks(snapshots, {
            limit: data?.limit ?? 200,
          });
          return result;
        } catch (e) {
          return { ok: false, error: String(e), links: [] };
        }
      }
      case "BKCDirectLink:Ping":
        return { ok: true, pong: true };
    }
    return { ok: false, error: "unknown message: " + name, links: [] };
  }
}

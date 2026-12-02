/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 原始直链提取（v7，架构 §5.4）。
 *
 * 背景：搜索引擎（百度/Google/Bing 等）把真实落地 URL 放在结果容器的 DOM
 * 属性里，而可见的 <a href> 是跳转中转链接（baidu.com/link?url=、
 * /url?q=、bing.com/ck/a 等）。本模块在 content 进程特权沙箱中只读这些
 * 属性、提取原始直链：零额外网络请求、不改 DOM、页面 JS 完全不可观测。
 *
 * 本模块是纯算法：只接受普通对象形式的"节点快照"，不引用任何 Gecko/页面
 * 全局，因此可在 Node 下独立单测。真正的 DOM 由 BKCDirectLinkChild actor
 * 在 content 进程读取后转成快照对象喂给这里。
 *
 * 直链属性优先级（命中第一个 http(s) 直链即停）：
 *   mu, data-url, data-href, data-original, data-sourceurl, url, u,
 *   data-url-dest, href（仅当 href 本身不是中转链接时）
 */

/** 已知跳转中转 URL 特征（命中则视为"非直链"）。 */
const REDIRECTOR_PATTERNS = [
  /^https?:\/\/[^/]*\.?baidu\.com\/link\?/i,
  /^https?:\/\/[^/]*\.?baidu\.com\/baidu\.php\?url=/i,
  /^https?:\/\/www\.google\.[^/]+\/url\?/i,
  /^https?:\/\/[^/]*\.?bing\.com\/ck\//i,
  /^https?:\/\/[^/]*\.?baidu\.com\/s\?/i,
  /^https?:\/\/[^/]*\.?so\.com\/link\?/i,
  /\/(?:redirect|jump|goto|out)\?/i,
];

/** 提取直链的候选属性（按优先级）。 */
const DIRECT_ATTRS = [
  "mu",
  "data-url",
  "data-href",
  "data-original",
  "data-sourceurl",
  "data-link",
  "url",
  "u",
  "data-rawurl",
];

/** 判断一个 URL 是否为跳转中转链接。 */
export function isRedirectorURL(url) {
  if (typeof url !== "string") {
    return false;
  }
  return REDIRECTOR_PATTERNS.some(re => re.test(url));
}

/** 是否是可接受的 http(s) 直链。 */
function isDirectHttpURL(url) {
  return (
    typeof url === "string" &&
    /^https?:\/\//i.test(url) &&
    !isRedirectorURL(url)
  );
}

/** 从 URL 取主机名（纯字符串，避免依赖 URL 全局）。 */
export function hostOf(url) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url || "");
  return m ? m[1] : "";
}

/**
 * 从一个结果"节点快照"中提取原始直链。
 *
 * 节点快照 shape（由 actor 从 DOM 读取）：
 *   { title, attrs: { mu, data-url, ... }, href, source }
 * 其中 attrs 是容器元素的相关属性集合，href 是 <h3><a> 的 href。
 *
 * @returns {{title, directUrl, sourceUrl, host, rank, method}|null}
 */
export function extractOneDirectLink(snap, rank) {
  if (!snap) {
    return null;
  }
  const attrs = snap.attrs || {};
  let directUrl = "";
  let method = "dom-attribute";

  // 1) 容器/链接的直链属性（最高优先级）。
  for (const name of DIRECT_ATTRS) {
    const v = attrs[name];
    if (isDirectHttpURL(v)) {
      directUrl = v;
      break;
    }
  }

  // 2) data-tools 里的 JSON 常含 "url"（百度/部分站点）。
  if (!directUrl && typeof attrs["data-tools"] === "string") {
    const m = /["']?url["']?\s*:\s*["'](https?:\/\/[^"']+)["']/.exec(
      attrs["data-tools"]
    );
    if (m && isDirectHttpURL(m[1])) {
      directUrl = m[1];
    }
  }

  // 3) href：本身若是直链（非中转）可用；否则作为 sourceUrl 保留。
  const href = typeof snap.href === "string" ? snap.href : "";
  if (!directUrl && isDirectHttpURL(href)) {
    directUrl = href;
    method = "dom-href";
  }

  const sourceUrl = href || attrs[DIRECT_ATTRS[0]] || "";
  if (!directUrl) {
    return null;
  }
  return {
    title: typeof snap.title === "string" ? snap.title.slice(0, 160) : "",
    directUrl,
    sourceUrl,
    host: hostOf(directUrl),
    rank: rank || 0,
    method,
  };
}

/**
 * 从一组结果节点快照中提取全部原始直链，按 rank 排序、按 directUrl 去重。
 *
 * @param {Array} snapshots 节点快照数组
 * @param {object} [opts]  { limit }
 * @returns {{ok, source, links:[...], count}}
 */
export function extractDirectLinks(snapshots, opts = {}) {
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 200;
  const links = [];
  const seen = new Set();
  let rank = 0;
  for (const snap of Array.isArray(snapshots) ? snapshots : []) {
    // 标题为空视为非结果项（推荐位/广告空槽），跳过。
    if (!snap || !snap.title) {
      continue;
    }
    const one = extractOneDirectLink(snap, ++rank);
    if (!one) {
      rank--; // 没提取到直链不计入 rank。
      continue;
    }
    if (seen.has(one.directUrl)) {
      rank--;
      continue;
    }
    seen.add(one.directUrl);
    links.push(one);
    if (links.length >= limit) {
      break;
    }
  }
  return {
    ok: true,
    source: "dom-attribute",
    links,
    count: links.length,
  };
}

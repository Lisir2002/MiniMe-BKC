/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 资源探测 JSWindowActor（content 进程侧）。
 *
 * 只读统计当前页面上的可获取资源，用于证明“文件/视频/音频/图片”通道
 * 在真实网页上确实被使用，而不是只在诊断页显示“已启用”。
 *
 * 设计约束：
 *   - 只读 DOM（querySelectorAll / getAttribute），不写 DOM、不注入脚本、
 *     不发网络请求，页面 JS 无法观测；
 *   - 返回聚合数字与少量样本，不把整页内容带过 IPC；
 *   - 全部 try/catch，任何失败返回 ok:false，不影响页面。
 */

/** 可下载文件扩展名（按类别归并，避免把普通网页链接误判为文件）。 */
const FILE_EXT = new Set([
  // 文档
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv", "epub",
  "rtf", "odt", "ods",
  // 压缩包
  "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz",
  // 安装包
  "apk", "exe", "msi", "dmg", "pkg", "deb", "rpm", "ipa",
  // 镜像 / 其它
  "iso", "bin", "torrent",
]);

/** 搜索结果容器选择器（与 BKCDirectLinkChild 对齐，覆盖主流引擎）。 */
const RESULT_SELECTORS = [
  "#content_left .c-container", // 百度 PC
  "#content_left .result",      // 百度移动/PC
  ".result",                    // Google / 通用
  "[data-hveid]",               // Google
  ".b_algo",                    // Bing
  ".vrwrap",                    // 搜狗
  ".result-item",               // 通用
  "[data-url][class]",          // 兜底
];

function extOf(url) {
  try {
    const path = url.split("?")[0].split("#")[0];
    const dot = path.lastIndexOf(".");
    if (dot < 0) {
      return "";
    }
    return path.slice(dot + 1).toLowerCase();
  } catch (e) {
    return "";
  }
}

function safeCount(doc, selector) {
  try {
    return doc.querySelectorAll(selector).length;
  } catch (e) {
    return 0;
  }
}

/** 进程级“存活探针已发送”标记（每个 content 进程只发一次）。 */
let gHelloSent = false;

export class BKCResourceProbeChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    switch (name) {
      case "BKCResourceProbe:Scan":
        return this.scan(data || {});
      case "BKCResourceProbe:Search":
        return this.search(data || {});
      default:
        return undefined;
    }
  }

  /**
   * 自触发入口：actor 定义挂了 DOMContentLoaded / pageshow（mozSystemGroup），
   * 每个顶层文档载入完成后自动统计一次并回传 parent，累计进 bkc.diag.media.*。
   *
   * 选择这条链路的原因：GeckoView:FirstContentfulPaint 依赖
   * ContentDelegateChild → Parent 的消息链，在真机上从未到达（rc13–rc17
   * 计数始终为 0）。actor 事件注册是 JSWindowActor 协议自身的能力，
   * 由 ActorManager 直接派发，不经过任何业务模块，是最短的可靠路径。
   */
  handleEvent(event) {
    // actor 实例与文档一一对应，_bkcProbed 保证每页只统计一次。
    if (this._bkcProbed) {
      return;
    }
    this._bkcProbed = true;

    try {
      // 门控默认 true；pref 关闭时零开销。
      let enabled = true;
      try {
        enabled = Services.prefs.getBoolPref("bkc.collector.media.enabled", true);
      } catch (e) {}
      if (!enabled) {
        return;
      }

      // 存活探针：证明 content→parent 消息通道真实可用。
      if (!gHelloSent) {
        gHelloSent = true;
        this.sendAsyncMessage("BKCResourceProbe:Hello", {
          url: String(this.contentWindow?.location?.href || "").slice(0, 300),
        });
      }

      const res = this.scan();
      if (res && res.ok) {
        this.sendAsyncMessage("BKCResourceProbe:Stats", res);
      }
    } catch (e) {}
  }

  /**
   * 统计页面资源：视频/音频/图片元素数，以及可下载文件链接数。
   * 每个页面只做一次聚合，结果随首屏事件回传。
   */
  scan() {
    let doc;
    try {
      doc = this.document;
    } catch (e) {
      doc = null;
    }
    if (!doc) {
      return { ok: false, error: "no document" };
    }

    try {
      // video 元素；<video> 内部常带多个 <source>，只计外层元素。
      let video = safeCount(doc, "video");
      // audio 元素；同时识别 <audio> 之外的页面内联播放器容器不计入，避免误判。
      let audio = safeCount(doc, "audio");
      // 图片：排除 data: 占位与 1x1 埋点（无法区分时按元素计，交给 App 展示）。
      let image = 0;
      try {
        const imgs = doc.querySelectorAll("img");
        // 上限保护：极端页面（数千张图）不必全量遍历，取前 5000 已足够代表。
        const cap = Math.min(imgs.length, 5000);
        for (let i = 0; i < cap; i += 1) {
          const img = imgs[i];
          const src = img.getAttribute("src") || img.getAttribute("data-src") || "";
          if (!src || src.startsWith("data:image/gif")) {
            continue;
          }
          image += 1;
        }
      } catch (e) {
        image = safeCount(doc, "img");
      }

      // 文件链接：<a href> 扩展名命中，或带 download 属性。
      let file = 0;
      const fileSamples = [];
      try {
        const links = doc.querySelectorAll("a[href]");
        // 上限保护：只扫描前 3000 个链接。
        const cap = Math.min(links.length, 3000);
        const seen = new Set();
        for (let i = 0; i < cap; i += 1) {
          const a = links[i];
          const href = a.getAttribute("href") || "";
          if (!href || href.startsWith("#") || href.startsWith("javascript:")) {
            continue;
          }
          const isDownload = a.hasAttribute("download");
          const ext = extOf(href);
          if (!isDownload && !FILE_EXT.has(ext)) {
            continue;
          }
          if (seen.has(href)) {
            continue;
          }
          seen.add(href);
          file += 1;
          if (fileSamples.length < 3) {
            const text = (a.textContent || "").replace(/\s+/g, " ").trim();
            fileSamples.push({
              name: text.slice(0, 60) || ext.toUpperCase() + " 文件",
              url: href.slice(0, 200),
              ext: ext || "unknown",
            });
          }
        }
      } catch (e) {}

      return {
        ok: true,
        video,
        audio,
        image,
        file,
        fileSamples,
        url: String(this.contentWindow?.location?.href || "").slice(0, 300),
      };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  /**
   * 提取搜索结果列表（标题 / 链接 / 来源 host）。
   * 仅在用户从诊断页手动触发时调用，避免无谓开销。
   */
  search({ limit = 12 } = {}) {
    let doc;
    try {
      doc = this.document;
    } catch (e) {
      doc = null;
    }
    if (!doc) {
      return { ok: false, error: "no document", items: [] };
    }

    try {
      const elements = new Set();
      for (const sel of RESULT_SELECTORS) {
        let found = [];
        try {
          found = doc.querySelectorAll(sel);
        } catch (e) {
          continue;
        }
        for (const el of found) {
          elements.add(el);
        }
      }

      const items = [];
      const seenUrl = new Set();
      for (const el of elements) {
        if (items.length >= limit) {
          break;
        }
        // 标题：优先 h3 a / a，回退整块文本。
        const a = el.querySelector ? el.querySelector("h3 a, a[href]") : null;
        const title = (a ? a.textContent : el.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 120);
        if (!title) {
          continue;
        }
        let href = "";
        try {
          href = a ? a.href || a.getAttribute("href") || "" : "";
        } catch (e) {
          href = "";
        }
        if (!href) {
          // 有些引擎把真实地址放在属性里。
          for (const attr of ["mu", "data-url", "data-href", "data-original"]) {
            const v = el.getAttribute && el.getAttribute(attr);
            if (v) {
              href = v;
              break;
            }
          }
        }
        const key = href || title;
        if (seenUrl.has(key)) {
          continue;
        }
        seenUrl.add(key);

        let host = "";
        try {
          host = new URL(href, this.contentWindow?.location?.href).hostname;
        } catch (e) {
          host = "";
        }
        items.push({
          title,
          url: String(href).slice(0, 300),
          host,
        });
      }

      return {
        ok: true,
        count: items.length,
        items,
        url: String(this.contentWindow?.location?.href || "").slice(0, 300),
        title: String(doc.title || "").slice(0, 120),
      };
    } catch (e) {
      return {
        ok: false,
        error: String(e && e.message ? e.message : e),
        items: [],
      };
    }
  }
}

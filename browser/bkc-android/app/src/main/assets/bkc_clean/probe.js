/* BKC 资源探测 content script（rc19，扩展通道）。
 *
 * 背景：内核 JSWindowActor 的 content→parent 消息通道在真机上整体失效
 * （FCP 链与 pageshow 自触发链的计数始终为 0）。而内置扩展的 content
 * script 通道已被六引擎适配长期验证可用，因此统计改走这条官方通道：
 *
 *   页面载入 → probe.js 只读统计 → runtime.sendMessage
 *   → background.js → runtime.sendNativeMessage("bkc_diag", …)
 *   → App MessageDelegate → 写 bkc.diag.* pref → 诊断页展示
 *
 * 约束：只读 DOM，不写 DOM、不发网络请求；全量 try/catch，绝不影响页面。
 */
"use strict";

(function () {
  if (window.__bkcProbeDone) {
    return;
  }
  window.__bkcProbeDone = true;

  const FILE_EXT = new Set([
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv", "epub",
    "rtf", "odt", "ods",
    "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz",
    "apk", "exe", "msi", "dmg", "pkg", "deb", "rpm", "ipa",
    "iso", "bin", "torrent",
  ]);

  const RESULT_SELECTORS = [
    "#content_left .c-container",
    "#content_left .result",
    ".result",
    "[data-hveid]",
    ".b_algo",
    ".vrwrap",
    ".result-item",
  ];

  function extOf(url) {
    try {
      const path = String(url).split("?")[0].split("#")[0];
      const dot = path.lastIndexOf(".");
      return dot < 0 ? "" : path.slice(dot + 1).toLowerCase();
    } catch (e) {
      return "";
    }
  }

  function scan() {
    const out = { video: 0, audio: 0, image: 0, file: 0 };
    try {
      out.video = document.querySelectorAll("video").length;
    } catch (e) {}
    try {
      out.audio = document.querySelectorAll("audio").length;
    } catch (e) {}
    try {
      const imgs = document.querySelectorAll("img");
      const cap = Math.min(imgs.length, 5000);
      for (let i = 0; i < cap; i += 1) {
        const img = imgs[i];
        const src = img.getAttribute("src") || img.getAttribute("data-src") || "";
        if (!src || src.startsWith("data:image/gif")) {
          continue;
        }
        out.image += 1;
      }
    } catch (e) {}
    try {
      const links = document.querySelectorAll("a[href]");
      const cap = Math.min(links.length, 3000);
      const seen = new Set();
      for (let i = 0; i < cap; i += 1) {
        const a = links[i];
        const href = a.getAttribute("href") || "";
        if (!href || href.startsWith("#") || href.startsWith("javascript:")) {
          continue;
        }
        const ext = extOf(href);
        if (!a.hasAttribute("download") && !FILE_EXT.has(ext)) {
          continue;
        }
        if (seen.has(href)) {
          continue;
        }
        seen.add(href);
        out.file += 1;
      }
    } catch (e) {}
    return out;
  }

  function searchResults(limit) {
    const items = [];
    try {
      const elements = new Set();
      for (const sel of RESULT_SELECTORS) {
        let found = [];
        try {
          found = document.querySelectorAll(sel);
        } catch (e) {
          continue;
        }
        for (const el of found) {
          elements.add(el);
        }
        if (elements.size > limit * 3) {
          break;
        }
      }
      const seen = new Set();
      for (const el of elements) {
        if (items.length >= limit) {
          break;
        }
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
        } catch (e) {}
        if (!href) {
          for (const attr of ["mu", "data-url", "data-href", "data-original"]) {
            const v = el.getAttribute && el.getAttribute(attr);
            if (v) {
              href = v;
              break;
            }
          }
        }
        const key = href || title;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        let host = "";
        try {
          host = new URL(href, location.href).hostname;
        } catch (e) {}
        items.push({ title: title, url: String(href).slice(0, 300), host: host });
      }
    } catch (e) {}
    return items;
  }

  function report() {
    try {
      const stats = scan();
      const search = searchResults(12);
      browser.runtime
        .sendMessage({
          type: "bkc-stats",
          stats: stats,
          search: search,
          url: String(location.href).slice(0, 300),
          title: String(document.title || "").slice(0, 120),
        })
        .catch(function () {});
    } catch (e) {}
  }

  if (document.readyState === "interactive" || document.readyState === "complete") {
    setTimeout(report, 300);
  } else {
    window.addEventListener(
      "DOMContentLoaded",
      function () {
        setTimeout(report, 300);
      },
      { once: true }
    );
  }
})();

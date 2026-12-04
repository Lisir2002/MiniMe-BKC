/* BKC Clean 通用脚本：隐藏“引导下载/打开 App”的横幅与浮层。
   原则：宁可漏隐藏，绝不误伤正常搜索结果。
   仅当元素同时满足【结构特征】与【明确下载引导文案】时才隐藏。 */
(function () {
  'use strict';
  if (window.__bkcCleanInstalled) return;
  window.__bkcCleanInstalled = true;

  // 强结构特征：class/id 里明确是 app 下载/推广/浮层的组件
  var STRONG_FEATURE = /(^|[^a-z])(downloadapp|appdownload|download-app|app-download|openapp|open-app|appguide|app-guide|appbanner|app-banner|apppromo|app-promo|downloadbar|download-bar|appdl)([^a-z]|$)/i;

  // 明确的“引导下载/打开 App”文案
  var STRONG_TEXT = [
    /下载.{0,6}(app|客户端|应用)/i,
    /(打开|使用|前往|在).{0,6}(app|客户端)中?打开/i,
    /(立即|点击|免费|马上|急速)下载/i,
    /download\s*(the\s*)?app/i,
    /open\s*(in\s*)?(the\s*)?app/i,
    /get\s*the\s*app/i,
    /app\s*下载/i
  ];

  function hasStrongFeature(el) {
    var id = el.id || '';
    var cls = (typeof el.className === 'string') ? el.className : '';
    return STRONG_FEATURE.test(id + ' ' + cls);
  }

  function hasStrongText(el) {
    var text = (el.innerText || el.textContent || '').trim();
    if (!text || text.length > 80) return false;
    for (var i = 0; i < STRONG_TEXT.length; i++) {
      if (STRONG_TEXT[i].test(text)) return true;
    }
    return false;
  }

  // 必须同时满足强结构特征 + 强文案；且自身不能是 body/html 这类大容器
  function isDownloadPrompt(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body' || tag === 'main' || tag === 'article') return false;
    return hasStrongFeature(el) && hasStrongText(el);
  }

  function hide(el) {
    el.style.setProperty('display', 'none', 'important');
    el.setAttribute('data-bkc-clean', '1');
  }

  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,header,footer,span,a,button');
    for (var i = 0; i < nodes.length; i++) {
      // 关键：只对“是引导下载”的元素执行隐藏（此前此处判断写反，导致整页空白）
      if (isDownloadPrompt(nodes[i])) hide(nodes[i]);
    }
  }

  function run() {
    try { sweep(); } catch (e) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { run(); setTimeout(run, 600); setTimeout(run, 2000); });
  } else {
    run(); setTimeout(run, 600); setTimeout(run, 2000);
  }
  window.addEventListener('load', function () { setTimeout(run, 1200); });

  if (typeof MutationObserver !== 'undefined') {
    var scheduled = false;
    var observer = new MutationObserver(function () {
      if (scheduled) return;
      scheduled = true;
      setTimeout(function () { scheduled = false; run(); }, 300);
    });
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
  }

  window.__bkcCleanSweep = run;
})();

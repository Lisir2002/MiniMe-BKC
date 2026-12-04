/* BKC Clean 通用脚本：隐藏“引导下载/打开 App”的横幅与浮层。
   原则：宁可漏隐藏，绝不误伤正常搜索结果。
   仅当元素同时满足【结构特征】与【明确下载引导文案】时才隐藏。 */
(function () {
  'use strict';
  if (window.__bkcCleanInstalled) return;
  window.__bkcCleanInstalled = true;

  // 强结构特征：class/id 里明确是 app 下载/推广/浮层的组件
  var STRONG_FEATURE = /(^|[^a-z])(downloadapp|appdownload|download-app|app-download|openapp|open-app|appguide|app-guide|appbanner|app-banner|apppromo|app-promo|downloadbar|download-bar|appdl|qb-download|qbdownload|download-banner|downloadbanner|callapp|call-app|guidedownload|guide-download|app-launch|applaunch|sacs|promotebing|bingapp)([^a-z]|$)/i;

  // 明确的“引导下载/打开 App”文案
  var STRONG_TEXT = [
    /下载.{0,6}(app|客户端|应用)/i,
    /(打开|使用|前往|在).{0,6}(app|客户端)中?打开/i,
    /(立即|点击|免费|马上|急速)下载/i,
    /download\s*(the\s*)?app/i,
    /open\s*(in\s*)?(the\s*)?app/i,
    /get\s*the\s*app/i,
    /app\s*下载/i,
    // 实抓搜狗：“打开QQ浏览器，搜更多有用内容 / 立即打开”
    /打开.{0,12}(浏览器|app|客户端)/i,
    /立即打开/i,
    /搜更多有用(内容|资料)/i,
    /下载.{0,12}(浏览器|客户端)/i,
    // 实抓必应：“微软必应 / 智能精准匹配内容，无痕搜索 / 点击下载”
    /点击下载/i,
    /无痕搜索/i,
    /智能精准匹配/i,
    /微软必应/i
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

  // 兜底：浮动定位（fixed/absolute）+ 强引导文案，覆盖服务端下发且 class 无规律的节点。
  var FLOAT_TEXT = /(打开.{0,12}(浏览器|app|客户端)|立即打开|搜更多有用(内容|资料)|下载.{0,12}(客户端|浏览器)|在.{0,8}(app|客户端)中打开|点击下载|无痕搜索|智能精准匹配|微软必应)/i;
  function isFloatingPrompt(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body' || tag === 'main' || tag === 'article') return false;
    var txt = (el.innerText || el.textContent || '').trim();
    if (!txt || txt.length > 100 || !FLOAT_TEXT.test(txt)) return false;
    try {
      var cs = window.getComputedStyle(el);
      return cs.position === 'fixed' || cs.position === 'absolute';
    } catch (e) {
      return false;
    }
  }

  function hide(el) {
    el.style.setProperty('display', 'none', 'important');
    el.setAttribute('data-bkc-clean', '1');
  }

  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,header,footer,span,a,button');
    for (var i = 0; i < nodes.length; i++) {
      // 关键：只对“是引导下载”的元素执行隐藏（此前此处判断写反，导致整页空白）
      if (isDownloadPrompt(nodes[i]) || isFloatingPrompt(nodes[i])) hide(nodes[i]);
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

/* BKC Clean 通用脚本：基于文案 + 结构特征隐藏“引导下载 App”组件。
   搜索结果里的普通链接不受影响：仅隐藏包含下载指令文案、
   且带 app/download/open 等结构特征的横幅/浮层/按钮。 */
(function () {
  'use strict';
  if (window.__bkcCleanInstalled) return;
  window.__bkcCleanInstalled = true;

  // 明确的“引导下载/打开 App”文案（中英）
  var TEXT_PATTERNS = [
    /下载.{0,4}(app|客户端|应用)/i,
    /(打开|使用|前往).{0,4}(app|客户端)/i,
    /(立即|点击|免费|马上)下载/i,
    /download\s*(the\s*)?app/i,
    /open\s*(in\s*)?the\s*app/i,
    /get\s*the\s*app/i,
    /app\s*下载/i
  ];
  // 元素自身需带的结构/语义特征，避免误伤纯文案的搜索结果
  var FEATURE_PATTERN = /(app|download|openapp|客户端|推广|promo|banner|guide|float|toolbar|footer|bar)/i;

  function isDownloadPrompt(el) {
    if (!el || el.nodeType !== 1) return false;
    var id = el.id || '';
    var cls = (typeof el.className === 'string') ? el.className : '';
    var feature = id + ' ' + cls;
    if (!FEATURE_PATTERN.test(feature)) return false;
    var text = (el.innerText || el.textContent || '').trim();
    if (!text || text.length > 60) return false;
    for (var i = 0; i < TEXT_PATTERNS.length; i++) {
      if (TEXT_PATTERNS[i].test(text)) return true;
    }
    return false;
  }

  function hide(el) {
    el.style.setProperty('display', 'none', 'important');
    el.setAttribute('data-bkc-clean', '1');
  }

  function sweep(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var nodes = scope.querySelectorAll('div,section,aside,header,footer,span,a,button');
    for (var i = 0; i < nodes.length; i++) {
      if (!isDownloadPrompt(nodes[i])) hide(nodes[i]);
    }
  }

  function run() {
    try { sweep(document); } catch (e) {}
  }

  // 页面加载各阶段多次清理，覆盖异步插入的推广组件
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
      setTimeout(function () { scheduled = false; run(); }, 250);
    });
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
  }

  window.__bkcCleanSweep = run;
})();

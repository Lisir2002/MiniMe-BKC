/* 搜狗定向清理 */
(function () {
  'use strict';
  var FEATURE = /(downloadapp|appdownload|download-app|app-download|appguide|app-guide|sogou-app|qb-download|qbdownload|download-banner|downloadbanner)/i;
  var TEXT = /(下载搜狗|搜狗APP|搜狗App|立即下载|下载客户端|打开搜狗APP|打开QQ浏览器|立即打开|搜更多有用内容)/i;
  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,footer,a,button');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i], tag = el.tagName.toLowerCase();
      if (tag === 'body' || tag === 'html' || tag === 'main') continue;
      var cls = (typeof el.className === 'string') ? el.className : '';
      var t = (el.innerText || el.textContent || '').trim();
      if (t && t.length <= 60 && FEATURE.test((el.id || '') + ' ' + cls) && TEXT.test(t)) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  }
  setTimeout(sweep, 500); setTimeout(sweep, 1500); setTimeout(sweep, 2800);
})();

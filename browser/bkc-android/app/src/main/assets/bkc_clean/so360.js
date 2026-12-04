/* 360 搜索定向清理 */
(function () {
  'use strict';
  var FEATURE = /(downloadapp|appdownload|download-app|app-download|appguide|app-guide|appdown|so-download)/i;
  var TEXT = /(下载360|360搜索APP|360搜索App|立即下载|下载客户端|打开360APP)/i;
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

/* 百度定向清理：仅隐藏结构上就是 App 下载推广且文案明确的组件 */
(function () {
  'use strict';
  var FEATURE = /(downloadapp|appdownload|download-app|app-download|openapp|appguide|app-guide|s-download|appbar)/i;
  var TEXT = /(下载百度|百度APP|百度App|立即下载|下载客户端|打开百度APP)/i;
  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,header,footer,a,button');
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

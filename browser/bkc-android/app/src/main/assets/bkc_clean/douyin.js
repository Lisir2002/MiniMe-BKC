/* 抖音定向清理：网页版强引导下载/打开 App */
(function () {
  'use strict';
  var FEATURE = /(downloadapp|appdownload|download-app|app-download|openapp|open-app|app-guide|app-guide|open-mask|download-panel|download-bar)/i;
  var TEXT = /(下载抖音|打开抖音|在.{0,6}app.{0,6}打开|立即下载|抖音APP|抖音App)/i;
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
  setTimeout(sweep, 300); setTimeout(sweep, 1000); setTimeout(sweep, 2200); setTimeout(sweep, 3500);
})();

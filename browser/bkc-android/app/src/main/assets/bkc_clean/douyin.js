/* 抖音定向清理：网页版强引导下载/打开 App */
(function () {
  'use strict';
  var RE = /(下载抖音|打开抖音|在.*app.*打开|立即下载|抖音APP|抖音App)/i;
  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,footer,a,button');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var cls = (typeof el.className === 'string') ? el.className : '';
      var t = (el.innerText || el.textContent || '').trim();
      if (t.length <= 60 && RE.test(t) && /(app|download|open|guide|mask|bar|dialog)/i.test((el.id||'')+' '+cls)) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  }
  setTimeout(sweep, 300); setTimeout(sweep, 1000); setTimeout(sweep, 2200);
  window.addEventListener('load', function () { setTimeout(sweep, 800); });
})();

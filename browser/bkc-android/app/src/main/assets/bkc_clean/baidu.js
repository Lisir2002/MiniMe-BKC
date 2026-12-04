/* 百度定向清理 */
(function () {
  'use strict';
  var RE = /(下载百度|百度APP|百度App|立即下载|下载客户端)/;
  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,header,footer,a,button');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var cls = (typeof el.className === 'string') ? el.className : '';
      var t = (el.innerText || el.textContent || '').trim();
      if (t.length <= 50 && RE.test(t) && /(app|download|guide|bar|footer|promo|downloadapp)/i.test((el.id||'')+' '+cls)) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  }
  setTimeout(sweep, 500); setTimeout(sweep, 1500);
  window.addEventListener('load', function () { setTimeout(sweep, 1000); });
})();

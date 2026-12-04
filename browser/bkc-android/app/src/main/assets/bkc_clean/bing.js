/* 必应定向清理：截图中“微软必应…点击下载”横幅 */
(function () {
  'use strict';
  var RE = /(点击下载|立即下载|下载必应|微软必应.{0,20}下载|无痕搜索)/;
  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,footer,a,button');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var cls = (typeof el.className === 'string') ? el.className : '';
      var t = (el.innerText || el.textContent || '').trim();
      var feature = (el.id || '') + ' ' + cls;
      // 同时含“点击下载/无痕搜索”文案与 app/promo/banner 特征
      if (t.length <= 60 && RE.test(t) && /(app|promo|banner|download|b_app|ad)/i.test(feature)) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  }
  setTimeout(sweep, 400); setTimeout(sweep, 1200); setTimeout(sweep, 2600);
  window.addEventListener('load', function () { setTimeout(sweep, 800); });
})();

/* 必应定向清理：截图中“微软必应…点击下载”横幅 */
(function () {
  'use strict';
  var FEATURE = /(b_app|appdownload|downloadapp|app-promo|apppromo|appbanner|app-banner|download|sacs|promotebing|bingapp)/i;
  var TEXT = /(点击下载|立即下载|下载必应|微软必应|无痕搜索|智能精准匹配|下载APP|打开必应|有求必应)/i;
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
  setTimeout(sweep, 400); setTimeout(sweep, 1200); setTimeout(sweep, 2600);
})();

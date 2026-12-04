/* 谷歌定向清理 */
(function () {
  'use strict';
  var RE = /(get the google app|install the app|download the app|下载.*应用)/i;
  function sweep() {
    var nodes = document.querySelectorAll('div,section,aside,footer,a,button');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var t = (el.innerText || el.textContent || '').trim();
      if (t.length <= 60 && RE.test(t)) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  }
  setTimeout(sweep, 500); setTimeout(sweep, 1500);
})();

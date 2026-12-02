/* ============================================================
   BKC Browser — 前端交互逻辑
   纯前端原型：所有浏览能力经 EngineBridge 抽象，后续可映射到
   Gecko 的 Tabbrowser API（addTab / gotoURI / reload / goBack…）。
   ============================================================ */

'use strict';

const $ = (id) => document.getElementById(id);

/* ---------- 内置示例站点（离线可渲染，用于演示） ---------- */
const DEMO_PAGES = {
  'bkc://home': {
    title: 'BKC 起始页',
    html: `<div style="font-family:'Plex Sans',sans-serif;max-width:760px;margin:56px auto;padding:0 24px;color:#241c14">
      <div style="border-left:3px solid #b5651d;padding-left:18px">
        <div style="font-size:11px;letter-spacing:.18em;color:#8a7a68;text-transform:uppercase">Browser Kernel Core</div>
        <h1 style="font-family:'Space Grotesk',sans-serif;font-size:38px;margin:8px 0 4px">欢迎使用 BKC Browser</h1>
        <p style="color:#6b5d4d;font-size:14px">一款基于 Gecko 内核二次开发的浏览器。当前展示的是全新前端界面。</p>
      </div>
      <h2 style="font-family:'Space Grotesk',sans-serif;font-size:18px;margin:40px 0 14px">试一试</h2>
      <p style="font-size:14px;line-height:1.9;color:#4a4034">
        在地址栏输入网址或搜索词，例如 <code style="background:#efe9df;padding:2px 7px;border-radius:4px">example.com</code>、
        <code style="background:#efe9df;padding:2px 7px;border-radius:4px">bkc://demo</code>。<br>
        按 <b>Ctrl+T</b> 新建标签页，<b>Ctrl+L</b> 聚焦地址栏，<b>Ctrl+D</b> 收藏。
      </p>
      <h2 style="font-family:'Space Grotesk',sans-serif;font-size:18px;margin:36px 0 14px">基础功能就绪</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin-top:12px">
        ${['多标签管理','前进/后退/刷新','地址栏与搜索','书签栏','历史记录','下载管理','页面内查找','主题切换','快捷键'].map(x=>
          `<div style="border:1px solid #ddd4c6;border-radius:8px;padding:14px;font-size:13px;color:#4a4034;background:#faf7f2">✓ ${x}</div>`).join('')}
      </div>
    </div>`
  },
  'bkc://demo': {
    title: '演示页面 · 排版测试',
    html: `<article style="font-family:'Plex Sans',sans-serif;max-width:720px;margin:48px auto;padding:0 24px;color:#241c14">
      <div style="font-size:11px;letter-spacing:.12em;color:#b5651d;text-transform:uppercase">Demo / Typography</div>
      <h1 style="font-family:'Space Grotesk',sans-serif;font-size:42px;letter-spacing:-.02em;margin:10px 0 20px">排版的仪器感</h1>
      <p style="font-size:16px;line-height:1.85;color:#4a4034">这是一个用于验证渲染的离线示例页面。浏览器前端负责承载内容，引擎负责渲染与网络——两者通过桥接层解耦。</p>
      <blockquote style="border-left:3px solid #b5651d;margin:28px 0;padding:6px 0 6px 18px;font-size:15px;color:#6b5d4d;font-style:italic">让浏览器长成内核的形状。</blockquote>
      <h2 style="font-family:'Space Grotesk',sans-serif;font-size:22px;margin:32px 0 12px">列表</h2>
      <ol style="line-height:2;color:#4a4034;padding-left:24px"><li>标签与导航</li><li>内容承载</li><li>数据持久化</li></ol>
      <a href="bkc://home" style="color:#b5651d;font-size:14px">← 返回起始页</a>
    </article>`
  }
};

/* 常用快捷站点（点击直达） */
const QUICK_SITES = [
  { name: '起始页', url: 'bkc://home', color: '#b5651d' },
  { name: '演示', url: 'bkc://demo', color: '#4a6b8a' },
  { name: 'Example', url: 'https://example.com', color: '#7a8a4a' },
  { name: 'MDN', url: 'https://developer.mozilla.org', color: '#3a3a3a' },
  { name: 'Wikipedia', url: 'https://www.wikipedia.org', color: '#5a6b7a' },
  { name: 'GitHub', url: 'https://github.com', color: '#4a4a4a' },
];

/* ============================================================
   EngineBridge — 引擎桥接层
   所有导航操作经此，后续替换为 Gecko 通道即可：
     navigate   -> gBrowser.loadURI / TabBrowser.gotoURI
     newTab     -> gBrowser.addTab
     closeTab   -> gBrowser.removeTab
     reload     -> browser.reload
     goBack/Fwd -> browser.goBack / goForward
   ============================================================ */
const EngineBridge = {
  ready: false,
  createFrame() {
    const f = document.createElement('iframe');
    f.className = 'page-frame';
    f.setAttribute('sandbox', 'allow-same-origin allow-scripts allow-forms allow-popups');
    f.setAttribute('referrerpolicy', 'no-referrer');
    return f;
  },
  load(frame, url, onDone) {
    if (DEMO_PAGES[url]) {
      frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#faf8f4">${DEMO_PAGES[url].html}</body></html>`;
      onDone && onDone(true);
    } else {
      frame.src = url;
      frame.onload = () => onDone && onDone(true);
      frame.onerror = () => onDone && onDone(false);
      // 超时兜底（外网站点不可达时仍结束 loading 态）
      setTimeout(() => onDone && onDone(true), 6000);
    }
  },
  findInFrame(frame, text) {
    try {
      const doc = frame.contentDocument;
      if (!doc || !doc.body) return 0;
      const sel = doc.defaultView.getSelection();
      sel.removeAllRanges();
      if (!text) return 0;
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      let node, count = 0, firstRange = null;
      while ((node = walker.nextNode())) {
        const idx = node.nodeValue.toLowerCase().indexOf(text.toLowerCase());
        if (idx >= 0) {
          const r = doc.createRange();
          r.setStart(node, idx); r.setEnd(node, idx + text.length);
          if (!firstRange) firstRange = r;
          count++;
        }
      }
      if (firstRange) { sel.addRange(firstRange); }
      return count;
    } catch (e) { return 0; }
  }
};

/* ============================================================
   数据持久化
   ============================================================ */
const Store = {
  KEY: 'bkc-browser-state',
  data: { bookmarks: [], history: [], downloads: [], settings: { theme: 'dark', homepage: 'bkc://home', showBookmarkBar: true, searchEngine: 'Google' } },
  load() {
    try {
      const raw = localStorage.getItem(this.KEY);
      if (raw) Object.assign(this.data, JSON.parse(raw));
    } catch (e) {}
  },
  save() {
    try { localStorage.setItem(this.KEY, JSON.stringify(this.data)); } catch (e) {}
  }
};

/* ============================================================
   状态
   ============================================================ */
const state = {
  tabs: [],
  activeTabId: null,
  tabSeq: 0,
};

function newTabObj(url) {
  const id = ++state.tabSeq;
  return { id, url, title: DEMO_PAGES[url]?.title || '新标签页', favicon: null, frame: null,
           history: [url], hIndex: 0, loading: false, pinned: false };
}

/* ============================================================
   工具
   ============================================================ */
function classifyInput(raw) {
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith('bkc://')) return { type: 'url', value: s };
  if (/^https?:\/\//i.test(s)) return { type: 'url', value: s };
  if (/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(s)) return { type: 'url', value: 'https://' + s };
  return { type: 'search', value: s };
}

function searchUrl(q) {
  const eng = Store.data.settings.searchEngine;
  const enc = encodeURIComponent(q);
  if (eng === 'Bing') return 'https://www.bing.com/search?q=' + enc;
  if (eng === 'DuckDuckGo') return 'https://duckduckgo.com/?q=' + enc;
  return 'https://www.google.com/search?q=' + enc;
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return url; }
}

function faviconLetter(url) {
  const h = hostOf(url).replace(/^www\./, '');
  return (h[0] || '?').toUpperCase();
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function iconSvg(paths) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  paths.forEach(d => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

/* ============================================================
   标签管理
   ============================================================ */
function renderTabs() {
  const box = $('tabs');
  box.innerHTML = '';
  state.tabs.forEach(t => {
    const tab = el('div', 'tab' + (t.id === state.activeTabId ? ' active' : '') + (t.pinned ? ' pinned' : '') + (t.loading ? ' loading' : ''));
    tab.dataset.id = t.id;
    tab.setAttribute('role', 'tab');

    const fav = el('span', 'tab-favicon');
    if (t.favicon) {
      const badge = el('span', '', t.favicon);
      badge.style.cssText = 'width:12px;height:12px;border-radius:3px;display:grid;place-items:center;font-size:8px;font-weight:700;background:var(--copper-dim);color:var(--bg-sunken)';
      fav.appendChild(badge);
    } else {
      fav.appendChild(iconSvg(['M12 2 L21 7 V17 L12 22 L3 17 V7 Z']));
    }
    tab.appendChild(fav);
    tab.appendChild(el('span', 'tab-title', t.title));
    const close = el('button', 'tab-close', '×');
    close.title = '关闭标签页';
    close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(t.id); });
    tab.appendChild(close);

    tab.addEventListener('click', () => activateTab(t.id));
    tab.addEventListener('contextmenu', (e) => { e.preventDefault(); showCtxMenu(e, t.id); });
    box.appendChild(tab);
  });
}

function addTab(url = Store.data.settings.homepage, activate = true) {
  const t = newTabObj(url);
  state.tabs.push(t);
  if (activate) state.activeTabId = t.id;
  mountFrame(t);
  renderTabs();
  recordHistory(url, t.title);
  return t;
}

function closeTab(id) {
  const idx = state.tabs.findIndex(t => t.id === id);
  if (idx < 0) return;
  const [t] = state.tabs.splice(idx, 1);
  if (t.frame) t.frame.remove();
  if (state.activeTabId === id) {
    const next = state.tabs[idx] || state.tabs[idx - 1] || state.tabs[0];
    state.activeTabId = next ? next.id : null;
    if (!next) addTab(); // 至少保留一个标签
  }
  renderTabs();
  renderFrames();
}

function activateTab(id) {
  state.activeTabId = id;
  renderTabs();
  renderFrames();
  syncUrlbar();
}

function activeTab() { return state.tabs.find(t => t.id === state.activeTabId); }

/* ============================================================
   内容区 / 导航
   ============================================================ */
function mountFrame(t) {
  if (t.frame) return;
  t.frame = EngineBridge.createFrame();
  t.frame.dataset.tabId = t.id;
  $('content').appendChild(t.frame);
  loadTab(t, t.url);
}

function renderFrames() {
  state.tabs.forEach(t => {
    if (t.frame) t.frame.hidden = (t.id !== state.activeTabId);
  });
  renderNewTabOverlay();
}

function renderNewTabOverlay() {
  let nt = $('newtab-page');
  const t = activeTab();
  const isNewTab = t && t.url === 'bkc://newtab';
  if (isNewTab) {
    if (!nt) {
      nt = el('div', 'newtab-page');
      nt.id = 'newtab-page';
      buildNewTabPage(nt);
      $('content').appendChild(nt);
    }
    nt.hidden = false;
  } else if (nt) {
    nt.hidden = true;
  }
}

function buildNewTabPage(nt) {
  const hero = el('div', 'nt-hero');
  const logo = el('div', 'nt-logo');
  logo.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 2 L21 7 V17 L12 22 L3 17 V7 Z"/><path d="M12 7 L16.5 9.5 V14.5 L12 17 L7.5 14.5 V9.5 Z"/></svg>`;
  hero.appendChild(logo);
  const title = el('div', 'nt-title');
  title.innerHTML = 'BKC <span class="accent">Browser</span>';
  hero.appendChild(title);
  hero.appendChild(el('div', 'nt-sub', 'Browser Kernel Core'));
  nt.appendChild(hero);

  const search = el('div', 'nt-search');
  search.appendChild(iconSvg(['M17 11 a6 6 0 1 1 -12 0 a6 6 0 1 1 12 0', 'M15.5 15.5 L20 20']));
  const inp = el('input'); inp.type = 'text'; inp.placeholder = '搜索或输入网址'; inp.id = 'ntInput';
  const go = el('button', '', '搜索');
  const doSearch = () => {
    const q = inp.value.trim(); if (!q) return;
    const c = classifyInput(q);
    navigate(c.type === 'url' ? c.value : searchUrl(c.value));
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  go.addEventListener('click', doSearch);
  search.appendChild(inp); search.appendChild(go);
  nt.appendChild(search);

  const sec = el('div', 'nt-shortcuts');
  sec.appendChild(el('div', 'nt-shortcuts-head', '快捷访问'));
  const grid = el('div', 'nt-grid');
  QUICK_SITES.forEach(s => {
    const tile = el('div', 'nt-tile');
    const ic = el('div', 'tile-icon', s.name[0]);
    ic.style.background = s.color;
    tile.appendChild(ic);
    tile.appendChild(el('div', 'tile-name', s.name));
    tile.addEventListener('click', () => navigate(s.url));
    grid.appendChild(tile);
  });
  sec.appendChild(grid);
  nt.appendChild(sec);
}

function loadTab(t, url, updateHistory = true) {
  t.url = url;
  t.loading = true;
  t.title = DEMO_PAGES[url]?.title || (url === 'bkc://newtab' ? '新标签页' : hostOf(url));
  if (updateHistory) {
    t.history = t.history.slice(0, t.hIndex + 1);
    t.history.push(url);
    t.hIndex = t.history.length - 1;
  }
  if (t.frame) t.frame.hidden = (url === 'bkc://newtab');
  EngineBridge.load(t.frame || document.createElement('iframe'), url, () => {
    t.loading = false;
    renderTabs();
    updateNavButtons();
    $('statusLeft').textContent = '已加载 · ' + hostOf(url);
  });
  renderTabs();
  syncUrlbar();
  updateNavButtons();
  recordHistory(url, t.title);
}

function navigate(url) {
  const t = activeTab();
  if (!t) return;
  loadTab(t, url);
  $('findbar').hidden = true;
}

function goBack() {
  const t = activeTab(); if (!t || t.hIndex <= 0) return;
  t.hIndex--; loadTab(t, t.history[t.hIndex], false);
}
function goForward() {
  const t = activeTab(); if (!t || t.hIndex >= t.history.length - 1) return;
  t.hIndex++; loadTab(t, t.history[t.hIndex], false);
}
function reload() {
  const t = activeTab(); if (!t) return;
  EngineBridge.load(t.frame, t.url, () => { t.loading = false; renderTabs(); });
  t.loading = true; renderTabs();
}

function updateNavButtons() {
  const t = activeTab();
  $('back').disabled = !t || t.hIndex <= 0;
  $('forward').disabled = !t || t.hIndex >= t.history.length - 1;
}

function syncUrlbar() {
  const t = activeTab();
  if (!t) return;
  $('urlInput').value = (t.url === 'bkc://home' || t.url === 'bkc://newtab') ? '' : t.url;
  const bookmarked = Store.data.bookmarks.some(b => b.url === t.url);
  $('starBtn').classList.toggle('on', bookmarked);
}

/* ============================================================
   历史 / 书签 / 下载
   ============================================================ */
function recordHistory(url, title) {
  if (url.startsWith('bkc://newtab')) return;
  const h = Store.data.history;
  const last = h[0];
  if (last && last.url === url) return;
  h.unshift({ url, title, ts: Date.now() });
  if (h.length > 200) h.length = 200;
  Store.save();
}

function renderBookmarkBar() {
  const box = $('bmItems');
  box.innerHTML = '';
  const bms = Store.data.bookmarks;
  if (!bms.length) {
    box.appendChild(el('span', 'bm-empty', '拖动收藏的站点到这里'));
    return;
  }
  bms.forEach(b => {
    const item = el('div', 'bm-item');
    const fav = el('span', 'bm-favicon', faviconLetter(b.url));
    fav.style.background = '#b5651d';
    item.appendChild(fav);
    item.appendChild(el('span', '', b.title));
    item.addEventListener('click', () => navigate(b.url));
    box.appendChild(item);
  });
}

function toggleBookmark() {
  const t = activeTab(); if (!t) return;
  const bms = Store.data.bookmarks;
  const idx = bms.findIndex(b => b.url === t.url);
  if (idx >= 0) {
    bms.splice(idx, 1);
    $('statusLeft').textContent = '已移除书签';
  } else {
    bms.unshift({ url: t.url, title: t.title || hostOf(t.url) });
    $('statusLeft').textContent = '已添加书签';
  }
  Store.save(); renderBookmarkBar(); syncUrlbar();
}

function fmtTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天 ' + d.toTimeString().slice(0, 5);
  return (d.getMonth() + 1) + '/' + d.getDate();
}

function renderSidebar(kind) {
  const title = kind === 'bookmarks' ? '书签' : kind === 'history' ? '历史' : '下载';
  $('sidebarTitle').textContent = title;
  const body = $('sidebarBody');
  body.innerHTML = '';

  if (kind === 'bookmarks') {
    const bms = Store.data.bookmarks;
    if (!bms.length) body.appendChild(el('div', 'bm-empty', '还没有书签。点击地址栏的 ☆ 收藏当前页面。'));
    bms.forEach(b => body.appendChild(makeListRow(faviconLetter(b.url), b.title, b.url, () => navigate(b.url), () => {
      Store.data.bookmarks = Store.data.bookmarks.filter(x => x.url !== b.url);
      Store.save(); renderBookmarkBar(); renderSidebar('bookmarks');
    })));
  } else if (kind === 'history') {
    const h = Store.data.history;
    if (!h.length) body.appendChild(el('div', 'bm-empty', '暂无历史记录。'));
    h.forEach(item => body.appendChild(makeListRow(faviconLetter(item.url), item.title, hostOf(item.url) + ' · ' + fmtTime(item.ts), () => navigate(item.url), () => {
      Store.data.history = Store.data.history.filter(x => x.url !== item.url);
      Store.save(); renderSidebar('history');
    })));
  } else if (kind === 'downloads') {
    const dl = Store.data.downloads;
    if (!dl.length) body.appendChild(el('div', 'bm-empty', '暂无下载。下载的文件会显示在这里。'));
    dl.forEach(item => body.appendChild(makeListRow('↓', item.name, item.size || '已完成 · ' + fmtTime(item.ts), () => {}, () => {
      Store.data.downloads = Store.data.downloads.filter(x => x.id !== item.id);
      Store.save(); renderSidebar('downloads');
    })));
  }
  $('sidebar').hidden = false;
}

function makeListRow(iconText, title, sub, onClick, onDelete) {
  const row = el('div', 'list-row');
  const ic = el('div', 'lr-icon', iconText);
  ic.style.background = '#b5651d';
  row.appendChild(ic);
  const main = el('div', 'lr-main');
  main.appendChild(el('div', 'lr-title', title));
  main.appendChild(el('div', 'lr-url', sub));
  row.appendChild(main);
  const del = el('span', 'lr-del', '×');
  del.addEventListener('click', e => { e.stopPropagation(); onDelete(); });
  row.appendChild(del);
  row.addEventListener('click', onClick);
  return row;
}

/* ============================================================
   地址栏建议
   ============================================================ */
let selectedSuggestion = -1;

function renderSuggestions() {
  const q = $('urlInput').value.trim();
  const box = $('suggestions');
  if (!q) { box.hidden = true; return; }
  const items = [];
  const c = classifyInput(q);
  if (c.type === 'url') {
    items.push({ icon: ['M12 2 L21 7 V17 L12 22 L3 17 V7 Z'], main: c.value, tag: '访问网址', url: c.value });
  } else {
    items.push({ icon: ['M17 11 a6 6 0 1 1 -12 0 a6 6 0 1 1 12 0', 'M15.5 15.5 L20 20'], main: q, tag: '搜索', url: searchUrl(q) });
  }
  // 历史匹配
  Store.data.history.filter(h => h.url.toLowerCase().includes(q.toLowerCase()) || h.title.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 4).forEach(h => {
      items.push({ icon: ['M12 6 V18 M6 12 H18'], main: h.title, tag: hostOf(h.url), url: h.url });
    });
  // 书签匹配
  Store.data.bookmarks.filter(b => b.url.toLowerCase().includes(q.toLowerCase()) || b.title.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 3).forEach(b => {
      items.push({ icon: ['M6 4 H18 V20 L12 15 L6 20 Z'], main: b.title, tag: '书签', url: b.url });
    });

  box.innerHTML = '';
  items.forEach((it, i) => {
    const s = el('div', 'suggestion' + (i === selectedSuggestion ? ' sel' : ''));
    s.appendChild(iconSvg(it.icon));
    s.appendChild(el('span', 's-main', it.main));
    s.appendChild(el('span', 's-tag', it.tag));
    s.addEventListener('mousedown', e => { e.preventDefault(); navigate(it.url); box.hidden = true; });
    box.appendChild(s);
  });
  box.hidden = false;
}

/* ============================================================
   菜单 / 弹层
   ============================================================ */
function popupAt(popup, x, y) {
  closePopups();
  $('overlay').hidden = false;
  popup.hidden = false;
  const w = popup.offsetWidth, h = popup.offsetHeight;
  popup.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
  popup.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
}
function closePopups() {
  $('menuPopup').hidden = true;
  $('ctxPopup').hidden = true;
  $('overlay').hidden = true;
}
function showCtxMenu(e, tabId) {
  $('ctxPopup').dataset.tabId = tabId;
  popupAt($('ctxPopup'), e.clientX, e.clientY);
}

/* ============================================================
   设置页 / 关于
   ============================================================ */
function openSettings(section = 'general') {
  $('settingsPage').hidden = false;
  selectSettingsSection(section);
}
function selectSettingsSection(section) {
  document.querySelectorAll('.sn-item').forEach(b => b.classList.toggle('active', b.dataset.section === section));
  const c = $('settingsContent');
  c.innerHTML = '';
  const s = Store.data.settings;
  if (section === 'general') {
    c.appendChild(el('h2', '', '常规'));
    c.appendChild(el('p', 'sc-desc', '浏览器的基础启动与搜索行为。'));
    c.appendChild(setRow('主页', '启动与点击主页按钮时打开的页面',
      selectInput([['bkc://home','BKC 起始页'],['bkc://newtab','新标签页'],['https://example.com','Example']], s.homepage, v => { s.homepage = v; Store.save(); })));
    c.appendChild(setRow('默认搜索引擎', '地址栏搜索使用的引擎',
      selectInput([['Google','Google'],['Bing','Bing'],['DuckDuckGo','DuckDuckGo']], s.searchEngine, v => { s.searchEngine = v; Store.save(); })));
  } else if (section === 'appearance') {
    c.appendChild(el('h2', '', '外观'));
    c.appendChild(el('p', 'sc-desc', '界面主题与工具栏。'));
    c.appendChild(setRow('主题', '深色或浅色仪器面板',
      toggleBtn(s.theme === 'dark', v => { setTheme(v ? 'dark' : 'light'); s.theme = v ? 'dark' : 'light'; Store.save(); })));
    c.appendChild(setRow('显示书签栏', '在导航栏下方显示书签',
      toggleBtn(s.showBookmarkBar, v => { s.showBookmarkBar = v; Store.save(); applySettings(); })));
  } else if (section === 'privacy') {
    c.appendChild(el('h2', '', '隐私与安全'));
    c.appendChild(el('p', 'sc-desc', '本构建为独立发行版，不接入 Mozilla 遥测与更新服务。'));
    c.appendChild(setRow('搜索建议', '输入时显示本地历史与书签匹配',
      toggleBtn(true, () => {})));
    c.appendChild(setRow('历史记录', '本地保存最近的访问记录（最多 200 条）',
      (() => { const b = el('button', 'set-input', '清空历史'); b.onclick = () => { Store.data.history = []; Store.save(); $('statusLeft').textContent = '历史已清空'; }; return b; })()));
  } else if (section === 'about') {
    c.appendChild(el('h2', '', '关于 BKC Browser'));
    c.appendChild(el('p', 'sc-desc', 'Browser Kernel Core · 163.0a1'));
    const p = el('div', '');
    p.style.cssText = 'font-size:14px;line-height:2;color:var(--ink-dim)';
    p.innerHTML = '基于 Firefox/Gecko 内核二次开发的浏览器内核。<br>前端界面为全新独立实现，通过 EngineBridge 与内核解耦。<br>遵循 MPL 2.0 开源协议。';
    c.appendChild(p);
  }
}
function setRow(label, desc, control) {
  const row = el('div', 'set-row');
  const l = el('div', 'set-label', label);
  l.appendChild(el('small', '', desc));
  row.appendChild(l);
  const ctl = el('div', 'set-control'); ctl.appendChild(control);
  row.appendChild(ctl);
  return row;
}
function selectInput(opts, current, onChange) {
  const sel = el('select', 'set-select');
  opts.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === current) o.selected = true; sel.appendChild(o); });
  sel.onchange = () => onChange(sel.value);
  return sel;
}
function toggleBtn(on, onChange) {
  const t = el('div', 'toggle' + (on ? ' on' : ''));
  t.onclick = () => { t.classList.toggle('on'); onChange(t.classList.contains('on')); };
  return t;
}

/* ============================================================
   主题 / 设置应用
   ============================================================ */
function setTheme(theme) {
  $('browser').dataset.theme = theme;
  document.body.dataset.theme = theme;
  $('themeLabel').textContent = theme === 'dark' ? '深色' : '浅色';
}
function applySettings() {
  const s = Store.data.settings;
  setTheme(s.theme);
  $('bookmarkbar').hidden = !s.showBookmarkBar;
  $('bmBarCheck').textContent = s.showBookmarkBar ? '✓' : '';
}

/* ============================================================
   页面内查找
   ============================================================ */
function openFind() { $('findbar').hidden = false; $('findInput').focus(); }
function doFind() {
  const t = activeTab(); if (!t || !t.frame) return;
  const q = $('findInput').value;
  const n = EngineBridge.findInFrame(t.frame, q);
  $('findCount').textContent = q ? (n ? n + ' 处' : '无结果') : '';
}

/* ============================================================
   事件绑定
   ============================================================ */
function bindEvents() {
  $('newTab').addEventListener('click', () => addTab('bkc://newtab'));
  $('back').addEventListener('click', goBack);
  $('forward').addEventListener('click', goForward);
  $('reload').addEventListener('click', reload);
  $('home').addEventListener('click', () => navigate(Store.data.settings.homepage));
  $('starBtn').addEventListener('click', toggleBookmark);

  const urlInput = $('urlInput');
  urlInput.addEventListener('focus', () => { urlInput.select(); renderSuggestions(); });
  urlInput.addEventListener('input', () => { selectedSuggestion = -1; renderSuggestions(); });
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const items = $('suggestions').querySelectorAll('.suggestion');
      let url;
      if (selectedSuggestion >= 0 && items[selectedSuggestion]) {
        url = items[selectedSuggestion].querySelector('.s-main').textContent;
        const c = classifyInput(url);
        url = c.type === 'url' ? c.value : searchUrl(c.value);
      } else {
        const c = classifyInput(urlInput.value);
        url = c ? (c.type === 'url' ? c.value : searchUrl(c.value)) : null;
      }
      if (url) navigate(url);
      $('suggestions').hidden = true; urlInput.blur();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault(); selectedSuggestion++; renderSuggestions();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); selectedSuggestion = Math.max(-1, selectedSuggestion - 1); renderSuggestions();
    } else if (e.key === 'Escape') {
      $('suggestions').hidden = true; urlInput.blur();
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.urlbar-wrap')) $('suggestions').hidden = true;
    if (!e.target.closest('.popup') && !e.target.closest('#menuBtn')) closePopups();
  });

  $('menuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const r = $('menuBtn').getBoundingClientRect();
    popupAt($('menuPopup'), r.right - 220, r.bottom + 6);
  });
  $('downloadsBtn').addEventListener('click', () => renderSidebar('downloads'));
  $('bookmarksBtn').addEventListener('click', () => renderSidebar('bookmarks'));
  $('sidebarClose').addEventListener('click', () => { $('sidebar').hidden = true; });
  $('findBtn').addEventListener('click', openFind);
  $('findInput').addEventListener('input', doFind);
  $('findClose').addEventListener('click', () => { $('findbar').hidden = true; });
  $('findNext').addEventListener('click', () => { const t = activeTab(); if (t?.frame) try { t.frame.contentWindow.find($('findInput').value); } catch(e){} });
  $('findPrev').addEventListener('click', () => { const t = activeTab(); if (t?.frame) try { t.frame.contentWindow.find($('findInput').value, false, true); } catch(e){} });

  // 主菜单动作
  $('menuPopup').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    handleAction(b.dataset.act); closePopups();
  });
  // 标签右键菜单动作
  $('ctxPopup').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    handleAction(b.dataset.act, $('ctxPopup').dataset.tabId); closePopups();
  });
  $('overlay').addEventListener('click', closePopups);

  $('settingsBack').addEventListener('click', () => { $('settingsPage').hidden = true; });
  document.querySelectorAll('.sn-item').forEach(b => b.addEventListener('click', () => selectSettingsSection(b.dataset.section)));
  $('aboutClose').addEventListener('click', () => { $('aboutPage').hidden = true; });

  // 键盘快捷键
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 't') { e.preventDefault(); addTab('bkc://newtab'); }
    else if (mod && e.key.toLowerCase() === 'w') { e.preventDefault(); if (state.activeTabId) closeTab(state.activeTabId); }
    else if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); $('urlInput').focus(); }
    else if (mod && e.key.toLowerCase() === 'r') { e.preventDefault(); reload(); }
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); toggleBookmark(); }
    else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); renderSidebar('bookmarks'); }
    else if (mod && e.key.toLowerCase() === 'j') { e.preventDefault(); renderSidebar('downloads'); }
    else if (mod && e.key.toLowerCase() === 'h') { e.preventDefault(); renderSidebar('history'); }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
    else if (e.key === 'Escape') { closePopups(); $('findbar').hidden = true; }
  });
}

function handleAction(act, ctxTabId) {
  switch (act) {
    case 'new-tab': addTab('bkc://newtab'); break;
    case 'new-window': window.open(location.href, '_blank'); break;
    case 'close-tab': closeTab(ctxTabId || state.activeTabId); break;
    case 'bookmarks': renderSidebar('bookmarks'); break;
    case 'history': renderSidebar('history'); break;
    case 'downloads': renderSidebar('downloads'); break;
    case 'settings': openSettings(); break;
    case 'toggle-bookmarkbar': Store.data.settings.showBookmarkBar = !Store.data.settings.showBookmarkBar; Store.save(); applySettings(); break;
    case 'theme': setTheme($('browser').dataset.theme === 'dark' ? 'light' : 'dark'); Store.data.settings.theme = $('browser').dataset.theme; Store.save(); break;
    case 'about': $('aboutPage').hidden = false; break;
    case 'reload-tab': { const t = state.tabs.find(x => x.id == ctxTabId); if (t) { activateTab(t.id); reload(); } break; }
    case 'duplicate-tab': { const t = state.tabs.find(x => x.id == ctxTabId); if (t) addTab(t.url); break; }
    case 'pin-tab': { const t = state.tabs.find(x => x.id == ctxTabId); if (t) { t.pinned = !t.pinned; renderTabs(); } break; }
    case 'close-other': { state.tabs.filter(x => x.id != ctxTabId).forEach(x => { if (x.frame) x.frame.remove(); }); state.tabs = state.tabs.filter(x => x.id == ctxTabId); state.activeTabId = ctxTabId; renderTabs(); break; }
  }
}

/* ============================================================
   演示下载（模拟一个下载完成事件）
   ============================================================ */
function demoDownload() {
  Store.data.downloads.unshift({ id: Date.now(), name: 'bkc-handbook.pdf', size: '2.4 MB', ts: Date.now() });
  Store.save();
  $('statusLeft').textContent = '下载完成 · bkc-handbook.pdf';
}

/* ============================================================
   初始化
   ============================================================ */
function init() {
  Store.load();
  applySettings();
  bindEvents();
  addTab('bkc://home');
  renderBookmarkBar();
  updateNavButtons();
  // 首次演示时放一条历史，让历史面板不是空的
  if (!Store.data.history.length) {
    Store.data.history = [
      { url: 'bkc://demo', title: '演示页面 · 排版测试', ts: Date.now() - 3600000 },
      { url: 'bkc://home', title: 'BKC 起始页', ts: Date.now() - 7200000 },
    ];
    Store.save();
  }
}

document.addEventListener('DOMContentLoaded', init);

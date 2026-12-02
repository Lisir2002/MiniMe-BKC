# BKC Browser — 全新独立前端 UI

一款浏览器前端界面的完整原型。**纯 HTML / CSS / JavaScript 实现**，不含任何框架依赖，通过 `EngineBridge` 抽象层与浏览器内核解耦。

## 运行状态

本轮实现的是**基础浏览器功能**（定制能力如 Agent 控制台、沙箱监视器不在本轮范围）。

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 标签管理（新建 / 关闭 / 切换 / 固定 / 复制 / 右键菜单） | ✅ | `app.js` `renderTabs` / `addTab` / `closeTab` |
| 导航（前进 / 后退 / 刷新 / 主页） | ✅ | `app.js` `goBack` / `goForward` / `reload` |
| 地址栏（URL 判定 / 搜索 / 历史+书签建议 / 键盘上下选） | ✅ | `app.js` `classifyInput` / `renderSuggestions` |
| 书签栏 + 书签面板 | ✅ | `app.js` `renderBookmarkBar` / `toggleBookmark` |
| 历史面板 | ✅ | `app.js` `renderSidebar('history')` |
| 下载面板 | ✅ | `app.js` `renderSidebar('downloads')` |
| 页面内查找 | ✅ | `app.js` `openFind` / `doFind` |
| 设置页（常规 / 外观 / 隐私 / 关于） | ✅ | `app.js` `openSettings` |
| 新标签页（搜索框 + 快捷访问） | ✅ | `app.js` `buildNewTabPage` |
| 主菜单 / 键盘快捷键 | ✅ | `app.js` `bindEvents` |
| 主题切换（深色 / 浅色） | ✅ | `app.js` `setTheme` |
| 本地持久化 | ✅ | `app.js` `Store`（localStorage） |

## 运行

需要 HTTP 服务（`localStorage` 与字体加载在 `file://` 下受限）：

```bash
cd bkc-browser-ui
python3 -m http.server 8902
# 浏览器打开 http://127.0.0.1:8902
```

## 设计系统

- **美学**：瑞士工业设计 / 精密仪器感，避免泛 AI 深色霓虹。
- **色彩**：琥珀铜品牌色（`oklch`）+ 暖灰中性色；深色仪器外壳 + 浅色纸张内容区。
- **字体**：Space Grotesk（展示）+ IBM Plex Sans（正文），本地嵌入、离线可用。
- **状态标记**：`[hidden]` 全局强制 `display:none`，避免组件 `display` 覆盖隐藏语义。

## 引擎桥接层（EngineBridge）

所有浏览能力经 `app.js` 的 `EngineBridge` 对象，当前为纯前端实现。接入 Gecko 时按如下映射替换即可，UI 层无需改动：

| EngineBridge 方法 | 当前实现 | Gecko 映射 |
|---|---|---|
| `createFrame()` | `<iframe sandbox>` | `Tabbrowser` 的 `<browser>` 元素 |
| `load(frame, url)` | `srcdoc` / `src` | `gBrowser.loadURI` / `TabBrowser.gotoURI` |
| `findInFrame(frame, text)` | TreeWalker + Selection | `findBar` / 内容进程查找 API |
| `newTab` / `closeTab` | DOM 增删 | `gBrowser.addTab` / `removeTab` |
| `goBack` / `goForward` / `reload` | history 数组 | `browser.goBack` / `goForward` / `reload` |

## 验证

- 成品 BKC 浏览器 headless 加载：截图确认标签栏 / 导航栏 / 地址栏 / 书签栏 / 起始页 / 状态栏均正常渲染，无布局错位。
- Chromium headless 交互测试：标签新建、地址栏导航、收藏、主题切换、设置页、iframe 内容渲染全部 PASS。
- JS 语法检查（`node --check app.js`）通过，控制台无错误。

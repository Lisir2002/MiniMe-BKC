# 内核接入点（增量清单）

本仓库是**完整的 Gecko 源码树**（163.0a1），BKC 增量已就地落在树内。本目录记录"我们改了什么"，
用于上游升级时快速重新叠加，以及评审时核对边界。

## 增量边界

完整内核 = mozilla-central@7281ddf5b237 全量源码 + 本项目的二开增量（2 个组件目录 + 3 处追加式接入点 + 项目层文档/测试）。

## 升级上游时重新叠加

```bash
# 在新底本上应用增量（幂等）
./scripts/apply-overlay.sh /path/to/mozilla-central

# 构建
cd /path/to/mozilla-central && ./mach build
```

脚本是**幂等**的：重复执行不会重复插入。

## 接入点清单（3 处上游文件被修改）

| # | 文件 | 改动 | 内容 |
|---|---|---|---|
| 1 | `toolkit/components/moz.build` | DIRS 增加 2 项 | `"bkc-collector",` `"bkc-sandbox",`（按字母序插在 `bitsdownload` 前） |
| 2 | `modules/libpref/init/all.js` | 追加 prefs 块 | 见 [`prefs-bkc.js`](prefs-bkc.js)（collector 6 项 + sandbox 7 项，默认全 false） |
| 3 | `accessible/tests/browser/browser.toml` | 追加 2 个测试表 | `["browser_bkc_agent_a11y.js"]`、`["browser_bkc_agent_plane.js"]` |

## 组件目录（整体新增，覆盖式复制）

| 路径 | 内容 |
|---|---|
| `toolkit/components/bkc-sandbox/` | 13 个 `.sys.mjs` 模块 + 7 个 guest 脚本 + vendor 微内核 + 设计文档 |
| `toolkit/components/bkc-collector/` | 24 个文件：`BKCCollector.cpp/.h`、`nsIBKCCollector.idl`、`components.conf`、`content/`、`README.md` |

## 仓库为何只排除 .hg 与 obj-*

源码树已完整入库。排除的只有**可再生数据**：`.hg` 版本历史（9.8 GB）与 `obj-*/` 构建产物（11 GB）。
源码本身（5.1 GB / 49.4 万文件）一个不缺，`./mach build` 可直接构建。详见 [`../BASE.md`](../BASE.md) §2。

## 版本兼容

接入点均为**追加式**（新增 DIRS 项、追加 prefs、追加测试表），对上游版本不敏感。
基线与验证版本：mozilla-central **163.0a1**（`7281ddf5b237`）。跨大版本叠加时，
若 `moz.build` 锚点 `"bitsdownload",` 不存在，脚本会报错并提示手动登记。

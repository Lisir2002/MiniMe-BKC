# 内核接入点（Overlay 集成清单）

本仓库是 **Gecko 内核的增量覆盖层（overlay）**，不是完整源码树。把本仓库叠加到
mozilla-central 对应版本上，才构成完整的 MiniMe-BKC 浏览器内核。

## 一键应用

```bash
# 1. 准备底本（见 ../BASE.md）
# 2. 叠加增量
./scripts/apply-overlay.sh /path/to/mozilla-central

# 3. 构建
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

## 为什么需要 overlay 而不是直接放进仓库

见 [`../BASE.md`](../BASE.md) §2：完整 mozilla-central 为 25 GB / 158 万文件，其中
.hg 历史 9.8 GB、构建产物 11 GB，超出 GitHub 单仓库与单次推送的实际承载能力；
且 Gecko 上游本身公开可获取，复制全树无增量价值。

## 版本兼容

接入点均为**追加式**（新增 DIRS 项、追加 prefs、追加测试表），对上游版本不敏感。
基线与验证版本：mozilla-central **163.0a1**（`7281ddf5b237`）。跨大版本叠加时，
若 `moz.build` 锚点 `"bitsdownload",` 不存在，脚本会报错并提示手动登记。

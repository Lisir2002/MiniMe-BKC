# 基线说明（Base）

本仓库是**完整的浏览器内核源码树**，基线为 mozilla-central 163.0a1。这份文档说明版本、增删边界与上游同步方式。

## 1. 基线版本

| 项 | 值 |
|---|---|
| 产品 | Firefox / Gecko（mozilla-central） |
| 版本 | **163.0a1** |
| 基线提交（hg） | **`7281ddf5b237`** |
| 提交时间 | 2026-11-27 17:16 UTC |
| 源码体积 | 5.1 GB / **494,737 个文件** |

## 2. 仓库包含 / 不包含什么

| 内容 | 是否包含 | 原因 |
|---|---|---|
| Gecko 全量源码（`dom/` `layout/` `js/` `netwerk/` `gfx/` … 23 个顶层模块） | ✅ 包含 | 仓库主体，可直接构建 |
| BKC 沙箱 + 采集组件 + 接入点 | ✅ 包含 | 本项目的二开增量（见 `integration/`） |
| 项目文档（评估总账 / 对标 / 评审总览） | ✅ 包含 | `docs/bkc/` |
| `.hg` 版本历史（9.8 GB） | ❌ 排除 | 可再生：`hg clone` 即可获得；且远超 GitHub 承载 |
| `obj-*/` 构建产物（11 GB） | ❌ 排除 | 可再生：`./mach build` 生成；已在 `.gitignore` |
| `__pycache__/`、`node_modules/` 等本地产物 | ❌ 排除 | 机器相关，非源码 |

> 排除项均为**可再生数据**，源码本身无缺失——`./mach build` 可直接构建。

## 3. 构建

```bash
# 首次：安装工具链（macOS/Linux）
./mach bootstrap

# 构建
./mach build

# 运行
./mach run
```

## 4. 上游同步与增量边界

仓库是全量代码，但"我们改了什么"仍可随时核算：

```bash
# 在任意 mozilla-central 树上叠加增量并校验（幂等）
./scripts/apply-overlay.sh /path/to/mozilla-central
```

增量清单（与 `integration/README.md` 一致）：

| 类别 | 路径 |
|---|---|
| 组件 | `toolkit/components/bkc-sandbox/`（沙箱 + 通道 + Agent 控制面） |
| 组件 | `toolkit/components/bkc-collector/`（C++ 采集组件） |
| 接入 | `toolkit/components/moz.build`（DIRS +2） |
| 接入 | `modules/libpref/init/all.js`（prefs 追加） |
| 接入 | `accessible/tests/browser/browser.toml`（测试表 +2） |
| 项目层 | `docs/bkc/`、`tests/`、`integration/`、`scripts/`、`README.md`、`BASE.md` |

升级上游版本时：

1. `hg pull -u` 更新底本（或取新 tag）；
2. 用 `apply-overlay.sh` 把增量重新叠加（脚本幂等，已存在的登记会跳过）；
3. 处理冲突 → 重新构建 → 跑 `tests/` 回归 → 更新本文件的版本号。

## 5. 与上游的差异原则

除上述增量外，Gecko 既有代码**零逻辑改动**。这一约束保证：

- 上游每个版本都能用脚本重新叠加，不必手工合并；
- 评审时可用 `apply-overlay.sh` 快速核对边界；
- 未来若向上游提交，增量可拆成独立 patch。

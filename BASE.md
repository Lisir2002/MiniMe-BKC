# 底本说明（Base）

本仓库是 **Gecko 内核的增量覆盖层**，不是完整 Firefox 源码树。这一节回答"为什么仓库里看不到 `dom/`、`layout/`、`js/` 这些内核源码"。

## 1. 基线版本

| 项 | 值 |
|---|---|
| 产品 | Firefox / Gecko（mozilla-central） |
| 版本 | **163.0a1** |
| 基线提交（hg） | **`7281ddf5b237`** |
| 提交时间 | 2026-11-27 17:16 UTC |
| 源码位置 | 本地开发树 `mozilla-central/`（Mercurial 仓库） |

> 基线提交之后的工作全部是本仓库的增量（组件 + 接入点），未改动 Gecko 任何既有实现逻辑。

## 2. 为什么没有 Gecko 全量源码

这是有意为之，不是漏推。实测数据：

| 指标 | 数值 |
|---|---|
| 完整树体积 | **25 GB** |
| 其中 Mercurial 历史 `.hg` | 9.8 GB |
| 其中构建产物 `obj-*/` | 11 GB |
| 纯源码（不含上述两项） | 5.1 GB |
| 文件数 | **1,578,420** |

对照 GitHub 的实际承载：

- 单文件硬上限 100 MB（Gecko 树内存在超限的测试资源/二进制）
- 仓库建议 < 5 GB、单次 push 建议 < 2 GB
- 全量历史（gecko-dev 镜像的 pack 已 886 MB，仓库体积约 6.2 GB）

**结论**：把 25 GB / 158 万文件推上去既不可行也无价值——Gecko 上游本来就公开（`mozilla-central`、`mozilla/gecko-dev`），复制全树只是重复搬运，评审真正要看的是"你改了什么"。

因此采用业界通行的 **底本 + 增量（overlay）** 模式：

```
完整内核 = mozilla-central@7281ddf5b237（公开底本）
         + 本仓库（overlay：2 个组件目录 + 3 处追加式接入点）
```

## 3. 如何得到可构建的完整内核

```bash
# 方式一：用 overlay 脚本叠加到已有树（推荐，最快）
./scripts/apply-overlay.sh /path/to/mozilla-central
cd /path/to/mozilla-central && ./mach build

# 方式二：从上游取底本后叠加
#   mozilla-central: https://hg.mozilla.org/mozilla-central/  (rev 7281ddf5b237)
#   或 mozilla-unified 引导: ./mach bootstrap
hg clone -r 7281ddf5b237 https://hg.mozilla.org/mozilla-central mozilla-central
./scripts/apply-overlay.sh mozilla-central
```

## 4. 增量范围（可逐项核对）

| 类别 | 路径 | 说明 |
|---|---|---|
| 组件 | `toolkit/components/bkc-sandbox/` | 沙箱 + 通道 + Agent 控制面（13 模块 / 41 文件） |
| 组件 | `toolkit/components/bkc-collector/` | C++ 采集组件（24 文件） |
| 接入 | `toolkit/components/moz.build` | DIRS +2 |
| 接入 | `modules/libpref/init/all.js` | prefs 追加（见 `integration/prefs-bkc.js`） |
| 接入 | `accessible/tests/browser/browser.toml` | 测试表 +2 |

除此之外，Gecko 既有代码**零改动**——这是 overlay 模式能跨版本叠加的前提，也是评审时可以快速验证的边界。

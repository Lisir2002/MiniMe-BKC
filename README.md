# MiniMe-BKC

**基于 Firefox 内核（Gecko / mozilla-central）二次开发的浏览器内核。**

在 Gecko 内部托管 BKC（unkernel wasm 微内核）沙箱，并在其上构建加强流通道与 Agent 控制面：所有能力都带配额、门控、生命周期与审计留证。

| 项 | 内容 |
|---|---|
| 项目定位 | 浏览器内核二开（Gecko 底座 + BKC 沙箱子系统） |
| 底座 | mozilla-central（Firefox / Gecko），组件以 `moz.build` 接入 |
| 二开增量 | `toolkit/components/bkc-sandbox/`（13 模块 + 7 guest 脚本）+ `toolkit/components/bkc-collector/`（C++ 采集组件） |
| 底本 | mozilla-central **163.0a1**（`7281ddf5b237`），叠加方式见 [`BASE.md`](BASE.md) |
| 验证基线 | xpcshell 回归 8 套，**240 PASS / 0 FAIL**（含 DNS 14、端口 8） |
| 文档 | 接口权威文档 + 4 份设计稿 + 评估总账 + Chromium 对标 |

---

## 1. 项目定位

这个项目不是"浏览器里的一个沙箱插件"，而是**一个浏览器内核**：Gecko 的渲染、JS 引擎、网络栈、a11y 全部保留并由我们二开接入新子系统。二开的重心是让内核具备三件原生 Gecko 没有的能力：

1. **可托管的第二内核**——把 unkernel wasm 微内核装进 Gecko，guest 代码在独立内核里执行；
2. **加强流通道**——文件 / 图像 / 影像 / 音频四类载荷各走专属通道，旁路判定 + 配额 + 审计；
3. **Agent 控制面**——内核把自己的无障碍树、页面动作、内容事实暴露给大模型，且治理边界不随信任转移而消失。

## 2. 架构：两个"内核"的关系

```
MiniMe-BKC 浏览器内核（Gecko 二开）
 ├─ 内核 A｜Gecko 底座：mozilla-central 树内构建
 │    渲染 / SpiderMonkey / 网络栈 / a11y 服务：原样保留
 │
 └─ 内核 B｜BKC 微内核沙箱（toolkit/components/bkc-sandbox/）
      ├─ vendor/unkernel/dist/unkernel.wasm   13.5 MB wasm 微内核
      ├─ 宿主层：manifest 校验 → 内核启动 → 通道注入 → 诊断汇聚
      ├─ 通道层：内容流 / 音频 / DNS / 端口桥 / guest 脚本
      └─ 控制面：Agent plane（a11y 后端 / 快照 / 工具 / 推理 / BiDi）
```

**为什么叫"沙箱"而不是普通的进程隔离**：隔离不是靠收窄共享内核的机制（chroot / namespace / seccomp 都是"同一个内核里划边界"），而是**换了一个内核**。guest 只看得见内核 B，DNS 代答、文件挂载、端口发布、脚本执行全部由微内核自治；Gecko 只负责托管与裁决。这也是后面所有治理设计能成立的架构根源。

## 2.1 为什么仓库里没有 Gecko 全量源码

**本仓库是内核的增量覆盖层（overlay），不是完整源码树**——这是刻意设计，不是漏推。实测：完整 mozilla-central 为 **25 GB / 1,578,420 个文件**（其中 `.hg` 历史 9.8 GB、构建产物 11 GB、纯源码 5.1 GB），远超 GitHub 单仓库与单次推送的实际承载；且 Gecko 上游公开可获取，复制全树没有增量价值。

完整的 MiniMe-BKC 内核 = **公开底本 + 本仓库增量**：

```
mozilla-central@7281ddf5b237（163.0a1，公开底本）
  + toolkit/components/bkc-sandbox/      沙箱子系统
  + toolkit/components/bkc-collector/    C++ 采集组件
  + 3 处追加式接入点（moz.build DIRS / prefs / browser.toml）
= MiniMe-BKC 浏览器内核
```

底本获取、增量清单与 `dom/`、`layout/`、`js/` 等上游源码的位置，见 [`BASE.md`](BASE.md)；接入点逐项说明见 [`integration/README.md`](integration/README.md)。Gecko 既有代码**零逻辑改动**——这是 overlay 能跨版本叠加的前提，也是评审时可快速核验的边界。

## 3. 仓库结构

```
MiniMe-BKC/
├── README.md                     本文件
├── BASE.md                       底本版本、为何无全量源码、如何取底本
├── docs/                         项目级文档（评估总账 / 对标 / 评审总览）
├── integration/                  内核接入点清单 + prefs 块
├── scripts/apply-overlay.sh      一键叠加增量到 mozilla-central（幂等）
├── tests/                        xpcshell 回归、基准、浏览器端 mochitest
│   ├── browser/                  目标环境跑的真浏览器 a11y 测试
│   └── README.md                 各套件运行方式与前置条件
└── toolkit/components/
    ├── bkc-sandbox/              沙箱子系统
    │   ├── *.sys.mjs             13 个核心模块（见 §4）
    │   ├── scripts/              7 个 guest 判定/采集脚本
    │   ├── docs/                 接口权威文档 + 4 份设计稿
    │   ├── vendor/unkernel/      vendored 微内核与 SDK
    │   └── moz.build             树内构建登记
    └── bkc-collector/            C++ 采集组件（BKCCollector / IDL / content actor）
```

> 本仓库是 mozilla-central 树内组件的**独立快照**，路径结构保持一致，可直接对照树内源码；正式构建在 mozilla-central 内由 `moz.build` 产出。叠加命令：`./scripts/apply-overlay.sh /path/to/mozilla-central`。

## 4. 能力清单

### 4.1 内核与通道

| 模块 | 能力 | 状态 |
|---|---|---|
| `bkc-collector/`（C++） | 采集组件：`BKCCollector` 主体、`nsIBKCCollector` IDL、content 进程虚拟列表 actor、DOM 采集/直链还原/AdShield/分页采集 | ✅ |
| `BKCSandboxHost.sys.mjs` | 宿主编排：manifest 规范化/校验、内核启动、通道注入、`diagnostics` 汇聚 | ✅ |
| `BKCSandboxShim.sys.mjs` | Gecko ↔ unkernel wasm 桥接（ESM shim、内存/输出/退出） | ✅ |
| `BKCSandboxContent.sys.mjs` | 内容流中枢：`fileMounts`（bytes/url + sha256 + 配额）、`imageJudge`（帧注入）、audio 子中枢、审计 | ✅ |
| `BKCSandboxAudio.sys.mjs` | 音频四通道：A 连续流判定环 / B 样本池预处理 / C 事件脉冲环 / synthetic PCM 源 | ✅ A–C；D 📌 |
| `BKCSandboxNet.sys.mjs` | DNS 三层归位（宿主代答 `getaddrinfo` / 降级探针 / 正负缓存），三态诊断 | ✅ |
| `BKCSandboxPortBridge.sys.mjs` | 会话级端口发布：`PortBroker` / `BridgeClient` / 五条终止路径自动释放 | ✅ |
| `BKCSandboxScripts.sys.mjs` | guest 脚本编排：图像/音频/事件/广告判定，配额、超时、宿主复算对照 | ✅ |

### 4.2 Agent 控制面

| 模块 | 能力 | 状态 |
|---|---|---|
| `BKCSandboxAgent.sys.mjs` | 令牌（单次/TTL）、scope/capabilities、context 租约、JSON-RPC over loopback、kill-switch、`agent.*` 审计 | ✅ |
| `BKCSandboxAgentA11y.sys.mjs` | 生产 DOM backend：真实 a11y 树、ref 全局单调、`E_STALE_REF`、动作回写 | ✅（真机 e2e 见 §8） |
| `BKCSandboxAgentSnapshot.sys.mjs` | 快照压缩（**60% token 节省**）、增量 diff、跨导航恢复句柄 | ✅ |
| `BKCSandboxAgentTools.sys.mjs` | 统一工具注册表：内容采集工具（只读已裁决事实）+ WebMCP 双轨兼容 | ✅ |
| `BKCSandboxAgentInfer.sys.mjs` | guest 推理运行时 PoC：可注入后端、审计、kill-switch 联停 | ✅ PoC |
| `BKCSandboxAgentBiDi.sys.mjs` | WebDriver BiDi 最小适配层，含原生 a11y 快照（Chrome BiDi 结构性缺口） | ✅ PoC |

### 4.3 guest 判定脚本

| 脚本 | 用途 |
|---|---|
| `image-stats.sh` | RGBA 帧统计（均值/极值/非零像素），busybox od+awk |
| `audio-stats.sh` | PCM 统计（RMS/峰值/过零率/静音比/直流偏置） |
| `audio-prep.sh` | 样本增益表 + 静音裁剪点 |
| `event-stats.sh` | 音频事件密度 / 峰值并发 / 响度累积 / 优先级直方图 |
| `adshield-judge.sh` | 广告/追踪判定 |
| `collect-extract.py` | 结构化采集抽取 |
| `py-collector-bootstrap.sh` | Python 采集器引导 |

## 5. 快速开始

### 5.1 获得可构建的完整内核

```bash
# 准备底本（163.0a1 / 7281ddf5b237），详见 BASE.md
hg clone -r 7281ddf5b237 https://hg.mozilla.org/mozilla-central mozilla-central

# 叠加本仓库增量（幂等，可重复执行）
./scripts/apply-overlay.sh /path/to/mozilla-central

# 构建
cd /path/to/mozilla-central && ./mach build
```

脚本完成 5 件事：复制两个组件目录 → DIRS 登记 → prefs 追加 → browser.toml 测试登记 → 复制浏览器端测试。

> 注意：`moz-src:///` 映射到构建产物的 `dist/bin/moz-src/`，该目录下模块可能是**实体副本**。改动源码后需同步（或重新构建），否则运行中的 xpcshell 读到的仍是旧文件。

### 5.2 运行回归

```bash
BIN=<objdir>/dist/bin
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/agent-plane-test.js
```

各套件前置条件与顺序见 [`tests/README.md`](tests/README.md)。

## 6. 回归基线

| 套件 | 覆盖 | 项数 | 结果 |
|---|---|---|---|
| `agent-plane-test.js` | 令牌/scope/能力门控/租约/审计/kill-switch | 49 | PASS |
| `agent-snapshot-test.js` | 压缩/增量/恢复句柄/撞号消歧/失败拒绝 | 31 | PASS |
| `agent-tools-test.js` | 内容工具越权、WebMCP 优先轨与回退 | 36 | PASS |
| `agent-p2-test.js` | 推理端到端 + BiDi 闭环 + 红线拒止 | 51 | PASS |
| `audio-channel-test.js` | 环形覆盖审计、PCM/事件/样本三通道 e2e | 37 | PASS |
| `content-channel-test.js` | 文件 bytes/url/sha/配额 + 图像 shm 统计 | 14 | PASS |
| `dns-channel-test.js` | 三层归位、三态探针、缓存 | 14 | PASS |
| `port-bridge-test.js` | 端口发布、生命周期、五条终止路径 | 8 | PASS |
| **合计** | | **240** | **0 FAIL** |

浏览器端（目标环境执行，需完整浏览器上下文）：

```bash
./mach mochitest --headless accessible/tests/browser/browser_bkc_agent_*.js
```

## 7. 安全与治理模型

信任边界不会因为"允许大模型接管"而消失，只是**从人转移到了内核**：

| 机制 | 设计 |
|---|---|
| 令牌 | 单次使用 + TTL；绑定 scope（context 白名单）与 capabilities |
| 能力 | 默认最小集；`eval` / `content.*` / `webmcp` / `infer` / `audio.*` **默认全不给**，登记 ≠ 授权 |
| 租约 | context 独占，防并发脑争抢同一页面 |
| 审计 | 一个请求一条 `agent.*` 事件；ref 恢复、工具失败、越权单独留痕 |
| kill-switch | `revoke` / `revokeAll` 立即终止会话、桥、模型推理，并释放端口/挂载 |
| 降级可见 | `E_A11Y_UNAVAILABLE` / `E_STALE_REF` / `E_TOOL_FAILED` / `audio.frame-overwritten` 全部显式报错，不伪装成功 |

加强流四原则：**承载升级非策略旁路**、**协议归位**、**降级可见**、**生命周期随会话**。

## 8. 已知边界（诚实声明）

- **生产 a11y 真机 e2e**：开发 VM 的图形栈限制（SWGL framebuffer 失败、xpcshell 无 a11y refresh driver）导致无法本地跑绿，根因与证据见评估报告 §5.17；目标环境跑 mochitest 收尾。
- **音频通道 D（空间参数）与真实采集源**：`captureStream` / `getUserMedia` 需完整浏览器上下文，当前保持设计态 📌。
- **guest 推理**：PoC 用规则分类器验证架构与治理链，真 wasm 模型的算子支持/性能未验证，按止损线不投入。
- **BiDi 适配**：仅最小子集，未接真实 BiDi 客户端 socket，复用现有 loopback JSON-RPC。

## 9. 文档体系

| 文档 | 定位 |
|---|---|
| [`docs/README.md`](docs/README.md) | 文档索引、阅读路径与写作规范 |
| [`BASE.md`](BASE.md) | 底本版本、为何不含 Gecko 全量源码、如何取底本 |
| [`integration/README.md`](integration/README.md) | 内核接入点清单（3 处上游文件 + 2 个组件目录） |
| [`docs/unkernel-复用评估报告.md`](docs/unkernel-复用评估报告.md) | **项目总账**：§1–§5.22 设计、实现、基准、踩坑与结论 |
| [`docs/BKC-内核能力对标Chromium研究方向.md`](docs/BKC-内核能力对标Chromium研究方向.md) | Chromium 逐维对标 + P0/P1/P2 路线（已收口） |
| [`docs/BKC-内核能力对标评审总览.html`](docs/BKC-内核能力对标评审总览.html) | 面向评审的单页总览（可打印） |
| [`docs/BKC-智能采集内核架构设计.md`](docs/BKC-智能采集内核架构设计.md) | 采集内核整体架构设计 |
| [`toolkit/.../docs/BKC-SANDBOX-INTERFACES.md`](toolkit/components/bkc-sandbox/docs/BKC-SANDBOX-INTERFACES.md) | **接口权威说明**：manifest / RPC / 审计事件 |
| [`toolkit/.../docs/BKC-CONTENT-STREAM-DESIGN.md`](toolkit/components/bkc-sandbox/docs/BKC-CONTENT-STREAM-DESIGN.md) | 图像/影像/文件加强流设计 |
| [`toolkit/.../docs/BKC-AUDIO-STREAM-DESIGN.md`](toolkit/components/bkc-sandbox/docs/BKC-AUDIO-STREAM-DESIGN.md) | 音频加强通道设计 v2 |
| [`toolkit/.../docs/BKC-AGENT-PLANE-DESIGN.md`](toolkit/components/bkc-sandbox/docs/BKC-AGENT-PLANE-DESIGN.md) | Agent 控制面设计 |

文档规范（状态标记、编号规则、数据引用要求）见 `docs/README.md` §3。

## 10. 版本状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| 底座 | unkernel 接入、DNS 三层、端口桥、接口文档 | ✅ |
| 采集 | `bkc-collector`：DOM 采集 / 直链还原 / AdShield / 分页采集 | ✅ |
| 加强流 P0–P2 | 文件/图像/影像通道、前后对比与真实基准 | ✅ |
| Agent P0 | 控制面 + a11y 后端 + 49 项回归 | ✅ |
| Agent P1 | AX 快照压缩/增量/恢复、工具面、WebMCP | ✅ |
| Agent P2 | guest 推理 PoC、BiDi 适配 PoC | ✅（止损线内） |
| 对标 P0–P2 | AX 压缩、WebMCP、沙箱工具面、推理/BiDi | ✅ 全部收口 |
| 音频通道 | A/B/C 通道落地；D + 真实采集源 | ✅ / 📌 |

## 11. 许可与归属

- 本仓库组件遵循 mozilla-central 对应许可（MPL 2.0）。
- `vendor/unkernel/` 为第三方发行物，许可见 `vendor/unkernel/LICENSE` 与 `THIRD-PARTY.md`。

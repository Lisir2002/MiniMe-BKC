# MiniMe-BKC — 基于 Firefox 内核二次开发的浏览器内核

本项目是**基于 Mozilla Firefox 内核（Gecko / mozilla-central）二次开发的浏览器内核**。二开的核心增量是 `toolkit/components/bkc-sandbox/` 子系统：在 Gecko 内部托管 **BKC（unkernel wasm 微内核）沙箱**，并在其上构建**加强流通道（文件/图像/影像/音频）、Agent 控制面（无障碍被大模型接管）**，全部能力带配额、门控与审计留证。

## 架构：两个"内核"的关系

```
MiniMe-BKC 浏览器内核（Gecko 二开）
 ├─ Gecko 底座（内核 A）：mozilla-central 树内构建，渲染/JS 引擎/网络栈原样保留
 └─ toolkit/components/bkc-sandbox/  ← 本次二开新增的子系统
      └─ BKC 微内核沙箱（内核 B）：unkernel wasm，被 Gecko 当组件托管
           guest 进程只看得见内核 B：脚本判定、文件挂载、DNS、端口桥都在此执行
```

- **内核 A（浏览器内核）**：Gecko，我们是二开者；沙箱以 `moz.build` 组件形式接入
- **内核 B（微内核）**：unkernel wasm（`vendor/unkernel/`），**沙箱自带独立内核**——这也是名字里"沙箱"区别于 chroot/namespace 式隔离的原因：隔离不是靠共享内核的机制收窄，而是换了一个内核
- 二开产出的能力面：加强流通道（内容流中枢）、Agent 控制面、网络通道（DNS/端口）、音频通道

> 本仓库是对 `mozilla-central` 中 `toolkit/components/bkc-sandbox/` 组件与配套回归的独立快照，便于评审与协作。组件在 mozilla-central 树内随 `moz.build` 构建。

## 目录结构

| 路径 | 内容 |
|---|---|
| `toolkit/components/bkc-sandbox/` | 核心组件：宿主/内核/内容流/网络/Agent 全部模块 + guest 判定脚本 + 设计文档 |
| `tests/` | xpcshell 回归套件（218 项 PASS）、基准脚本、浏览器端 Agent 测试 |
| `docs/` | 评估报告（总账）、Chromium 对标研究方向、评审总览（HTML）、采集内核架构设计 |

## 核心模块（`toolkit/components/bkc-sandbox/`）

| 模块 | 职责 |
|---|---|
| `BKCSandboxHost.sys.mjs` | 宿主编排：manifest 校验、内核启动、内容流/网络/Agent 注入、diagnostics 汇聚 |
| `BKCSandboxShim.sys.mjs` | Gecko ↔ unkernel wasm 内核桥接（ESM shim） |
| `BKCSandboxContent.sys.mjs` | 内容流中枢：文件挂载（fileMounts）、图像帧（imageJudge）、音频维度编排、配额/审计 |
| `BKCSandboxAudio.sys.mjs` | 音频加强通道：连续流判定环（A）、样本池预处理（B）、事件脉冲环（C）、synthetic PCM 源 |
| `BKCSandboxNet.sys.mjs` | 网络通道：DNS 三层归位（宿主代答/降级探针/正负缓存） |
| `BKCSandboxPortBridge.sys.mjs` | 会话级端口发布桥：PortBroker / BridgeClient，生命周期随会话 |
| `BKCSandboxScripts.sys.mjs` | guest 脚本编排：图像/音频/事件/广告判定 runner（配额、超时、宿主复算对照） |
| `BKCSandboxAgent.sys.mjs` | Agent 控制面核心：令牌（单次/TTL）、scope/capabilities、租约、JSON-RPC over loopback、kill-switch |
| `BKCSandboxAgentA11y.sys.mjs` | 生产 a11y 后端：真实 DOM backend、ref 全局单调、E_STALE_REF |
| `BKCSandboxAgentSnapshot.sys.mjs` | AX 快照纯函数：压缩（60% token 节省）、增量 diff、跨导航恢复句柄 |
| `BKCSandboxAgentTools.sys.mjs` | 统一工具注册表：内容采集工具 + WebMCP 双轨兼容 |
| `BKCSandboxAgentInfer.sys.mjs` | guest 推理运行时 PoC（可注入后端，kill-switch 联停） |
| `BKCSandboxAgentBiDi.sys.mjs` | WebDriver BiDi 最小适配层（含 a11y 快照——Chrome BiDi 结构性缺口） |
| `scripts/` | guest 判定脚本（busybox od/awk/python）：`image-stats.sh` `audio-stats.sh` `audio-prep.sh` `event-stats.sh` `adshield-judge.sh` `collect-extract.py` 等 |
| `docs/` | 接口权威文档 `BKC-SANDBOX-INTERFACES.md`、内容流/音频流/Agent 控制面设计稿 |
| `vendor/unkernel/` | vendored unkernel 发行物（wasm 微内核 + SDK） |

## 设计四原则（加强流通道）

1. **承载升级非策略旁路** — 通道增强搬运与判定能力，绝不放宽安全策略
2. **协议归位** — 文件走 mount、图像走帧快照、音频走旁路环，各归其位
3. **降级可见** — 一切失败显式报错留证（`E_A11Y_UNAVAILABLE` / `audio.frame-overwritten`…），不静默伪装成功
4. **生命周期随会话** — 端口、文件、租约全部随会话终止释放

## 回归测试（`tests/`，xpcshell 特权上下文）

```bash
BIN=<objdir>/dist/bin
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/agent-plane-test.js      # 控制面 49 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/agent-snapshot-test.js   # 快照增强 31 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/agent-tools-test.js      # 工具面/WebMCP 36 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/agent-p2-test.js         # 推理/BiDi PoC 51 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/audio-channel-test.js    # 音频通道 37 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/content-channel-test.js  # 内容通道 e2e 14 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/dns-channel-test.js      # DNS 通道 14 项
LD_LIBRARY_PATH=$BIN $BIN/xpcshell tests/port-bridge-test.js      # 端口发布 8 项
```

浏览器端（目标环境，需完整浏览器上下文）：

```bash
./mach mochitest --headless accessible/tests/browser/browser_bkc_agent_*.js
```

当前全量基线：**218 PASS / 0 FAIL**。

## 文档索引

| 文档 | 说明 |
|---|---|
| [docs/unkernel-复用评估报告.md](docs/unkernel-复用评估报告.md) | 项目总账：§1–§5.22 全部设计、实现、基准与踩坑记录 |
| [docs/BKC-内核能力对标Chromium研究方向.md](docs/BKC-内核能力对标Chromium研究方向.md) | 与 Chromium 逐维对标 + P0/P1/P2 研究路线（已全部收口） |
| [docs/BKC-内核能力对标评审总览.html](docs/BKC-内核能力对标评审总览.html) | 面向评审的单页总览（可打印） |
| [toolkit/.../docs/BKC-SANDBOX-INTERFACES.md](toolkit/components/bkc-sandbox/docs/BKC-SANDBOX-INTERFACES.md) | 接口权威说明（全部模块 manifest/RPC/审计事件） |
| [toolkit/.../docs/BKC-CONTENT-STREAM-DESIGN.md](toolkit/components/bkc-sandbox/docs/BKC-CONTENT-STREAM-DESIGN.md) | 图像/影像/文件加强流设计 |
| [toolkit/.../docs/BKC-AUDIO-STREAM-DESIGN.md](toolkit/components/bkc-sandbox/docs/BKC-AUDIO-STREAM-DESIGN.md) | 音频加强通道设计 v2（场景谱系 + 优化三位置 + 四通道族） |
| [toolkit/.../docs/BKC-AGENT-PLANE-DESIGN.md](toolkit/components/bkc-sandbox/docs/BKC-AGENT-PLANE-DESIGN.md) | Agent 控制面设计（信任模型/协议/租约/分期） |

## 已知边界（诚实声明）

- 生产 a11y 后端真浏览器 e2e 受开发 VM 图形栈限制（评估报告 §5.17），目标环境跑 mochitest 收尾
- 真实音频采集源（`captureStream`/`getUserMedia`）与通道 D（空间参数）保持设计态
- guest 推理 PoC 用规则分类器验证架构可行性，真 wasm 模型按止损线不投入

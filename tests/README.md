# 回归测试套件

本目录收纳 BKC 沙箱全部自动化验证。所有 xpcshell 套件在**特权上下文**运行，直接加载 `moz-src:///` 下的组件模块。

## 前置条件

1. **构建产物**：`<objdir>/dist/bin/xpcshell` 可用
2. **模块同步**：`moz-src:///` 映射到 `dist/bin/moz-src/`，该目录下组件可能是**实体副本**——改动源码后必须同步或重新构建，否则测到的是旧代码
3. **沙箱 pref**：套件内自设 `bkc.sandbox.enabled = true`（未设则 `createKernel` 直接被拒）
4. **内容通道 e2e**：需要本地 HTTP 服务提供 `http-blob.bin`

```bash
# 内容 e2e 的本地服务（端口 8899）
python3 -m http.server 8899 --bind 127.0.0.1 --directory /tmp/bkc-content-serve
```

## 套件清单

| 套件 | 覆盖范围 | 项数 | 类型 |
|---|---|---|---|
| `agent-plane-test.js` | 令牌生命周期/scope/能力门控/租约/审计/kill-switch/RPC 错误码 | 49 | 纯逻辑 |
| `agent-snapshot-test.js` | 快照压缩/文本上卷/增量 diff/恢复句柄/撞号消歧/失败拒绝 | 31 | 纯函数 + 协议 |
| `agent-tools-test.js` | 内容工具越权/路径穿越/WebMCP 优先轨与失败回退 | 36 | 协议 + 工具 |
| `agent-p2-test.js` | guest 推理端到端与联停、BiDi 全闭环、CDP 红线拒止 | 51 | PoC |
| `audio-channel-test.js` | PCM 环形覆盖审计、事件环、样本池增益表 = 宿主复算 | 37 | 单测 + 内核 e2e |
| `content-channel-test.js` | 文件 bytes/url/sha256/配额门控 + 图像 shm 统计 | 14 | 内核 e2e |
| `dns-channel-test.js` | DNS 三层归位、三态探针、正负缓存 | 14 | 内核 e2e |
| `port-bridge-test.js` | 端口发布全链路、超时击杀后端口关闭、审计链 | 8 | 内核 e2e |

**基线合计：240 PASS / 0 FAIL。**

## 运行方式

源码根通过环境变量 `BKC_SRC` 指定（缺省回退到本仓库路径 `/workspace/MiniMe-BKC`），
因此测试脚本不绑定任何特定开发机路径。`BIN` 指向本次构建的 objdir：

```bash
BKC_SRC=/workspace/MiniMe-BKC
BIN=/workspace/MiniMe-BKC/obj-x86_64-pc-linux-gnu/dist/bin
LD_LIBRARY_PATH=$BIN BKC_SRC=$BKC_SRC $BIN/xpcshell tests/<suite>.js > /tmp/<suite>.log 2>&1
grep -c "\[PASS\]" /tmp/<suite>.log
```

`content-channel-test.js` 的 URL 源用例需要本地 HTTP 服务（见前置条件第 4 点），
其余套件自包含。内核 e2e 套件（`audio` / `content` / `dns` / `port`）会真实启动
unkernel，单套约 1–3 分钟，建议后台运行。

## 浏览器端（目标环境）

`browser/` 下两个 mochitest 需要完整浏览器上下文（真实窗口 + a11y 服务）：

```bash
./mach mochitest --headless accessible/tests/browser/browser_bkc_agent_plane.js
./mach mochitest --headless accessible/tests/browser/browser_bkc_agent_a11y.js
```

开发 VM 因图形栈限制无法跑绿，根因见评估报告 §5.17。

## 基准脚本（非断言）

| 脚本 | 用途 |
|---|---|
| `bench-media.js` | 影像解码/读取基准 |
| `content-bench.js` | 内容通道吞吐基准 |
| `bench-failcheck.js` | 失败路径开销基准 |
| `b64-fidelity.js` | base64 传输保真验证 |
| `boot.mjs` / `boot-v2.mjs` | 内核启动冒烟（node 侧 SDK） |
| `bkc-sandbox-e2e-test.sh` | 端到端联调脚本 |

## 约定

- **一个请求一条审计事件**：`lastEvent` 检索语义依赖此约定，新增 emit 前先确认是否合并
- **测试必须自洽**：pref、资源映射、外部服务在套件内显式设置，不依赖历史环境
- **宁可失败不可静默**：期望"拒绝"的用例必须断言错误码（`E_CAP` / `E_STALE_REF` / `E_SCOPE`），不断言"没崩"

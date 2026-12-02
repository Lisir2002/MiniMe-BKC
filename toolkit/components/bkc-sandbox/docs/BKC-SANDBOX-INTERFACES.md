# BKC 沙箱层接口文档

> 版本基准：本目录代码树当前状态（对应评估报告 §5.1–§5.12 落地成果）。
> 本文档是 BKC 沙箱层全部对外接口的**唯一权威说明**；代码内 JSDoc 是实现细节，
> 与本文冲突时以代码为准并向本文提修正。

---

## 0. 文档分层与定位

| 层 | 接口面 | 文档出处 |
|---|---|---|
| 上游 unkernel SDK（vendored） | `createKernel` / `NetStack` / `NetBackend` / distro / vsock 等 | 上游仓库 `docs/1.sdk/*.md`（console/programs/network/disks/mounts/vsock/shm/display/graphics/worker/options/serial/bluetooth/usb）；引入声明见 `vendor/unkernel/BKC-VENDORED.md` |
| **BKC 沙箱层（本文档）** | 会话管理 / 网络裁决 / 端口发布 / guest shim / 核外脚本库 | 本文件 |
| 内核集成（AdShield 等） | 词库真源、contentSignals | 内核模块自身文档（词库经 `BKCSandboxScripts` 单向导出） |

跨层契约只有三个，均属上游：
- **NetBackend**（`js/core/net.ts:117`）：`connect({host,port}, ev)` + `lookup(name) -> Promise<string[]>`，reject 带 `{code:"ENOTFOUND"}`。上游明文：*任何有这两个方法的对象都可承载 guest 网络*。
- **NetTunnel**（入站通道）：上游明文 *no inbound connections **except through a tunnel***——§3.3 是其官方实现。
- **一次性会话模型**：wasm trap 终结内核，任务 = 会话，trap 即丢弃。

---

## 1. 架构总览

```
调用方（前端/采集器/测试）
   │ createBKCSandboxSession({audit})
   ▼
BKCSandboxHost  ── 会话生命周期 / manifest 校验 / 诊断归因 / 配额监视
   │ makeNet(manifest)
   ▼
BKCSandboxNet   ── 出站裁决（gateDNS/gateConnect + 签发 IP）+ DNS 通道
   │ portForwards 声明时
   ▼
BKCSandboxPortBridge ── 设备回环端口 ⇄ guest 服务（NetTunnel 实现）
   │
   ▼
chromeKernelFactory → vendored unkernel SDK（NetStack 预组装）→ unkernel.wasm
   │
   ▼
guest 内核（shim 已装）→ entry 进程 → BKCSandboxScripts 编排的核外脚本
```

设计四原则（所有接口的行为根源）：
1. **默认拒绝**：未声明 = 不给。allowlist 空 + portForwards 空 → 任务不接网络。
2. **失败不静默**：一切裁决/降级/击杀都产生审计事件；`diagnostics` 永远随结果返回。
3. **降级可见**：能力缺失（JSPI 不可用、DNS L1 残缺、配额未强制）显式上报，不伪装成功。
4. **协议复杂度归位**：沙箱不做协议（DNS 走宿主、入站走 guest 自己的 TCP 栈）。

---

## 2. 会话管理接口（BKCSandboxHost.sys.mjs）

### 2.1 `createBKCSandboxSession({ audit? })` → `BKCSandboxSession`

生产形态标准入口。`audit: (record) => void` 接收全部审计事件（§7），异常时回调内抛错会被吞掉（审计不得影响主链路）。

网络后端挂载条件：`manifest.allowlist` 非空 **或** `manifest.portForwards` 非空；否则该任务零网络。

### 2.2 `session.run(manifest)` → `Promise<TaskRecord>`

manifest schema（`normalizeTaskManifest` 校验，违规抛 `Error`）：

| 字段 | 类型 | 默认 | 约束 |
|---|---|---|---|
| `name` | string | 必填 | 任务名，进审计与诊断 |
| `distro` | `"alpine"\|"debian"` | `"alpine"` | 镜像 URL 可经 pref 覆盖（§8） |
| `entry` | `[bin, ...args]` string[] | 必填 | guest 内 exec 的 argv；超长数据走 stdin |
| `allowlist` | string[] | `[]` | 出站域名白名单；空 = 断网（出站方向） |
| `portForwards` | `{device,guest}[]` | `[]` | 会话级端口发布；≤4 条，device ∈ [1024,65535] 且不重复，guest ∈ [1,65535]（§3.3） |
| `timeoutMs` | number | 120000 | (0, 600000]，超时即击杀 |
| `memoryLimitMB` | number | pref 256 | 进程 RSS 采样配额；> pref 1024 直接拒绝（不静默 clamp） |
| `stdin` | string | `""` | 任务进程标准输入，上限 1MB |

执行序：pref 门控检查 → JSPI 探针门（不可用直接 `task.refused`，不启动内核）→ 构建 net → 并行 DNS 通道诊断 → 启动内核 → 配额监视 + 超时 + exec 三方 race → finally 释放端口与内核。

### 2.3 TaskRecord（run 返回值）

```js
{
  name, exitCode,          // 内核退出码；trap/超时/配额击杀/启动失败归一为 -1
  stdout, stderr,          // 字符串
  durationMs,
  refused?,                // true = JSPI 探针门拒绝（未启动内核）
  trapped?,                // true = wasm trap 终结（超时/配额击杀除外）
  diagnostics,             // §2.4，永远存在
}
```

### 2.4 `diagnostics` 结构（后手层核心）

| 字段 | 说明 |
|---|---|
| `capability` | `{ jspi: bool, detail }` — JSPI 探针结果（内核能否启动的根因层） |
| `memory` | `{ limitMB, enforced, peakMB, samples }` — `enforced:false` = 本环境无 memory reporter，配额未强制（显式降级） |
| `dns` | `{ primary, detail }` — primary ∈ `"ok"` / `"record-wrapper-broken"`（dev 构建已知缺陷，解析走 L2 探针）/ `"unavailable"` / `"probe-failed"` |
| `ports` | `[{device, guest, bound}]` 或 null — 端口发布事实 |
| `netAttached` / `allowlist` | 网络拓扑事实 |
| `audit` | `{ totalEvents, deniedCount, deniedTargets, recent[≤8] }` — 拒绝统计与最近事件 |
| `hints[]` | 症状→根因归因提示，覆盖六类：断网默认、白名单拒绝、DNS 降级、JSPI 拒绝、配额击杀、trap |

### 2.5 辅助接口

- **`selfCheck()`** → `{ enabled, jspi, shimLoaded, sdkLoaded, netAvailable, defaultMemoryLimitMB, maxMemoryLimitMB, ok }`。表面检查；JSPI 功能级验证用 `probeJspi()`。
- **`probeJspi({ force? })`** → `Promise<{ ok, surface, functional, detail, probedAt }>`。手写最小 wasm 做 suspend/resume 往返验证，进程内缓存。
- **`normalizeTaskManifest(raw)`**：独立可调，测试与前端预校验用。
- **`chromeKernelFactory({ net?, task })`**：默认内核工厂；声明端口发布时将 backend 与桥隧道预组装为 SDK `NetStack`（只依赖 SDK 公开导出，不改 vendored 契约）。

---

## 3. 网络层接口

### 3.1 `BKCSandboxNet.backend({ allowlist?, audit?, portForwards? })` → NetBackend

实现上游 NetBackend 契约，单出口裁决：

| 方法 | 行为 |
|---|---|
| `connect({host,port}, ev)` | `gateConnect(host)` 白名单 + 签发 IP 检查（防 rebinding：只允许 connect 到本会话 DNS 签发过的 IP）；拒绝时 `ev.onClose(deny)` 并返回空壳连接。放行则经 `nsISocketTransportService` 建 TCP，优雅半关（FIN）而非 RST |
| `lookup(name)` | `gateDNS` → 解析缓存（正 60s / NXDOMAIN 负 30s / ≤64 条）→ **L1 宿主通道**（平台解析器：getaddrinfo/hosts/TRR 全继承）→ 不可用显式降级 **L2 UDP 探针**（审计 `dns.degraded`，协议子集冻结：仅 UDP/A/IPv4，TCP 回退/EDNS/DNSSEC 明确不做）→ 结果进签发门 |
| `close()` | 幂等释放：端口 broker、全部连接、签发 IP 表。**Session.run 的 finally 保证调用**——五条终止路径（正常/trap/超时/配额/启动失败）端口一律随会话释放 |
| `probeDns()` | §3.2 |
| `bridgeTunnel` | NetTunnel 实例（声明 portForwards 时非 null），供 chromeKernelFactory 组装 |
| `ports()` | 端口发布状态，进 `diagnostics.ports` |

### 3.2 `probeDnsChannel()` → `Promise<{ primary, detail }>`

通道能力诊断（进程内缓存，与内核启动并行采集）：`"ok"` / `"record-wrapper-broken"`（本构建 dev 环境 xpconnect 缺陷，生产自动恢复）/ `"unavailable"`。

### 3.3 端口发布（BKCSandboxPortBridge.sys.mjs）

会话级"设备端口 → guest 内服务"桥，走上游官方隧道路径：

```
设备 client → nsIServerSocket(127.0.0.1:device)  [PortBroker, loopbackOnly]
   → BridgeClient（伪源 10.9.0.2:<sport>，合成 IP/TCP 包）
   → NetStack.tunnelInput（dst VIP 10.9.0.1 重写为 10.0.2.15）
   → guest 自己的 TCP 栈 → guest 内监听服务
   → 回包 routesIPv4 捕获 → tunnelOutput（源址重写）→ 设备 socket
```

- `PortBroker({forwards, audit})`：`start()` 绑定全部设备端口（只绑回环；单条绑定失败逐条审计 `port.bind-failed`，不阻塞其余）；`status` getter；`close()` 幂等全释放。
- `createBridgeTunnel(broker)`：构造 NetTunnel 契约对象并回填 `broker.tunnel`。
- 安全属性：默认拒绝；只绑回环；桥网段 10.9.0.0/24 为保留私有段（guest 对它的流量被隧道捕获，不触达出站白名单、绝不出设备）；生命周期严格随会话（§3.1 close）。
- 本模块运行在 chrome 特权上下文，内部为私有实现；外部只需通过 manifest `portForwards` 使用。

---

## 4. guest 侧 shim（BKCSandboxShim.sys.mjs）

side-effect import（由 chromeKernelFactory 装入系统 backstage，幂等），为 guest 世界的 JS 补齐 Web 全局。**不对外导出接口**，行为约定：

| 全局 | 语义 |
|---|---|
| `setTimeout/clearTimeout/setInterval/clearInterval` | 独立于内核活动的真定时器（guest 内核停机不失灵） |
| `queueMicrotask` | microtask 队列 |
| `fetch` | 惰性仲裁：`data:` URL 锁定原生实现；网络级失败永久降级为 nsIHttpChannel shim（经 BKCSandboxNet 通道，受白名单约束） |
| `location` | 最小实现（href 可配）——unkernel SDK backstage 的 distroSpec 裸引用依赖 |

---

## 5. 核外脚本库（BKCSandboxScripts.sys.mjs）

脚本内容的唯一分发通道（moz-src://，进程内缓存）与两个编排入口：

| 导出 | 签名 | 说明 |
|---|---|---|
| `readGuestScript(name)` | → string | 读 `scripts/` 下随内核分发的脚本 |
| `loadAdShieldLexicon()` | → `{adult,gambling,lure}` | 词库唯一真源 = 内核 BKCAdShield 词表（guest 不自带副本，权重改动单点生效） |
| `buildJudgeStdin(lexicon, samples)` | → string | 行式判定协议；样本字段 tab/换行压空格防注入 |
| `runAdShieldJudge(session, samples, opts?)` | → `{ok, results?, summary?, record}` | 纯本地判定：**allowlist 强制为空（断网红线）**；样本 `{id,text,alt,title}`；逐行 JSON verdict ∈ `ad/suspect/weak/clean`；默认 60s / 配额默认 |
| `runCollectorExtract(session, html, opts?)` | → `{ok, extraction?, record, parseError?}` | HTML ≤512KB 经 stdin 进 guest；会话内 `sudo apk add python3`（唯一出站 `mirrors.aliyun.com`，APKINDEX RSA 签名保证完整性）→ 纯标准库 html.parser 提取 `{title, description, headings, links, bodyStats}` JSON；默认 180s / 512MB |

失败约定：`ok:false` 时 `record` 必带（stderr/diagnostics 可归因）；stdout 末行非 JSON 时带 `parseError`。

---

## 6. scripts/ 脚本协议

| 脚本 | 输入 | 输出 | 退出码 |
|---|---|---|---|
| `adshield-judge.sh` | stdin：`===LEXICON===` 三词表 + `===SAMPLES===` 样本行 | 每样本一行 JSON `{"id","verdict","score","hits"}`（与内核 contentSignals 同源同权重，封顶 12） | 0=完成 |
| `collect-extract.py` | stdin：HTML 全文 | 末行一个提取结果 JSON | 0=完成 |
| `py-collector-bootstrap.sh` | argv[2]=py 源码，stdin=数据 | 透传 python 输出 | **70=安装失败留证**（apk 源不可达等） |

---

## 7. 审计事件全表

`audit` 回调收到的事件（`record.event` 为键，其余为 detail 字段）：

| 事件 | 发出点 | 语义 |
|---|---|---|
| `task.start` / `task.done` / `task.failed` / `task.refused` | Host | 会话生命周期；refused = JSPI 门拒绝 |
| `dns.denied` | Net | 解析域名不在白名单 |
| `dns.lookup` / `dns.resolved` | Net | 解析发起/完成（带 `path: platform|probe|cached`） |
| `dns.degraded` | Net | **L1 不可用，降级 L2 探针**（永不静默） |
| `connect.open` / `connect.close` / `connect.denied` | Net | TCP 出站三态；close 带 `reason: eof-clean|error` |
| `port.bound` / `port.bind-failed` / `port.conn` / `port.bridge-up` / `port.tx-first` / `port.rx-first` / `port.bridge-close` / `port.released` | PortBridge | 端口发布全链路：绑定→连接→桥握手→双向首包→关闭→释放 |

审计缓冲器保留最近 200 条；`dns.denied`/`connect.denied` 进拒绝统计并随 diagnostics 回吐。

---

## 8. prefs 全表（前缀 `bkc.sandbox.`）

| pref | 默认 | 作用 |
|---|---|---|
| `enabled` | false | 总门控（默认关闭零开销待命） |
| `defaultMemoryLimitMB` | 256 | manifest 未声明时的配额 |
| `maxMemoryLimitMB` | 1024 | 硬上限，超出直接拒绝 |
| `distro.alpine` / `distro.debian` | "" | 镜像 http(s) 镜像 URL 覆盖（SDK 做 SHA-256 校验） |

---

## 9. vendored SDK 接口对照

| 上游接口 | 我们的用法 | 上游文档 |
|---|---|---|
| `createKernel({ net?, distro? })` | chromeKernelFactory 唯一启动路径 | `1.sdk/0.index.md`、`11.options.md` |
| `NetBackend` 契约 | BKCSandboxNet.backend 实现之 | `3.network.md`（"Any object with `connect` and `lookup` methods"） |
| `NetStack({ backend, tunnel })` | 端口发布时预组装（SDK 公开导出值） | `3.network.md` |
| `NetTunnel` 契约 | BKCSandboxPortBridge 实现之（入站唯一官方路径） | `3.network.md`（"inbound except through a tunnel"） |
| `vm.exec(bin, args, {input})` / `vm.exited` / `vm.stop()` | Session.run 主链路 | `2.programs.md` |

已知跨环境限制（详见评估报告 §5.10/§5.11）：xpcshell dev 无 NSS → https 通道不可用（真实浏览器无碍）；dev 构建 DNS L1 record wrapper 缺陷（生产自动恢复）。

---

## 11. 加强流通道（BKCSandboxContent.sys.mjs）

> 设计与实现状态详见 `docs/BKC-CONTENT-STREAM-DESIGN.md`；此处只列接口。
> 四原则：承载升级不是策略旁路（白名单/审计不变）、协议复杂度归位（下载/解码在宿主）、降级可见、生命周期随会话。

### 11.1 manifest 新增字段（normalizeTaskManifest 校验）

| 字段 | 类型 | 约束 |
|---|---|---|
| `fileMounts[]` | ≤4 个 `{guestPath, files[], allowHosts?}` | guestPath 必须 `/mnt/…` 绝对路径防穿越且不重复；files 1-8 个 `{name, bytes\|url, sha256?}`，name 为安全 basename；来源互斥（bytes 直供 或 url 宿主下载） |
| `imageJudge` | 单帧 `{source, width, height, rgba?}` | w/h ∈ [1,4096]；source=`"raw"` 时 rgba 必须为 w*h*4 的 Uint8Array；帧上限 4MB |
| `audioJudge[]` | ≤4 路 `{name?, source?, sampleRate?, channels?, frameSamples?, frames, windowFrames?, tone?, freq?, amplitude?, seed?, pcm?}` | 校验与公式真源在 `BKCSandboxAudio.sys.mjs`；见 §11.5 |
| `audioEvents` | 单组 `{name?, windowMs?, concurrencyBudget?, events[]}` | events 1-4096 条；见 §11.6 |
| `audioSamples[]` | ≤2 个 `{guestPath, files[]}` | files 1-8 个 `{name, bytes\|url, sha256?}`，bytes 必须为 PCM16 交错小端；池配额 16MB；见 §11.7 |

### 11.2 文件通道（P1 ✅）

- 通路：宿主 Necko 下载（url 源）或调用方直供（bytes 源）→ sha256 可选校验 → 配额裁决 → `MemoryFs` → 9p/vsock 挂载进 guest → guest 文件系统直读（零网络参与，绕开 guest TLS）
- 配额：会话总额 pref `bkc.sandbox.content.fileQuotaMB`（默认 64，≤256）；单文件 `fileMaxMB`（默认 16，≤64）；超限**拒绝留证**不截断
- url 源双门控：pref `bkc.sandbox.content.fileChannel.enabled`（默认关）+ 挂载级 `allowHosts` host 精确匹配
- 生命周期：挂载随内核实例，`Session.run` finally 随会话释放；guest 侧只读

### 11.3 图像通道（P2 ✅，synthetic 源）

- 通路：帧源（可插拔注册表）→ RGBA 帧 → `vm.shm.create("bkc-img")` /dev/shm 零拷贝 → guest `image-stats.sh`（busybox od+awk）出统计 JSON
- 导出：`registerFrameSource(name, fn)`；内置 `"synthetic"`（确定性 ramp）与 `"raw"`（直供 rgba）；`imglib` 真实解码源待完整浏览器上下文（设计📌）
- 编排：`runImageStats(session, spec, opts?)` → `{ok, stats?, record}`（stats: width/height/meanR/G/B/alphaMin/brightness）——判定在 guest，数据不出设备
- 注入前预热 exec 保证 guest init 已挂载 /dev/shm（SDK 语义）

### 11.4 诊断与探测

- `diagnostics.content = { file: {granted, denied, bytes, deniedReasons, mounts, quotaBytes}, image: {frames, bytes}, audio: {…见 §11.8} | null, media: probeMediaDecode() }`
- `probeMediaDecode()` → `{hwConfigured, hwVerified:false, detail}`：dev 只报硬解 pref 配置态，**配置≠能力**显式标注
- 审计事件：`content.granted` / `content.denied` / `file.served` / 音频族（§11.8）
- 无通道声明任务 `diagnostics.content === null`（零开销待命）

### 11.5 音频通道 A：连续流判定 audioJudge（P0 ✅，synthetic/raw 源）

- 通路：音频源（可插拔注册表）→ PCM16 交错小端 → `vm.shm.create("bkc-audio[-N]")` 写入 **元数据区 4KB + 数据区 ≤4MB 环形缓冲** → guest `audio-stats.sh`（busybox od+awk）出统计 JSON → 宿主复算逐值比对
- shm 布局（小端）：`0..5 magic "BKCAUD" | 6 version=1 | 7 kind(1=PCM环 2=事件环) | 8.. param0 frameBytes | 12.. capacity | 16.. written | 20.. overwritten | 24.. retained | 28.. sampleRate | 32.. channels | 36.. frameSamples`
- 源：`registerAudioSource(name, fn)`；内置 `"synthetic"`（sine/silence/noise，确定性可复算）与 `"raw"`（直供 pcm）；`capture`/`mic` 需完整浏览器上下文（设计📌，降级可见）
- 约束：sampleRate ∈ [8000,192000]；channels ∈ [1,2]；frameSamples ∈ [1,16384]（单帧 ≤64KB 双保险）；frames ∈ [1,1048576] 且总量 ≤16MB；windowFrames ∈ [1,120] 默认 min(frames,120)——**环形覆盖是设计行为**，超容量保留最近 capacity 帧并审计 `audio.frame-overwritten`
- guest 统计（公式真源 = `recomputePcmStats`）：`{frames, samples, rms, peak, zeroCrossRate, silenceRatio, dcOffset}`——响度统计/VAD 雏形/直流偏置检测
- 编排：`runAudioStats(session, spec, opts?)` → `{ok, match?, stats?, hostExpect?, record}`；`match=true` 表示 guest 与宿主复算逐值一致（浮点 1e-6 容差）

### 11.6 音频通道 C：事件脉冲治理 audioEvents（P1 ✅）

- 通路：事件规范化 → `vm.shm.create("bkc-events")` 写入 **元数据区 4KB + 16B 定长记录环**（`0..1 sampleId u16 | 2..3 gain i16 | 4..5 pan i16 | 6..13 ts u64 ms | 14 priority u8 | 15 pad`）→ guest `event-stats.sh`
- guest 统计（公式真源 = `computeEventStats`）：`{events, spanMs, eventRate, peakConcurrent, loudnessSum, priorityHistogram}`——并发预算决策依据与响度累积防削波
- 约束：events 1-4096/次（环容量 65536，超容量保留最近并审计 `audio.event-overwritten`）；windowMs ∈ [10,60000]；concurrencyBudget ∈ [1,10000] 默认 8
- **边界（红线 §5.3）**：`peakConcurrent > budget` 只审计 `audio.event-throttled`（注明 decision-basis only），**不实际限流**——触发调度/混音归 WebAudio/AudioWorklet
- 编排：`runEventStats(session, spec, opts?)` → `{ok, match?, stats?, hostExpect?, record}`

### 11.7 音频通道 B：样本池预处理 audioSamples（P1 ✅）

- 通路：PCM16 样本（bytes 直供 / url 宿主下载，双门控与文件通道同式：pref `bkc.sandbox.content.fileChannel.enabled` + allowHosts + sha256）→ `MemoryFs` 挂载 → guest `audio-prep.sh` → **增益表 + 静音裁剪点** → 主路径加载
- guest 统计（公式真源 = `computeSamplePrep`）：`{samples, rms, peak, silenceHead, silenceTail, gain}`；静音阈值 |v|<256（≈-42dBFS）；gain = rms≥1 ? clamp(3000/rms, 0.25, 4.0) : 1.0（全静音不放大）
- 池配额 16MB/会话；超限拒绝留证（`audio.denied`）；真优化点：离线一次性计算不占实时预算，数据不出设备
- 编排：`runAudioPrep(session, spec, opts?)` → `{ok, match?, results?, hostExpect?, record}`

### 11.8 音频诊断与审计

- `diagnostics.content.audio = { judges, frames, bytes, overwritten, events, eventOverwritten, throttled, samples, sampleBytes, ringBytes, sampleQuotaBytes, sampleMounts, sources, sourcesNote }`
- `sources: ["synthetic","raw"]` + `sourcesNote`：采集源能力如实上报（capture/mic 需完整浏览器上下文，不静默）
- 审计事件：`audio.granted`（judge/events/sample-served 分别带 kind） / `audio.denied` / `audio.frame-overwritten` / `audio.event-overwritten` / `audio.event-throttled` / `audio.sample-served`
- pref：`bkc.sandbox.audio.ringKB`（默认 4096，硬上限 4MB）
- 中枢接线：`BKCSandboxContent.createContentBroker` 在 manifest 含音频声明时持有 `createAudioBroker`（设计稿 §2：audio 为内容流中枢新增维度），`injectAudio(vm)` 在 exec 前写 shm

## 10. 回归测试索引

| 测试 | 覆盖 |
|---|---|
| `/tmp/unk-test/boot.mjs`、`boot-v2.mjs` | 内核启动、Alpine+网络（Node dev） |
| `bkc-sandbox-e2e-test.sh --dev` | 浏览器侧 boot 回归 |
| `/tmp/unk-test/dns-channel-test.js` | DNS 通道分层/缓存/安全门/降级可见（14 PASS） |
| `/tmp/unk-test/host-dns-diag-test.js` | Host 级 diagnostics 采集 |
| `/tmp/unk-test/port-bridge-test.js` | 端口发布 e2e + 生命周期击杀（8 PASS） |
| `/tmp/unk-test/bridge-readonly.js` | 桥只读最小验证 |
| `/tmp/unk-test/content-channel-test.js` | 加强流通道 e2e：文件 bytes/url/sha/配额/门控 + 图像 shm 统计（14 PASS） |
| `/tmp/unk-test/audio-channel-test.js` | 音频通道族 e2e：环形覆盖/事件环/样本池 + guest 统计=宿主复算 + manifest 校验 |
| `/tmp/unk-test/agent-plane-test.js` | Agent 控制面全链：门控/令牌三态/租约/scope/cap/stale-ref/TCP e2e（49 PASS） |
| py 全链 / AdShield 回归 | 见评估报告 §5.9/§5.10 |

## 12. Agent 控制面（BKCSandboxAgent.sys.mjs）

> 设计与信任模型详见 `docs/BKC-AGENT-PLANE-DESIGN.md`；此处只列接口。
> 定位：无障碍大模型接管的**控制面**——信任边界从"每动作确认"转移到
> "接入时认证"（令牌即授权），接入后动作零摩擦，但审计/范围/可拔线
> 三底线不豁免。与数据面（§11）互不越权。

### 12.1 导出接口

| 导出 | 签名 | 说明 |
|---|---|---|
| `issueToken(spec)` | `{contexts[1-4], capabilities?, backend?, ttlMs?, label?, audit?}` → `{token, contexts, capabilities, backend, expiresAt}` | 一次性能力令牌（64 hex CSPRNG；单次使用 + TTL 默认 30s 上限 300s）；`bkc.sandbox.agent.enabled` 门控（默认拒绝）；capabilities 缺省 = 快照+交互 **无 eval**（写路径显式声明） |
| `createAgentPlane({audit?})` | → plane | 控制面实例（会话/租约随实例隔离） |
| `registerContextBackend(name, impl)` | impl `{snapshot(contextId, opts?), act(contextId,op,params), consumeRestore?(contextId), eval?(contextId,expr)}` | context 后端注册表（与帧源注册表同式）；内置 `synthetic`（内存页面模型，ref 全局单调永不复用）；生产 "dom" a11y 后端；`opts` = `{compact?, delta?, omitBounds?, maxDepth?}`（见 §12.9）；`consumeRestore` 取走最近一次 ref 恢复记录供审计 |
| `serveAgentPlane(plane, audit?)` | → `{port, close()}` | 回环 JSON-RPC server（loopbackOnly，端口 0=内核分配）；**连接生命周期=会话生命周期**（断线自动 detach） |

### 12.2 plane 接口

| 方法 | 行为 |
|---|---|
| `attach({token, agent?, transport?})` | 令牌验证（存在/未用/未过期）→ **context 独占租约仲裁**（任一 context 被存活会话持有 → 整单 E_BUSY）→ 建会话（scope+caps 绑定，不可中途扩权）；返回 `{ok, session}` 或 `{ok:false, error}`；拒绝均审计 `agent.denied` |
| `plane.status` | `{enabled, sessions[], leases{}}` 会话/租约事实 |
| `detach(sessionId, reason?)` | 主动拔线：释放租约、销毁会话（幂等） |
| `revoke(sessionId)` / `revokeAll()` | kill switch：强制拔线，审计 `agent.revoked`（区别于正常 detach） |

### 12.3 session 接口（attach 返回）

| 方法 | 行为 |
|---|---|
| `rpc(method, params)` | 进程内分发（与 TCP 路径同一实现）：`snapshot {context, compact?, delta?, omitBounds?, maxDepth?}` / `act {context, op, ref?, value?/key?/dy?/url?, restore?}` / `eval {context, expression}` / `ping`；逐请求过 scope（E_SCOPE）与能力检查（E_CAP）；过期 ref 显式 E_STALE_REF（ref 永不复用）；`restore:true` 才启用结构签名恢复（见 §12.9） |
| `detach(reason?)` | 同 plane.detach |

### 12.4 线协议（serveAgentPlane）

行分隔 JSON-RPC over 回环 TCP（UTF-8 编码——nsIOutputStream.write 按
字节计数，非 ASCII 必须显式编码）：首请求必须 `attach {token}`（失败断连）；
请求 `{"id","method","params"}`；响应 `{"id","ok","result"/"error"{code,message}}`。

### 12.5 错误码

`E_DISABLED` / `E_AUTH`（令牌无效·已用·过期）/ `E_BUSY`（租约冲突或会话上限）/
`E_SCOPE` / `E_CAP` / `E_STALE_REF` / `E_INVALID` / `E_DETACHED` / `E_UNKNOWN`

### 12.6 prefs 与审计

- prefs：`bkc.sandbox.agent.enabled`（默认 false，签发与 attach 双查）、
  `bkc.sandbox.agent.maxSessions`（默认 2）
- 审计事件：`agent.token-issued` / `agent.denied` / `agent.attach` /
  `agent.detach` / `agent.revoked` / `agent.snapshot` / `agent.act` /
  `agent.eval` / `agent.refused` / `agent.stale-ref` / `agent.ref-restored` /
  `agent.rpc-error` / `agent.server-closed`；`agent.snapshot` 事件额外携带
  `compact` / `delta` / `savedRatio`（压缩率，节省比例 = 1 − 压缩后/原始 JSON 字节）；
  `agent.ref-restored` 携带 `original`/`resolved`（恢复命中必须可见）

### 12.7 生产 "dom" 后端（BKCSandboxAgentA11y.sys.mjs）

已登记 moz.build。`registerAgentContext(id, win)` 登记真实窗口为 agent
context（默认拒绝——未登记即不存在）；`unregisterAgentContext(id)` /
`registeredContexts()` 随会话生灭。注册项 `registerContextBackend("dom", …)`：

- `snapshot`：真实 a11y 树（role/name/value/states/bounds + ref-id），
  ref 经 WeakMap 绑定 accessible，导航经 `ensureDocCurrent` 清表 →
  旧 ref 显式 `E_STALE_REF`；无树显式 `E_A11Y_UNAVAILABLE`（降级可见）
- `act`：a11y 原生动作优先（doAction / EditableText.setTextContents），
  windowUtils 输入合成为后备；op = click/fill/select/press/scroll/navigate
- `eval`：`Cu.Sandbox` 页面 principal（不进 chrome）

真浏览器 e2e：`accessible/tests/browser/browser_bkc_agent_a11y.js`（a11y
原语）、`browser_bkc_agent_plane.js`（全链），已登记 `browser.toml`。

### 12.8 已知限制（降级可见）

- 生产 "dom" 后端代码就位，但真 a11y 树端到端验收📌 需完整浏览器上下文：
  本 VM 的 browser-chrome harness（SWGL framebuffer 映射失败，无关 dom 测试
  同样卡死）与 xpcshell a11y refresh driver（不驱动 `DoInitialUpdate`）双重
  环境限制使真机验证无法在此执行——详见评估报告 §5.17。目标环境执行
  `./mach mochitest --headless accessible/tests/browser/browser_bkc_agent_*.js`
  即可完成 P1/P2 验收。无树时显式 `E_A11Y_UNAVAILABLE`，不伪装成功。
- dev synthetic 后端 eval 为数字四则白名单计算器——明示不在 chrome
  上下文执行任意表达式

### 12.9 快照增强（BKCSandboxAgentSnapshot.sys.mjs，P0 ✅）

纯函数模块（无 Gecko 服务依赖，可单独回归），供 synthetic / dom 两后端复用：

| 导出 | 签名 | 说明 |
|---|---|---|
| `compressTree(root, opts)` | → 压缩树 | `compact`（默认 true）折叠无语义容器（generic/none/group…）、文本叶子（statictext/inlinetextbox）上卷为父节点 `text`；`omitBounds`（默认 true）省略 bounds；`omitEmptyStates`；`maxDepth` 非交互子树折叠为 `collapsed` 计数。**交互节点/带 name 节点永不折叠** |
| `snapshotStats(raw, compact)` | → `{rawNodes, keptNodes, rawBytes, compactBytes, savedRatio}` | JSON 字节数作 token 代理指标（前后同度量，相对值有效） |
| `diffTree(prev, curr)` | → `[{ref, op: add\|update\|remove, node?}]` | 按 ref 展平浅节点比对；增量基线仅同 generation 内可比，跨导航强制全量 |
| `buildRecoveryIndex(root)` | → `{bySignature, byRef}` | 结构签名 = 祖先签名链 + role + accessible name（不含 states/bounds） |
| `recoverRef(oldIndex, newIndex, oldRef)` | → 新 ref \| null | 同名签名按文档序消歧；数量变化/签名不存在一律 null（上层 E_STALE_REF，绝不静默猜点） |

**snapshot opts 语义**（由分发层透传，`params.compact/delta/omitBounds/maxDepth`）：
- 默认（无 opts）：完整树，向后兼容（无 `stats` 字段）
- `compact:true`：返回压缩树 + `stats`；`omitBounds:false` 保留坐标（回退点击用）
- `delta:true`：同 generation 连续快照返回 `{delta:true, baseGeneration, changes, unchanged}`；首次或跨导航返回全量
- 压缩与增量各自独立，可组合（当前后端实现每次调用二选一，均更新基线）

**act 的 `restore:true`**（显式开启，默认关闭）：导航后旧 ref 默认仍 `E_STALE_REF`；
仅当调用方显式 `restore:true` **且已 snapshot 新树建立当前索引**时，才用导航前
结构签名尝试映射。命中返回 `result.restored = {original, resolved}` 并单独审计
`agent.ref-restored`；映射失败仍 `E_STALE_REF`。这是增强而非静默兜底——大脑
不会在未观察新状态时盲操作。

**实测**（xpcshell 特权上下文 `/tmp/unk-test/agent-snapshot-test.js`）：
31 PASS / 0 FAIL；压缩率 60.0%（878→351 字节，交互节点召回 100%）；
端到端压缩率 47.8%；恢复句柄 `r1004 → r1011` 命中且 original ≠ resolved；
复跑原 Agent 控制面回归 49 PASS / 0 FAIL（无回归）。

### 12.10 工具面：沙箱采集 + WebMCP 双轨（BKCSandboxAgentTools.sys.mjs，P1 ✅）

统一工具注册表把两类工具接入与 a11y 动作**完全相同的** scope / capability /
审计通道。登记工具 ≠ 授予能力（与 eval 同策略，默认不给）。

| 导出（Agent.sys.mjs 透明转发） | 说明 |
|---|---|
| `registerAgentTool(name, spec)` / `agentToolRegistry()` | 注册/查看工具（`spec={capability,kind,description,inputSchema?,contexts?,handler}`） |
| `createAgentContentFacts()` | 内容事实容器：宿主准备阶段 `setFile/setImage/setVideo`，工具只读 |
| `installAgentContentFacts(facts)` / `installAgentContentTools(providers)` | 安装内容工具（`content.listMounts/readFile/imageStats/videoFrame`） |
| `installAgentWebMcpTools(contextId, descriptors, invoker)` | 安装站点 WebMCP 工具（context-local） |
| `unregisterAgentContextTools(contextId)` | 导航/注销时清理站点工具（防 stale） |
| `probeWebMcpTools(win)` | 防御性探测 `navigator.modelContext`（origin trial 中，兼容演进） |

**工具调用**：`rpc("act", { context, op:"tool", tool, args })`。能力由工具的
`capability` 决定（不是 op 名）：`content.read` / `content.image` / `content.video`
/ `webmcp`。`snapshot.result.tools` 按会话 capabilities 与 context 过滤下发——
大脑据此选轨：有站点工具优先用，无则回退 a11y 快照-行动循环。

**双轨语义**：站点工具调用失败 → `E_TOOL_FAILED` + 审计 `agent.tool-error`，
大脑可回退 a11y（降级可见，不静默失败）；站点无 `navigator.modelContext` 时
`probeWebMcpTools` 返回 `present:false`，自然只有 a11y 轨。生产 "dom" 后端每次
snapshot 重探测并重建站点工具集（先清理旧工具，避免导航后 stale 工具）。

**内容通道边界**：内容工具只读"已裁决/已准备"的事实（由内容 broker 在会话
准备阶段产出），**不在 act 路径触发 guest 执行**——保持 act 同步契约与沙箱隔离。
`content.readFile` 拒绝 `..` 与绝对路径（`E_INVALID`），缺失事实返回 `E_NO_CONTENT`。

**新增错误码**：`E_NO_TOOL` / `E_NO_CONTENT` / `E_TOOL_FAILED`（`E_SCOPE`/`E_CAP`
沿用）。**新增审计事件**：`agent.tool`（含 `kind`/`capability`）、
`agent.tool-error`（含 `code`）；`agent.snapshot` 增加 `tools` 计数。

**实测**（`/tmp/unk-test/agent-tools-test.js`）：**36 PASS / 0 FAIL**——默认
零工具可见、未授权 `E_CAP`、内容事实读取、路径穿越拒绝、WebMCP 优先轨、
失败 `E_TOOL_FAILED` 且可回退 a11y、scope 越界；复跑控制面 49 + 快照 31
全绿，合计 **116 PASS / 0 FAIL**。

### 12.11 端侧推理：guest 模型沙箱推理 PoC（BKCSandboxAgentInfer.sys.mjs，P2 🔬）

**探索性 PoC，设止损线**：只验证最小模型可行性（小型结构化分类/抽取），
**不投入大模型**。`inferBackend` 为可注入接口：dev/test 用 `syntheticInferBackend`
（纯 JS 规则分类器），目标环境注入 guest 后端（复用 `BKCSandboxScripts`
的 `session.run` 通道在 guest 内执行）。两者统一输出契约，替换后端不改治理链。

| 导出（Agent.sys.mjs 转发/直出） | 说明 |
|---|---|
| `createAgentInfer(opts)` → `createInferRuntime` | opts `{backend?, audit?, signal?}`；`status` 含 `backend/sessions/totalInferences/killed` |
| `syntheticInferBackend(opts)` | 默认后端；`infer({text})` → `{label, confidence, fields}` |
| `installAgentInferTools(runtime)` | 注册 `infer.classify` / `infer.extract`（capability `infer`，默认不给） |
| `runtime.openSession(sessionId)` | 建立推理会话（由 Agent attach 触发，生命周期随 Agent） |
| `runtime.infer(sessionId, {text, fields?})` | 同步推理 → `{label, confidence, fields, latencyMs, backend}` |
| `runtime.killSession(id, reason?)` / `killAll(reason?)` | 终止推理会话（幂等） |
| `runtime.wireToPlane(plane)` | 包裹 `plane.detach/revokeAll`：**Agent 会话终止 → 模型会话同步终止**（kill switch 联停） |

**工具调用**：`rpc("act", { context, op:"tool", tool:"infer.classify",
args:{ session, text } })`。推理会话 id 由调用方显式传入（通常 = Agent session id，
由 `openSession` 建立）。未授予 `infer` 能力 → `E_CAP` + `agent.refused`；
未开会话 → `E_NO_SESSION`；会话已终止 → `E_INFER_KILLED`；空/超长文本 → `E_INVALID`。

**新增审计**：`agent.infer-session` / `agent.infer`（含 `label`/`confidence`/`latencyMs`）
/ `agent.infer-error` / `agent.infer-killed` / `agent.infer-kill-linked`。

**实测**（`/tmp/unk-test/agent-p2-test.js`，xpcshell）：synthetic 四类分类正确、
会话治理与 signal 中止、端到端能力门控、`kill-switch` 联停成立。详见评估报告 §5.21。

### 12.12 BiDi 最小适配层（BKCSandboxAgentBiDi.sys.mjs，P2 🔬）

**探索性 PoC，设止损线**：只做 BiDi **命令语义**最小子集适配（传输仍复用
`serveAgentPlane` 的行分隔 JSON-RPC over loopback TCP），**不做全协议、不自建 CDP
兼容层**（红线）。核心价值：让现成 BiDi 客户端拿到我们**原生 a11y 快照**——
这块恰是 Chrome 的 `chromium-bidi` 翻译层不支持的反向输出能力。

| 导出 | 说明 |
|---|---|
| `createAgentBiDi(plane, opts)` / `createBidiAdapter` | 创建适配器；`opts` 可给 `defaultContexts/defaultCapabilities` |
| `adapter.dispatch({id, method, params})` | 处理一条 BiDi 命令 → `{id, result}` 或 `{id, error}`（W3C kebab-case 错误码） |
| `adapter.drainEvents()` | 拉取并清空待投递 BiDi event |
| `adapter.pushAuditEvent(record)` | 把审计记录转成已订阅的 BiDi event |
| `adapter.status` | bidi/agent 会话映射 |
| `BIDI_SCHEMA` | 协议 schema（可独立对接文档的数据源） |

**支持的命令**：`session.new`（token 从 `capabilities.alwaysMatch.bkc.token` 取）、
`session.end`（`reason:"kill-switch"` 走 `revoke`）、`bkc.getA11ySnapshot`（← 王牌）、
`bkc.performAgentAction`、`script.evaluate`、`bkc.subscribe`。
内部 rpcCode → BiDi 错误码映射（如 `E_STALE_REF` → `stale element reference`）。

**红线**：`cdp.*` 命令明确返回 `unknown command: CDP compatibility is an explicit
non-goal`；未知方法 `unknown command`；未知会话 `invalid session id`。

**实测**（`/tmp/unk-test/agent-p2-test.js`）：session.new→快照→click 回写→
eval→事件订阅→session.end 闭环跑通，CDP 命令被拒。详见评估报告 §5.21。

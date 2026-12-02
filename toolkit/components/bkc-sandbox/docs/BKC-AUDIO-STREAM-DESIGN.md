# BKC 音频加强流通道设计稿

> 版本：**v2**（2026-12-02）　｜　v1 同日：确立四原则 + P0 `audioJudge` 连续流判定通道（已定案，v2 完整保留）
> 状态标记：**[设计📌]** = 设计定案、实现待排期；**[已实现✅]** = 随附代码已实现并回归验证。
> **实现状态（2026-12-02）**：通道 A/B/C 与中枢 audio 维度已实现（纯通道形态，不涉 Agent——用户决策见 §12），回归全绿见 §9；通道 D、真实采集源、Agent 工具面、推理交汇保持 📌。
> 姊妹文档：`BKC-CONTENT-STREAM-DESIGN.md`（图像/影像/文件三通道）、`BKC-SANDBOX-INTERFACES.md`（接口权威说明，§11.5-§11.8）、`BKC-AGENT-PLANE-DESIGN.md`（Agent 控制面）。
>
> **v2 变更摘要**：v1 把音频当"连续 PCM 流"单一形状建模，覆盖通话/音乐/视频声音足够，但对**游戏音效、空间音频、语音交互、程序化生成**失真——这些是事件脉冲 / 多声道 / 断续语音 / 样本级生成，形状不同。v2 引入**音频场景谱系**与**优化三位置**框架，新增事件脉冲通道（游戏音效）、样本池预处理通道、空间参数离线生成，并把 capability 与分期扩展为通道族。

---

## 0. 问题定义与设计原则

### 0.1 音频场景谱系（v2 新增：形状决定通道形态）

音频不是一种载荷，是**六种形状**。按"流形状 × 延迟预算 × 优化诉求"分类：

| 场景 | 流形状 | 延迟预算 | 核心优化诉求 | guest 可加成的位置 | 必须留内核 |
|---|---|---|---|---|---|
| 聊天室/VoIP/游戏语音 | 连续双向 | <150ms | 回声消除、降噪、静音抑制、抖动 | ② VAD/响度统计 ③ 合规留证 | AEC/NS/AGC/Opus |
| 视频声音 / 音乐 / 播客 | 连续单向 | 缓冲 100–300ms | A/V 同步、响度归一化、内容识别 | ② 响度预扫描 ③ 指纹/审核 | 解码、播放时钟 |
| **游戏音效 / UI 音 / 通知** | **事件脉冲** | **触发 <20ms** | **并发控制、优先级抢占、样本复用、空间定位** | **② 样本预处理 ③ 事件密度/并发治理** | 实时混音、触发调度 |
| 3D/VR/AR 空间音频 | 多声道 + 头部追踪 | <20ms | HRTF 双耳渲染、声场 | ② HRTF 核/衰减曲线离线生成 | 实时卷积、头部追踪 |
| 语音助手 / 语音输入 | 断续语音 | 唤醒 <300ms | 关键词唤醒、端点检测 | ② VAD/端点判定 ③ 关键词（走推理） | 完整 ASR |
| AudioWorklet / 合成器 | 程序化生成 | 样本级 | 实时合成、DSP | ② 参数预设离线验证 ③ 音色库判定 | 实时 DSP |

**核心判断**：前三类载荷是"空间问题"（多大、怎么搬、完不完整），音频是"时间问题"（多快、抖不抖、时序对不对）。但 v2 进一步发现——**音频内部还有"形状问题"**：连续流和事件脉冲不能用同一个通道模型（环形缓冲对事件流是浪费且失真）。

### 0.2 四原则对齐（与三通道同源，音频特化）

1. **承载升级，不是策略旁路**：旁路副本仍过 manifest 白名单裁决 + 审计，单出口原则不动摇；采集能力纳入会话 capability，默认不给。
2. **协议复杂度归位**：实时解码/播放/采集/AEC/NS/AGC/Opus 留在唯一扛得动的层——内核 `dom/media` + 宿主音频栈；guest 消费**只读副本**做离线预处理与轻量判定。
3. **降级可见**：采集源不可用（xpcshell 无 `getUserMedia`/音轨）、guest 判定能力不足（只有 od+awk、无真 VAD）时显式上报，绝不静默。
4. **生命周期随会话**：缓冲/样本池/采集句柄与 `Session.run` 的 finally 绑定——会话终止即全部释放。

### 0.3 优化的三个位置（v2 核心：回答"优化"到底加在哪）

> **① 实时逐样本处理 → 必须留内核**：AEC/NS/AGC、混音、卷积、播放时钟、A/V 同步。wasm 单线程插进去只会增加延迟，且原生 `cubeb`/`AudioIPC`/实时线程优先级已做得很好。
>
> **② 离线预处理与参数生成 → 可进 guest，是真优化**：音效样本响度归一化、静音裁剪、格式统一、HRTF 卷积核生成、距离衰减曲线、响度预扫描。这些是**一次性/低频计算**，不受实时约束，放 guest 可复用沙箱的确定性、隔离性与本地红线（数据不出设备）。**v1 漏掉了这一层，v2 补上——它是游戏音效与空间音频的加成主体。**
>
> **③ 旁路判定与治理 → 可进 guest，是 Chrome 结构上拿不到的**：VAD/端点检测、音频指纹、事件密度与并发预算、会话租约与 kill-switch。词库本地红线从文本、像素延伸到音频维度。

一句话：**不碰①，做实②③**。v1 "不是让声音更好听"的表述过于保守——正确的是"不碰实时路径，但让资产更干净、参数更可控、行为可判定可治理"。

### 0.4 反目标（写死）

**音频实时主路径不进 guest**：编解码、播放、实时混音、完整 AEC/NS/AGC、实时卷积、完整 FFT/关键词唤醒（后者走 §7 guest 推理通道）。依据：影像基准实证 guest 连 112.8MiB ffmpeg 依赖都被配额击杀，宿主 300 帧解码仅 190ms——数量级悬殊，实时路径不可能进 guest。与影像通道"完整流进 guest 是反目标"同一判断。

---

## 1. 双层架构总图（v2：三通道族）

```
┌─ 内核音频主路径（实时，留内核，不碰）───────────────────┐
│  <video>/音乐/游戏/WebRTC 通话/3D 音频                    │
│    → dom/media 解码 → WebAudio 混音 → AudioStream → cubeb │
│    原生 AEC/NS/AGC · 触发调度 · 实时卷积 · A/V 同步        │
└───────┬───────────────────────────────┬───────────────────┘
        │ ① 只读旁路副本                │ ② 资产/参数外包
        ▼                               ▼
┌─ 沙箱音频加强通道族（非实时关键路径）────────────────────┐
│  A. 连续流判定 audioJudge  B. 样本池预处理 audioSamples   │
│     shm PCM 环形缓冲          宿主解码→MemoryFs→guest 归一化│
│  C. 事件脉冲治理 audioEvents  D. 空间参数 audioParams      │
│     shm 事件环→并发/密度判定    HRTF 核/衰减曲线离线生成     │
│  统一：会话租约 + capability + 审计 + guest 推理交汇        │
└───────────────────────────────────────────────────────────┘
```

交汇点：与内容流中枢共用"内容安全判定"定位——内核解码资产 + 沙箱旁路通道，本地红线从文本、像素延伸到**音频维度**。

---

## 2. 音频流中枢（内容流中枢扩展）[设计📌]

复用 `BKCSandboxContent.sys.mjs` 分类记账层，新增 audio 维度与多形状配额。

### 2.1 优先级类

现有 `high/normal/background` 三类中，**正在播放/通话/游戏触发的音频归入 `high`**。JS 骨架只做分类记账，真正的优先级调度在 C++ 管线。

### 2.2 配额模型（按形状分，独立于 memoryLimitMB）

| 通道 | 配额 | 说明 |
|---|---|---|
| A 连续流环形缓冲 | 4MB（≈48kHz/16bit/2ch 约 21s） | 环形覆盖，不随时长增长 |
| B 样本池 | 16MB（对齐文件通道单文件上限） | 音效样本解码后 PCM 驻留 |
| C 事件环 | 1MB（≈数万条事件） | 每条事件 ~16B |
| 单帧 PCM | 64KB（≈170ms） | 超长帧拒绝并留证 |
| 判定窗口 | ≤120 帧 / ≤4096 事件 | guest 单次判定上限 |

超限行为：**拒绝并留证**（`audio.over-quota` 审计 + diagnostics hint），不静默截断。环形覆盖计 `audio.frame-overwritten`，事件环覆盖计 `audio.event-overwritten`，避免"样本被悄悄换掉"误读为判定波动。

### 2.3 统一审计/诊断

- 审计：`audio.granted/denied/over-quota/frame-served/captured/released/judged`、`audio.sample-prepared`（样本预处理）、`audio.event-throttled`（事件超并发预算）、`audio.param-generated`（空间参数生成）、`audio.frame-overwritten`/`audio.event-overwritten`
- 诊断：`diagnostics.content.audio = { frames, bytes, samples, events, overwritten, judge, params }`
- 采集能力状态如实上报：dev 无采集源时 `sources: ["synthetic"]` 且明示"真实采集需浏览器上下文"

---

## 3. 通道 A：连续流判定 audioJudge [P0] [设计📌，v1 已定案]

通话/音乐/视频声音的连续 PCM 旁路判定，v1 设计完整保留：

- **通道形态**：采集源（可插拔）→ PCM 帧 → shm 环形缓冲 `/dev/shm/bkc-audio` → guest `audio-stats.sh`
- **源接口**：`registerAudioSource(name, fn)`；`synthetic`（正弦/静音/白噪，dev 验证）、`capture`（`captureStream()` 音轨，生产无需麦克风权限）、`mic`（`getUserMedia()`，需授权）
- **环形缓冲**：元数据区 4KB（采样率/位深/声道/写指针/帧序号/覆盖计数）+ 数据区 ≤4MB；宿主写、guest 只读
- **判定协议**：`audio-stats.sh`（busybox od+awk）输出 `{frames, rms, peak, zeroCrossRate, silenceRatio, dcOffset}`——响度统计、VAD 雏形、直流偏置检测
- **接线**：manifest `audioJudge: [{name, source, sampleRate?, channels?, windowFrames?}]`（≤4 路）

---

## 4. 通道 B：样本池预处理 audioSamples [P1] [设计📌，v2 新增]

**游戏音效、UI 音、通知音的加成主体**——这些不是连续流，是**预加载样本 + 事件触发**。

### 4.1 为什么事件脉冲是独立通道形状

游戏音效的特征：样本预加载（非流式解码）、毫秒级触发、同一样本高频复用、并发叠加、优先级抢占、空间化。环形缓冲对它既浪费（事件稀疏）又失真（丢时间戳）。**必须用"样本池 + 事件环"双结构。**

### 4.2 通道形态

```
音效资产(wav/ogg) → 宿主解码 → PCM 样本池(MemoryFs) → guest 离线预处理
  (响度归一化增益表 / 静音裁剪点 / 格式统一) → 标准化样本池 → 主路径加载
```

### 4.3 预处理协议

`scripts/audio-prep.sh`（busybox od+awk）：对每个样本算 `{rms, peak, silenceHead, silenceTail}` → 产出**归一化增益表**与**静音裁剪点**。主路径按表加载 → 减少运行时增益计算、统一响度、省内存（裁掉静音头尾）。

**真优化点**：离线一次性计算，不占实时预算；数据在 guest 内处理不出设备；增益表可审计（防止恶意资产通过异常增益绕过响度治理）。

### 4.4 接线

manifest `audioSamples: [{name, url|bytes, format, normalize?: true, trimSilence?: true}]`——与 `fileMounts` 同构，宿主解码（复用 Necko），guest 预处理，产出供主路径消费。

---

## 5. 通道 C：事件脉冲治理 audioEvents [P1] [设计📌，v2 新增]

### 5.1 事件环结构（非 PCM 环）

shm 中每条事件定长：`{sampleId:u16, gain:i16, pan:i16, ts:u64, priority:u8}`（~16B）。写指针回绕覆盖最旧事件并计 `audio.event-overwritten`。

### 5.2 guest 判定协议

`scripts/event-stats.sh`：对窗口内事件算 `{eventRate, peakConcurrent, loudnessSum, priorityHistogram}`——
- `eventRate`/`peakConcurrent`：并发预算决策依据（超预算 → 审计 `audio.event-throttled`，**不直接限流**，主路径执行）
- `loudnessSum`：响度累积，防止多音效叠加削波
- `priorityHistogram`：优先级抢占策略的可观测性

### 5.3 边界

guest 只做**判定与决策依据**，不碰触发调度与实时混音——那是 WebAudio/AudioWorklet 的领地。加成在"事件行为可观测、可审计、可随会话治理"。

---

## 6. 通道 D：空间参数离线生成 audioParams [P2] [设计📌，v2 新增]

3D/VR 音频的加成在**参数**，不在实时卷积：

- guest 离线生成 HRTF 卷积核、距离衰减曲线、Ambisonics 解码矩阵（一次性/pref 变更后重算）
- 主路径只做实时卷积查表——不进 guest
- 审计 `audio.param-generated`（含算法标识与参数哈希，防篡改）

---

## 7. 其他场景映射 + guest 推理交汇

| 场景 | 通道族接法 |
|---|---|
| 语音助手/语音输入 | A（VAD/端点判定）+ guest 推理（关键词唤醒，受 P2 止损线） |
| AudioWorklet/合成器 | ② 参数预设离线验证 + ③ 音色库判定；实时 DSP 留页面侧 |
| 无障碍音频（TTS 流） | 与 Agent a11y 树联动的音频描述判定（§与 `BKCSandboxAgentA11y` 交汇） |

**推理交汇**：`audioJudge`/`audioEvents` 的轻量特征是**入口不是终点**。真 VAD / 音频指纹 / 关键词唤醒 / 版权识别走已落地的 `BKCSandboxAgentInfer.sys.mjs`（可注入后端）：

```
audioJudge/audioEvents(轻量特征 JSON) → infer.* (guest 后端, 模型判定) → Agent 感知事实
```

共享同一会话租约、capability 与 kill-switch——"模型与音频数据同在一个沙箱信任边界内，一并拔线"。风险同 P2 止损线：真 wasm 模型算子/性能未验证，不投入大模型。

---

## 8. 会话化能力治理 [P1] [设计📌]

### 8.1 能力模型（按通道族细分，默认全不给）

| capability | 含义 |
|---|---|
| `audio.judge` | 连续流旁路判定（通道 A） |
| `audio.sample` | 样本池预处理（通道 B） |
| `audio.event` | 事件环治理（通道 C） |
| `audio.param` | 空间参数生成（通道 D） |
| `audio.capture` | 采集音轨/麦克风（写路径，显式声明） |

与 `content.*`/`infer` 同策略：受令牌 scope/租约约束，登记 ≠ 授权。

### 8.2 生命周期与 kill-switch

- 缓冲/样本池/事件环/采集句柄绑定 `Session.run` 的 finally：会话终止即全部释放。
- 麦克风/通话场景：租约终止（含 `plane.revoke` kill-switch）→ **自动停止采集 + 挂断通话**，解决"麦克风残留占用"隐私痛点。
- 审计 `audio.captured`（开始）/ `audio.released`（结束，带 reason）。

### 8.3 Agent 工具面

`rpc("act", {op:"tool", tool:"audio.judge"|"audio.event", args})` → 返回 guest 判定 JSON。与 `content.imageStats` 同式——只读已裁决事实，不在 act 路径触发 guest 执行。

---

## 9. 分期与实现状态（v2 扩展为通道族）

| 阶段 | 项 | 状态 | 验证 |
|---|---|---|---|
| P0 | 中枢 audio 维度（多形状配额/审计/诊断） | ✅ | xpcshell 单元 |
| P0 | 通道 A audioJudge + synthetic 源 + `audio-stats.sh` | ✅ | e2e：合成 PCM → guest 特征 = 宿主复算 |
| P0 | shm PCM 环形缓冲（写指针/覆盖计数/只读） | ✅ | 覆盖计数与样本一致性回归 |
| P1 | 通道 B 样本池 + `audio-prep.sh` | ✅ | e2e：增益表/裁剪点 = 宿主复算 |
| P1 | 通道 C 事件环 + `event-stats.sh` | ✅ | 事件密度/并发统计回归 |
| P1 | 会话化能力治理 + Agent 工具面 | 📌 | 用户决策：纯通道先行，Agent 交汇后置（见 §12 决策记录） |
| P2 | 通道 D 空间参数离线生成 | 📌 | HRTF 核确定性验证 |
| P2 | capture / mic 真实采集源 | 📌 | 需完整浏览器上下文 |
| P2 | 实时治理（优先级/jitter/背压，旁路） | 📌 | 生产上下文 |
| P2 | 与 guest 推理通道交汇（真 VAD/指纹） | 📌 | 受 P2 止损线约束 |

**回归基线（已落地部分须不回归）**：boot e2e、DNS 通道 14 PASS、端口发布 8 PASS、Agent 四套 167 PASS、音频通道族回归（`/tmp/unk-test/audio-channel-test.js`）。

---

## 10. 已知限制（如实）

1. **实时主路径不可进 guest**：wasm 单线程 + 处理栈装不下，延迟不可控——②③ 不承诺"更低播放延迟"或"更好实时音质"，加成只在资产预处理、参数生成与旁路治理。
2. **dev 验证用合成源**：通道语义（shm 布局/环形覆盖/事件环/协议/配额）可充分验证；真实采集与游戏资产需浏览器上下文，与 imglib/a11y 同一限制。
3. **guest 判定天花板**：od+awk 只做 RMS/过零率/静音/直流/事件统计；真 VAD/指纹/关键词走 guest 推理通道，受其 P2 止损线约束。
4. **覆盖是设计行为**：环形缓冲与事件环覆盖须以 `frame-overwritten`/`event-overwritten` 审计显式化，避免误读为判定波动。
5. **A/V 同步不碰**：视频音轨旁路副本只读，不介入播放时钟；同步问题归内核主路径。
6. **事件治理不越界**：guest 提供并发/响度决策依据，不直接限流或抢占——实时调度归 WebAudio/AudioWorklet。

---

## 11. 一句话设计结论（v2）

音频加强是一个**通道族**，不是一个通道：按流形状分为连续流判定（A）、样本池预处理（B）、事件脉冲治理（C）、空间参数生成（D）四条；价值在**优化三位置**里做实②③——让资产更干净、参数更可控、行为可判定可治理、生命周期随会话一并拔线；实时主路径（①）始终留内核，不碰。

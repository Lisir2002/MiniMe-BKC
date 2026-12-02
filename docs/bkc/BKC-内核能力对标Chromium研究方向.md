# BKC 内核能力对标 Chromium：研究方向报告

> 日期：2026-12-02　｜　对标对象：Google Chrome / Chromium（含 CDP、WebDriver BiDi、WebMCP、内置 AI）
> 定位：本报告只回答"我们该研究什么"，不重复已落地内容。已落地能力见 `unkernel-复用评估报告.md` §5.11–§5.17。

---

## 0. 一页结论

我们和 Google 走的是**两条不同的路线**，不是同一条赛道的快慢问题：

- **Google 的路线**：从 Web 侧向上收编——站点用 WebMCP 主动暴露工具 [1][2]，浏览器用 CDP/内置 AI 提供底座 [3][8]，Agent 跑在浏览器之外连进来。
- **我们的路线**：从内核侧向下扎根——Agent 控制面 **内生**于沙箱，感知/行动/审计/端口/内容通道共用同一套会话租约，模型与工具也准备放进 guest [§5.11–§5.17]。

因此，"对标"的正确姿势不是追平 Chrome 的每一项 API，而是找到**我们有、Chrome 结构上拿不到**的差异化卡位。

| 优先级 | 研究方向 | 一句话 | 是否建议做 |
|---|---|---|---|
| **P0** | AX 快照压缩与恢复句柄 | 把"快照-行动"循环的 token 成本与 ref 稳定性做成内核原生能力 | ✅ 立即做 |
| **P1** | WebMCP 兼容层（双轨感知） | 站点有工具走工具、没工具回退 a11y 树 | ✅ 跟 149 节奏做 |
| **P1** | "沙箱+采集"工具面 | 把加强流通道接成 Agent 的感知外延，Chrome 无对位能力 | ✅ 做，差异化最强 |
| **P2** | 端侧模型沙箱推理 | 不追 Prompt API，把小模型放进 guest 与 Agent 同受租约/审计 | 🔬 探索性 PoC |
| **P2** | 协议层卡位 + BiDi 适配 | JSON-RPC 开放标准化 + 轻量 BiDi 桥（补 Chrome 缺失的 a11y） | 🔬 探索性 |
| — | 自建 CDP 兼容层 | 追一个 experimental、第三方受限的移动靶 | ❌ 不做 |
| — | 追 Chrome 内置 AI API | 非上游、CEF 拿不到、单厂商模型 + 政策反对 | ❌ 不做 |
| — | 以 BiDi 为主协议 | Chrome 上只是 CDP 翻译层，a11y 整类缺失、性能有损耗 | ❌ 仅做适配层 |

---

## 1. 对标框架：能力矩阵

| 能力维度 | Chromium / Google 现状 | 我们（BKC）现状 | 差距性质 |
|---|---|---|---|
| **感知面** | CDP `Accessibility.getFullAXTree/getPartialAXTree/queryAXTree` 输出带 `AXNodeId` 的树 [3]；上层（Playwright/browser-use）压成短 ref [4] | 已有真实 a11y 树 backend + 全局单调 ref + `E_STALE_REF` [§5.16/5.17] | **相当**，但我们的压缩/恢复尚未产品化 |
| **行动面** | CDP 输入域 + Playwright locator；站点侧 WebMCP 结构化工具 [1][2] | 语义分发（click/fill/select/press/scroll/navigate/eval）+ a11y 原生动作优先 [§5.16] | **相当**，工具面是我们缺口 |
| **协议面** | CDP（experimental、第三方受限）+ WebDriver BiDi 跨浏览器 [6]；Chrome 的 BiDi 是 CDP 翻译层 [6] | 最小化 JSON-RPC over loopback TCP，与 PortBridge 同式 [§5.12/5.16] | 我们更轻，但生态外部不可对接 |
| **站点工具化** | WebMCP：`navigator.modelContext`，Chrome 146 Canary [1]、149 原生 [2]，W3C WebML CG 孵化，origin trial | 无——我们是"无站点配合"的通用接管 | **我们缺**，需兼容层补齐 |
| **端侧模型** | Prompt API 自 Chrome 148 稳定，Gemini Nano 2–4B，硬件门槛 22GB/16GB RAM/4GB VRAM [8][9] | 无——但已有 wasm guest + JSPI + 核外脚本迁移经验 [§5.2/5.3/5.9/5.10] | 路线不同，我们的机会在"模型也进沙箱" |
| **隔离边界** | 站点隔离/进程沙箱；a11y 树**止于 tab 边界**，文件选择器/原生对话框退回坐标截图 [4] | unkernel wasm guest + 专用内容流通道（fileMounts/imageJudge/MemoryFs）[§5.11/5.13–5.15] | **我们独有**，Chrome 结构上拿不到 |
| **权限与审计** | 站点权限 + 用户手势；Agent 侧无统一账本 | 单次令牌 + scope/capabilities + 独占租约 + `agent.*` 审计 + kill-switch [§5.16] | **我们领先** |
| **会话生命周期** | 标签页关闭即失联，端口/句柄无统一发布契约 | 端口发布、内容通道、Agent 均随会话终止统一释放 [§5.12/5.13/5.16] | **我们领先** |

**核心判断**：Chrome 的强项在 Web 生态标准化（WebMCP）和端侧模型底座；我们的强项在**内生控制面 + 沙箱隔离 + 统一治理**。四条 P0/P1 方向里，有三条是把我们的强项产品化，只有一条（WebMCP）是补短板。

---

## 2. 研究方向详述

### R1 · AX 快照压缩与恢复句柄（P0，立即做）

**Chromium 现状**：CDP `Accessibility` 域返回完整 `AXNode` 数组，每个节点含 `role/name/ignoredProperties/childIds/backendDOMNodeId/frameId` [3]。生态里的通行做法是把它压成"每个交互节点一个短 ref"的扁平快照，再让模型用 `ref=e7` 反向定位节点——**"id 就是契约"** [4]。近期数据点：Vercel Labs 的 agent-browser v0.45 通过 WebDriver BiDi 提供跨 shadow root/iframe 的语义树，宣称每步 token 开销比截图/DOM dump 降低约 90% [7]；Terminator 把同样的"带 id 节点"模型扩展到桌面 UIA，用 6 字符 BLAKE3 hash 作为稳定句柄 [4]。

**我们的基础**：已有全局单调 ref（永不复用）、`E_STALE_REF` 显式失配、真 a11y 树 backend [§5.16/5.17]。这正好是"id 契约"的地基，缺的是**压缩**与**恢复**两件事。

**机会点**：
1. **快照压缩**：过滤 `StaticText/InlineTextBox` 等噪音节点，合并叶子、裁剪纯装饰子树，输出紧凑文本快照；提供 `depth`/`interestingOnly` 参数。目标是把一次快照的 token 压到当前的一半以下。
2. **恢复句柄**：跨导航/重建后，不为"同一个逻辑控件"重新分配 ref，而是用「role + accessible name + frame 路径 + 结构位置」计算稳定句柄，把旧 ref 映射到新 ref 而非直接失效。这是对 `E_STALE_REF` 的**增强而非替换**——映射失败仍显式报错。
3. **增量快照**：只返回自上次快照以来变化的节点（`nodesUpdated` 语义 [3]），配合我们已有的 ref 表做差量。

**落地步骤**：在 `BKCSandboxAgentA11y.sys.mjs` 的 snapshot 路径加 `compact`/`delta` 选项 → 建 ref 恢复映射表（结构签名 → ref）→ 补回归到 `agent-plane-test.js`（压缩不丢交互节点、失配仍报错、跨导航可恢复）→ 用真实快照测 token 前后对比。

**验收标准**：典型页面快照 token 数下降 ≥40%；交互节点召回 100%；`E_STALE_REF` 在映射失败时仍触发（不得静默错点）。

**风险**：结构签名可能撞号（同名按钮多个）→ 必须带序号消歧，撞号时宁可返回 `E_STALE_REF` 也不猜。

---

### R2 · WebMCP 兼容层：双轨感知（P1，跟 Chrome 149 节奏）

**Chromium 现状**：WebMCP 由 Google 与 Microsoft 工程师于 2025 年联合发起，2025-08 在 W3C WebML CG 发布提案，2025-09 正式成为该 CG 交付物；2026-02-10 在 Chrome 146 Canary 以实验 flag（`#enable-webmcp-testing`）落地 [1]。据 Google 2026 I/O 分享，WebMCP 将在 Chrome 149 以原生支持形式开放 [2]。核心是 `navigator.modelContext`——站点把 JS 函数/HTML 表单作为结构化工具暴露给浏览器内 Agent，让 Agent 从"视觉模拟"转向"逻辑直连" [1]。调试侧 `chrome-devtools-mcp@1.13.0` 已支持 `--categoryExperimentalWebmcp` 与 `--enable-features=WebMCP` [3]。

**我们的缺口**：我们的 Agent 是"无站点配合"的通用接管——任何页面都能读 a11y 树行动，但**拿不到站点主动暴露的结构化工具**，在支持 WebMCP 的站点上效率低于原生方案。

**机会点**：做**双轨感知**——
- 站点暴露了 WebMCP 工具 → 优先调用工具（确定性、高可靠、低 token）；
- 站点没暴露 → 回退到我们已有的 a11y 快照-行动循环；
- 两轨统一在我们的 `snapshot/act` 协议与同一份审计账本下，上层大脑无感知差异。

这与 Chrome 的路线**互补而非竞争**：Chrome 需要站点改造来暴露工具，我们则保证"任何站点都能被接管"。双轨让我们覆盖面更大。

**落地步骤**：在 context backend 注册项里增加 `webmcp` backend，探测页面 `navigator.modelContext` 及已注册工具 → 把站点工具映射为我们的 `capabilities`/工具描述 → `act` 分发优先走工具，失败降级 a11y → 加开关 `bkc.sandbox.agent.webmcp`（默认开着跟随站点）→ 回归测试覆盖两轨切换与降级可见性。

**验收标准**：有 WebMCP 工具的站点走工具路径且审计记录 `agent.webmcp.tool`；无工具站点行为不变；工具调用失败可降级并留痕。

**风险**：WebMCP 仍在 origin trial/实验阶段，规范可能变动 [9] → 兼容层按能力探测而非硬编码版本，降级路径永远保留。

---

### R3 · "沙箱 + 采集"工具面（P1，差异化最强）

**Chromium 现状**：这是 Chrome **结构上拿不到**的能力。浏览器 a11y 树只覆盖网页内容，一旦流程碰到原生文件选择器、系统对话框、桌面上其他 app，节点 id 就失效，只能退回截图与坐标 [4]。站点侧 File System Access API 受权限和用户手势约束，Agent 无法像自有沙箱那样自由读写。

**我们的基础**：我们已有专用内容通道——`fileMounts`（文件挂载）、`imageJudge`/`runImageStats`（图像统计）、MemoryFs/9p、`/dev/shm`，并有前后对照基准数据 [§5.13–§5.15]。

**机会点**：把这些通道**注册成 Agent 工具**，让 Agent 的感知不局限于 DOM：
- `content.readFile`：读沙箱内文件（走 MemoryFs，不碰宿主）；
- `content.imageStats`：对图像做 RGBA 统计/判定（复用 `runImageStats`）；
- `content.videoFrame`：取视频帧做感知；
- `content.listMounts`：枚举可用挂载。

这些工具与 `snapshot/act` 共用同一会话租约、同一审计账本、同一 kill-switch。Chrome 的 Agent 要读个文件得弹系统对话框、退回坐标点击；我们的 Agent 直接在沙箱内完成。**这是最值得对外讲的一条差异化。**

**落地步骤**：在 `BKCSandboxAgent.sys.mjs` 的工具注册表接入内容通道 API → 新增 capabilities `content.read/image/video` （默认 **不给**，与 `eval` 同策略，写路径显式声明）→ 回归验证越权拒绝 + 审计留痕 → 跑一次"Agent 读图判定"的端到端 PoC。

**验收标准**：未声明 capability 时 `E_CAP`；声明后工具调用成功且与直接调通道结果一致；工具调用全程 `agent.*` 审计可查。

**风险**：内容通道的大载荷（图像统计结果）走 JSON-RPC 可能撑爆响应 → 复用已验证的 UTF-8 字节写入修复 [§5.16]，必要时分页返回。

---

### R4 · 端侧模型沙箱推理（P2，探索性 PoC）

**Chromium 现状**：Prompt API 自 Chrome 148 在桌面端稳定（扩展自 138 起），底层 Gemini Nano 约 2–4B 参数，每设备下载一次约 4GB [8][9]。支持文本/图像/音频输入、JSON schema 约束的结构化输出、会话克隆与上下文计数；但原生 tool use 仍是实验 flag，WebMCP 是独立 API 且仍在 origin trial [9]。硬件门槛很高：22GB 磁盘、16GB RAM、4+ CPU 核、4GB+ VRAM（音频输入需 GPU）[8]。更关键的是，Mozilla、WebKit、W3C TAG、Microsoft 均正式反对这一单厂商 API 进入 Web 标准 [9]。

**我们的判断**：**不追 Prompt API**。理由：①非上游、CEF/嵌入式场景拿不到；②单一厂商模型与政策绑定，可移植性差；③硬件门槛与我们的沙箱轻量化定位冲突；④四个主要对手方反对，标准化前景不明。

**我们的机会**：把**小模型放进 guest 沙箱**，与 Agent 同受租约/审计/kill-switch 管辖。我们已有 wasm guest + JSPI + 核外脚本迁移（AdShield 词库判定器、Python 采集快照提取器）[§5.2/5.3/5.9/5.10]——把"模型推理"当成又一个核外脚本即可。差异点：Chrome 的模型跑在浏览器进程内、受 Chrome 策略管辖；我们的模型跑在 guest，与页面、与 Agent 同一信任边界，可被同一 kill switch 一并拔线。

**落地步骤**：选一个小型结构化抽取/分类模型 → 在 guest 内跑推理 PoC（复用核外脚本通道）→ 与 R3 的内容通道组合成"沙箱内读图→沙箱内推理→沙箱内出结果"闭环 → 测延迟/内存/审计开销。

**验收标准**：PoC 端到端跑通；推理过程可审计；kill switch 能同时终止 Agent 与模型会话。

**风险**：wasm 内模型性能与算子支持是未知数 → 先做最小模型可行性验证，不达标即止损，不投入大模型。

---

### R5 · 协议层卡位与 BiDi 适配（P2，探索性）

**Chromium 现状**：CDP 是 experimental 的调试协议，第三方受限制；WebDriver BiDi 是跨浏览器标准，但**Chrome 的 BiDi 是 `chromium-bidi` 翻译层**（跑在 tab/Node 里的 JS，最终仍转成 CDP）[6]。Puppeteer 官方明确：BiDi 模式**不支持 Accessibility 整类与 ARIA selector**，也不支持 response body、Tracing、`createCDPSession` [6]。性能上，Puppeteer 维护者 2026-02 的一次测量显示，同一工作在 Chrome 上 BiDi 模式底层 CDP 往返 7662ms、CDP 模式 4505ms [6]。Firefox 从 Selenium 4.47 起阻止 .NET/Python/Ruby 的 CDP 访问，强化 BiDi 为跨浏览器协议；Selenium 4.53（2026-11）才给 Python/JS 加上 a11y snapshot（Java/Ruby/.NET 稍后）[5]。Safari 的 BiDi 支持刚起步 [6]。

**我们的机会**：两件事——
1. **协议开放**：把我们已经验证过的 JSON-RPC over loopback TCP 契约（`snapshot/act/observe/navigate/eval`）文档化开放，让外部大脑能对接我们，而不是我们适配每一个外部协议。这是轻量、可审计、与我们端口发布同式 [§5.12/5.16]。
2. **BiDi 适配层**：做一个薄适配，让 BiDi 客户端连到我们的 Agent plane——尤其是 **a11y snapshot 这块 BiDi 在 Chrome 上缺失、而我们原生就有**，这是我们可以反向输出的能力。

**明确不做**：自建 CDP 兼容层。CDP 是移动靶、第三方受限、生态已有 Playwright/Puppeteer，自建无生态位。

**落地步骤**：整理协议 schema 文档 → 实现 BiDi a11y snapshot 的最小适配 → 用一个现成 BiDi 客户端验证连通。

**验收标准**：外部客户端能通过适配层拿到我们的 a11y 快照并回写动作；协议文档可独立对接。

**风险**：BiDi 规范仍在演进（Selenium 各 binding 支持不齐 [5]）→ 只做最小子集适配，不做全协议实现。

---

## 3. 不建议方向及理由

| 方向 | 不建议的理由 |
|---|---|
| **自建 CDP 兼容层** | CDP 标记 experimental、第三方受限 [3][6]；上游移动靶，永远追不完；生态已有 Playwright/Puppeteer，自建无生态位。我们的 JSON-RPC 壳已够用。 |
| **追 Chrome 内置 AI / Prompt API** | 非上游、CEF 与嵌入式拿不到；单厂商模型 + 使用政策绑定 [9]；硬件门槛高 [8]；Mozilla/WebKit/W3C TAG/Microsoft 正式反对 [9]。我们的正确姿势是 R4——把模型放进自己的沙箱。 |
| **以 BiDi 为主协议** | Chrome 上只是 CDP 翻译层，有性能损耗（7662ms vs 4505ms）[6]；Puppeteer BiDi 不支持 Accessibility 整类，等于自废感知 [6]；各 binding 支持不齐 [5]。只能做适配层（R5），不能做主协议。 |

---

## 4. 分阶段路线图

| 阶段 | 目标 | 交付物 | 验收 |
|---|---|---|---|
| **P0（当前）** | 把感知循环成本与稳定性产品化 | AX 压缩 + 增量快照 + 恢复句柄；回归补丁 | 快照 token ↓≥40%，交互节点召回 100%，失配仍显式报错 |
| **P1（1–2 季度）** | 补齐站点工具面 + 打出差异化 | WebMCP 双轨兼容层；内容通道 Agent 工具面 | 两轨切换与降级可见；内容工具越权拒绝且审计可查 |
| **P2（探索）** | 卡位协议与端侧推理 | guest 模型推理 PoC；BiDi a11y 适配；协议开放文档 | PoC 闭环跑通；外部客户端可对接 |

---

## 5. 结论

1. **不要在同一条赛道上追赶 Chrome。** 我们赢在"内生控制面 + 沙箱隔离 + 统一治理"，Chrome 赢在"Web 标准化 + 端侧模型底座"。对标的目标是**放大我们的不对称优势**，不是逐项复刻。
2. **P0 立即可做**：AX 快照压缩/恢复句柄——地基（全局单调 ref、`E_STALE_REF`）已经打好了，产品化即可见效，且有 token 成本的量化验收标准。
3. **P1 一手补短板、一手打差异化**：WebMCP 兼容层让我们在支持站点上不落后于 Chrome；内容通道工具面则是 Chrome 结构上拿不到的王牌。
4. **P2 只做探索性投入，设止损线**：guest 模型推理和 BiDi 适配都先做最小 PoC，不达标即停，不铺大摊子。
5. **三条红线不动**：不自建 CDP、不追 Prompt API、不以 BiDi 为主协议。

---

## 引用

[1]: https://baike.baidu.com/item/WebMCP/67497600 "WebMCP 提案沿革与 Chrome 146 Canary（百度百科）"
[2]: https://www.163.com/dy/article/L456OP5B0511FQO9.html "Google 2026 I/O：WebMCP 将在 Chrome 149 原生支持"
[3]: https://chromedevtools.github.io/devtools-protocol/tot/Accessibility/ "CDP Accessibility 域官方文档"
[4]: https://t8r.tech/t/node-with-id-a11y-tree-browser-automation "AXNodeId 契约、a11y 树止于 tab 边界、Terminator UIA 句柄（2026-06）"
[5]: https://www.selenium.dev/documentation/release_notes/ "Selenium release notes：4.53 a11y snapshot、4.47 Firefox 屏蔽 CDP"
[6]: https://quidproquo.cc/posts/ai/2026-11-19-cdp-webdriver-bidi "CDP 与 WebDriver BiDi 对比：chromium-bidi 翻译层、性能数据、Puppeteer 限制"
[7]: https://aicrier.com/post/ms7z07nhpinqn4c1khfe "agent-browser v0.45 通过 BiDi 支持 Firefox，token 效率约 90%"
[8]: https://developer.chrome.com/docs/modern-web-guidance/guides/built-in-ai/language-model?hl=zh-cn "Chrome 内置 AI / Prompt API 文档：Chrome 148 稳定、硬件要求"
[9]: https://sgit.ai/articles/a-model-in-the-tab.html "Chrome 内置 AI 现状综述：Gemini Nano、反对声音、tool use 实验性（2026-10）"
[§5.11–§5.17]: /workspace/unkernel-复用评估报告.md "BKC 已落地能力（本报告引用其章节号）"

# BKC 加强流通道设计稿

> 版本：v1（2026-12-01）
> 状态标记：**[已实现✅]** = 本文档随附代码已实现并回归验证；**[设计📌]** = 设计定案、实现待排期（附落地条件）。
> 姊妹文档：`BKC-SANDBOX-INTERFACES.md`（沙箱层接口权威说明，新增通道接口随后并入）。

---

## 0. 问题定义与设计原则

三类载荷（图像/影像/文件）在现有通用通道上形状全错：

| 载荷 | 交通形状 | 现有通道的缺陷 |
|---|---|---|
| 图像 | 请求-响应、KB–MB、解码密集、可渐进 | stdin ≤1MB；guest TCP 逐包 JS 开销 |
| 影像 | 长时渐进流、Range 跳读、背压生命线、体积无上限 | 全量缓冲必死；guest 单线程会被传输冻结 |
| 文件 | 一次性大块、完整性+续传 | stdin 1MB 硬上限；guest TLS 不稳定 |

**四原则（与沙箱既有哲学同源）**：
1. **承载升级，不是策略旁路**：一切通道仍过 manifest 白名单裁决 + 审计，单出口原则不动摇。
2. **协议复杂度归位**：下载/解码/存储留给唯一扛得动的层（宿主 Necko/imglib/mounts），guest 只消费。
3. **降级可见**：能力缺失（硬解未验证、解码通道 dev 不可用）显式上报，不静默。
4. **生命周期随会话**：所有通道资源与 `Session.run` 的 finally 绑定，标签死通道死。

---

## 1. 双层架构总图

```
┌─ 内核内容管线（服务网页）────────────────────────────┐
│  Necko(HTTP/3) → [内容流中枢 P0] → imglib / dom-media / 下载 │
│                        │ 优先级类/配额/content.*诊断          │
└────────────────────────┼──────────────────────────┘
                         │ 交汇点：内容安全判定（独有机会）
┌─ 沙箱通道（服务核外脚本）─┼──────────────────────────┐
│  文件通道(mounts) ← 下载落盘   │  图像通道(shm) ← 解码帧      │
│  guest 只读消费             │  guest 像素判定(AdShield)    │
└──────────────────────────────────────────────┘
```

---

## 2. 内容流中枢 [P0]

**定位**：内容形状感知的调度/计量/观测层。JS 骨架先行（`BKCSandboxContent.sys.mjs`），C++ 管线挂钩（Necko 优先级、SurfaceCache 水位）为 [设计📌]。

### 2.1 优先级类

| 类 | 载荷 | 语义 |
|---|---|---|
| `high` | 视口内图像、正在播放的媒体 | 立即传输 |
| `normal` | 预取图像、文件下载 | 排队 |
| `background` | 预加载、沙箱判定输入 | 空闲时 |

JS 骨架只做**分类记账**（不排队不节流——那是 C++ 管线的事），保证计数与审计口径先统一。

### 2.2 配额模型（独立于 memoryLimitMB）

配额按**通道字节量**计量，不按进程 RSS——大流缓冲顶穿 RSS 配额会把"加强"变"自爆"。

| 配额 | 默认 | 上限来源 |
|---|---|---|
| 文件通道会话总额 | 64MB | pref `bkc.sandbox.content.fileQuotaMB`（≤256） |
| 单文件 | 16MB | 同 pref 体系 |
| 图像帧 | 4MB（≈1080p RGBA） | 硬编码，超大图走分块 |

超限行为：**拒绝并留证**（`file.over-quota` 审计 + diagnostics hint），不静默截断。

### 2.3 统一审计/诊断

- 审计事件：`content.granted` / `content.denied` / `content.over-quota` / `file.served` / `image.frame-served`
- 诊断：`diagnostics.content = { file: {granted, bytes}, image: {frames, bytes}, media: probeMediaDecode() }`
- 影像硬解探测（P3 前置）：`probeMediaDecode()` 如实报告 `hwConfigured`（pref 配置态）与 `hwVerified: false`（dev 无法真探测，生产用 MediaCapabilities 验证）——**配置≠能力，两者分开报**

---

## 3. 文件通道 [P1] [已实现✅]

### 3.1 通道形态

宿主 Necko 下载 → 写入 SDK `MemoryFs` → 经 9p/vsock 挂载进 guest → guest 文件系统直读。**guest 零网络参与**，TLS/续传/完整性全是宿主平台质量。

```
manifest.fileMounts ─→ BKCSandboxContent 裁决(配额/来源) ─→ 宿主下载(nsIHttpChannel)
   → MemoryFs{path: bytes} ─→ chromeKernelFactory({mounts: {"/mnt/bkc": fs}})
   → guest /mnt/bkc/<name> 只读直读
```

### 3.2 manifest schema（`fileMounts`，与 portForwards 同构）

```js
fileMounts: [{
  guestPath: "/mnt/bkc",           // guest 内挂载点，必须 /mnt/ 前缀且不重复
  files: [{
    name: "snapshot.bin",          // guest 内文件名（[A-Za-z0-9._-]，防路径穿越）
    bytes: "…",                    // 来源 A：调用方直供字节
    // 或 url: "http://…",         // 来源 B：宿主下载（须过 allowHosts）
    sha256: "…",                   // 可选：来源为 url 时宿主校验，不符即拒
  }],
}]
```

校验规则（`normalizeTaskManifest` 执行）：≤4 个挂载点、每挂载 ≤8 文件、会话总字节 ≤ 配额（§2.2）、`guestPath` 归一化后防 `..` 穿越、url 来源必须命中 `allowHosts`（且 pref 总门控默认关）。

### 3.3 生命周期与安全

- 挂载随内核实例创建、随会话销毁——与端口发布同一 finally 保证。
- guest 侧只读（MemoryFs 树无写句柄暴露）；审计 `file.served`（带字节数与 sha 前缀）。
- 逆向（guest 产出 → 宿主落盘）：经 `MemoryFs.onChange` [设计📌]，MVP 不开（默认拒绝）。

---

## 4. 图像通道 [P2]

### 4.1 通道形态

```
帧源(可插拔) ─→ RGBA 原始帧 ─→ sdk Shm /dev/shm/bkc-img ─→ guest 脚本(od+awk 像素统计)
   ↑生产：imglib 解码(imgIContainer.draw→DrawTarget，需完整浏览器上下文)
   ↑dev 验证：合成测试图（本设计稿随附验证即此路径）
```

### 4.2 帧源接口（`BKCSandboxContent` 注册制）

```js
registerFrameSource("imglib", async (ref) => ({ width, height, rgba }))
```

- `imglib` 源 [设计📌]：imgITools 解码 + draw 到软件 DrawTarget 取像素；落地条件 = 完整浏览器上下文（xpcshell 无 gfx 上下文，imgIContainer 拿不出像素数组——已核实）。
- `synthetic` 源 [已实现✅]：确定性测试图（Ramp/棋盘），用于通道端到端验证与回归。

### 4.3 guest 侧判定协议

`scripts/image-stats.sh`（busybox 纯 ash+od+awk，无 python 依赖）：
- 输入：`/dev/shm/bkc-img`（RGBA 字节流）+ argv 元数据（宽/高/通道格式）
- 输出：单行 JSON `{width,height,meanR,meanG,meanB,alphaMin,brightness}`
- 判定语义：统计骨架。真实内容判定器（肤色比/纹理/黑边检测）为后续词条式扩展，**词库本地红线不变**（数据不出设备，判定在 guest）。

### 4.4 会话级接线

manifest `imageJudge: [{ name, source, width?, height? }]`（≤4 帧）：Host 开 `shm: true` 启内核 → 帧写 `/dev/shm/bkc-img`（超 4MB 拒绝）→ guest 执行判定脚本 → stdout JSON 进结果，`diagnostics.content.image` 记账。

---

## 5. 影像通道 [P3] [设计📌，探测已实现✅]

**主动收窄**：完整影像流进 guest 是反目标（无硬解、无显示管线、wasm 单线程——传输冻结内核，端口桥攻坚已实证）。

| 项 | 状态 | 内容 |
|---|---|---|
| 硬解探测 | [已实现✅] | `probeMediaDecode()`：pref 配置态如实上报 + `hwVerified:false` 显式标注；生产以 MediaCapabilities 真探 |
| 关键帧提取 | [设计📌] | dom-media 解码管线 → 抽帧 → 复用图像通道 shm 进 guest（缩略图/审核场景） |
| MSE/播放 | 不在本工程 | 播放管线留在内核，guest 不碰 |

---

## 6. 内核内容管线挂钩 [设计📌]

中枢的 C++ 侧（需完整构建，另案排期）：

| 挂钩点 | 内容 | 落地条件 |
|---|---|---|
| `netwerk/` 抓取优先级 | 视口预测预取、Priority Hints 接入优先级类 | 完整构建环境 |
| `image/` SurfaceCache | 内存水位治理对接配额模型 | 同上 |
| `dom/media/` | 硬解使能矩阵探测（VAAPI 等） | 平台驱动矩阵 |
| `uriloader/exthandler/` | 下载断点续传+SHA-256 校验、直通文件通道 | 同上 |

---

## 7. 分期与实现状态

| 阶段 | 项 | 状态 | 验证 |
|---|---|---|---|
| P0 | 中枢骨架（分类记账/配额/审计/诊断/硬解探测） | ✅ | xpcshell 单元 + e2e |
| P1 | 文件通道（下载→mount→guest 校验和一致） | ✅ | e2e：宿主下载→guest sha256sum 逐位一致 |
| P2 | 图像通道（帧源→shm→guest 像素统计） | ✅（synthetic 源） | e2e：guest 统计 = 宿主合成参数 |
| P2 | imglib 真实解码源 | 📌 | 需完整浏览器上下文 |
| P3 | 硬解真探测 / 关键帧提取 | 📌（探测骨架 ✅） | 生产上下文 |
| P0+ | C++ 管线挂钩 | 📌 | 完整构建 |

**回归基线**：boot e2e、DNS 通道 14 PASS、端口发布 8 PASS 不回归。

---

## 8. 已知限制（如实）

1. 图像通道 dev 验证用合成帧源——通道语义（shm 布局/协议/配额）已验证，真实解码源待浏览器上下文。
2. 文件通道 url 来源依赖宿主 http（dev 无 NSS，https 不可用，与 distro 镜像同一限制）；真实浏览器无碍。
3. MemoryFs 挂载为内存驻留：大文件走 [设计📌] 的磁盘/OPFS 载体（`BlockDevice` 契约已具备）。
4. 媒体硬解探测在 dev 只报配置态，不冒充能力。

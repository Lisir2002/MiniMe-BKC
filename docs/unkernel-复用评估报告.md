# unkernel 开源复用评估与 BKC 整合验证报告

**日期**：2026-11-30
**结论**：开源确认 ✅ 实机验证通过 ✅ 可以直接复用并按 BKC 需求改造

---

## 一、开源与许可确认

| 项目 | 事实 |
|---|---|
| 仓库 | github.com/pithings/unkernel（TypeScript 主导，内核 Zig 编译） |
| 许可结构 | **JS SDK / web 页面 = MIT**；**内核 wasm（Linux 7.3.4 + arch/wasm 补丁）= GPL-2.0-only**；LLVM 补丁 = Apache-2.0 WITH LLVM-exception |
| 维护者 | Pooya Parsa（**pi0**，UnJS/Nuxt 核心维护者）——此前文档担心的"单人项目供应链风险"显著低于预期 |
| 版本 | 最新 npm 包 `0.3.0-261129-61519ce`（日更节奏），仓库 package.json 为 0.3.0 |
| 嵌入许可影响 | MIT SDK 可无义务嵌入 BKC；GPL-2.0 的内核 wasm 以**独立文件分发**（运行时加载、非静态链接），随 BKC 分发时附源码指引即可履行义务 |

**⚠️ 实测坑位**：`npm install unkernel` 会装到 `0.0.0` 占位版（无 exports）。**必须锁定完整版本号**安装，如 `unkernel@0.3.0-261129-61519ce`。整合进 BKC 时版本+哈希双锁定。

## 二、沙箱实机验证（本机 Linux x64，Node 24.22）

| 实验 | 结果 |
|---|---|
| 基础系统启动（无镜像） | ✅ 内核就绪 **100ms**，sha256sum/文件系统正常 |
| JSPI 依赖 | Node 22 默认无 JSPI，需 **Node 24**（或 BKC 内核：我们基于 Firefox 163 fork，原生满足） |
| Alpine 3.24.4 发行版 | ✅ 首次启动 4.9s（含镜像下载+SHA-256 校验），`uname -a` 返回 `Linux unkernel 7.3.4+ aarch64` |
| 沙箱内网络（directBackend → 宿主 socket） | ✅ `wget https://example.com` 拿到完整 HTML；`wget https://www.baidu.com` 2349 字节 |
| 进程/内存 | ✅ 真实 MMU（Sv39），fork/COW 可用，exec 返回 stdout/stderr/exitCode |
| **沙箱内包管理（2026-11-30 晚补测）** | ✅ 基础系统自带 busybox **304 个指令**；Alpine 内 `sudo apk update`（5991 个 aarch64 包，3.6s）→ `apk add jq`（2s）→ jq-1.8.2 正常执行。要点：默认用户 `uid=1000`（wheel 组免密 sudo）；**不传 net 后端即无网络**（与 BKC 默认拒绝设计同构）；BKC 集成时 allowlist 需放行 `dl-cdn.alpinelinux.org` 等仓库域，且一次性会话下装包不持久，需 distro 预装或磁盘桥 |

## 三、BKC 改造点（按特有需求优化清单）

1. **网络桥（最大改造点，也是最大收益点）**：SDK 的 `net` 接受任意实现 `connect/lookup/udp` 的对象——用 BKC 内核的 `nsISocketTransportService` / `nsIIOService` 实现自定义 backend，替代 directBackend/wispBackend。沙箱流量自动获得：内核 Cookie 会话罐、Sec-Fetch 指纹、出口代理容灾。
2. **磁盘桥**：`BlockDevice` 接口挂 BKC profile 目录（9p/宿主桥），替代 IndexedDB 10GiB 限制。
3. **exec 服务化**：`vm.exec()` 包成内核内部服务（`bkc.sandbox.*` pref 门控 + JSWindowActor 桥），对外暴露统一的「脚本任务」接口：manifest（镜像、入口、出站白名单、资源上限）→ exec → stdout/stderr/exitCode 回灌 nsIBKCCollector。
4. **watchdog**：wasm trap 会终结整个会话——所有脚本任务按"一次性会话"投递，trap 即重建，与采集器的自纠错哲学一致。
5. **安全边界**：沙箱内零凭据挂载、出站默认拒绝+白名单、复用信誉系统做沙箱出站审计。

## 四、落地路径（沿用三天验证框架）

- **D1**（✅ 已完成）：SDK 在 Node 24 启动真实内核
- **D2**（✅ 已完成）：exec 闭环 + 网络直连验证
- **D3**（✅ 已完成，2026-11-30）：**BKC 策略桥命门实验通过**
  - 实现了 `bkcBridgeBackend`（unkernel NetBackend 契约实现）：出站白名单默认拒绝 + DNS 门控 + 审计日志
  - 白名单内流量正常（example.com 577 字节取回）；白名单外 DNS 直接 `ENOTFOUND`（guest 侧 `bad address`）；子域精确匹配不放行
  - **实验中发现并修复真实安全问题**：guest 可拿 DNS 结果硬编码 IP 直连绕过域名门控（DNS rebinding）——修复为"只有门控 DNS 签发的 IP 才允许 connect"
  - 审计日志完整捕获全部出站意图（dns.lookup / connect.open / dns.denied / connect.denied）
- **D4 内核落地 + 开源合规**（✅ 全部完成，2026-11-30，构建验证通过）：
  - **组件代码**：`toolkit/components/bkc-sandbox/{BKCSandboxNet,BKCSandboxHost}.sys.mjs` + `moz.build` + DIRS 注册 + `bkc.sandbox.*` prefs（默认全关）
  - **vendored 引入**：`vendor/unkernel/`（MIT SDK + GPL-2.0 内核 wasm，GPU 产物未引入；SHA-256 `041e95...270e9` 与 npm 原包一致；上游 commit `6f3b27b9`）
  - **GPL-2.0 义务落地**：
    - `vendor/unkernel/BKC-VENDORED.md`：引入声明（版本/commit/哈希/范围/修改=无/合规清单/升级策略）
    - LICENSE 与 LICENSE-MIT 随行分发；
    - 按本树新的 LICENSES 声明机制（`gen_license_html.py` 收集进 `licenses.json` → 自动渲染 about:license）登记 `unkernel-kernel`（spdx: GPL-2.0-only，notice 内含源码提供指引）与 `unkernel-sdk`（spdx: MIT）双条目——**GPL-2.0 全文与源码获取路径随产品分发**；
    - `LICENSED_UNDER` 精确声明内核 wasm 覆盖路径。
  - **构建验证**：`mach build` 成功，`dist/bin/moz-src/toolkit/components/bkc-sandbox/` 下模块与 wasm 就位（wasm 以符号链接引用源树，符合 moz-src scheme）
  - 备注：`mach lint -l license-declarations` 因沙箱网络装不了 lint venv 跳过；LICENSES 声明已通过构建后端解析验证（licenses.json 实证）
- **MVP**（待做）：unkernel web SDK 捆绑进 chrome JS（JSPI 在内核侧原生可用）→ 适配层 kernelFactory 组装 BKCSandboxNet → 首个真实核外脚本迁入

## 五、遗留项攻坚结果（2026-11-30 晚，全部解决 ✅）

### 5.1 license-declarations linter：0 issues ✅

`mach lint` 失败只是 mach lint venv 装不上（网络限制）。该检查器本体是纯 Python（`tools/lint/license/__init__.py`），依赖只有 `license_expression`（pip 单包）+ 构建 venv 已有的 mozbuild/mozlint。绕过 mach 直接用构建 venv（`_virtualenvs/build/bin/python`，源码树 python/mozbuild 插到 sys.path 最前以覆盖 venv 内旧版 wheel）运行 `lint()`——**全树扫描 0 issues**，LICENSES/LICENSED_UNDER 声明完全合法。

### 5.2 内核侧 JSPI：实测确认 ✅

`xpcshell`（BKC 自己构建的）实测 `WebAssembly.Suspending` / `WebAssembly.promising` 均为 function；`objdir/config.status` 中 `ENABLE_WASM_JSPI=1`——构建配置已含 JSPI，无需任何改动。

### 5.3 内核内置沙箱端到端：wasm Linux 在 BKC 进程内启动 ✅

**`[bkc-sandbox] OK | boot=189ms | exec=7a5ae8...8b6b exit=0 | stopped`**——unkernel wasm Linux 内核在 BKC 自己的 xpcshell（特权 JS 上下文）内 189ms 启动，`sha256sum` 任务结果与本机逐位一致，干净关停。测试脚本：`/workspace/bkc-sandbox-e2e-test.sh`。

踩坑与修复记录（对未来同类集成有参考价值）：

1. **`/workspace/mozinfo.json` 污染**（陈旧残留，topobjdir 记为 /workspace）：mach 从 CWD 逐级向上找 mozinfo.json，导致所有构建把 objdir 解析成 /workspace；且 config.status 又把 mozinfo.json 写回 /workspace，形成自续环。删除后恢复。
2. **config.status 必须从 objdir 内执行**：它把 `os.path.realpath(".")` 当 objdir，从错误目录执行会污染整个后端。
3. **vendor 时 `cp` 平铺陷阱**：`cp dir/*.mjs dest/` 丢失 `_chunks/` 子目录层级，导致 SDK 相对导入失败（此前误判为模块加载器问题）。
4. **xpcshell 特权上下文缺 Web 全局**：SDK 需要 `performance`/定时器/微任务——新增 `BKCSandboxShim.sys.mjs`（ChromeUtils.now 单调钟 + nsITimer 实现的 setTimeout/setInterval/clearTimeout/clearInterval + queueMicrotask），在 SDK 之前加载到系统 backstage 全局。
5. **加载路径**：系统模块只能从可信 scheme 加载——开发期用 resource:// 别名直连源码树；生产形态应为 moz-src://（文件已注册进 MOZ_SRC_FILES）。

### 5.4 MVP 落地（2026-11-30 晚，全部完成 ✅）

- **kernelFactory 适配层入树**（`BKCSandboxHost.sys.mjs`）：
  - `chromeKernelFactory({ net, task })`：生产形态默认工厂——先加载 `BKCSandboxShim.sys.mjs`（backstage Web 全局 shim），再从 **moz-src://** 加载 vendored web SDK（JSPI 原生启用），distro 从 `bkc.sandbox.distro.{alpine,debian}` pref 读取（http(s) 镜像 URL，SDK 自带 SHA-256 校验；留空 = 无发行版基础系统）；
  - `BKCSandboxSession` 升级：`kernelFactory` 与 `makeNet` 均可注入（测试环境 node SDK + directBackend；不注入走 chrome 默认）；net 按会话构建（allowlist 是 manifest 级策略，会话结束即销毁全部连接）；
  - `createBKCSandboxSession({ audit })`：生产标准入口——BKCSandboxNet（Gecko socket + DNS 门控）+ 默认工厂；**未声明 allowlist 的任务不接网络（默认拒绝）**；
  - `bkc.sandbox.distro.*` prefs 入 all.js。
- **生产加载链端到端验证通过**：`bash bkc-sandbox-e2e-test.sh --prod` 走 **moz-src:// 正式分发路径**（无 resource:// 别名），`boot=348ms | exec=7a5ae8...4791 exit=0 | stopped`，sha256 与本机逐位一致。dist/bin/moz-src 下全部产物（Host/Net/Shim + wasm + web.mjs + _chunks/core.mjs）就位。
- **重大隐患清除——/workspace 镜像 objdir**：此前 topobjdir=/workspace 污染事件留下一套完整镜像 objdir（整树目录镜像 + config.status + mozinfo.json + backend.*），且 mach 在后续构建中持续引用错误位置的 backend 状态，导致 MOZ_SRC_FILES 新增文件（Shim、_chunks）永远进不了 dist。**修复：删除 /workspace 下全部镜像产物 + 构建时显式 `MOZ_OBJDIR=obj-x86_64-pc-linux-gnu`**。经验：这台环境跑 mach 必须始终显式指定 MOZ_OBJDIR，防止向上搜索解析到错误目录。

### 5.6 安全设计的"后手"：可诊断性落地（2026-11-30 深夜 ✅）

用户要求"安全默认不能撞南墙摸不着头脑"。落到 `BKCSandboxHost.sys.mjs`：

- **AuditRecorder 诊断证据链**：包装外部 audit 回调，环形保留最近 200 条事件 + 拒绝统计；网络层裁决事件（dns/connect 拒绝）经 `makeNet(manifest, auditTap)` 回灌同一记录器；
- **run() 结果附带 `diagnostics`**：`netAttached` / `allowlist` / `audit` 摘要 / **hint 归因**——网络类症状（bad address / DNS error / Network unreachable）出现时自动区分两种根因："会话未接网络后端（allowlist 空）" vs "白名单拒绝 N 次（列出被拒域名）"，把 guest 侧误导性症状翻译成宿主侧真实原因；
- **`selfCheck()`**：环境预检（pref 开关 / JSPI / shim / SDK / 网络组件），撞墙前先撞墙自检。

实测归因命中：
- 无 allowlist 的 wget → hint："任务出现网络类错误，但本会话未接网络后端……这是安全默认而非网络故障" ✅
- allowlist 无 baidu → hint："宿主侧白名单拒绝了 1 次请求（dns.denied:www.baidu.com）" ✅

**诊断层立功：当场揪出 BKCSandboxNet 的 6 个真实缺陷并修复**（D3 实验跑的是 Node 直连后端，从未覆盖 Gecko 实现的执行路径）：

| # | 缺陷 | 修复 |
|---|---|---|
| 1 | 同步 `gDNSService.resolve` 在新版 Gecko 为 `[notxpcom]` 不可脚本调用 | 改 asyncResolve + Promise 包装 |
| 2 | 本构建下 `nsIDNSRecord` 是空壳 wrapper（xpconnect 不展开任何接口成员） | **UDP DNS 探测器**（nsIUDPSocket 读 /etc/resolv.conf → 手写 A 查询/响应解析）兜底，asyncResolve 无结果时自动切换 |
| 3 | `XPCOMUtils.defineLazyServiceGetter` 的 QI 视图转换缺陷（DNS/socket 双中招） | 一律 `Cc.getService` 直取 |
| 4 | `createTransport` 签名变更：`(socketTypes[], host, port, proxyInfo, dnsRecord)` | 按新签名调用 |
| 5 | `nsIOutputStream.write` 需 `(binary string, count)` 双参数 | Uint8Array 逐字节转 binary string |
| 6 | `asyncWait` 的 eventTarget 参数传了箭头函数；阻塞流 `read` 不可脚本化 | asyncWait 传主线程；nsIScriptableInputStream 包装读 |

**修复后端到端实测（xpcshell 生产链 moz-src://）**：guest 内 `wget http://example.com` 取回完整 HTML 577 字节 exit=0；白名单外域名在 DNS 门控被拒且诊断归因命中。rebinding 防护（签发 IP 才允许 connect）全程有效。

### 5.7 MVP 剩余（最后一项）

- ~~首个真实核外脚本迁入~~ → **已完成，见 §5.9（2026-12-01 ✅）**。

### 5.8 防御工事补强：JSPI 能力探针 + 内存配额（2026-12-01 ✅）

背景：与 Chromium 的 WebAssembly 能力对比确认，我们真正依赖的 JSPI 在 Firefox 153（2026-07）才落地、落后 Chrome 137（2025-05）约 14 个月；本内核基线已跨过（`javascript.options.wasm_js_promise_integration` 默认 true 实测确认）。据此在 `BKCSandboxHost.sys.mjs` 落地两层防御：

| 能力 | 实现 | 验证结果 |
|---|---|---|
| JSPI 功能级探针 `probeJspi()` | 手写最小 wasm 模块（suspending import + promising 调用）做 suspend/resume 往返验证，进程内缓存；失败归因直达根因（pref / ENABLE_WASM_JSPI） | xpcshell 实测 ok=true |
| 探针门 | `run()` 启动内核前先探针，JSPI 不可用直接拒绝任务（task.refused）并给出修复指引，不再撞 exec 深处的诡异报错 | 拒绝路径 hint 命中 |
| 内存配额 `MemoryQuotaMonitor` | manifest.memoryLimitMB（默认 pref 256MB、硬上限 1024MB，超硬上限拒绝而非静默 clamp）；每秒采样进程 RSS，超限主动击杀一次性会话 | limit=1MB 实测 1.24s 击杀（峰值 226MB），hint 归因正确 |
| 降级可见性 | 采样器不可用的环境 diagnostics.memory.enforced=false + hint 明示"配额未被强制执行"，绝不静默放行 | — |

同步 pref：`bkc.sandbox.defaultMemoryLimitMB=256`、`bkc.sandbox.maxMemoryLimitMB=1024`（all.js）。回归：生产链 e2e OK（boot 190ms，sha256 与宿主一致），dist 已同步。

### 5.9 首个真实核外脚本迁入：AdShield 词库批量判定器（2026-12-01 ✅）

**MVP 收官**。选型 AdShield 词库判定——它是内核中"纯算法、可外移"逻辑的典型：离线审计场景（对采集管线沉淀的页面文本批量跑词库判定）与内核在线判定（child actor 实时 DOM 扫描）职责分离，且天然满足"词库本地"红线。

| 组件 | 文件 | 职责 |
|---|---|---|
| guest 判定脚本 | `bkc-sandbox/scripts/adshield-judge.sh`（随内核分发） | busybox ash+awk 实现 contentSignals 语义（权重 3/3/1、封顶 12、tolower 子串匹配），行式 stdin 协议（LEXICON/SAMPLES/END），每样本输出一行 JSON |
| 宿主适配层 | `bkc-sandbox/BKCSandboxScripts.sys.mjs` | 词库唯一真源从内核 `BKCAdShield.sys.mjs` 导出；moz-src 脚本读取；协议构建；`runAdShieldJudge()` 一键入口 |
| host stdin 通道 | `BKCSandboxHost.sys.mjs` | manifest 新增 `stdin`（≤1MB），脚本经 argv、数据经 stdin，边界解耦 |
| 分发 | `moz.build` | `scripts/` 目录入 MOZ_SRC_FILES |

**生产链实测（xpcshell + moz-src://）**：

- 判定结果：s1/s2 → ad（score 12，adult/gambling 命中），s3 → weak（lure 2 分），s4 正常正文 → clean
- **同源回归：宿主 contentSignals 与 guest 判定逐分一致（12/12/2/0）**——词库单源、权重对齐得到机器验证
- 断网红线落地：会话 `netAttached=false`（allowlist 空 = 默认拒绝），词库与样本不出内核
- 全链诊断齐备：JSPI 探针 ok、内存配额 enforced、任务 442ms

### 5.10 第二个核外脚本迁入：Python 工具链（采集快照结构化提取器）（2026-12-01 ✅）

| 组件 | 文件 | 职责 |
|---|---|---|
| py 会话引导 | `scripts/py-collector-bootstrap.sh` | 会话内 `sudo apk add python3`（阿里云 http 镜像，版本号动态提取）→ exec 转入 python；失败不静默（exit 70 + stderr 留证） |
| py 提取器 | `scripts/collect-extract.py` | 纯标准库 html.parser：标题/描述/标题层级/外链清单/正文统计 → 单行 JSON；script/style 内容剔除；真实 HTML 容错 |
| 宿主入口 | `BKCSandboxScripts.runCollectorExtract()` | HTML（≤512KB）走 stdin、脚本走 argv；白名单仅 `mirrors.aliyun.com`；memoryLimitMB 512 |
| shim 补齐 | `BKCSandboxShim.sys.mjs` | location（SDK distroSpec 未守卫的裸引用）+ fetch（惰性仲裁：原生可用用原生，网络级失败永久降级 nsIHttpChannel shim） |

**生产链实测**：全链 10s（含 python 3.14.10 安装 ~8s + 提取毫秒级）；提取正确（script 内容剔除、链接完整）；内存配额 enforced、峰值 486MB < 512MB（9 次采样）；出站仅包仓库域名。回归：e2e boot 167ms ✅、AdShield 判定 12/12/2/0 ✅、example.com 577B ✅。

**本次攻坚顺带修复 BKCSandboxNet 三个深层缺陷**（诊断层立功的传统延续）：

| # | 缺陷 | 修复 |
|---|---|---|
| 1 | 手写 DNS 解析器把 owner name 的压缩指针（0xC0）当标签长度跳走，CDN 多级 CNAME 解析错位 | `skipDnsName()` 规范实现（指针即终结） |
| 2 | `nsIScriptableInputStream.close()` 连底层流一起关闭，且 `available()===0` 被误判 EOF——大流量下载 13-20KB 必截断（example.com 577B 单块读完侥幸未暴露） | **弃用 scriptable 流**，改 `nsIBinaryInputStream.readByteArray` + asyncWait 循环（实测 4MB 连续读取完整） |
| 3 | `end()` 用 `closeWithFlags(NS_ERROR_ABORT)` 是 RST 级中止，整条连接（含读方向）立即死亡 | 改 `closeWithFlags(NS_OK)` 优雅半关（FIN） |

**已知限制（如实记录）**：xpcshell dev 环境无 profile/NSS，原生 https 通道不可用——distro 镜像经本地 http 镜像（`127.0.0.1:8899`，Range 支持）供 SDK 下载；真实浏览器上下文走 GitHub https 无此限制。dl-cdn（Fastly→腾讯云 GA）在本环境 http 端点不通，apk 源改阿里云镜像（APKINDEX RSA 签名保证完整性）。guest 侧 TLS 经 BKCSandboxNet 通道仍不稳定（dev 直连正常），待另案攻坚。

### 5.11 DNS 解析通道归位：宿主代答（2026-12-01 ✅）

**问题定性**：DNS 事故反复（压缩指针、流截断链、CDN CNAME 错位）的根因不是某个 bug，而是**身份错位**——手写 UDP 探针本是诊断后手，却因 dev 构建 `nsIDNSRecord` 空壳 wrapper 缺陷长期顶班生产流量。子集实现不可能靠修 bug 收敛到协议完备（UDP 截断回退、EDNS、DNSSEC、split-DNS……每接入一个新域名就随机抽查一个未覆盖角落），且解析器兼着防 rebinding 签发门职责，容错余地天然最小。

**定案架构（协议实现归平台，沙箱只做请求与裁决）**：

| 层 | 通道 | 职责 |
|---|---|---|
| L1 | `nsIDNSService.asyncResolve`（Gecko 平台解析器） | **生产主路径**：getaddrinfo 兜底、/etc/hosts、NSS、平台缓存、TRR/DoH 全部继承 |
| L2 | `dnsProbe()` 手写 UDP 探针 | **dev 特供降级路径**，协议子集就此冻结（TCP 回退/EDNS/DNSSEC 一律不做） |
| L3 | `gateDNS` 白名单 | 三条路径共用的拒绝点，不变 |

**落地改动**：

- `BKCSandboxNet.sys.mjs`：`lookup()` 重构为 `resolveThroughHost()`——L1 优先 → L1 不可用**显式降级**（`dns.degraded` 审计，不静默顶班）→ 结果照常进签发门。新增解析缓存（正缓存 TTL 60s / NXDOMAIN 负缓存 30s / 上限 64 条；探测超时改 `ETIMEDOUT` 防误入负缓存）；新增 `probeDnsChannel()` 通道能力诊断（`ok` / `record-wrapper-broken` / `unavailable`，进程内缓存），backend 暴露 `probeDns()`。
- `BKCSandboxHost.sys.mjs`：`run()` 与内核启动并行采集 DNS 通道事实，进 `diagnostics.dns`（降级必须可见，同 `memory.enforced=false` 的显式降级原则）；网络类报错 + 非 ok 通道时出归因 hint。

**回归（15+3 项全绿）**：通道判定 `record-wrapper-broken`（与已知缺陷吻合）、降级审计恰 1 次、正/负缓存命中不再探测、白名单拒绝不变、lookup 签发 IP 后 connect 全链路 example.com 200、e2e boot 175ms、Host 级会话 378ms `diagnostics.dns` 带根因 detail。测试：`/tmp/unk-test/dns-channel-test.js`、`/tmp/unk-test/host-dns-diag-test.js`。

**意义**：DNS 从"持续修 bug"变成"一次性归位"——dev 环境的解析残缺以 degraded 标记诚实暴露，生产构建 L1 自动恢复平台完备性，mini resolver 不再生长。

### 5.12 会话级端口发布：设备端口 → guest 服务（2026-12-01 ✅）

**需求**：沙箱可声明"端口放行"，生命周期严格随会话——宿主侧任务/标签被杀，端口随之释放。此前沙箱入站为零通道（unkernel 明文：inbound **except through a tunnel**）。

**架构（零 SDK 改动，走官方隧道路径）**：新模块 `BKCSandboxPortBridge.sys.mjs` 实现 unkernel `NetTunnel` 契约——宿主侧最小 TCP client（伪源址 10.9.0.2:<sport>）合成 IP/TCP 包，经 NetStack 构造时注入的 `tunnelInput` 进入 guest（dst VIP 10.9.0.1 自动重写为 10.0.2.15）；guest 回包经 `routesIPv4` 捕获 → `tunnelOutput`（源址重写）→ `sendPacket` 回桥。guest 自己的 TCP 栈直接服务入站连接——宿主不做第二套连接语义。`BKCSandboxNet.backend` 挂载 broker + 隧道；Host 用 **SDK 公开导出的 `NetStack`** 预组装（裸 backend 实例化路径不接受 netTunnel），不改 vendored 契约。

**生命周期保证（本需求核心）**：broker 与 backend 同生命周期，`Session.run` 的 **finally** 调 `net.close()`——任务正常结束、trap、超时击杀、配额击杀、启动失败五条路径全覆盖，设备监听一律随会话释放；`port.bound/port.conn/port.released/port.bridge-up/port.bridge-close` 全链路审计，`diagnostics.ports` 如实上报。安全属性：默认拒绝（未声明 portForwards = 零监听）、只绑回环、桥网段 10.9.0.0/24 为保留私有段（guest 对其流量被隧道捕获，不触达出站裁决、绝不出设备）、device 限 [1024,65535] 且每会话 ≤4 条。

**攻坚途中修复的桥自身缺陷**：①IPv4 头校验和循环步进错误（`i<10` 逐字节）——校验和错即被 guest 内核静默丢包，"连 RST 都没有"的根因，Python 独立复算定位（校验和正确的包 sum 含字段必为 0xFFFF）；②SYN 带 MSS 选项时 data offset 仍写 0x50（应 0x60）；③`#outStream` 未 QI `nsIAsyncOutputStream`——guest FIN 分支 `closeWithFlags` 缺失被 NetStack 吞掉，连接残废。诊断方法论沉淀：单线程 wasm 中 guest 内核不回话 ≠ 宿主线程卡死，xpcshell 测试脚本自身的闭流 asyncWait 悬挂会伪装成"wedge"，先修测试再看模块。

**回归（18+5 全绿）**：设备 127.0.0.1:18080 收到 guest nc 服务的 63B HTTP 响应（含 marker）；会话超时击杀后端口立即关闭（连接拒绝）；审计/诊断全链路留痕；boot e2e 209ms、DNS 通道 14 PASS、Host 级诊断 3 PASS 无回归。测试：`/tmp/unk-test/port-bridge-test.js`（e2e）、`/tmp/unk-test/bridge-readonly.js`（只读最小验证）。

### 5.13 加强流通道：图像/影像/文件（2026-12-01 ✅ P0/P1/P2，P3 探测 ✅）

**设计稿**：`toolkit/components/bkc-sandbox/docs/BKC-CONTENT-STREAM-DESIGN.md`（四原则：承载升级不是策略旁路、协议复杂度归位、降级可见、生命周期随会话）。沙箱通道与内核内容管线是双层同一架构——交汇点为内容安全判定（内核解码资产 + 沙箱 shm 通道，词库本地红线延伸到像素维度）。

**已落地**：新模块 `BKCSandboxContent.sys.mjs`（内容流中枢：配额/审计/帧源注册/媒体探测）+ Host manifest 扩展（`fileMounts`/`imageJudge`，结构性 fail-fast）+ guest `image-stats.sh`（busybox od+awk 判定器）+ `runImageStats` 编排。

- **文件通道（P1）**：宿主 Necko 下载（url 源，pref 总门控 + allowHosts host 精确匹配 + 可选 sha256 校验）或调用方直供（bytes 源）→ 配额裁决（会话 64MB/单文件 16MB，pref 可调封顶）→ MemoryFs → 9p/vsock 挂载 → guest 直读。**guest 零网络参与，guest TLS 不稳定问题整体绕开**。e2e 实证：256KB blob 与 128KB http 下载均 guest 侧 sha256 逐位一致。
- **图像通道（P2）**：可插拔帧源（synthetic/raw 已落，imglib 真解码源待完整浏览器上下文——imgIContainer 无像素数组接口，xpcshell 无 gfx 上下文，已核实）→ 4MB 帧上限 → /dev/shm 零拷贝 → guest od+awk 统计（无 python 依赖）。e2e 实证：64x64 帧统计与宿主同式复算逐位一致（meanR=126/meanG=63/meanB=63/alphaMin=255）。
- **影像通道（P3）**：主动收窄——完整影像流进 guest 是反目标（单线程冻结内核，端口桥实证）。已落 `probeMediaDecode()`：硬解 pref 配置态如实上报 + `hwVerified:false` 显式标注（配置≠能力）；关键帧提取与硬解真探测设计📌。

**红线全部落地**：sha256 不符拒绝留证、pref 关闭 url 源默认拒绝、单文件超限拒绝不截断、guestPath 路径穿越 fail-fast、raw 帧长度不符 fail-fast、无通道声明任务 `diagnostics.content=null` 零开销。

**实现期修复**：①跨 compartment `instanceof Uint8Array` 失效 → `ArrayBuffer.isView`（manifest 可来自其他 compartment）；②`nsICryptoHash.finish(false)` 返回二进制字符串，`String.toString(16)` 忽略进制参数 → `charCodeAt` 十六进制化（宿主校验与测试同错同修）；③图像注入前预热 exec（SDK 语义：/dev/shm 待 guest init 挂载，exec 才等待）。

**回归（全绿）**：通道 e2e 14 PASS（文件 5 + 图像 3 + 红线/校验 4 + 诊断 2）；boot 162ms；DNS 通道 14 PASS；端口发布全 PASS；Host 级诊断 3 PASS。测试：`/tmp/unk-test/content-channel-test.js`。

### 5.14 加强流通道前后对照基准实测（2026-12-01 ✅）

**方法**：同一 xpcshell 环境、同源同文件 apples-to-apples（真实 aliyun 镜像 APKINDEX 468KB + 确定性生成 blob）；每基准独立进程（避免进程级 RSS 监视被同进程多会话累积污染——实测同进程第 7 个会话起 RSS 虚高至 957MB 触发防御性击杀，此为监视器"进程级采样"语义的已知特性，非通道缺陷）。测试 `/tmp/unk-test/content-bench.js`，子命令 `0|1|2|3|4|5|6a|6|7|8`。

| 基准 | 通道 | 载荷 | 耗时(净) | 峰值RSS | 完整性 |
|---|---|---|---|---|---|
| B1 旧 | stdin+base64 | 512KB | ~0.1s | -（<1s 未采样） | sha ✓ |
| B2 新 | fileMounts 直供 | 512KB | **~0.05s** | - | sha ✓ |
| B3 旧 | stdin | **2MB** | **拒绝**（1MB 硬限实证） | - | - |
| B4 新 | fileMounts 直供 | 2MB | **~0.07s** ✓ | - | sha ✓ |
| B5 新 | 宿主 Necko 下载 | APKINDEX 468KB | ~2.3s | - | sha ✓ (6aaed459…) |
| B6a/B6 旧 | guest TCP wget | APKINDEX 468KB | ~2.4s | **240-244MB**（256 默认配额下仅勉强存活，多会话场景即击杀） | sha ✓ |
| B7 旧 | stdin+b64+od awk | 64KB 帧 | ~2.8s | 242MB | 亮度 126.00 一致 |
| B8 新 | imageJudge shm | 64KB 帧 | ~3.1s | 242MB | 5 项像素统计逐位一致 |

**字节保真性独立实证**：stdin+base64 通道解码后 sha256 与宿主逐位一致、前 16 字节吻合（`/tmp/unk-test/b64-fidelity.js`）——证明 B 系列对照公平。

**结论**：①**能力边界**是最大改善——1MB 硬限 vs 配额制（16MB/文件、64MB/会话，pref 可调至 256/64）；②**小文件时延**新路约为旧路一半（0.05s vs 0.1s 净时延，且旧路另有宿主 base64 编码成本未计入）；③**真实网络下载**时延两路相当（网络 RTT 主导），新路的改善在完整性（可选 sha256）、门控（allowHosts+pref）、内存稳定性（旧路 guest TCP 峰值 240MB+ 且贴近配额红线）与 TLS 平台级质量；④**图像通道**在 64KB 尺度时延相当（引导+od 主导），改善在能力维度：零拷贝、无中间编码态、直接进判定管线，为大帧/高频场景铺路；⑤数据修正一处认知——468KB 级下载"guest TCP 慢"并不成立（时延相当），其真实代价是内存峰值贴近配额。

### 5.15 影像通道前后对照基准实测（2026-12-01 ✅）

**载荷**：真实 H.264 mp4（10s 720p，7.9MB，sha 24fdd90d…，本地夹具与 aliyun 同源可复现）；宿主 ffmpeg（x86_64 原生）vs guest aarch64 alpine distro。测试 `/tmp/unk-test/bench-media.js`（mode 9/10/11/12，每基准独立进程）。

| 维度 | 旧路/对照 | 新路 | 实测数据 |
|---|---|---|---|
| 传输 | guest TCP wget | fileMounts 宿主下载 | M10 **0.88s** vs M9 **0.97s**，两者 sha256 一致——本地无 RTT 时 JS 包循环吞吐 ~10MB/s 并不慢（**修正"包循环慢"预期**）；真实差距在能力面：旧路 https 不稳定、无 sha256/门控/配额治理 |
| 处理栈承载力 | guest 装 ffmpeg（apk） | 宿主 ffmpeg 原生 | guest：**106 包 / 112.8 MiB** 依赖规模；512MB 配额 15.2s 峰值 522MB **被击杀**；1024MB 配额 240s **超时未完成**（峰值 686MB）。宿主：整片 300 帧解码 **190ms**、关键帧提取 **38-41ms**——数量级悬殊 |
| 端到端互操作 | — | 宿主关键帧 → shm → guest 判定 | M12：230KB 真实视频帧 RGBA → /dev/shm → od+awk 判定 **10.47s**（判定计算主导，通道本体毫秒级），峰值 244MB，5 项像素统计成功（meanR=123.8/brightness=126.96） |
| 硬解探测 | — | probeMediaDecode | hwConfigured=true / hwVerified=false 如实上报（配置≠能力，P3 探测面工作正常） |

**结论**：①影像**传输**两路打平（本地场景），旧路的真实代价在能力面而非时延——这修正了 §5.14 的部分预期；②影像**处理**维度数量级悬殊：宿主以毫秒完成整片解码，guest 连 112.8MiB 的处理栈都装不进配额/时间预算——设计稿"完整影像流进 guest 是反目标"由推测变为实证；③**范围互操作**（宿主解码/提取、guest 只做轻判定）端到端成立，是唯一可落地的影像路径，与设计稿 P3 定位一致。

### 5.16 Agent 控制面：无障碍大模型接管（2026-12-01 ✅ P0）

**载荷**：`BKCSandboxAgent.sys.mjs`（新建，P0）+ 设计稿 `docs/BKC-AGENT-PLANE-DESIGN.md` + 接口文档 §12。回归 `/tmp/unk-test/agent-plane-test.js`（xpcshell）：**49 PASS / 0 FAIL**，审计 11 类全链留痕，复跑稳定。

| 设计决策 | 落地形态 |
|---|---|
| 信任边界转移 | 一次性令牌（64 hex CSPRNG、单次使用、TTL 30s/上限 300s）+ pref `bkc.sandbox.agent.enabled` 总门控（签发与 attach 双查）；接入后动作零摩擦（trusted 语义），但审计/范围/可拔线三底线不豁免 |
| 通道架构 | 感知面自建（快照 schema：role/name/states/bounds/ref-id 寻址）；协议壳 = 行分隔 JSON-RPC over 回环 TCP（`nsIServerSocket` loopbackOnly，与 PortBridge 同式）；行动面语义分发（click/fill/select/press/scroll/navigate/eval），context backend 可插拔 |
| 可靠性地基 | **ref-id 全局单调永不复用**——导航重建树后旧 ref 必然换号，act 显式 E_STALE_REF（绝不静默错点）；快照-行动循环闭环实测（fill 后快照可见值变化） |
| 并发仲裁 | context **独占租约**：同一页面同时只有一个大脑（第二 agent attach → E_BUSY context-busy）；detach/断线立即释放可接手 |
| 生命周期 | TCP 连接生命周期 = 会话生命周期：断线自动 detach（审计 reason=connection-closed）；revoke kill switch 强制拔线（审计 agent.revoked） |
| 权限模型 | scope.contexts（1-4 条）+ capabilities 绑定不可中途扩权；**eval 默认不给**（写路径显式声明）；dev synthetic eval 为四则白名单计算器，明示不在 chrome 执行任意表达式 |

实测关键数据：令牌三态（错/复用/过期）全部 E_AUTH 留证；租约冲突 E_BUSY；scope 越界与 eval 缺权均 E_CAP/E_SCOPE 拒绝；TCP e2e 全链（attach→snapshot→act→scope 拒绝→断线自动 detach）；进程级单例验证（多 plane 实例会话/租约互不串扰）。

**踩坑留证**：①`nsIRandomGenerator.generateRandomBytes` 本构建返回字节数组而非 ACString；②对象字面量不支持 `#method` 私有方法（改闭包函数）；③**nsIOutputStream.write 按字节计数**——JSON 含中文节点名时按字符数写入导致响应截断损坏（快照 1.5KB 大载荷才暴露，attach 小载荷侥幸存活），修复为显式 UTF-8 编码后按字节写入。

**结论**：①"无障碍被大模型接管"的正确落法是**信任边界转移而非信任消失**——令牌即授权，接入后零摩擦，账本永远在；②协议壳最小化 + backend 注册表使生产 a11y/输入后端就位时只换注册项、协议零改动；③P0 协议闭环 49 项回归全绿，生产后端（P1 真实 a11y 树、P2 输入合成）📌 待完整浏览器上下文，与 aiwindow 的关系已定为**单一接管入口**（上层组件走同一令牌通道，不开第二条线）。

### 5.17 Agent 生产后端验证攻坚：完整收尾（2026-12-01）

针对 §5.16 标注的 📌 生产后端待办（真实 a11y 树感知 + 真输入合成），逐条验证能否在 dev 环境打通，结论如下。

**生产后端代码已就位**：`BKCSandboxAgentA11y.sys.mjs`（已登记 moz.build）——实现 "dom" context backend：
- 感知：`nsIAccessibilityService` 真实 a11y 树，role/name/value/states/bounds，ref WeakMap 绑定 accessible，导航经 `ensureDocCurrent` 清表 → 旧 ref 显式 E_STALE_REF；无树时显式 E_A11Y_UNAVAILABLE（降级可见）
- 行动：a11y 原生动作优先（doAction / EditableText.setTextContents，与辅助技术同路径），windowUtils 真输入合成为后备
- eval：`Cu.Sandbox` 页面 principal 求值（不进 chrome 上下文）
- 两个真浏览器 e2e 测试已写：`browser_bkc_agent_a11y.js`（a11y 原语）、`browser_bkc_agent_plane.js`（agent 全链 + 生产后端），已登记 `accessible/tests/browser/browser.toml`

**验证路径逐条封堵（均为环境级，非代码缺陷）**：

| 路径 | 尝试 | 结果 |
|---|---|---|
| mochitest browser-chrome | headless / Xvfb 非 headless / 禁全沙箱 / 禁 GPU 进程 / 禁 SWGL 走 EGL-OGL（5 轮） | 浏览器起在 `RenderCompositorSWGL failed mapping default framebuffer`；**关键对照**：一个无关的 dom 测试也在同点卡死 → **harness 整体在本 VM 起不来**，不是 a11y 测试问题 |
| mochitest 强制 headless | 查 `runtests.py:2194`——仅 `--headless` 参数才设 `MOZ_HEADLESS=1` | 非 headless 轮仍报 SWGL；浏览器自身 gfx 初始化即 fallback 到 SWGL，与 harness 开关无关 |
| xpcshell windowless browser | 前序探针：`resource://` 页装载/脚本/sandbox eval 全通 | DocManager 三道门（可见性 / docShell invisible / rootWidget Invisible）挡住 DocAccessible；`aAllowStatic=true` 后门仅 C++ 打印流程（NotifyOfPrintDocument）可达，JS 不可达 |
| xpcshell `Services.ww.openWindow` | headless 与非 headless 各试 | `NS_ERROR_FAILURE`——xpcshell 无完整 window watcher 后端 |
| **xpcshell `AppShellService.createTopLevelWindow`** | Xvfb + 非 headless | **突破**：真窗口建成（`visibility=visible`），a11y 服务启动，`getApplicationAccessible=true`，`getAccessibleFor(document)` 返回 `chrome_window` accessible。**但内容子树不建**（childCount=0，多次采样稳定为空）——根因：xpcshell 无 a11y refresh driver，`DocAccessible::DoInitialUpdate` 不驱动；无 JS 可达的手动刷新入口 |

**证据链完整性**：页面装载（btns=1）、脚本求值（sandbox eval 42×2=84）、a11y 服务/顶层 accessible 存在——均已实证；唯一缺口是本环境无法驱动 a11y 树的 initial update，属运行上下文缺失而非接口或实现问题。生产模块的降级路径（E_A11Y_UNAVAILABLE）正是为此场景设计。

**最终结论**：P0 控制面 49 项回归全绿、协议与治理层完全就绪；P1 生产后端代码与真浏览器 e2e 测试均已落地，但本 VM 的 browser-chrome harness（SWGL framebuffer）与 xpcshell a11y refresh driver 双重环境限制使真 a11y 树端到端无法在此执行。在有正常图形栈与完整浏览器上下文的目标环境直接跑两个 `browser_bkc_agent_*.js` 即可完成 P1/P2 最终验收。P0 回归在本次全程复跑稳定（49 PASS / 0 FAIL）。


### 5.18 内核能力对标 Chromium：研究方向（2026-12-02 ✅）

**载荷**：独立报告 `BKC-内核能力对标Chromium研究方向.md`（含能力矩阵、5 个研究方向、3 条红线、分阶段路线图、引用）。关键事实经联网核验（截至 2026-12-02）：WebMCP 已在 Chrome 146 Canary 落地、将在 149 原生支持；Selenium 4.53 才给 Python/JS 加上 a11y snapshot；Puppeteer 的 BiDi 模式至今不支持 Accessibility 整类；Prompt API 自 Chrome 148 稳定但硬件门槛高、四家对手方反对标准化。

**核心结论**：我们是"内核侧向下扎根"（内生控制面 + 沙箱隔离 + 统一治理），Chrome 是"Web 侧向上收编"（WebMCP + CDP + 内置 AI）——不是同一赛道。对标目标是放大不对称优势，不是逐项复刻。

| 优先级 | 方向 | 决策 |
|---|---|---|
| P0 | AX 快照压缩与恢复句柄 | 立即做；地基（全局单调 ref / E_STALE_REF）已就位，验收 = token ↓≥40% 且交互节点召回 100% |
| P1 | WebMCP 双轨兼容层 | 跟 Chrome 149 节奏做；站点有工具走工具、无工具回退 a11y |
| P1 | "沙箱+采集"工具面 | 做；把加强流通道接成 Agent 感知外延，Chrome 结构上拿不到 |
| P2 | 端侧模型沙箱推理 | 探索性 PoC；不追 Prompt API，把小模型放进 guest 同受租约/审计 |
| P2 | 协议开放 + BiDi a11y 适配 | 探索性；只做最小子集 |
| ❌ | 自建 CDP 兼容层 / 追 Prompt API / 以 BiDi 为主协议 | 三条红线不动（详见报告 §3） |


### 5.19 P0 落地：AX 快照压缩与恢复句柄（2026-12-02 ✅）

承接 §5.18 对标研究的 P0 方向，已全部实现并验证。

**载荷**：
- 新建 `BKCSandboxAgentSnapshot.sys.mjs`（纯函数模块，无 Gecko 服务依赖）：
  `compressTree` / `snapshotStats` / `diffTree` / `buildRecoveryIndex` / `recoverRef`
- `BKCSandboxAgent.sys.mjs`（synthetic backend + 分发层）与
  `BKCSandboxAgentA11y.sys.mjs`（生产 dom backend）同步接入 `compact/delta/restore`
- `moz.build` 登记新模块；接口文档 §12.9 补齐 opts/返回值/审计字段

**落地形态**：

| 能力 | 实现 | 红线 |
|---|---|---|
| 压缩 | 无语义容器穿透、文本叶子上卷为父节点 `text`、默认省略 bounds；`maxDepth` 折叠非交互子树 | 交互节点/带 name 节点永不折叠，召回 100% |
| 增量 | 按 ref 展平浅节点比对，输出 add/update/remove；基线仅同 generation 内可比 | 跨导航强制全量，不返回失配增量 |
| 恢复句柄 | 结构签名 = 祖先链 + role + accessible name；同名按文档序消歧 | 数量变化/签名不存在一律 null → 上层 E_STALE_REF，绝不静默猜点；必须显式 `restore:true` 且已快照新树 |

**实测**（xpcshell 特权上下文 `/tmp/unk-test/agent-snapshot-test.js`）：**31 PASS / 0 FAIL**。

- 压缩率 **60.0%**（878 → 351 字节，JSON 字节作 token 代理指标），交互节点召回 100%
- 端到端压缩率 **47.8%**；审计 `agent.snapshot` 携带 `compact`/`savedRatio`
- 增量：fill 后快照只返回 1 条 update；add/remove 分类正确
- 恢复句柄：旧 `r1004 → r1011` 命中，`original ≠ resolved`（ref 单调不复用）；
  单独审计 `agent.ref-restored`；导航后默认 `E_STALE_REF`、未快照新树时 restore 不生效
- 复跑原 Agent 控制面回归：**49 PASS / 0 FAIL**（无回归）

**踩坑留证**：`moz-src:///` 映射指向构建产物 `dist/bin/moz-src/`，且
`BKCSandboxAgent*.sys.mjs` 在该目录是**实体副本而非软链接**——只改源码目录
不会生效，必须同步副本（本次已同步三个模块）。正式构建由 `moz.build` 登记自动产出。

**结论**：§5.18 的 P0 方向已闭环——地基（全局单调 ref / `E_STALE_REF`）之上补齐
压缩、增量、恢复三项能力，量化验收达成（token ↓60% > 目标 ≥40%，召回 100%）。
P1（WebMCP 双轨 / 内容通道工具面）与 P2（guest 模型 / BiDi 适配）仍按报告路线图待推。


### 5.20 P1 落地：工具面（沙箱采集 + WebMCP 双轨）（2026-12-02 ✅）

承接 §5.18 对标研究的 P1 方向，两条同时落地并验证。

**载荷**：
- 新建 `BKCSandboxAgentTools.sys.mjs`（纯逻辑工具注册表）：
  `createAgentToolRegistry` / `createContentFacts` / `installContentTools` /
  `installWebMcpTools` / `probeWebMcpTools`
- `BKCSandboxAgent.sys.mjs`：`gAgentTools` 进程级注册表、`act{op:"tool"}` 统一工具轨、
  `snapshot.result.tools` 按能力过滤下发、新增 4 项 capability
- `BKCSandboxAgentA11y.sys.mjs`：生产 "dom" 后端每次快照重探测站点 WebMCP 工具
- `moz.build` 登记；接口文档 §12.10 补齐

**落地形态**：

| 方向 | 实现 | 红线 |
|---|---|---|
| 沙箱采集工具面 | `content.listMounts/readFile/imageStats/videoFrame`，读宿主准备阶段已裁决的事实 | 只读不在 act 触发 guest 执行；`..`/绝对路径 `E_INVALID`；能力默认不给 |
| WebMCP 双轨 | 探测 `navigator.modelContext` → context-local 工具 → snapshot 下发 → 优先调用 | 工具失败 `E_TOOL_FAILED` + 审计，可回退 a11y；站点无 API 自然单轨；导航清 stale 工具 |

**实测**（`/tmp/unk-test/agent-tools-test.js`）：**36 PASS / 0 FAIL**。

- 默认令牌 `snapshot.tools=[]`；未授权工具调用 `E_CAP` + `agent.refused` 带工具名
- 内容工具端到端读取已裁决事实（`"BKC-CONTENT-42"`）；图像统计 `width=4`
- 路径穿越 / 绝对路径 → `E_INVALID`；缺失事实 → `E_NO_CONTENT`
- WebMCP 优先轨调用成功（2+3=5）；站点工具抛错 → `E_TOOL_FAILED` +
  单独审计 `agent.tool-error`；**失败后回退 a11y click 成功**（双轨降级闭环）
- 工具 scope 越界 → `E_SCOPE`；审计新事件族全链留证
- 三套回归合计：**49（控制面）+ 31（快照）+ 36（工具面）= 116 PASS / 0 FAIL**

**踩坑留证**：快照审计最初在工具目录下发时 emit 了第二次 `agent.snapshot`，
导致 `lastEvent` 被无 `nodes/savedRatio` 字段的短事件覆盖——已合并为单次 emit
并复跑 31 项确认无回归。这提醒：审计事件"一请求一事件"是检索语义的前提。

**结论**：P1 两条方向均闭环。"沙箱+采集"是我们的差异化王牌——Chrome 的 a11y
树止于 tab 边界、站点侧 API 受权限约束，而我们的 Agent 在同一会话租约下直接
读沙箱内已裁决的内容事实；WebMCP 双轨则补齐"站点主动暴露结构化工具"的短板，
且规范仍在 origin trial（防御性探测 + 降级路径保证不被规范变动卡住）。
剩余 P2（guest 模型推理、BiDi a11y 适配）按报告路线图保持探索性投入、设止损线。

### 5.21 P2 落地：端侧推理 + BiDi 适配（探索性 PoC，2026-12-02 🔬）

承接 §5.18 对标研究的 P2 方向，两条均按"最小 PoC + 止损线"落地并验证。
**这是路线图的最后一站，至此 P0/P1/P2 全部收口。**

**载荷**：
- 新建 `BKCSandboxAgentInfer.sys.mjs`（推理运行时，可注入后端）、
  `BKCSandboxAgentBiDi.sys.mjs`（BiDi 命令语义适配）
- `BKCSandboxAgent.sys.mjs`：新增 `infer` capability、`createAgentInfer` /
  `installAgentInferTools` / `createAgentBiDi` 工厂
- `moz.build` 登记；接口文档 §12.11 / §12.12 补齐

| 方向 | 实现 | 止损线 / 红线 |
|---|---|---|
| R4 端侧推理 | 可注入 `inferBackend`，dev 用 synthetic 规则分类器，目标环境注入 guest 后端（复用 `session.run`）；统一 `{label,confidence,fields,latencyMs,backend}` 契约 | 只验最小模型可行性，**不投入大模型**；推理工具 capability 默认不给 |
| R5 BiDi 适配 | `session.new/getA11ySnapshot/performAgentAction/script.evaluate/subscribe` 最小子集；a11y 快照为王牌（Chrome BiDi 缺失）；内部 rpcCode→BiDi 错误码 | **不自建 CDP 兼容层**（`cdp.*` 显式拒）；不做全协议；复用现有传输 |

**实测**（`/tmp/unk-test/agent-p2-test.js`，xpcshell）：**51 PASS / 0 FAIL**。

- R4：synthetic 四类分类正确（greeting/complaint/purchase/neutral）、置信度有效
- R4：会话治理（未开会话 `E_NO_SESSION`、空/超长 `E_INVALID`）、
  `killSession` 与外部 `AbortSignal` 两条终止路径均 → `E_INFER_KILLED`
- R4：端到端能力门控——无 `infer` 能力 → `E_CAP` + `agent.refused`；
  授权后端到端推理成功 + `snapshot.tools` 下发；**kill-switch 联停成立**
  （`plane.revoke` → 模型会话同步终止 + `agent.infer-kill-linked` 审计）
- R5：session.new→a11y 快照（含压缩统计）→ click 回写 → eval → 事件订阅
  → session.end 全闭环；`cdp.*` 被拒、未知方法/会话正确报错
- **四套回归合计：49（控制面）+ 31（快照）+ 36（工具面）+ 51（P2）= 167 PASS / 0 FAIL**

**止损结论**：两条 PoC 均在最小投入内跑通，未越止损线。
- R4 证明"推理当核外脚本跑、与 Agent 同受治理、kill switch 联停"这一**架构可行**，
  但 synthetic 后端只是规则分类器，**不等于真模型**——真 wasm 模型在 guest 内的
  算子支持/性能仍是未知数，按止损线不投入，作为后续独立课题。
- R5 证明"BiDi 客户端能经适配层拿到原生 a11y 快照并回写动作"，把 Chrome 结构上
  缺失的能力反向上输出；但未做全协议、未接真 BiDi 客户端 socket（传输复用现有
  loopback JSON-RPC），满足最小验证即停。

**总收口**：对标路线图 P0（AX 快照压缩/恢复句柄）、P1（沙箱采集工具面 + WebMCP
双轨）、P2（端侧推理 + BiDi 适配）全部落地并验证，八项验收点全绿。三条红线
（不自建 CDP、不追 Prompt API、不以 BiDi 为主协议）全程未破。


### 5.22 音频加强流通道设计定案（2026-12-02 📌→✅ 设计 + 实现）

新需求：为音频（网页视频声音、音乐、聊天室通话）设计专属加强通道。核对后发现
现有三通道设计稿（`BKC-CONTENT-STREAM-DESIGN.md`）无任何音频痕迹——这是第四类载荷，
不是既有通道的变体。

**核心判断**：前三类载荷是"空间问题"（多大、怎么搬、完不完整），音频是"时间问题"
（延迟 <150ms、抖动、A/V 同步）。因此加强点不在搬运，在**可判定 + 可治理 + 可随会话释放**：
- 反目标写死：**音频播放/采集主路径不进 guest**（wasm 单线程 + 处理栈装不下，延迟不可控，
  与影像通道同一判断；原生 cubeb/AudioIPC/AEC/NS/AGC 已做得很好）。
- 加成点校准：不是让声音更好听，而是让声音"可判定、可治理、可随会话释放"——Chrome 结构上拿不到。

**设计稿**：`toolkit/components/bkc-sandbox/docs/BKC-AUDIO-STREAM-DESIGN.md`（v1，全 📌 设计态，
不动代码），对齐既有四原则与姊妹文档风格。要点：
- 分层：P0 旁路判定 `audioJudge`（合成 PCM → shm 环形缓冲 → guest od+awk 轻量特征 RMS/静音/VAD 雏形）；
  P1 会话化能力治理（`audio.judge`/`audio.capture` 默认不给 + kill-switch 自动释放麦克风/挂断通话）；
  P2 实时治理（high 优先级 + jitter 可观测 + 背压，均旁路不碰主路径）。
- 交汇点：guest 轻量特征 → guest 推理通道（§5.21）承接真 VAD/音频指纹/关键词，共享租约与 kill-switch。
- 配额：环形缓冲 4MB 不随时长增长、单帧 64KB 上限、覆盖计数显式审计（`frame-overwritten`）。
- 诚实约束：真实采集源（captureStream/getUserMedia）需浏览器上下文，dev 用合成源验证通道语义；
  guest 判定天花板止于 od+awk，重判定走推理通道并受其 P2 止损线约束。

**状态**：设计定案，实现待排期。用户选择先出设计稿、暂不落地代码。

**v2 扩展（同日，用户要求"扩展开，游戏音效等都要覆盖"）**：v1 把音频当"连续 PCM 流"
单一形状建模，对游戏音效等失真。v2 引入两个框架并扩成通道族：
- **音频场景谱系**：连续双向（通话）/ 连续单向（音乐视频）/ **事件脉冲（游戏音效、UI 音）** /
  多声道空间（3D/VR）/ 断续语音（助手）/ 程序化生成（AudioWorklet）——形状决定通道形态。
- **优化三位置**：① 实时逐样本（AEC/NS/AGC/混音/卷积）**必须留内核**；
  ② 离线预处理/参数生成（样本归一化、静音裁剪、HRTF 核）**可进 guest，是真优化**；
  ③ 旁路判定/治理（VAD/指纹/并发预算/租约）**可进 guest，Chrome 结构上拿不到**。
  **纠正 v1 过度保守的"不是让声音更好听"——正确的是不碰①、做实②③。**
- **通道族**：A 连续流判定（v2 保留 v1 设计）/ B 样本池预处理（`audio-prep.sh` 出增益表/
  裁剪点）/ C 事件脉冲治理（shm 事件环 `{sampleId,gain,pan,ts,priority}`，`event-stats.sh`
  出密度/并发/响度累积，**只给决策依据不直接限流**）/ D 空间参数离线生成。
- capability 细分 5 项（默认不给）；分期扩为通道族；**回归基线须保 Agent 167 项不回归**。

设计稿升至 v2（11 节），仍为全 📌 设计态、未动代码。

**实现落地（同日晚，用户选择"纯通道先行"，Agent 交汇点后置）**：通道 A/B/C + 中枢
audio 维度全部实现并回归验证（设计稿 §9 状态表已更新，通道 D/真实采集源/Agent
工具面/推理交汇保持 📌）：

- **新增** `BKCSandboxAudio.sys.mjs`：音频源注册表（synthetic 确定性正弦/静音/白噪
  + raw 直供）、shm 布局（元数据区 4KB `BKCAUD` 头 + 数据区）、环形覆盖语义
  （保留最近 capacity 帧/事件，覆盖计数显式化）、统计公式真源（`recomputePcmStats`/
  `computeEventStats`/`computeSamplePrep`，与 guest 脚本逐条对应）、manifest 校验
  （`normalizeAudioSpecs`）、通道中枢 `createAudioBroker`（由内容流中枢持有，
  `injectAudio(vm)` exec 前写 shm，diagnostics 进 `content.audio`）。
- **新增三个 guest 脚本**（busybox od+awk）：`audio-stats.sh`（rms/peak/过零率/
  静音比/直流偏置，跳过元数据取最近 window 帧）、`audio-prep.sh`（增益表 =
  clamp(3000/rms, 0.25, 4.0) + 静音头尾裁剪点）、`event-stats.sh`（16B 定长记录
  解析，eventRate/peakConcurrent/loudnessSum/优先级直方图，元数据 retained 交叉校验）。
- **Scripts 编排**：`runAudioStats`/`runEventStats`/`runAudioPrep`——guest 统计与
  宿主复算逐值比对，返回 `match` 布尔（浮点容差 1e-6/1e-4/1e-3 分级）。
- **Host/Content 接线**：manifest 校验委托音频模块；内容中枢持 audio 子中枢并
  合并 bootOptions/mounts/diagnostics；`sha256Hex`/`hostDownloadBytes` 导出复用
  （audioSamples url 源与文件通道同式双门控）。

**实测**（`/tmp/unk-test/audio-channel-test.js`：**37 PASS / 0 FAIL**）：
- e2e 正弦 440Hz：guest rms=8484.101045/peak=12000/zcr=0.018327/dcOffset=3.7783e-4
  与宿主复算逐值一致；全静音 rms=0 silenceRatio=1；环形覆盖（pref 缩环 256KB，
  容量 136 写 200 帧 → 覆盖 64 保留最近 120 帧，统计仍一致）+ `audio.frame-overwritten`
  审计显式化。
- 事件环：6 事件 span=1000ms → eventRate=6/peak=2/loudness=2100/直方图
  `{"p0":2,"p1":1,"p2":2,"p3":1}` 精确复算；单桶 12 事件超预算 → `audio.event-throttled`
  （注明 decision-basis only，不实际限流）。
- 样本池：恒定 5000 → gain=0.6；含静音样本 → 裁剪点 head=10/tail=20；
  `audio.sample-served` 留证。
- 校验：windowFrames>120/事件数>4096/pcm 长度不符/guestPath 重复等全部启动前拒绝。
- **无回归**：内容通道 14 PASS、Agent 四套 49+31+36+51=167 PASS 全部复跑通过。

**踩坑记录**：① `audioJudge` manifest 是数组（≤4 路），Scripts 编排首版误传单对象
被校验拦下；② 默认 4MB 环 × 64KB 大帧直跑会让 od/awk 逐字节数组顶穿 512MB 配额
（RSS 513MB 被宿主击杀，符合设计）并超 60s 超时——改用 pref `bkc.sandbox.audio.ringKB`
缩小环做覆盖测试，大数据直跑留作工程边界记录；③ `forEach` 回调内不能用 `await`，
注入循环改 `for`。

**边界（如实）**：guest 判定天花板止于 od+awk（轻量特征）；真 VAD/指纹走推理通道
受 P2 止损线约束；capture/mic 真实采集源需完整浏览器上下文；A/V 同步与实时混音
不碰（反目标）。


## 附：本机验证环境

**接口文档**：BKC 沙箱层全部对外接口（会话管理/网络裁决/端口发布/加强流通道/shim/脚本库/审计事件/prefs/上游契约对照/回归索引）的权威说明见 `toolkit/components/bkc-sandbox/docs/BKC-SANDBOX-INTERFACES.md`——上游 unkernel SDK 接口文档在其仓库 `docs/1.sdk/*.md`，本文件只管我们新增的沙箱层，两者经 §9 契约对照表衔接。

- 克隆仓库：`/workspace/unkernel`
- 验证脚本：`/tmp/unk-test/boot.mjs`（基础系统）、`/tmp/unk-test/boot-v2.mjs`（Alpine+网络）、`/tmp/unk-test/bkc-bridge.mjs`（BKC 策略桥）、`/tmp/unk-test/d3-bridge-test.mjs`（D3 实验）、`/tmp/unk-test/dns-channel-test.js`（DNS 通道回归，xpcshell）、`/tmp/unk-test/host-dns-diag-test.js`（Host 级诊断采集，xpcshell）、`/tmp/unk-test/port-bridge-test.js`（端口发布 e2e，xpcshell）、`/tmp/unk-test/bridge-readonly.js`（桥只读最小验证）、`/tmp/unk-test/content-channel-test.js`（加强流通道 e2e）、`/tmp/unk-test/content-bench.js`（前后对照基准）、`/tmp/unk-test/b64-fidelity.js`（base64 保真性）、`/tmp/unk-test/bench-media.js`（影像基准）、`/tmp/unk-test/agent-plane-test.js`（Agent 控制面回归，xpcshell）、`/tmp/unk-test/agent-snapshot-test.js`（AX 快照压缩/增量/恢复句柄回归，xpcshell，31 PASS）、`/tmp/unk-test/agent-tools-test.js`（工具面/WebMCP 双轨回归，xpcshell，36 PASS）、`/tmp/unk-test/agent-p2-test.js`（端侧推理 + BiDi 适配 PoC 回归，xpcshell，51 PASS）
- 内核代码：`/workspace/mozilla-central/toolkit/components/bkc-sandbox/`
- 运行方式：Node 24 + `node boot-v2.mjs`，镜像缓存于 `~/.cache/unkernel`

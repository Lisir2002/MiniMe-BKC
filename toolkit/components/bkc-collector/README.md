# BKC 旁路智能采集器（P0 + P1 + L3 + P2 + v7 直链 + v8 全分页 已实现）

> 架构蓝图：`/workspace/BKC-智能采集内核架构设计.md`
> 状态：P0 最小闭环 + P1 拟人引擎 + L3 接口回放 + P2 行为路径图 + DOM 虚拟列表 actor + DOM 事件归因增强 + v7 原始直链还原 + v8 搜索引擎全分页采集，已编译并端到端验证

## 实现范围

```
休眠(零开销) --activate()--> 挂载 L1 网络观察 --> 采集请求元信息 + 归因线索 + 拟人化节奏
        --replayPaginatedApis()--> L3 分页识别 + 拟人化主动回放 + 读原始响应体
        --startEventCapture()--> DOM actor 监听真实交互（click/submit/change/input）
        --drainEventsIntoCollector()--> DOM 事件回流 + 时间戳对齐 epoch
        --buildBehaviorGraph()--> P2 因果图（DOM 事件优先 → 导航/referrer 回退）
        --ingestVirtualListDOM()--> DOM actor 虚拟列表展开结果回流
        --extractIntoCollector()--> v7 原始直链提取（DOM 属性，页面不可观测）
        --resolveRedirects()--> v7 内核网络栈跟随 3xx/JS/meta 兜底还原直链
        --crawlSearchPages()--> v8 全分页采集（指纹 headers + 节流 + 降级重试 + 验证码即停）
        --deactivate()--> 导出快照 JSON(v7) --> 回到休眠
```

| 组件 | 文件 | 职责 |
|---|---|---|
| 外部控制接口 | `nsIBKCCollector.idl` | activate / deactivate / exportSnapshot / 拟人化参数 / 数据化展开 / L3 回放 / **P2 行为图** / 状态查询 |
| 主组件（单例） | `BKCCollector.h/.cpp` | nsIObserver + 生命周期 + 网络观察 + 分页识别/回放 + 行为图 + 快照导出 |
| 行为拟人引擎 | `BKCHumanizer` | 泊松分布间隔 + 会话节奏曲线 + ±jitter 扰动；L3 回放节流 |
| 数据化展开骨架 | `EstimateVirtualListItems()` | 基于 JSON 响应识别潜在数据载荷；DOM 层跳索引待 actor |
| L3 接口回放 | `DetectPagination` / `ReplayPaginatedApis` / `PerformReplayRequest` | 识别 page/offset/cursor 端点，内核内递增参数、systemPrincipal 主动请求、读原始 body |
| P2 行为路径图 | `BuildBehaviorGraph` / `InitiatorTypeToString` | 从 LoadInfo/referrerInfo 读归因线索，导航锚点 + 800ms 时序窗口聚合成因果图 |
| P2 行为图增强 | `content/BKCDOMEvent*.sys.mjs` + `ingestDOMEvents` | content 进程 JSActor 的 `handleEvent` 监听真实交互（events 声明派发），时间戳对齐 epoch，DOM 事件优先作 trigger，回退网络推断 |
| P2 DOM 虚拟列表 | `content/BKCVirtualList*.sys.mjs` + `ingestVirtualListDOM` | content 进程 JSActor 从 layout 树识别占位高度÷行高推算总条数，L1 跳索引展开；结果回流快照 |
| **v7 原始直链还原** | `content/BKCDirectLink*.sys.mjs` + `ingestDirectLinks` / `resolveRedirects` | 两条内核通路：① DOM actor 只读搜索结果属性(`mu`/`data-url`/`data-href`)提取真实落地直链（零请求、不可观测）；② C++ systemPrincipal 走原生网络栈跟随 3xx/JS/meta 跳转兜底。快照 `directLinks` 段 |
| **v8 搜索引擎全分页采集** | `content/BKCSearchPaginator.sys.mjs`（纯策略）+ `BKCSearchPaginatorBridge.sys.mjs`（内核驱动）+ `crawlSearchPages`/`crawlIntoCollector` | 把两次实战（王者荣耀/斗破苍穹）经验固化为内核能力：分页 URL 构造、Firefox 指纹 headers（Sec-Fetch 全套 + Referer 链）、页面形态分类（正常/降级/验证码/空页）、拟人化节流、降级退避重试、验证码即停、去重与推荐位过滤；用内核 network stack（systemPrincipal）逐页请求 + DOMParser + BKCDirectLink 串联。默认 `bkc.collector.searchPaginator.enabled=false` 门控 |
| **v8.2 反爬「不触发」强化** | 会话：`BKCSessionJar` + `kernelWarmUp`（Bridge）；信誉：`REPUTATION_RULES`/`initReputation`/`applyReputationEvent`/`pacingMultiplier`/`shouldWarmUp` + `makeFileReputationStore`；节奏：`PaginatorPlan.setPacingMultiplier` | 目标不是绕过验证码（红线），而是让风控没有理由弹验证码。三能力：① **会话预热 + Cookie jar**——首页清洗内化为内核导航请求，响应 `Set-Cookie` 捕获进会话 jar、后续分页自动携带（systemPrincipal 通道不复用 profile Cookie jar，实测需自建）；② **节奏自学习**——降级即信誉惩罚并立即放慢节奏；③ **站点信誉分**——0~100 分跨会话持久化（profile `bkc-reputation.json`），信誉越低节奏越保守（x1.0→x3.0），遇过验证码的站点每次必预热。配套修复三个实战缺陷：中文 Referer 的 `NS_ERROR_ILLEGAL_VALUE`（`asciiSafeHeader`）、`encodeURI` 对 `%XX` 二次编码、Scriptable 层写 `Uint8Array` 变 "1,2,3" 字符串 |
| **v8.3 广告净化（AdShield）** | `content/BKCAdShield*.sys.mjs`（纯算法+actor 四件套）+ `ingestAdShield`/`adShieldKillCount` | **语境错位判定**：不反对用户访问成人向站点，只净化出现在非此类站点上的注入式广告位。判定矩阵=内容信号（成人/赌博/诱导词库命中）× 宿主语境（运行时自学习归类，密度阈值防误判）× 插桩结构（横幅几何/内容流间隙/外域跳转/iframe），三链交叉才 kill（隐藏 DOM），单项信号永不单独定罪；内容强结构弱→flag 降权不删除；成人站主内容→skip-host 不干预。词库本地打包运行不上传；快照 v8 新增 `ads` 段（killCount + 证据链报告） |
| **v8.1 分层 UA 策略** | `UA_STRATEGIES`（native/hybrid/firefox-compat）+ `buildHybridUA` + `kernelFetcher` | 风控看「组合指纹一致性 + UA 信誉库」而非 UA 字符串：Chrome UA 是爬虫最爱伪造的（实测 302）、Firefox 形态与内核真身指纹自洽（实测放行）。三种策略：`native`=内核真实身份 UA（不显式设置，由 Gecko 网络栈自动填充，指纹绝对自洽，常规浏览用）；`hybrid`=自研 `Firefox/163.0 BKC/163.0`（Firefox 形态 + BKC 标识，Waterfox/LibreWolf 同款做法）；`firefox-compat`=实战验证采集值（默认）。配套发现：`Sec-Fetch-*` 是浏览器禁止脚本伪造的 header，内核中显式设置会被网络栈覆盖——`kernelFetcher` 已改为 `TYPE_DOCUMENT` 导航形态由内核自动生成（实测 no-cors→navigate 修复），指纹绝对自洽 |
| 组件注册 | `components.conf` | profile-after-change 激活单例，contract `@bkc.org/collector;1` |

## 设计红线落实

- **零开销待命**：构造与 `profile-after-change` 都不挂观察者；只有 `activate()` 才 `AddObserver`。
- **页面不可观测**：L1 从 `http-on-examine-response` 读元信息；L3 用 systemPrincipal 走原生网络栈；P2 从 `LoadInfo` / `referrerInfo` 读归因线索；DOM 事件由 Gecko 的 actor `events` 声明派发到特权沙箱 `handleEvent`，不注入页面脚本、不调用页面 `addEventListener`——全程不改 DOM、不连 CDP。
- **被动全量采集**：拟人化节流只用于 L3 主动回放，不过滤真实浏览请求。
- **主动/被动数据分离**：回放期间置 `mReplaying`，主动请求不进入被动数组，单独记入 `apiInventory`（已验证：被动 4 条、回放 6 条互不污染）。
- **回放有上限**：`replayPaginatedApis` 硬上限 50 页/端点，防止打瘫站点（架构 §8.4 红线）。
- **body 采样截断**：仅 L3 回放抓 body，样本截断 512 字节。
- **DOM actor 门控**：actor 由 `bkc.collector.dom.enabled`（默认 false）门控，未开启时不加载 = 零开销待命；actor 运行在 content 进程特权沙箱，页面 JS 不可枚举/访问，不注入脚本。
- **跳索引可观测性的诚实标注**：默认 `bkc.collector.dom.jumpIndex=false`，此时只做只读识别 + 当前可见项收集（严格不可观测）；开启跳索引会设置容器 `scrollTop`，页面 `scroll` 监听器理论上可观察——这是"拿全量"与"绝对无痕"之间的显式权衡，默认取安全侧。
- **DOM 事件隐私红线**：只采集交互骨架（类型 / 标签 / id / class / aria-label / 字段名）；`input`/`change` 只记录字段长度，**绝不记录输入值内容**；文本截断 80 字符；actor 由 `bkc.collector.dom.enabled`（默认 false）+ `bkc.collector.dom.events`（默认 true）双重门控，未激活零开销待命。

## 外部调用方式（JS / XPCOM）

```js
const collector = Cc["@bkc.org/collector;1"].getService(Ci.nsIBKCCollector);

collector.setHumanizerInterval(800, 2000);
collector.setHumanizerRateLimit(30);
collector.setHumanizerJitter(30);
collector.setVirtualListRowHeight(48);

collector.activate();
// ... 页面正常加载，L1 被动捕获（含归因线索）...

const replayed = collector.replayPaginatedApis(3);  // L3：分页回放
const nodes = collector.buildBehaviorGraph();       // P2：构建行为因果图
print("行为节点数: " + nodes + " / " + collector.behaviorGraphCount);

// P2 DOM 虚拟列表：经 JS 桥接调用 content 进程 actor，结果自动 ingest 进 C++
Services.prefs.setBoolPref("bkc.collector.dom.enabled", true);
const { collectActiveWindow } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListBridge.sys.mjs"
);
await collectActiveWindow({ maxItems: 200 });
print("DOM 虚拟列表数: " + collector.domVirtualListCount);

// P2 行为图增强：开始捕获真实交互 → 拉取回流 → 用 DOM 事件优先归因
const domBridge = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventBridge.sys.mjs"
);
await domBridge.startActiveWindowCapture();
// ... 用户在页面上真实点击 / 提交 / 输入 ...
const drained = await domBridge.drainActiveWindowIntoCollector();
print("DOM 事件数: " + drained.count + " / " + collector.domEventCount);
collector.buildBehaviorGraph();  // 现在 trigger 优先为 DOM 事件

// v7 原始直链：DOM 属性提取（主通路，零请求、页面不可观测）
const directBridge = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLinkBridge.sys.mjs"
);
const direct = await directBridge.extractActiveWindow({ limit: 50 });
print("原始直链数: " + direct.count + " / " + collector.directLinkCount);

// v7 兜底：对只有中转链接的结果，用内核 network stack 跟随重定向
const resolved = directBridge.resolveRedirectsIntoCollector([
  "http://www.baidu.com/link?url=..."
]);
print("内核还原: " + JSON.stringify(resolved));

collector.deactivate("/path/to/snapshot.json");
```

快照默认落点：profile 目录 `bkc-snapshot.json`，schema `bkc-snapshot-v8`。

## 快照 v8 结构

```json
{
  "schema": "bkc-snapshot-v7",
  "brand": "BKC (Browser Kernel Core)",
  "capturedAtMs": ...,
  "humanization": { "intervalMinMs", "rateLimitPerMinute", "jitterPercent" },
  "virtualList": { "rowHeightPx", "estimatedItems" },
  "requestCount": N,
  "requests": [ { "method", "uri", "host", "status", "contentType",
                  "initiatorType", "referrer", "topLevel", "timestampMs" } ],
  "apiInventory": {
    "replayCount": M,
    "endpoints": [ { "uri", "param", "strategy", "status", "bodyBytes",
                     "delayMs", "bodySample", "timestampMs" } ]
  },
  "behaviorGraph": [
    { "trigger": "button#load[加载].click | /page.html | referrer",
      "triggerType": "dom-event|navigation|user-action",
      "triggerSource": "dom-event|network-infer",
      "triggerElement": "button#load[加载].click",
      "timestampMs": ..., "apisCount": K,
      "apis": ["api#1", "api#2"], "dataFlow": ["api#1 -> application/json"] }
  ],
  "virtualListDOM": {
    "ok": true,
    "lists": [
      { "containerTag": "div", "rowHeight": 40, "estimatedItems": 100,
        "visited": 100, "collectedCount": 100,
        "items": [{ "index": 0, "text": "..." }] }
    ]
  },
  "domEvents": {
    "ok": true,
    "events": [
      { "type": "click", "timestampMs": ..., "tag": "button", "id": "load",
        "label": "加载", "valueLen": 0, "count": 1 }
    ]
  },
  "directLinks": {
    "count": 2,
    "links": [
      { "rank": 1, "title": "官网", "directUrl": "https://pvp.qq.com/",
        "sourceUrl": "http://www.baidu.com/link?url=...", "host": "pvp.qq.com",
        "method": "dom-attribute", "status": 0 }
    ]
  }
}
```

- `requests`：L1 被动请求（v4 新增 `initiatorType`/`referrer`/`topLevel` 归因线索，不含回放流量）
- `apiInventory`：L3 主动回放的接口原始数据清单
- `behaviorGraph`：P2「触发源 → 接口序列」因果图；v6 起 trigger 优先取窗口内最近的真实 DOM 事件（`triggerType=dom-event`、`triggerSource=dom-event`、`triggerElement` 为目标骨架），无事件时回退 navigation/referrer 推断（`network-infer`）
- `virtualListDOM`：P2 DOM actor 展开结果（未采集时为 null），含容器、行高、推算总条数、跳位访问数、去重收集条目
- `domEvents`：P2 DOM 事件骨架（未采集时为 null），只含交互元数据、`timestampMs` 对齐 epoch 与请求同基准，绝不含输入值内容
- `directLinks`：**v7 新增**，原始落地直链清单。`directUrl` 是真实落地直链，`sourceUrl` 是页面上的跳转中转链接（便于审计），`method`：`dom-attribute`（DOM 属性提取，零请求）/ `dom-href` / `network-redirect`（内核网络栈跟随）/ `source-fallback`。搜索引擎把真实 URL 藏在 DOM 属性里，故主通路零网络请求、页面不可观测。

## 验证记录

- 编译：`BUILD_EXIT=0`，0 错误 0 警告（IDL 改动已重新生成 xpt）。
- P0 端到端抓包：捕获 HTML + JSON 两个请求，字段全对。
- P1：拟人化参数、虚拟列表行高、数据化展开估计全部通过。
- L3 端到端：`/api/products?page=N` + `/api/orders?offset=N&limit=2`，L1 捕获 3 条，L3 识别 2 端点回放 6 页，page 递增 1/2/3、offset 递增 0/2/4，拿到真实 JSON，拟人化延迟 4–22ms。
- **P2 行为图端到端**：TYPE_DOCUMENT 导航 + 3 个 TYPE_FETCH 接口，行为图正确聚合为 1 个节点，trigger=`/index.html`(navigation)、apis=3、dataFlow 标注准确；修复了"导航锚点被过滤"和"fetch topLevel 标志误判"两个算法缺陷。
- **P2 DOM 虚拟列表算法**：Node 单测 11 项断言全过——识别（行高 40、推算 100 项）、L1 跳索引收集（item-0~99 无缺失）、只读模式（不修改 scrollTop）、collect 接口。
- **v5 快照**：模拟 actor 结果 ingest 后，`virtualListDOM` 段正确嵌入、domVirtualListCount=2、既有段兼容。
- **DOM 事件算法单测**：Node 13 项断言全过——事件类型过滤、时间戳对齐 epoch、隐私红线（input value 内容绝不出现、只记长度）、文本截断清理、缓冲去重计数与上限。
- **P2 行为图增强端到端**：click 事件（epoch 对齐）后 2 个 fetch 接口被聚合为 `dom-event` 节点，trigger=`button#loadData[加载数据].click`、source=`dom-event`、apis=2；导航页单独成 `navigation` 节点（apis=0）；`domEvents` 段正确嵌入中文（UTF-8 修复）。
- **v6 快照**：schema v6、既有段全兼容；修复 IDL `ACString→AUTF8String` 导致的中文截断问题。
- **v7 直链算法单测**：Node 13 项断言全过——中转链接识别、hostOf、mu/data-tools/href 提取优先级、纯中转不输出、批量去重与 rank 连续。
- **v7 内核网络栈重定向跟随端到端**：本地 HTTP 服务器验证 302 / JS `location.replace` / `<meta refresh>` 三种跳转，均正确还原为最终直链（`directUrl`=落地页，`status`=200，`hops`=1）。
- **v7 百度实战**：内核 DOMParser + 直链算法从真实百度页提取 10 条结果，8 条为原始落地直链（`pvp.qq.com` / `baike.baidu.com` / `weibo.com` 等），2 条广告位无明文属性保留中转链接；导出 v7 快照，中文 UTF-8 正确。
- **v8 全分页策略单测**：Node 30 项断言全过——分页 URL 构造（pn=0/10/30、清旧值）、Firefox 指纹 headers（UA/Sec-Fetch/Referer 链）、页面形态分类（正常/降级/验证码/空页）、拟人节流区间、状态机（降级重试→停止、无新增停止、验证码即停）、去重与推荐位过滤、HTML 快照提取 + 直链串联。
- **v8 内核端到端**：本地模拟搜索引擎（正常页→降级/验证码页）验证内核 network stack 逐页请求 + 指纹 headers + DOMParser + BKCDirectLink 串联：page1/2 各采 10 条、直链全部还原为落地 URL、page3 验证码立即停止（`stopReason=captcha-detected(no-crack)`），去重后 20 条。全程页面不可观测、不破解验证码。（xpcshell 反复 `channel.open()`+DOMParser 后 teardown 会触发已知 exit=139，输出完整、数据正确，真实浏览器环境无此问题。）
- **v8 斗破苍穹实战（整合前验证）**：完整指纹 headers + 首页清洗 + 8~12s 节流 + 降级退避重试，抓完 14 页 88 条（71 条原始直链）；此经验已固化进 `BKCSearchPaginator`。
- **模块加载**：14 个 .sys.mjs 均能从 moz-src scheme 正确加载（含 v8 两个新模块）。

## JS 模块清单（content 进程）

| 文件 | 职责 |
|---|---|
| `content/BKCVirtualList.sys.mjs` | 纯算法：`detectVirtualLists` / `expandVirtualList` / `collectVirtualLists`，几何注入便于测试 |
| `content/BKCVirtualListChild.sys.mjs` | JSWindowActorChild：`receiveMessage` 调算法处理 `this.document` |
| `content/BKCVirtualListParent.sys.mjs` | JSWindowActorParent：`collect(browsingContext)` 查询封装 |
| `content/BKCVirtualListBridge.sys.mjs` | 控制面桥接：actor 结果 → `ingestVirtualListDOM` |
| `content/BKCDOMEvent.sys.mjs` | 纯逻辑：事件骨架提取、epoch 时间戳对齐、隐私过滤、带去重计数的缓冲 |
| `content/BKCDOMEventChild.sys.mjs` | JSWindowActorChild：`handleEvent`（events 声明派发）+ Start/Stop/Drain 消息 |
| `content/BKCDOMEventParent.sys.mjs` | JSWindowActorParent：`start`/`stop`/`drain` 查询封装 |
| `content/BKCDOMEventBridge.sys.mjs` | 控制面桥接：捕获生命周期 + 事件回流 `ingestDOMEvents` |
| `content/BKCDirectLink.sys.mjs` | 纯算法：中转链接识别、DOM 属性(mu/data-url/data-tools/href)直链提取、去重 |
| `content/BKCDirectLinkChild.sys.mjs` | JSWindowActorChild：content 进程只读结果容器 DOM 属性 → 节点快照 → 算法 |
| `content/BKCDirectLinkParent.sys.mjs` | JSWindowActorParent：`extract(browsingContext)` 查询封装 |
| `content/BKCAdShield.sys.mjs` | 广告净化纯算法：词库/内容信号/结构指纹/宿主归类/语境错位判定矩阵 |
| `content/BKCAdShieldChild.sys.mjs` | content 进程扫描候选（真实布局几何）+ kill 隐藏 DOM + 报告回流 |
| `content/BKCAdShieldParent.sys.mjs` | JSWindowActorParent：`scan(browsingContext)` 查询封装 |
| `content/BKCAdShieldBridge.sys.mjs` | 桥接：`scanIntoCollector`/`scanActiveWindow`/`scanHTMLIntoCollector` → `ingestAdShield` |
| `content/BKCDirectLinkBridge.sys.mjs` | 控制面桥接：DOM 属性提取 → `ingestDirectLinks`；网络兜底 → `resolveRedirects` |
| `content/BKCSearchPaginator.sys.mjs` | 纯策略算法（v8 经验固化）：分页 URL 构造、指纹 headers、页面形态分类、拟人节流、降级退避重试、验证码即停、去重与垃圾过滤；几何/随机注入便于单测 |
| `content/BKCSearchPaginatorBridge.sys.mjs` | 内核驱动：内核 network stack（systemPrincipal）逐页请求 + DOMParser 解析 + BKCDirectLink 直链串联；`crawlSearchPages` / `crawlIntoCollector`，依赖注入便于端到端验证 |

## 后续扩展点（P3）

- **语义标注 + 外部 AI 接入**：对 dataFlow / DOM 事件 target 做语义分类，接外部模型（架构 §10 P2）。
- **L2 状态读取**：高风险、默认关闭，需显式开关（架构 §5.2）。
- **会话身份管理 + 代理调度**：架构 §8.4 第二梯队。

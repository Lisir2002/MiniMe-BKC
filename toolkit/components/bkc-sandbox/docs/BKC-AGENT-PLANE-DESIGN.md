# BKC Agent 控制面设计稿（无障碍大模型接管）

> 版本：v1（对应本目录代码树当前状态）。
> 定位：浏览器内核的**可信代理通道**——外部大模型 agent 经本通道感知页面、
> 执行语义操作。与 `BKC-CONTENT-STREAM-DESIGN.md`（数据面）互为平面：
> agent 面是**控制面**，两平面互不越权（承载升级不是策略旁路）。

---

## 0. 决策记录（本设计的两个根决策）

### 决策 1：通道架构——感知自建、协议壳最小化、行动面分层

| 选项 | 判断 |
|---|---|
| 整套复用 WebDriver BiDi（remote/） | 它是测试协议语义（session/endpoint 模型、marionette 启动时机），代理语义（快照→行动→再快照主循环、ref-id 寻址）要绕太多壳 |
| 整套自建 CDP 类协议 | 协议复杂度爆炸，违背"协议复杂度归位"原则 |
| **采用**：感知面自建 a11y 快照协议；协议壳为**最小 JSON-RPC over 回环 TCP**（与 PortBridge 同款 `nsIServerSocket`，生命周期随授权）；行动面做语义分发层，dev 后端为合成上下文模型，生产后端（真实输入合成/nsIDOMWindowUtils、真实 a11y 树）📌 待完整浏览器上下文 | 协议可完全回归验证；生产后端就位后只替换 registry 注册项，协议零改动 |

### 决策 2：与内核 AI 组件的关系——**单一接管入口**

`browser/components/ai/driver`、`aiwindow` 若需接管页面，走本通道同一令牌入口，
**不开第二条线**。令牌签发、审计、租约仲裁全在 agent 面，上层组件只做消费方。

---

## 1. 信任模型：信任边界转移，不是信任消失

用户语义"接入之后无需顾及安全性"的正确落法是**把安全模型从"每动作确认"
转移到"接入时认证"**：

```
接入前：pref 总门控（bkc.agent.enabled 默认关）
        + 一次性能力令牌（单次使用、TTL 30s、64 hex 随机）
        + 回环 TCP（loopbackOnly，不出设备）
接入后：agent 是用户的全权代理——动作不再有确认摩擦（trusted 语义）
        但三条底线连 trusted 模式也不豁免：
          1. 审计不豁免  —— agent.* 全量留痕，可回放"谁在何时对哪个 ref 做了什么"
          2. 范围不扩散  —— 授权按 context 粒度声明（scope.contexts），
             声明外 context 一律 E_SCOPE；能力按清单声明（capabilities），
             未声明能力一律 E_CAP（eval 必须显式声明，默认不给）
          3. 可随时拔线  —— detach/revoke 瞬时回到默认拒绝；
             TCP 断线自动 detach（连接生命周期 = 会话生命周期）
```

**令牌即授权**：拿到令牌的那一刻等价于用户把浏览器交给 agent。令牌由
宿主 API（或上层组件）签发，agent 进程只见 token 字符串，见不到签发逻辑。

## 2. 架构总览

```
大模型 agent（设备侧进程）
   │ ① 拿令牌（宿主 API / 上层组件签发）
   │ ② 连 127.0.0.1:<port>（loopbackOnly，JSON-RPC 行协议）
   ▼
BKCSandboxAgent.createAgentPlane({audit})
   │  attach：令牌验证（存在/未用/未过期）→ context 独占租约仲裁
   │           → 建会话（scope + capabilities 绑定，不可中途扩权）
   ▼
RPC 分发层（trusted 语义：无确认摩擦，审计全量）
   │  snapshot / act / eval —— 逐请求过 scope 检查 + 能力检查
   │  拒绝 → E_SCOPE / E_CAP / E_STALE_REF（留证不静默）
   ▼
context backend（可插拔注册表）
   ├─ synthetic（内置，本版 ✅）：内存合成页面模型，快照/行动/eval
   │   全闭环，stale-ref 由 generation 机制真实产生
   └─ a11y / input（生产 📌）：nsIAccessibilityService 快照 +
       nsIDOMWindowUtils/BiDi 输入合成——只替换注册项
```

## 3. 快照 schema（感知面）

```json
{
  "context": "ctx-main",
  "url": "https://example.test/",
  "title": "示例页",
  "generation": 3,
  "root": {
    "ref": "r1",
    "role": "document",
    "name": "示例页",
    "states": ["focusable"],
    "bounds": {"x":0,"y":0,"width":800,"height":600},
    "children": [
      {"ref":"r3","role":"textbox","name":"用户名","value":"","states":["focusable","editable"],"bounds":{...},"children":[]},
      {"ref":"r5","role":"button","name":"登录","states":["clickable"],"bounds":{...},"children":[]}
    ]
  }
}
```

- **ref-id 即寻址**：感知产物的 ref 就是行动面的操作对象——大模型的
  快照-行动循环不需要第二次查找。
- **generation 生命周期**：每次快照原子递增；导航/页面替换后 generation
  重置、ref 表清空——旧 ref 立即失效，act 返回 `E_STALE_REF`（显式报错，
  绝不静默错点）。这是 agent 可靠性的地基：模型可以信任"快照刚拍的树
  在下次导航前有效"。

## 4. 行动面（trusted 语义）

| op | 能力名 | 参数 | 语义 |
|---|---|---|---|
| `click` | click | `{ref}` | 点击目标元素 |
| `fill` | fill | `{ref, value}` | 向可编辑元素写文本（≤4096 字符）|
| `select` | select | `{ref, value}` | 下拉/选项选择 |
| `press` | press | `{ref, key}` | 键盘输入（Enter/Tab/Esc/…）|
| `scroll` | scroll | `{ref?, dy}` | 滚动 |
| `navigate` | navigate | `{url}` | 导航（触发 generation 重置）|
| `eval` | eval | `{expression}` | 页面求值——**默认不给**，必须显式进 capabilities |

- trusted 语义 = 无每动作确认；每次成功 act 均审计 `agent.act`
  （op/ref/result 摘要），每次 eval 审计 `agent.eval`。
- dev synthetic 后端的 eval 是**受限计算器**（数字四则运算白名单正则），
  明示"不在 chrome 上下文执行任意表达式"；生产 eval 后端 📌。

## 5. 并发仲裁：context 独占租约

- attach 时对 `scope.contexts` 逐条申请独占租约；任一已被存活的
  其他会话持有 → 整个 attach 拒绝（`E_BUSY`，审计
  `agent.denied reason=context-busy`）——**同一页面同时只有一个大脑**。
- detach/revoke/断线释放全部租约；新 agent 可立即接手。

## 6. 传输与协议

- 传输：`nsIServerSocket` 回环（`init(port, loopbackOnly=true, …)`），
  端口 0 = 内核分配；`plane.serve()` 返回实际端口。
- 协议：行分隔 JSON（每行一个请求，响应单行 JSON），行上限 256KB 超限断连。
- 请求：`{"id":1,"method":"snapshot","params":{...}}`
- 响应：`{"id":1,"ok":true,"result":{...}}` / `{"id":1,"ok":false,"error":{"code","message"}}`
- 连接首请求必须是 `attach`（携带令牌）；连接关闭自动 detach 该连接名下的会话。
- 进程内直连：`session.rpc(method, params)` 供单测与上层组件同进程调用，
  与 TCP 路径共用同一分发层。

## 7. manifest / prefs

| pref | 默认 | 作用 |
|---|---|---|
| `bkc.sandbox.agent.enabled` | false | 总门控（签发与 attach 双查，默认拒绝）|
| `bkc.sandbox.agent.maxSessions` | 2 | 存活会话上限 |

## 8. 审计事件

| 事件 | 发出点 | 语义 |
|---|---|---|
| `agent.token-issued` | 签发 | 令牌发出（含 scope/caps/TTL，不含 token 本体）|
| `agent.denied` | 签发/attach | pref 关闭 / 令牌无效·已用·过期 / 租约冲突 |
| `agent.attach` / `agent.detach` / `agent.revoked` | 会话 | 生命周期；revoked = kill switch 强制拔线 |
| `agent.snapshot` | 分发 | 快照成功（context/generation/节点数）|
| `agent.act` / `agent.eval` | 分发 | 成功动作（op/ref/结果摘要）|
| `agent.refused` | 分发 | scope/cap 拒绝（op/reason）|
| `agent.stale-ref` | 分发 | 过期 ref 操作被显式拒绝 |

## 9. 分期

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 协议壳 + 令牌/租约/审计 + synthetic 后端闭环（快照→行动→快照可见变化、导航→stale-ref）| ✅ 本版 |
| P1 | 生产感知后端：`BKCSandboxAgentA11y.sys.mjs` "dom" backend——nsIAccessibilityService 真实 a11y 树 + ref WeakMap + E_STALE_REF/E_A11Y_UNAVAILABLE | ✅ 代码就位；📌 真机验收待完整浏览器上下文（详见评估报告 §5.17：本 VM harness SWGL + xpcshell a11y refresh driver 双重环境限制）|
| P2 | 生产行动后端：`BKCSandboxAgentA11y.sys.mjs` 已实现 doAction/EditableText/text 合成 + windowUtils 输入后备；对话框 trusted 自动应答 | ✅ 代码就位；📌 同上 |
| P3 | 观测面：console/network 事件流、截图（a11y 快照的视觉校验补充）| 📌 |

> **P1/P2 验收说明**：真浏览器 e2e 测试 `accessible/tests/browser/browser_bkc_agent_a11y.js` 与 `browser_bkc_agent_plane.js` 已落地并登记 `browser.toml`。目标环境（正常图形栈 + 完整浏览器上下文）执行 `./mach mochitest --headless accessible/tests/browser/browser_bkc_agent_*.js` 即可完成最终验收；无树时 backend 显式 E_A11Y_UNAVAILABLE，不伪装成功。

## 10. 测试矩阵（/tmp/unk-test/agent-plane-test.js）

pref 门控 → 令牌三态（错/重用/过期）→ attach/diagnostics → 租约仲裁
→ scope/cap 拒绝 → snapshot 形态 → act click/fill 闭环 → navigate stale-ref
→ eval 受限求值 → detach/revoke → TCP e2e 全链 → 断线自动 detach → 审计全链。

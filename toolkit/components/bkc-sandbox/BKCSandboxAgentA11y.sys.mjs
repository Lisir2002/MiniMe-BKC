// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAgentA11y — Agent 控制面生产 context backend（"dom"）。
 *
 * 将真实浏览器窗口接入 BKCSandboxAgent 的 context backend 注册表：
 *   感知 —— nsIAccessibilityService 真实 a11y 树（role/name/states/bounds，
 *           ref-id 寻址；ref 经 WeakMap 绑定 accessible，导航重建树后
 *           旧 ref 一律 E_STALE_REF）
 *   行动 —— a11y 原生动作优先（doAction / EditableText.setTextContents，
 *           与辅助技术同一条路径），windowUtils 真输入合成为后备
 *   eval —— Cu.Sandbox 页面主体求值（页面 principal，非 chrome）
 *
 * 运行前提：真实窗口上下文（windowless/invisible widget 拿不到
 * DocAccessible——DocManager 的 IsInvisible/rootWidget 门，已由
 * accessible/tests/browser/browser_bkc_agent_a11y.js 在真浏览器中验证）。
 * 无 a11y 树时显式 E_A11Y_UNAVAILABLE（降级可见，不伪装成功）。
 *
 * 本文件运行在 Gecko chrome 特权上下文，Services 走全局（与兄弟模块同约定）。
 */

const {
  registerContextBackend, installAgentWebMcpTools,
  unregisterAgentContextTools, probeWebMcpTools,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgent.sys.mjs"
);
const {
  compressTree, snapshotStats, diffTree, countNodes: countTreeNodes,
  buildRecoveryIndex, recoverRef,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgentSnapshot.sys.mjs"
);

// ---- context 登记 ----------------------------------------------------------

const gContexts = new Map(); // contextId -> { win, doc, gen, refSeq, refByAcc, accByRef }

/**
 * 将真实窗口登记为 agent context（登记前该 context 对 agent 不存在——
 * 默认拒绝原则在控制面的体现）。
 *
 * @param {string} contextId
 * @param {Window} win 浏览器内容窗口（如 browser.contentWindow）
 */
export function registerAgentContext(contextId, win) {
  if (!win || !win.document) {
    throw new Error("BKC agent a11y: registerAgentContext needs a live window");
  }
  gContexts.set(contextId, {
    win,
    doc: null, // 首个 snapshot 时对齐（导航检测基准）
    gen: 0,
    refSeq: 0,
    refByAcc: new WeakMap(),
    accByRef: new Map(),
    // 快照增强状态：结构索引供恢复句柄，基线树供增量快照。
    recoveryIndex: null,
    previousRecoveryIndex: null,
    lastTree: null,
    lastGen: 0,
    lastRestored: null,
  });
  return { context: contextId };
}

/** 注销 context（随标签页/会话生灭）。 */
export function unregisterAgentContext(contextId) {
  unregisterAgentContextTools(contextId);
  return gContexts.delete(contextId);
}

export function registeredContexts() {
  return [...gContexts.keys()];
}

// ---- a11y 映射工具 ---------------------------------------------------------

let gRoleNames = null;
function roleName(role) {
  if (!gRoleNames) {
    gRoleNames = {};
    for (const k of Object.keys(Ci.nsIAccessibleRole)) {
      gRoleNames[Ci.nsIAccessibleRole[k]] =
        k.replace(/^ROLE_/, "").toLowerCase();
    }
  }
  return gRoleNames[role] ?? ("role" + role);
}

const STATE_BITS = [
  ["focusable", "STATE_FOCUSABLE", false],
  ["focused", "STATE_FOCUSED", false],
  ["editable", "EXT_STATE_EDITABLE", true],
  ["selectable", "STATE_SELECTABLE", false],
  ["selected", "STATE_SELECTED", false],
  ["checked", "STATE_CHECKED", false],
  ["required", "STATE_REQUIRED", false],
  ["protected", "STATE_PROTECTED", false],
  ["opaque", "STATE_OPAQUE", false],
  ["multiLine", "EXT_STATE_MULTI_LINE", true],
];

function statesOf(acc) {
  const [state, extra] = acc.getState();
  const out = [];
  for (const [name, key, isExt] of STATE_BITS) {
    const bit = Ci.nsIAccessibleStates?.[key];
    if (bit && (isExt ? extra : state) & bit) out.push(name);
  }
  return out;
}

/** 构造带 code 的错误（与 BKCSandboxAgent 分发层同约定）。 */
function rpcError(code, message) {
  const e = new Error(message);
  e.rpcCode = code;
  return e;
}

function mustGetContext(contextId) {
  const ctx = gContexts.get(contextId);
  if (!ctx) throw rpcError("E_SCOPE", `unknown context ${contextId}`);
  if (ctx.win.closed) throw rpcError("E_CONTEXT_GONE", "window closed");
  return ctx;
}

/** 导航检测：文档被替换 → ref 表清空（stale 语义的地基）。 */
function ensureDocCurrent(ctx) {
  const doc = ctx.win.document;
  if (ctx.doc !== doc) {
    ctx.doc = doc;
    ctx.gen = 0;
    ctx.refSeq = 0;
    ctx.refByAcc = new WeakMap();
    ctx.accByRef = new Map();
    // 导航：旧结构索引转为"恢复源"，新树索引待下次 snapshot 重建。
    // 未显式请求 restore 时旧 ref 仍一律 E_STALE_REF。
    ctx.previousRecoveryIndex = ctx.recoveryIndex;
    ctx.recoveryIndex = null;
    ctx.lastTree = null;
    ctx.lastGen = 0;
  }
}

function assignRef(ctx, acc) {
  let ref = ctx.refByAcc.get(acc);
  if (ref) return ref;
  ref = "r" + (++ctx.refSeq);
  ctx.refByAcc.set(acc, ref);
  ctx.accByRef.set(ref, acc);
  return ref;
}

function resolveRef(ctx, ref, allowRestore = false) {
  let acc = ctx.accByRef.get(String(ref));
  // 显式 restore：用导航前结构索引把旧 ref 映射到新树。
  // 失败仍抛 E_STALE_REF——恢复是增强，不是静默兜底。
  if (!acc && allowRestore && ctx.previousRecoveryIndex && ctx.recoveryIndex) {
    const restored = recoverRef(
      ctx.previousRecoveryIndex, ctx.recoveryIndex, ref
    );
    if (restored) {
      acc = ctx.accByRef.get(restored);
      if (acc) ctx.lastRestored = { original: String(ref), resolved: restored };
    }
  }
  if (!acc) {
    throw rpcError("E_STALE_REF",
      `ref ${ref} not in current generation ${ctx.gen}`);
  }
  return acc;
}

// ---- "dom" context backend -------------------------------------------------

registerContextBackend("dom", {
  /**
   * 真实 a11y 树快照。E_A11Y_UNAVAILABLE = 服务在/树不可建（降级可见）。
   */
  snapshot(contextId, opts = {}) {
    const ctx = mustGetContext(contextId);
    ensureDocCurrent(ctx);
    // WebMCP 双轨：每次快照重新探测站点工具集（导航后站点可能换工具）。
    // 先清旧工具再注册，避免 stale 工具被大脑误用；站点无工具时自然回退 a11y。
    unregisterAgentContextTools(contextId);
    const web = probeWebMcpTools(ctx.win);
    if (web.present && web.descriptors.length) {
      installAgentWebMcpTools(contextId, web.descriptors, web.invoker);
    }
    const a11y = Cc["@mozilla.org/accessibilityService;1"].getService(
      Ci.nsIAccessibilityService
    );
    const rootAcc = a11y.getAccessibleFor(ctx.win.document.documentElement);
    if (!rootAcc) {
      throw rpcError("E_A11Y_UNAVAILABLE",
        "no DocAccessible for this window（需真实窗口上下文；" +
        "windowless/invisible widget 无法创建 a11y 树）");
    }
    ctx.gen++;
    const walk = acc => {
      const out = { ref: assignRef(ctx, acc), role: roleName(acc.role) };
      const name = acc.name;
      if (name) out.name = String(name);
      const value = acc.value;
      if (value) out.value = String(value);
      out.states = statesOf(acc);
      try {
        const [x, y, w, h] = acc.getBounds();
        out.bounds = { x, y, width: w, height: h };
      } catch { /* bounds 不可得（无布局）时省略 */ }
      const kids = [];
      for (let i = 0; i < acc.childCount; i++) {
        const child = acc.getChildAt(i);
        if (child) kids.push(walk(child));
      }
      if (kids.length) out.children = kids;
      return out;
    };
    const rawRoot = walk(rootAcc);
    ctx.recoveryIndex = buildRecoveryIndex(rawRoot);
    const full = {
      context: contextId,
      url: ctx.win.location?.href ?? "",
      title: String(ctx.win.document.title ?? ""),
      generation: ctx.gen,
      root: rawRoot,
    };
    // 增量基线：gen 每次快照递增，跨导航时 ensureDocCurrent 已把 lastGen 清零。
    if (opts.delta && ctx.lastTree && ctx.lastGen > 0 &&
        ctx.lastGen === ctx.gen - 1) {
      const changes = diffTree(ctx.lastTree, rawRoot);
      ctx.lastTree = JSON.parse(JSON.stringify(rawRoot));
      ctx.lastGen = ctx.gen;
      return { ...full, delta: true, baseGeneration: ctx.lastGen,
        changes, unchanged: countTreeNodes(rawRoot) - changes.filter(x => x.op !== "remove").length };
    }
    ctx.lastTree = JSON.parse(JSON.stringify(rawRoot));
    ctx.lastGen = ctx.gen;
    if (opts.compact) {
      const root = compressTree(rawRoot, opts);
      return { ...full, root, stats: snapshotStats(rawRoot, root) };
    }
    return full;
  },

  /** 取走并清除最近一次恢复记录（供分发层单独审计）。 */
  consumeRestore(contextId) {
    const ctx = gContexts.get(contextId);
    if (!ctx?.lastRestored) return null;
    const r = ctx.lastRestored;
    ctx.lastRestored = null;
    return r;
  },

  /**
   * 语义动作。a11y 原生动作优先（与辅助技术同路径），
   * 输入合成后备；拒绝时逐类留证（由分发层审计）。
   */
  act(contextId, op, params) {
    const ctx = mustGetContext(contextId);
    ensureDocCurrent(ctx);
    const win = ctx.win;
    const wu = win.windowUtils;
    switch (op) {
      case "click": {
        const acc = resolveRef(ctx, params.ref, params.restore === true);
        try {
          if (acc.numActions > 0) {
            acc.doAction(0);
            return { via: "a11y-doAction", action: acc.getActionName(0) };
          }
        } catch { /* 原生动作不可用 → 输入合成后备 */ }
        const [x, y, w, h] = acc.getBounds();
        const cx = x + w / 2, cy = y + h / 2;
        wu.sendMouseEvent("mousedown", cx, cy, 0, 1, 0);
        wu.sendMouseEvent("mouseup", cx, cy, 0, 1, 0);
        return { via: "windowUtils-mouse", x: cx, y: cy };
      }
      case "fill": {
        const acc = resolveRef(ctx, params.ref, params.restore === true);
        const value = String(params.value ?? "");
        if (value.length > 4096) {
          throw rpcError("E_INVALID", "fill value over 4096 chars");
        }
        let et;
        try {
          et = acc.QueryInterface(Ci.nsIAccessibleEditableText);
        } catch {
          throw rpcError("E_INVALID", "ref is not editable (no EditableText)");
        }
        et.setTextContents(value);
        return { via: "a11y-EditableText", length: value.length };
      }
      case "select": {
        // 生产路径：EditableText 直写（select 精细化 📌，见设计稿 §9 P2）
        const acc = resolveRef(ctx, params.ref, params.restore === true);
        const et = acc.QueryInterface(Ci.nsIAccessibleEditableText);
        et.setTextContents(String(params.value ?? ""));
        return { via: "a11y-EditableText" };
      }
      case "press": {
        // 键名 → DOM_VK 常量（KeyboardEvent webidl，页面窗口持有）
        const VK = {
          Enter: "DOM_VK_RETURN", Tab: "DOM_VK_TAB", Escape: "DOM_VK_ESCAPE",
          ArrowDown: "DOM_VK_DOWN", ArrowUp: "DOM_VK_UP",
          ArrowLeft: "DOM_VK_LEFT", ArrowRight: "DOM_VK_RIGHT",
          Backspace: "DOM_VK_BACK_SPACE", Delete: "DOM_VK_DELETE",
          Home: "DOM_VK_HOME", End: "DOM_VK_END",
          PageUp: "DOM_VK_PAGE_UP", PageDown: "DOM_VK_PAGE_DOWN",
        };
        const key = String(params.key ?? "");
        const vkName = VK[key];
        const keyCode = vkName ? win.KeyboardEvent[vkName] : 0;
        for (const type of ["keydown", "keypress", "keyup"]) {
          wu.sendKeyEvent(type, keyCode, 0, 0);
        }
        return { via: "windowUtils-key", key };
      }
      case "scroll": {
        const dy = Number(params.dy ?? 0);
        try {
          wu.sendMouseScrollEvent("scroll", 0, 0, 1, dy, 0);
          return { via: "windowUtils-mouseScroll", dy };
        } catch {
          win.scrollBy(0, dy);
          return { via: "window-scrollBy", dy };
        }
      }
      case "navigate": {
        const url = String(params.url ?? "");
        // 与用户地址栏同等协议面（agent 导航 = 用户代导航）
        if (!/^((https?|file|resource|about|data|moz-src):[^\s]+)$/.test(url)) {
          throw rpcError("E_INVALID", `navigate url invalid: ${url}`);
        }
        win.location.assign(url);
        // 文档替换在下次 snapshot 时经 ensureDocCurrent 感知并清 ref 表
        return { navigated: url };
      }
      default:
        throw rpcError("E_INVALID", `unknown op ${op}`);
    }
  },

  /**
   * 页面主体求值：Cu.Sandbox 以页面 principal 执行——agent 能力清单里
   * 显式授予 eval 才可达此路径（不进 chrome 上下文）。
   */
  eval(contextId, expression) {
    const ctx = mustGetContext(contextId);
    const sb = new Cu.Sandbox(ctx.win, {
      sandboxPrototype: ctx.win,
      wantXrays: false,
    });
    const value = Cu.evalInSandbox(expression, sb);
    // 结果需可 JSON 序列化；不可序列化结果以字符串化形式返回
    try {
      JSON.stringify(value);
      return value;
    } catch {
      return String(value);
    }
  },
});

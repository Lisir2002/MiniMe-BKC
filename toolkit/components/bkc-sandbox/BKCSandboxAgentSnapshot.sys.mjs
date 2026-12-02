// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAgentSnapshot — Agent 感知面的快照变换纯函数。
 *
 * 三个互不依赖的能力，全部是可单独测试的纯函数（不持有 Gecko 服务、
 * 不触碰 a11y 树），供 synthetic / dom 两个 context backend 复用：
 *
 *   compressTree(root, opts)  噪音折叠 + 文本上卷，产出紧凑快照
 *   diffTree(prev, curr)      增量快照（按 ref 的 add/update/remove）
 *   buildRecoveryIndex / recoverRef
 *                             结构签名恢复句柄：导航重建后把旧 ref
 *                             映射到新 ref；撞号或签名不唯一时宁可
 *                             返回 null（上层显式 E_STALE_REF，不猜）
 *
 * 设计红线（与 BKC-内核能力对标Chromium研究方向.md §R1 一致）：
 *   1. 交互节点永不折叠、永不丢弃——召回率必须 100%
 *   2. 恢复失败必须可见（返回 null），绝不静默错点
 *   3. 纯函数无状态——所有历史状态由调用方 backend 持有
 */

// 纯文本叶子：内容上卷到父节点 text 字段，节点本身不进快照。
const TEXT_ROLES = new Set([
  "text", "textleaf", "inlinetextbox", "statictext", "StaticText", "InlineTextBox",
]);

// 无语义容器：无 name / 无 value / 非交互时穿透，子节点上提父级。
const CONTAINER_ROLES = new Set([
  "generic", "none", "group", "section", "paragraph", "container", "block",
]);

// 交互角色：任何压缩级别下都保留。
const INTERACTIVE_ROLES = new Set([
  "button", "textbox", "searchbox", "link", "checkbox", "radio", "combobox",
  "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio",
  "tab", "slider", "spinbutton", "switch", "menu", "menubar", "toolbar",
  "treeitem", "row", "cell", "gridcell", "heading", "dialog", "alert",
]);

// 交互状态：即使 role 不在上表，带这些状态的节点也视为交互。
const INTERACTIVE_STATES = new Set([
  "focusable", "clickable", "editable", "selected", "checked", "expanded", "pressed",
]);

function isInteractive(node) {
  if (INTERACTIVE_ROLES.has(node.role)) return true;
  const states = node.states;
  if (!Array.isArray(states)) return false;
  return states.some(s => INTERACTIVE_STATES.has(s));
}

function hasIdentity(node) {
  return (typeof node.name === "string" && node.name.length > 0) ||
    (node.value !== undefined && node.value !== null && node.value !== "");
}

export function countNodes(root) {
  if (!root || typeof root !== "object") return 0;
  return 1 + (root.children ?? []).reduce((a, c) => a + countNodes(c), 0);
}

/**
 * 压缩快照树。
 *
 * @param {object} root 完整 ref 树（节点含 ref/role/name/value/states/bounds/children）
 * @param {object} opts
 *   @param {boolean} compact    [true] 开启噪音折叠与文本上卷
 *   @param {boolean} omitBounds [true] 省略 bounds（act 优先 a11y 动作，坐标仅后备）
 *   @param {boolean} omitEmptyStates [true] 省略空 states 数组
 *   @param {number}  maxDepth   [0] 非交互子树最大深度（0 = 不限），超出折叠为 collapsed 计数
 * @returns {object|null} 压缩后的树
 */
export function compressTree(root, opts = {}) {
  const {
    compact = true,
    omitBounds = true,
    omitEmptyStates = true,
    maxDepth = 0,
  } = opts;

  function walk(node, depth, isRoot) {
    if (!node || typeof node !== "object") return [];
    const role = String(node.role ?? "none");

    // 文本叶子：只把 name 作为文本片段上卷，不产生节点。
    if (TEXT_ROLES.has(role)) {
      return node.name ? [{ __text: String(node.name) }] : [];
    }

    const interactive = isInteractive(node);

    // 无语义容器穿透（根节点永不穿透，保证 ref 寻址基址存在）。
    if (compact && !isRoot && CONTAINER_ROLES.has(role) &&
        !hasIdentity(node) && !interactive) {
      return (node.children ?? []).flatMap(c => walk(c, depth, false));
    }

    // 深度折叠：非交互且超深时只保留计数，不再下钻。
    if (compact && maxDepth > 0 && depth >= maxDepth && !interactive) {
      const collapsed = countNodes(node);
      const out = { ref: node.ref, role };
      if (node.name) out.name = String(node.name);
      if (collapsed > 1) out.collapsed = collapsed;
      return [out];
    }

    const out = { ref: node.ref, role };
    if (node.name) out.name = String(node.name);
    if (node.value !== undefined && node.value !== null && node.value !== "") {
      out.value = String(node.value);
    }
    if (Array.isArray(node.states)) {
      if (node.states.length || !omitEmptyStates) out.states = node.states.slice();
    }
    if (!omitBounds && node.bounds) out.bounds = node.bounds;

    const texts = [];
    const kids = [];
    for (const child of node.children ?? []) {
      for (const item of walk(child, depth + 1, false)) {
        if (item.__text !== undefined) texts.push(item.__text);
        else kids.push(item);
      }
    }
    if (texts.length) out.text = texts.join(" ").trim();
    if (kids.length) out.children = kids;
    return [out];
  }

  const result = walk(root, 0, true);
  return result.length === 1 ? result[0] : (result[0] ?? null);
}

/**
 * 压缩统计。用 JSON 字节数作为 token 的代理指标（前后同度量，相对值有效）。
 */
export function snapshotStats(rawRoot, compactRoot) {
  const rawBytes = JSON.stringify(rawRoot ?? null).length;
  const compactBytes = JSON.stringify(compactRoot ?? null).length;
  return {
    rawNodes: countNodes(rawRoot),
    keptNodes: countNodes(compactRoot),
    rawBytes,
    compactBytes,
    savedRatio: rawBytes ? Number((1 - compactBytes / rawBytes).toFixed(4)) : 0,
  };
}

/** 按 ref 展平为浅节点（不含 children），供 diff 比较。 */
function flattenShallow(root) {
  const out = new Map();
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    const { children, ...shallow } = n;
    out.set(String(n.ref), shallow);
    for (const c of children ?? []) walk(c);
  })(root);
  return out;
}

/**
 * 增量快照：按 ref 比对两棵树，只返回变化节点。
 * @returns {Array<{ref, op: "add"|"update"|"remove", node?}>}
 */
export function diffTree(prevRoot, currRoot) {
  const prev = flattenShallow(prevRoot);
  const curr = flattenShallow(currRoot);
  const changes = [];
  for (const [ref, node] of curr) {
    if (!prev.has(ref)) {
      changes.push({ ref, op: "add", node });
    } else if (JSON.stringify(prev.get(ref)) !== JSON.stringify(node)) {
      changes.push({ ref, op: "update", node });
    }
  }
  for (const ref of prev.keys()) {
    if (!curr.has(ref)) changes.push({ ref, op: "remove" });
  }
  return changes;
}

/**
 * 建立恢复索引：以「祖先签名链 + role + accessible name」为结构签名，
 * 记录每个签名的 ref 文档序列表，以及 ref → 签名。
 * 不含 states / bounds（状态变化不应打断逻辑控件身份）。
 */
export function buildRecoveryIndex(root) {
  const bySignature = new Map();
  const byRef = new Map();
  (function walk(n, parentSig) {
    if (!n || typeof n !== "object") return;
    const role = String(n.role ?? "none");
    const name = typeof n.name === "string" ? n.name : "";
    const sig = parentSig + "/" + role + ":" + name;
    const ref = String(n.ref);
    byRef.set(ref, sig);
    if (!bySignature.has(sig)) bySignature.set(sig, []);
    bySignature.get(sig).push(ref);
    for (const c of n.children ?? []) walk(c, sig);
  })(root, "");
  return { bySignature, byRef };
}

/**
 * 把旧 ref 恢复到新树。
 *
 * @returns {string|null} 新 ref；签名不存在、同签名数量变化（撞号歧义）
 *   或序号越界时一律 null——上层必须显式 E_STALE_REF，不静默猜测。
 */
export function recoverRef(oldIndex, newIndex, oldRef) {
  const ref = String(oldRef);
  const sig = oldIndex?.byRef?.get(ref);
  if (!sig) return null;
  const oldList = oldIndex.bySignature.get(sig) ?? [];
  const newList = newIndex?.bySignature?.get(sig) ?? [];
  if (!oldList.length || !newList.length) return null;
  // 撞号消歧：同签名数量变化意味着结构已歧义，宁可拒绝也不猜。
  if (oldList.length !== newList.length) return null;
  const occ = oldList.indexOf(ref);
  if (occ < 0) return null;
  return newList[occ] ?? null;
}

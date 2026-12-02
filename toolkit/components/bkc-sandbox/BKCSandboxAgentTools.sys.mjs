// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAgentTools — Agent 工具注册表（P1：内容通道工具面 + WebMCP 双轨）。
 *
 * 纯逻辑模块（不持有 Gecko 服务），把两类工具统一到同一注册表，
 * 让它们走与 a11y 动作完全相同的 scope/capability/审计通道：
 *
 *   content.*  —— "沙箱+采集"工具面：读已裁决的内容事实（挂载点、
 *                 图像统计、视频帧）。handler 同步只读，绝不在 act 里
 *                 触发 guest 执行（保持 act 同步契约与沙箱隔离）。
 *   webmcp.*   —— 站点通过 navigator.modelContext 暴露的结构化工具：
 *                 优先于 a11y 快照-行动循环；调用失败显式 E_TOOL_FAILED，
 *                 由大脑回退 a11y（降级可见，不静默失败）。
 *
 * 设计红线（与 BKC-内核能力对标Chromium研究方向.md §R2/§R3 一致）：
 *   1. 内容能力默认不给（与 eval 同策略）——写入注册表不等于授予 capability
 *   2. WebMCP 工具按 context 绑定，scope 越界一律拒绝
 *   3. 工具失败可见：E_NO_TOOL / E_NO_CONTENT / E_TOOL_FAILED 全部透传审计
 */

/** 构造带 rpcCode 的工具错误（分发层原样透传给 client）。 */
export function toolError(code, message) {
  const e = new Error(message);
  e.rpcCode = code;
  return e;
}

/**
 * 创建工具注册表。
 * 工具 spec：{ name, capability, kind, description, inputSchema?, contexts?, handler }
 */
export function createAgentToolRegistry() {
  const tools = new Map();

  return {
    /** 注册工具（同名覆盖；登记不等于授权，capability 由令牌单独授予）。 */
    register(name, spec) {
      if (!name || typeof name !== "string") {
        throw new Error("BKC agent tools: tool name required");
      }
      if (!spec || typeof spec.handler !== "function") {
        throw new Error("BKC agent tools: handler required");
      }
      if (!spec.capability) {
        throw new Error("BKC agent tools: capability required");
      }
      tools.set(name, {
        name,
        capability: spec.capability,
        kind: spec.kind ?? "custom",
        description: String(spec.description ?? ""),
        inputSchema: spec.inputSchema ?? null,
        contexts: spec.contexts ?? null, // null = 全 context 可见
        handler: spec.handler,
      });
      return name;
    },

    unregister(name) {
      return tools.delete(name);
    },

    /** 移除某 context 的全部工具（导航/注销时调用，避免 stale 工具）。 */
    unregisterContext(contextId) {
      let n = 0;
      for (const [name, t] of [...tools]) {
        if (t.contexts?.includes(contextId)) { tools.delete(name); n++; }
      }
      return n;
    },

    /** 仅列描述（不含 handler），按调用方 capabilities 过滤——不泄露未授权工具。 */
    list(capabilities = [], contextId = null) {
      const caps = new Set(capabilities);
      const out = [];
      for (const t of tools.values()) {
        if (!caps.has(t.capability)) continue;
        if (t.contexts && contextId && !t.contexts.includes(contextId)) continue;
        out.push({
          name: t.name, capability: t.capability, kind: t.kind,
          description: t.description,
          ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}),
        });
      }
      return out;
    },

    get(name) {
      return tools.get(name) ?? null;
    },

    /** 调用工具。scope/capability 检查由分发层统一负责，这里只管执行与错误归一。 */
    invoke(name, args, context) {
      const t = tools.get(name);
      if (!t) throw toolError("E_NO_TOOL", `unknown tool ${name}`);
      if (t.contexts && !t.contexts.includes(context.context)) {
        throw toolError("E_SCOPE", `tool ${name} not available in context ${context.context}`);
      }
      try {
        return t.handler(args ?? {}, context);
      } catch (e) {
        if (e.rpcCode) throw e;
        throw toolError("E_TOOL_FAILED", String(e?.message ?? e).slice(0, 200));
      }
    },

    get size() {
      return tools.size;
    },
  };
}

// ---- 内容通道工具面（P1-A） ------------------------------------------------

/**
 * 内容事实容器：宿主在会话准备阶段写入"已裁决"结果，工具调用时同步只读。
 * 这样 act 保持同步契约，且 Agent 永远不会在动作路径上触发 guest 执行。
 */
export function createContentFacts() {
  const files = new Map();
  const images = new Map();
  const videos = new Map();
  return {
    setFile(path, value) { files.set(String(path), value); },
    setImage(source, value) { images.set(String(source), value); },
    setVideo(source, value) { videos.set(String(source), value); },
    providers: () => ({
      listMounts: () => [...new Set([...files.keys()].map(p => p.split("/")[0]))],
      readFile: path => files.get(path) ?? null,
      imageStats: source => images.get(source) ?? null,
      videoFrame: source => videos.get(source) ?? null,
    }),
  };
}

/**
 * 把"沙箱+采集"能力注册为 Agent 工具。
 *
 * @param {object} registry createAgentToolRegistry() 实例
 * @param {object} providers 由宿主注入的同步只读事实源：
 *   @param {function} [providers.listMounts] () => string[]
 *   @param {function} [providers.readFile]   (guestPath) => string|object|null
 *   @param {function} [providers.imageStats] (source) => object|null
 *   @param {function} [providers.videoFrame] (source) => object|null
 *
 * 注意：providers 只读"已裁决/已准备"的内容事实（由内容 broker 在会话
 * 准备阶段产出），不在工具调用时触发 guest 执行——保持 act 同步契约。
 */
export function installContentTools(registry, providers = {}) {
  const defs = [
    ["content.listMounts", "content.read", "列出当前会话沙箱内可用的文件挂载点", () =>
      providers.listMounts?.() ?? []],
    ["content.readFile", "content.read", "读取已裁决的沙箱文件内容（guestPath 需防穿越）", args => {
      const path = String(args.path ?? "");
      if (!path || path.includes("..") || path.startsWith("/")) {
        throw toolError("E_INVALID", `invalid guest path: ${path}`);
      }
      const value = providers.readFile?.(path);
      if (value === undefined || value === null) {
        throw toolError("E_NO_CONTENT", `no prepared content at ${path}`);
      }
      return value;
    }],
    ["content.imageStats", "content.image", "读取已准备的图像统计事实（RGBA/尺寸/判定）", args => {
      const source = String(args.source ?? "");
      const value = providers.imageStats?.(source);
      if (value === undefined || value === null) {
        throw toolError("E_NO_CONTENT", `no prepared image stats for ${source}`);
      }
      return value;
    }],
    ["content.videoFrame", "content.video", "读取已准备的视频帧感知事实", args => {
      const source = String(args.source ?? "");
      const value = providers.videoFrame?.(source);
      if (value === undefined || value === null) {
        throw toolError("E_NO_CONTENT", `no prepared video frame for ${source}`);
      }
      return value;
    }],
  ];
  for (const [name, capability, description, handler] of defs) {
    registry.register(name, { name, capability, description, kind: "content", handler });
  }
  return defs.map(d => d[0]);
}

// ---- WebMCP 双轨（P1-B） ---------------------------------------------------

/**
 * 将站点通过 navigator.modelContext 暴露的工具注册为 context-local Agent 工具。
 *
 * @param {object} registry 注册表
 * @param {string} contextId 绑定的 context（scope 隔离）
 * @param {Array<{name, description?, inputSchema?}>} descriptors 站点工具描述
 * @param {function} invoker (name, args) => result —— 站点工具实际调用入口
 * @returns {string[]} 注册的工具名
 */
export function installWebMcpTools(registry, contextId, descriptors, invoker) {
  const names = [];
  for (const d of descriptors ?? []) {
    const toolName = "webmcp." + String(d.name ?? "").replace(/[^a-zA-Z0-9_.-]/g, "_");
    if (!d.name) continue;
    registry.register(toolName, {
      capability: "webmcp",
      kind: "webmcp",
      description: String(d.description ?? `site tool: ${d.name}`),
      inputSchema: d.inputSchema ?? null,
      contexts: [contextId],
      handler: args => {
        let value;
        try {
          value = invoker(String(d.name), args);
        } catch (e) {
          // 站点工具失败必须可见：大脑据此回退 a11y 循环。
          throw toolError("E_TOOL_FAILED",
            `webmcp ${d.name} failed: ${String(e?.message ?? e).slice(0, 160)}`);
        }
        return value ?? { ok: true };
      },
    });
    names.push(toolName);
  }
  return names;
}

/**
 * 从页面 navigator.modelContext 防御性提取工具描述与调用入口。
 * WebMCP 仍在 origin trial/规范演进中，这里做能力探测而非硬编码版本；
 * 无任何可识别 API 时返回空数组（自然回退 a11y 轨）。
 */
export function probeWebMcpTools(win) {
  const mc = win?.navigator?.modelContext;
  if (!mc) return { descriptors: [], invoker: null, present: false };
  const raw = Array.isArray(mc.tools) ? mc.tools
    : Array.isArray(mc.registeredTools) ? mc.registeredTools
    : typeof mc.getTools === "function" ? mc.getTools()
    : [];
  const descriptors = (Array.isArray(raw) ? raw : [])
    .filter(t => t && typeof t.name === "string")
    .map(t => ({
      name: t.name,
      description: t.description ?? "",
      inputSchema: t.inputSchema ?? null,
    }));
  const invoker = (name, args) => {
    // 优先站点声明的 handler；其次 modelContext.invoke/execute 入口。
    const found = (Array.isArray(raw) ? raw : []).find(t => t?.name === name);
    if (found && typeof found.handler === "function") return found.handler(args);
    if (typeof mc.invoke === "function") return mc.invoke(name, args);
    if (typeof mc.execute === "function") return mc.execute(name, args);
    throw new Error(`no invoker for webmcp tool ${name}`);
  };
  return { descriptors, invoker, present: true };
}

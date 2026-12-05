// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxHost — BKC 内核内置沙箱的会话管理器。
 *
 * 定位：为"核外脚本"提供无感运行配置。脚本以 manifest 声明
 * （镜像、入口、出站白名单、资源上限），由本模块驱动 unkernel
 * wasm 内核一次性会话执行，返回 stdout/stderr/exitCode。
 *
 * 设计要点：
 *   - 一次性会话模型：wasm trap 会终结内核，因此每个任务是独立
 *     会话，trap 即丢弃重建，与采集器自纠错哲学一致
 *   - pref 门控：bkc.sandbox.enabled，默认 false 零开销待命
 *   - 网络全部经 BKCSandboxNet（白名单 + 审计），不走 Wisp 代理
 *   - profile 目录使用内存盘（无磁盘桥接，会话结束即丢弃）
 *
 * unkernel SDK 以 npm 包形式随 BKC 分发（GPL-2.0 内核 wasm 为独立
 * 文件，分发时需附源码指引；SDK 本体 MIT）。
 */

const SANDBOX_PREF_PREFIX = "bkc.sandbox.";

// vendored unkernel 产物（moz-src scheme，随内核分发；许可见 vendor/unkernel/BKC-VENDORED.md）
const SDK_URI = "moz-src:///toolkit/components/bkc-sandbox/vendor/unkernel/dist/web.mjs";
const SHIM_URI = "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxShim.sys.mjs";
const NET_URI = "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxNet.sys.mjs";
const CONTENT_URI =
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxContent.sys.mjs";
const AUDIO_URI =
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAudio.sys.mjs";

// SDK 模块缓存：importESModule 幂等，这里只为避免重复解析
let cached = { shim: false, sdk: null, net: null, content: null };

// ---------------------------------------------------------------------------
// JSPI 能力探针（"撞南墙"前置防线）
//
// unkernel 内核的同步语义完全建立在 JSPI（stack switching）之上。此前
// 教训：Node 22 无 JSPI 导致 unkernel 无法启动，靠诡异症状才定位到根因。
// 内核侧同理——不能只在 selfCheck 里摸 API 表面，必须做一次功能级
// suspend/resume 往返验证，失败时给出明确归因，而不是等 exec 深处
// wasm 实例化报错。
//
// 探针模块（手写最小 wasm 二进制，16 条指令级别）：
//   (import "m" "s" (func (result i32)))   —— Suspending 包装
//   (func (export "f") (result i32) call 0) —— promising 包装调用
// 宿主端注入 async () => 42，往返成功即视为 JSPI 端到端可用。
// ---------------------------------------------------------------------------

const JSPI_PROBE_WASM = new Uint8Array([
  // magic "\0asm" + version 1
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  // type section: 1 type "() -> i32"
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
  // import section: "m"."s" func type 0
  0x02, 0x07, 0x01, 0x01, 0x6d, 0x01, 0x73, 0x00, 0x00,
  // function section: 1 func type 0
  0x03, 0x02, 0x01, 0x00,
  // export section: "f" func 1
  0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x01,
  // code section: locals=0, call 0, end
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x10, 0x00, 0x0b,
]);

let jspiProbeCache = null;

/**
 * JSPI 功能级探针（结果缓存，进程内只探一次）。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.force] 忽略缓存强制重探
 * @returns {Promise<object>} { ok, surface, functional, detail, probedAt }
 *   - surface:    WebAssembly.Suspending/promising 是否存在
 *   - functional: suspend/resume 往返是否真的工作
 *   - detail:     失败时的归因文本（"后手"原则：失败必须有原因可读）
 */
export async function probeJspi({ force = false } = {}) {
  if (jspiProbeCache && !force) {
    return jspiProbeCache;
  }
  const surface =
    typeof WebAssembly?.Suspending === "function" &&
    typeof WebAssembly?.promising === "function";
  let functional = false;
  let detail = "";
  if (!surface) {
    detail =
      "WebAssembly.Suspending/promising 不存在于当前上下文（检查 " +
      "javascript.options.wasm_js_promise_integration 与 SpiderMonkey 构建开关 ENABLE_WASM_JSPI）";
  } else {
    try {
      const mod = new WebAssembly.Module(JSPI_PROBE_WASM);
      const inst = new WebAssembly.Instance(mod, {
        m: { s: new WebAssembly.Suspending(async () => 42) },
      });
      const call = WebAssembly.promising(inst.exports.f);
      const v = await call();
      if (v === 42) {
        functional = true;
        detail = "suspend/resume 往返验证通过";
      } else {
        detail = `suspend/resume 往返结果异常：期望 42 实得 ${v}`;
      }
    } catch (e) {
      detail = `${e.name}: ${e.message}`;
    }
  }
  jspiProbeCache = {
    ok: surface && functional,
    surface,
    functional,
    detail,
    probedAt: Date.now(),
  };
  return jspiProbeCache;
}

/**
 * 内存配额监视器。
 *
 * 设计前提（如实声明边界）：wasm linear memory 的增长边界在 SpiderMonkey
 * 引擎内部，宿主 JS 无法逐字节拦截。因此配额采取"进程 RSS 采样 + 超限
 * 击杀会话"的两层防线：
 *   1. 每秒采样本进程 resident 内存（nsIMemoryReporterManager）
 *   2. 超过 manifest.memoryLimitMB 时主动 vm.stop() 并以明确错误终结任务
 *
 * 采样器不可用的环境（如无 memory reporter 的嵌入式上下文）不假装强制：
 * 监视器会以 enforced=false 记入 diagnostics 并给出 hint——配额未生效
 * 必须可被看见，这是"后手"原则的另一半：不仅失败可归因，降级也可归因。
 */
class MemoryQuotaMonitor {
  #limitMB = 0;
  #intervalMs = 0;
  #timer = null;
  #reject = null;
  #peakMB = 0;
  #samples = 0;
  #enforced = false;
  #stopped = false;

  constructor(limitMB, { intervalMs = 1000 } = {}) {
    this.#limitMB = limitMB;
    this.#intervalMs = intervalMs;
  }

  /**
   * 启动监视。返回一个只在"超限"时 reject 的 promise（供会话 race）。
   */
  start() {
    return new Promise((_, reject) => {
      this.#reject = reject;
      const reporter = this.#getResidentMB();
      if (reporter === null) {
        // 采样器不可用：不做无声降级，直接标记未强制
        this.#enforced = false;
        this.#stopped = true;
        return;
      }
      this.#enforced = true;
      const tick = () => {
        if (this.#stopped) {
          return;
        }
        const mb = this.#getResidentMB();
        if (mb === null) {
          this.#stopped = true;
          return;
        }
        this.#samples++;
        if (mb > this.#peakMB) {
          this.#peakMB = mb;
        }
        if (mb > this.#limitMB) {
          this.#stopped = true;
          reject(
            new Error(
              `BKC sandbox: memory quota exceeded — resident ${mb.toFixed(0)}MB ` +
              `> limit ${this.#limitMB}MB（会话被宿主击杀，一次性模型）`
            )
          );
          return;
        }
        this.#timer = setTimeout(tick, this.#intervalMs);
      };
      this.#timer = setTimeout(tick, this.#intervalMs);
    });
  }

  #getResidentMB() {
    try {
      const mgr = Cc["@mozilla.org/memory-reporter-manager;1"].getService(
        Ci.nsIMemoryReporterManager
      );
      return mgr.residentFast / (1024 * 1024);
    } catch (e) {
      return null;
    }
  }

  stop() {
    this.#stopped = true;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  get status() {
    return {
      enforced: this.#enforced,
      limitMB: this.#limitMB,
      peakMB: this.#peakMB > 0 ? Math.round(this.#peakMB) : null,
      samples: this.#samples,
    };
  }
}

/**
 * chrome 环境默认 kernelFactory（生产形态）。
 *
 * 职责链：
 *   1. BKCSandboxShim  —— 先于 SDK 加载，补齐 backstage 全局的
 *      performance/定时器/微任务（xpcshell 及无 DOM 的特权上下文必需）
 *   2. unkernel web SDK（moz-src://）—— JSPI 在 BKC 构建中原生启用
 *      （ENABLE_WASM_JSPI=1 实测确认）
 *   3. net backend 由调用方注入（BKCSandboxNet.backend，白名单+审计）
 *
 * distro 取自 pref（http(s) URL，web 平台仅接受远程镜像）；
 * 未配置时启动无发行版基础系统（含 busybox 工具链）。
 *
 * @param {object} opts
 * @param {object} [opts.net] unkernel NetBackend（默认不接网络）
 * @param {object} [opts.content] 内容流中枢（文件 mount / shm 选项来源）
 * @param {object} task 规范化后的任务 manifest（仅读取 distro）
 */
export async function chromeKernelFactory({ net = null, task, content = null }) {
  if (!cached.shim) {
    // side-effect import：把 Web 全局 shim 装进系统 backstage
    ChromeUtils.importESModule(SHIM_URI);
    cached.shim = true;
  }
  if (!cached.sdk) {
    cached.sdk = ChromeUtils.importESModule(SDK_URI);
  }
  const distroPref = Services.prefs.getStringPref(
    `${SANDBOX_PREF_PREFIX}distro.${task.distro}`, ""
  );
  // 端口发布：backend 挂了桥接隧道时，与 backend 预组装成 NetStack
  // （NetStack 构造时在隧道上注入 tunnelInput 入口）。裸 backend 路径
  // 的实例化不接受 netTunnel，故必须在此组装——只依赖 SDK 公开导出。
  let netArg = net;
  if (net && net.bridgeTunnel) {
    netArg = new cached.sdk.NetStack({ backend: net, tunnel: net.bridgeTunnel });
  }
  const bootOpts = { ...(netArg ? { net: netArg } : {}) };
  // 加强流通道：文件 mount（MemoryFs 经 9p/vsock 服务进 guest）与
  // 图像通道 kwshm。由中枢在 prepare() 后产出。
  if (content) {
    const boot = content.getBootOptions();
    if (boot.mounts) {
      bootOpts.mounts = boot.mounts;
    }
    if (boot.shm) {
      bootOpts.shm = true;
    }
  }
  if (distroPref) {
    bootOpts.distro = distroPref; // http(s) 镜像 URL（SDK 会做 SHA-256 校验）
  }
  return cached.sdk.createKernel(bootOpts);
}

/**
 * 脚本任务 manifest 校验与规范化。
 * schema: { name, distro, entry: [bin, ...args], allowlist?, timeoutMs?,
 *           memoryLimitMB?, stdin? }
 *
 * stdin：可选，作为任务进程的标准输入（如传判定协议/数据段），
 * 上限 1MB——核外脚本应自带逻辑、数据经 stdin 供给，与 exec argv
 * 的长度边界解耦。
 *
 * memoryLimitMB：会话内存配额（进程 RSS 采样强制）。默认取 pref
 * bkc.sandbox.defaultMemoryLimitMB（256），硬上限取
 * bkc.sandbox.maxMemoryLimitMB（1024）——超出硬上限直接拒绝而非
 * 静默 clamp，manifest 声明的配额意图必须被如实对待。
 */
export function normalizeTaskManifest(raw) {
  if (!raw || typeof raw !== "object") {
    throw new Error("BKC sandbox: manifest must be an object");
  }
  const { name, distro = "alpine", entry, allowlist = [], timeoutMs = 120000 } = raw;
  if (!name || typeof name !== "string") {
    throw new Error("BKC sandbox: manifest.name is required");
  }
  if (!Array.isArray(entry) || !entry.every(s => typeof s === "string")) {
    throw new Error("BKC sandbox: manifest.entry must be [binary, ...args]");
  }
  if (!["alpine", "debian"].includes(distro)) {
    throw new Error(`BKC sandbox: unsupported distro ${distro}`);
  }
  if (typeof timeoutMs !== "number" || timeoutMs <= 0 || timeoutMs > 600000) {
    throw new Error("BKC sandbox: timeoutMs out of range (0, 600000]");
  }
  const stdin = raw.stdin ?? "";
  if (typeof stdin !== "string") {
    throw new Error("BKC sandbox: stdin must be a string");
  }
  if (stdin.length > 1024 * 1024) {
    throw new Error("BKC sandbox: stdin exceeds 1MB limit");
  }
  const defaultLimit = Services.prefs.getIntPref(
    `${SANDBOX_PREF_PREFIX}defaultMemoryLimitMB`, 256
  );
  const maxLimit = Services.prefs.getIntPref(
    `${SANDBOX_PREF_PREFIX}maxMemoryLimitMB`, 1024
  );
  const memoryLimitMB = raw.memoryLimitMB ?? defaultLimit;
  if (typeof memoryLimitMB !== "number" || memoryLimitMB <= 0) {
    throw new Error("BKC sandbox: memoryLimitMB must be a positive number");
  }
  if (memoryLimitMB > maxLimit) {
    throw new Error(
      `BKC sandbox: memoryLimitMB ${memoryLimitMB} exceeds hard cap ` +
      `${maxLimit}MB (pref bkc.sandbox.maxMemoryLimitMB)`
    );
  }
  // 会话级端口发布：默认拒绝（未声明 = 零监听）。device 只允许非特权
  // 回环端口；每会话上限 4 条；device 端口不得重复。
  let portForwards = raw.portForwards ?? [];
  if (!Array.isArray(portForwards)) {
    throw new Error("BKC sandbox: portForwards must be an array");
  }
  if (portForwards.length > 4) {
    throw new Error("BKC sandbox: portForwards exceeds 4 entries");
  }
  portForwards = portForwards.map(f => {
    const { device, guest } = f ?? {};
    if (!Number.isInteger(device) || device < 1024 || device > 65535) {
      throw new Error(
        "BKC sandbox: portForwards.device must be an integer in [1024, 65535]"
      );
    }
    if (!Number.isInteger(guest) || guest < 1 || guest > 65535) {
      throw new Error(
        "BKC sandbox: portForwards.guest must be an integer in [1, 65535]"
      );
    }
    return { device, guest };
  });
  if (new Set(portForwards.map(f => f.device)).size !== portForwards.length) {
    throw new Error("BKC sandbox: portForwards has duplicate device ports");
  }

  // 加强流通道：结构性
  // 校验在此 fail-fast；配额/来源裁决留给内容流中枢（拒绝留证）。
  const fileMounts = raw.fileMounts ?? [];
  if (!Array.isArray(fileMounts) || fileMounts.length > 4) {
    throw new Error("BKC sandbox: fileMounts must be an array of ≤4 entries");
  }
  const checkedMounts = fileMounts.map(fm => {
    const { guestPath, files, allowHosts = [] } = fm ?? {};
    if (
      typeof guestPath !== "string" ||
      !/^\/mnt\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(guestPath) ||
      guestPath.includes("..") || guestPath.endsWith("/")
    ) {
      throw new Error(
        "BKC sandbox: fileMounts.guestPath must be an absolute /mnt/… path"
      );
    }
    if (!Array.isArray(files) || files.length < 1 || files.length > 8) {
      throw new Error("BKC sandbox: fileMounts.files must have 1-8 entries");
    }
    if (!Array.isArray(allowHosts)) {
      throw new Error("BKC sandbox: allowHosts must be an array");
    }
    const checkedFiles = files.map(f => {
      const { name, bytes, url, sha256 } = f ?? {};
      if (typeof name !== "string" ||
          !/^[A-Za-z0-9._-]{1,128}$/.test(name) ||
          name === "." || name === "..") {
        throw new Error("BKC sandbox: file name must be a safe basename");
      }
      // 来源互斥：bytes（调用方直供）或 url（宿主下载，须 allowHosts）。
      // isView 而非 instanceof：manifest 可能来自其他 compartment（跨 realm）。
      const hasBytes = ArrayBuffer.isView(bytes) || typeof bytes === "string";
      const hasUrl = typeof url === "string" && /^https?:\/\//.test(url);
      if (hasBytes === hasUrl) {
        throw new Error(
          "BKC sandbox: file must have exactly one of bytes | url(http/https)"
        );
      }
      if (sha256 !== undefined && !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error("BKC sandbox: sha256 must be a 64-hex string");
      }
      return { name, ...(hasBytes ? { bytes } : { url }), sha256, allowHosts };
    });
    return { guestPath, files: checkedFiles };
  });
  // 同 guestPath 重复拒绝
  if (new Set(checkedMounts.map(m => m.guestPath)).size !== checkedMounts.length) {
    throw new Error("BKC sandbox: fileMounts has duplicate guestPath");
  }

  // 图像通道：单帧（一次性会话模型 = 一次 exec 一帧）。rgba 直供时
  // 长度必须与 w*h*4 一致；帧上限 4MB 硬编码。
  let imageJudge = null;
  if (raw.imageJudge != null) {
    const { source = "raw", width, height, rgba } = raw.imageJudge;
    if (
      typeof source !== "string" ||
      !Number.isInteger(width) || width < 1 || width > 4096 ||
      !Number.isInteger(height) || height < 1 || height > 4096
    ) {
      throw new Error(
        "BKC sandbox: imageJudge needs source(string) and width/height in [1,4096]"
      );
    }
    if (rgba !== undefined) {
      if (!ArrayBuffer.isView(rgba)) {
        throw new Error("BKC sandbox: imageJudge.rgba must be a Uint8Array");
      }
      if (rgba.length !== width * height * 4) {
        throw new Error(
          "BKC sandbox: imageJudge.rgba length must equal width*height*4"
        );
      }
    }
    imageJudge = { source, width, height, ...(rgba ? { rgba } : {}) };
  }

  // 音频通道族：audioJudge ≤4 路 / audioEvents ≤1 组 /
  // audioSamples ≤2 挂载。校验委托 BKCSandboxAudio.normalizeAudioSpecs
  // （配额上限与公式真源同模块）。
  const audioSpecs = ChromeUtils.importESModule(AUDIO_URI)
    .normalizeAudioSpecs(raw);

  return { name, distro, entry, allowlist, portForwards,
    fileMounts: checkedMounts, imageJudge, timeoutMs, memoryLimitMB, stdin,
    ...audioSpecs };
}

/**
 * 审计缓冲器：包装外部 audit 回调，为诊断归因保留证据。
 *
 * "后手"设计原则：安全默认（断网/白名单拒绝）绝不允许静默失败——
 * guest 侧看到的往往是误导性症状（如 "bad address"、"DNS transient
 * error"），而真实原因在宿主侧的裁决事件里。缓冲器保留最近事件与
 * 拒绝统计，任务结果失败时随 diagnostics 归因回吐。
 */
class AuditRecorder {
  #audit = null;
  #events = [];
  #denied = []; // { kind: "dns.denied"|"connect.denied", target }

  constructor(audit) {
    this.#audit = audit;
  }

  record(evt) {
    this.#events.push(evt);
    if (this.#events.length > 200) {
      this.#events.shift(); // 环形保留最近 200 条
    }
    if (evt.event === "dns.denied" || evt.event === "connect.denied") {
      this.#denied.push({ kind: evt.event, target: evt.host ?? evt.name ?? "?" });
      this.#audit?.(evt);
    } else {
      this.#audit?.(evt);
    }
  }

  get summary() {
    return {
      totalEvents: this.#events.length,
      deniedCount: this.#denied.length,
      deniedTargets: [...new Set(this.#denied.map(d => `${d.kind}:${d.target}`))].slice(0, 10),
      recent: this.#events.slice(-8),
    };
  }

  get events() {
    return this.#events;
  }
}

// guest 侧常见的"网络类失败"症状签名——用于归因提示
const NET_SYMPTOM_RE =
  /bad address|DNS|name resolution|Network is unreachable|network unreachable|Temporary failure|EAI_AGAIN|getaddrinfo|could not resolve|unable to resolve/i;

/**
 * 环境自检："撞南墙"之前先撞墙自检。任何一项异常都会在任务执行前
 * 暴露，而不是等到 exec 深处以诡异症状出现。
 *
 * jspi 为表面检查（API 存在性）；功能级往返验证请用 probeJspi()（异步）。
 *
 * @returns {object} { enabled, jspi, shimLoaded, sdkLoaded, netAvailable,
 *                     defaultMemoryLimitMB, maxMemoryLimitMB }
 */
export function selfCheck() {
  const checks = {
    enabled: Services.prefs.getBoolPref(`${SANDBOX_PREF_PREFIX}enabled`, false),
    jspi: typeof WebAssembly.Suspending === "function"
      && typeof WebAssembly.promising === "function",
    // rc20 修正：旧探针用 globalThis.performance?.now 判断 shim 是否加载，
    // 但那只是父进程 chrome 全局里有没有 performance API，与 BKC shim 无关，
    // 真机上恒为 false 造成「沙箱 shim 未启用」的假象。改为真实探测：
    // 实际 import shim 模块并确认其导出可用（失败即如实 false）。
    shimLoaded: (() => {
      if (cached.shim) {
        return true;
      }
      try {
        const shim = ChromeUtils.importESModule(SHIM_URI);
        cached.shim = true;
        return !!shim;
      } catch (e) {
        return false;
      }
    })(),
    sdkLoaded: cached.sdk !== null,
    netAvailable: cached.net !== null,
    defaultMemoryLimitMB: Services.prefs.getIntPref(
      `${SANDBOX_PREF_PREFIX}defaultMemoryLimitMB`, 256
    ),
    maxMemoryLimitMB: Services.prefs.getIntPref(
      `${SANDBOX_PREF_PREFIX}maxMemoryLimitMB`, 1024
    ),
  };
  checks.ok = checks.enabled && checks.jspi && checks.shimLoaded;
  return checks;
}

/**
 * 一次性会话驱动器。`kernelFactory` / `makeNet` 可注入
 * （测试环境用 unkernel node SDK + directBackend；不注入则走
 * chrome 默认实现 = moz-src SDK + 无网络）。本模块只关心
 * 会话生命周期与结果收敛。
 */
export class BKCSandboxSession {
  /**
   * @param {Function|null} [kernelFactory] async ({net, task}) => vm
   * @param {object} [opts]
   * @param {Function|null} [opts.makeNet] (manifest) => NetBackend | null
   * @param {Function|null} [opts.audit] 审计回调 (record) => void
   */
  constructor(kernelFactory = null, { makeNet = null, audit = null } = {}) {
    this.#kernelFactory = kernelFactory;
    this.#makeNet = makeNet;
    this.#recorder = new AuditRecorder(audit);
  }

  #kernelFactory = null;
  #makeNet = null;
  #recorder = null;

  /**
   * 执行一个任务：启动内核 -> exec -> 收集结果 -> 停机。
   * trap/超时统一归一为 { exitCode: -1, stderr: reason }。
   * 返回结果永远附带 `diagnostics`（后手原则：失败可归因，
   * 成功也可留证），字段见 #buildDiagnostics。
   */
  async run(manifestRaw) {
    const manifest = normalizeTaskManifest(manifestRaw);
    if (!Services.prefs.getBoolPref(`${SANDBOX_PREF_PREFIX}enabled`, false)) {
      throw new Error("BKC sandbox: disabled by pref bkc.sandbox.enabled");
    }
    this.#recorder.record({ event: "task.start", name: manifest.name });

    // 能力探针门：JSPI 不可用则根本不该启动内核（前端防线，
    // 归因直达根因而非 exec 深处的 wasm 报错）。探针进程内缓存。
    const jspi = await probeJspi();
    if (!jspi.ok) {
      this.#recorder.record({
        event: "task.refused", name: manifest.name,
        reason: `JSPI probe failed: ${jspi.detail}`,
      });
      const refused = {
        name: manifest.name,
        exitCode: -1,
        stdout: "",
        stderr: "BKC sandbox: JSPI unavailable — " + jspi.detail,
        durationMs: 0,
        refused: true,
      };
      refused.diagnostics = this.#buildDiagnostics(manifest, null, refused, jspi, null);
      return refused;
    }

    const startedAt = Date.now();
    let net = null;
    let vm = null;
    let monitor = null;
    let timeoutId = null;
    let dnsChannelPromise = null;
    let content = null;
    try {
      // net 按会话构建：allowlist 是 manifest 级策略，会话结束即销毁全部连接。
      // auditTap：网络层裁决事件（dns/connect 拒绝）也进诊断证据链。
      net = this.#makeNet?.(manifest, evt => this.#recorder.record(evt)) ?? null;
      // 内容流中枢（加强流通道）：文件 mount / 图像帧 / 音频通道族 /
      // 计量审计。prepare 在内核启动前完成下载与配额裁决（拒绝留证）。
      if (manifest.fileMounts.length || manifest.imageJudge ||
          manifest.audioJudge?.length || manifest.audioEvents ||
          manifest.audioSamples?.length) {
        if (!cached.content) {
          cached.content = ChromeUtils.importESModule(CONTENT_URI);
        }
        content = cached.content.createContentBroker({
          manifest,
          audit: evt => this.#recorder.record(evt),
        });
        await content.prepare();
      }
      // DNS 通道诊断（进程内缓存，与内核启动并行，不阻塞主链路）：
      // 判定 L1 宿主通道可用性，进 diagnostics.dns（降级必须可见）。
      dnsChannelPromise =
        net && typeof net.probeDns === "function" ? net.probeDns() : null;
      const factory = this.#kernelFactory ?? chromeKernelFactory;
      vm = await factory({ net, task: manifest, content });

      // 图像通道注入：帧写 /dev/shm/bkc-img，exec 前
      // 完成。失败即抛（一次性会话归一为 task.failed，审计留证）。
      if (content && manifest.imageJudge) {
        await content.injectImageFrames(vm);
      }

      // 音频通道族注入：PCM 环/事件环写 /dev/shm，
      // exec 前完成。失败即抛（一次性会话归一为 task.failed，留证）。
      if (content && (manifest.audioJudge?.length || manifest.audioEvents ||
          manifest.audioSamples?.length)) {
        await content.injectAudio(vm);
      }

      // 内存配额监视：默认开启（enforced 与否都会如实进 diagnostics）。
      monitor = new MemoryQuotaMonitor(manifest.memoryLimitMB);
      const quotaPromise = monitor.start();

      // 超时与配额统一进 race：任一守卫触发即终结本次会话。
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`task timeout after ${manifest.timeoutMs}ms`)),
          manifest.timeoutMs
        );
      });
      const result = await Promise.race([vm.exec(
        manifest.entry[0],
        manifest.entry.slice(1),
        manifest.stdin ? { input: manifest.stdin } : undefined
      ), timeoutPromise, quotaPromise]);      const record = {
        name: manifest.name,
        exitCode: result.exitCode ?? result.code ?? -1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        durationMs: Date.now() - startedAt,
      };
      this.#recorder.record({ event: "task.done", name: manifest.name, exitCode: record.exitCode });
      record.diagnostics = this.#buildDiagnostics(
        manifest, net, record, jspi, monitor?.status ?? null,
        await this.#collectDnsChannel(dnsChannelPromise), content
      );
      return record;
    } catch (e) {
      // wasm trap / 超时 / 内存超限 / 启动失败：一次性会话，直接归一为失败结果
      this.#recorder.record({
        event: "task.failed", name: manifest.name,
        reason: String(e.message ?? e),
      });
      const failed = {
        name: manifest.name,
        exitCode: -1,
        stdout: "",
        stderr: String(e.message ?? e),
        durationMs: Date.now() - startedAt,
        trapped: !/timeout after|memory quota/.test(String(e.message ?? e)),
      };
      failed.diagnostics = this.#buildDiagnostics(
        manifest, net, failed, jspi, monitor?.status ?? null,
        await this.#collectDnsChannel(dnsChannelPromise), content
      );
      return failed;
    }     finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      monitor?.stop();
      // 端口生命周期保证（先于内核停机）：任务正常结束/trap/超时/配额
      // 击杀/启动失败，设备监听端口一律随会话释放——"标签被杀端口跟着
      // 死"的宿主侧实现。close() 幂等。
      try { net?.close?.(); } catch { /* bridge may be gone */ }
      try { vm?.stop?.(); } catch { /* session may already be dead */ }
    }
  }

  /**
   * DNS 通道诊断采集：探针自身异常不阻塞结果收敛（返回 null 降级为
   * "诊断不可得"，与诊断不可得≠功能不可用的原则一致）。
   */
  async #collectDnsChannel(dnsChannelPromise) {
    if (!dnsChannelPromise) {
      return null;
    }
    try {
      return await dnsChannelPromise;
    } catch (e) {
      return { primary: "probe-failed", detail: String(e?.message ?? e) };
    }
  }

  /**
   * 诊断归因（后手层核心）：
   *   - capability：JSPI 能力探针结果（内核能否启动的根因层）
   *   - memory：配额执行事实（limit/enforced/peak —— 未强制必须可见）
   *   - dns：DNS 解析通道事实（L1 宿主通道可用性，降级必须可见）
   *   - netAttached / allowlist：网络拓扑事实
   *   - audit：拒绝统计与最近事件（含宿主侧裁决证据）
   *   - hint：症状 -> 根因 的归因提示（网络/内存/能力三类覆盖）
   */
  #buildDiagnostics(manifest, net, record, jspi = null, memory = null, dnsChannel = null, content = null) {
    const diag = {
      capability: jspi
        ? { jspi: jspi.ok, detail: jspi.detail }
        : null,
      memory,
      dns: dnsChannel,
      content: content?.diagnostics ?? null,
      ports: typeof net?.ports === "function" ? net.ports() : null,
      netAttached: net !== null,
      allowlist: manifest.allowlist,
      audit: this.#recorder.summary,
      hints: [],
    };
    if (!record) {
      return diag;
    }
    const stderr = record.stderr || "";
    const looksNet = NET_SYMPTOM_RE.test(stderr);
    if (looksNet && !diag.netAttached) {
      diag.hints.push(
        "任务出现网络类错误，但本会话未接网络后端（manifest.allowlist 为空）。" +
        "这是安全默认而非网络故障：如需出站，请在 allowlist 声明域名后重试。"
      );
    }
    if (looksNet && diag.netAttached && diag.audit.deniedCount > 0) {
      diag.hints.push(
        "任务出现网络类错误，宿主侧白名单拒绝了 " + diag.audit.deniedCount +
        " 次请求（" + diag.audit.deniedTargets.join(", ") + "）。" +
        "guest 报 'bad address/DNS error' 通常就是被拒的表现，将目标域名加入 allowlist 即可。"
      );
    }
    if (looksNet && diag.dns && diag.dns.primary !== "ok") {
      diag.hints.push(
        "任务出现网络类错误，且本会话 DNS 未走 L1 宿主通道（primary=" +
        diag.dns.primary + "：" + diag.dns.detail + "）。本构建 dev 环境" +
        "平台解析器 record wrapper 缺陷所致，解析走降级探针（审计 dns.degraded），" +
        "属已知降级而非静默；生产构建 L1（getaddrinfo/TRR）自动恢复。"
      );
    }
    if (record.refused && diag.capability && !diag.capability.jspi) {
      diag.hints.push(
        "任务在启动前被能力探针拒绝：" + diag.capability.detail +
        "。JSPI 是 unkernel 的硬依赖，修复内核构建（ENABLE_WASM_JSPI）或 pref " +
        "javascript.options.wasm_js_promise_integration 后重试。"
      );
    }
    if (/memory quota exceeded/.test(stderr)) {
      diag.hints.push(
        "会话因内存配额被宿主击杀（峰值 " + (diag.memory?.peakMB ?? "?") +
        "MB / 上限 " + manifest.memoryLimitMB + "MB）。这是防御性中止而非内核故障：" +
        "如属误判可调高 manifest.memoryLimitMB（硬上限见 pref bkc.sandbox.maxMemoryLimitMB）。"
      );
    }
    if (diag.memory && !diag.memory.enforced) {
      diag.hints.push(
        "内存配额监视器在本环境不可用（无 memory reporter），配额未被强制执行。" +
        "此为能力降级而非静默放行，请知悉该会话的内存边界事实上是引擎默认值。"
      );
    }
    if (record.trapped) {
      diag.hints.push(
        "wasm trap 终结了会话（一次性模型，属预期）。trap 前的宿主侧审计见 audit.recent。"
      );
    }
    return diag;
  }
}

/**
 * chrome 默认组装：BKCSandboxNet（Gecko socket + DNS 门控 + 白名单 + 审计）
 * + chromeKernelFactory（moz-src SDK + JSPI）。这是生产形态的标准入口。
 *
 * @param {object} [opts]
 * @param {Function} [opts.audit] 审计回调，全部出站意图与任务事件都经此上报
 */
export function createBKCSandboxSession({ audit = null } = {}) {
  if (!cached.net) {
    cached.net = ChromeUtils.importESModule(NET_URI);
  }
  return new BKCSandboxSession(null, {
    // auditTap：宿主侧裁决事件（含白名单拒绝）回灌会话诊断记录器。
    // 网络后端挂载条件：出站白名单或端口发布任一声明（默认拒绝）。
    makeNet: (manifest, auditTap) =>
      manifest.allowlist.length || manifest.portForwards.length
        ? cached.net.BKCSandboxNet.backend({
            allowlist: manifest.allowlist,
            audit: auditTap,
            portForwards: manifest.portForwards,
          })
        : null, // 未声明 allowlist 与 portForwards 的任务不接网络
    audit,
  });
}

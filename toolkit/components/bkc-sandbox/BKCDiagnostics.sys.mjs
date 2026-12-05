/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKCDiagnostics — BKC 内核能力的运行时自检与状态桥。
 *
 * 运行在 GeckoView 父进程的 chrome 特权上下文，由 GeckoViewStartup 初始化。
 * 职责：
 *   1. 注册 BKC 采集器 JSWindowActor（直链/广告净化/虚拟列表/DOM 事件），
 *      使这些能力在 Android 浏览时真正随页面注册运行（此前仅在桌面
 *      DesktopActorRegistry 注册，GeckoView 启动不加载 → 从未生效）。
 *   2. 提供 selfCheck()：探测 JSPI / wasm 模块 / 各门控 pref，把结果写进
 *      bkc.diag.* pref，App 通过 GeckoPreferenceController.getGeckoPref 读回，
 *      这就是“真机可验证网页是否用上能力”的数据源。
 *   3. 监听 bkc.diag.trigger pref：App 诊断页写 true 触发重新自检。
 *
 * 全部操作 try/catch 包裹，任何失败都写入 bkc.diag.error，绝不影响内核启动。
 */

const DIAG_PREFIX = "bkc.diag.";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ActorManagerParent: "resource://gre/modules/ActorManagerParent.sys.mjs",
  BKCAdShieldParent:
    "moz-src:///toolkit/components/bkc-collector/content/BKCAdShieldParent.sys.mjs",
  BKCDirectLinkParent:
    "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLinkParent.sys.mjs",
  BKCVirtualListParent:
    "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListParent.sys.mjs",
  BKCDOMEventParent:
    "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventParent.sys.mjs",
});

// 搜索引擎结果页 host 列表（与 App 侧 SearchEngines.isSearchResultsPage 对齐）。
const SEARCH_HOSTS = [
  "baidu.com", "baidu.cn", "bing.com", "cn.bing.com", "sogou.com",
  "so.com", "360.cn", "haosou.com", "google.com", "google.com.hk", "douyin.com",
];
const SEARCH_PATH_HINT = /\/s\b|\/search\b|\/web\b/i;
let lastScanTs = 0;
const SCAN_THROTTLE_MS = 1500;

// 与 DesktopActorRegistry 中 BKC 段一致的 actor 定义，迁到 GeckoView。
const BKC_WINDOW_ACTORS = {
  BKCVirtualList: {
    parent: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListParent.sys.mjs",
    },
    child: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualListChild.sys.mjs",
    },
    includeChrome: true,
    allFrames: true,
    remoteTypes: ["web", "privilegedabout", "extension"],
    enablePreference: "bkc.collector.dom.enabled",
  },
  BKCDOMEvent: {
    parent: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventParent.sys.mjs",
    },
    child: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEventChild.sys.mjs",
      events: { click: {}, submit: {}, change: {}, input: {} },
    },
    includeChrome: true,
    allFrames: true,
    remoteTypes: ["web", "privilegedabout", "extension"],
    enablePreference: "bkc.collector.dom.enabled",
  },
  BKCDirectLink: {
    parent: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLinkParent.sys.mjs",
    },
    child: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLinkChild.sys.mjs",
    },
    includeChrome: true,
    allFrames: true,
    remoteTypes: ["web", "privilegedabout", "extension"],
    enablePreference: "bkc.collector.dom.enabled",
  },
  BKCAdShield: {
    parent: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCAdShieldParent.sys.mjs",
    },
    child: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCAdShieldChild.sys.mjs",
    },
    includeChrome: true,
    allFrames: true,
    remoteTypes: ["web", "privilegedabout", "extension"],
    enablePreference: "bkc.collector.adShield.enabled",
  },
};

/** 采集事件计数（由 actor parent 经 noteActorEvent 累加，写进 pref 供 App 读）。 */
const eventCounts = {
  virtualList: 0,
  domEvent: 0,
  directLink: 0,
  adShield: 0,
};

function setStr(name, value) {
  try {
    Services.prefs.setCharPref(DIAG_PREFIX + name, String(value));
  } catch (e) {
    dump(`[BKC-DIAG] setPref ${name} failed: ${e}\n`);
  }
}

function setBool(name, value) {
  try {
    Services.prefs.setBoolPref(DIAG_PREFIX + name, !!value);
  } catch (e) {
    dump(`[BKC-DIAG] setPref ${name} failed: ${e}\n`);
  }
}

function getBool(pref, def = false) {
  try {
    return Services.prefs.getBoolPref(pref, def);
  } catch (e) {
    return def;
  }
}

/**
 * 能力自检：不做需要发行版镜像的完整 exec，只探测“能力是否就绪”。
 * 结果写入 bkc.diag.* pref，App 侧读回展示。
 */
export async function runSelfCheck() {
  const started = Date.now();
  const result = {
    phase: "starting",
    jspi: false,
    wasmModule: false,
    shim: false,
    sandboxEnabled: false,
    fileChannel: false,
    agent: false,
    collectorDom: false,
    collectorAdShield: false,
    collectorDirectLinks: false,
    actorRegistered: false,
    distroConfigured: false,
    elapsedMs: 0,
    error: "",
  };
  setStr("phase", "running");
  try {
    const host = ChromeUtils.importESModule(
      "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs"
    );

    // 1) 内核 selfCheck（JSPI + shim + sdk 表面探测）
    let check;
    try {
      check = host.selfCheck();
      result.jspi = !!check.jspi;
      result.shim = !!check.shimLoaded;
      result.sandboxEnabled = !!check.enabled;
    } catch (e) {
      result.error += ` selfCheck:${e.message}`;
    }

    // 2) JSPI 功能级探针（比表面探测更可靠）
    try {
      const probe = await host.probeJspi({ force: true });
      if (probe && (probe.ok || probe.jspi)) result.jspi = true;
    } catch (e) {
      result.error += ` probeJspi:${e.message}`;
    }

    // 3) wasm 模块可加载性：通过 NetUtil 读 moz-src 通道，校验 \0asm magic + 大小，
    //    不实例化（实例化需发行版镜像），足以证明“wasm 资产已随内核编入且可读”。
    try {
      const { NetUtil } = ChromeUtils.importESModule(
        "resource://gre/modules/NetUtil.sys.mjs"
      );
      const uri = Services.io.newURI(
        "moz-src:///toolkit/components/bkc-sandbox/vendor/unkernel/dist/unkernel.wasm"
      );
      const channel = NetUtil.newChannel({
        uri,
        loadUsingSystemPrincipal: true,
      });
      const stream = channel.open();
      let byteLength = 0;
      try {
        byteLength = stream.available();
      } catch (e) {}
      const magic = NetUtil.readInputStreamToString(stream, 4);
      stream.close();
      result.wasmModule =
        byteLength > 1000000 &&
        magic === "\x00asm";
      setStr("wasmBytes", byteLength);
    } catch (e) {
      result.error += ` wasmRead:${e.message}`;
    }

    // 4) 门控 pref 读回
    result.fileChannel = getBool("bkc.sandbox.content.fileChannel.enabled");
    result.agent = getBool("bkc.sandbox.agent.enabled");
    result.collectorDom = getBool("bkc.collector.dom.enabled");
    result.collectorAdShield = getBool("bkc.collector.adShield.enabled");
    result.collectorDirectLinks = getBool("bkc.collector.directLinks.enabled");
    try {
      result.distroConfigured = !!Services.prefs.getCharPref(
        "bkc.sandbox.distro.alpine", ""
      ) || !!Services.prefs.getCharPref("bkc.sandbox.distro.debian", "");
    } catch (e) {
      result.distroConfigured = false;
    }

    // 5) actor 注册标记
    result.actorRegistered = getBool(DIAG_PREFIX + "actorRegistered");

    result.elapsedMs = Date.now() - started;
    result.phase = "done";

    // 写回 pref 供 App 读取
    setBool("jspi", result.jspi);
    setBool("wasmModule", result.wasmModule);
    setBool("shim", result.shim);
    setBool("sandboxEnabled", result.sandboxEnabled);
    setBool("fileChannel", result.fileChannel);
    setBool("agent", result.agent);
    setBool("collectorDom", result.collectorDom);
    setBool("collectorAdShield", result.collectorAdShield);
    setBool("collectorDirectLinks", result.collectorDirectLinks);
    setBool("actorRegistered", result.actorRegistered);
    setBool("distroConfigured", result.distroConfigured);
    setStr("elapsedMs", result.elapsedMs);
    setStr("error", result.error.trim());
    setStr("phase", "done");
    setStr("ts", Date.now());

    const summary =
      `[BKC-DIAG] selfCheck done | jspi=${result.jspi} wasm=${result.wasmModule} ` +
      `shim=${result.shim} sandbox=${result.sandboxEnabled} fileChannel=${result.fileChannel} ` +
      `actor=${result.actorRegistered} collectorDom=${result.collectorDom} ` +
      `adShield=${result.collectorAdShield} distro=${result.distroConfigured} ` +
      `elapsed=${result.elapsedMs}ms error=${result.error.trim() || "none"}`;
    dump(summary + "\n");
    Services.console.logStringMessage(summary);
  } catch (e) {
    setStr("phase", "error");
    setStr("error", String(e && e.message ? e.message : e));
    dump(`[BKC-DIAG] selfCheck FAILED: ${e}\n`);
  }
  return result;
}

/**
 * 由采集 actor 的 parent 侧调用，累计“能力被网页真正触发”的次数。
 * App 诊断页读 bkc.diag.events.* 即可判断“网页是否用上能力”。
 */
export function noteActorEvent(kind) {
  if (!(kind in eventCounts)) return;
  eventCounts[kind] += 1;
  setStr("events." + kind, eventCounts[kind]);
  setStr("events.total", Object.values(eventCounts).reduce((a, b) => a + b, 0));
}

/**
 * 页面首屏完成后由 ContentDelegateParent 调用。
 * 这是“网页真正用到内核能力”的触发点：只在搜索引擎结果页、带节流地
 * 调用直链还原/广告净化/虚拟列表展开，并把每次调用计入 bkc.diag.events.*，
 * App 诊断页读这些计数即可判断能力是否真的在网页上运行。
 */
export function onPageReady(browsingContext) {
  try {
    if (!getBool("bkc.collector.dom.enabled") &&
        !getBool("bkc.collector.adShield.enabled")) {
      return; // 采集能力未启用，零开销
    }
    const bc = browsingContext || Services.wm
      .getMostRecentWindow("navigator:geckoview")?.browsingContext;
    const uri = bc?.currentURI?.spec || "";
    if (!uri.startsWith("http")) return;

    let host = "";
    try {
      host = new URL(uri).hostname;
    } catch (e) {
      host = uri.replace(/^https?:\/\//, "").split("/")[0];
    }
    const isSearchEngine = SEARCH_HOSTS.some(h => host === h || host.endsWith("." + h));
    if (!isSearchEngine || !SEARCH_PATH_HINT.test(uri)) return;

    const now = Date.now();
    if (now - lastScanTs < SCAN_THROTTLE_MS) return;
    lastScanTs = now;

    dump(`[BKC-DIAG] onPageReady: ${uri.slice(0, 120)}\n`);

    // 直链还原：结果页 DOM 只读提取真实落地链接。
    if (getBool("bkc.collector.directLinks.enabled")) {
      try {
        const r = lazy.BKCDirectLinkParent.extract(bc, { limit: 60 });
        Promise.resolve(r).then(
          res => { if (res && res.count > 0) noteActorEvent("directLink"); },
          () => {}
        );
      } catch (e) {}
    }

    // 广告净化：对结果页错位内容做语境判定。
    if (getBool("bkc.collector.adShield.enabled")) {
      try {
        const r = lazy.BKCAdShieldParent.scan(bc, { limit: 60, mode: "kill" });
        Promise.resolve(r).then(
          res => { if (res && res.ok) noteActorEvent("adShield"); },
          () => {}
        );
      } catch (e) {}
    }

    // 虚拟列表识别展开 + DOM 事件骨架收集启动。
    if (getBool("bkc.collector.dom.enabled")) {
      try {
        const r = lazy.BKCVirtualListParent.collect(bc, { limit: 30 });
        Promise.resolve(r).then(
          res => { if (res && (res.count > 0 || res.result > 0)) noteActorEvent("virtualList"); },
          () => {}
        );
      } catch (e) {}
      try {
        Promise.resolve(lazy.BKCDOMEventParent.start(bc)).then(
          () => noteActorEvent("domEvent"),
          () => {}
        );
      } catch (e) {}
    }
  } catch (e) {
    dump(`[BKC-DIAG] onPageReady error: ${e}\n`);
  }
}

/**
 * 初始化：注册 actor + 首次自检 + 监听 trigger pref。
 *
 * 关键健壮性原则（rc14 修复）：三步必须各自独立 try/catch。
 * 旧实现把三步塞进同一个 try，任一步抛错（典型：同名 actor 重复注册，
 * 桌面端 DesktopActorRegistry 已注册过 BKC actor）都会让后面的自检与
 * pref 写入被整体跳过——现象是诊断页所有 bkc.diag.* 全为“未知/—”。
 * 现在即使 actor 注册失败，自检与 trigger 监听仍照常执行。
 */
export function init() {
  setBool("initCalled", true);
  setStr("diagVersion", "rc15");
  setStr("phase", "init");

  // 1) actor 注册：独立 try。重复注册错误视为“已注册”（能力其实在用）。
  try {
    if (Services.appinfo.processType === Services.appinfo.PROCESS_TYPE_DEFAULT) {
      lazy.ActorManagerParent.addJSWindowActors(BKC_WINDOW_ACTORS);
      dump("[BKC-DIAG] BKC collector actors registered\n");
    }
    setBool("actorRegistered", true);
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    // 重复注册（already registered / duplicate）说明 actor 已在别处生效。
    const already = /already|duplicate|exist/i.test(msg);
    setBool("actorRegistered", already);
    setStr("actorRegisterError", msg);
    dump(`[BKC-DIAG] actor register issue: ${msg}\n`);
  }

  // 2) trigger pref 监听：独立 try，失败写入专门字段便于 App 侧呈现。
  try {
    Services.prefs.addObserver(DIAG_PREFIX + "trigger", {
      observe(subject, topic, prefName) {
        if (prefName !== DIAG_PREFIX + "trigger") {
          return;
        }
        // 只在被置为 true 时执行，避免复位 false 时再次触发造成重复自检。
        let triggered = false;
        try {
          triggered = Services.prefs.getBoolPref(DIAG_PREFIX + "trigger", false);
        } catch (e) {}
        if (!triggered) {
          return;
        }
        try {
          Services.prefs.setBoolPref(DIAG_PREFIX + "trigger", false);
        } catch (e) {}
        runSelfCheck();
      },
    });
    setBool("observerReady", true);
    setStr("phase", "observer-ready");
  } catch (e) {
    setStr("observerError", String(e && e.message ? e.message : e));
    dump(`[BKC-DIAG] trigger observer FAILED: ${e}\n`);
  }

  // 3) 首次自检：直接触发一次（async，不阻塞启动），并保留 idleDispatch 兜底。
  try {
    runSelfCheck();
  } catch (e) {
    setStr("error", "selfCheck-call: " + (e && e.message ? e.message : e));
  }
  try {
    Services.tm.idleDispatchToMainThread(() => {
      runSelfCheck();
    });
  } catch (e) {
    dump(`[BKC-DIAG] idleDispatch FAILED: ${e}\n`);
  }
  dump("[BKC-DIAG] init done\n");
}

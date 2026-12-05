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
  BKCResourceProbeParent:
    "moz-src:///toolkit/components/bkc-collector/content/BKCResourceProbeParent.sys.mjs",
});

// 搜索引擎结果页 host 列表（与 App 侧 SearchEngines.isSearchResultsPage 对齐）。
const SEARCH_HOSTS = [
  "baidu.com", "baidu.cn", "bing.com", "cn.bing.com", "sogou.com",
  "so.com", "360.cn", "haosou.com", "google.com", "google.com.hk", "douyin.com",
];
const SEARCH_PATH_HINT = /\/s\b|\/search\b|\/web\b/i;
let lastScanTs = 0;
const SCAN_THROTTLE_MS = 1500;
/** child 自触发统计的独立节流（与 onPageReady 互不影响）。 */
let lastProbeTs = 0;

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
  // 资源探测：统计页面上的视频/音频/图片/文件，以及搜索结果列表。
  // 不设 enablePreference —— 该能力是纯只读观测，需始终可用；
  // 门控在 child 侧按 bkc.collector.media.enabled 判定（默认 true）。
  BKCResourceProbe: {
    parent: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCResourceProbeParent.sys.mjs",
    },
    child: {
      esModuleURI:
        "moz-src:///toolkit/components/bkc-collector/content/BKCResourceProbeChild.sys.mjs",
      // 自触发事件：不依赖 GeckoView:FirstContentfulPaint（rc17 证明该链
      // 可能断裂）。child 在每个顶层文档载入完成后自动统计并回传 parent。
      events: {
        DOMContentLoaded: { mozSystemGroup: true },
        pageshow: { mozSystemGroup: true },
      },
    },
    includeChrome: true,
    allFrames: false,
    remoteTypes: ["web", "privilegedabout", "extension"],
  },
};

/** 采集事件计数（由 actor parent 经 noteActorEvent 累加，写进 pref 供 App 读）。 */
const eventCounts = {
  virtualList: 0,
  domEvent: 0,
  directLink: 0,
  adShield: 0,
  pageReady: 0,
  searchList: 0,
  // rc18：child 自触发链路（不依赖 FirstContentfulPaint）。
  resourceProbe: 0,
  probeAlive: 0,
};

/**
 * 资源获取的累计计数（跨页面累加，不随页面切换清零）。
 * 这是“能力真实生效”的量化口径：网页上实际存在多少个
 * 视频/音频/图片/可下载文件，而不是“通道是否启用”这类静态开关。
 */
const mediaTotals = {
  video: 0,
  audio: 0,
  image: 0,
  file: 0,
  pageCount: 0,
};

/** 参与总量求和的键（pageCount 是页数，不是资源数）。 */
const MEDIA_KINDS = ["video", "audio", "image", "file"];

/** 从 pref 恢复累计值，避免诊断模块重新初始化后归零。 */
function restoreCounters() {
  for (const kind of Object.keys(eventCounts)) {
    try {
      const v = parseInt(Services.prefs.getCharPref(DIAG_PREFIX + "events." + kind, "0"), 10);
      if (Number.isFinite(v) && v > 0) {
        eventCounts[kind] = v;
      }
    } catch (e) {}
  }
  for (const kind of Object.keys(mediaTotals)) {
    const prefName = kind === "pageCount" ? "media.pages" : "media." + kind;
    try {
      const v = parseInt(Services.prefs.getCharPref(DIAG_PREFIX + prefName, "0"), 10);
      if (Number.isFinite(v) && v > 0) {
        mediaTotals[kind] = v;
      }
    } catch (e) {}
  }
}

/** 累加资源探测结果并写 pref。 */
function accumulateMedia(kind, delta) {
  if (!MEDIA_KINDS.includes(kind) || !delta || delta <= 0) {
    return;
  }
  mediaTotals[kind] += delta;
  setStr("media." + kind, mediaTotals[kind]);
  setStr(
    "media.total",
    MEDIA_KINDS.reduce((a, k) => a + mediaTotals[k], 0)
  );
}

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
    mediaChannel: false,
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
    // 资源探测通道：视频/音频/图片/文件都走 fileChannel + 资源探测。
    result.mediaChannel = getBool("bkc.collector.media.enabled", true);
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
    setBool("mediaChannel", result.mediaChannel);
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
 * child 存活探针：content 进程的 BKCResourceProbeChild 首次成功发消息时
 * 调用。它证明「JSWindowActor 消息通道」真实可用，与 FirstContentfulPaint
 * 链路（pageReady）互相独立，用来区分两条链路谁断了。
 */
export function noteProbeAlive(url) {
  setBool("probeActorAlive", true);
  setStr("probeActorUrl", String(url || "").slice(0, 200));
  noteActorEvent("probeAlive");
}

/**
 * child 自触发的资源统计回传入口（rc18）。
 *
 * 与 onPageReady 的差异：onPageReady 由 ContentDelegateParent 的
 * FirstContentfulPaint 消息驱动（真机上该事件未到达），本函数由
 * actor 的 pageshow/DOMContentLoaded 事件直接驱动——actor 事件注册
 * 是 JSWindowActor 协议自身能力，不经过任何业务模块，链路最短。
 */
export function onResourceProbeStats(res) {
  try {
    if (!res || !res.ok) {
      setStr("media.lastError", (res && res.error) || "scan failed");
      return;
    }

    const now = Date.now();
    // 节流：同一时刻只有一个文档的统计会落账。
    if (now - lastProbeTs < SCAN_THROTTLE_MS) return;
    lastProbeTs = now;

    noteActorEvent("resourceProbe");
    setStr("lastPageHost", hostOf(res.url || ""));
    setStr("lastPageTs", now);

    accumulateMedia("video", res.video || 0);
    accumulateMedia("audio", res.audio || 0);
    accumulateMedia("image", res.image || 0);
    accumulateMedia("file", res.file || 0);
    mediaTotals.pageCount += 1;
    setStr("media.pages", mediaTotals.pageCount);
    setStr("media.lastUrl", String(res.url || "").slice(0, 300));
    setStr("media.lastTs", now);
    setStr(
      "media.lastSummary",
      `video=${res.video} audio=${res.audio} image=${res.image} file=${res.file}`
    );
    dump(`[BKC-DIAG] resourceProbe: ${res.url || ""} (v=${res.video} a=${res.audio} i=${res.image} f=${res.file})\n`);
  } catch (e) {
    dump(`[BKC-DIAG] onResourceProbeStats error: ${e}\n`);
  }
}

/** 从 URL 提取 host，失败回退到字符串前段。 */
function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch (e) {
    return String(url || "").replace(/^https?:\/\//, "").split("/")[0].slice(0, 80);
  }
}

/**
 * 页面首屏完成后由 ContentDelegateParent 调用。
 *
 * 统计口径（rc17 起）分两层：
 *   A. 全站资源探测：任意 http(s) 页面，统计页面上真实的视频/音频/图片/
 *      可下载文件数量并累计。这是“能力在真实网页上生效”的量化证据，
 *      不再只对搜索结果页生效（旧实现在此直接 return，导致普通网页
 *      打开十几个计数也不动）
 *   B. 搜索结果页专属：在 A 的基础上额外跑直链还原/广告净化/虚拟列表，
 *      这部分仍然只在结果页有意义。
 */
export function onPageReady(browsingContext) {
  try {
    const bc = browsingContext || Services.wm
      .getMostRecentWindow("navigator:geckoview")?.browsingContext;
    const uri = bc?.currentURI?.spec || "";
    if (!uri.startsWith("http")) return;

    const now = Date.now();
    if (now - lastScanTs < SCAN_THROTTLE_MS) return;
    lastScanTs = now;

    // 钩子确实被调用过（用于区分“事件没来”与“统计没写”）。
    noteActorEvent("pageReady");

    let host = "";
    try {
      host = new URL(uri).hostname;
    } catch (e) {
      host = uri.replace(/^https?:\/\//, "").split("/")[0];
    }
    setStr("lastPageHost", host);
    setStr("lastPageTs", now);

    // ---- A. 全站资源探测（视频 / 音频 / 图片 / 文件）----
    if (getBool("bkc.collector.media.enabled", true)) {
      try {
        Promise.resolve(lazy.BKCResourceProbeParent.scan(bc)).then(
          res => {
            try {
              if (!res || !res.ok) {
                setStr("media.lastError", (res && res.error) || "scan failed");
                return;
              }
              accumulateMedia("video", res.video);
              accumulateMedia("audio", res.audio);
              accumulateMedia("image", res.image);
              accumulateMedia("file", res.file);
              mediaTotals.pageCount += 1;
              setStr("media.pages", mediaTotals.pageCount);
              setStr("media.lastUrl", res.url || uri);
              setStr("media.lastTs", Date.now());
              setStr(
                "media.lastSummary",
                `video=${res.video} audio=${res.audio} image=${res.image} file=${res.file}`
              );
            } catch (e) {}
          },
          e => setStr("media.lastError", String(e && e.message ? e.message : e))
        );
      } catch (e) {
        setStr("media.lastError", String(e && e.message ? e.message : e));
      }
    }

    // ---- B. 搜索结果页专属能力 ----
    const isSearchEngine = SEARCH_HOSTS.some(h => host === h || host.endsWith("." + h));
    if (!isSearchEngine || !SEARCH_PATH_HINT.test(uri)) return;

    dump(`[BKC-DIAG] onPageReady(search): ${uri.slice(0, 120)}\n`);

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
 * 手动触发“抓取当前页面搜索结果列表”。
 *
 * 由 App 诊断页写 bkc.diag.searchTrigger 触发。之所以单独做入口：
 * 用户需要能在一个确定的页面上按一次按钮，就拿到“到底抓到了什么”，
 * 而不是只能看一个永远不动的计数。
 *
 * 结果写入：
 *   bkc.diag.search.status  ok / no-context / error
 *   bkc.diag.search.count   条目数
 *   bkc.diag.search.lines   前 N 条，按行文本（标题 | host | url）
 *   bkc.diag.search.page    页面标题与地址
 *   bkc.diag.search.ts      抓取时间
 */
export async function probeSearchResult(limit = 12) {
  const started = Date.now();
  setStr("search.status", "running");
  try {
    const win = Services.wm.getMostRecentWindow("navigator:geckoview");
    const bc = win?.browsingContext;
    if (!bc) {
      setStr("search.status", "no-context");
      setStr("search.lines", "没有可用的浏览上下文（请先打开一个网页）");
      return { ok: false, error: "no browsing context" };
    }

    const uri = bc.currentURI?.spec || "";
    setStr("search.uri", uri);

    const res = await lazy.BKCResourceProbeParent.search(bc, { limit });
    if (!res || !res.ok) {
      setStr("search.status", "error");
      setStr("search.lines", "抓取失败：" + ((res && res.error) || "unknown"));
      setStr("search.ts", Date.now());
      return res || { ok: false };
    }

    const items = Array.isArray(res.items) ? res.items : [];
    const lines = items.map((it, i) => {
      const host = it.host || "-";
      const url = it.url || "-";
      return `${i + 1}. ${it.title}  [${host}]\n    ${url}`;
    });

    setStr("search.status", "ok");
    setStr("search.count", items.length);
    setStr("search.lines", lines.join("\n") || "（本页未匹配到搜索结果条目）");
    setStr(
      "search.page",
      `${res.title || "-"}  ${(res.url || uri).slice(0, 160)}`
    );
    setStr("search.ts", Date.now());
    setStr("search.elapsedMs", Date.now() - started);
    if (items.length > 0) {
      noteActorEvent("searchList");
    }
    dump(`[BKC-DIAG] probeSearchResult: ${items.length} items in ${Date.now() - started}ms\n`);
    return { ok: true, count: items.length };
  } catch (e) {
    setStr("search.status", "error");
    setStr("search.lines", "抓取异常：" + String(e && e.message ? e.message : e));
    setStr("search.ts", Date.now());
    return { ok: false, error: String(e) };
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
  setStr("diagVersion", "rc17");
  setStr("phase", "init");

  // 0) 恢复累计计数：模块重新初始化不应把已统计到的数据清零。
  try {
    restoreCounters();
  } catch (e) {
    dump(`[BKC-DIAG] restoreCounters FAILED: ${e}\n`);
  }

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

  // 2b) 搜索结果列表抓取的独立触发入口：App 写入递增 token 即执行一次。
  //     用 char pref 而非 bool，因为 bool 重复写 true 不会触发 observer。
  try {
    Services.prefs.addObserver(DIAG_PREFIX + "searchTrigger", {
      observe(subject, topic, prefName) {
        if (prefName !== DIAG_PREFIX + "searchTrigger") {
          return;
        }
        let token = "";
        try {
          token = Services.prefs.getCharPref(DIAG_PREFIX + "searchTrigger", "");
        } catch (e) {}
        if (!token) {
          return;
        }
        probeSearchResult(12);
      },
    });
    setBool("searchObserverReady", true);
  } catch (e) {
    setStr("searchObserverError", String(e && e.message ? e.message : e));
    dump(`[BKC-DIAG] search observer FAILED: ${e}\n`);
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

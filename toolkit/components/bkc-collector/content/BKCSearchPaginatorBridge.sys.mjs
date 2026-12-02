/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 搜索引擎全分页采集内核驱动（v8，架构 §5.5）。
 *
 * 把两次实战中「核外 curl 抓取」的部分内化为内核原生能力：
 *  - 用 systemPrincipal + 内核 network stack 发请求（页面 JS 不可观测、不注入脚本）；
 *  - 浏览器指纹 headers 由纯算法模块 BKCSearchPaginator 生成；
 *  - 每页用内核 DOMParser 解析、BKCDirectLink 提取原始直链；
 *  - 降级检测 / 退避重试 / 节流 / 终止由 PaginatorPlan 决策。
 *
 * 红线：验证码立即停（不破解）；节流克制（不打瘫站点）；只读公开结果 DOM。
 *
 * 流程编排 crawlSearchPages 接受 deps 注入（fetcher/parse/sleep/report），
 * 默认 deps 用内核实现；可在 Node 下用 mock fetcher 单测，也可在本地 HTTP
 * 服务器上端到端验证内核 network stack 通路。
 */

import {
  SEARCH_ENGINES,
  buildPageUrl,
  buildBrowserHeaders,
  classifyPage,
  PaginatorPlan,
  dedupeResults,
  normalizeReputationStore,
  applyReputationEvent,
  pacingMultiplier,
  shouldWarmUp,
  humanDelayMs,
} from "moz-src:///toolkit/components/bkc-collector/content/BKCSearchPaginator.sys.mjs";

/** 内核 network stack fetcher：systemPrincipal + 指纹 headers，同步读取响应体。
 * 第三个参数可选 sessionJar（BKCSessionJar）：发送前合并 Cookie、响应后捕获
 * Set-Cookie，实现跨页会话连续性（systemPrincipal 通道不自动复用 profile
 * Cookie jar —— 实战验证服务器记录到 Cookie 为空，故内核自建会话 jar）。 */
export function kernelFetcher(url, headers, sessionJar) {
  const { NetUtil } = ChromeUtils.importESModule(
    "resource://gre/modules/NetUtil.sys.mjs"
  );
  const channel = NetUtil.newChannel({
    uri: url,
    loadUsingSystemPrincipal: true,
    // TYPE_DOCUMENT（导航形态）：让内核按导航自动生成 Sec-Fetch-*
    // （document/navigate/same-origin）。注意 Sec-Fetch-* 是浏览器禁止
    // 脚本伪造的 header，显式 setRequestHeader 会被网络栈覆盖——实战验证
    // 服务器记录到的始终是 no-cors（TYPE_OTHER 的产物）。走导航形态才能
    // 让内核指纹与真实浏览绝对自洽，这正是「native 自研 UA」的配套要求。
    contentPolicyType: Ci.nsIContentPolicy.TYPE_DOCUMENT,
  });
  // nsIChannel 本身没有 setRequestHeader；HTTP 请求需 QI 到 nsIHttpChannel。
  const http = channel.QueryInterface(Ci.nsIHttpChannel);
  // 会话 Cookie 优先注入（在指纹 headers 之前，Cookie 名不冲突）。
  if (sessionJar && typeof sessionJar.applyTo === "function") {
    sessionJar.applyTo(url, http);
  }
  for (const [name, value] of Object.entries(headers || {})) {
    // 值为 null/undefined 表示「不显式设置」（如 native UA 策略），
    // 让 Gecko 网络栈自动填内核真实身份 —— UA 与内核指纹绝对自洽。
    if (value == null || /^Sec-Fetch/i.test(name)) {
      continue; // Sec-Fetch-* 一律由内核按导航形态自动生成，不伪造。
    }
    http.setRequestHeader(name, value, false);
  }
  const stream = channel.open();
  // 响应后捕获 Set-Cookie 进会话 jar（chrome 上下文可读，web 内容不可见）。
  if (sessionJar && typeof sessionJar.captureFrom === "function") {
    try {
      sessionJar.captureFrom(url, http);
    } catch (_) {
      /* 无 Set-Cookie 是常态 */
    }
  }
  const sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
    Ci.nsIScriptableInputStream
  );
  sis.init(stream);
  let raw = "";
  let chunk;
  while ((chunk = sis.read(65536)).length > 0) {
    raw += chunk;
  }
  sis.close();
  // xpcshell 逐字节读取的字节串按 Latin-1 存，转回 UTF-8。
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i) & 0xff;
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * v8.2 内核会话 Cookie jar：跨页保持会话连续性（风控判定「真人在用浏览器」
 * 的关键信号）。作用域仅限本次采集会话，不写入 profile Cookie jar。
 * applyTo(url, http)：发送前把该 host 的 Cookie 合并进请求；
 * captureFrom(url, http)：响应后解析 Set-Cookie 存入 jar（忽略属性，只留键值）。
 */
export function BKCSessionJar() {
  const jar = {}; // host -> [ "name=value", ... ]
  const hostOf = (url) =>
    (/^https?:\/\/([^\/?#]+)/i.exec(String(url)) || ["", ""])[1];
  return {
    applyTo(url, http) {
      const cookies = jar[hostOf(url)];
      if (cookies && cookies.length) {
        http.setRequestHeader("Cookie", cookies.join("; "), false);
      }
    },
    captureFrom(url, http) {
      let setCookies = "";
      try {
        setCookies = http.getResponseHeader("Set-Cookie") || "";
      } catch (_) {
        return;
      }
      if (!setCookies) {
        return;
      }
      const host = hostOf(url);
      const existing = jar[host] || (jar[host] = []);
      // 多个 Set-Cookie 会被合并成逗号串； Expires 含逗号（如 "Wed, 21 Oct"），
      // 简化处理：按键值对逐条解析，同名覆盖。
      for (const piece of setCookies.split(/,(?=[^;]+?=)/)) {
        const pair = piece.trim().split(";")[0];
        if (!pair || !pair.includes("=")) {
          continue;
        }
        const name = pair.slice(0, pair.indexOf("=")).trim();
        const idx = existing.findIndex((c) => c.startsWith(name + "="));
        if (idx >= 0) {
          existing[idx] = pair;
        } else {
          existing.push(pair);
        }
      }
    },
    /** 供测试/审计：导出当前 jar 内容。 */
    toJSON() {
      return JSON.parse(JSON.stringify(jar));
    },
  };
}

/** 内核 fetcher + 真实 sleep（可在浏览器/xpcshell 用）。 */
export function defaultDeps() {
  return {
    fetcher: kernelFetcher,
    sleep: (ms) => {
      // xpcshell 主线程无 setTimeout 泵；忙等仅用于本地验证短间隔。
      // 真实浏览器环境调用方可注入基于 Promise/timer 的 sleep。
      const end = Date.now() + ms;
      while (Date.now() < end) {
        /* busy wait */
      }
    },
    parserFactory: () => new DOMParser(),
    report: (msg) => {
      try {
        dump("[BKCSearchPaginator] " + msg + "\n");
      } catch (_) {}
    },
  };
}

/* ------------------------------------------------------------------ *
 * v8.2 会话预热 + Cookie 会话（内核原生，不借助核外 cookie 文件）
 *
 * Gecko 的 nsIHttpChannel 默认共享 profile 的 Cookie jar：先用导航形态
 * 访问一次引擎首页（即实战中的「首页清洗」），BAIDUID 等会话 Cookie 落
 * 进 Cookie jar，后续 /s 分页请求自动携带 —— 会话连续性是风控判定
 * 「真人在用浏览器」的关键信号之一，纯逐页裸请求最可疑。
 * ------------------------------------------------------------------ */

/**
 * 会话预热：以导航形态访问引擎首页一次，让 Cookie jar 建立会话。
 * 返回首页 HTML（供调用方断言），失败不抛（预热失败不阻断采集）。
 */
export function kernelWarmUp(engine, sessionJar) {
  const home = (engine && engine.homeURL) || "";
  if (!home) {
    return "";
  }
  try {
    return kernelFetcher(
      home,
      {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": (engine && engine.acceptLanguage) || "zh-CN,zh;q=0.9,en;q=0.8",
        // 首页无来源：不发 Referer，与真实地址栏导航一致。
      },
      sessionJar
    );
  } catch (e) {
    return "";
  }
}

/**
 * 站点信誉分文件存储（nsIFile 同步读写，JSON）。
 * @param {string} path 完整落盘路径，如 <profile>/bkc-reputation.json
 * @returns {{load(engineName), save(rep)}} 兼容 normalizeReputationStore 的接口
 */
export function makeFileReputationStore(path) {
  const readAll = () => {
    try {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(path);
      if (!f.exists()) {
        return {};
      }
      const fis = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(
        Ci.nsIFileInputStream
      );
      fis.init(f, -1, 0, 0);
      const sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
        Ci.nsIScriptableInputStream
      );
      sis.init(fis);
      let raw = "";
      let chunk;
      while ((chunk = sis.read(65536)).length > 0) {
        raw += chunk;
      }
      sis.close();
      return JSON.parse(raw || "{}");
    } catch (_) {
      return {};
    }
  };
  const writeAll = (obj) => {
    try {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(path);
      const fos = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(
        Ci.nsIFileOutputStream
      );
      // PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE = 0x02 | 0x08 | 0x20
      fos.init(f, 0x02 | 0x08 | 0x20, 0o600, 0);
      const payload = JSON.stringify(obj);
      // 输出流按字节写：Scriptable 层会把手写 Uint8Array 拼成 "1,2,3" 串
      // （实战踩坑），须先转为 Latin-1 字节串。
      const bytes = new TextEncoder().encode(payload);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      fos.write(bin, bin.length);
      fos.close();
    } catch (_) {
      /* 落盘失败不阻断采集 */
    }
  };
  return {
    load(engineName) {
      const all = readAll();
      return (all && all[engineName]) || null;
    },
    save(rep) {
      if (!rep || !rep.engine) {
        return;
      }
      const all = readAll();
      all[rep.engine] = rep;
      writeAll(all);
    },
  };
}

/** 用内核 DOMParser 从文档提取结果节点快照（mu/data-url/href/title/摘要）。 */
export function parseResultSnapshots(doc, directAttrs) {
  const containers = doc.querySelectorAll("#content_left .c-container, .c-container");
  const out = [];
  for (const el of containers) {
    const attrs = {};
    for (const name of directAttrs) {
      const v = el.getAttribute && el.getAttribute(name);
      if (v) {
        attrs[name] = v;
      }
    }
    const a = el.querySelector("h3 a, a");
    const title = a ? (a.textContent || "").replace(/\s+/g, " ").trim() : "";
    const href = a ? a.getAttribute("href") || "" : "";
    if (!title) continue;
    const srcEl = el.querySelector(".c-showurl");
    const absEl = el.querySelector(".c-abstract") || el.querySelector(".c-span-last");
    out.push({
      title,
      attrs,
      href,
      source: srcEl ? srcEl.textContent.replace(/\s+/g, " ").trim() : "",
      abstract: absEl ? absEl.textContent.replace(/\s+/g, " ").trim().slice(0, 200) : "",
    });
  }
  return out;
}

/**
 * 全分页采集编排。
 *
 * @param {object} config { keyword, engine?, baseTemplate?, startPage?, maxPages?,
 *                          cleanHome?, noNewLimit?, maxRetries?, delayMinMs?, delayMaxMs? }
 * @param {object} deps  { fetcher(url,headers)->htmlText, sleep(ms), parserFactory(), report(msg), directModule }
 * @returns {object} { keyword, engine, pagesScanned, pageStats, stopReason,
 *                     results, rawCount, dedupedCount, directLinkCount, plan }
 */
export function crawlSearchPages(config, deps) {
  const engineKey = (config.engine && SEARCH_ENGINES[config.engine]) ? config.engine : "baidu";
  // config.homeURL 可覆盖引擎默认首页（内网/模拟引擎测试、专有门户用）。
  const engine = {
    ...SEARCH_ENGINES[engineKey],
    ...(config.homeURL ? { homeURL: config.homeURL } : {}),
  };
  const keyword = config.keyword || "";
  const baseTemplate =
    config.baseTemplate || `https://www.baidu.com/s?wd=${encodeURIComponent(keyword)}&ie=utf-8`;
  const startPage = Number(config.startPage) > 0 ? Number(config.startPage) : 1;
  const plan = new PaginatorPlan({
    maxPages: config.maxPages || 76,
    maxRetries: config.maxRetries,
    noNewLimit: config.noNewLimit,
    delayMinMs: config.delayMinMs,
    delayMaxMs: config.delayMaxMs,
  });
  const fetcher = deps.fetcher;
  const sleep = deps.sleep || (() => {});
  const report = deps.report || (() => {});
  const parserFactory = deps.parserFactory || (() => new DOMParser());
  const direct = deps.directModule || null; // { extractOneDirectLink, isRedirectorURL }

  // v8.2 站点信誉分：默认内存存储（单次会话自学习），可注入文件存储跨会话持久。
  const repStore = normalizeReputationStore(
    config.reputationStore || { load: () => null, save: () => {} }
  );
  const rep = repStore.load(engineKey);
  plan.setPacingMultiplier(pacingMultiplier(rep.score));
  report(`reputation[${engineKey}] score=${rep.score} pacing=x${plan.pacing}`);

  // v8.2 会话预热：信誉不足或遇过验证码的站点，先以导航形态访问首页
  // 建立 Cookie 会话（实战「首页清洗」的内化；deps.warmUp 可注入覆盖）。
  // 会话 jar：跨页保持 Cookie 连续性（config.session === false 可关闭）。
  const session =
    config.session === false ? null : deps.sessionJar || BKCSessionJar();
  if (config.warmUp !== false && shouldWarmUp(rep)) {
    const warm = deps.warmUp
      ? deps.warmUp(engine, session)
      : kernelWarmUp(engine, session);
    if (warm) {
      sleep(humanDelayMs(1200, 2600, Math.random)); // 首页→搜索页间的短拟人间隔
    }
    report(`warm-up ${engine.homeURL} -> ${warm ? "ok(" + warm.length + "B)" : "skip"}`);
  }

  const directAttrs = [
    "mu", "data-url", "data-href", "data-original", "data-sourceurl",
    "data-link", "url", "u", "data-rawurl", "data-tools",
  ];

  let rawResults = [];
  const pageStats = [];
  let stopReason = "completed";
  let attempt = startPage;

  const MAX_ATTEMPTS = plan.maxPages * (plan.maxRetries + 1) + 5;

  for (let guard = 0; guard < MAX_ATTEMPTS; guard++) {
    if (plan.pagesDone >= plan.maxPages) {
      stopReason = "max-pages-reached";
      break;
    }
    const url = buildPageUrl(baseTemplate, engine, attempt);
    const headers = buildBrowserHeaders(engine, baseTemplate, attempt);

    // 页间节流（首页清洗由调用方在 deps 中按需注入；这里对每页统一节流）。
    if (attempt > startPage) {
      sleep(plan.nextDelay());
    }

    let htmlText = "";
    try {
      htmlText = fetcher(url, headers, session) || "";
    } catch (e) {
      report(`page ${attempt} fetch error: ${e}`);
    }

    const cls = classifyPage(htmlText, engine);
    report(`page ${attempt} ${url} -> ${cls.kind} (${cls.titleCount}) ${cls.reason}`);

    if (cls.kind === "captcha") {
      // v8.2 信誉惩罚 + 立即落盘（跨会话记住这个站点要更保守）。
      applyReputationEvent(rep, "captcha", Date.now());
      repStore.save(rep);
      stopReason = "captcha-detected(no-crack)";
      break; // 红线：绝不破解验证码。
    }
    if (cls.kind === "degraded" || cls.kind === "empty") {
      // v8.2 节奏自学习：降级是风控苗头，立即更新信誉并放慢节奏。
      applyReputationEvent(rep, cls.kind, Date.now());
      repStore.save(rep);
      plan.setPacingMultiplier(pacingMultiplier(rep.score));
      const decision = plan.observe({ newCount: -1, pageKind: cls.kind });
      if (decision.action === "stop") {
        stopReason = decision.reason;
        break;
      }
      sleep(plan.retryDelay()); // 退避后重试同一页。
      continue;
    }

    // 正常页：内核 DOMParser 解析 + 直链提取。
    let pageNew = 0;
    try {
      const doc = parserFactory().parseFromString(htmlText, "text/html");
      const snaps = parseResultSnapshots(doc, directAttrs);
      for (const snap of snaps) {
        let directUrl = "";
        let host = "";
        let method = "needs-network-resolve";
        let sourceUrl = snap.href || "";
        if (direct && typeof direct.extractOneDirectLink === "function") {
          const one = direct.extractOneDirectLink(
            { title: snap.title, attrs: snap.attrs, href: snap.href },
            0
          );
          if (one && one.directUrl && !direct.isRedirectorURL(one.directUrl)) {
            directUrl = one.directUrl;
            host = one.host;
            sourceUrl = one.sourceUrl;
            method = one.method;
          }
        }
        rawResults.push({
          title: snap.title,
          source: snap.source || "",
          abstract: snap.abstract || "",
          directUrl,
          sourceUrl,
          host,
          method,
          page: attempt,
        });
        pageNew++;
      }
    } catch (e) {
      report(`page ${attempt} parse error: ${e}`);
    }

    const decision = plan.observe({ newCount: pageNew, pageKind: "ok" });
    pageStats.push({ page: attempt, titles: cls.titleCount, newResults: pageNew });
    // v8.2 正常页也累积信誉；信誉回升时节奏自动回归默认。
    applyReputationEvent(rep, "ok", Date.now());
    repStore.save(rep);
    plan.setPacingMultiplier(pacingMultiplier(rep.score));
    if (decision.action === "stop") {
      stopReason = decision.reason;
      break;
    }
    attempt++;
  }

  const deduped = dedupeResults(rawResults, engine);
  const directLinkCount = deduped.results.filter((r) => !!r.directUrl).length;
  return {
    keyword,
    engine: engineKey,
    baseTemplate,
    pagesScanned: pageStats.length,
    pageStats,
    stopReason,
    results: deduped.results,
    rawCount: rawResults.length,
    dedupedCount: deduped.dedupedCount,
    directLinkCount,
    plan: plan.toJSON(),
    reputation: { score: rep.score, okStreak: rep.okStreak, degradedStreak: rep.degradedStreak, captchaSeen: rep.captchaSeen, pagesSeen: rep.pagesSeen },
  };
}

/**
 * 控制面入口：采集并把直链 ingest 进 C++ 采集器快照。
 * 返回采集结果对象。
 */
export function crawlIntoCollector(config, deps = {}) {
  const merged = { ...defaultDeps(), ...deps };
  if (!merged.directModule) {
    merged.directModule = ChromeUtils.importESModule(
      "moz-src:///toolkit/components/bkc-collector/content/BKCDirectLink.sys.mjs"
    );
  }
  // v8.2 信誉分默认落盘到 profile（跨会话持久化，站点越熟节奏越自洽）。
  if (!merged.reputationStore && !config.reputationStore) {
    try {
      const profD = Cc["@mozilla.org/file/directory_service;1"]
        .getService(Ci.nsIProperties)
        .get("ProfD", Ci.nsIFile);
      config = {
        ...config,
        reputationStore: makeFileReputationStore(
          profD.path + "/bkc-reputation.json"
        ),
      };
    } catch (_) {
      /* 无 profile 环境退化为内存信誉 */
    }
  }
  const result = crawlSearchPages(config, merged);
  const collector = Cc["@bkc.org/collector;1"].getService(Ci.nsIBKCCollector);
  try {
    collector.activate();
    const links = result.results
      .filter((r) => !!r.directUrl)
      .map((r) => ({
        title: r.title,
        directUrl: r.directUrl,
        sourceUrl: r.sourceUrl,
        host: r.host,
        rank: r.rank,
        method: r.method,
      }));
    collector.ingestDirectLinks(
      JSON.stringify({ ok: true, source: "search-paginator", links, count: links.length })
    );
  } catch (e) {
    merged.report("ingest error: " + e);
  }
  return result;
}

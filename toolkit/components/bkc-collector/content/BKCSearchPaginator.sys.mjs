/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 搜索引擎全分页采集策略（v8，架构 §5.5）——两次实战经验的固化。
 *
 * 经验来源：
 *  - 王者荣耀实战：直链藏在结果 DOM 属性 → 已固化为 BKCDirectLink v7。
 *  - 斗破苍穹实战：裸请求从第 3 页起被反爬降级、移动端/Chrome UA 触发验证码；
 *    唯有「Firefox UA + 完整 Sec-Fetch 指纹 + 真实 Referer 链 + 首页清洗 +
 *    8~12s 拟人化节流 + 降级退避重试」才能抓完全部 14 页。
 *
 * 本模块是纯策略算法：不引用 Gecko/页面全局，可在 Node 下独立单测。它负责
 * 把经验沉淀为可复用决策；真正的内核请求 + DOM 解析由 BKCSearchPaginatorBridge
 * 在特权环境执行。
 *
 * 红线：检测到验证码立即停止（不破解）；节流克制（不打瘫站点）；只读取公开
 * 搜索结果 DOM，不注入脚本、不改 DOM、不伪造账号、不绕付费墙。
 */

/** 主流搜索引擎的分页/指纹配置（可扩展）。 */
export const SEARCH_ENGINES = {
  baidu: {
    name: "baidu",
    pageParam: "pn",
    pageStart: 0,
    pageSize: 10,
    // 首页清洗 URL（页间访问以降低风控）
    homeURL: "https://www.baidu.com/",
    // 验证码特征（命中即停，绝不破解）
    captchaMarkers: ["百度安全验证", "wappass.baidu.com/static/captcha"],
    // 推荐位/垃圾落地域名（非真实搜索结果，过滤）
    junkHosts: [
      "recommend_list.baidu.com",
      "nourl.ubs.baidu.com",
      "ubs.baidu.com",
      "28608.recommend_list.baidu.com",
    ],
    // Firefox UA —— 实战验证：Chrome UA 触发 302，Firefox 放行
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0",
    // UA 策略（UA_STRATEGIES）：默认取实战验证过的兼容策略。
    // 采集适配器按站点/引擎选择；内核常规浏览一律走 native 真实身份。
    uaStrategy: "firefox-compat",
    acceptLanguage: "zh-CN,zh;q=0.9,en;q=0.8",
  },
};

/**
 * UA 策略集 —— 为什么默认不是 BKC 原生 UA（实战结论）：
 * 风控看的是「组合指纹一致性 + UA 信誉库」，不是 UA 字符串本身。
 * Chrome UA 是爬虫最爱伪造的（审查最严，实测 302）；Firefox UA 伪造者少
 * 且我们的 headers 形态恰好是 Firefox 真实形态（自洽 → 可信）。
 * BKC 是真 Gecko 内核，TLS/HTTP2/headers 指纹天然是 Firefox 形态，因此：
 *  - native：最诚实（内核真实身份），适合常规浏览；但搜索引擎的 UA 信誉库
 *    不认识 BKC，采集时大概率进「未知客户端」审查通道弹验证码。
 *  - hybrid：Firefox 形态 + BKC 标识（Waterfox/LibreWolf 同款做法）。
 *  - firefox-compat：纯 Firefox UA，实战验证可用的采集兼容策略。
 */
export const UA_STRATEGIES = {
  /** 内核真实身份：UA 交由 Gecko 网络栈自动填充（headers 中不显式设置）。 */
  native: "native",
  /** Firefox 形态 + BKC 标识的自研 UA（基于内核真实版本号派生）。 */
  hybrid: "hybrid",
  /** 实战验证的 Firefox 兼容 UA（搜索引擎采集当前可用值）。 */
  firefoxCompat: "firefox-compat",
};

/**
 * 自研 BKC UA：在 Firefox UA 形态上追加 BKC 标识。
 * 例：buildHybridUA(163) -> "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:163.0)
 *     Gecko/20100101 Firefox/163.0 BKC/163.0"
 * 与内核真身同形态（Gecko 指纹自洽），同时携带品牌标识。
 */
export function buildHybridUA(version) {
  let v = version || "163.0";
  if (typeof v === "number") {
    v = v.toFixed(1); // 163.0 -> "163.0"（String(163.0) 会丢成 "163"）。
  }
  return (
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${v}) ` +
    `Gecko/20100101 Firefox/${v} BKC/${v}`
  );
}

/**
 * 构造第 pageIndex（1-based）页的搜索 URL。
 * @param {string} baseTemplate 形如 "https://www.baidu.com/s?wd=斗破苍穹&ie=utf-8"
 * @param {object} engine SEARCH_ENGINES 中的一项
 * @param {number} pageIndex 1-based 页码
 */
export function buildPageUrl(baseTemplate, engine, pageIndex) {
  const pn = (pageIndex - 1) * engine.pageSize;
  const separator = baseTemplate.includes("?") ? "&" : "?";
  // 去掉已有的分页参数，避免重复。
  const clean = baseTemplate.replace(/&?(pn|page|start|offset)=\d+/gi, "");
  return `${clean}${separator}${engine.pageParam}=${pn}`;
}

/**
 * 构造浏览器指纹 headers —— 实战验证的完整指纹。
 * 相比裸 curl，关键是 Sec-Fetch-* + Upgrade-Insecure-Requests + 真实 Referer 链。
 *
 * UA 按引擎的 uaStrategy 决策：
 *  - firefox-compat（默认）：显式 Firefox UA（实战验证值）；
 *  - hybrid：Firefox 形态 + BKC 标识（buildHybridUA）；
 *  - native：不显式设置 UA（值为 null），由 Gecko 网络栈自动填内核真实
 *    身份 —— 这是唯一保证「UA 与 TLS/HTTP2 指纹绝对自洽」的方式。
 */
/**
 * 仅对非 ASCII / 不可见字符做 percent-encode，保留已有 %XX 序列。
 * encodeURI 会把 % 再编码成 %25（实战踩坑：Referer 二次编码），故不用它。
 */
export function asciiSafeHeader(s) {
  return String(s).replace(/[^\x20-\x7E]/g, (ch) => encodeURIComponent(ch));
}

export function buildBrowserHeaders(engine, baseTemplate, pageIndex) {
  const ref =
    pageIndex <= 1
      ? engine.homeURL
      : buildPageUrl(baseTemplate, engine, pageIndex - 1);
  let ua = engine.userAgent;
  if (engine.uaStrategy === "native") {
    ua = null; // 留空 = Gecko 自动填真实 UA。
  } else if (engine.uaStrategy === "hybrid") {
    ua = buildHybridUA(engine.hybridVersion || 163.0);
  }
  return {
    "User-Agent": ua,
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": engine.acceptLanguage,
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "same-origin",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
    // Referer 必须是合法 ASCII 请求头值：含中文的 baseTemplate 需编码。
    // （实战缺陷：encodeURI 对已编码 URL 二次编码出 %25；asciiSafeHeader 幂等。）
    Referer: asciiSafeHeader(ref),
  };
}

/**
 * 页面形态分类 —— 降级检测的核心经验。
 * 实战观察：正常页 h3 标题 9~14；降级页仅 1~2 且正文为「相关搜索」；
 * 验证码页含 wappass 标记。
 *
 * @param {string} htmlText 页面 HTML 文本
 * @param {object} engine 搜索引擎配置
 * @returns {{kind: 'ok'|'degraded'|'captcha'|'empty', titleCount: number, reason: string}}
 */
export function classifyPage(htmlText, engine) {
  const text = typeof htmlText === "string" ? htmlText : "";
  // 验证码优先判定（绝不破解）。
  for (const marker of engine.captchaMarkers) {
    if (text.indexOf(marker) >= 0) {
      return { kind: "captcha", titleCount: 0, reason: "captcha-marker:" + marker };
    }
  }
  // h3 标题计数（搜索结果标题的标准锚点）。
  const matches = text.match(/<h3[^>]*>[\s\S]*?<a[^>]*>[\s\S]*?<\/a>/gi);
  const titleCount = matches ? matches.length : 0;
  if (titleCount === 0) {
    return { kind: "empty", titleCount: 0, reason: "no-h3-result" };
  }
  // 正常页阈值：>= 5 个标题视为完整结果页。
  if (titleCount < 5) {
    return {
      kind: "degraded",
      titleCount,
      reason: "anti-bot-degradation(titleCount<5)",
    };
  }
  return { kind: "ok", titleCount, reason: "ok" };
}

/**
 * 拟人化节流：在 [minMs, maxMs] 内随机取间隔（实战用 8000~12000ms）。
 * 注入 rng 以便测试可复现。
 */
export function humanDelayMs(minMs, maxMs, rng = Math.random) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  return Math.round(lo + rng() * (hi - lo));
}

/* ------------------------------------------------------------------ *
 * v8.2 反爬「不触发」强化能力（架构 §5.5.1）
 *
 * 目标不是绕过验证码（红线不碰），而是让风控没有理由弹验证码：
 *  1. 会话预热：首页清洗内化为内核行为，建立 Cookie 会话再翻页；
 *  2. 节奏自学习：按降级信号自适应放慢，风控一有苗头就退让；
 *  3. 站点信誉分：跨会话持久化的每站点分数，信誉越低节奏越保守。
 * ------------------------------------------------------------------ */

/**
 * 信誉分规则：正常页加分、降级/验证码减分，夹在 [0, 100]。
 * 初始 50 分（中性）。验证码是强信号——宁可少采集也要退让。
 */
export const REPUTATION_RULES = {
  start: 50,
  min: 0,
  max: 100,
  delta: { ok: +2, degraded: -3, empty: -1, captcha: -8 },
  /** 连续正常页的额外奖励（长期合作信誉）。 */
  okStreakBonus: +1,
};

/** 初始化一个站点的信誉记录。 */
export function initReputation(engineName) {
  return {
    engine: engineName || "",
    score: REPUTATION_RULES.start,
    okStreak: 0,
    degradedStreak: 0,
    captchaSeen: 0,
    pagesSeen: 0,
    updatedAt: 0,
  };
}

/**
 * 把一次页面结果事件记入信誉记录（原地更新并返回同一对象）。
 * @param {object} rep initReputation 的产物
 * @param {'ok'|'degraded'|'empty'|'captcha'} kind classifyPage 的结论
 * @param {number} [nowMs] 时间戳（测试可注入）
 */
export function applyReputationEvent(rep, kind, nowMs) {
  const d =
    REPUTATION_RULES.delta[kind] !== undefined ? REPUTATION_RULES.delta[kind] : -1;
  rep.score = Math.min(
    REPUTATION_RULES.max,
    Math.max(REPUTATION_RULES.min, rep.score + d)
  );
  rep.pagesSeen++;
  if (kind === "ok") {
    rep.okStreak++;
    rep.degradedStreak = 0;
    // 连续合作奖励：每 5 连击 +1（一次性）。
    if (rep.okStreak > 0 && rep.okStreak % 5 === 0) {
      rep.score = Math.min(REPUTATION_RULES.max, rep.score + REPUTATION_RULES.okStreakBonus);
    }
  } else {
    rep.okStreak = 0;
    rep.degradedStreak++;
    if (kind === "captcha") {
      rep.captchaSeen++;
    }
  }
  rep.updatedAt = nowMs || 0;
  return rep;
}

/**
 * 按信誉分推导节奏乘数：信誉越低，页间间隔越保守。
 *  >= 80 → 1.0（默认实战节奏）；40~79 → 1.3~1.6；< 40 → 2.0~3.0。
 */
export function pacingMultiplier(score) {
  const s = Math.max(REPUTATION_RULES.min, Math.min(REPUTATION_RULES.max, Number(score) || 0));
  if (s >= 80) return 1.0;
  if (s >= 60) return 1.3;
  if (s >= 40) return 1.6;
  if (s >= 20) return 2.2;
  return 3.0;
}

/**
 * 是否需要会话预热（访问首页清洗）：信誉不足或上次遇过验证码的站点，
 * 每次会话都先访问首页建立 Cookie 会话。
 */
export function shouldWarmUp(rep) {
  return !rep || rep.score < 80 || rep.captchaSeen > 0;
}

/**
 * 信誉分存储接口的纯逻辑部分：load 缺失时初始化，save 前规整。
 * 持久化 IO 由 Bridge 的 makeFileReputationStore 完成（内核 nsIFile）。
 */
export function normalizeReputationStore(store) {
  const wrapped = {
    load(engineName) {
      const rep = store && typeof store.load === "function"
        ? store.load(engineName)
        : null;
      return rep || initReputation(engineName);
    },
    save(rep) {
      if (store && typeof store.save === "function") {
        store.save(rep);
      }
      return rep;
    },
  };
  return wrapped;
}

/**
 * 采集计划状态机：封装终止条件与退避重试策略。
 *
 * 终止条件（实战验证）：
 *  - 连续 noNewPages 页无新增 → 到达结果末尾；
 *  - 某页重试 maxRetries 次仍降级 → 停止；
 *  - 遇到验证码 → 立即停止。
 *
 * 用法：每处理一页调用 observe({ titles, newCount, pageKind })，
 * 返回 { action: 'continue'|'retry'|'stop', reason }。
 */
export class PaginatorPlan {
  constructor(opts = {}) {
    this.maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 76;
    this.maxRetries = Number(opts.maxRetries) >= 0 ? Number(opts.maxRetries) : 3;
    this.noNewLimit = Number(opts.noNewLimit) > 0 ? Number(opts.noNewLimit) : 2;
    this.delayMinMs = Number(opts.delayMinMs) > 0 ? Number(opts.delayMinMs) : 8000;
    this.delayMaxMs = Number(opts.delayMaxMs) > 0 ? Number(opts.delayMaxMs) : 12000;
    this.retryBackoffMinMs =
      Number(opts.retryBackoffMinMs) > 0 ? Number(opts.retryBackoffMinMs) : 12000;
    this.retryBackoffMaxMs =
      Number(opts.retryBackoffMaxMs) > 0 ? Number(opts.retryBackoffMaxMs) : 18000;
    // v8.2 节奏自学习：乘数由信誉分/降级信号动态调整（pacingMultiplier）。
    this.pacing = 1.0;
    this.noNewStreak = 0;
    this.retryCount = 0;
    this.pagesDone = 0;
  }

  /** 设置节奏乘数（信誉分驱动；>=1，越大越保守）。 */
  setPacingMultiplier(m) {
    this.pacing = Math.max(1, Number(m) || 1);
  }

  /** 页间节流延迟（含节奏乘数）。 */
  nextDelay(rng) {
    return Math.round(humanDelayMs(this.delayMinMs, this.delayMaxMs, rng) * this.pacing);
  }

  /** 降级后的退避延迟（含节奏乘数）。 */
  retryDelay(rng) {
    return Math.round(
      humanDelayMs(this.retryBackoffMinMs, this.retryBackoffMaxMs, rng) * this.pacing
    );
  }

  /**
   * 观察一页结果并给出下一步动作。
   * @param {{newCount:number, pageKind:string}} obs
   */
  observe(obs) {
    if (obs.pageKind === "captcha") {
      return { action: "stop", reason: "captcha-detected" };
    }
    if (obs.pageKind === "degraded" || obs.pageKind === "empty") {
      this.retryCount++;
      if (this.retryCount > this.maxRetries) {
        return { action: "stop", reason: "max-retries-exceeded" };
      }
      return { action: "retry", reason: "degraded-retry" };
    }
    // 正常页重置重试计数。
    this.retryCount = 0;
    this.pagesDone++;
    if (obs.newCount === 0) {
      this.noNewStreak++;
      if (this.noNewStreak >= this.noNewLimit) {
        return { action: "stop", reason: "no-new-results" };
      }
    } else {
      this.noNewStreak = 0;
    }
    if (this.pagesDone >= this.maxPages) {
      return { action: "stop", reason: "max-pages-reached" };
    }
    return { action: "continue", reason: "ok" };
  }

  toJSON() {
    return {
      maxPages: this.maxPages,
      maxRetries: this.maxRetries,
      noNewLimit: this.noNewLimit,
      delayMinMs: this.delayMinMs,
      delayMaxMs: this.delayMaxMs,
      retryBackoffMinMs: this.retryBackoffMinMs,
      retryBackoffMaxMs: this.retryBackoffMaxMs,
      pacing: this.pacing,
      pagesDone: this.pagesDone,
    };
  }
}

/** 是否为推荐位/垃圾落地 host（过滤非真实结果）。 */
export function isJunkResult(result, engine) {
  const blob = `${result.host || ""} ${result.directUrl || ""} ${result.sourceUrl || ""}`;
  return engine.junkHosts.some((h) => blob.indexOf(h) >= 0);
}

/**
 * 全局去重：按 directUrl 优先，其次按标题。
 * 返回 { results, dedupedCount }。
 */
export function dedupeResults(results, engine) {
  const seenDirect = new Set();
  const seenTitle = new Set();
  const out = [];
  let deduped = 0;
  for (const r of Array.isArray(results) ? results : []) {
    if (!r || !r.title || isJunkResult(r, engine)) {
      deduped++;
      continue;
    }
    const keyDirect = r.directUrl || r.sourceUrl || "";
    const keyTitle = r.title;
    if (
      (keyDirect && seenDirect.has(keyDirect)) ||
      seenTitle.has(keyTitle)
    ) {
      deduped++;
      continue;
    }
    if (keyDirect) seenDirect.add(keyDirect);
    seenTitle.add(keyTitle);
    out.push(r);
  }
  out.forEach((r, i) => {
    r.rank = i + 1;
  });
  return { results: out, dedupedCount: deduped };
}

/**
 * 从页面正文中提取搜索结果条目快照（供 BKCDirectLink 消费）。
 * 纯字符串解析：定位每个 h3 所在的结果容器，读取 mu/data-url 等属性与标题、href。
 * 真实 DOM 由 Bridge 用内核 DOMParser 完成；此函数供 Node 单测与无 DOM 环境回退。
 *
 * @returns {Array<{title, attrs, href}>}
 */
export function extractResultSnapshotsFromHTML(htmlText) {
  const text = typeof htmlText === "string" ? htmlText : "";
  const h3re = /<h3[^>]*>[\s\S]*?<a\s([^>]*)>([\s\S]*?)<\/a>/gi;
  const attrNames = [
    "mu", "data-url", "data-href", "data-original", "data-sourceurl",
    "data-link", "url", "u", "data-rawurl", "data-tools",
  ];
  const out = [];
  let m;
  while ((m = h3re.exec(text)) !== null) {
    const tagAttrs = m[1] || "";
    const inner = m[2] || "";
    const title = String(inner)
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
    if (!title) continue;
    const hrefMatch = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tagAttrs);
    const href = hrefMatch ? hrefMatch[1] : "";
    // 从 h3 向前回溯一段找容器直链属性（百度 mu 通常在父容器上）。
    const back = text.slice(Math.max(0, m.index - 4000), m.index);
    const attrs = {};
    for (const name of attrNames) {
      const re = new RegExp("\\b" + name + "\\s*=\\s*[\"']([^\"']*)[\"']", "i");
      const all = back.match(new RegExp(re.source, "gi")) || [];
      if (all.length) {
        const last = all[all.length - 1];
        const vm = new RegExp("\\b" + name + "\\s*=\\s*[\"']([^\"']*)[\"']", "i").exec(last);
        if (vm) attrs[name] = vm[1];
      }
    }
    out.push({ title, attrs, href });
  }
  return out;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 广告净化（AdShield）纯策略（v8 架构 §5.6）——语境错位判定矩阵。
 *
 * 设计原则（与架构讨论定稿一致）：
 *  - 不反对用户访问成人向站点；只净化「出现在非此类站点上的注入式广告位」。
 *  - 核心判定是语境错位：成人/赌博类内容信号 + 非此类宿主语境 + 插桩结构
 *    证据，三链交叉才确定性查杀；单项信号永不单独定罪（防误杀）。
 *  - 词库全部本地打包、本地运行，不上传任何页面数据。
 *  - 浏览模式真查杀（隐藏 DOM），采集模式旁路打标；启发式默认降权不删除。
 *
 * 本模块是纯算法：不引用 Gecko/页面全局，可在 Node 下独立单测。
 * 真实 DOM 扫描/隐藏由 BKCAdShieldChild 在 content 进程特权沙箱执行。
 */

/* ------------------------------------------------------------------ *
 * 本地词库（打包进内核，不在线更新）
 * ------------------------------------------------------------------ */

/** 成人向广告文案信号（也用于宿主归类）。 */
export const ADULT_TEXT = [
  "欲求不满", "深夜燃情", "寂寞少女", "立即约会", "求约", "求安慰",
  "约炮", "一夜情", "附近约", "寂寞的她", "视频聊天", "裸聊", "制服诱惑",
  "无码", "有码", "东热", "AV在线", "japanese porn", "xxx", "porn",
  "成人片", "情色", "援交", "做爱", "性爱视频", "偷拍", "女优", "巨乳",
  "人妻", "处破", "在线观看成人", "live chat sex", "cams", "hookup",
];

/** 赌博类广告文案信号。 */
export const GAMBLING_TEXT = [
  "博彩", "娱乐城", "棋牌", "六合彩", "时时彩", "幸运飞艇", "现金网",
  "百家乐", "澳门威尼斯", "威尼斯人", "网上赌", "押注", "上分", "下分",
  "赢钱", "注册送金", "赔率", "casino", "betting", "slots",
];

/** 通用诱导文案信号（弱权重，配合其他信号）。 */
export const LURE_TEXT = [
  "免费观看", "免费视频", "立即观看", "点击进入", "极速入口", "最新地址",
  "备用网址", "独家资源", "限时福利", "领取福利", "免费领取",
];

const WEIGHT = { adult: 3, gambling: 3, lure: 1 };
const SIGNAL_LISTS = { adult: ADULT_TEXT, gambling: GAMBLING_TEXT, lure: LURE_TEXT };

/* ------------------------------------------------------------------ *
 * 宿主语境归类
 * ------------------------------------------------------------------ */

/**
 * 从页面标题/正文样本推断宿主站点类别。
 * 自学习式：判当前访问的宿主而非域名库匹配（随机轮换域名也能归类）。
 * @param {{title?:string, text?:string, url?:string}} page 页面信息
 * @returns {{category:'adult'|'gambling'|'general', evidence:{adultHits:number, gamblingHits:number, textSampled:number}}}
 */
export function inferHostCategory(page) {
  const sample = `${page.title || ""}\n${page.text || ""}`.toLowerCase();
  const textLen = (page.text || "").length;
  const countHits = (list) => {
    let n = 0;
    for (const kw of list) {
      let idx = 0;
      const k = kw.toLowerCase();
      while ((idx = sample.indexOf(k, idx)) >= 0) {
        n++;
        idx += k.length;
      }
    }
    return n;
  };
  const adultHits = countHits(ADULT_TEXT);
  const gamblingHits = countHits(GAMBLING_TEXT);
  // 主体内容判定：关键词密度达到阈值才算该类站点（避免正文偶提即误判）。
  // 阈值随文本量自适应：长文本需要更多命中。
  const densityFloor = Math.max(4, Math.min(12, Math.floor(textLen / 2000)));
  let category = "general";
  if (adultHits >= densityFloor && adultHits > gamblingHits) {
    category = "adult";
  } else if (gamblingHits >= densityFloor) {
    category = "gambling";
  }
  return { category, evidence: { adultHits, gamblingHits, textSampled: textLen, densityFloor } };
}

/* ------------------------------------------------------------------ *
 * 候选评分与语境错位判定矩阵
 * ------------------------------------------------------------------ */

/**
 * 内容信号：在候选元素的可见文本/属性里找词库命中。
 * @returns {{score:number, hits:{kind:'adult'|'gambling'|'lure', word:string}[]}}
 */
export function contentSignals(cand) {
  const text = `${cand.text || ""} ${cand.alt || ""} ${cand.title || ""}`.toLowerCase();
  const hits = [];
  let score = 0;
  for (const kind of Object.keys(SIGNAL_LISTS)) {
    for (const kw of SIGNAL_LISTS[kind]) {
      if (text.includes(kw.toLowerCase())) {
        hits.push({ kind, word: kw });
        score += WEIGHT[kind];
      }
    }
  }
  // 分数封顶：文本重复刷词不应无限放大。
  return { score: Math.min(score, 12), hits };
}

/**
 * 结构指纹：插桩式广告块的结构证据。
 * @returns {{score:number, signals:string[]}}
 */
export function structureSignals(cand) {
  const signals = [];
  let score = 0;
  // 1) 横幅几何：宽高比悬殊 + 高度在横幅区间（无布局信息时由 child 传宽高）。
  if (cand.width > 0 && cand.height > 0) {
    const ratio = cand.width / cand.height;
    if (ratio >= 3 && cand.height >= 40 && cand.height <= 500) {
      signals.push("banner-geometry");
      score += 2;
    }
  }
  // 2) 语义插桩：独立块出现在内容流间隙（前后兄弟是内容语义块）。
  if (cand.insertedInFlow) {
    signals.push("inserted-in-content-flow");
    score += 2;
  }
  // 3) 外域跳转：落地与宿主不同源（广告跳转的典型形态）。
  if (cand.foreignLink) {
    signals.push("foreign-link");
    score += 1;
  }
  // 4) iframe 形态：第三方框架注入。
  if (cand.tag === "iframe") {
    signals.push("iframe-embed");
    score += 1;
  }
  return { score, signals };
}

/**
 * 语境错位判定矩阵（单项信号永不单独定罪）：
 *  - 内容信号(成人/赌博) + 宿主 general + 结构证据 ≥2 → kill
 *  - 内容信号强但结构证据不足 → flag（降权不删除，防误杀）
 *  - 宿主本身是 adult/gambling → 不干预（站点主内容）
 *  - 仅通用广告特征 → flag（Phase 1 保守：通用规则查杀后续版本接入）
 *
 * @param {{contentScore:number, structureScore:number}} signals
 * @param {'adult'|'gambling'|'general'} hostCategory
 * @returns {{verdict:'kill'|'flag'|'clean'|'skip-host', reason:string, confidence:number}}
 */
export function decide(signals, hostCategory) {
  // 宿主本身是此类站点：站内内容是主内容，不干预（用户主动访问）。
  if (hostCategory === "adult" || hostCategory === "gambling") {
    return { verdict: "skip-host", reason: "host-is-category-site(" + hostCategory + ")", confidence: 0 };
  }
  const hasContent = signals.contentScore >= 3; // 至少一条强信号
  if (hasContent && signals.structureScore >= 2) {
    // 三链交叉：内容 + 语境错位 + 结构插桩 → 确定性查杀。
    const confidence = Math.min(0.99, 0.6 + 0.08 * signals.contentScore + 0.08 * signals.structureScore);
    return { verdict: "kill", reason: "context-mismatch+structure", confidence };
  }
  if (hasContent) {
    // 内容强但结构弱：降权标记，不删除。
    return { verdict: "flag", reason: "content-signal-only", confidence: 0.5 };
  }
  if (signals.structureScore >= 3) {
    // 纯结构强证据但无内容信号：仅标记（通用广告规则留待后续版本）。
    return { verdict: "flag", reason: "structure-only", confidence: 0.4 };
  }
  return { verdict: "clean", reason: "no-signal", confidence: 0 };
}

/* ------------------------------------------------------------------ *
 * 批量扫描（child actor 传候选快照进来，或 Node 测试直接构造）
 * ------------------------------------------------------------------ */

/**
 * 扫描一批候选元素快照：先归宿主语境，再逐个判定。
 * @param {Array<object>} candidates 见 contentSignals/structureSignals 的字段
 * @param {{title?:string, text?:string, url?:string}} pageInfo 宿主页面信息
 * @returns {{hostCategory, hostEvidence, candidates:[{index, verdict, reason, confidence,
 *            contentSignals, structureSignals, evidence}], summary:{kill,flag,clean,skip}}}
 */
export function scanCandidates(candidates, pageInfo) {
  const host = inferHostCategory(pageInfo || {});
  const out = [];
  const summary = { kill: 0, flag: 0, clean: 0, skip: 0 };
  (Array.isArray(candidates) ? candidates : []).forEach((cand, i) => {
    const cs = contentSignals(cand);
    const ss = structureSignals(cand);
    const d = decide({ contentScore: cs.score, structureScore: ss.score }, host.category);
    if (d.verdict === "kill") summary.kill++;
    else if (d.verdict === "flag") summary.flag++;
    else if (d.verdict === "skip-host") summary.skip++;
    else summary.clean++;
    out.push({
      index: i,
      verdict: d.verdict,
      reason: d.reason,
      confidence: d.confidence,
      contentSignals: cs,
      structureSignals: ss,
      evidence: [...cs.hits.map((h) => "text:" + h.kind + ":" + h.word), ...ss.signals],
    });
  });
  return { hostCategory: host.category, hostEvidence: host.evidence, candidates: out, summary };
}

/* ------------------------------------------------------------------ *
 * 无布局环境的候选提取（内核 DOMParser / Node 单测用）
 * ------------------------------------------------------------------ */

/**
 * 从 HTML 文本提取插桩式广告候选（块级 <a><img> / <iframe>）。
 * 真实布局几何由 child actor 用 getBoundingClientRect 提供；此处用
 * img 宽高属性近似（无属性则填 0，几何信号自动缺失、由文本/结构兜底）。
 * @returns {Array<object>} candidates
 */
export function extractCandidatesFromHTML(htmlText) {
  const text = typeof htmlText === "string" ? htmlText : "";
  const out = [];
  // 块级 <a ...><img ...></a>（img 可在 a 内任意位置）
  const anchorRe = /<a\b([^>]*)>(\s*<img\b[^>]*>[\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(text)) !== null) {
    const aAttrs = m[1] || "";
    const inner = m[2] || "";
    const hrefM = /\bhref\s*=\s*["']([^"']*)["']/i.exec(aAttrs);
    const imgM = /<img\b([^>]*)>/i.exec(inner);
    const imgAttrs = imgM ? imgM[1] : "";
    const altM = /\balt\s*=\s*["']([^"']*)["']/i.exec(imgAttrs);
    const titleM = /\btitle\s*=\s*["']([^"']*)["']/i.exec(aAttrs + " " + imgAttrs);
    const wM = /\bwidth\s*=\s*["']?(\d+)/i.exec(imgAttrs);
    const hM = /\bheight\s*=\s*["']?(\d+)/i.exec(imgAttrs);
    const srcM = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(imgAttrs);
    out.push({
      tag: "a-img",
      text: (inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") || "").trim().slice(0, 200),
      alt: altM ? altM[1] : "",
      title: titleM ? titleM[1] : "",
      href: hrefM ? hrefM[1] : "",
      imgSrc: srcM ? srcM[1] : "",
      width: wM ? Number(wM[1]) : 0,
      height: hM ? Number(hM[1]) : 0,
      insertedInFlow: false, // 由调用方按上下文标记；纯 HTML 提取默认未知
      foreignLink: true,     // 无宿主信息时保守视为外链（由 child 修正）
    });
    if (out.length >= 100) break;
  }
  // <iframe> 候选
  const iframeRe = /<iframe\b([^>]*)>/gi;
  while ((m = iframeRe.exec(text)) !== null) {
    const attrs = m[1] || "";
    const srcM = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const wM = /\bwidth\s*=\s*["']?(\d+)/i.exec(attrs);
    const hM = /\bheight\s*=\s*["']?(\d+)/i.exec(attrs);
    out.push({
      tag: "iframe",
      text: "",
      alt: "",
      title: "",
      href: srcM ? srcM[1] : "",
      imgSrc: "",
      width: wM ? Number(wM[1]) : 0,
      height: hM ? Number(hM[1]) : 0,
      insertedInFlow: false,
      foreignLink: true,
    });
    if (out.length >= 150) break;
  }
  return out;
}

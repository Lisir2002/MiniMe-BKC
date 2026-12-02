// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxScripts — 核外脚本迁移层（宿主侧适配）。
 *
 * 定位：把内核中"纯算法、可外移"的逻辑迁入容器沙箱执行。首个迁移项
 * 是 AdShield 词库批量判定（离线审计场景：对采集管线沉淀的页面文本
 * 批量跑词库判定）。词库直接从内核 BKCAdShield.sys.mjs 导出——
 * 同源同权重，guest 判定结果可与宿主 contentSignals 逐分比对回归。
 *
 * 红线对应：词库本地打包、本地运行；判定会话不接网络（allowlist 为空
 * 即默认拒绝），不上传任何页面数据。
 */

const SCRIPTS_BASE = "moz-src:///toolkit/components/bkc-sandbox/scripts/";
// 词库唯一真源：内核 AdShield 纯策略模块（ adult/gambling/lure 三张词表）
const ADSHIELD_RULES_URI =
  "moz-src:///toolkit/components/bkc-collector/content/BKCAdShield.sys.mjs";

const scriptCache = new Map();

/**
 * 读取随内核分发的 guest 脚本（moz-src://，进程内缓存）。
 * 读取用 scriptableInputStream——本构建下已验证的同步通道。
 */
export function readGuestScript(name) {
  if (scriptCache.has(name)) {
    return scriptCache.get(name);
  }
  const { NetUtil } = ChromeUtils.importESModule(
    "resource://gre/modules/NetUtil.sys.mjs"
  );
  const chan = NetUtil.newChannel({
    uri: SCRIPTS_BASE + name,
    loadUsingSystemPrincipal: true,
  });
  const stream = chan.open();
  try {
    const sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
      Ci.nsIScriptableInputStream
    );
    sis.init(stream);
    const data = sis.read(stream.available());
    sis.close();
    scriptCache.set(name, data);
    return data;
  } finally {
    stream.close();
  }
}

/**
 * 词库加载（唯一真源 = 内核 AdShield 词表，guest 不自带副本）。
 */
export function loadAdShieldLexicon() {
  const rules = ChromeUtils.importESModule(ADSHIELD_RULES_URI);
  return {
    adult: [...rules.ADULT_TEXT],
    gambling: [...rules.GAMBLING_TEXT],
    lure: [...rules.LURE_TEXT],
  };
}

/**
 * 构建判定协议 stdin。样本字段中的 tab/换行统一压成空格，
 * 保证行式协议不被注入破坏。
 *
 * @param {object} lexicon loadAdShieldLexicon() 结果
 * @param {Array<{id?:string, text?:string, alt?:string, title?:string}>} samples
 * @returns {string}
 */
export function buildJudgeStdin(lexicon, samples) {
  const clean = s => String(s ?? "").replace(/[\t\n\r]+/g, " ");
  const lines = ["===LEXICON==="];
  for (const [kind, words] of Object.entries(lexicon)) {
    for (const w of words) {
      lines.push(kind + "\t" + clean(w));
    }
  }
  lines.push("===SAMPLES===");
  (samples || []).forEach((s, i) => {
    lines.push([
      clean(s.id) || `s${i + 1}`,
      clean(s.text),
      clean(s.alt),
      clean(s.title),
    ].join("\t"));
  });
  lines.push("===END===", "");
  return lines.join("\n");
}

/**
 * 一键运行 AdShield 词库批量判定。
 *
 * @param {BKCSandboxSession} session createBKCSandboxSession() 产物
 * @param {Array} samples 待判样本（见 buildJudgeStdin）
 * @param {object} [opts] timeoutMs / memoryLimitMB 覆盖
 * @returns {Promise<{ok:boolean, results?:Array, summary?:object,
 *                     record:object}>}
 */
export async function runAdShieldJudge(session, samples, opts = {}) {
  const script = readGuestScript("adshield-judge.sh");
  const stdin = buildJudgeStdin(loadAdShieldLexicon(), samples);
  const record = await session.run({
    name: opts.name ?? "adshield-judge",
    distro: opts.distro ?? "alpine",
    // 脚本经 argv 传入（全 ASCII），stdin 只承载词库+样本数据
    entry: ["sh", "-c", script],
    stdin,
    allowlist: [], // 纯本地判定：断网（默认拒绝，红线落地）
    timeoutMs: opts.timeoutMs ?? 60000,
    memoryLimitMB: opts.memoryLimitMB,
  });
  if (record.exitCode !== 0) {
    return { ok: false, record };
  }
  const results = record.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(line => JSON.parse(line));
  const summary = { ad: 0, suspect: 0, weak: 0, clean: 0 };
  for (const r of results) {
    if (summary[r.verdict] !== undefined) {
      summary[r.verdict]++;
    }
  }
  return { ok: true, results, summary, record };
}

/* ------------------------------------------------------------------ *
 * Python 工具链：采集快照结构化提取器（py-collector 会话）
 * ------------------------------------------------------------------ */

// apk 包仓库唯一出站域名（py 安装用，http 端点；数据经 stdin 进、
// JSON 出，不外泄；APKINDEX RSA 签名保证内容完整性）
const PY_BOOTSTRAP_ALLOWLIST = ["mirrors.aliyun.com"];

/**
 * 运行 python 采集提取器：HTML in -> 结构化 JSON out。
 *
 * 会话形态（一次性）：
 *   sh -c <bootstrap> bkc-py <collect-extract.py 源码>   （argv 三段）
 *   stdin = HTML 全文；bootstrap 会话内 sudo apk add python3 后 exec。
 * 典型耗时：python 安装 ~5s（aarch64 模拟）+ 提取毫秒级。
 *
 * @param {BKCSandboxSession} session
 * @param {string} html HTML 快照全文（≤512KB，超出请截断）
 * @param {object} [opts] timeoutMs / memoryLimitMB / name 覆盖
 * @returns {Promise<{ok:boolean, extraction?:object, record:object}>}
 */
export async function runCollectorExtract(session, html, opts = {}) {
  if (typeof html !== "string") {
    throw new Error("BKC sandbox scripts: html must be a string");
  }
  if (html.length > 512 * 1024) {
    throw new Error("BKC sandbox scripts: html exceeds 512KB limit");
  }
  const bootstrap = readGuestScript("py-collector-bootstrap.sh");
  const pySource = readGuestScript("collect-extract.py");
  const record = await session.run({
    name: opts.name ?? "collector-extract",
    distro: opts.distro ?? "alpine",
    entry: ["sh", "-c", bootstrap, "bkc-py", pySource],
    stdin: html,
    allowlist: [...PY_BOOTSTRAP_ALLOWLIST], // 仅包仓库出站
    timeoutMs: opts.timeoutMs ?? 180000,
    memoryLimitMB: opts.memoryLimitMB ?? 512, // py 安装 + tmpfs 开销较重
  });
  if (record.exitCode !== 0) {
    return { ok: false, record };
  }
  let extraction;
  try {
    extraction = JSON.parse(record.stdout.trim().split("\n").pop() ?? "");
  } catch (e) {
    return { ok: false, record, parseError: String(e.message ?? e) };
  }
  return { ok: true, extraction, record };
}

/* ------------------------------------------------------------------ *
 * 图像通道：内核解码帧 → shm → guest 像素统计（设计稿 §4）
 * ------------------------------------------------------------------ */

/**
 * 运行图像统计/判定：宿主帧源经内容流中枢写 /dev/shm/bkc-img，
 * guest 侧 image-stats.sh（busybox od+awk，无 python 依赖）出统计
 * JSON。判定在 guest、数据不出设备（词库本地红线延伸到像素维度）。
 *
 * @param {BKCSandboxSession} session
 * @param {object} spec { source?: "raw"|"synthetic", width, height, rgba? }
 *   source="raw" 时 rgba 必须是 w*h*4 的 Uint8Array
 * @param {object} [opts] timeoutMs / memoryLimitMB / name 覆盖
 * @returns {Promise<{ok:boolean, stats?:object, record:object}>}
 */
export async function runImageStats(session, spec, opts = {}) {
  const script = readGuestScript("image-stats.sh");
  const record = await session.run({
    name: opts.name ?? "image-stats",
    distro: opts.distro ?? "alpine",
    // 脚本经 argv 传入（全 ASCII）；宽高作为 argv，帧数据走 shm 通道
    entry: ["sh", "-c", script, "bkc-imgstats",
      String(spec.width), String(spec.height)],
    imageJudge: {
      source: spec.source ?? "raw",
      width: spec.width,
      height: spec.height,
      ...(spec.rgba ? { rgba: spec.rgba } : {}),
    },
    allowlist: [], // 判定断网：默认拒绝红线
    timeoutMs: opts.timeoutMs ?? 60000,
    // alpine 引导 + 判定脚本实测 RSS 峰值 ~354MB，256 默认配额会被
    // 防御性击杀——编排层默认 512（与 py 工具链先例一致，可覆盖）
    memoryLimitMB: opts.memoryLimitMB ?? 512,
  });
  if (record.exitCode !== 0) {
    return { ok: false, record };
  }
  let stats;
  try {
    stats = JSON.parse(record.stdout.trim().split("\n").pop() ?? "");
  } catch (e) {
    return { ok: false, record, parseError: String(e.message ?? e) };
  }
  if (!stats.ok) {
    return { ok: false, stats, record };
  }
  return { ok: true, stats, record };
}

/* ------------------------------------------------------------------ *
 * 音频通道族（设计稿 v2 §3-§5）：连续流判定 / 样本池预处理 / 事件脉冲
 * ------------------------------------------------------------------ */

const {
  renderAudioSource, pcm16FromBytes, recomputePcmStats, computeEventStats,
  computeSamplePrep, AUDIO_EVENT_RING_BYTES, AUDIO_EVENT_RECORD_BYTES,
} = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAudio.sys.mjs"
);

function ringDataBytes() {
  const kb = Services.prefs.getIntPref(
    "bkc.sandbox.audio.ringKB", 4 * 1024
  );
  return Math.min(kb * 1024, 4 * 1024 * 1024);
}

/** 浮点近似相等（guest printf 舍入容差）。 */
function approx(a, b, eps) {
  return Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
}

function firstJson(stdout) {
  const lines = String(stdout ?? "").trim().split("\n").filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

/**
 * 运行连续流 PCM 统计判定（通道 A）：宿主源 → 内容流中枢写
 * /dev/shm/bkc-audio → guest audio-stats.sh → 与宿主复算逐值比对。
 *
 * @param {BKCSandboxSession} session
 * @param {object} spec { source?, sampleRate?, channels?, frameSamples?,
 *                        frames, windowFrames?, tone?, freq?, amplitude?,
 *                        seed?, pcm? }（经宿主 manifest 校验的 audioJudge 项）
 * @param {object} [opts] timeoutMs / memoryLimitMB / name 覆盖
 * @returns {Promise<{ok:boolean, match?:boolean, stats?:object,
 *                     hostExpect?:object, record:object}>}
 *   match=true 表示 guest 统计与宿主复算逐值一致（浮点按容差）。
 */
export async function runAudioStats(session, spec, opts = {}) {
  const script = readGuestScript("audio-stats.sh");
  const frameBytes = spec.frameSamples * spec.channels * 2;
  const capacity = Math.floor(ringDataBytes() / frameBytes);
  const retained = Math.min(spec.frames, capacity);
  const window = Math.min(spec.windowFrames ?? spec.frames, retained);
  const record = await session.run({
    name: opts.name ?? "audio-stats",
    distro: opts.distro ?? "alpine",
    entry: ["sh", "-c", script, "bkc-audstats",
      String(spec.sampleRate), String(spec.channels),
      String(spec.frameSamples), String(retained), String(window)],
    audioJudge: [{ ...spec }],
    allowlist: [], // 判定断网：默认拒绝红线
    timeoutMs: opts.timeoutMs ?? 60000,
    memoryLimitMB: opts.memoryLimitMB ?? 512, // 与图像通道同配额先例
  });
  if (record.exitCode !== 0) {
    return { ok: false, record };
  }
  let stats;
  try {
    stats = firstJson(record.stdout);
  } catch (e) {
    return { ok: false, record, parseError: String(e.message ?? e) };
  }
  if (!stats.ok) {
    return { ok: false, stats, record };
  }
  // 宿主复算：窗口 = 保留帧的最近 window 帧
  const pcm = renderAudioSource(spec);
  const winPcm = pcm16FromBytes(
    pcm.subarray((spec.frames - window) * frameBytes)
  );
  const hostExpect = {
    ...recomputePcmStats(winPcm),
    sampleRate: spec.sampleRate, channels: spec.channels,
    frameSamples: spec.frameSamples, windowFrames: window,
  };
  const match = stats.frames === hostExpect.windowFrames &&
    stats.samples === hostExpect.samples && stats.peak === hostExpect.peak &&
    approx(stats.rms, hostExpect.rms, 1e-6) &&
    approx(stats.zeroCrossRate, hostExpect.zeroCrossRate, 1e-6) &&
    approx(stats.silenceRatio, hostExpect.silenceRatio, 1e-6) &&
    approx(stats.dcOffset, hostExpect.dcOffset, 1e-6);
  return { ok: true, match, stats, hostExpect, record };
}

/**
 * 运行事件脉冲统计判定（通道 C）：事件规范化写 /dev/shm/bkc-events →
 * guest event-stats.sh → 与宿主复算比对。
 *
 * @param {object} spec { windowMs?, concurrencyBudget?, events: [...] }
 * @param {object} [opts] timeoutMs / memoryLimitMB / name 覆盖
 * @returns {Promise<{ok:boolean, match?:boolean, stats?:object,
 *                     hostExpect?:object, record:object}>}
 */
export async function runEventStats(session, spec, opts = {}) {
  const script = readGuestScript("event-stats.sh");
  const capacity = Math.floor(AUDIO_EVENT_RING_BYTES / AUDIO_EVENT_RECORD_BYTES);
  const retained = Math.min(spec.events.length, capacity);
  const record = await session.run({
    name: opts.name ?? "event-stats",
    distro: opts.distro ?? "alpine",
    entry: ["sh", "-c", script, "bkc-evstats",
      String(spec.windowMs ?? 1000), String(spec.concurrencyBudget ?? 8)],
    audioEvents: { ...spec },
    allowlist: [],
    timeoutMs: opts.timeoutMs ?? 60000,
    memoryLimitMB: opts.memoryLimitMB ?? 512,
  });
  if (record.exitCode !== 0) {
    return { ok: false, record };
  }
  let stats;
  try {
    stats = firstJson(record.stdout);
  } catch (e) {
    return { ok: false, record, parseError: String(e.message ?? e) };
  }
  if (!stats.ok) {
    return { ok: false, stats, record };
  }
  const kept = spec.events.slice(spec.events.length - retained);
  const hostExpect = computeEventStats(kept, spec.windowMs ?? 1000);
  const match = stats.events === hostExpect.events &&
    stats.spanMs === hostExpect.spanMs &&
    stats.peakConcurrent === hostExpect.peakConcurrent &&
    stats.loudnessSum === hostExpect.loudnessSum &&
    approx(stats.eventRate, hostExpect.eventRate, 1e-3) &&
    JSON.stringify(stats.priorityHistogram) ===
      JSON.stringify(hostExpect.priorityHistogram);
  return { ok: true, match, stats, hostExpect, record };
}

/**
 * 运行样本池离线预处理（通道 B）：样本挂载进 guest → audio-prep.sh 出
 * 增益表/静音裁剪点 → 与宿主复算比对。
 *
 * @param {BKCSandboxSession} session
 * @param {object} spec { guestPath, sampleRate?, channels?,
 *                        files: [{name, bytes}] }（audioSamples 单挂载项）
 * @param {object} [opts] timeoutMs / memoryLimitMB / name 覆盖
 * @returns {Promise<{ok:boolean, match?:boolean, results?:object[],
 *                     hostExpect?:object[], record:object}>}
 */
export async function runAudioPrep(session, spec, opts = {}) {
  const script = readGuestScript("audio-prep.sh");
  const names = spec.files.map(f => f.name);
  const sampleRate = spec.sampleRate ?? 48000;
  const channels = spec.channels ?? 1;
  const record = await session.run({
    name: opts.name ?? "audio-prep",
    distro: opts.distro ?? "alpine",
    entry: ["sh", "-c", script, "bkc-audioprep",
      String(sampleRate), String(channels), spec.guestPath, ...names],
    audioSamples: [{ guestPath: spec.guestPath,
      files: spec.files.map(f => ({ name: f.name, bytes: f.bytes })) }],
    allowlist: [],
    timeoutMs: opts.timeoutMs ?? 60000,
    memoryLimitMB: opts.memoryLimitMB ?? 512,
  });
  if (record.exitCode !== 0) {
    return { ok: false, record };
  }
  let results;
  try {
    results = String(record.stdout).trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line));
  } catch (e) {
    return { ok: false, record, parseError: String(e.message ?? e) };
  }
  if (results.some(r => !r.ok)) {
    return { ok: false, results, record };
  }
  const hostExpect = spec.files.map(f =>
    computeSamplePrep(pcm16FromBytes(f.bytes))
  );
  const match = results.length === hostExpect.length && results.every((r, i) => {
    const h = hostExpect[i];
    return r.file === spec.files[i].name && r.samples === h.samples &&
      r.peak === h.peak && r.silenceHead === h.silenceHead &&
      r.silenceTail === h.silenceTail &&
      approx(r.rms, h.rms, 1e-6) && approx(r.gain, h.gain, 1e-4);
  });
  return { ok: true, match, results, hostExpect, record };
}

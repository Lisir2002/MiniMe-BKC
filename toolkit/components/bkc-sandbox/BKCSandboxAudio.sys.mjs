// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxAudio — 音频加强流通道（设计稿 v2 §2-§5，纯通道实现）。
 *
 * 定位：第四类载荷的通道族。与图像/影像/文件同源四原则，但音频是
 * "时间问题"（延迟/抖动/时序）且有"形状问题"（连续流 ≠ 事件脉冲），
 * 故拆为两条通道形状：
 *
 *   A. 连续流判定 audioJudge（通话/音乐/视频声音）：
 *      PCM 帧 → shm 环形缓冲（元数据区 4KB + 数据区 ≤4MB）→ guest
 *      audio-stats.sh（od+awk 轻量特征）→ 宿主复算对照。
 *   C. 事件脉冲治理 audioEvents（游戏音效/UI 音）：
 *      16B 定长事件记录 → shm 事件环 → guest event-stats.sh（密度/
 *      并发/响度累积/优先级直方）→ 超预算审计（不实际限流）。
 *   B. 样本池预处理 audioSamples（音效资产）：
 *      PCM 样本 → MemoryFs 挂载 → guest audio-prep.sh 出增益表/静音
 *      裁剪点 → 主路径加载（离线一次性计算，不占实时预算）。
 *
 * 红线（设计稿 §0.4/§10）：
 *   - 音频实时主路径不进 guest（解码/播放/混音/AEC 留内核）
 *   - 覆盖是设计行为：audio.frame-overwritten / audio.event-overwritten
 *     审计显式化，绝不静默换样本
 *   - 事件治理不越界：guest 只给决策依据，触发调度/混音归 WebAudio
 *
 * 本文件尽量保持纯逻辑（broker 仅在 Source 生成与 pref 读取处触
 * Gecko 服务），全部统计公式有宿主复算对应实现（recomputePcmStats /
 * computeEventStats / computeSamplePrep），guest 与宿主逐值比对。
 */

// ---- 配额常量（设计稿 §2.2，pref 可调，硬上限封顶） ----------------------

export const AUDIO_RING_DATA_BYTES = 4 * 1024 * 1024; // A：数据区 ≤4MB
export const AUDIO_EVENT_RING_BYTES = 1024 * 1024;    // C：事件环 ≤1MB
export const AUDIO_EVENT_RECORD_BYTES = 16;           // 定长事件记录
export const AUDIO_META_BYTES = 4096;                 // 元数据区
export const AUDIO_MAX_FRAME_BYTES = 64 * 1024;       // 单帧 PCM ≤64KB
export const AUDIO_MAX_GEN_BYTES = 16 * 1024 * 1024;  // 单次生成总量 ≤16MB
export const AUDIO_MAX_WINDOW_FRAMES = 120;           // guest 单次判定窗口
export const AUDIO_MAX_EVENTS = 4096;                 // guest 单次事件判定上限
export const AUDIO_SAMPLE_QUOTA_BYTES = 16 * 1024 * 1024; // B：样本池 16MB
export const AUDIO_SILENCE_THRESH = 256;              // |v|<256（≈-42dBFS）算静音

const AUDIO_PREF_PREFIX = "bkc.sandbox.audio.";
const SDK_URI =
  "moz-src:///toolkit/components/bkc-sandbox/vendor/unkernel/dist/web.mjs";

function ringDataBytes() {
  const kb = Services.prefs.getIntPref(
    `${AUDIO_PREF_PREFIX}ringKB`, AUDIO_RING_DATA_BYTES / 1024
  );
  return Math.min(kb * 1024, AUDIO_RING_DATA_BYTES);
}

/** 源渲染（注册表查找，raw/synthetic 通吃）。Scripts 宿主复算复用。 */
export function renderAudioSource(spec) {
  const fn = gAudioSources.get(spec.source);
  if (!fn) throw new Error(`BKC audio: unknown audio source ${spec.source}`);
  return fn(spec);
}

// ---- 小端序字节助手 -------------------------------------------------------

function writeU32(buf, off, v) {
  buf[off] = v & 0xff;
  buf[off + 1] = (v >>> 8) & 0xff;
  buf[off + 2] = (v >>> 16) & 0xff;
  buf[off + 3] = (v >>> 24) & 0xff;
}

function writeU16(buf, off, v) {
  const u = ((v % 65536) + 65536) % 65536;
  buf[off] = u & 0xff;
  buf[off + 1] = (u >>> 8) & 0xff;
}

function writeI16(buf, off, v) {
  writeU16(buf, off, v);
}

function writeU64(buf, off, v) {
  // v < 2^53：逐字节除基精确（不用 BigInt，保持 guest/宿主公式同构）
  let rest = Math.floor(v);
  for (let i = 0; i < 8; i++) {
    buf[off + i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
}

/** PCM16 交错流 → Int16Array 视图（不拷贝，校验偶数长度）。 */
export function pcm16FromBytes(bytes) {
  if (!ArrayBuffer.isView(bytes) || bytes.length % 2 !== 0) {
    throw new Error("BKC audio: pcm bytes must be even-length typed array");
  }
  const n = bytes.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    let v = bytes[2 * i] | (bytes[2 * i + 1] << 8);
    if (v >= 32768) v -= 65536;
    out[i] = v;
  }
  return out;
}

// ---- 统计公式（guest 脚本的唯一真源，逐条对应） ---------------------------
//
// PCM 统计（窗口内全部样本，含各声道交错）：
//   rms            = sqrt(Σ v² / n)
//   peak           = max |v|
//   zeroCrossRate  = 符号翻转次数 / (n-1)；零按非负处理（v<0 与否判异）
//   silenceRatio   = count(|v| < 256) / n
//   dcOffset       = mean / 32768

export function recomputePcmStats(pcm) {
  const n = pcm.length;
  if (!n) return null;
  let sum2 = 0, sum = 0, peak = 0, zc = 0, sil = 0;
  let prev = pcm[0];
  for (let i = 0; i < n; i++) {
    const v = pcm[i];
    const a = v < 0 ? -v : v;
    sum2 += v * v;
    sum += v;
    if (a > peak) peak = a;
    if (a < AUDIO_SILENCE_THRESH) sil++;
    if (i > 0 && ((prev < 0) !== (v < 0))) zc++;
    prev = v;
  }
  return {
    samples: n,
    rms: Math.sqrt(sum2 / n),
    peak,
    zeroCrossRate: n > 1 ? zc / (n - 1) : 0,
    silenceRatio: sil / n,
    dcOffset: sum / n / 32768,
  };
}

/**
 * 事件统计（事件环窗口内全部保留事件，保持写入序）。
 *   spanMs         = maxTs - minTs
 *   eventRate      = spanMs>0 ? events / (spanMs/1000) : events
 *   peakConcurrent = max 一个 windowMs 桶内的事件数（floor(ts/windowMs) 分桶）
 *   loudnessSum    = Σ |gain|
 *   priorityHistogram = {"p<priority>": count, ...} 仅非零，升序
 */
export function computeEventStats(events, windowMs) {
  const n = events.length;
  if (!n) return null;
  let minTs = Infinity, maxTs = -Infinity, loudness = 0;
  const buckets = new Map();
  const pri = new Map();
  for (const e of events) {
    if (e.ts < minTs) minTs = e.ts;
    if (e.ts > maxTs) maxTs = e.ts;
    loudness += Math.abs(e.gain);
    const b = Math.floor(e.ts / windowMs);
    buckets.set(b, (buckets.get(b) ?? 0) + 1);
    const k = `p${e.priority}`;
    pri.set(k, (pri.get(k) ?? 0) + 1);
  }
  const histogram = {};
  [...pri.keys()].sort((a, b) =>
    parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10)
  ).forEach(k => { histogram[k] = pri.get(k); });
  const spanMs = maxTs - minTs;
  return {
    events: n,
    spanMs,
    eventRate: spanMs > 0 ? n / (spanMs / 1000) : n,
    peakConcurrent: Math.max(...buckets.values()),
    loudnessSum: loudness,
    priorityHistogram: histogram,
  };
}

/**
 * 样本预处理统计（通道 B：增益表 + 静音裁剪点）。
 *   silenceHead/Tail = 首/尾连续 |v|<256 的样本数（全静音 → head=n, tail=0）
 *   gain             = rms≥1 ? clamp(3000/rms, 0.25, 4.0) : 1.0（全静音不放大）
 */
export function computeSamplePrep(pcm) {
  const n = pcm.length;
  if (!n) return null;
  let sum2 = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(pcm[i]);
    sum2 += pcm[i] * pcm[i];
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum2 / n);
  const isSil = v => Math.abs(v) < AUDIO_SILENCE_THRESH;
  let head = 0;
  while (head < n && isSil(pcm[head])) head++;
  let tail = 0;
  if (head < n) {
    while (tail < n - head && isSil(pcm[n - 1 - tail])) tail++;
  } else {
    tail = 0; // 全静音：裁剪点语义 = 全部归 head
  }
  const gain = rms >= 1 ? Math.min(4.0, Math.max(0.25, 3000 / rms)) : 1.0;
  return { samples: n, rms, peak, silenceHead: head, silenceTail: tail, gain };
}

// ---- 合成音频源（dev 验证；确定性，期望值可离线复算） ----------------------

const gAudioSources = new Map();

/**
 * 注册音频源：async/同步 (spec) => Uint8Array（PCM16 交错小端）。
 * 生产 capture/mic 源（captureStream/getUserMedia）需完整浏览器上下文，
 * 落地后在此注册（设计稿 §10.2，降级可见不静默）。
 */
export function registerAudioSource(name, fn) {
  gAudioSources.set(name, fn);
}

/** LCG 伪随机（确定性白噪，seed 相同则逐样本一致）。 */
function lcgNoise(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 8) % 65536 - 32768;
  };
}

registerAudioSource("synthetic", spec => {
  const { frames, frameSamples, channels, sampleRate } = spec;
  const tone = spec.tone ?? "sine";
  const amp = spec.amplitude ?? 12000;
  const freq = spec.freq ?? 440;
  const out = new Uint8Array(frames * frameSamples * channels * 2);
  const noise = tone === "noise" ? lcgNoise(spec.seed ?? 12345) : null;
  let idx = 0;
  for (let f = 0; f < frames; f++) {
    for (let s = 0; s < frameSamples; s++) {
      const g = (f * frameSamples + s) / sampleRate;
      for (let c = 0; c < channels; c++) {
        let v = 0;
        if (tone === "sine") {
          v = Math.round(amp * Math.sin(2 * Math.PI * freq * g));
        } else if (tone === "noise") {
          v = noise();
        } // silence = 0
        const u = v < 0 ? v + 65536 : v;
        out[idx++] = u & 0xff;
        out[idx++] = (u >>> 8) & 0xff;
      }
    }
  }
  return out;
});

/** raw 源：调用方直供 PCM 字节（生产路径经内核解码产物传入）。 */
registerAudioSource("raw", spec => spec.pcm);

// ---- shm 布局序列化 ------------------------------------------------------

/**
 * 元数据区（4096B，小端）：
 *   0..5  magic "BKCAUD"   6  version=1   7  kind（1=PCM环 2=事件环）
 *   8..11 param0（frameBytes | recordBytes）   12..15 capacity（帧|事件）
 *   16..19 written（累计写入）  20..23 overwritten  24..27 retained
 *   28..31 param1（sampleRate | windowMs）     32..35 param2（channels | budget）
 *   36..39 param3（frameSamples | 0）          其余 0
 */
export function buildAudioMeta({ kind, param0, capacity, written, overwritten,
  retained, param1 = 0, param2 = 0, param3 = 0 }) {
  const meta = new Uint8Array(AUDIO_META_BYTES);
  const magic = "BKCAUD";
  for (let i = 0; i < magic.length; i++) meta[i] = magic.charCodeAt(i);
  meta[6] = 1;
  meta[7] = kind;
  writeU32(meta, 8, param0);
  writeU32(meta, 12, capacity);
  writeU32(meta, 16, written);
  writeU32(meta, 20, overwritten);
  writeU32(meta, 24, retained);
  writeU32(meta, 28, param1);
  writeU32(meta, 32, param2);
  writeU32(meta, 36, param3);
  return meta;
}

/**
 * PCM 环形缓冲写入：保留最近 capacity 帧（超出部分被覆盖并计数——
 * 覆盖是设计行为，上层必须以 audio.frame-overwritten 审计显式化）。
 *
 * @returns {{meta:Uint8Array, data:Uint8Array, retained:number,
 *            overwritten:number}}
 */
export function buildPcmRing(pcmBytes, { frameBytes, capacityFrames, sampleRate,
  channels, frameSamples }) {
  const frames = frameBytes > 0 ? Math.floor(pcmBytes.length / frameBytes) : 0;
  if (pcmBytes.length !== frames * frameBytes) {
    throw new Error("BKC audio: pcm size not frame-aligned");
  }
  const capacity = Math.max(1, Math.floor(capacityFrames));
  const retained = Math.min(frames, capacity);
  const overwritten = frames - retained;
  // 保留最近 retained 帧（原序）：等同环形缓冲回绕后的逻辑视图
  const data = pcmBytes.subarray((frames - retained) * frameBytes);
  const meta = buildAudioMeta({
    kind: 1, param0: frameBytes, capacity, written: frames,
    overwritten, retained, param1: sampleRate, param2: channels,
    param3: frameSamples,
  });
  return { meta, data, retained, overwritten };
}

/**
 * 事件环写入：16B 定长记录，超出 capacity 覆盖最旧事件并计数。
 *
 * @returns {{meta:Uint8Array, data:Uint8Array, retained:number,
 *            overwritten:number}}
 */
export function buildEventRing(events, { capacity, windowMs, budget }) {
  const cap = Math.max(1, Math.floor(capacity));
  const retained = Math.min(events.length, cap);
  const overwritten = events.length - retained;
  const kept = events.slice(events.length - retained);
  const data = new Uint8Array(retained * AUDIO_EVENT_RECORD_BYTES);
  let off = 0;
  for (const e of kept) {
    writeU16(data, off, e.sampleId);                   // 0..1 sampleId u16
    writeI16(data, off + 2, e.gain);                   // 2..3 gain i16
    writeI16(data, off + 4, e.pan);                    // 4..5 pan i16
    writeU64(data, off + 6, e.ts);                     // 6..13 ts u64
    data[off + 14] = e.priority & 0xff;                // 14 priority u8
    data[off + 15] = 0;                                // 15 pad
    off += AUDIO_EVENT_RECORD_BYTES;
  }
  const meta = buildAudioMeta({
    kind: 2, param0: AUDIO_EVENT_RECORD_BYTES, capacity: cap,
    written: events.length, overwritten, retained,
    param1: windowMs, param2: budget, param3: 0,
  });
  return { meta, data, retained, overwritten };
}

// ---- manifest 校验（Host normalizeManifest 委托） -------------------------
//
// audioJudge:    [{name?, source?, sampleRate?, channels?, frameSamples?,
//                  frames?, windowFrames?, tone?, freq?, amplitude?, seed?,
//                  pcm?}]                                ≤4 路
// audioEvents:   {windowMs?, concurrencyBudget?, events: [...]}   ≤1 组
// audioSamples:  [{guestPath, files: [{name, bytes|url, sha256?,
//                  allowHosts?}]}]                        ≤2 挂载

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function normJudgeSpec(raw, idx) {
  const spec = {
    name: raw.name ?? `audio${idx + 1}`,
    source: raw.source ?? "raw",
    sampleRate: raw.sampleRate ?? 48000,
    channels: raw.channels ?? 1,
    frameSamples: raw.frameSamples ?? 960,
    tone: raw.tone ?? "sine",
    freq: raw.freq ?? 440,
    amplitude: raw.amplitude ?? 12000,
    seed: raw.seed ?? 12345,
  };
  if (!isInt(spec.sampleRate, 8000, 192000)) {
    throw new Error("BKC sandbox: audioJudge.sampleRate must be in [8000,192000]");
  }
  if (!isInt(spec.channels, 1, 2)) {
    throw new Error("BKC sandbox: audioJudge.channels must be in [1,2]");
  }
  if (!isInt(spec.frameSamples, 1, 16384)) {
    throw new Error("BKC sandbox: audioJudge.frameSamples must be in [1,16384]");
  }
  const frameBytes = spec.frameSamples * spec.channels * 2;
  if (frameBytes > AUDIO_MAX_FRAME_BYTES) {
    throw new Error(
      `BKC sandbox: audioJudge frame over ${AUDIO_MAX_FRAME_BYTES}B cap ` +
      `(frameSamples*channels*2=${frameBytes})`
    );
  }
  if (!isInt(raw.frames, 1, 1048576)) {
    throw new Error("BKC sandbox: audioJudge.frames must be in [1,1048576]");
  }
  spec.frames = raw.frames;
  if (raw.frames * frameBytes > AUDIO_MAX_GEN_BYTES) {
    throw new Error(
      `BKC sandbox: audioJudge total PCM over ${AUDIO_MAX_GEN_BYTES}B generation cap`
    );
  }
  spec.windowFrames = raw.windowFrames ?? Math.min(raw.frames, AUDIO_MAX_WINDOW_FRAMES);
  if (!isInt(spec.windowFrames, 1, AUDIO_MAX_WINDOW_FRAMES) ||
      spec.windowFrames > spec.frames) {
    throw new Error(
      `BKC sandbox: audioJudge.windowFrames must be in [1,${AUDIO_MAX_WINDOW_FRAMES}] ` +
      "and ≤ frames"
    );
  }
  if (spec.source === "raw") {
    if (!ArrayBuffer.isView(raw.pcm)) {
      throw new Error("BKC sandbox: audioJudge source=raw needs pcm typed array");
    }
    if (raw.pcm.length !== spec.frames * frameBytes) {
      throw new Error(
        "BKC sandbox: audioJudge.pcm length must equal frames*frameSamples*channels*2"
      );
    }
    spec.pcm = raw.pcm;
  } else if (spec.source !== "synthetic") {
    throw new Error(
      `BKC sandbox: unknown audio source ${spec.source}（已注册源见 registerAudioSource）`
    );
  }
  if (!["sine", "silence", "noise"].includes(spec.tone)) {
    throw new Error("BKC sandbox: audioJudge.tone must be sine|silence|noise");
  }
  if (!isInt(spec.freq, 1, 20000) || !isInt(spec.amplitude, 1, 32767)) {
    throw new Error("BKC sandbox: audioJudge.freq/amplitude out of range");
  }
  spec.frameBytes = frameBytes;
  return spec;
}

export function normalizeAudioSpecs(raw) {
  const out = {};
  let judges = raw.audioJudge ?? [];
  if (!Array.isArray(judges) || judges.length > 4) {
    throw new Error("BKC sandbox: audioJudge must be an array of ≤4 entries");
  }
  if (judges.length) {
    out.audioJudge = judges.map((j, i) => normJudgeSpec(j ?? {}, i));
    const names = new Set(out.audioJudge.map(s => s.name));
    if (names.size !== out.audioJudge.length) {
      throw new Error("BKC sandbox: audioJudge has duplicate names");
    }
  }
  if (raw.audioEvents != null) {
    const ev = raw.audioEvents;
    if (!ev || typeof ev !== "object" || !Array.isArray(ev.events) ||
        ev.events.length < 1 || ev.events.length > AUDIO_MAX_EVENTS) {
      throw new Error(
        `BKC sandbox: audioEvents.events must be an array of 1-${AUDIO_MAX_EVENTS}`
      );
    }
    const norm = {
      name: ev.name ?? "events",
      windowMs: ev.windowMs ?? 1000,
      concurrencyBudget: ev.concurrencyBudget ?? 8,
      events: ev.events.map(e => {
        if (!e || typeof e !== "object") {
          throw new Error("BKC sandbox: audioEvents event must be an object");
        }
        const rec = {
          sampleId: e.sampleId ?? 0,
          gain: e.gain ?? 0,
          pan: e.pan ?? 0,
          ts: e.ts,
          priority: e.priority ?? 0,
        };
        if (!isInt(rec.sampleId, 0, 65535) || !isInt(rec.gain, -32768, 32767) ||
            !isInt(rec.pan, -32768, 32767) || !isInt(rec.priority, 0, 255)) {
          throw new Error(
            "BKC sandbox: audioEvents fields out of range " +
            "(sampleId[0,65535] gain/pan i16 priority[0,255])"
          );
        }
        if (typeof rec.ts !== "number" || !Number.isFinite(rec.ts) ||
            rec.ts < 0 || rec.ts > Number.MAX_SAFE_INTEGER) {
          throw new Error("BKC sandbox: audioEvents.ts must be finite ms ≥0");
        }
        return rec;
      }),
    };
    if (!isInt(norm.windowMs, 10, 60000)) {
      throw new Error("BKC sandbox: audioEvents.windowMs must be in [10,60000]");
    }
    if (!isInt(norm.concurrencyBudget, 1, 10000)) {
      throw new Error(
        "BKC sandbox: audioEvents.concurrencyBudget must be in [1,10000]"
      );
    }
    out.audioEvents = norm;
  }
  if (raw.audioSamples != null) {
    let mounts = raw.audioSamples;
    if (!Array.isArray(mounts) || mounts.length > 2) {
      throw new Error("BKC sandbox: audioSamples must be an array of ≤2 entries");
    }
    out.audioSamples = mounts.map(m => {
      if (!m || typeof m.guestPath !== "string" || !/^\/mnt\/[\w.-]+$/.test(m.guestPath)) {
        throw new Error("BKC sandbox: audioSamples.guestPath must be an /mnt/… path");
      }
      if (!Array.isArray(m.files) || m.files.length < 1 || m.files.length > 8) {
        throw new Error("BKC sandbox: audioSamples.files must have 1-8 entries");
      }
      const files = m.files.map(f => {
        if (!f || typeof f.name !== "string" || !/^[\w.-]+$/.test(f.name)) {
          throw new Error("BKC sandbox: audioSamples file name must be [\\w.-]+");
        }
        const norm = { name: f.name, allowHosts: f.allowHosts ?? [],
          ...(f.sha256 !== undefined ? { sha256: f.sha256 } : {}) };
        if (f.bytes !== undefined) {
          if (!ArrayBuffer.isView(f.bytes)) {
            throw new Error(
              "BKC sandbox: audioSamples.bytes must be a typed array（PCM16）"
            );
          }
          norm.bytes = f.bytes;
        } else if (typeof f.url === "string") {
          norm.url = f.url;
        } else {
          throw new Error("BKC sandbox: audioSamples file needs bytes or url");
        }
        if (f.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(f.sha256)) {
          throw new Error("BKC sandbox: sha256 must be a 64-hex string");
        }
        return norm;
      });
      const names = new Set(files.map(f => f.name));
      if (names.size !== files.length) {
        throw new Error("BKC sandbox: audioSamples has duplicate file names");
      }
      return { guestPath: m.guestPath, files };
    });
    const paths = new Set(out.audioSamples.map(m => m.guestPath));
    if (paths.size !== out.audioSamples.length) {
      throw new Error("BKC sandbox: audioSamples has duplicate guestPath");
    }
  }
  return out;
}

// ---- 音频通道中枢 --------------------------------------------------------

/**
 * 会话级音频通道中枢。由 BKCSandboxContent（内容流中枢）持有（设计稿
 * §2：复用分类记账层，audio 为新增维度）：
 *   prepare()      —— 源产出 PCM/样本裁决/事件规范化（同步；源可异步）
 *   getBootOptions —— shm 开关与样本池 mounts（chromeKernelFactory 消费）
 *   inject(vm)     —— PCM 环/事件环写 /dev/shm + 宿主复算事实（exec 前）
 *   diagnostics    —— audio 计量事实（进 Session diagnostics.content.audio）
 *
 * @param {object} opts
 * @param {object} opts.manifest 含 audioJudge/audioEvents/audioSamples 的 manifest
 * @param {Function} opts.audit 审计回调
 */
export function createAudioBroker({ manifest, audit }) {
  const judges = manifest.audioJudge ?? [];
  const eventsSpec = manifest.audioEvents ?? null;
  const sampleMounts = manifest.audioSamples ?? [];
  const state = {
    judges: 0, frames: 0, bytes: 0, overwritten: 0,
    events: 0, eventOverwritten: 0, throttled: 0,
    samples: 0, sampleBytes: 0,
  };
  const facts = { judge: new Map(), events: null, samples: new Map() };
  const mounts = []; // { guestPath, memfs }
  const emit = (event, detail) => audit({ event, ...detail });

  /** 单样本裁决：bytes/url 源 + sha256 校验 + 16MB 池配额。拒绝留证。 */
  function admitSample(f, quotaLeft) {
    if (f.bytes !== undefined) {
      if (f.bytes.length > quotaLeft) {
        emit("audio.denied", { kind: "sample", target: f.name,
          reason: "over-sample-pool-quota" });
        return null;
      }
      return f.bytes;
    }
    // url 源：与文件通道同一 pref 总门控 + allowHosts + 下载 + 校验
    const { hostDownloadBytes, sha256Hex } = ChromeUtils.importESModule(
      "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxContent.sys.mjs"
    );
    if (!Services.prefs.getBoolPref(
      "bkc.sandbox.content.fileChannel.enabled", false
    )) {
      emit("audio.denied", { kind: "sample", target: f.name,
        reason: "fileChannel disabled by pref" });
      return null;
    }
    const host = (() => {
      try { return Services.io.newURI(f.url).host; } catch { return null; }
    })();
    if (!host || !(f.allowHosts ?? []).includes(host)) {
      emit("audio.denied", { kind: "sample", target: f.name,
        reason: `host ${host ?? "?"} not in allowHosts` });
      return null;
    }
    let bytes;
    try {
      bytes = hostDownloadBytes(f.url);
    } catch (e) {
      emit("audio.denied", { kind: "sample", target: f.name,
        reason: `download failed: ${String(e?.message ?? e).slice(0, 80)}` });
      return null;
    }
    if (bytes.length > quotaLeft) {
      emit("audio.denied", { kind: "sample", target: f.name,
        reason: "over-sample-pool-quota after download" });
      return null;
    }
    if (f.sha256 && sha256Hex(bytes) !== f.sha256) {
      emit("audio.denied", { kind: "sample", target: f.name,
        reason: "sha256 mismatch" });
      return null;
    }
    return bytes;
  }

  return {
    /** 源产出 + 样本池裁决。拒绝逐条留证，不阻塞其余条目。 */
    async prepare() {
      const sdk = ChromeUtils.importESModule(SDK_URI);
      let quotaLeft = AUDIO_SAMPLE_QUOTA_BYTES;
      for (const m of sampleMounts) {
        const memfs = new sdk.MemoryFs();
        let served = 0;
        for (const f of m.files) {
          const bytes = admitSample(f, quotaLeft);
          if (!bytes) continue;
          quotaLeft -= bytes.length;
          state.samples++;
          state.sampleBytes += bytes.length;
          memfs.writeFile(f.name, bytes);
          emit("audio.sample-served", { guestPath: m.guestPath,
            name: f.name, bytes: bytes.length });
          served++;
        }
        if (served) mounts.push({ guestPath: m.guestPath, memfs });
      }
    },

    /** 内核启动选项（与内容流中枢合并）。 */
    getBootOptions() {
      const opts = {};
      if (judges.length || eventsSpec) {
        opts.shm = true;
      }
      if (mounts.length) {
        opts.mounts = Object.fromEntries(
          mounts.map(m => [m.guestPath, m.memfs])
        );
      }
      return opts;
    },

    /**
     * 通道注入：PCM 环 / 事件环写 /dev/shm；同步产出宿主复算事实。
     * 覆盖/超预算全部审计显式化（设计稿 §2.2：覆盖是设计行为）。
     */
    async inject(vm) {
      if (judges.length || eventsSpec) {
        // /dev/shm 由 guest init 挂载（与图像通道同约定：exec 预热）
        await vm.exec("true", []);
      }
      for (let i = 0; i < judges.length; i++) {
        const spec = judges[i];
        const srcFn = gAudioSources.get(spec.source);
        if (!srcFn) {
          throw new Error(`BKC audio: unknown audio source ${spec.source}`);
        }
        const pcm = await srcFn(spec);
        if (!ArrayBuffer.isView(pcm) ||
            pcm.length !== spec.frames * spec.frameBytes) {
          throw new Error(
            `BKC audio: source ${spec.source} produced ${pcm?.length}B, ` +
            `expect ${spec.frames * spec.frameBytes}B`
          );
        }
        const capacity = Math.floor(ringDataBytes() / spec.frameBytes);
        const ring = buildPcmRing(pcm, {
          frameBytes: spec.frameBytes, capacityFrames: capacity,
          sampleRate: spec.sampleRate, channels: spec.channels,
          frameSamples: spec.frameSamples,
        });
        const shmName = i === 0 ? "bkc-audio" : `bkc-audio-${i}`;
        const shmFile = await vm.shm.create(shmName,
          AUDIO_META_BYTES + ring.data.length);
        await shmFile.write(0, ring.meta);
        await shmFile.write(AUDIO_META_BYTES, ring.data);
        state.judges++;
        state.frames += ring.retained;
        state.bytes += ring.data.length;
        state.overwritten += ring.overwritten;
        if (ring.overwritten > 0) {
          emit("audio.frame-overwritten", { name: spec.name,
            overwritten: ring.overwritten, retained: ring.retained });
        }
        emit("audio.granted", { kind: "judge", name: spec.name,
          shm: shmName, frames: ring.retained,
          frameBytes: spec.frameBytes, sampleRate: spec.sampleRate,
          channels: spec.channels });
        // 宿主复算事实（与 guest audio-stats.sh 逐值比对的真源）
        const winPcm = pcm16FromBytes(
          ring.data.subarray(
            (ring.retained - Math.min(spec.windowFrames, ring.retained)) *
              spec.frameBytes
          )
        );
        facts.judge.set(spec.name, {
          ...recomputePcmStats(winPcm),
          sampleRate: spec.sampleRate, channels: spec.channels,
          frameSamples: spec.frameSamples, windowFrames:
            Math.min(spec.windowFrames, ring.retained),
        });
      }
      if (eventsSpec) {
        const capacity = Math.floor(
          AUDIO_EVENT_RING_BYTES / AUDIO_EVENT_RECORD_BYTES
        );
        const ring = buildEventRing(eventsSpec.events, {
          capacity, windowMs: eventsSpec.windowMs,
          budget: eventsSpec.concurrencyBudget,
        });
        const shmFile = await vm.shm.create("bkc-events",
          AUDIO_META_BYTES + ring.data.length);
        await shmFile.write(0, ring.meta);
        await shmFile.write(AUDIO_META_BYTES, ring.data);
        state.events += ring.retained;
        state.eventOverwritten += ring.overwritten;
        if (ring.overwritten > 0) {
          emit("audio.event-overwritten", { name: eventsSpec.name,
            overwritten: ring.overwritten, retained: ring.retained });
        }
        const stats = computeEventStats(
          eventsSpec.events.slice(
            eventsSpec.events.length - ring.retained
          ),
          eventsSpec.windowMs
        );
        facts.events = { ...stats, windowMs: eventsSpec.windowMs,
          budget: eventsSpec.concurrencyBudget };
        if (stats.peakConcurrent > eventsSpec.concurrencyBudget) {
          // 决策依据，不实际限流（触发调度/混音归 WebAudio，红线 §5.3）
          state.throttled++;
          emit("audio.event-throttled", { name: eventsSpec.name,
            peakConcurrent: stats.peakConcurrent,
            budget: eventsSpec.concurrencyBudget,
            note: "decision-basis only; scheduling stays in kernel" });
        }
        emit("audio.granted", { kind: "events", name: eventsSpec.name,
          shm: "bkc-events", events: ring.retained,
          windowMs: eventsSpec.windowMs });
      }
    },

    /** 已裁决事实（宿主复算真源，供上层比对与观测）。 */
    get facts() {
      return {
        judge: Object.fromEntries(facts.judge),
        events: facts.events,
        samples: Object.fromEntries(facts.samples),
      };
    },

    /** audio 计量事实（进 Session diagnostics.content.audio）。 */
    get diagnostics() {
      return {
        ...state,
        ringBytes: ringDataBytes(),
        sampleQuotaBytes: AUDIO_SAMPLE_QUOTA_BYTES,
        sampleMounts: mounts.map(m => m.guestPath),
        // 采集源能力如实上报（设计稿 §2.3：dev 无真实采集源不静默）
        sources: ["synthetic", "raw"],
        sourcesNote: "capture/mic 需完整浏览器上下文（getUserMedia/captureStream），dev 阶段仅合成源",
      };
    },
  };
}

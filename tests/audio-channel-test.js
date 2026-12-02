// 音频加强通道回归（xpcshell dev）：纯函数单测（环形覆盖/事件统计/样本
// 预处理/manifest 校验）+ e2e（合成 PCM→guest od+awk 统计 = 宿主复算、
// 事件环、样本池、审计留证）。
let done = false;
// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();

const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-sdk", Services.io.newURI("file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));
const { createBKCSandboxSession } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs");
const { runAudioStats, runEventStats, runAudioPrep } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxScripts.sys.mjs");
const A = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAudio.sys.mjs");

Services.prefs.setBoolPref("bkc.sandbox.enabled", true);

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; dump("[PASS] " + label + "\n"); }
  else { failed++; dump("[FAIL] " + label + "\n"); }
}
function throwsRe(fn, re, label) {
  try { fn(); assert(false, label + "（未抛错）"); }
  catch (e) { assert(re.test(String(e.message ?? e)), label); }
}
function leBytes(ints) {
  const out = new Uint8Array(ints.length * 2);
  ints.forEach((v, i) => {
    const u = v < 0 ? v + 65536 : v;
    out[2 * i] = u & 0xff;
    out[2 * i + 1] = (u >>> 8) & 0xff;
  });
  return out;
}
function approx(a, b, eps) {
  return Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
}

// ---- 纯函数单测 ----------------------------------------------------------

function unitTests() {
  dump("== 单测：字节/统计公式 ==\n");

  // U1 pcm16FromBytes 小端往返（含负数与边界）
  const pcm = A.pcm16FromBytes(leBytes([0, -1, -32767, -32768, 32767]));
  assert(pcm[0] === 0 && pcm[1] === -1 && pcm[2] === -32767 &&
    pcm[3] === -32768 && pcm[4] === 32767,
    "pcm16FromBytes：小端/负数/边界逐值还原");

  // U2 静音统计
  const sil = A.recomputePcmStats(A.pcm16FromBytes(leBytes(new Array(32).fill(0))));
  assert(sil.rms === 0 && sil.peak === 0 && sil.silenceRatio === 1 &&
    sil.dcOffset === 0 && sil.zeroCrossRate === 0,
    "recomputePcmStats：全静音 → rms=0 silenceRatio=1 dcOffset=0");

  // U3 常量统计
  const cst = A.recomputePcmStats(A.pcm16FromBytes(leBytes(new Array(16).fill(100))));
  assert(cst.rms === 100 && cst.peak === 100 && cst.zeroCrossRate === 0 &&
    approx(cst.dcOffset, 100 / 32768, 1e-12),
    "recomputePcmStats：常量 100 → rms=peak=100 zcr=0 dcOffset 精确");

  // U4 正弦 sanity：peak≈amplitude、dcOffset 极小
  const sineSpec = { source: "synthetic", sampleRate: 48000, channels: 1,
    frameSamples: 960, frames: 32, tone: "sine", freq: 440, amplitude: 12000,
    seed: 1 };
  const sine = A.recomputePcmStats(A.pcm16FromBytes(A.renderAudioSource(sineSpec)));
  assert(sine.peak > 11000 && sine.peak <= 12000 && Math.abs(sine.dcOffset) < 0.01,
    "renderAudioSource+stats：正弦 peak≈amp dcOffset<0.01");

  // U5 buildPcmRing 环形覆盖（容量 3，写入 5 帧 → 保留最近 3 帧，覆盖 2）
  const fb4 = A.pcm16FromBytes; // placeholder to keep lint quiet
  const ringPcm = leBytes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); // 5 帧×2 样本? frameBytes=4 → 5 帧
  const ring = A.buildPcmRing(ringPcm, { frameBytes: 4, capacityFrames: 3,
    sampleRate: 8000, channels: 1, frameSamples: 2 });
  assert(ring.retained === 3 && ring.overwritten === 2 &&
    ring.data.length === 12 &&
    ring.data[0] === 5 && ring.data[11] === 0,
    "buildPcmRing：容量 3 写 5 帧 → retained=3 overwritten=2 数据=最近 3 帧（首字节=第 5 样本）");
  const meta = ring.meta;
  const magicOk = String.fromCharCode(...meta.subarray(0, 6)) === "BKCAUD";
  assert(magicOk && meta[6] === 1 && meta[7] === 1,
    "buildPcmRing：元数据 magic/version/kind 布局正确");

  // U6 事件统计已知值
  const T = 1700000000000;
  const events = [
    { sampleId: 1, gain: 100, pan: 0, ts: T, priority: 0 },
    { sampleId: 1, gain: -200, pan: 0, ts: T + 50, priority: 0 },
    { sampleId: 2, gain: 300, pan: 100, ts: T + 100, priority: 1 },
    { sampleId: 3, gain: -400, pan: 0, ts: T + 250, priority: 2 },
    { sampleId: 2, gain: 500, pan: -100, ts: T + 500, priority: 2 },
    { sampleId: 4, gain: -600, pan: 0, ts: T + 1000, priority: 3 },
  ];
  const es = A.computeEventStats(events, 100);
  assert(es.events === 6 && es.spanMs === 1000 && es.eventRate === 6 &&
    es.peakConcurrent === 2 && es.loudnessSum === 2100 &&
    JSON.stringify(es.priorityHistogram) === '{"p0":2,"p1":1,"p2":2,"p3":1}',
    "computeEventStats：eventRate=6 peak=2 loudness=2100 直方图精确");

  // U7 事件环序列化回读（16B 定长记录布局）
  const evRing = A.buildEventRing(events, { capacity: 65536, windowMs: 100,
    budget: 8 });
  assert(evRing.retained === 6 && evRing.overwritten === 0 &&
    evRing.data.length === 96, "buildEventRing：6 事件 × 16B 无覆盖");
  const b = evRing.data;
  const rec = (o) => ({
    sampleId: b[o] + (b[o + 1] << 8),
    gain: (v => v >= 32768 ? v - 65536 : v)(b[o + 2] + (b[o + 3] << 8)),
    ts: [0, 1, 2, 3, 4, 5, 6, 7].reduce((acc, k) => acc + b[o + 6 + k] * Math.pow(256, k), 0),
    priority: b[o + 14],
  });
  const r0 = rec(0), r3 = rec(48);
  assert(r0.sampleId === 1 && r0.gain === 100 && r0.ts === T && r0.priority === 0 &&
    r3.sampleId === 3 && r3.gain === -400 && r3.ts === T + 250 && r3.priority === 2,
    "事件记录布局：sampleId/gain/ts/priority 小端逐字段回读一致");

  // U8 事件环覆盖
  const many = Array.from({ length: 10 }, (_, i) =>
    ({ sampleId: i, gain: 0, pan: 0, ts: T + i, priority: 0 }));
  const evRing2 = A.buildEventRing(many, { capacity: 4, windowMs: 100, budget: 8 });
  assert(evRing2.retained === 4 && evRing2.overwritten === 6 &&
    evRing2.data.length === 64 &&
    (evRing2.data[0] + (evRing2.data[1] << 8)) === 6,
    "buildEventRing：容量 4 写 10 事件 → 覆盖 6 保留最近 4（最旧 sampleId=6）");

  // U9 样本预处理：静音头尾/增益钳制
  const prep1 = A.computeSamplePrep(A.pcm16FromBytes(
    leBytes([...new Array(10).fill(0), ...new Array(5).fill(3000),
      ...new Array(20).fill(0)])));
  const rms1 = Math.sqrt(5 * 3000 * 3000 / 35);
  assert(prep1.silenceHead === 10 && prep1.silenceTail === 20 &&
    prep1.samples === 35 && approx(prep1.rms, rms1, 1e-9) &&
    approx(prep1.gain, 3000 / rms1, 1e-9),
    "computeSamplePrep：头 10 尾 20 静音裁剪 + 增益 = 3000/rms");
  const prep2 = A.computeSamplePrep(A.pcm16FromBytes(
    leBytes(new Array(8).fill(32000))));
  assert(prep2.gain === 0.25,
    "computeSamplePrep：过响样本增益钳制到下限 0.25");
  const prep3 = A.computeSamplePrep(A.pcm16FromBytes(
    leBytes(new Array(16).fill(0))));
  assert(prep3.silenceHead === 16 && prep3.silenceTail === 0 && prep3.gain === 1.0,
    "computeSamplePrep：全静音 → head=n tail=0 gain=1.0");

  // U10 manifest 校验
  throwsRe(() => A.normalizeAudioSpecs({ audioJudge: [{ frames: 10, windowFrames: 121 }] }),
    /windowFrames/, "校验：windowFrames>120 拒绝");
  throwsRe(() => A.normalizeAudioSpecs({ audioJudge: [{ frames: 10, frameSamples: 20000, channels: 2 }] }),
    /frameSamples must be/, "校验：frameSamples 上限 16384 先行拒绝（64KB 帧容量上限为双保险）");
  throwsRe(() => A.normalizeAudioSpecs({ audioJudge: [{ frames: 10, source: "nope" }] }),
    /unknown audio source/, "校验：未注册源拒绝");
  throwsRe(() => A.normalizeAudioSpecs({ audioJudge: [{ frames: 10, source: "raw", pcm: new Uint8Array(10) }] }),
    /pcm length/, "校验：raw pcm 长度不符拒绝");
  throwsRe(() => A.normalizeAudioSpecs({ audioEvents: { events: new Array(4097).fill({ ts: 1 }) } }),
    /1-4096/, "校验：事件数>4096 拒绝");
  throwsRe(() => A.normalizeAudioSpecs({ audioEvents: { events: [{ sampleId: 1 }] } }),
    /ts must be/, "校验：事件缺 ts 拒绝");
  throwsRe(() => A.normalizeAudioSpecs({
    audioSamples: [{ guestPath: "/mnt/a", files: [{ name: "x", bytes: new Uint8Array(4) }] },
      { guestPath: "/mnt/a", files: [{ name: "y", bytes: new Uint8Array(4) }] }] }),
    /duplicate guestPath/, "校验：样本挂载 guestPath 重复拒绝");
  const ok = A.normalizeAudioSpecs({ audioJudge: [{ source: "synthetic", frames: 32 }] });
  assert(ok.audioJudge?.length === 1 && ok.audioJudge[0].sampleRate === 48000 &&
    ok.audioJudge[0].windowFrames === 32,
    "校验：合法 spec 默认值补全（48kHz/windowFrames=min(frames,120)）");
}

// ---- e2e（真实内核 + guest 脚本） ----------------------------------------

async function main() {
  dump("== e2e：真实内核 + guest 判定 ==\n");
  const auditEvents = [];
  const session = createBKCSandboxSession({ audit: e => auditEvents.push(e) });

  // E1 通道 A：正弦连续流 → guest 统计 = 宿主复算
  const sineSpec = { source: "synthetic", sampleRate: 48000, channels: 1,
    frameSamples: 960, frames: 32, tone: "sine", freq: 440, amplitude: 12000,
    seed: 1 };
  let r = await runAudioStats(session, sineSpec, { name: "aud-sine" });
  dump("[e1] exit=" + r.record.exitCode + " stats=" + JSON.stringify(r.stats ?? r.record.stderr?.slice(0, 160)) + "\n");
  assert(r.ok && r.match === true, "通道 A e2e：正弦 guest 统计 = 宿主复算（rms/zcr/silence/dc/peak）");
  assert(r.stats.rms > 7000 && r.stats.silenceRatio < 0.2,
    "通道 A e2e：正弦物理合理性（rms>7000 静音占比<0.2）");
  assert(r.record.diagnostics?.content?.audio?.judges === 1,
    "诊断 content.audio：judges=1");
  assert(auditEvents.some(e => e.event === "audio.granted" && e.kind === "judge"),
    "审计 audio.granted(kind=judge) 留证");

  // E2 通道 A：全静音
  r = await runAudioStats(session, { ...sineSpec, tone: "silence", name: "aud-sil" });
  assert(r.ok && r.match === true && r.stats.rms === 0 &&
    r.stats.silenceRatio === 1,
    "通道 A e2e：全静音 rms=0 silenceRatio=1 且与宿主复算一致");

  // E3 通道 A：环形覆盖。用 pref 把数据区缩到 256KB（容量=136 帧），写
  // 200 帧 → 覆盖 64 帧；同时验证 ringKB 可配置性与覆盖语义。大数据量
  // 直跑（默认 4MB 环 × 64KB 帧）会让 od/awk 逐字节数组顶穿配额/超时，
  // 属已记录的工程边界（评估报告 §5.22）。
  Services.prefs.setIntPref("bkc.sandbox.audio.ringKB", 256);
  r = await runAudioStats(session, { ...sineSpec, frames: 200,
    name: "aud-ovr" }, { name: "aud-ovr" });
  Services.prefs.setIntPref("bkc.sandbox.audio.ringKB", 4096);
  dump("[e3] stats=" + JSON.stringify(r.stats ?? r.record.stderr?.slice(0, 160)) + "\n");
  assert(r.ok && r.match === true,
    "通道 A e2e：256KB 环容量 136 写 200 帧 → 窗口收敛最近 120 帧且统计一致");
  assert(r.record.diagnostics?.content?.audio?.overwritten === 64,
    "诊断 audio.overwritten=64（覆盖计数精确）");
  assert(auditEvents.some(e => e.event === "audio.frame-overwritten" &&
    e.overwritten === 64),
    "审计 audio.frame-overwritten：覆盖显式化不静默");

  // E4 通道 C：事件环统计 = 宿主复算（peak=2 < budget=8，无节流）
  const T = 1700000000000;
  const events = [
    { sampleId: 1, gain: 100, pan: 0, ts: T, priority: 0 },
    { sampleId: 1, gain: -200, pan: 0, ts: T + 50, priority: 0 },
    { sampleId: 2, gain: 300, pan: 100, ts: T + 100, priority: 1 },
    { sampleId: 3, gain: -400, pan: 0, ts: T + 250, priority: 2 },
    { sampleId: 2, gain: 500, pan: -100, ts: T + 500, priority: 2 },
    { sampleId: 4, gain: -600, pan: 0, ts: T + 1000, priority: 3 },
  ];
  r = await runEventStats(session, { windowMs: 100, concurrencyBudget: 8,
    events, name: "ev" }, { name: "ev-ok" });
  dump("[e4] stats=" + JSON.stringify(r.stats ?? r.record.stderr?.slice(0, 160)) + "\n");
  assert(r.ok && r.match === true &&
    r.stats.peakConcurrent === 2 && r.stats.loudnessSum === 2100,
    "通道 C e2e：事件统计 guest = 宿主复算（peak/loudness/直方图/速率）");
  assert(!auditEvents.some(e => e.event === "audio.event-throttled"),
    "通道 C e2e：peak<budget 不产生节流审计");

  // E5 通道 C：超并发预算 → 节流审计（决策依据，不实际限流）
  const burst = Array.from({ length: 12 }, (_, i) =>
    ({ sampleId: 1, gain: 500, pan: 0, ts: T + i * 7, priority: i % 3 }));
  r = await runEventStats(session, { windowMs: 100, concurrencyBudget: 5,
    events: burst, name: "ev2" }, { name: "ev-burst" });
  assert(r.ok && r.match === true && r.stats.peakConcurrent === 12,
    "通道 C e2e：单桶 12 事件 peakConcurrent=12 且与宿主复算一致");
  const throttle = auditEvents.find(e => e.event === "audio.event-throttled");
  assert(throttle && throttle.peakConcurrent === 12 && throttle.budget === 5 &&
    /decision-basis/.test(throttle.note ?? ""),
    "审计 audio.event-throttled：超预算留证并注明仅决策依据");

  // E6 通道 B：样本池预处理 = 宿主复算（含静音头尾样本）
  const s1 = leBytes(new Array(64).fill(5000));
  const s2 = leBytes([...new Array(10).fill(0), ...new Array(5).fill(3000),
    ...new Array(20).fill(0)]);
  r = await runAudioPrep(session, { guestPath: "/mnt/aud",
    files: [{ name: "shot.bin", bytes: s1 }, { name: "voice.bin", bytes: s2 }] },
    { name: "aud-prep" });
  dump("[e6] results=" + JSON.stringify(r.results ?? r.record.stderr?.slice(0, 160)) + "\n");
  assert(r.ok && r.match === true, "通道 B e2e：增益表/静音裁剪点 guest = 宿主复算");
  assert(r.results[0].gain === 0.6 && r.results[0].silenceHead === 0 &&
    r.results[1].silenceHead === 10 && r.results[1].silenceTail === 20,
    "通道 B e2e：恒定 5000 增益 3000/5000=0.6 + 裁剪点 10/20 精确（钳制边界见单测 U9）");
  assert(auditEvents.some(e => e.event === "audio.sample-served"),
    "审计 audio.sample-served 留证");

  // E7 manifest 校验 e2e：非法 windowFrames 在启动前拒绝
  let threw = false;
  try {
    await session.run({ name: "bad-win", distro: "alpine",
      entry: ["sh", "-c", "true"],
      audioJudge: [{ source: "synthetic", frames: 10, windowFrames: 121 }] });
  } catch (e) { threw = /windowFrames/.test(String(e.message ?? e)); }
  assert(threw, "e2e 校验：windowFrames=121 启动前拒绝并留证");

  dump(`[e2e] audio channels: ${passed} passed, ${failed} failed\n`);
}

unitTests();
main()
  .then(() => { done = true; })
  .catch(e => { dump("[FATAL] " + (e.stack ?? e) + "\n"); done = true; });
Services.tm.spinEventLoopUntil("audio-channel", () => done);
dump("[e2e] finished\n");

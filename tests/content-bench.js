// 加强流通道前后对照基准（真实数据，同源同文件 apples-to-apples）
//
// 运行方式（每基准独立进程，进程级 RSS 监视器不被多会话累积污染）：
//   xpcshell content-bench.js <id>   # id ∈ 0|1|2|3|4|5|6a|6|7|8
//   xpcshell content-bench.js        # 全量（时序对照；内存数据以单基准为准）
//
// B0  基线：空任务（会话启动开销）
// B1  文件@512KB — 旧路 stdin+base64
// B2  文件@512KB — 新路 fileMounts bytes 直供
// B3  文件@2MB  — 旧路 stdin（预期 1MB 上限拒绝：能力边界）
// B4  文件@2MB  — 新路 fileMounts bytes
// B5  文件@APKINDEX(468KB, aliyun) — 新路 fileMounts url（宿主 Necko 下载）
// B6a 文件@APKINDEX — 旧路 guest TCP wget @默认 256MB 配额（风险观测）
// B6  文件@APKINDEX — 旧路 guest TCP wget @512MB 配额（公平计时）
// B7  图像@128x128 RGBA — 旧路 stdin+base64 解码
// B8  图像@128x128 RGBA — 新路 imageJudge shm（含像素统计）

"use strict";
const out = (typeof dump === "function") ? dump : s => print(s);

// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
const res = Services.io.getProtocolHandler("resource")
  .QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-sdk", Services.io.newURI(
  "file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"
));

const { createBKCSandboxSession } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs"
);
const { runImageStats } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxScripts.sys.mjs"
);

// ---- 工具 -----------------------------------------------------------

function sha256HexBytes(u8) {
  const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(
    Ci.nsICryptoHash
  );
  hasher.init(hasher.SHA256);
  hasher.update(u8, u8.length);
  const bin = hasher.finish(false); // 二进制字符串
  return Array.from(bin, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

function bytesToB64(u8) {
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fmtMs(ms) { return (ms / 1000).toFixed(2) + "s"; }

// ---- 夹具数据 --------------------------------------------------------

const blob512 = new Uint8Array(512 * 1024);
for (let i = 0; i < blob512.length; i++) blob512[i] = (i * 7 + 13) & 0xff;
const blob2m = new Uint8Array(2 * 1024 * 1024);
for (let i = 0; i < blob2m.length; i++) blob2m[i] = (i * 11 + 29) & 0xff;
const SHA512 = sha256HexBytes(blob512);
const SHA2M = sha256HexBytes(blob2m);

const W = 128, H = 128;
const frame = new Uint8Array(W * H * 4);
for (let i = 0; i < frame.length; i += 4) {
  frame[i] = (i * 3) % 256;
  frame[i + 1] = (i * 5) % 256;
  frame[i + 2] = (i * 7) % 256;
  frame[i + 3] = 255;
}

const APK_URL = "http://mirrors.aliyun.com/alpine/v3.19/main/x86_64/APKINDEX.tar.gz";

// ---- 基准执行 ---------------------------------------------------------

// 顶层捕获脚本参数（函数内 arguments 会被函数实参遮蔽）
const CLI_ARGS = (typeof arguments !== "undefined" && arguments) || [];

let done = false;
const results = [];
const B = []; // sha/输出缓存 {1:..,2:..,...}

function timed(runner) {
  const t0 = Date.now();
  return runner().then(r => ({ r, ms: Date.now() - t0 }));
}

async function bench(id, desc, runner) {
  try {
    const { r, ms } = await timed(runner);
    const mem = r.diagnostics?.memory ?? null;
    results.push({ id, desc, ms, ok: r.exitCode === 0, mem });
    out(`[B${id}] ${desc} :: ${fmtMs(ms)} exit=${r.exitCode} peak=${mem?.peakMB ?? "-"}MB samples=${mem?.samples ?? "-"}\n`);
    return r;
  } catch (e) {
    results.push({ id, desc, ms: null, ok: false, err: String(e?.message ?? e).slice(0, 100) });
    out(`[B${id}] ${desc} :: REJECTED/ERR ${String(e?.message ?? e).slice(0, 100)}\n`);
    return null;
  }
}

async function main() {
  const which = CLI_ARGS[0] || "";
  const doAll = !which;
  const want = id => doAll || which === id;

  // 预热（全量模式才有意义）：模块导入/wasm 编译一次性开销
  if (doAll) {
    try {
      await createBKCSandboxSession().run({ name: "warmup", entry: ["echo", "-n", "ok"],
        allowlist: [], timeoutMs: 60000 });
    } catch (e) { out(`[warmup] ${e}\n`); }
  }

  if (want("0")) {
    await bench(0, "基线：空任务 echo", () =>
      createBKCSandboxSession().run({
        name: "b0", entry: ["echo", "-n", "ok"],
        allowlist: [], timeoutMs: 60000,
      }));
  }

  if (want("1")) {
    const r = await bench(1, "旧路 stdin+b64 @512KB", () =>
      createBKCSandboxSession().run({
        name: "b1",
        entry: ["sh", "-c", "base64 -d > /tmp/f.bin && sha256sum /tmp/f.bin | cut -d' ' -f1"],
        stdin: bytesToB64(blob512),
        allowlist: [], timeoutMs: 120000,
      }));
    if (r) B[1] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("2")) {
    const r = await bench(2, "新路 fileMounts @512KB", () =>
      createBKCSandboxSession().run({
        name: "b2",
        entry: ["sha256sum", "/mnt/bkc/f.bin"],
        fileMounts: [{ guestPath: "/mnt/bkc",
          files: [{ name: "f.bin", bytes: blob512 }] }],
        allowlist: [], timeoutMs: 120000,
      }));
    if (r) B[2] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("3")) {
    // 旧路 2MB 经 stdin → 预期 normalize reject（>1MB）
    let b3err = null;
    try {
      await createBKCSandboxSession().run({
        name: "b3",
        entry: ["sh", "-c", "base64 -d > /tmp/f.bin"],
        stdin: bytesToB64(blob2m), // 2MB → b64 ~2.7MB 字符
        allowlist: [], timeoutMs: 30000,
      });
    } catch (e) { b3err = String(e?.message ?? e).slice(0, 80); }
    out(`[B3] 旧路 stdin @2MB :: ${b3err ? "REJECTED: " + b3err : "?? 未拒绝"}\n`);
    results.push({ id: 3, desc: "旧路 stdin @2MB", ok: !!b3err, note: b3err ?? "unexpectedly allowed" });
  }

  if (want("4")) {
    const r = await bench(4, "新路 fileMounts @2MB", () =>
      createBKCSandboxSession().run({
        name: "b4",
        entry: ["sha256sum", "/mnt/bkc/f2.bin"],
        fileMounts: [{ guestPath: "/mnt/bkc",
          files: [{ name: "f2.bin", bytes: blob2m }] }],
        allowlist: [], timeoutMs: 120000,
      }));
    if (r) B[4] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("5")) {
    Services.prefs.setBoolPref("bkc.sandbox.content.fileChannel.enabled", true);
    const r = await bench(5, "新路 fileMounts url @APKINDEX(宿主下载)", () =>
      createBKCSandboxSession().run({
        name: "b5",
        entry: ["sha256sum", "/mnt/bkc/APKINDEX.tar.gz"],
        fileMounts: [{ guestPath: "/mnt/bkc", allowHosts: ["mirrors.aliyun.com"],
          files: [{ name: "APKINDEX.tar.gz", url: APK_URL }] }],
        allowlist: [], timeoutMs: 120000,
      }));
    if (r) B[5] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("6a")) {
    // 旧路默认 256 配额：观测 guest TCP 路径的内存风险（真实运行特征）
    const r = await bench("6a", "旧路 guest TCP wget @256默认配额", () =>
      createBKCSandboxSession().run({
        name: "b6a",
        entry: ["sh", "-c",
          "wget -q -T 60 -O /tmp/ai.tar.gz " + APK_URL +
          " && sha256sum /tmp/ai.tar.gz | cut -d' ' -f1"],
        allowlist: ["mirrors.aliyun.com"], timeoutMs: 150000,
      }));
    if (r) B["6a"] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("6")) {
    const r = await bench(6, "旧路 guest TCP wget @512配额", () =>
      createBKCSandboxSession().run({
        name: "b6",
        entry: ["sh", "-c",
          "wget -q -T 60 -O /tmp/ai.tar.gz " + APK_URL +
          " && sha256sum /tmp/ai.tar.gz | cut -d' ' -f1"],
        allowlist: ["mirrors.aliyun.com"], timeoutMs: 150000, memoryLimitMB: 512,
      }));
    if (r) B[6] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("7")) {
    const r = await bench(7, "旧路 stdin+b64 @64KB帧", () =>
      createBKCSandboxSession().run({
        name: "b7",
        // 与 B8 同等工作量：解码 + od|awk 像素统计（公平计时）
        entry: ["sh", "-c",
          "base64 -d > /tmp/px.raw && od -An -v -tu1 -N 65536 /tmp/px.raw | " +
          "awk -v w=128 -v h=128 'BEGIN{n=0;sr=0;sg=0;sb=0;sa=0;amin=255}" +
          "{for(i=1;i<=NF;i++){v=$i+0;c=n%4;if(c==0)sr+=v;else if(c==1)sg+=v;" +
          "else if(c==2)sb+=v;else{sa+=v;if(v<amin)amin=v}n++}}" +
          "END{m=w*h;printf(\"br=%.2f amin=%d\\n\",(0.299*sr+0.587*sg+0.114*sb)/m,amin)}'"],
        stdin: bytesToB64(frame),
        allowlist: [], timeoutMs: 120000,
      }));
    if (r) B[7] = r.stdout.trim().split("\n").pop().trim().split(/\s+/)[0];
  }

  if (want("8")) {
    const t0 = Date.now();
    let imgres = null;
    try {
      imgres = await runImageStats(createBKCSandboxSession(),
        { source: "raw", width: W, height: H, rgba: frame }, { name: "b8" });
    } catch (e) { imgres = { ok: false, parseError: String(e?.message ?? e) }; }
    const ms = Date.now() - t0;
    const rec = imgres.record ?? null;
    const mem = rec?.diagnostics?.memory ?? null;
    results.push({ id: 8, desc: "新路 imageJudge shm @64KB帧", ms, ok: imgres.ok, mem });
    out(`[B8] 新路 imageJudge shm @64KB帧 :: ${fmtMs(ms)} exit=${rec?.exitCode ?? "?"} peak=${mem?.peakMB ?? "-"}MB\n`);
    if (imgres.ok) {
      out(`[B8] stats ${JSON.stringify(imgres.stats)}\n`);
      B[8] = "stats-ok";
    } else {
      out(`[B8] not ok: exit=${rec?.exitCode} stderr=${JSON.stringify((rec?.stderr || "").slice(0, 200))} parseErr=${JSON.stringify(imgres.parseError ?? null)}\n`);
    }
  }

  // ---- 完整性断言 ------------------------------------------------------
  out(`[SHA] 期望512KB=${SHA512.slice(0, 16)} 期望2MB=${SHA2M.slice(0, 16)}\n`);
  const chk = (a, b, label) => {
    if (a !== undefined && b !== undefined) {
      out(`[CMP] ${label}: ${String(a).slice(0, 16)} vs ${String(b).slice(0, 16)} 一致=${a === b}\n`);
    }
  };
  chk(B[1], SHA512, "B1 旧路512KB sha vs 宿主期望");
  chk(B[2], SHA512, "B2 新路512KB sha vs 宿主期望");
  chk(B[4], SHA2M, "B4 新路2MB sha vs 宿主期望");
  chk(B[5], B[6], "APKINDEX sha 新路(B5) vs 旧路(B6)");
  chk(B[5], B["6a"], "APKINDEX sha 新路(B5) vs 旧路(B6a)");
  chk(B[7], String(W * H * 4), "B7 旧路帧字节数");

  // ---- 汇总 ------------------------------------------------------------
  const b0ms = results.find(x => x.id === 0)?.ms ?? null;
  out("\n===== 汇总 =====\n");
  for (const x of results) {
    const net = (b0ms && typeof x.ms === "number") ? x.ms - b0ms : null;
    out(`[SUM] B${x.id} ${x.desc} :: total=${x.ms ? fmtMs(x.ms) : "-"} net=${net !== null ? fmtMs(net) : "-"} peak=${x.mem?.peakMB ?? "-"}MB ok=${x.ok}${x.note ? " note=" + x.note : ""}\n`);
  }
  out("[e2e] bench done\n");
}

main()
  .catch(e => out("FATAL " + ((e && e.stack) || e) + "\n"))
  .finally(() => { done = true; });
Services.tm.spinEventLoopUntil("content-bench", () => done);

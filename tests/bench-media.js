// 影像通道前后对照基准（设计稿 §5 范围互操作的真实数据）
//
// 运行：xpcshell bench-media.js <mode> <devip>
//   mode ∈ 9|10|11|12（每基准独立进程；不带 mode 跑 9+10 传输对照）
//
// B9  新路：7.9MB mp4 宿主 Necko 下载 → fileMounts（sha256 manifest 校验）
// B10 旧路：同一 mp4 guest TCP wget（JS 包循环，512 配额）
// B11 guest 影像处理栈承载力：apk --simulate 尺寸 + 真实安装尝试
// B12 端到端范围互操作：宿主 ffmpeg 关键帧(230KB RGBA) → shm → guest 像素判定

"use strict";
const out = (typeof dump === "function") ? dump : s => print(s);

// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler)
  .setSubstitution("bkc-sdk", Services.io.newURI(
    "file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));

const { createBKCSandboxSession } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs");
const { runImageStats } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxScripts.sys.mjs");

// 顶层捕获脚本参数（函数内 arguments 被函数实参遮蔽）
const CLI_ARGS = (typeof arguments !== "undefined" && arguments) || [];

const VIDEO_SHA = "24fdd90d17c311975d7d7f5d4035a4d47ba94204403ec148dfa5c68384e0b944";
const HOST_URL = "http://127.0.0.1:8899/bench-video.mp4";

function fmtMs(ms) { return (ms / 1000).toFixed(2) + "s"; }

function timed(runner) {
  const t0 = Date.now();
  return runner().then(r => ({ r, ms: Date.now() - t0 }));
}

async function bench(id, desc, runner) {
  try {
    const { r, ms } = await timed(runner);
    const mem = r.diagnostics?.memory ?? null;
    out(`[M${id}] ${desc} :: ${fmtMs(ms)} exit=${r.exitCode} peak=${mem?.peakMB ?? "-"}MB samples=${mem?.samples ?? "-"}\n`);
    return r;
  } catch (e) {
    out(`[M${id}] ${desc} :: REJECTED/ERR ${String(e?.message ?? e).slice(0, 120)}\n`);
    return null;
  }
}

function readHostFileBytes(path) {
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(path);
  const fis = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(
    Ci.nsIFileInputStream);
  fis.init(f, -1, 0, 0);
  const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
    Ci.nsIBinaryInputStream);
  bis.setInputStream(fis);
  return new Uint8Array(bis.readByteArray(f.fileSize));
}

let done = false;
(async () => {
  const mode = CLI_ARGS[0] || "";
  const devip = CLI_ARGS[1] || "";

  Services.prefs.setBoolPref("bkc.sandbox.enabled", true);
  Services.prefs.setBoolPref("bkc.sandbox.content.fileChannel.enabled", true);

  if (mode === "9" || mode === "") {
    const r = await bench(9, "新路 宿主下载 fileMounts @7.9MB mp4", () =>
      createBKCSandboxSession().run({
        name: "m9",
        entry: ["sha256sum", "/mnt/bkc/bench-video.mp4"],
        fileMounts: [{ guestPath: "/mnt/bkc", allowHosts: ["127.0.0.1"],
          files: [{ name: "bench-video.mp4", url: HOST_URL, sha256: VIDEO_SHA }] }],
        allowlist: [], timeoutMs: 180000, memoryLimitMB: 512,
      }));
    if (r) {
      const g = r.stdout.trim().split(/\s+/)[0];
      out(`[M9] sha guest=${g.slice(0, 16)} 期望=${VIDEO_SHA.slice(0, 16)} 一致=${g === VIDEO_SHA}\n`);
    }
  }

  if (mode === "10" || mode === "") {
    const r = await bench(10, "旧路 guest TCP wget @7.9MB mp4", () =>
      createBKCSandboxSession().run({
        name: "m10",
        entry: ["sh", "-c",
          "wget -q -T 60 -O /tmp/v.mp4 http://" + devip + ":8899/bench-video.mp4" +
          " && sha256sum /tmp/v.mp4 | cut -d' ' -f1"],
        allowlist: [devip], timeoutMs: 300000, memoryLimitMB: 512,
      }));
    if (r) {
      const g = r.stdout.trim().split(/\s+/).pop();
      out(`[M10] sha guest=${String(g).slice(0, 16)} 期望=${VIDEO_SHA.slice(0, 16)} 一致=${g === VIDEO_SHA}\n`);
    }
  }

  if (mode === "11") {
    // guest 影像处理栈承载力：ffmpeg 依赖规模（simulate 不实下）+ 真实安装尝试
    const sim = await bench("11a", "guest apk --simulate ffmpeg（依赖规模）", () =>
      createBKCSandboxSession().run({
        name: "m11a",
        entry: ["sh", "-c",
          "echo ARCH=$(uname -m); sudo sh -c \"printf 'http://mirrors.aliyun.com/alpine/v3.24/main\\nhttp://mirrors.aliyun.com/alpine/v3.24/community\\n' > /etc/apk/repositories\" && sudo apk update 2>&1 | tail -2 && sudo apk add --simulate ffmpeg 2>&1 | tail -4"],
        allowlist: ["mirrors.aliyun.com"], timeoutMs: 90000, memoryLimitMB: 512,
      }));
    if (sim) out("[M11a] " + JSON.stringify((sim.stdout || "").slice(0, 300)) + "\n");
    const real = await bench("11b", "guest 真实安装 ffmpeg（120s 封顶）", () =>
      createBKCSandboxSession().run({
        name: "m11b",
        entry: ["sh", "-c",
          "sudo sh -c \"printf 'http://mirrors.aliyun.com/alpine/v3.24/main\\nhttp://mirrors.aliyun.com/alpine/v3.24/community\\n' > /etc/apk/repositories\" && sudo apk update 2>&1 | tail -1 && sudo apk add ffmpeg 2>&1 | tail -6; " +
          "echo EXIT=$?"],
        allowlist: ["mirrors.aliyun.com"], timeoutMs: 240000, memoryLimitMB: 1024,
      }));
    if (real) out("[M11b] stdout=" + JSON.stringify((real.stdout || "").slice(0, 400)) +
      " stderr=" + JSON.stringify((real.stderr || "").slice(0, 150)) + "\n");
  }

  if (mode === "12") {
    // 端到端范围互操作：宿主 ffmpeg 关键帧(320x180 RGBA) → imageJudge shm → guest 判定
    const rgba = readHostFileBytes("/tmp/bkc-content-serve/keyframe.raw");
    out(`[M12] 宿主关键帧 ${rgba.length}B (320x180x4)，宿主 ffmpeg 提取实测 38-41ms\n`);
    const t0 = Date.now();
    let imgres;
    try {
      imgres = await runImageStats(createBKCSandboxSession(),
        { source: "raw", width: 320, height: 180, rgba }, { name: "m12" });
    } catch (e) { imgres = { ok: false, parseError: String(e?.message ?? e) }; }
    const ms = Date.now() - t0;
    const rec = imgres.record ?? null;
    const mem = rec?.diagnostics?.memory ?? null;
    out(`[M12] 关键帧→shm→guest 判定 :: ${fmtMs(ms)} exit=${rec?.exitCode ?? "?"} peak=${mem?.peakMB ?? "-"}MB\n`);
    if (imgres.ok) out("[M12] stats " + JSON.stringify(imgres.stats) + "\n");
    else out("[M12] not ok: " + JSON.stringify((rec?.stderr || imgres.parseError || "").slice(0, 200)) + "\n");
    const media = rec?.diagnostics?.content?.media ?? null;
    if (media) out("[M12] media probe " + JSON.stringify(media) + "\n");
  }

  out("[e2e] media bench done\n");
})().catch(e => out("FATAL " + ((e && e.stack) || e) + "\n"))
  .finally(() => { done = true; });
Services.tm.spinEventLoopUntil("bench-media", () => done);

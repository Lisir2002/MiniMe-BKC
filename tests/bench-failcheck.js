// 复跑 B6（guest TCP wget）与 B8（imageJudge）失败项，带完整诊断
"use strict";
const out = (typeof dump === "function") ? dump : s => print(s);
// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-sdk", Services.io.newURI("file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));
const { createBKCSandboxSession } = ChromeUtils.importESModule("moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs");
const { runImageStats } = ChromeUtils.importESModule("moz-src:///toolkit/components/bkc-sandbox/BKCSandboxScripts.sys.mjs");
const sleep = ms => new Promise(r => Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer).initWithCallback(
  { QueryInterface: ChromeUtils.generateQI(["nsITimerCallback"]), notify: r }, ms, Ci.nsITimer.TYPE_ONE_SHOT));
const APK_URL = "http://mirrors.aliyun.com/alpine/v3.19/main/x86_64/APKINDEX.tar.gz";
let done = false;
(async () => {
  const audit = [];
  out("[fc] --- B6: guest TCP wget ---\n");
  let r6;
  try {
    r6 = await createBKCSandboxSession({ audit: e => audit.push(e) }).run({
      name: "fc-b6",
      entry: ["sh", "-c", "command -v wget; wget -q -T 60 -O /tmp/ai.tar.gz " + APK_URL + " && sha256sum /tmp/ai.tar.gz | cut -d' ' -f1"],
      allowlist: ["mirrors.aliyun.com"], timeoutMs: 150000,
    });
    out("[fc-b6] exit=" + r6.exitCode + " stdout=" + JSON.stringify((r6.stdout||"").slice(0,100)) + " stderr=" + JSON.stringify((r6.stderr||"").slice(0,300)) + "\n");
    out("[fc-b6] diag=" + JSON.stringify({ mem: r6.diagnostics?.memory, dns: r6.diagnostics?.dns, hints: r6.diagnostics?.hints, trap: r6.trapReason ?? r6.reason ?? null }) + "\n");
  } catch (e) { out("[fc-b6] ERR " + (e && e.stack || e) + "\n"); }
  for (const e of audit) if (/task\.|connect\.|dns\.|quota|kill/i.test(e.event)) out("[fc-audit] " + e.event + " " + JSON.stringify(Object.assign({}, e, {event:0,t:0})).slice(0,200) + "\n");

  audit.length = 0;
  out("[fc] --- B8: imageJudge 128x128 ---\n");
  const W = 128, H = 128;
  const frame = new Uint8Array(W * H * 4);
  for (let i = 0; i < frame.length; i += 4) { frame[i]=(i*3)%256; frame[i+1]=(i*5)%256; frame[i+2]=(i*7)%256; frame[i+3]=255; }
  try {
    const imgres = await runImageStats(createBKCSandboxSession({ audit: e => audit.push(e) }),
      { source: "raw", width: W, height: H, rgba: frame }, { name: "fc-b8" });
    out("[fc-b8] ok=" + imgres.ok + " stats=" + JSON.stringify(imgres.stats ?? null) + " parseErr=" + JSON.stringify(imgres.parseError ?? null) + "\n");
    const rec = imgres.record;
    out("[fc-b8] exit=" + rec.exitCode + " stdout=" + JSON.stringify((rec.stdout||"").slice(0,150)) + " stderr=" + JSON.stringify((rec.stderr||"").slice(0,300)) + "\n");
    out("[fc-b8] diag=" + JSON.stringify({ mem: rec.diagnostics?.memory, content: rec.diagnostics?.content, hints: rec.diagnostics?.hints, trap: rec.trapReason ?? rec.reason ?? null }) + "\n");
  } catch (e) { out("[fc-b8] ERR " + (e && e.stack || e) + "\n"); }
  for (const e of audit) if (/task\.|image|content|quota|kill/i.test(e.event)) out("[fc-audit8] " + e.event + " " + JSON.stringify(Object.assign({}, e, {event:0,t:0})).slice(0,200) + "\n");
  done = true;
})().catch(e => { out("FATAL " + (e && e.stack || e) + "\n"); done = true; });
Services.tm.spinEventLoopUntil("bench-failcheck", () => done);

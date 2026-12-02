// 验证 stdin+base64 通道的字节保真性
"use strict";
const out = (typeof dump === "function") ? dump : s => print(s);
// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler)
  .setSubstitution("bkc-sdk", Services.io.newURI("file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));
const { createBKCSandboxSession } = ChromeUtils.importESModule("moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs");

function sha256HexBytes(u8) {
  const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  h.init(h.SHA256); h.update(u8, u8.length);
  const bin = h.finish(false);
  return Array.from(bin, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}
function bytesToB64(u8) {
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000)
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
let done = false;
(async () => {
  const W = 128, H = 128;
  const frame = new Uint8Array(W * H * 4);
  for (let i = 0; i < frame.length; i += 4) {
    frame[i]=(i*3)%256; frame[i+1]=(i*5)%256; frame[i+2]=(i*7)%256; frame[i+3]=255;
  }
  const expectSha = sha256HexBytes(frame);
  out("[fid] host frame sha=" + expectSha.slice(0,20) + "\n");
  const r = await createBKCSandboxSession().run({
    name: "fid",
    entry: ["sh", "-c", "base64 -d > /tmp/px.raw; sha256sum /tmp/px.raw | cut -d' ' -f1; od -An -tu1 -N 16 /tmp/px.raw | head -1"],
    stdin: bytesToB64(frame),
    allowlist: [], timeoutMs: 60000,
  });
  out("[fid] exit=" + r.exitCode + " stdoutLen=" + (r.stdout||"").length + " stderr=" + JSON.stringify((r.stderr||"").slice(0,200)) + "\n[fid] guest=" + JSON.stringify((r.stdout||"").slice(0,200)) + "\n");
  out("[fid] 期望前16B: " + Array.from(frame.slice(0,16)).join(",") + "\n");
  done = true;
})().catch(e => { out("FATAL " + e + "\n"); done = true; });
Services.tm.spinEventLoopUntil("b64-fid", () => done);

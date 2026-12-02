// 加强流通道端到端回归（xpcshell dev）：文件通道（bytes/url/sha/配额/门控）
// + 图像通道（synthetic 帧源→shm→guest od+awk 统计）+ 诊断与探测。
let done = false;
// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
const HTTP_SHA = "afef16e009bcd537dcc84a5995ca3e05b1c0ef3b3379012589f1362ab2025a8d";

const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-sdk", Services.io.newURI("file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));
const { createBKCSandboxSession } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs");
const { probeMediaDecode } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxContent.sys.mjs");
const { runImageStats } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxScripts.sys.mjs");

Services.prefs.setBoolPref("bkc.sandbox.enabled", true);

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; dump("[PASS] " + label + "\n"); }
  else { failed++; dump("[FAIL] " + label + "\n"); }
}

function sha256Hex(bytes) {
  const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hasher.init(hasher.SHA256);
  hasher.update(bytes, bytes.length);
  const bin = hasher.finish(false);
  return Array.from(bin, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

// 与 BKCSandboxContent synthetic 帧源同式（确定性 ramp）
function syntheticFrame(w, h) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = (x * 4) % 256;
      rgba[i + 1] = (y * 2) % 256;
      rgba[i + 2] = (x + y) % 256;
      rgba[i + 3] = 255;
    }
  return rgba;
}

async function main() {
  const auditEvents = [];
  const session = createBKCSandboxSession({ audit: e => auditEvents.push(e) });

  // ---- T1 文件通道 bytes 源：guest sha256 与宿主逐位一致 ----
  const blob = new Uint8Array(256 * 1024);
  for (let i = 0; i < blob.length; i++) blob[i] = (i * 7 + 13) & 0xff;
  const expectSha = sha256Hex(blob);
  let r = await session.run({
    name: "file-bytes", distro: "alpine",
    entry: ["sh", "-c", "sha256sum /mnt/bkc/blob.bin | cut -d' ' -f1"],
    fileMounts: [{ guestPath: "/mnt/bkc", files: [{ name: "blob.bin", bytes: blob }] }],
    allowlist: [], timeoutMs: 60000,
  });
  dump("[t1] exit=" + r.exitCode + " stdout=" + JSON.stringify(r.stdout.slice(0, 80)) + " expect=" + expectSha.slice(0, 16) + " stderr=" + JSON.stringify((r.stderr||"").slice(0, 120)) + "\n");
  assert(r.exitCode === 0 && r.stdout.trim() === expectSha,
    "文件通道 bytes 源：256KB blob guest 侧 sha256 逐位一致");
  assert(r.diagnostics.content && r.diagnostics.content.file.granted === 1
    && r.diagnostics.content.file.bytes === blob.length,
    "诊断 content.file 计量：granted=1 bytes=256KB");
  assert(auditEvents.some(e => e.event === "file.served"),
    "审计 file.served 留证（含 sha 前缀）");

  // ---- T2 文件通道 url 源：宿主下载 + sha 校验 + guest 一致 ----
  Services.prefs.setBoolPref("bkc.sandbox.content.fileChannel.enabled", true);
  r = await session.run({
    name: "file-url", distro: "alpine",
    entry: ["sh", "-c", "sha256sum /mnt/bkc/net.bin | cut -d' ' -f1"],
    fileMounts: [{ guestPath: "/mnt/bkc", allowHosts: ["127.0.0.1"],
      files: [{ name: "net.bin", url: "http://127.0.0.1:8899/http-blob.bin",
        sha256: HTTP_SHA }] }],
    allowlist: [], timeoutMs: 60000,
  });
  dump("[t2] exit=" + r.exitCode + " stdout=" + JSON.stringify(r.stdout.slice(0, 80)) + " stderr=" + JSON.stringify((r.stderr||"").slice(0, 120)) + "\n");
  assert(r.exitCode === 0 && r.stdout.trim() === HTTP_SHA,
    "文件通道 url 源：宿主 http 下载 + sha256 校验 + guest 侧逐位一致");

  // ---- T3 sha256 不符 → 拒绝留证，guest 缺文件 ----
  r = await session.run({
    name: "file-shabad", distro: "alpine",
    entry: ["sh", "-c", "test -f /mnt/bkc/net.bin && echo present || echo absent"],
    fileMounts: [{ guestPath: "/mnt/bkc", allowHosts: ["127.0.0.1"],
      files: [{ name: "net.bin", url: "http://127.0.0.1:8899/http-blob.bin",
        sha256: "0".repeat(64) }] }],
    allowlist: [], timeoutMs: 60000,
  });
  dump("[t3] exit=" + r.exitCode + " stdout=" + JSON.stringify(r.stdout.slice(0, 80)) + " denied=" + JSON.stringify(r.diagnostics.content.file.deniedReasons) + "\n");
  assert(r.exitCode === 0 && r.stdout.includes("absent")
    && r.diagnostics.content.file.denied === 1
    && r.diagnostics.content.file.deniedReasons.some(s => s.includes("sha256")),
    "完整性红线：sha256 不符即拒绝留证（不静默放行坏文件）");

  // ---- T4 pref 门控关闭 → url 源拒绝（默认拒绝） ----
  Services.prefs.setBoolPref("bkc.sandbox.content.fileChannel.enabled", false);
  r = await session.run({
    name: "file-pref", distro: "alpine",
    entry: ["sh", "-c", "test -f /mnt/bkc/net.bin && echo present || echo absent"],
    fileMounts: [{ guestPath: "/mnt/bkc", allowHosts: ["127.0.0.1"],
      files: [{ name: "net.bin", url: "http://127.0.0.1:8899/http-blob.bin" }] }],
    allowlist: [], timeoutMs: 60000,
  });
  assert(r.exitCode === 0 && r.stdout.includes("absent")
    && r.diagnostics.content.file.deniedReasons.some(s => s.includes("fileChannel-disabled")),
    "pref 门控：fileChannel.enabled=false 时 url 源默认拒绝");

  // ---- T5 单文件配额 → 拒绝留证 ----
  Services.prefs.setIntPref("bkc.sandbox.content.fileMaxMB", 1);
  const bigBlob = new Uint8Array(2 * 1024 * 1024);
  r = await session.run({
    name: "file-quota", distro: "alpine",
    entry: ["sh", "-c", "test -f /mnt/bkc/big.bin && echo present || echo absent"],
    fileMounts: [{ guestPath: "/mnt/bkc", files: [{ name: "big.bin", bytes: bigBlob }] }],
    allowlist: [], timeoutMs: 60000,
  });
  Services.prefs.setIntPref("bkc.sandbox.content.fileMaxMB", 16);
  assert(r.exitCode === 0 && r.stdout.includes("absent")
    && r.diagnostics.content.file.deniedReasons.some(s => s.includes("over-single-file-cap")),
    "配额红线：单文件超限拒绝并留证（不静默截断）");

  // ---- T6 图像通道：synthetic 帧源 → shm → guest od+awk 统计 ----
  const w = 64, h = 64;
  const frame = syntheticFrame(w, h);
  // 宿主侧同式复算期望统计
  let sr = 0, sg = 0, sb = 0, amin = 255;
  for (let i = 0; i < frame.length; i += 4) {
    sr += frame[i]; sg += frame[i + 1]; sb += frame[i + 2];
    if (frame[i + 3] < amin) amin = frame[i + 3];
  }
  const m = w * h;
  const ir = await runImageStats(session, { source: "synthetic", width: w, height: h });
  assert(ir.ok && ir.stats.width === w && ir.stats.height === h,
    "图像通道：guest 统计出 w/h（64x64, shm→od+awk 全链）");
  assert(ir.ok
    && Math.abs(ir.stats.meanR - sr / m) < 0.01
    && Math.abs(ir.stats.meanG - sg / m) < 0.01
    && Math.abs(ir.stats.meanB - sb / m) < 0.01
    && ir.stats.alphaMin === amin,
    `图像通道统计逐位一致（meanR=${ir.stats?.meanR} meanG=${ir.stats?.meanG} meanB=${ir.stats?.meanB} alphaMin=${ir.stats?.alphaMin}）`);
  assert(ir.record.diagnostics.content.image.frames === 1
    && ir.record.diagnostics.content.image.bytes === frame.length,
    "诊断 content.image 计量：frames=1 bytes=" + frame.length);
  assert(ir.record.diagnostics.content.media
    && ir.record.diagnostics.content.media.hwVerified === false,
    "硬解探测：hwVerified=false 显式标注（配置≠能力，降级可见）");

  // ---- T7 raw 帧长度不符 → manifest 校验 fail-fast ----
  let threw = false;
  try {
    await session.run({
      name: "img-bad", distro: "alpine", entry: ["sh", "-c", "true"],
      imageJudge: { source: "raw", width: 2, height: 2, rgba: new Uint8Array(3) },
    });
  } catch (e) { threw = /rgba length/.test(String(e.message ?? e)); }
  assert(threw, "manifest 校验：raw 帧 rgba 长度不符 fail-fast");

  // ---- T8 普通任务诊断 content 为 null（零开销待命） ----
  r = await session.run({ name: "plain", distro: "alpine", entry: ["sh", "-c", "echo hi"] });
  assert(r.exitCode === 0 && r.diagnostics.content === null,
    "无通道声明任务：diagnostics.content 为 null（不引入开销）");

  // ---- T9 guestPath 穿越拒绝 ----
  threw = false;
  try {
    await session.run({
      name: "path-bad", distro: "alpine", entry: ["sh", "-c", "true"],
      fileMounts: [{ guestPath: "/mnt/../etc", files: [{ name: "x", bytes: "hi" }] }],
    });
  } catch (e) { threw = /guestPath/.test(String(e.message ?? e)); }
  assert(threw, "manifest 校验：guestPath 路径穿越拒绝");

  for (const e of auditEvents) {
    if (e.event === "content.denied") dump("[denied] " + e.target + " :: " + e.reason + "\n");
    if (e.event === "content.granted") dump("[granted] " + e.kind + " bytes=" + e.bytes + "\n");
  }
  dump(`[e2e] content channels: ${passed} passed, ${failed} failed\n`);
}

main()
  .then(() => { done = true; })
  .catch(e => { dump("[FATAL] " + (e.stack ?? e) + "\n"); done = true; });
Services.tm.spinEventLoopUntil("content-channel", () => done);
dump("[e2e] finished\n");

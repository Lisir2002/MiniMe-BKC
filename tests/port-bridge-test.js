// BKC 沙箱端口发布端到端回归（xpcshell 特权上下文）
// 验证：设备回环端口 → guest 内服务（busybox httpd）全链路 + 生命周期
//   1. 会话内：127.0.0.1:18080 能拿到 guest httpd 的响应（桥通）
//   2. 会话被超时击杀后：端口立即关闭（连接拒绝）——"标签死端口死"
//   3. 审计链：port.bound / port.conn / port.released 全留痕
//   4. diagnostics.ports 如实上报

// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
// 套件自洽：显式开启 BKC 沙箱（否则 createKernel 直接被 pref 拒绝）
Services.prefs.setBoolPref("bkc.sandbox.enabled", true);
const res = Services.io.getProtocolHandler("resource")
  .QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-sdk",
  Services.io.newURI("file://" + MC + "/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));
const HOST = "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxHost.sys.mjs";

let done = false, failures = [];
function assert(cond, label) {
  dump((cond ? "[PASS] " : "[FAIL] ") + label + "\n");
  if (!cond) failures.push(label);
}

const sts = Cc["@mozilla.org/network/socket-transport-service;1"]
  .getService(Ci.nsISocketTransportService);

// 设备侧最小 HTTP client：resolve = 已收字节（4s 看门狗兜底——nc 一次性
// 响应模型不发读侧 EOF）；连接失败 = reject。
function httpGet(port) {
  return new Promise((resolve, reject) => {
    let buf = "";
    let watchdog;
    try {
      const t = sts.createTransport([], "127.0.0.1", port, null, null);
      const out = t.openOutputStream(Ci.nsITransport.OPEN_UNBUFFERED, 0, 0);
      const ins = t.openInputStream(0, 0, 0);
      const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
        Ci.nsIBinaryInputStream
      );
      bis.setInputStream(ins);
      watchdog = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
      watchdog.initWithCallback({
        QueryInterface: ChromeUtils.generateQI(["nsITimerCallback"]),
        notify() { try { t.close(Cr.NS_OK); } catch {} resolve(buf); },
      }, 4000, Ci.nsITimer.TYPE_ONE_SHOT);
      
      const outAsync = out.QueryInterface(Ci.nsIAsyncOutputStream);
      outAsync.asyncWait({
        QueryInterface: ChromeUtils.generateQI(["nsIAsyncOutputStreamWaitCallback"]),
        onOutputStreamReady() {
          try {
            const req = "GET / HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n";
            out.write(req, req.length);
          } catch (e) { finish(reject, e); return; }
          const inAsync = ins.QueryInterface(Ci.nsIAsyncInputStream);
          const pump = () => inAsync.asyncWait({
            QueryInterface: ChromeUtils.generateQI(["nsIAsyncInputStreamWaitCallback"]),
            onInputStreamReady() {
              try {
                const avail = ins.available();
                const arr = bis.readByteArray(avail);
                buf += new TextDecoder().decode(new Uint8Array(arr));
              } catch (e2) {
                if (e2.result === Cr.NS_BASE_STREAM_CLOSED) {
                  try { t.close(Cr.NS_OK); } catch {}
                  finish(resolve, buf);
                  return;
                }
                finish(reject, e2);
                return;
              }
              pump();
            },
          }, 0, 0, Services.tm.currentThread);
          pump();
        },
      }, 0, 0, Services.tm.currentThread);
    } catch (e) {
      finish(reject, e);
    }
  });
  function finish(fn, arg) {
    try { fn(arg); } catch { /* settled twice */ }
  }
}

// xpcshell 无 setTimeout：sleep 走 nsITimer（事件循环驱动）
const sleep = ms => new Promise(resolve => {
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  timer.initWithCallback({
    QueryInterface: ChromeUtils.generateQI(["nsITimerCallback"]),
    notify: resolve,
  }, ms, Ci.nsITimer.TYPE_ONE_SHOT);
});
const withTimeout = (p, ms) => Promise.race([
  p,
  sleep(ms).then(() => { throw new Error("call timeout"); }),
]);

async function main() {
  const { createBKCSandboxSession } = ChromeUtils.importESModule(HOST);
  const auditEvents = [];
  const session = createBKCSandboxSession({
    audit: e => { auditEvents.push(e); dump("[audit] " + e.event + " " + JSON.stringify(Object.assign({}, e, {event: undefined, t: undefined})) + "\n"); },
  });

  const p = session.run({
    name: "port-bridge-e2e",
    entry: ["sh", "-c",
      "while true; do printf 'HTTP/1.0 200 OK\\r\\nContent-Length: 25\\r\\n\\r\\n<h1>bkc-port-bridge</h1>' | nc -l -p 8080; done"],
    allowlist: [],
    portForwards: [{ device: 18080, guest: 8080 }],
    timeoutMs: 9000,
  });

  // 阶段 1：轮询设备端口直至拿到 guest 响应（桥通）
  let body = null, lastErr = null;
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    try {
      body = await withTimeout(httpGet(18080), 4000);
      if (body.includes("bkc-port-bridge")) break;
      dump("[poll] got " + body.length + "B no marker\n");
    } catch (e) { lastErr = e; body = null; dump("[poll] refused: " + String(e.message ?? e).slice(0, 60) + "\n"); }
  }
  dump("[e2e] device->guest response: " +
    (body ? body.length + "B, has-marker=" + body.includes("bkc-port-bridge") : "none") + "\n");
  assert(body && body.includes("bkc-port-bridge"),
    "设备 127.0.0.1:18080 拿到 guest httpd 响应（桥全链路通）");
  assert(auditEvents.some(e => e.event === "port.bound" && e.device === 18080),
    "审计 port.bound 留痕");
  assert(auditEvents.some(e => e.event === "port.conn" && e.guest === 8080),
    "审计 port.conn 留痕");

  // 阶段 2：会话被超时击杀，端口必须随之关闭
  const r = await p;
  dump("[e2e] session end: exit=" + r.exitCode +
    " stderr=" + (r.stderr || "").slice(0, 60) + "\n");
  assert(r.exitCode === -1 && /timeout after 9000ms/.test(r.stderr),
    "会话按预期被超时击杀");
  assert(auditEvents.some(e => e.event === "port.released"),
    "审计 port.released 留痕（会话终结）");

  let refused = false;
  try { await withTimeout(httpGet(18080), 2000); } catch (e) { refused = true; }
  assert(refused, "会话死后端口立即关闭（设备连接被拒）");

  // 阶段 3：诊断如实上报
  const d = r.diagnostics;
  dump("[e2e] diagnostics.ports=" + JSON.stringify(d.ports) + "\n");
  assert(d.ports && d.ports.length === 1 &&
    d.ports[0].device === 18080 && d.ports[0].guest === 8080 && d.ports[0].bound === true,
    "diagnostics.ports 如实上报发布事实");
  assert(d.dns && d.dns.primary === "record-wrapper-broken",
    "端口发布使 net 挂载，dns 通道诊断如实上报（dev 构建 L1 缺陷可见）");
}

main().catch(e => { failures.push("uncaught: " + (e.message ?? e)); done = true; })
  .finally(() => { done = true; });
Services.tm.spinEventLoopUntil("port-bridge-test", () => done);
dump(failures.length
  ? "[port-bridge] FAILED: " + failures.join(" | ") + "\n"
  : "[port-bridge] ALL PASS\n");

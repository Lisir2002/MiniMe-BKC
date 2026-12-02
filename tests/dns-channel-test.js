// BKC 沙箱 DNS 解析通道回归（xpcshell 特权上下文）
// 验证宿主代答架构落地：
//   1. probeDnsChannel 判定本构建 L1 宿主通道可用性（dev 预期 record-wrapper-broken）
//   2. lookup 走 L1 → 显式降级 L2 探针（dns.degraded 审计可见）
//   3. 正缓存：二次 lookup 不再发起探测
//   4. 负缓存：NXDOMAIN 二次 lookup 不再发起探测
//   5. 白名单拒绝路径不受影响（dns.denied + ENOTFOUND）
//   6. 全链路：lookup 签发 IP 后 connect（防 rebinding 门控）仍可用

// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
const res = Services.io.getProtocolHandler("resource")
  .QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-comp",
  Services.io.newURI("file://" + MC + "/toolkit/components/bkc-sandbox/"));
const NET = "resource://bkc-comp/BKCSandboxNet.sys.mjs";

let done = false, failures = [];

function assert(cond, label) {
  dump((cond ? "[PASS] " : "[FAIL] ") + label + "\n");
  if (!cond) failures.push(label);
}

async function main() {
  const { BKCSandboxNet, probeDnsChannel } = ChromeUtils.importESModule(NET);

  // 1. 通道诊断（进程内缓存）
  const ch1 = await probeDnsChannel();
  const ch2 = await probeDnsChannel();
  dump("[dns-channel] primary=" + ch1.primary + " detail=" + ch1.detail + "\n");
  assert(ch1.primary === "record-wrapper-broken" || ch1.primary === "ok",
    "probeDnsChannel 返回可判定的 primary（实际 " + ch1.primary + "）");
  assert(ch1 === ch2, "probeDnsChannel 结果进程内缓存");

  // 审计记录器
  const events = [];
  const audit = e => events.push(e);
  const allowlist = ["localhost", "example.com", "nx-reserved.invalid"];
  const backend = BKCSandboxNet.backend({ allowlist, audit });

  const count = (ev, pred) => events.filter(e => e.event === ev && (!pred || pred(e))).length;

  // 2. lookup：L1 不可用 → 显式降级探针
  const addrs = await backend.lookup("localhost");
  dump("[lookup] localhost -> " + addrs.join(", ") + "\n");
  assert(Array.isArray(addrs) && addrs.length > 0, "lookup 返回非空 IPv4 列表");
  assert(count("dns.degraded") === 1, "降级显式可见：dns.degraded 恰 1 次");
  assert(events.some(e => e.event === "dns.resolved" && e.host === "localhost" && e.path === "probe"),
    "dns.resolved 记录真实路径 probe");

  // 3. 正缓存：二次 lookup 不再探测
  const addrs2 = await backend.lookup("localhost");
  assert(addrs2.join(",") === addrs.join(","), "缓存命中返回一致结果");
  assert(count("dns.degraded") === 1, "正缓存：探测未重复发起");
  assert(events.some(e => e.event === "dns.resolved" && e.cached === true),
    "缓存命中在审计中标记 cached=true");

  // 4. 负缓存：NXDOMAIN
  let negErr = null;
  try { await backend.lookup("nx-reserved.invalid"); } catch (e) { negErr = e; }
  assert(negErr && negErr.code === "ENOTFOUND", "NXDOMAIN 拒绝并带 ENOTFOUND");
  const degradedAfterNeg = count("dns.degraded");
  let negErr2 = null;
  try { await backend.lookup("nx-reserved.invalid"); } catch (e) { negErr2 = e; }
  assert(negErr2 && negErr2.code === "ENOTFOUND", "NXDOMAIN 二次仍拒绝");
  assert(count("dns.degraded") === degradedAfterNeg, "负缓存：二次 NXDOMAIN 未再探测");

  // 5. 白名单拒绝路径不变
  let denyErr = null;
  try { await backend.lookup("not-allowlisted.example"); } catch (e) { denyErr = e; }
  assert(denyErr && denyErr.code === "ENOTFOUND", "白名单外域名拒绝");
  assert(count("dns.denied") === 1, "dns.denied 审计恰 1 次");

  // 6. 全链路：签发 IP 后 connect（http://example.com 抓首页头）
  const body = await new Promise((resolve, reject) => {
    let buf = "";
    const conn = backend.connect({ host: "example.com", port: 80 }, {
      onConnect() {
        conn.write(new TextEncoder().encode("GET / HTTP/1.0\r\nHost: example.com\r\n\r\n"));
      },
      onData(d) { buf += new TextDecoder().decode(d); },
      onEnd() { resolve(buf); },
      onClose(e) { if (!buf) reject(e ?? new Error("closed before data")); },
    });
  });
  const m = body.match(/^HTTP\/1\.[01] (\d{3})/m);
  dump("[e2e] example.com -> " + (m ? m[1] : "?") + " (" + body.length + "B)\n");
  assert(m && (m[1] === "200" || m[1] === "301"), "lookup 签发 IP 后 connect 全链路可用");
  await backend.close();

  done = true;
}

main().catch(e => { failures.push("uncaught: " + (e.message ?? e)); done = true; });
Services.tm.spinEventLoopUntil("dns-channel-test", () => done);
dump(failures.length
  ? "[dns-channel] FAILED: " + failures.join(" | ") + "\n"
  : "[dns-channel] ALL PASS\n");

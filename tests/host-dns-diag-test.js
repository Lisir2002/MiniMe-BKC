// Host 级会话验证：diagnostics.dns 采集 + 带网络任务的诊断归因
// 源码根：优先环境变量 BKC_SRC，回退到本仓库路径（可移植，勿写死开发机路径）
const MC = (() => { try { const v = Services.env.get("BKC_SRC"); if (v) return v; } catch (_) {} return "/workspace/MiniMe-BKC"; })();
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

async function main() {
  const { createBKCSandboxSession } = ChromeUtils.importESModule(HOST);
  const session = createBKCSandboxSession();
  const r = await session.run({
    name: "dns-diag-smoke",
    entry: ["sha256sum"],
    stdin: "host-diagnostics",
    allowlist: ["localhost"],
    timeoutMs: 30000,
  });
  dump("[host] exit=" + r.exitCode + " dur=" + r.durationMs + "ms\n");
  const d = r.diagnostics;
  dump("[host] diagnostics.dns=" + JSON.stringify(d.dns) + "\n");
  assert(r.exitCode === 0, "带网络挂载的任务正常完成");
  assert(d && d.dns && d.dns.primary === "record-wrapper-broken",
    "diagnostics.dns 采集了通道事实（primary=" + (d.dns?.primary ?? "null") + "）");
  assert(d.dns && d.dns.detail.includes("unreadable record"),
    "通道事实携带根因 detail");
  await 0;
}

main().catch(e => { failures.push("uncaught: " + (e.message ?? e)); done = true; })
  .finally(() => { done = true; });
Services.tm.spinEventLoopUntil("host-dns-diag-test", () => done);
dump(failures.length
  ? "[host-dns-diag] FAILED: " + failures.join(" | ") + "\n"
  : "[host-dns-diag] ALL PASS\n");

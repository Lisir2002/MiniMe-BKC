// BKC Agent 控制面回归（xpcshell 特权上下文）
// 覆盖：pref 门控 / 令牌三态（错·重用·过期）/ attach 与租约仲裁 /
//   scope / cap 拒绝 / snapshot 形态 / act click·fill 闭环 /
//   navigate → stale-ref / eval 受限求值 / detach / revoke kill switch /
//   TCP e2e 全链 / 断线自动 detach / 审计全链
let done = false;

const { issueToken, createAgentPlane, serveAgentPlane } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAgent.sys.mjs");

const sts = Cc["@mozilla.org/network/socket-transport-service;1"]
  .getService(Ci.nsISocketTransportService);

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; dump("[PASS] " + label + "\n"); }
  else { failed++; dump("[FAIL] " + label + "\n"); }
}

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

// 设备侧 agent client：行分隔 JSON-RPC over 回环 TCP
function openAgentConn(port) {
  let pending = [], buf = "", closed = false, outReady = false;
  const t = sts.createTransport([], "127.0.0.1", port, null, null);
  const out = t.openOutputStream(Ci.nsITransport.OPEN_UNBUFFERED, 0, 0)
    .QueryInterface(Ci.nsIAsyncOutputStream);
  const ins = t.openInputStream(0, 0, 0);
  const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
    Ci.nsIBinaryInputStream);
  bis.setInputStream(ins);
  const inAsync = ins.QueryInterface(Ci.nsIAsyncInputStream);
  const outAsync = out;

  const drain = () => {
    let idx;
    try {
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line && pending.length) {
          const p = pending.shift();
          try { p.resolve(JSON.parse(line)); }
          catch (e) { dump("[client] parse failed line=" + line.slice(0, 120) + " err=" + e + "\n"); p.reject(e); }
        }
      }
    } catch (e) {
      dump("[client] drain error: " + (e.stack ?? e) + "\n");
      throw e;
    }
  };

  const pump = () => inAsync.asyncWait({
    QueryInterface: ChromeUtils.generateQI(["nsIAsyncInputStreamWaitCallback"]),
    onInputStreamReady() {
      try {
        const avail = ins.available();
        buf += new TextDecoder().decode(new Uint8Array(bis.readByteArray(avail)));
      } catch (e) {
        closed = true;
        for (const p of pending) p.reject(new Error("conn closed"));
        pending = [];
        return;
      }
      drain();
      pump();
    },
  }, 0, 0, Services.tm.currentThread);
  pump();

  outAsync.asyncWait({
    QueryInterface: ChromeUtils.generateQI(["nsIAsyncOutputStreamWaitCallback"]),
    onOutputStreamReady() { outReady = true; },
  }, 0, 0, Services.tm.currentThread);

  return {
    async send(msg) {
      for (let i = 0; i < 50 && !outReady && !closed; i++) await sleep(5);
      if (closed) throw new Error("conn closed");
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        try {
          const bytes = new TextEncoder().encode(JSON.stringify(msg) + "\n");
          let bin = "";
          for (const b of bytes) bin += String.fromCharCode(b);
          out.write(bin, bin.length);
        } catch (e) { reject(e); }
      });
    },
    close() { try { t.close(Cr.NS_OK); } catch {} },
  };
}

async function main() {
  const auditEvents = [];
  const audit = e => auditEvents.push(e);
  const plane = createAgentPlane({ audit });
  const lastEvent = name => auditEvents.filter(e => e.event === name).pop();

  // ---- 1. pref 总门控（默认拒绝） ----
  Services.prefs.setBoolPref("bkc.sandbox.agent.enabled", false);
  let threw = false;
  try { issueToken({ contexts: ["ctx-main"], audit }); } catch { threw = true; }
  assert(threw, "pref 关闭时 issueToken 直接拒绝");
  assert(lastEvent("agent.denied")?.reason === "pref-disabled",
    "审计 agent.denied reason=pref-disabled 留证");

  // ---- 2. 开启 + 令牌签发 ----
  Services.prefs.setBoolPref("bkc.sandbox.agent.enabled", true);
  Services.prefs.setIntPref("bkc.sandbox.agent.maxSessions", 8);
  const t1 = issueToken({ contexts: ["ctx-main"], label: "test-agent", audit });
  assert(/^[0-9a-f]{64}$/.test(t1.token), "令牌为 64 hex CSPRNG 随机串");
  assert(lastEvent("agent.token-issued")?.contexts?.includes("ctx-main"),
    "审计 agent.token-issued 记录 scope（不含令牌本体）");

  // ---- 3. 错令牌 ----
  const rBad = plane.attach({ token: "f".repeat(64) });
  assert(rBad.ok === false && rBad.error.code === "E_AUTH", "错令牌 attach → E_AUTH");
  assert(lastEvent("agent.denied")?.reason === "unknown-token", "审计留证 unknown-token");

  // ---- 4. 令牌单次使用 ----
  const t2 = issueToken({ contexts: ["ctx-main"], audit });
  const r1 = plane.attach({ token: t2.token, agent: "agent-a" });
  assert(r1.ok === true && r1.session.id.startsWith("as-"), "正确令牌 attach 成功");
  const rAgain = plane.attach({ token: t2.token });
  assert(rAgain.ok === false && rAgain.error.code === "E_AUTH",
    "令牌复用 → E_AUTH token-already-used");

  // ---- 5. 过期令牌 ----
  const t3 = issueToken({ contexts: ["ctx-main"], ttlMs: 1, audit });
  await sleep(30);
  const rExp = plane.attach({ token: t3.token });
  assert(rExp.ok === false && rExp.error.code === "E_AUTH", "过期令牌 → E_AUTH");
  assert(lastEvent("agent.denied")?.reason === "token-expired", "审计留证 token-expired");

  // ---- 6. 会话进入状态 ----
  assert(plane.status.sessions.some(s => s.id === r1.session.id),
    "plane.status.sessions 含存活会话");
  assert(lastEvent("agent.attach")?.contexts?.includes("ctx-main"), "审计 agent.attach");

  // ---- 7. context 独占租约（并发仲裁） ----
  const t4 = issueToken({ contexts: ["ctx-main"], audit });
  const rBusy = plane.attach({ token: t4.token });
  assert(rBusy.ok === false && rBusy.error.code === "E_BUSY" &&
    rBusy.error.message.includes("ctx-main"),
    "同 context 第二 agent attach → E_BUSY context-busy");

  // ---- 8. snapshot 形态 ----
  const snap = r1.session.rpc("snapshot", { context: "ctx-main" });
  assert(snap.ok && snap.result.generation === 1 && snap.result.context === "ctx-main",
    "snapshot：context + generation=1");
  const root = snap.result.root;
  assert(root.role === "document" && root.children.length === 5,
    "snapshot：document 树 + 5 个子节点（heading/textbox×2/button/link）");
  const refs = [];
  (function walk(n) { refs.push(n.ref); (n.children ?? []).forEach(walk); })(root);
  assert(new Set(refs).size === refs.length, "snapshot：ref-id 全局唯一");
  const btn = root.children.find(n => n.role === "button");
  const userBox = root.children.find(n => n.name === "用户名");
  assert(!!btn && !!userBox, "snapshot：可寻址 button/textbox 节点存在");
  assert(lastEvent("agent.snapshot")?.nodes === refs.length, "审计 agent.snapshot 带节点数");

  // ---- 9. scope 越界拒绝 ----
  const rScope = r1.session.rpc("snapshot", { context: "ctx-other" });
  assert(rScope.ok === false && rScope.error.code === "E_SCOPE",
    "scope 外 context snapshot → E_SCOPE");
  assert(lastEvent("agent.refused")?.op === "snapshot", "审计 agent.refused 留证");

  // ---- 10. 能力拒绝（eval 默认不给） ----
  const rEvalDeny = r1.session.rpc("eval", { context: "ctx-main", expression: "1+1" });
  assert(rEvalDeny.ok === false && rEvalDeny.error.code === "E_CAP",
    "未声明 eval → E_CAP（写路径默认不给）");
  const rClick = r1.session.rpc("act", { context: "ctx-main", op: "click", ref: btn.ref });
  assert(rClick.ok && rClick.result.clicks === 1, "act click 闭环：按钮计数 +1");
  assert(lastEvent("agent.act")?.op === "click", "审计 agent.act 留痕");

  // ---- 11. fill 闭环 + 快照可见变化 ----
  const rFill = r1.session.rpc("act", { context: "ctx-main", op: "fill",
    ref: userBox.ref, value: "bkc-agent" });
  assert(rFill.ok && rFill.result.filled === userBox.ref, "act fill 成功");
  const snap2 = r1.session.rpc("snapshot", { context: "ctx-main" });
  const userBox2 = snap2.result.root.children.find(n => n.name === "用户名");
  assert(userBox2?.value === "bkc-agent", "fill 后快照可见值变化（快照-行动循环闭环）");

  // ---- 12. navigate → 旧 ref 立即失效 ----
  const rNav = r1.session.rpc("act", { context: "ctx-main", op: "navigate",
    url: "https://example.test/login" });
  assert(rNav.ok && rNav.result.navigated === "https://example.test/login",
    "act navigate 成功");
  const rStale = r1.session.rpc("act", { context: "ctx-main", op: "click", ref: btn.ref });
  assert(rStale.ok === false && rStale.error.code === "E_STALE_REF",
    "导航后旧 ref act → E_STALE_REF（绝不静默错点）");
  assert(lastEvent("agent.stale-ref")?.method === "act", "审计 agent.stale-ref 留证");
  const snap3 = r1.session.rpc("snapshot", { context: "ctx-main" });
  assert(snap3.result.url === "https://example.test/login" &&
    snap3.result.root.children.length === 5 &&
    !snap3.result.root.children.some(n => n.ref === btn.ref),
    "导航后新树重建且 ref 换号（ref 绝不复用，stale 检测地基）");

  // ---- 13. eval（显式授权 + 受限求值） ----
  const rEval = r1.session.rpc("eval", { context: "ctx-main", expression: "40+2" });
  assert(rEval.ok === false, "旧会话无 eval 能力（令牌 caps 绑定不可扩权）");
  const t5 = issueToken({ contexts: ["ctx-main"], capabilities: ["snapshot", "eval"], audit });
  const rDetach1 = plane.detach(r1.session.id, "test-done");
  assert(rDetach1 === true, "detach 释放会话");
  const r2 = plane.attach({ token: t5.token, agent: "agent-b" });
  assert(r2.ok === true, "租约释放后新 agent 立即接手");
  const rEval2 = r2.session.rpc("eval", { context: "ctx-main", expression: "40+2" });
  assert(rEval2.ok && rEval2.result.value === 42, "eval 受限求值 40+2=42");
  const rEvalBad = r2.session.rpc("eval", { context: "ctx-main", expression: "alert(1)" });
  assert(rEvalBad.ok === false && rEvalBad.error.code === "E_INVALID",
    "eval 非算术表达式 → E_INVALID（不在 chrome 执行任意表达式）");

  // ---- 14. revoke kill switch ----
  plane.detach(r2.session.id, "test-done"); // 先释放 agent-b 的 ctx-main 租约
  const t6 = issueToken({ contexts: ["ctx-main"], audit });
  const r3 = plane.attach({ token: t6.token, agent: "agent-c" });
  assert(r3.ok === true, "第三个 agent attach 成功（复用释放的租约）");
  const revoked = plane.revoke(r3.session.id);
  assert(revoked === true, "revoke kill switch 强制拔线");
  const rAfterRevoke = r3.session.rpc("ping", {});
  assert(rAfterRevoke.ok === false && rAfterRevoke.error.code === "E_DETACHED",
    "revoke 后 RPC → E_DETACHED");
  assert(!!lastEvent("agent.revoked"), "审计 agent.revoked（与正常 detach 区分）");

  // ---- 15. TCP e2e 全链 ----
  const server = serveAgentPlane(plane, audit);
  assert(server.port > 0, "回环 JSON-RPC server 启动（内核分配端口 " + server.port + "）");
  const conn = openAgentConn(server.port);
  const first = await withTimeout(conn.send({ id: 1, method: "snapshot",
    params: { context: "ctx-main" } }), 4000);
  assert(first.ok === false && first.error.code === "E_AUTH",
    "TCP：未 attach 先请求 → E_AUTH（首请求必须 attach）");
  const t7 = issueToken({ contexts: ["ctx-main", "ctx-other"],
    capabilities: ["snapshot", "click"], audit });
  const attachRes = await withTimeout(conn.send({ id: 2, method: "attach",
    params: { token: t7.token, agent: "tcp-agent" } }), 4000);
  assert(attachRes.ok === true && attachRes.result.sessionId, "TCP：attach 成功");
  const tcpSnap = await withTimeout(conn.send({ id: 3, method: "snapshot",
    params: { context: "ctx-main" } }), 4000);
  assert(tcpSnap.ok && tcpSnap.result.generation === 1, "TCP：snapshot 成功");
  const tcpBtn = tcpSnap.result.root.children.find(n => n.role === "button");
  const tcpClick = await withTimeout(conn.send({ id: 4, method: "act",
    params: { context: "ctx-main", op: "click", ref: tcpBtn.ref } }), 4000);
  assert(tcpClick.ok && tcpClick.result.clicks === 1, "TCP：act click 闭环");
  const tcpScope = await withTimeout(conn.send({ id: 5, method: "snapshot",
    params: { context: "about:blank" } }), 4000);
  assert(tcpScope.ok === false && tcpScope.error.code === "E_SCOPE", "TCP：scope 拒绝照常生效");

  // ---- 16. 断线自动 detach（连接生命周期 = 会话生命周期） ----
  const sid = attachRes.result.sessionId;
  conn.close();
  await sleep(200);
  assert(!plane.status.sessions.some(s => s.id === sid),
    "连接关闭 → 会话自动 detach（租约释放）");
  assert(lastEvent("agent.detach")?.reason === "connection-closed" &&
    lastEvent("agent.detach")?.id === sid, "审计 agent.detach reason=connection-closed");

  // 重新拿同一 context（证明租约已释放）
  const t8 = issueToken({ contexts: ["ctx-main"], audit });
  const r4 = plane.attach({ token: t8.token });
  assert(r4.ok === true, "断线后租约可立即再授");
  plane.detach(r4.session.id, "test-done");

  // ---- 17. 审计全链 ----
  const kinds = new Set(auditEvents.map(e => e.event));
  const expectKinds = ["agent.token-issued", "agent.denied", "agent.attach",
    "agent.detach", "agent.revoked", "agent.snapshot", "agent.act",
    "agent.refused", "agent.stale-ref"];
  assert(expectKinds.every(k => kinds.has(k)),
    "审计全链：9 类 agent.* 事件全部留痕（缺 " +
      expectKinds.filter(k => !kinds.has(k)).join(",") + "）");
  server.close();
  assert(!!lastEvent("agent.server-closed"), "server.close() 幂等收尾 + 审计");

  dump(`\n==== agent-plane 回归：${passed} PASS / ${failed} FAIL ====\n`);
  dump("[audit-summary] " + auditEvents.length + " 事件, " + kinds.size + " 类\n");
  done = true;
}

main().catch(e => {
  dump("[FATAL] " + (e.stack ?? e) + "\n");
  done = true;
});
Services.tm.spinEventLoopUntil("agent-plane-test", () => done);

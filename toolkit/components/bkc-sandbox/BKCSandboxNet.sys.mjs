// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxNet — BKC 沙箱网络桥（unkernel NetBackend 契约的 Gecko 实现）。
 *
 * unkernel SDK 的 net 后端插槽接受任意实现 connect/lookup 的对象；
 * 本模块用 Gecko 网络栈实现同一契约，使沙箱流量：
 *   - 走内核原生 socket transport（替代 directBackend/wispBackend）
 *   - 经过出站白名单裁决（默认拒绝）与 DNS rebinding 防护
 *   - 产出审计记录（未来回灌 BKC 信誉系统）
 *
 * 契约（与 unkernel core/net.ts 逐字对齐）：
 *   connect({ host, port }, ev) -> NetConnection
 *   lookup(name) -> Promise<string[]>（IPv4 点分四段；宿主通道优先，
 *                  降级显式可见，见 resolveThroughHost）
 *   close() -> 丢弃全部连接
 *
 * 本文件运行在 Gecko chrome 特权上下文（parent process），无 DOM 依赖。
 */

const { XPCOMUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/XPCOMUtils.sys.mjs"
);

// 定时器 shim（同组件，side-effect 安装 setTimeout/clearTimeout 到 backstage）。
// dnsProbe 的超时兜底依赖它；生产链路中 Host 也会先行加载，双保险幂等。
ChromeUtils.importESModule(
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxShim.sys.mjs"
);

const PORTBRIDGE_URI =
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxPortBridge.sys.mjs";

const lazy = {};

// 注意：XPCOMUtils.defineLazyServiceGetter 的 QI 视图在本构建下存在
// 接口成员转换缺陷（DNS asyncResolve 与 socket createTransport 均实测
// 抛 "Could not convert JavaScript argument"），故 DNS/socket 服务一律
// Cc.getService 直取。
const gSocketTransportService = Cc["@mozilla.org/network/socket-transport-service;1"]
  .getService(Ci.nsISocketTransportService);

// 注意：DNS service 用 Cc.getService 直取。XPCOMUtils.defineLazyServiceGetter
// 的 QI 视图下 asyncResolve 会抛 "Could not convert JavaScript argument"
// （接口视图差异，实测确认），直取实例无此问题。
const gDNSService = Cc["@mozilla.org/network/dns-service;1"].getService(
  Ci.nsIDNSService
);

/**
 * UDP DNS 探测器（后手备援路径）。
 *
 * 背景：本构建的 xpcshell/chrome 环境下 nsIDNSRecord 是"空壳"wrapper
 * （xpconnect 不展开任何接口成员，rewind/getNextAddrAsString/canonicalName
 * 全部不可见，实测确认），nsIDNSService.asyncResolve 因此拿不到解析结果。
 * 本函数用 nsIUDPSocket 向系统 resolver（/etc/resolv.conf）发标准 A 查询，
 * 自行解析响应，绕过损坏的 record wrapper。
 *
 * 安全性：仅向系统配置的 resolver 查询白名单放行的域名，结果 IP 仍经
 * policy.noteIssuedIPs 签发（connect 门控不变），无新增信任边界。
 *
 * @param {string} name 域名
 * @param {number} [timeoutMs=4000]
 * @returns {Promise<string[]>} IPv4 点分四段列表
 */

/**
 * 跳过一个 DNS 域名字段（RFC 1035 §4.1.4）。
 * 关键语义：压缩指针（0xC0 前缀）一经出现即为名字终结——
 * 旧实现把指针字节误当标签长度在标签循环里跳走，CDN 多级
 * CNAME 响应解析错位（dl-cdn 案例根因）。
 *
 * @returns {number} 名字结束后的偏移
 */
function skipDnsName(resp, i) {
  while (i < resp.length) {
    const len = resp[i];
    if (len === 0) return i + 1;
    if ((len & 0xc0) === 0xc0) return i + 2; // 指针：2 字节即终结
    if (len & 0xc0) throw new Error(`DNS name: bad label length 0x${len.toString(16)} @${i}`);
    i += 1 + len;
  }
  throw new Error("DNS name: truncated");
}

function dnsProbe(name, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    // 1. 系统 resolver 地址
    let ns = "127.0.0.53"; // systemd-resolved 默认
    try {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath("/etc/resolv.conf");
      const is = Cc["@mozilla.org/network/file-input-stream;1"]
        .createInstance(Ci.nsIFileInputStream);
      is.init(f, -1, 0, 0);
      const sis = Cc["@mozilla.org/scriptableinputstream;1"]
        .createInstance(Ci.nsIScriptableInputStream);
      sis.init(is);
      const content = sis.read(sis.available());
      sis.close();
      is.close();
      const m = content.match(/^\s*nameserver\s+(\d+\.\d+\.\d+\.\d+)/m);
      if (m) ns = m[1];
    } catch { /* fallback 默认 */ }

    // 2. 构造标准 DNS A 查询（RD=1）
    const id = (Math.random() * 65536) | 0;
    const bytes = [
      (id >> 8) & 0xff, id & 0xff,
      0x01, 0x00,             // flags: RD
      0x00, 0x01,             // qdcount
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];
    for (const label of name.split(".")) {
      bytes.push(label.length);
      for (let i = 0; i < label.length; i++) bytes.push(label.charCodeAt(i));
    }
    bytes.push(0, 0x00, 0x01, 0x00, 0x01); // root + qtype A + qclass IN
    const query = Uint8Array.from(bytes);

    // 3. 发送 + 收包解析
    const prin = Services.scriptSecurityManager.getSystemPrincipal();
    const udp = Cc["@mozilla.org/network/udp-socket;1"].createInstance(
      Ci.nsIUDPSocket
    );
    udp.init(-1, false, prin);

    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { udp.close(); } catch { /* already closed */ }
      fn(arg);
    };
    const timer = setTimeout(() => {
      // 注意 code：超时不是 NXDOMAIN，不得进负缓存（ENOTFOUND 专属）
      finish(reject, Object.assign(new Error(`DNS probe timeout (${ns})`), { code: "ETIMEDOUT" }));
    }, timeoutMs);

    udp.asyncListen({
      QueryInterface: ChromeUtils.generateQI(["nsIUDPSocketListener"]),
      onPacketReceived(sock, packet) {
        try {
          const resp = new Uint8Array(packet.rawData);
          if (((resp[0] << 8) | resp[1]) !== id) return; // 非本次查询
          const rcode = resp[3] & 0x0f;
          const ancount = (resp[6] << 8) | resp[7];
          if (rcode !== 0 || !ancount) {
            finish(reject, Object.assign(
              new Error(`DNS rcode=${rcode} answers=${ancount}`),
              { code: rcode === 3 ? "ENOTFOUND" : undefined }
            ));
            return;
          }
          // 跳过 question section
          let i = skipDnsName(resp, 12);
          i += 4; // qtype(2) + qclass(2)
          const addrs = [];
          for (let a = 0; a < ancount && i < resp.length; a++) {
            i = skipDnsName(resp, i);
            if (i + 10 > resp.length) break;
            const type = (resp[i] << 8) | resp[i + 1];
            const rdlength = (resp[i + 8] << 8) | resp[i + 9];
            if (type === 1 && rdlength === 4 && i + 14 <= resp.length) {
              addrs.push(`${resp[i + 10]}.${resp[i + 11]}.${resp[i + 12]}.${resp[i + 13]}`);
            }
            i += 10 + rdlength;
          }
          if (addrs.length) finish(resolve, addrs);
          else finish(reject, Object.assign(new Error("no A records"), { code: "ENODATA" }));
        } catch (e) {
          finish(reject, e);
        }
      },
      onStopListening(sock, status) {
        // socket 关闭时若尚未 settled，让超时兜底
      },
    });

    udp.send(ns, 53, query);
  });
}

const RESOLVE_FLAGS_IPV4_ONLY = Ci.nsIDNSService.RESOLVE_DISABLE_IPV6;

// ---------------------------------------------------------------------------
// DNS 解析通道分层（宿主代答架构）：
//
//   L1 宿主通道  nsIDNSService.asyncResolve —— Gecko 平台解析器。
//               getaddrinfo 兜底、/etc/hosts、NSS、平台缓存、TRR/DoH
//               策略全部继承；生产构建的主路径。协议完备性归平台，
//               沙箱不再自己实现协议。
//   L2 降级探针  dnsProbe()（上方）—— 仅当 L1 在本构建 dev 环境不可用
//               （nsIDNSRecord 空壳 wrapper 缺陷，实测确认）时兜底；
//               显式降级可见（audit dns.degraded），不静默顶班。
//   L3 拒绝     白名单外一律拒绝（gateDNS），三条路径共用。
//
// 迷你解析器的协议子集就此冻结：不再向 DNS 协议面扩张（TCP 回退、
// EDNS、DNSSEC 一律不做）。dev 环境的解析残缺以 degraded 标记与
// probeDnsChannel() 诊断暴露，而不是靠持续修 bug 收敛到完备。
// ---------------------------------------------------------------------------

// 解析缓存：TTL 保守取常量（平台路径的 record wrapper 拿不到 TTL，
// 探测路径暂不解析 RR TTL）。缓存只省重复网络往返；签发门
// noteIssuedIPs 语义不变，条目过期后重新走通道、重新签发。
const RESOLVE_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 30_000;
const RESOLVE_CACHE_MAX = 64;
const gResolveCache = new Map(); // name -> { addrs?, negative?, path, expires }

function resolveCacheGet(name) {
  const e = gResolveCache.get(name);
  if (!e || e.expires <= Date.now()) {
    gResolveCache.delete(name);
    return null;
  }
  return e;
}

function resolveCacheSet(name, entry) {
  if (gResolveCache.size >= RESOLVE_CACHE_MAX) {
    // 先清过期条目；仍满则丢弃最旧一条（Map 保插入序）
    const now = Date.now();
    for (const [k, v] of gResolveCache) {
      if (v.expires <= now) gResolveCache.delete(k);
    }
    if (gResolveCache.size >= RESOLVE_CACHE_MAX) {
      gResolveCache.delete(gResolveCache.keys().next().value);
    }
  }
  gResolveCache.set(name, entry);
}

/**
 * L1 宿主通道：平台解析器（Promise 化 asyncResolve，IPv4）。
 * record 成员不可见（wrapper 缺陷）或解析失败时 reject；
 * NXDOMAIN（NS_ERROR_UNKNOWN_HOST）带 code="ENOTFOUND" 供负缓存判别。
 */
function platformResolve(name) {
  return new Promise((resolve, reject) => {
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIDNSListener"]),
      onLookupComplete(request, record, status) {
        if (Components.isSuccessCode(status) && record) {
          const addrs = [];
          try {
            record.rewind();
            for (;;) {
              let a;
              try { a = record.getNextAddrAsString(); } catch { break; }
              if (!a) break;
              addrs.push(a);
            }
          } catch { /* record wrapper 缺陷：接口成员不可见 */ }
          if (addrs.length) {
            resolve(addrs);
            return;
          }
          reject(Object.assign(
            new Error("platform resolver returned an unreadable record (wrapper defect)"),
            { code: "EWRAPPER" }
          ));
          return;
        }
        reject(Object.assign(
          new Error(`platform resolver status=0x${(status >>> 0).toString(16)}`),
          { code: status === Cr.NS_ERROR_UNKNOWN_HOST ? "ENOTFOUND" : undefined }
        ));
      },
    };
    try {
      gDNSService.asyncResolve(
        name,
        Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT,
        RESOLVE_FLAGS_IPV4_ONLY,
        null,   // aInfo：null = 默认 resolver 配置
        listener,
        Services.tm.currentThread // 主线程回调
      );
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * DNS 通道能力诊断：一次性判定本构建 L1 宿主通道是否可用，结果进程内
 * 缓存。由 Host.run() 采集进 diagnostics.dns；selfCheck 的同步检查不
 * 覆盖此项（需要异步往返）。
 *
 * primary 取值："ok"（生产形态）| "record-wrapper-broken"（本构建 dev
 * 环境已知缺陷，走 L2 探针）| "unavailable"（其余异常）。
 */
let gDnsChannelProbe = null;
export function probeDnsChannel() {
  if (gDnsChannelProbe) {
    return Promise.resolve(gDnsChannelProbe);
  }
  return platformResolve("localhost").then(
    addrs => {
      gDnsChannelProbe = { primary: "ok", detail: addrs.join(", ") };
      return gDnsChannelProbe;
    },
    e => {
      const msg = String(e?.message ?? e);
      gDnsChannelProbe = {
        primary: /unreadable record/.test(msg) ? "record-wrapper-broken" : "unavailable",
        detail: msg,
      };
      return gDnsChannelProbe;
    }
  );
}

/**
 * 白名单内域名的统一解析入口（NetBackend.lookup 实现）：
 * L1 宿主通道优先 → 不可用时显式降级 L2 探针 → 结果进签发门与缓存。
 * 路径事实（platform / probe / cached）写入审计，降级永不静默。
 */
function resolveThroughHost(name, policy) {
  const gate = policy.gateDNS(name);
  if (!gate.allowed) {
    return Promise.reject(Object.assign(gate.error, { code: "ENOTFOUND" }));
  }
  const cached = resolveCacheGet(name);
  if (cached) {
    if (cached.negative) {
      return Promise.reject(Object.assign(
        new Error(`DNS NXDOMAIN (cached): ${name}`),
        { code: "ENOTFOUND" }
      ));
    }
    policy.noteIssuedIPs(cached.addrs);
    policy.audit("dns.resolved", { host: name, path: cached.path, cached: true });
    return Promise.resolve(cached.addrs);
  }
  return platformResolve(name).then(
    addrs => {
      resolveCacheSet(name, {
        addrs, path: "platform", expires: Date.now() + RESOLVE_TTL_MS,
      });
      policy.noteIssuedIPs(addrs);
      policy.audit("dns.resolved", { host: name, path: "platform" });
      return addrs;
    },
    errPrimary => {
      // L1 不可用 → 显式降级 L2。本构建 dev 环境的常态（wrapper 缺陷），
      // 生产构建不应出现；出现即在审计与诊断中亮红灯。
      policy.audit("dns.degraded", {
        host: name,
        reason: String(errPrimary?.message ?? errPrimary),
      });
      return dnsProbe(name).then(
        addrs => {
          resolveCacheSet(name, {
            addrs, path: "probe", expires: Date.now() + RESOLVE_TTL_MS,
          });
          policy.noteIssuedIPs(addrs);
          policy.audit("dns.resolved", { host: name, path: "probe" });
          return addrs;
        },
        e => {
          if (e?.code === "ENOTFOUND") {
            resolveCacheSet(name, { negative: true, expires: Date.now() + NEGATIVE_TTL_MS });
          }
          throw Object.assign(e, { code: e.code ?? "ENOTFOUND" });
        }
      );
    }
  );
}

/**
 * 出站策略：白名单为空 = 开发态放行；非空 = 默认拒绝。
 * DNS 门控是唯一签发点：只有它解析出的 IP 允许 connect，
 * 沙箱内硬编码 IP 的路径一律拒绝（防 rebinding）。
 */
class BKCSandboxPolicy {
  constructor(auditSink) {
    this.#auditSink = auditSink;
  }

  #allowlist = new Set(); // 精确域名；"*." 前缀 = 子域通配
  #issuedIPs = new Set(); // 经门控 DNS 签发的 IPv4
  #auditSink = null;

  setAllowlist(domains) {
    this.#allowlist = new Set(domains.map(d => d.toLowerCase()));
  }

  get restrictive() {
    return this.#allowlist.size > 0;
  }

  domainAllowed(host) {
    const h = String(host).toLowerCase();
    if (this.#allowlist.has(h)) {
      return true;
    }
    for (const entry of this.#allowlist) {
      if (entry.startsWith("*.") && h.endsWith(entry.slice(1))) {
        return true;
      }
    }
    return false;
  }

  audit(event, detail) {
    try {
      this.#auditSink?.({ event, ...detail, t: Date.now() });
    } catch (e) {
      // 审计不得影响转发路径
      console.error("BKCSandboxNet audit sink failed", e);
    }
  }

  // 返回 null=放行，否则返回拒绝错误对象
  denyReason(host) {
    if (!this.restrictive || this.domainAllowed(host)) {
      return null;
    }
    return new Error(`BKC sandbox policy: ${host} not in allowlist`);
  }

  gateDNS(name) {
    const deny = this.denyReason(name);
    if (deny) {
      this.audit("dns.denied", { host: name });
      return { allowed: false, error: deny };
    }
    this.audit("dns.lookup", { host: name });
    return { allowed: true };
  }

  gateConnect(host) {
    // 签发 IP 直接放行；域名按白名单；其余拒绝
    if (!this.restrictive || this.#issuedIPs.has(host) || this.domainAllowed(host)) {
      return null;
    }
    this.audit("connect.denied", { host });
    return new Error(`BKC sandbox policy: ${host} not resolvable through sandbox DNS`);
  }

  noteIssuedIPs(addrs) {
    for (const a of addrs) {
      this.#issuedIPs.add(a);
    }
  }

  resetIssuedIPs() {
    this.#issuedIPs.clear();
  }
}

/**
 * 单条 TCP 连接：Gecko socket transport -> unkernel NetConnection 事件。
 */
class BKCTCPConnection {
  // ev: { onConnect, onData, onEnd, onDrain, onClose }
  constructor(transport, ev, policy, host = null) {
    this.#transport = transport;
    this.#ev = ev;
    this.#policy = policy;
    this.#host = host;
    this.#closed = false;
  }

  #transport = null;
  #ev = null;
  #policy = null;
  #host = null;
  #closed = false;
  #endSent = false;
  #bis = null;
  #outStream = null;
  #inStream = null;
  #inCallback = null;
  #readBuffer = new Uint8Array(65536);

  start() {
    // 读路径（实测定案）：binary input stream + asyncWait 循环。本环境
    // 实测 4MB 连续读取完整（4047029B）；nsIScriptableInputStream 在
    // 大流量下截断（13-20KB 即 EOF），nsIInputStreamPump 亦不稳。
    // EOF 语义：available() 抛 NS_BASE_STREAM_CLOSED = 对端半关。
    this.#outStream = this.#transport.openOutputStream(
      Ci.nsITransport.OPEN_UNBUFFERED, 0, 0
    );
    this.#inStream = this.#transport.openInputStream(0, 0, 0);
    this.#bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream
    );
    this.#bis.setInputStream(this.#inStream);
    this.#pumpOutReady();
    this.#pumpIn();
  }

  #pumpOutReady() {
    // 简化实现：Gecko 的 OPEN_UNBUFFERED 输出流 write 在未连接时抛
    // NS_ERROR_IN_PROGRESS。轮询直至可写即视为 onConnect。
    const out = this.#outStream.QueryInterface(Ci.nsIAsyncOutputStream);
    out.asyncWait(this.#onOutReady.bind(this), 0, 0, Services.tm.currentThread);
  }

  #onOutReady(stream) {
    try {
      this.#ev.onConnect();
    } catch (e) {
      this.#teardown(e);
    }
  }

  #pumpIn() {
    const inAsync = this.#inStream.QueryInterface(Ci.nsIAsyncInputStream);
    inAsync.asyncWait(this.#onInReady.bind(this), 0, 0, Services.tm.currentThread);
  }

  #onInReady(stream) {
    if (this.#closed) {
      return;
    }
    try {
      const available = this.#inStream.available();
      const arr = this.#bis.readByteArray(Math.min(available, 262144));
      this.#ev.onData(new Uint8Array(arr));
    } catch (e) {
      if (e.result === Cr.NS_BASE_STREAM_CLOSED) {
        // 真 EOF：先 onEnd（半关语义）再 onClose（一次性会话终结连接）
        if (!this.#endSent) {
          this.#endSent = true;
          try { this.#ev.onEnd(); } catch { /* guest side already dead */ }
        }
        this.#teardown(null);
        return;
      }
      this.#teardown(e);
      return;
    }
    this.#pumpIn();
  }

  #teardown(error) {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    try {
      this.#policy.audit("connect.close", {
        host: this.#host ?? "?",
        reason: error ? String(error.message ?? error) : "eof-clean",
      });
    } catch { /* 审计失败不影响转发 */ }
    try {
      this.#ev.onClose(error ?? null);
    } finally {
      try { this.#bis?.close(); } catch { /* already closed */ }
      try { this.#outStream?.close(); } catch { /* already closed */ }
    }
  }

  // ---- unkernel NetConnection 契约 ----

  write(data) {
    if (this.#closed) {
      return;
    }
    try {
      // 新版 nsIOutputStream.write(string aBuf, unsigned long aCount)；
      // data（Uint8Array）转 binary string 逐字节保真
      const u8 = data instanceof Uint8Array ? data : Uint8Array.from(data);
      let s = "";
      for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      this.#outStream.write(s, s.length);
    } catch (e) {
      this.#teardown(e);
    }
  }

  end() {
    // 半关（FIN）：写方向优雅收尾。旧实现 closeWithFlags(NS_ERROR_ABORT)
    // 是 RST 级中止——整条连接（含读方向）立刻死亡，wget/apk 大下载
    // "connection closed prematurely" 的根因（node directBackend 的
    // socket.end() 是干净 FIN，故 dev 环境无此症状）。
    try {
      this.#outStream.closeWithFlags(Cr.NS_OK);
    } catch { /* already closed */ }
  }

  destroy() {
    this.#teardown(new Error("destroyed"));
  }

  pause() { /* 背压：Gecko 侧由 available() 流控，暂不实现显式暂停 */ }
  resume() { /* 同上 */ }

  get buffered() { return 0; }
}

export const BKCSandboxNet = {
  /**
   * 构造一个 unkernel NetBackend。
   * @param {object} opts
   * @param {string[]} [opts.allowlist] 出站域名白名单（空 = 开发态放行）
   * @param {Function} [opts.audit] 审计回调 (record) => void
   * @param {Array<{device: number, guest: number}>} [opts.portForwards]
   *   会话级端口发布（已由 Host 校验）：设备回环端口 → guest 内端口。
   *   未声明 = 零监听（默认拒绝）。生命周期随本 backend，close() 全释放。
   */
  backend({ allowlist = [], audit = null, portForwards = null } = {}) {
    const policy = new BKCSandboxPolicy(audit);
    policy.setAllowlist(allowlist);
    const connections = new Set();

    // 会话级端口发布：broker 与本 backend 同生命周期（Session finally
    // 保证 close()），隧道按 NetTunnel 契约挂给 guest 栈。
    let broker = null;
    if (portForwards && portForwards.length) {
      const { PortBroker, createBridgeTunnel } =
        ChromeUtils.importESModule(PORTBRIDGE_URI);
      broker = new PortBroker({
        forwards: portForwards,
        audit: (event, detail) => policy.audit(event, detail),
      });
      broker.start();
      createBridgeTunnel(broker); // 回填 broker.tunnel
    }

    return {
      connect({ host, port }, ev) {
        const deny = policy.gateConnect(host);
        if (deny) {
          ev.onClose(deny);
          return {
            write() {}, end() {}, destroy() {},
            pause() {}, resume() {}, get buffered() { return 0; },
          };
        }
        policy.audit("connect.open", { host, port });
        // 新版签名：createTransport(socketTypes[], host, port, proxyInfo, dnsRecord)
        const transport = gSocketTransportService.createTransport(
          [], host, port, null, null
        );
        const conn = new BKCTCPConnection(transport, ev, policy, host);
        connections.add(conn);
        conn.start();
        return {
          write: d => conn.write(d),
          end: () => conn.end(),
          destroy: () => { connections.delete(conn); conn.destroy(); },
          pause: () => conn.pause(),
          resume: () => conn.resume(),
          get buffered() { return conn.buffered; },
        };
      },

      lookup(name) {
        // 解析统一走 resolveThroughHost：L1 宿主通道（平台解析器）→
        // 显式降级 L2 探针 → 结果进签发门（防 rebinding 不变）与缓存。
        return resolveThroughHost(name, policy);
      },

      /**
       * DNS 通道能力诊断（进程内缓存）。Host.run 采集进 diagnostics.dns。
       */
      probeDns: () => probeDnsChannel(),

      /**
       * 入站桥隧道（NetTunnel 契约）。仅当 manifest 声明了 portForwards
       * 时非 null；chromeKernelFactory 用它与本 backend 组装 NetStack。
       */
      bridgeTunnel: broker?.tunnel ?? null,

      /**
       * 端口发布状态（进 diagnostics.ports）：[{device, guest, bound}]。
       */
      ports: () => (broker ? broker.status : null),

      close() {
        // 端口生命周期终点：设备监听与桥接连接全部释放（幂等）。
        broker?.close();
        for (const c of [...connections]) {
          c.destroy();
        }
        connections.clear();
        policy.resetIssuedIPs();
      },
    };
  },
};

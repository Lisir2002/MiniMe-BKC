// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxPortBridge — 会话级端口发布（设备端口 → guest 内服务）。
 *
 * 走 unkernel 官方入站路径（unkernel js/core/net.ts 头注释："inbound
 * connections and datagrams (except through a tunnel)"——guest 自己的
 * TCP 栈直接服务入站连接，宿主侧不实现第二套 TCP 栈的"连接"语义，
 * 只做最小包级 client）：
 *
 *   设备 TCP client ──> nsIServerSocket(127.0.0.1:devicePort)  [PortBroker]
 *        │ accept
 *        ▼
 *   BridgeClient（伪源址 10.9.0.2:<sport> 的最小 TCP client）
 *        │ 合成 IP/TCP 包（SYN/ACK/PSH/FIN/RST）
 *        ▼  tunnel.onPacket(ip)（NetStack 构造时指到 tunnelInput）
 *   NetStack.tunnelInput（dst 10.9.0.1 重写为 10.0.2.15，校验和自动修正）
 *        ▼
 *   guest TCP 栈 ──> guest 内监听服务（如 busybox httpd -p 8080）
 *        │ guest 回包（dst 10.9.0.2 被 routesIPv4 捕获）
 *        ▼  tunnel.sendPacket(ip)（src 10.0.2.15 重写为 10.9.0.1）
 *   BridgeClient 解析 ──> 设备 socket
 *
 * 生命周期（本模块存在的核心理由）：broker 绑在 backend（= 一次会话）
 * 上，Session 的 finally 保证调用 backend.close() ——任务正常结束、
 * trap、超时、配额击杀、内核启动失败，设备端口一律随之释放。
 * "绑定端口的标签被杀掉，端口跟着死"的宿主侧实现。
 *
 * 安全属性：
 *   - 默认拒绝：manifest.portForwards 未声明 = 零监听；
 *   - 只绑回环（127.0.0.1，init 第二参）：不向局域网暴露 guest 服务；
 *   - 桥接网段 10.9.0.0/24 为保留私有网段：guest 对它的任何流量被
 *     隧道捕获，既不触达出站白名单裁决、也绝不出设备网卡；
 *   - 全链路审计（port.* 事件），发布行为对宿主完全可见。
 *
 * 本文件运行在 Gecko chrome 特权上下文（parent process），无 DOM 依赖。
 * Services 走特权上下文全局（与 BKCSandboxHost/Net 同约定）。
 */

// ---- 桥接保留编址 ----------------------------------------------------

const VIP = ip4num("10.9.0.1");   // guest 服务在桥上的呈现地址（隧道地址）
const CLIENT_IP = ip4num("10.9.0.2"); // 设备连接的伪源地址（sport 区分并发）
const BRIDGE_NET_MASK = ip4num("255.255.255.0");
const BRIDGE_NET = (ip4num("10.9.0.0") & BRIDGE_NET_MASK) >>> 0;

function ip4num(s) {
  const [a, b, c, d] = s.split(".").map(Number);
  if (![a, b, c, d].every(n => Number.isInteger(n) && n >= 0 && n < 256)) {
    throw new Error(`bad IPv4: ${s}`);
  }
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

// ---- TCP 常量与包工具 ------------------------------------------------

const FLAG_FIN = 0x01, FLAG_SYN = 0x02, FLAG_RST = 0x04,
  FLAG_PSH = 0x08, FLAG_ACK = 0x10;
const SYN_MSS = 1400;              // < 隧道 MTU(1280+40 上限) 亦 < guest MSS

function tcpChecksum(pkt, srcIp, dstIp, start, end) {
  let sum = ((srcIp >>> 16) + (srcIp & 0xffff) +
    (dstIp >>> 16) + (dstIp & 0xffff) + 6 + (end - start)) >>> 0;
  for (let i = start; i + 1 < end; i += 2) {
    sum += (pkt[i] << 8) | pkt[i + 1];
  }
  if ((end - start) & 1) sum += pkt[end - 1] << 8;
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return (~sum) & 0xffff;
}

/**
 * 合成一个 IP/TCP 段（设备 → guest 方向）。
 * options/data 的窗口填 0xffff（桥内接收能力充足，guest 无需等待窗口）。
 */
function buildSegment({ srcIp, srcPort, dstIp, dstPort, seq, ack = 0, flags, payload = null, mssOpt = null, win = 0xffff }) {
  const tcpLen = 20 + (mssOpt !== null ? 4 : 0);
  const plen = payload ? payload.length : 0;
  const total = 20 + tcpLen + plen;
  const pkt = new Uint8Array(total);
  const dv = new DataView(pkt.buffer);
  // IPv4 头（无选项）
  pkt[0] = 0x45;
  dv.setUint16(2, total);
  pkt[8] = 64;
  pkt[9] = 6; // PROTO_TCP
  dv.setUint32(12, srcIp);
  dv.setUint32(16, dstIp);
  let s = 0;
  for (let i = 0; i < 20; i += 2) s += (pkt[i] << 8) | pkt[i + 1];
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  dv.setUint16(10, (~s) & 0xffff);
  // TCP 头
  const t = 20;
  dv.setUint16(t, srcPort);
  dv.setUint16(t + 2, dstPort);
  dv.setUint32(t + 4, seq >>> 0);
  dv.setUint32(t + 8, ack >>> 0);
  // data offset：MSS 选项占 4 字节 → 24/4 = 6
  pkt[t + 12] = mssOpt !== null ? 0x60 : 0x50;
  pkt[t + 13] = flags;
  dv.setUint16(t + 14, win);
  dv.setUint16(t + 16, 0); // 校验和先清零
  if (mssOpt !== null) {
    pkt[t + 20] = 2; pkt[t + 21] = 4;
    dv.setUint16(t + 22, mssOpt);
  }
  if (payload) pkt.set(payload, t + tcpLen);
  dv.setUint16(t + 16, tcpChecksum(pkt, srcIp, dstIp, t, total));
  return pkt;
}

/**
 * 解析一个来自 guest 的 IP/TCP 段（tunnel.sendPacket 交付）。
 * 返回 null 表示非 TCP 或畸形（静默丢弃，桥不因畸形包死亡）。
 */
function parseSegment(ip) {
  if (!ip || ip.length < 40 || ip[0] >> 4 !== 4 || ip[9] !== 6) return null;
  const ihl = (ip[0] & 15) * 4;
  const dv = new DataView(ip.buffer, ip.byteOffset, ip.byteLength);
  const total = dv.getUint16(2);
  const end = Math.min(ip.length, total || ip.length);
  if (end - ihl < 20 || (dv.getUint16(6) & 0x1fff) !== 0) return null;
  const hl = (ip[ihl + 12] >> 4) * 4;
  return {
    sport: dv.getUint16(ihl),
    dport: dv.getUint16(ihl + 2),
    seq: dv.getUint32(ihl + 4),
    ack: dv.getUint32(ihl + 8),
    flags: ip[ihl + 13],
    win: dv.getUint16(ihl + 14),
    mss: ip[ihl + 12] === 0x50 ? 536 : readMssOpt(ip, ihl + 20, ihl + hl),
    payload: ip.subarray(ihl + hl, end),
  };
}

function readMssOpt(ip, start, end) {
  for (let i = start; i < end;) {
    const kind = ip[i];
    if (kind === 0) break;
    if (kind === 1) { i++; continue; }
    if (kind === 2 && i + 3 < end) return (ip[i + 2] << 8) | ip[i + 3];
    i += Math.max(2, ip[i + 1]);
  }
  return 536;
}

// ---- BridgeClient：一条设备连接 ↔ 一条 guest TCP 连接 ----------------

/**
 * 宿主侧最小 TCP client。可靠性依据：桥的两端都在同一进程内（合成包
 * 经函数调用直达 NetStack.tunnelInput，无丢包介质），故不做重传；
 * 发送严格尊重 guest 广告的接收窗口（防 guest RCVBUF 溢出静默丢段）。
 */
class BridgeClient {
  /**
   * @param {object} opts
   * @param {nsISocketTransport} opts.transport 设备侧传输（broker accept 交付）
   * @param {number} opts.guestPort guest 内目标端口
   * @param {number} opts.sport 伪源端口（会话内唯一）
   * @param {Function} opts.sink ip => 隧道注入（tunnel.onPacket）
   * @param {Function} opts.audit
   * @param {Function} opts.onGone (client) => void  清理登记
   */
  constructor({ transport, guestPort, sport, sink, audit, onGone }) {
    this.#transport = transport;
    this.#guestPort = guestPort;
    this.#sport = sport;
    this.#sink = sink;
    this.#audit = audit;
    this.#onGone = onGone;
    this.myIssn = (Math.random() * 0x7fffffff) | 0;
    this.sndNxt = this.myIssn;
    this.acked = this.myIssn;
    this.rcvNxt = 0;
    this.guestWin = 0;
    this.mss = SYN_MSS;
    this.connected = false;
    this.finFromDevice = false;
    this.finFromGuest = false;
    this.dead = false;
    this.outQueue = [];   // Uint8Array 队列（受 guest 窗口背压）
  }

  #transport = null;
  #guestPort = 0;
  #sport = 0;
  #sink = null;
  #audit = null;
  #onGone = null;
  #outStream = null;
  #inStream = null;
  #bis = null;
  #handshakeTimer = null;
  #inFlight = 0;
  #txLogged = false;
  #rxLogged = false;

  /** 伪源端口（broker 注册表路由用）。 */
  sportOf() { return this.#sport; }

  /** 启动：接设备流 + 向 guest 发 SYN。 */
  start() {
    try {
      this.#outStream = this.#transport.openOutputStream(
        Ci.nsITransport.OPEN_UNBUFFERED, 0, 0
      );
      // 同 BKCTCPConnection：QI 后才有 closeWithFlags（优雅半关用）。
      // 原地 QI 是 xpconnect 包装器级操作，后续引用同享该视图。
      this.#outStream.QueryInterface(Ci.nsIAsyncOutputStream);
      this.#inStream = this.#transport.openInputStream(0, 0, 0);
      const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
        Ci.nsIBinaryInputStream
      );
      bis.setInputStream(this.#inStream);
      this.#bis = bis;
      this.#pumpDeviceIn();
    } catch (e) {
      this.teardown("device-streams-failed: " + e);
      return;
    }
    this.#send({ flags: FLAG_SYN, seq: this.myIssn, mssOpt: this.mss });
    this.sndNxt = (this.myIssn + 1) >>> 0;
    // 握手超时兜底：guest 无监听时回 RST（不走这里）；栈死时走这里。
    this.#handshakeTimer = setTimeout(
      () => this.teardown("bridge handshake timeout"), 5000
    );
  }

  #send({ seq, ack = 0, flags, payload = null, mssOpt = null, win = 0xffff }) {
    try {
      this.#sink(buildSegment({
        srcIp: CLIENT_IP, srcPort: this.#sport,
        dstIp: VIP, dstPort: this.#guestPort,
        seq, ack, flags, payload, mssOpt, win,
      }));
      return true;
    } catch (e) {
      this.teardown("sink-failed: " + e);
      return false;
    }
  }

  // 设备 → guest：尊重窗口的分段发送
  #deviceIn(u8) {
    if (this.dead) return;
    this.outQueue.push(u8);
    this.#flushOut();
  }

  #flushOut() {
    while (this.connected && this.outQueue.length) {
      const inFlight = (this.sndNxt - this.acked) >>> 0;
      const allowed = this.guestWin - inFlight;
      if (allowed <= 0) return; // 窗口满：等 guest ACK（进程内必达，无超时需求）
      const head = this.outQueue[0];
      const n = Math.min(head.length, this.mss, allowed);
      let chunk = n === head.length ? head : head.subarray(0, n);
      if (n < head.length) this.outQueue[0] = head.subarray(n);
      else this.outQueue.shift();
      const payload = Uint8Array.from(chunk);
      this.#inFlight += n;
      if (!this.#txLogged) {
        this.#txLogged = true;
        this.#audit("port.tx-first", { len: n, sport: this.#sport, win: this.guestWin });
      }
      this.#send({
        flags: FLAG_ACK | FLAG_PSH, seq: this.sndNxt, ack: this.rcvNxt,
        payload,
      });
      this.sndNxt = (this.sndNxt + n) >>> 0;
    }
  }

  #pumpDeviceIn() {
    const inAsync = this.#inStream.QueryInterface(Ci.nsIAsyncInputStream);
    inAsync.asyncWait(this.#onDeviceReady.bind(this), 0, 0, Services.tm.currentThread);
  }

  #onDeviceReady() {
    if (this.dead) return;
    try {
      const available = this.#inStream.available();
      const arr = this.#bis.readByteArray(Math.min(available, 262144));
      this.#deviceIn(new Uint8Array(arr));
    } catch (e) {
      if (e.result === Cr.NS_BASE_STREAM_CLOSED) {
        // 设备半关：向 guest 转 FIN
        this.finFromDevice = true;
        this.#send({
          flags: FLAG_ACK | FLAG_FIN, seq: this.sndNxt, ack: this.rcvNxt,
        });
        this.sndNxt = (this.sndNxt + 1) >>> 0;
        this.#maybeFinish();
        return;
      }
      this.teardown("device-read-failed: " + e);
      return;
    }
    this.#pumpDeviceIn();
  }

  /** guest → 桥：tunnel.sendPacket 交付（已解析）。 */
  onGuestPacket(seg) {
    if (this.dead) return;
    this.guestWin = seg.win;
    if ((seg.flags & (FLAG_SYN | FLAG_ACK)) === (FLAG_SYN | FLAG_ACK)) {
      // 握手完成：记录 guest ISN，应答 ACK
      clearTimeout(this.#handshakeTimer);
      this.#handshakeTimer = null;
      this.rcvNxt = (seg.seq + 1) >>> 0;
      if (seg.mss) this.mss = Math.min(this.mss, seg.mss);
      this.connected = true;
      this.#send({ flags: FLAG_ACK, seq: this.sndNxt, ack: this.rcvNxt });
      this.#audit("port.bridge-up", {
        device: this.#transport.port, guest: this.#guestPort, sport: this.#sport,
        mss: this.mss, guestWin: this.guestWin,
      });
      this.#flushOut();
      return;
    }
    if (seg.flags & FLAG_RST) {
      // guest 无监听 / 栈复位：如实终止设备连接（失败不静默——设备侧
      // 立刻见连接关闭，而非悬挂超时）
      this.teardown("guest-reset");
      return;
    }
    if ((seg.flags & FLAG_ACK) && seg.payload.length) {
      if (seg.seq === this.rcvNxt) {
        this.rcvNxt = (this.rcvNxt + seg.payload.length) >>> 0;
        if (!this.#rxLogged) {
          this.#rxLogged = true;
          this.#audit("port.rx-first", { len: seg.payload.length, sport: this.#sport });
        }
        this.#writeDevice(seg.payload);
      }
      // 乱序段：丢弃（进程内顺序到达，出现即异常），重复 ACK 促使 guest 重传
      this.#send({ flags: FLAG_ACK, seq: this.sndNxt, ack: this.rcvNxt });
    }
    if (seg.flags & FLAG_FIN) {
      this.finFromGuest = true;
      this.rcvNxt = (seg.seq + seg.payload.length + 1) >>> 0;
      this.#send({ flags: FLAG_ACK, seq: this.sndNxt, ack: this.rcvNxt });
      // guest 半关：设备侧 FIN
      try {
        this.#outStream.closeWithFlags(Cr.NS_OK);
      } catch { /* already closed */ }
      this.#maybeFinish();
      return;
    }
    if (seg.flags & FLAG_ACK) {
      // 纯 ACK：推进已确认序列，放行被窗口卡住的出站数据
      if (((seg.ack - this.acked) >>> 0) < 0x80000000 && seg.ack !== this.acked) {
        this.acked = seg.ack;
        this.#inFlight = (this.sndNxt - this.acked) >>> 0;
      }
      this.#flushOut();
    }
  }

  #writeDevice(u8) {
    if (this.dead) return;
    try {
      let s = "";
      for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      this.#outStream.write(s, s.length);
    } catch (e) {
      this.teardown("device-write-failed: " + e);
    }
  }

  #maybeFinish() {
    if (this.finFromDevice && this.finFromGuest) {
      this.teardown("eof-clean");
    }
  }

  /** 会话终结 / 错误 / 干净关闭的唯一出口。 */
  teardown(reason) {
    if (this.dead) return;
    this.dead = true;
    clearTimeout(this.#handshakeTimer);
    this.#handshakeTimer = null;
    // guest 侧还活着 → RST 通知（否则 guest TcpConn 悬挂到超时）
    if (this.connected) {
      this.#send({
        flags: FLAG_RST | FLAG_ACK, seq: this.sndNxt, ack: this.rcvNxt,
      });
    }
    try { this.#bis?.close(); } catch { /* already closed */ }
    try { this.#outStream?.close(); } catch { /* already closed */ }
    this.#audit("port.bridge-close", { reason, sport: this.#sport });
    this.#onGone?.(this);
  }
}

// ---- PortBroker：会话级端口生命周期 ----------------------------------

/**
 * 会话级端口发布器。实例与 backend 同生命周期：
 *   start() 在 backend 创建时绑定设备端口；
 *   close() 由 Session finally 保证调用（正常/异常路径全覆盖）。
 */
export class PortBroker {
  /**
   * @param {object} opts
   * @param {Array<{device: number, guest: number}>} opts.forwards 已校验的转发声明
   * @param {Function} opts.audit
   */
  constructor({ forwards, audit }) {
    this.#forwards = forwards;
    this.#audit = audit;
  }

  #forwards = [];
  #audit = null;
  #servers = [];        // { srv: nsIServerSocket, forward }
  #clients = new Set();
  #clientsBySport = new Map(); // sport -> BridgeClient（guest 回包路由）
  #nextSport = 0xC000;  // 伪源端口分配（49152 起，仅桥内可见）
  #closed = false;
  tunnel = null;        // createBridgeTunnel 回填；NetStack 会在其上设 onPacket

  /** 绑定全部声明的设备端口（只绑回环）。失败逐条审计，不阻塞其余。 */
  start() {
    for (const fwd of this.#forwards) {
      const srv = Cc["@mozilla.org/network/server-socket;1"].createInstance(
        Ci.nsIServerSocket
      );
      try {
        // 第二参 true = loopbackOnly：端口只对本机可见
        srv.init(fwd.device, true, 8);
        srv.asyncListen({
          onSocketAccepted: (socket, transport) => this.#accept(fwd, transport),
          onStoppedListening: (socket, status) => {
            // 会话关闭触发的停止在 close() 里已有 port.released 审计
          },
        });
        this.#servers.push({ srv, forward: fwd });
        this.#audit("port.bound", { device: fwd.device, guest: fwd.guest });
      } catch (e) {
        this.#audit("port.bind-failed", {
          device: fwd.device, guest: fwd.guest,
          reason: String(e?.message ?? e),
        });
      }
    }
    return this.status;
  }

  #accept(fwd, transport) {
    if (this.#closed) {
      try { transport.close(Cr.NS_ERROR_ABORT); } catch { /* race */ }
      return;
    }
    const client = new BridgeClient({
      transport,
      guestPort: fwd.guest,
      sport: this.#nextSport++ & 0xffff,
      sink: ip => {
        if (this.tunnel?.onPacket) this.tunnel.onPacket(ip);
        else throw new Error("bridge tunnel not attached (guest stack gone)");
      },
      audit: this.#audit,
      onGone: c => {
        this.#clients.delete(c);
        this.#clientsBySport.delete(c.sportOf());
      },
    });
    this.#clients.add(client);
    this.#clientsBySport.set(client.sportOf(), client);
    this.#audit("port.conn", {
      device: fwd.device, guest: fwd.guest, peer: transport.host,
    });
    client.start();
  }

  clientBySport(sport) {
    return this.#clientsBySport.get(sport) ?? null;
  }

  get status() {
    return this.#forwards.map(f => ({
      device: f.device,
      guest: f.guest,
      bound: !this.#closed && this.#servers.some(
        s => s.forward.device === f.device
      ),
    }));
  }

  /** 生命周期终点：关全部监听 + RST 全部桥接连接。幂等。 */
  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const c of [...this.#clients]) {
      c.teardown("session-end");
    }
    this.#clients.clear();
    for (const { srv } of this.#servers) {
      try { srv.close(); } catch { /* already closed */ }
    }
    this.#servers = [];
    this.#audit("port.released", {
      ports: this.#forwards.map(f => f.device).join(","),
    });
  }
}

// ---- 隧道（unkernel NetTunnel 契约）----------------------------------

/**
 * 构造入站桥隧道。返回对象传给 NetStack 的 tunnel 选项（或
 * createKernel 的 netTunnel）；NetStack 构造时会设置 tunnel.onPacket
 * （即 tunnelInput 入口），BridgeClient 的合成包经它注入 guest 栈。
 *
 * 契约对齐 unkernel js/core/net.ts NetTunnel：
 *   - ipv4：隧道呈现地址（VIP）；guest 源址 10.0.2.15 出隧道被重写为它，
 *     guest 服务在桥上表现为运行于 10.9.0.1:<guestPort>；
 *   - routesIPv4：桥网段路由——guest 对 10.9.0.0/24 的任何流量（含
 *     回包）被捕获进隧道，绝不触达出站 backend，也绝不出设备；
 *   - sendPacket：guest 回包（IP 包，TCP 四元组完整）按目标伪源端口
 *     交回对应 BridgeClient。
 */
export function createBridgeTunnel(broker) {
  const tunnel = {
    ipv4: VIP,
    mtu: 1500,
    routesIPv4: dst => ((dst & BRIDGE_NET_MASK) >>> 0) === BRIDGE_NET,
    sendPacket(ip) {
      const seg = parseSegment(ip);
      if (!seg) {
        console.error("[port-bridge] sendPacket: unparseable packet, len=" + (ip?.length ?? 0));
        return false;
      }
      const client = broker.clientBySport(seg.dport);
      if (!client) {
        console.error("[port-bridge] sendPacket: no client for sport " + seg.dport +
          " flags=0x" + seg.flags.toString(16) + " len=" + seg.payload.length);
        return false;
      }
      client.onGuestPacket(seg);
      return true;
    },
    onPacket: null, // NetStack 构造时注入
  };
  broker.tunnel = tunnel;
  return tunnel;
}

// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxShim — 系统 backstage 全局的 Web API 补齐。
 *
 * unkernel web SDK 期望浏览器全局（performance、定时器、微任务队列）。
 * 系统模块共享 backstage 全局，此模块必须在 SDK 之前加载。
 * 定时器基于 nsITimer 实现，语义与浏览器 setTimeout/setInterval 对齐。
 */

const { XPCOMUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/XPCOMUtils.sys.mjs"
);
XPCOMUtils.defineLazyServiceGetter(
  XPCOMUtils,
  "gTimer",
  "@mozilla.org/timer;1",
  "nsITimer"
);

if (typeof performance == "undefined") {
  const monotonic =
    typeof ChromeUtils.now == "function" ? () => ChromeUtils.now() : () => Date.now();
  globalThis.performance = {
    now: monotonic,
    timeOrigin: Date.now(),
  };
}

if (typeof queueMicrotask == "undefined") {
  globalThis.queueMicrotask = function (fn) {
    Promise.resolve().then(fn);
  };
}

// ---- location（最小 shim，SDK 相对 URL 解析基点用）----
// web 平台的 distroSpec/absoluteUrl 会做 new URL(src, location.href)，
// 其中 distroSpec 未加 typeof 守卫（上游 bug，绝对 URL 也会踩 ReferenceError）。
// 特权 backstage 无 location，这里给一个中性基点；真实 chrome 上下文
// 有原生 location，本 shim 自动不安装。
if (typeof location == "undefined") {
  globalThis.location = new URL("https://bkc-kernel.local/");
}

// ---- fetch（最小 shim，SDK 发行版镜像下载用）----
// unkernel web SDK 用全局 fetch 拉 distro 镜像（GitHub Release，带 Range
// 续传与缓存语义）。最小契约：ok/status/arrayBuffer()/headers.get。
//
// 仲裁策略（惰性探测）：
//   - backstage 无原生 fetch        -> 直接装 shim
//   - 有原生 fetch（真实浏览器）    -> 包装：首次调用先走原生，若为网络级
//     失败（fetch 仅在网络层 reject，HTTP 4xx/5xx 仍 resolve）则永久降级
//     shim 并复放本次请求。xpcshell 等 DOM-less 特权上下文的原生 fetch
//     缺 load context 必然失败，而真实浏览器原生可用——探测一次即可定性，
//     不影响其他系统模块对 backstage fetch 的正常使用。
function bkcFetchShim(url, opts = {}) {
  return new Promise((resolve, reject) => {
    let chan;
    try {
      chan = Services.io.newChannelFromURI(
        Services.io.newURI(String(url)),
        null,
        Services.scriptSecurityManager.getSystemPrincipal(),
        null,
        Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
        Ci.nsIContentPolicy.TYPE_OTHER
      );
    } catch (e) {
      reject(new Error("fetch shim: bad channel: " + e.message));
      return;
    }
    let http = null;
    try {
      http = chan.QueryInterface(Ci.nsIHttpChannel);
      http.requestMethod = opts.method || "GET";
      for (const [k, v] of Object.entries(opts.headers || {})) {
        http.setRequestHeader(k, String(v), false);
      }
    } catch (e) { /* 非 http scheme：无 header 能力，仅透传 */ }
    const chunks = [];
    chan.asyncOpen({
      onStartRequest() {},
      onStopRequest(req, status) {
        if (!Components.isSuccessCode(status)) {
          reject(new TypeError(`NetworkError (fetch shim): ${String(url)} 0x${(status >>> 0).toString(16)}`));
          return;
        }
        const code = http ? http.responseStatus : 200;
        let bytes = new Uint8Array(0);
        for (const c of chunks) {
          const merged = new Uint8Array(bytes.length + c.length);
          merged.set(bytes);
          merged.set(c, bytes.length);
          bytes = merged;
        }
        resolve({
          ok: code >= 200 && code < 400,
          status: code,
          headers: { get: () => null },
          arrayBuffer: async () =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        });
      },
      onDataAvailable(req, stream, offset, count) {
        const sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
          Ci.nsIScriptableInputStream
        );
        sis.init(stream);
        try {
          const raw = sis.read(count);
          const u8 = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) {
            u8[i] = raw.charCodeAt(i) & 0xff;
          }
          chunks.push(u8);
        } finally {
          sis.close();
        }
      },
    });
  });
}

{
  const nativeFetch = globalThis.fetch ?? null;
  if (!nativeFetch) {
    globalThis.fetch = bkcFetchShim;
  } else {
    // 惰性仲裁：null=未探测，true=原生可用，false=降级 shim
    let mode = null;
    globalThis.fetch = async function (url, opts) {
      if (mode === false) {
        return bkcFetchShim(url, opts);
      }
      if (mode === null) {
        try {
          const r = await nativeFetch(url, opts);
          mode = true;
          return r;
        } catch (e) {
          // 网络级失败：原生通道在此上下文不可用，永久降级并复放
          mode = false;
          return bkcFetchShim(url, opts);
        }
      }
      return nativeFetch(url, opts);
    };
  }
}

// ---- 定时器（nsITimer 驱动）----
const BKC_TIMERS = new Map();
let BKC_TIMER_NEXT_ID = 1;

function bkcMakeTimer(id, fn, args, type) {
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  const entry = { timer, oneShot: type === Ci.nsITimer.TYPE_ONE_SHOT };
  entry.callback = {
    notify() {
      if (entry.oneShot) {
        BKC_TIMERS.delete(id);
      }
      try {
        fn(...args);
      } catch (e) {
        Cu.reportError(e);
      }
    },
  };
  BKC_TIMERS.set(id, entry);
  return entry;
}

if (typeof setTimeout == "undefined") {
  globalThis.setTimeout = function (fn, delay, ...args) {
    const id = BKC_TIMER_NEXT_ID++;
    const entry = bkcMakeTimer(
      id,
      typeof fn == "function" ? fn : new Function(String(fn)),
      args,
      Ci.nsITimer.TYPE_ONE_SHOT
    );
    entry.timer.initWithCallback(
      entry.callback,
      Math.max(0, delay || 0),
      Ci.nsITimer.TYPE_ONE_SHOT
    );
    return id;
  };
  globalThis.clearTimeout = function (id) {
    const entry = BKC_TIMERS.get(id);
    if (entry) {
      entry.timer.cancel();
      BKC_TIMERS.delete(id);
    }
  };
}

if (typeof setInterval == "undefined") {
  globalThis.setInterval = function (fn, interval, ...args) {
    const id = BKC_TIMER_NEXT_ID++;
    const entry = bkcMakeTimer(
      id,
      typeof fn == "function" ? fn : new Function(String(fn)),
      args,
      Ci.nsITimer.TYPE_REPEATING_SLACK
    );
    entry.timer.initWithCallback(
      entry.callback,
      Math.max(10, interval || 10),
      Ci.nsITimer.TYPE_REPEATING_SLACK
    );
    return id;
  };
  globalThis.clearInterval = function (id) {
    const entry = BKC_TIMERS.get(id);
    if (entry) {
      entry.timer.cancel();
      BKC_TIMERS.delete(id);
    }
  };
}

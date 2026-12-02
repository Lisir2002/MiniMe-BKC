// -*- indent-tabs-mode: nil; js-indent-level: 2 -*-

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * BKCSandboxContent — 加强流通道内容流中枢（设计稿 §2-§5）。
 *
 * 定位：内容形状感知的调度/计量/观测层。承载升级不是策略旁路——
 * 一切通道仍过配额裁决 + 审计，生命周期随会话（Host.run 的 finally
 * 经 vm.stop 释放，内存挂载随内核实例消亡）。
 *
 * 三通道：
 *   文件通道（P1）：宿主下载（Necko 平台质量：TLS/缓存/续传）→
 *     MemoryFs → 9p/vsock 挂载进 guest → guest 文件系统直读。
 *     guest 零网络参与——guest TLS 不稳定问题被整体绕开。
 *   图像通道（P2）：帧源（可插拔）→ RGBA 原始帧 → /dev/shm 零拷贝
 *     → guest 脚本像素统计（判定在 guest，数据不出设备红线）。
 *   影像通道（P3）：本版本只做硬解配置态探测（probeMediaDecode），
 *     完整影像流进 guest 是反目标（单线程冻结内核，端口桥实证）。
 *
 * 配额模型（设计稿 §2.2）：按通道字节量计量，独立于 memoryLimitMB
 * （大流缓冲顶穿 RSS 配额会把"加强"变"自爆"）。超限拒绝并留证，
 * 不静默截断。
 *
 * 本文件运行在 Gecko chrome 特权上下文，Services 走全局（与兄弟模块
 * 同约定）。
 */

const CONTENT_PREF_PREFIX = "bkc.sandbox.content.";
const SDK_URI =
  "moz-src:///toolkit/components/bkc-sandbox/vendor/unkernel/dist/web.mjs";
const AUDIO_URI =
  "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxAudio.sys.mjs";

// ---- 配额常量（pref 可调，硬上限封顶） ---------------------------------

const DEFAULT_FILE_QUOTA_MB = 64;
const MAX_FILE_QUOTA_MB = 256;
const DEFAULT_SINGLE_FILE_MB = 16;
const MAX_SINGLE_FILE_MB = 64;
// 图像帧硬上限：≈1080p RGBA。超大图走分块（设计稿 §4）。
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

function fileQuotaBytes() {
  const mb = Services.prefs.getIntPref(
    `${CONTENT_PREF_PREFIX}fileQuotaMB`, DEFAULT_FILE_QUOTA_MB
  );
  return Math.min(mb, MAX_FILE_QUOTA_MB) * 1024 * 1024;
}

function singleFileBytes() {
  const mb = Services.prefs.getIntPref(
    `${CONTENT_PREF_PREFIX}fileMaxMB`, DEFAULT_SINGLE_FILE_MB
  );
  return Math.min(mb, MAX_SINGLE_FILE_MB) * 1024 * 1024;
}

// ---- 完整性 ------------------------------------------------------------

/** SHA-256（nsICryptoHash，宿主侧校验 url 来源的文件完整性）。
 *  导出供音频通道（audioSamples url 源）复用——同源同实现。 */
export function sha256Hex(bytes) {
  const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(
    Ci.nsICryptoHash
  );
  hasher.init(hasher.SHA256);
  hasher.update(bytes, bytes.length);
  const bin = hasher.finish(false); // 二进制字符串（非字节数组）
  return Array.from(bin, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

// ---- 宿主下载（文件通道 url 来源） ---------------------------------------

/**
 * 宿主侧同步下载（Necko 通道：TLS/缓存/重定向平台质量全继承）。
 * 仅限 http(s)；dev 环境无 NSS 时 https 不可用（与 distro 镜像同一
 * 已知限制，真实浏览器无碍）。
 *
 * @returns {Uint8Array}
 * @throws {Error} 网络失败/HTTP 状态非 2xx
 */
export function hostDownloadBytes(url) {
  const { NetUtil } = ChromeUtils.importESModule(
    "resource://gre/modules/NetUtil.sys.mjs"
  );
  const chan = NetUtil.newChannel({
    uri: url,
    loadUsingSystemPrincipal: true,
  });
  chan.QueryInterface(Ci.nsIHttpChannel);
  const stream = chan.open();
  try {
    const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream
    );
    bis.setInputStream(stream);
    const chunks = [];
    let total = 0;
    for (;;) {
      let avail;
      try {
        avail = stream.available();
      } catch (e) {
        if (e.result === Cr.NS_BASE_STREAM_CLOSED) break;
        throw e;
      }
      if (!avail) break;
      const arr = bis.readByteArray(Math.min(avail, 262144));
      chunks.push(new Uint8Array(arr));
      total += arr.length;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  } finally {
    stream.close();
  }
}

// ---- 影像：硬解配置态探测（P3 前置，降级可见） ----------------------------

let gMediaProbe = null;

/**
 * 硬解配置态探测。设计稿 §2.3：配置 ≠ 能力——dev 上下文没有
 * MediaCapabilities/解码器服务可真探，只如实上报 pref 配置态并显式
 * 标注 hwVerified:false；生产上下文以真解码探测为准（另案）。
 *
 * @returns {{hwConfigured: boolean, hwVerified: boolean, detail: string}}
 */
export function probeMediaDecode() {
  if (gMediaProbe) return gMediaProbe;
  const hwPrefs = [
    "media.ffmpeg.vaapi.enabled",
    "media.vaapu.enabled",
    "media.ffvpx-hw.enabled",
  ];
  const enabled = hwPrefs.filter(p => {
    try {
      return Services.prefs.getBoolPref(p, false);
    } catch {
      return false;
    }
  });
  gMediaProbe = {
    hwConfigured: enabled.length > 0,
    hwVerified: false,
    detail:
      "dev 上下文仅可探配置态（media.* 硬解 pref），hwVerified=false 表示" +
      "未做真解码验证；生产以 MediaCapabilities/解码器服务真探为准" +
      (enabled.length ? `（configured: ${enabled.join(", ")}）` : "（无硬解 pref 开启）"),
  };
  return gMediaProbe;
}

// ---- 帧源注册表（图像通道宿主侧，可插拔） ---------------------------------

const gFrameSources = new Map();

/**
 * 注册帧源：async/同步 (spec) => Uint8Array（RGBA，w*h*4 字节）。
 * 生产 imglib 源（imgITools 解码 → DrawTarget 取像素）需完整浏览器
 * 上下文，落地后在此注册（设计稿 §4.2，设计📌）。
 */
export function registerFrameSource(name, fn) {
  gFrameSources.set(name, fn);
}

/**
 * 合成测试帧源（确定性 ramp）：通道端到端验证与回归用。
 * R=(x*4)%256, G=(y*2)%256, B=(x+y)%256, A=255——统计期望可离线复算。
 */
registerFrameSource("synthetic", spec => {
  const { width: w, height: h } = spec;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = (x * 4) % 256;
      rgba[i + 1] = (y * 2) % 256;
      rgba[i + 2] = (x + y) % 256;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
});

/**
 * raw 帧源：调用方直供 rgba 字节（生产路径经 fileMount 或内核 imglib
 * 解码产物传入）。
 */
registerFrameSource("raw", spec => spec.rgba);

// ---- 内容流中枢 ---------------------------------------------------------

/**
 * 会话级内容流中枢。由 BKCSandboxHost.run 构建（与 net 同生命周期）：
 *   prepare()      —— 文件下载/SHA 校验/配额裁决（异步，内核启动前）
 *   getBootOptions —— mounts/shm 启动选项（chromeKernelFactory 消费）
 *   injectImageFrames —— 帧写入 /dev/shm（exec 前）
 *   diagnostics    —— 计量与探测事实（进 Session diagnostics.content）
 *
 * @param {object} opts
 * @param {object} opts.manifest 规范化后的任务 manifest
 * @param {Function} opts.audit 审计回调（Host recorder 回灌诊断链）
 */
export function createContentBroker({ manifest, audit }) {
  const state = {
    file: { granted: 0, denied: 0, bytes: 0, deniedReasons: [] },
    image: { frames: 0, bytes: 0 },
  };
  const mounts = []; // { guestPath, memfs }
  const emit = (event, detail) => audit({ event, ...detail });
  let prepared = false;
  // 音频通道族（设计稿 v2 §2：复用本中枢分类记账层，audio 为新增维度）
  const hasAudio = !!(manifest.audioJudge?.length || manifest.audioEvents ||
    manifest.audioSamples?.length);
  const audio = hasAudio
    ? ChromeUtils.importESModule(AUDIO_URI).createAudioBroker({ manifest, audit })
    : null;

  /** 单文件裁决：返回 bytes 或 null（拒绝），一切拒绝留证。 */
  function admitFile(f, quotaLeft) {
    const id = f.name;
    if (f.bytes !== undefined) {
      const n = ArrayBuffer.isView(f.bytes)
        ? f.bytes.length
        : new TextEncoder().encode(f.bytes).length;
      if (n > singleFileBytes()) {
        emit("content.denied", { kind: "file", target: id,
          reason: `over-single-file-cap ${n}B` });
        state.file.denied++;
        state.file.deniedReasons.push(`${id}: over-single-file-cap`);
        return null;
      }
      if (n > quotaLeft) {
        emit("content.denied", { kind: "file", target: id,
          reason: "over-session-quota" });
        state.file.denied++;
        state.file.deniedReasons.push(`${id}: over-session-quota`);
        return null;
      }
      return typeof f.bytes === "string"
        ? new TextEncoder().encode(f.bytes)
        : ArrayBuffer.isView(f.bytes) ? f.bytes
        : new TextEncoder().encode(f.bytes);
    }
    // url 来源：pref 总门控（默认拒绝）+ allowHosts + 下载 + 校验
    if (!Services.prefs.getBoolPref(
      `${CONTENT_PREF_PREFIX}fileChannel.enabled`, false
    )) {
      emit("content.denied", { kind: "file", target: id,
        reason: "fileChannel disabled by pref" });
      state.file.denied++;
      state.file.deniedReasons.push(`${id}: fileChannel-disabled`);
      return null;
    }
    const host = (() => {
      try { return Services.io.newURI(f.url).host; } catch { return null; }
    })();
    if (!host || !(f.allowHosts ?? []).includes(host)) {
      emit("content.denied", { kind: "file", target: id,
        reason: `host ${host ?? "?"} not in allowHosts` });
      state.file.denied++;
      state.file.deniedReasons.push(`${id}: host-not-allowed`);
      return null;
    }
    let bytes;
    try {
      bytes = hostDownloadBytes(f.url);
    } catch (e) {
      emit("content.denied", { kind: "file", target: id,
        reason: `download failed: ${String(e?.message ?? e).slice(0, 80)}` });
      state.file.denied++;
      state.file.deniedReasons.push(`${id}: download-failed`);
      return null;
    }
    if (bytes.length > singleFileBytes() || bytes.length > quotaLeft) {
      emit("content.denied", { kind: "file", target: id,
        reason: "over-quota after download" });
      state.file.denied++;
      state.file.deniedReasons.push(`${id}: over-quota`);
      return null;
    }
    if (f.sha256) {
      const got = sha256Hex(bytes);
      if (got !== f.sha256) {
        emit("content.denied", { kind: "file", target: id,
          reason: `sha256 mismatch got=${got.slice(0, 12)}…` });
        state.file.denied++;
        state.file.deniedReasons.push(`${id}: sha256-mismatch`);
        return null;
      }
    }
    return bytes;
  }

  return {
    /**
     * 文件通道准备：下载/校验/配额/建 MemoryFs。拒绝逐条留证，不阻塞
     * 其余文件；全部拒绝 = 无挂载（guest 侧自然缺文件，可观测）。
     */
    async prepare() {
      if (prepared) return;
      prepared = true;
      if (audio) {
        await audio.prepare();
      }
      let quotaLeft = fileQuotaBytes();
      for (const fm of manifest.fileMounts ?? []) {
        const sdk = ChromeUtils.importESModule(SDK_URI);
        const memfs = new sdk.MemoryFs();
        let served = 0;
        for (const f of fm.files) {
          const bytes = admitFile(f, quotaLeft);
          if (!bytes) continue;
          quotaLeft -= bytes.length;
          state.file.granted++;
          state.file.bytes += bytes.length;
          memfs.writeFile(f.name, bytes);
          emit("file.served", { guestPath: fm.guestPath, name: f.name,
            bytes: bytes.length,
            sha256: sha256Hex(bytes).slice(0, 12) + "…" });
          served++;
        }
        if (served) {
          mounts.push({ guestPath: fm.guestPath, memfs });
        }
      }
    },

    /** 内核启动选项。chromeKernelFactory 消费。 */
    getBootOptions() {
      const opts = {};
      if (mounts.length) {
        opts.mounts = Object.fromEntries(
          mounts.map(m => [m.guestPath, m.memfs])
        );
      }
      if (manifest.imageJudge) {
        opts.shm = true; // kwshm：默认关，图像通道显式开
      }
      if (audio) {
        const a = audio.getBootOptions();
        if (a.shm) opts.shm = true;
        if (a.mounts) {
          opts.mounts = { ...(opts.mounts ?? {}), ...a.mounts };
        }
      }
      return opts;
    },

    /**
     * 图像通道注入：帧源产出 → 校验 → /dev/shm/bkc-img 零拷贝写入。
     * exec 前调用；失败即抛（由 Session 归一为 task.failed，留证）。
     */
    async injectImageFrames(vm) {
      const spec = manifest.imageJudge;
      if (!spec) return null;
      const srcFn = gFrameSources.get(spec.source);
      if (!srcFn) {
        emit("content.denied", { kind: "image", target: spec.source,
          reason: "unknown frame source" });
        throw new Error(`BKC content: unknown frame source ${spec.source}`);
      }
      let frame;
      try {
        frame = await srcFn(spec);
      } catch (e) {
        emit("content.denied", { kind: "image", target: spec.source,
          reason: `frame source failed: ${String(e?.message ?? e).slice(0, 80)}` });
        throw e;
      }
      const expect = spec.width * spec.height * 4;
      if (!ArrayBuffer.isView(frame) || frame.length !== expect) {
        throw new Error(
          `BKC content: frame size mismatch (got ${frame?.length}, expect ${expect})`
        );
      }
      if (frame.length > MAX_FRAME_BYTES) {
        emit("content.denied", { kind: "image", target: spec.source,
          reason: "frame over 4MB cap" });
        throw new Error("BKC content: frame over 4MB cap（超大图走分块）");
      }
      // /dev/shm 由 guest init 挂载（SDK 文档：create 需等 guest 就绪，
      // exec 会等待）——预热 exec 保证挂载完成后再 create。
      await vm.exec("true", []);
      const shmFile = await vm.shm.create("bkc-img", frame.length);
      await shmFile.write(0, frame);
      state.image.frames++;
      state.image.bytes += frame.length;
      emit("content.granted", { kind: "image", bytes: frame.length,
        width: spec.width, height: spec.height });
      return frame;
    },

    /**
     * 音频通道族注入：PCM 环/事件环写 /dev/shm（exec 前）。失败即抛
     * （由 Session 归一为 task.failed，留证）。覆盖/超预算审计显式化。
     */
    async injectAudio(vm) {
      if (!audio) return;
      await audio.inject(vm);
    },

    /** 计量与探测事实（进 Session diagnostics.content）。 */
    get diagnostics() {
      return {
        file: {
          ...state.file,
          mounts: mounts.map(m => m.guestPath),
          quotaBytes: fileQuotaBytes(),
        },
        image: { ...state.image },
        audio: audio?.diagnostics ?? null,
        media: probeMediaDecode(),
      };
    },
  };
}

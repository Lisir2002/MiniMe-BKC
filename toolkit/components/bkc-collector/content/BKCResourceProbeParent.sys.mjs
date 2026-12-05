/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 资源探测 JSWindowActor（父进程侧）。
 *
 * 对指定 browsingContext 发起只读统计/搜索结果提取请求，供 BKCDiagnostics
 * 写入 bkc.diag.* 供 App 诊断页读回。所有方法均返回 Promise<object>，
 * 失败时返回 { ok:false, error }，不抛异常给调用方。
 */

const ACTOR_NAME = "BKCResourceProbe";

function noContext(reason) {
  return { ok: false, error: reason };
}

export class BKCResourceProbeParent extends JSWindowActorParent {
  /**
   * 统计目标页面上的视频/音频/图片/文件资源。
   *
   * @param {BrowsingContext} browsingContext
   * @returns {Promise<object>} { ok, video, audio, image, file, fileSamples, url }
   */
  static async scan(browsingContext) {
    const actor = getActor(browsingContext);
    if (!actor) {
      return noContext("no browsing context / actor unavailable");
    }
    try {
      return await actor.sendQuery("BKCResourceProbe:Scan", {});
    } catch (e) {
      return noContext(String(e && e.message ? e.message : e));
    }
  }

  /**
   * 提取目标页面的搜索结果列表（标题/链接/来源）。
   *
   * @param {BrowsingContext} browsingContext
   * @param {object} [options] - { limit }
   * @returns {Promise<object>} { ok, count, items, url, title }
   */
  static async search(browsingContext, options = {}) {
    const actor = getActor(browsingContext);
    if (!actor) {
      return { ok: false, error: "no browsing context / actor unavailable", items: [] };
    }
    try {
      return await actor.sendQuery("BKCResourceProbe:Search", {
        limit: options.limit ?? 12,
      });
    } catch (e) {
      return {
        ok: false,
        error: String(e && e.message ? e.message : e),
        items: [],
      };
    }
  }

  receiveMessage(message) {
    // 单向查询模型，父侧无需处理 child 主动推送。
  }
}

function getActor(browsingContext) {
  try {
    const wg = browsingContext?.currentWindowGlobal;
    if (!wg) {
      return null;
    }
    return wg.getActor(ACTOR_NAME);
  } catch (e) {
    return null;
  }
}

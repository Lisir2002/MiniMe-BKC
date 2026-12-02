/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 广告净化 JSWindowActor（父进程侧，v8 架构 §5.6）。
 * 对指定 browsingContext 发起广告净化扫描查询。
 */

export class BKCAdShieldParent extends JSWindowActorParent {
  /**
   * @param {BrowsingContext} browsingContext
   * @param {object} [options] - { limit, mode: 'kill'|'flag-only' }
   * @returns {Promise<object>} { ok, hostCategory, summary, candidates, results, hidden, error? }
   */
  static async scan(browsingContext, options = {}) {
    if (!browsingContext || !browsingContext.currentWindowGlobal) {
      return { ok: false, error: "no browsing context", results: [] };
    }
    const actor = browsingContext.currentWindowGlobal.getActor("BKCAdShield");
    if (!actor) {
      return { ok: false, error: "actor unavailable", results: [] };
    }
    return actor.sendQuery("BKCAdShield:Scan", {
      limit: options.limit ?? 150,
      mode: options.mode ?? "kill",
    });
  }

  receiveMessage(message) {
    // 单向查询模型，父侧无需处理 child 主动推送。
  }
}

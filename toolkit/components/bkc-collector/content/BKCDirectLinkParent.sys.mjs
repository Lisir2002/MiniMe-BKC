/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 原始直链 JSWindowActor（父进程侧，v7 架构 §5.4）。
 * 对指定 browsingContext 发起"提取原始直链"查询，结果供 C++ 采集器聚合。
 */

export class BKCDirectLinkParent extends JSWindowActorParent {
  /**
   * @param {BrowsingContext} browsingContext
   * @param {object} [options] - { limit }
   * @returns {Promise<object>} { ok, links:[...], count, error? }
   */
  static async extract(browsingContext, options = {}) {
    if (!browsingContext || !browsingContext.currentWindowGlobal) {
      return { ok: false, error: "no browsing context", links: [] };
    }
    const actor = browsingContext.currentWindowGlobal.getActor("BKCDirectLink");
    if (!actor) {
      return { ok: false, error: "actor unavailable", links: [] };
    }
    return actor.sendQuery("BKCDirectLink:Extract", {
      limit: options.limit ?? 200,
    });
  }

  receiveMessage(message) {
    // 单向查询模型，父侧无需处理 child 主动推送。
  }
}

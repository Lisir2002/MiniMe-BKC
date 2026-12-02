/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 虚拟列表 JSWindowActor（父进程侧）。
 *
 * 提供一个可由外部控制面调用的 collect 查询：对指定 browsingContext 的
 * content 进程发起 DOM 虚拟列表采集，返回结果供 C++ 采集器聚合进快照。
 */

export class BKCVirtualListParent extends JSWindowActorParent {
  /**
   * 对指定 browsingContext 执行虚拟列表采集。
   * @param {BrowsingContext} browsingContext
   * @param {object} [options] - { maxItems, minItems, ratioThreshold }
   * @returns {Promise<object>} { ok, lists, error? }
   */
  static async collect(browsingContext, options = {}) {
    if (!browsingContext || !browsingContext.currentWindowGlobal) {
      return { ok: false, error: "no browsing context", lists: [] };
    }
    const actor = browsingContext.currentWindowGlobal.getActor("BKCVirtualList");
    if (!actor) {
      return { ok: false, error: "actor unavailable", lists: [] };
    }
    return actor.sendQuery("BKCVirtualList:Collect", {
      maxItems: options.maxItems ?? 200,
      minItems: options.minItems ?? 8,
      ratioThreshold: options.ratioThreshold ?? 2,
    });
  }

  receiveMessage(message) {
    // 当前为单向查询模型，父侧无需处理 child 主动推送。
  }
}

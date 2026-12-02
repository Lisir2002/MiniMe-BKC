/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC DOM 事件 JSWindowActor（父进程侧，架构 §7）。
 *
 * 提供 start / stop / drain 三个查询，供桥接层在采集任务生命周期内驱动
 * content 进程 actor。所有通信走 Gecko 内置 actor 通路，页面不可观测。
 */

function getActor(browsingContext) {
  if (!browsingContext || !browsingContext.currentWindowGlobal) {
    return null;
  }
  return browsingContext.currentWindowGlobal.getActor("BKCDOMEvent");
}

export class BKCDOMEventParent extends JSWindowActorParent {
  static async start(browsingContext) {
    const actor = getActor(browsingContext);
    if (!actor) {
      return { ok: false, error: "actor unavailable" };
    }
    return actor.sendQuery("BKCDOMEvent:Start", {});
  }

  static async stop(browsingContext) {
    const actor = getActor(browsingContext);
    if (!actor) {
      return { ok: false, error: "actor unavailable" };
    }
    return actor.sendQuery("BKCDOMEvent:Stop", {});
  }

  static async drain(browsingContext) {
    const actor = getActor(browsingContext);
    if (!actor) {
      return { ok: false, events: [], error: "actor unavailable" };
    }
    return actor.sendQuery("BKCDOMEvent:Drain", {});
  }

  receiveMessage(_message) {
    // 单向查询模型，父侧无需处理 child 主动推送。
  }
}

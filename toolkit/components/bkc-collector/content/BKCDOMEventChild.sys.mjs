/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC DOM 事件 JSWindowActor（content 进程侧，架构 §7 行为图增强）。
 *
 * 运行在 content 进程特权沙箱。DOM 事件由 Gecko 依据注册清单的 `events`
 * 声明自动派发到本 actor 的 handleEvent —— 不注入页面脚本、不调用页面的
 * addEventListener、不改 DOM 结构。页面 JS 无法枚举或观测到本 actor。
 *
 * handleEvent 只把事件转成结构化"骨架"存入缓冲（纯元数据，隐私红线），
 * 父进程通过 sendQuery 拉取并回流 C++ 采集器。
 */

import {
  DOMEventBuffer,
  extractEventInfo,
} from "moz-src:///toolkit/components/bkc-collector/content/BKCDOMEvent.sys.mjs";

export class BKCDOMEventChild extends JSWindowActorChild {
  constructor() {
    super();
    this._buffer = new DOMEventBuffer();
    this._collecting = false;
  }

  /**
   * 由 Gecko 事件系统派发（清单 events 声明：click/submit/change/input）。
   * 注意：这里不 preventDefault / stopPropagation，对页面完全透明。
   */
  handleEvent(event) {
    if (!this._collecting) {
      // 未显式开启采集时零开销：连缓冲都不写。
      return;
    }
    try {
      const doc = this.document;
      const origin = doc && doc.defaultView
        ? doc.defaultView.performance.timeOrigin
        : 0;
      const rec = extractEventInfo(event, origin);
      if (rec) {
        this._buffer.push(rec);
      }
    } catch (_) {
      // 采集失败绝不能影响页面正常交互。
    }
  }

  async receiveMessage({ name, data }) {
    switch (name) {
      case "BKCDOMEvent:Start":
        // 隐性激活：开始缓冲事件（由控制面在采集任务开始时调用）。
        this._buffer.drain(); // 丢弃激活前残留，保证任务隔离。
        this._collecting = true;
        return { ok: true };

      case "BKCDOMEvent:Stop":
        this._collecting = false;
        return { ok: true };

      case "BKCDOMEvent:Drain":
        // 取出并清空，父进程拉取后回流 C++。
        return { ok: true, events: this._buffer.drain() };

      case "BKCDOMEvent:Ping":
        return { ok: true, pong: true };
    }
    return { ok: false, error: "unknown message: " + name, events: [] };
  }
}

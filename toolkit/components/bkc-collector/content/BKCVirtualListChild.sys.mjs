/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 虚拟列表 JSWindowActor（content 进程侧）。
 *
 * 运行在 content 进程特权沙箱：读取页面 layout 树（DOM 几何），
 * 不注入页面脚本、不改 DOM 结构，符合「页面不可观测」红线（架构 §2）。
 * JSActor 由 Gecko 内置的 WindowGlobal actor 机制承载，页面 JS 无法枚举或访问它。
 */

import { collectVirtualLists } from "moz-src:///toolkit/components/bkc-collector/content/BKCVirtualList.sys.mjs";

export class BKCVirtualListChild extends JSWindowActorChild {
  async receiveMessage({ name, data }) {
    switch (name) {
      case "BKCVirtualList:Collect": {
        const doc = this.document;
        if (!doc) {
          return { ok: false, error: "no document", lists: [] };
        }
        try {
          // nextFrame 用 double rAF，确保 scrollTop 变更后的渲染已提交。
          const nextFrame = () =>
            new Promise(resolve => {
              const win = doc.defaultView;
              if (win && win.requestAnimationFrame) {
                win.requestAnimationFrame(() =>
                  win.requestAnimationFrame(resolve)
                );
              } else {
                setTimeout(resolve, 0);
              }
            });
          let jumpIndex = false;
          try {
            jumpIndex = Services.prefs.getBoolPref(
              "bkc.collector.dom.jumpIndex",
              false
            );
          } catch (_) {}
          const lists = await collectVirtualLists(doc, {
            maxItems: data?.maxItems ?? 200,
            minItems: data?.minItems ?? 8,
            ratioThreshold: data?.ratioThreshold ?? 2,
            jumpIndex,
            nextFrame,
          });
          return { ok: true, lists };
        } catch (e) {
          return { ok: false, error: String(e), lists: [] };
        }
      }
      case "BKCVirtualList:Ping":
        return { ok: true, pong: true };
    }
    return { ok: false, error: "unknown message: " + name, lists: [] };
  }
}

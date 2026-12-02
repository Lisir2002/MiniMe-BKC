/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC 虚拟列表识别 / 数据化展开核心算法（架构 §6，P2）。
 *
 * 设计要点：
 *  - 全程从 layout 树读几何（scrollHeight / clientHeight / getBoundingClientRect），
 *    走浏览器自身数据通路，不注入页面脚本、不改 DOM 结构，页面 JS 不可观测。
 *  - 几何读取通过可注入的 geom 参数抽象，便于在 xpcshell 用 mock 验证算法。
 *  - L1 跳索引：按 index × 行高直接跳位（设置 scrollTop），等一帧渲染后收集
 *    可视区项，去重聚合得到全量数据。
 *
 * 虚拟列表判定依据（对应 Firefox View virtual-list / 通用虚拟滚动特征）：
 *  1. 容器可滚动：overflow-y ∈ {auto, scroll} 且 scrollHeight > clientHeight；
 *  2. 存在占位高度：scrollHeight 远大于可视区高度；
 *  3. 渲染项数远小于推算总条数（scrollHeight / 行高）。
 */

/**
 * 默认几何提供者：从真实 DOM 读取 layout 信息。
 * JSActor child 与 mochitest 用此实现；xpcshell 单测注入 mock geom。
 */
export const domGeom = {
  scrollHeight(el) {
    return el.scrollHeight || 0;
  },
  clientHeight(el) {
    return el.clientHeight || 0;
  },
  scrollTop(el) {
    return el.scrollTop || 0;
  },
  setScrollTop(el, value) {
    el.scrollTop = value;
  },
  computedStyle(el) {
    const win = el.ownerDocument?.defaultView;
    return win ? win.getComputedStyle(el) : null;
  },
  rect(el) {
    return el.getBoundingClientRect ? el.getBoundingClientRect() : { height: 0 };
  },
  children(el) {
    return Array.from(el.children || []);
  },
  text(el) {
    return (el.textContent || "").trim();
  },
};

/**
 * 估算行高：取可见子项高度的中位数（比平均值抗异常项干扰）。
 */
function medianHeight(heights) {
  if (!heights.length) {
    return 0;
  }
  const sorted = [...heights].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 识别文档中的虚拟列表容器。
 *
 * @param {Document} doc
 * @param {object} [options] - { minItems, ratioThreshold, geom }
 * @returns {Array<object>} 每项 { element, rowHeight, estimatedItems, rendered, scrollHeight, clientHeight }
 */
export function detectVirtualLists(doc, options = {}) {
  const geom = options.geom || domGeom;
  const minItems = options.minItems ?? 8;
  const ratioThreshold = options.ratioThreshold ?? 2;

  const candidates = doc.querySelectorAll("*");
  const results = [];

  for (const el of candidates) {
    const style = geom.computedStyle(el);
    if (!style) {
      continue;
    }
    const overflowY = style.overflowY;
    if (overflowY !== "auto" && overflowY !== "scroll") {
      continue;
    }

    const scrollHeight = geom.scrollHeight(el);
    const clientHeight = geom.clientHeight(el);
    if (scrollHeight <= clientHeight || clientHeight <= 0) {
      continue;
    }

    // 可见子项高度 → 行高中位数。
    const kids = geom.children(el).filter(k => geom.rect(k).height > 0);
    if (!kids.length) {
      continue;
    }
    const rowHeight = medianHeight(kids.map(k => geom.rect(k).height));
    if (rowHeight <= 0) {
      continue;
    }

    // 占位高度 ÷ 行高 = 推算总条数。
    const estimatedItems = Math.round(scrollHeight / rowHeight);
    const rendered = kids.length;

    // 判定：推算总数足够多，且远大于实际渲染项（说明数据未全部落在 DOM）。
    if (
      estimatedItems >= minItems &&
      estimatedItems >= rendered * ratioThreshold
    ) {
      results.push({
        element: el,
        rowHeight,
        estimatedItems,
        rendered,
        scrollHeight,
        clientHeight,
      });
    }
  }
  return results;
}

/**
 * L1 跳索引展开：按 index × 行高跳位，收集可视区项，去重聚合。
 *
 * @param {object} info - detectVirtualLists 返回的一项
 * @param {object} [options] - { maxItems, geom, nextFrame, onProgress }
 * @returns {Promise<object>} { containerTag, rowHeight, estimatedItems,
 *                              visited, collectedCount, items }
 */
export async function expandVirtualList(info, options = {}) {
  const geom = options.geom || domGeom;
  const element = info.element;
  const rowHeight = options.rowHeight || info.rowHeight;
  const estimatedItems = info.estimatedItems;
  const maxItems = Math.min(options.maxItems ?? estimatedItems, estimatedItems);
  const onProgress = options.onProgress || (() => {});
  // nextFrame 默认用 double rAF，确保滚动后的渲染已提交；测试可注入同步实现。
  const nextFrame =
    options.nextFrame ||
    (() =>
      new Promise(resolve => {
        const win = element.ownerDocument.defaultView;
        if (win && win.requestAnimationFrame) {
          win.requestAnimationFrame(() => win.requestAnimationFrame(resolve));
        } else {
          setTimeout(resolve, 0);
        }
      }));

  const seen = new Set();
  const items = [];
  let visited = 0;
  // 跳索引受开关门控：关闭时只做只读识别 + 当前可见项收集（严格不可观测）；
  // 开启时才设置 scrollTop 按 index 跳位（页面 scroll 监听器理论上可观察）。
  const jumpIndex = options.jumpIndex ?? false;
  const passes = jumpIndex ? maxItems : 1;

  for (let index = 0; index < passes; ++index) {
    if (jumpIndex) {
      // L1 跳索引：直接跳到目标项位置（不逐像素物理滚动）。
      geom.setScrollTop(element, index * rowHeight);
      await nextFrame();
    }
    visited++;

    const kids = geom.children(element);
    for (const kid of kids) {
      if (geom.rect(kid).height <= 0) {
        continue;
      }
      const text = geom.text(kid);
      if (text && !seen.has(text)) {
        seen.add(text);
        items.push({ index, text });
      }
    }
    if (onProgress(visited, maxItems, items.length) === false) {
      break;  // 允许调用方提前终止。
    }
  }

  return {
    containerTag: element.tagName?.toLowerCase() || "element",
    rowHeight,
    estimatedItems,
    visited,
    collectedCount: items.length,
    items,
  };
}

/**
 * 一次性对文档执行「识别 + 展开所有虚拟列表」。
 * JSActor child 调用此函数处理 this.document。
 */
export async function collectVirtualLists(doc, options = {}) {
  const lists = detectVirtualLists(doc, options);
  const results = [];
  for (const info of lists) {
    const expanded = await expandVirtualList(info, options);
    results.push(expanded);
  }
  return results;
}

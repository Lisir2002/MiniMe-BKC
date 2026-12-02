/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BKC DOM 事件提取与缓冲（P2 行为图增强，架构 §7）。
 *
 * 本模块是纯逻辑：只接受普通对象形式的"事件快照"，不引用任何 Gecko/页面
 * 全局，因此可在 Node 下独立单测。真正的 DOM 事件由 BKCDOMEventChild actor
 * 在 content 进程特权沙箱中采集后，转成快照对象喂给这里。
 *
 * 隐私红线（架构 §8.4）：
 *  - 只采集交互"骨架"：事件类型、目标标签/id/class/aria-label、字段名；
 *  - input/change 只记录字段长度与类型标记，绝不记录输入值内容；
 *  - 文本统一截断，控制快照体积并降低敏感信息泄漏面。
 *
 * 时间戳对齐：DOM 事件的 timeStamp 是相对 performance.timeOrigin 的高精度
 * 毫秒，加上 timeOrigin 得到 Unix epoch 毫秒，与 C++ 侧 PR_Now()/1000 同基准，
 * 才能把"用户操作"与"网络请求"放进同一时间轴做因果归因。
 */

/** 关注的真实用户交互事件类型。 */
export const TRACKED_EVENT_TYPES = Object.freeze([
  "click",
  "submit",
  "change",
  "input",
]);

const MAX_TEXT = 80;
const MAX_BUFFER = 200;

/**
 * 安全截断 + 清理：去控制字符，限长。
 * @param {*} value
 * @param {number} [max]
 * @returns {string}
 */
function sanitizeText(value, max = MAX_TEXT) {
  if (value === null || value === undefined) {
    return "";
  }
  let s = String(value);
  // 去掉控制字符（换行/制表符等）避免污染 JSON 与时间轴展示。
  s = s.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * 把 DOM 事件（或其快照）转成一条结构化事件记录。
 *
 * 纯函数：入参 event 只需提供下列字段（可为普通对象，便于测试）：
 *   { type, timeStamp, target: { tagName, id, className, getAttribute(name),
 *                                value, tagName, type } }
 * timeOrigin 为 Unix epoch 毫秒（performance.timeOrigin）。
 *
 * @param {object} event 事件快照
 * @param {number} timeOrigin epoch 毫秒
 * @returns {object|null} 结构化事件；非关注类型返回 null
 */
export function extractEventInfo(event, timeOrigin) {
  if (!event || typeof event.type !== "string") {
    return null;
  }
  if (!TRACKED_EVENT_TYPES.includes(event.type)) {
    return null;
  }

  const target = event.target || {};
  const tag = sanitizeText(target.tagName, 24).toLowerCase();
  const id = sanitizeText(target.id, 48);
  const cls = sanitizeText(target.className, 64);
  const aria = sanitizeText(
    typeof target.getAttribute === "function"
      ? target.getAttribute("aria-label")
      : target["aria-label"],
    MAX_TEXT
  );
  const name = sanitizeText(
    typeof target.getAttribute === "function"
      ? target.getAttribute("name")
      : target.name,
    48
  );

  // 事件时间戳：DOMHighResTimeStamp（相对 timeOrigin）+ timeOrigin = epoch ms。
  const rawTs = Number(event.timeStamp);
  const timestampMs = Number.isFinite(rawTs)
    ? Math.round((Number(timeOrigin) || 0) + rawTs)
    : Math.round(Number(timeOrigin) || 0);

  const rec = {
    type: event.type,
    timestampMs,
    tag,
    id,
    cls,
    aria,
    name,
    // 隐私红线：value 只记长度，不记内容。
    valueLen: 0,
  };

  // click/submit 记录可读标签，帮助定位"点了什么"；input/change 不记录文本。
  if (event.type === "click" || event.type === "submit") {
    rec.label = aria || id || sanitizeText(target.textContent, MAX_TEXT) || tag;
  } else {
    // input/change：只记字段长度，绝对不写 value 内容。
    rec.label = name || id || tag;
    if (typeof target.value === "string") {
      rec.valueLen = target.value.length;
    }
  }
  return rec;
}

/**
 * 有上限、带去重计数的事件环形缓冲。
 * 同一 (type+tag+id+label) 在 dedupeMs 窗口内合并，避免输入框连续输入
 * 产生大量重复事件撑爆快照。
 */
export class DOMEventBuffer {
  constructor(limit = MAX_BUFFER, dedupeMs = 400) {
    this.limit = limit;
    this.dedupeMs = dedupeMs;
    this._events = [];
  }

  /** 加入一条事件记录；返回是否真正新增。 */
  push(rec) {
    if (!rec) {
      return false;
    }
    const last = this._events[this._events.length - 1];
    if (
      last &&
      Math.abs(rec.timestampMs - last.timestampMs) <= this.dedupeMs &&
      last.type === rec.type &&
      last.tag === rec.tag &&
      last.id === rec.id &&
      last.label === rec.label
    ) {
      // 合并：更新为最新时间戳并累计 count，不新增条目。
      last.timestampMs = rec.timestampMs;
      last.count = (last.count || 1) + 1;
      if (typeof rec.valueLen === "number") {
        last.valueLen = rec.valueLen;
      }
      return false;
    }
    rec.count = 1;
    this._events.push(rec);
    if (this._events.length > this.limit) {
      // 丢弃最旧的，保留最近的用户操作序列。
      this._events.splice(0, this._events.length - this.limit);
    }
    return true;
  }

  /** 取出全部事件并清空缓冲。 */
  drain() {
    const out = this._events.slice();
    this._events = [];
    return out;
  }

  get size() {
    return this._events.length;
  }
}

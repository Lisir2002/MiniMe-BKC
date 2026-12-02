/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#ifndef mozilla_BKCCollector_h
#define mozilla_BKCCollector_h

#include "nsIBKCCollector.h"
#include "nsIObserver.h"
#include "nsTHashMap.h"
#include "nsTArray.h"
#include "mozilla/Mutex.h"
#include "mozilla/StaticPtr.h"
#include "nsStringFwd.h"

class nsIHttpChannel;
class nsIURI;
class nsIFile;

namespace mozilla {

/**
 * 拟人化调度器（架构文档 §8.4 第一梯队）。
 *
 * 目标：让主动采集（L3）与采集节奏具备人类浏览的随机性，避免被行为风控
 * 以「请求过于规整」标记。P0 被动观察全量采集、不走节流；
 * 拟人化节流仅用于 L3 主动回放（ShouldAllowRequest 判定是否放行，
 * NextDelayMs 给出下一次请求的随机延迟）。
 *
 * 起步默认参数（可配置，见架构文档 §11）：
 *  - 基础间隔 800–2000ms 随机
 *  - 速率上限 30 请求/分钟
 *  - ±30% 随机扰动
 */
class BKCHumanizer final {
 public:
  BKCHumanizer();

  // 依据节流策略决定此刻是否应放行一个请求（拟人化节奏）。
  // 返回 true 表示通过并内部更新节奏状态；false 表示应延迟。
  bool ShouldAllowRequest();

  // 计算下一个建议延迟毫秒（供调用方 sleep / 定时调度）。
  uint32_t NextDelayMs();

  // 参数可调（外部配置入口，P1 暴露给 pref）。
  void SetIntervalRangeMs(uint32_t aMin, uint32_t aMax);
  void SetRateLimitPerMinute(uint32_t aLimit);
  void SetJitterPercent(uint32_t aPercent);

  uint32_t IntervalMinMs() const { return mMinIntervalMs; }
  uint32_t RateLimitPerMinute() const { return mRateLimitPerMinute; }
  uint32_t JitterPercent() const { return mJitterPercent; }

  // 会话节奏曲线：随会话推进动态调整节奏系数（模拟人类由专注到疲劳）。
  // 返回 [0.7, 1.3] 的乘数因子。
  double SessionPaceFactor();

 private:
  uint32_t PickIntervalMs();

  uint32_t mMinIntervalMs = 800;
  uint32_t mMaxIntervalMs = 2000;
  uint32_t mRateLimitPerMinute = 30;
  uint32_t mJitterPercent = 30;

  int64_t mLastRequestTimeMs = 0;
  int64_t mSessionStartTimeMs = 0;
  uint32_t mSessionRequestCount = 0;
  // 滑动窗口内的请求时间戳（毫秒）。
  nsTArray<int64_t> mRecentRequests;
};

/**
 * 采集到的单条请求记录（P0 只采元信息，不抓 body，控制开销）。
 */
struct BKCRequestRecord {
  nsCString mMethod;
  nsCString mURI;
  nsCString mHost;
  uint32_t mStatus = 0;
  nsCString mContentType;
  int64_t mTimestampMs = 0;
  // 行为归因线索（P2，架构 §7）：从 channel LoadInfo / referrerInfo 读取，
  // 全程走浏览器自身数据通路，页面 JS 不可观测。
  nsCString mInitiatorType;  // "navigation"/"fetch"/"xhr"/"script"/"image"/"stylesheet"/"other"
  nsCString mReferrer;       // 发起页 URI（触发源归因的关键线索）
  bool mTopLevel = false;    // 是否顶层文档加载（一次"操作"的锚点）
};

/**
 * 分页端点特征（架构 §5.3 / §6.3）：识别出的可回放接口。
 */
struct BKCPaginationEndpoint {
  nsCString mBaseURI;       // 去掉分页参数后的基础 URI
  nsCString mParam;         // 分页参数名（page / offset / cursor / start ...）
  nsCString mStrategy;      // "increment" / "cursor"
  uint64_t mStartValue = 0; // 起始值
  uint64_t mStep = 1;       // 递增步长
  nsCString mSourceURI;     // 触发识别的原始捕获 URI
};

/**
 * 单条 L3 回放记录（架构 §7 api_inventory）。
 */
struct BKCReplayRecord {
  nsCString mURI;           // 实际回放的请求 URI
  nsCString mParam;         // 分页参数名
  nsCString mStrategy;      // 分页策略
  uint32_t mStatus = 0;     // 响应状态
  uint32_t mBodyBytes = 0;  // 响应体字节数
  nsCString mBodySample;    // 响应体样本（截断，用于确认拿到真实数据）
  int64_t mTimestampMs = 0;
  uint32_t mDelayMs = 0;    // 本次请求前的拟人化延迟
};

/**
 * 行为路径节点（架构 §7 behavior_graph）：一次用户操作 → 触发的接口序列。
 */
struct BKCBehaviorNode {
  nsCString mTriggerURI;        // 触发源（导航 URI / referrer / DOM 事件目标描述）
  nsCString mTriggerType;       // "navigation" / "user-action" / "dom-event"
  nsCString mTriggerSource;     // 归因来源："network-infer" / "dom-event"
  nsCString mTriggerElement;    // DOM 事件目标骨架（如 "button#submit.click"）
  int64_t mTimestampMs = 0;     // 行为发生时间
  nsTArray<nsCString> mApis;    // 该行为引发的接口请求 URI 序列
  nsTArray<nsCString> mDataFlow;  // 数据流标注（接口 → 数据类型）
  uint32_t mApisCount = 0;      // 关联接口数
};

/**
 * 一条真实 DOM 交互事件（P2 行为图增强，架构 §7）。
 * 由 content 进程 JSActor 采集，时间戳对齐 Unix epoch，与网络请求同基准。
 * 只含交互骨架元数据，不含输入值内容。
 */
struct BKCDOMEvent {
  nsCString mType;        // "click"/"submit"/"change"/"input"
  int64_t mTimestampMs = 0;
  nsCString mTag;         // 目标标签
  nsCString mId;          // 目标 id
  nsCString mLabel;       // 可读标签（aria-label / id / name / 文本）
  uint32_t mCount = 1;    // 去重合计数

  // 供归因匹配的可读描述，如 "button#submit.click"。
  nsCString Describe() const {
    nsCString s = mTag;
    if (!mId.IsEmpty()) {
      s.AppendLiteral("#");
      s.Append(mId);
    }
    if (!mLabel.IsEmpty() && !mLabel.Equals(mId)) {
      s.AppendLiteral("[");
      s.Append(mLabel);
      s.AppendLiteral("]");
    }
    s.AppendLiteral(".");
    s.Append(mType);
    return s;
  }
};

/**
 * 一条还原出的原始直链记录（v7，架构 §5.4）。
 * 由 content 进程 DOM actor 从搜索结果属性提取，或由内核网络栈跟随
 * 重定向兜底还原。sourceUrl 为页面上的跳转中转链接，directUrl 为落地直链。
 */
struct BKCDirectLink {
  nsCString mTitle;      // 结果标题
  nsCString mDirectUrl;  // 原始落地直链（最终输出）
  nsCString mSourceUrl;  // 页面上的中转链接（来源，便于审计）
  nsCString mHost;       // 直链主机名
  nsCString mMethod;     // "dom-attribute" / "network-redirect"
  uint32_t mRank = 0;    // 结果序号（从 1 开始）
  uint32_t mStatus = 0;  // 网络还原时的 HTTP 状态（DOM 提取为 0）
};

/**
 * BKC 旁路智能采集器。
 *
 * 生命周期（架构文档 §4）：
 *  休眠(零开销) --activate--> 挂载观察者/采集 --> deactivate --> 导出快照 --> 休眠
 *
 * 休眠态：不注册任何 network observer、不持有额外数据。
 * 激活态：注册 http-on-examine-response 观察所有 HTTP(S) 响应元信息。
 */
class BKCCollector final : public nsIBKCCollector, public nsIObserver {
 public:
  NS_DECL_ISUPPORTS
  NS_DECL_NSIBKCCOLLECTOR
  NS_DECL_NSIOBSERVER

  static already_AddRefed<BKCCollector> GetSingleton();

 private:
  BKCCollector();
  ~BKCCollector() = default;

  // profile-after-change 时由 category manager 实例化，占位实现。
  nsresult Init();
  nsresult Shutdown();

  // 挂载/卸下 L1 网络观察者。
  nsresult StartObserving();
  nsresult StopObserving();

  // 处理单条网络响应观察。
  void OnResponse(nsIHttpChannel* aChannel);

  // 快照 JSON 序列化与落盘。
  nsresult WriteSnapshot(const nsACString& aOutputPath);
  nsCString SerializeSnapshotJSON();
  static nsCString EscapeJSON(const nsACString& aStr);

  // 获取默认快照路径（profile 目录下 bkc-snapshot.json）。
  nsresult GetDefaultOutputPath(nsACString& aOutPath);

  bool mActive = false;
  bool mObserving = false;
  nsTArray<BKCRequestRecord> mRequests;
  BKCHumanizer mHumanizer;
  uint32_t mVirtualListRowHeightPx = 0;  // 0 = 自动探测

  // 数据化展开：基于已采集请求的时序与类型做列表载荷识别（骨架算法）。
  uint32_t EstimateVirtualListItems();

  /* ---------- L3 接口回放（架构 §5.3 / §6.3）---------- */
  // 从一条捕获请求中解析分页端点特征；返回是否识别成功。
  static bool DetectPagination(const nsCString& aURI, BKCPaginationEndpoint& aOut);
  // 枚举当前捕获请求中的分页端点（去重）。
  void CollectPaginationEndpoints(nsTArray<BKCPaginationEndpoint>& aOut);
  // 同步执行一次回放请求，读取响应体（systemPrincipal，页面不可观测）。
  nsresult PerformReplayRequest(const nsCString& aURI, BKCReplayRecord& aOut);

  // 回放过程中的标志：为真时 OnResponse 不把请求计入被动观察数据。
  bool mReplaying = false;
  nsTArray<BKCReplayRecord> mReplayRecords;

  /* ---------- 行为路径图（P2，架构 §7）---------- */
  // 基于请求类型/referrer/时序窗口构建「触发源 → 接口序列」因果图。
  void BuildBehaviorGraph(nsTArray<BKCBehaviorNode>& aOut);
  // 请求类型枚举转可读字符串。
  static nsCString InitiatorTypeToString(uint32_t aContentPolicyType);

  nsTArray<BKCBehaviorNode> mBehaviorNodes;
  // 行为聚合时序窗口（毫秒）：窗口内的接口请求归为同一次用户操作。
  static constexpr int64_t kBehaviorWindowMs = 800;

  /* ---------- DOM 虚拟列表展开结果（P2，架构 §6）---------- */
  // content 进程 JSActor 采集结果的原始 JSON（{ ok, lists:[...] }），
  // 由 JS 桥接层 ingest；序列化时作为原始片段嵌入快照。
  nsCString mVirtualListDOMJSON;
  uint32_t mDomVirtualListCount = 0;

  /* ---------- 行为图增强：DOM 交互事件（P2，架构 §7）---------- */
  // content 进程 JSActor 采集的原始事件 JSON（{ ok, events:[...] }），
  // 由桥接层 ingest；同时解析成结构化数组供行为图归因使用。
  nsCString mDOMEventsJSON;
  nsTArray<BKCDOMEvent> mDOMEvents;
  // 从 JSON 字符串解析事件到 mDOMEvents（简单手写解析，避免引入 JSON 依赖）。
  void ParseDOMEvents(const nsACString& aJSON);
  // DOM 事件归因是否启用（pref bkc.collector.dom.events，采集时读取）。
  bool mDOMEventsEnabled = true;

  /* ---------- 原始直链还原（v7，架构 §5.4）---------- */
  // content 进程 DOM actor 提取的原始直链 JSON（{ ok, source, links:[...] }），
  // 由桥接层 ingest；解析成结构化数组供快照导出。
  nsCString mDirectLinksJSON;
  nsTArray<BKCDirectLink> mDirectLinks;
  // v8 广告净化（AdShield）扫描报告原始 JSON + kill 判定计数。
  nsCString mAdShieldJSON;
  uint32_t mAdShieldKills = 0;
  // 从 JSON 字符串解析直链条目到 mDirectLinks（复用轻量 JSON 解析）。
  void ParseDirectLinks(const nsACString& aJSON);

  // 保护采集数据（观察者回调可能在不同线程）。
  Mutex mDataLock{"BKCCollector.mDataLock"};
};

}  // namespace mozilla

#endif  // mozilla_BKCCollector_h

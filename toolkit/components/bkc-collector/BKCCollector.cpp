/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "BKCCollector.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "mozilla/Components.h"
#include "mozilla/ClearOnShutdown.h"
#include "nsIObserverService.h"
#include "nsIHttpChannel.h"
#include "nsIURI.h"
#include "nsIInputStream.h"
#include "nsIFile.h"
#include "nsIFileStreams.h"
#include "nsNetUtil.h"
#include "nsCOMPtr.h"
#include "nsAppDirectoryServiceDefs.h"
#include "nsIScriptSecurityManager.h"
#include "nsIPrincipal.h"
#include "nsILoadInfo.h"
#include "nsIContentPolicy.h"
#include "nsContentUtils.h"
#include "nsIReferrerInfo.h"
#include "prtime.h"
#include "prio.h"
#include "mozilla/RandomNum.h"
#include "mozilla/Preferences.h"
#include "nsLiteralString.h"
#include "nsReadableUtils.h"

namespace mozilla {

static StaticRefPtr<BKCCollector> gBKCCollector;

namespace {

// 从 query 串（不含 ?）中查找参数值。返回是否找到。
bool FindQueryParam(const nsCString& aQuery, const nsCString& aName,
                    nsCString& aValue) {
  uint32_t start = 0;
  while (start <= aQuery.Length()) {
    int32_t amp = aQuery.FindChar('&', start);
    uint32_t end = (amp < 0) ? aQuery.Length() : static_cast<uint32_t>(amp);
    nsCString seg;
    seg.Assign(Substring(aQuery, start, end - start));
    int32_t eq = seg.FindChar('=');
    if (eq > 0) {
      nsCString key;
      key.Assign(Substring(seg, 0, eq));
      if (key.Equals(aName)) {
        aValue.Assign(Substring(seg, eq + 1));
        return true;
      }
    }
    if (amp < 0) {
      break;
    }
    start = static_cast<uint32_t>(amp) + 1;
  }
  return false;
}

// 将 query 串中指定参数的值替换为 aNewValue，重建 query。
nsCString ReplaceQueryParam(const nsCString& aQuery, const nsCString& aName,
                            const nsCString& aNewValue) {
  nsCString out;
  bool replaced = false;
  uint32_t start = 0;
  while (start <= aQuery.Length()) {
    int32_t amp = aQuery.FindChar('&', start);
    uint32_t end = (amp < 0) ? aQuery.Length() : static_cast<uint32_t>(amp);
    nsCString seg;
    seg.Assign(Substring(aQuery, start, end - start));
    int32_t eq = seg.FindChar('=');
    if (eq > 0 && Substring(seg, 0, eq).Equals(aName)) {
      if (!out.IsEmpty()) {
        out.Append('&');
      }
      out.Append(aName);
      out.Append('=');
      out.Append(aNewValue);
      replaced = true;
    } else {
      if (!out.IsEmpty()) {
        out.Append('&');
      }
      out.Append(seg);
    }
    if (amp < 0) {
      break;
    }
    start = static_cast<uint32_t>(amp) + 1;
  }
  if (!replaced) {
    if (!out.IsEmpty()) {
      out.Append('&');
    }
    out.Append(aName);
    out.Append('=');
    out.Append(aNewValue);
  }
  return out;
}

// 在完整 URL 字符串中替换 query 的某个参数值，返回新 URL。
// 不依赖 nsIURI mutator，纯字符串处理，简单可靠。
nsCString ReplaceQueryParamInURL(const nsCString& aURL, const nsCString& aName,
                                 const nsCString& aNewValue) {
  int32_t q = aURL.FindChar('?');
  if (q < 0) {
    // 没有 query：直接追加。
    return aURL + "?"_ns + aName + "="_ns + aNewValue;
  }
  int32_t hash = aURL.FindChar('#', q);
  nsCString prefix;
  prefix.Assign(Substring(aURL, 0, q + 1));  // 含 '?'
  nsCString fragment;
  if (hash >= 0) {
    fragment.Assign(Substring(aURL, hash));
  }
  nsCString query;
  query.Assign(Substring(aURL, q + 1,
                         (hash >= 0 ? hash : aURL.Length()) - (q + 1)));
  nsCString newQuery = ReplaceQueryParam(query, aName, aNewValue);
  return prefix + newQuery + fragment;
}

// uint64 转 nsCString（AppendInt 接受 int64_t，分页值均在安全范围内）。
nsCString UInt64ToString(uint64_t aValue) {
  nsCString s;
  s.AppendInt(static_cast<int64_t>(aValue));
  return s;
}

// 纯数字字符串转 uint64（调用前已确保 IsDigits）。
uint64_t ParseUInt64(const nsCString& aStr) {
  nsresult rv = NS_OK;
  int64_t v = aStr.ToInteger64(&rv);
  return NS_SUCCEEDED(rv) && v > 0 ? static_cast<uint64_t>(v) : 0;
}

// 判断字符串是否为纯数字（允许前导符号由调用方处理）。
bool IsDigits(const nsCString& aStr) {
  if (aStr.IsEmpty()) {
    return false;
  }
  for (uint32_t i = 0; i < aStr.Length(); ++i) {
    char c = aStr.CharAt(i);
    if (c < '0' || c > '9') {
      return false;
    }
  }
  return true;
}

// ---------- DOM 事件 JSON 轻量解析（P2 行为图增强）----------
// JSON 由受控的 JS 桥接层生成，字段固定、值均为简单类型，用针对性解析
// 避免引入完整 JSON API 依赖。字符串值处理 \" \\ \/ 转义。

// 从 JSON 对象片段提取字符串字段。
bool ExtractJSONString(const nsCString& aObj, const char* aKey,
                       nsCString& aOut) {
  nsCString key;
  key.Append('"');
  key.Append(aKey);
  key.AppendLiteral("\":");
  int32_t at = aObj.Find(key.get());
  if (at < 0) {
    return false;
  }
  int32_t vs = aObj.FindChar('"', at + key.Length());
  if (vs < 0) {
    return false;
  }
  nsCString out;
  for (int32_t i = vs + 1; i < static_cast<int32_t>(aObj.Length()); ++i) {
    char c = aObj.CharAt(i);
    if (c == '\\' && i + 1 < static_cast<int32_t>(aObj.Length())) {
      char n = aObj.CharAt(i + 1);
      if (n == '"' || n == '\\' || n == '/') {
        out.Append(n);
      } else {
        out.Append(c);
        out.Append(n);
      }
      ++i;
      continue;
    }
    if (c == '"') {
      aOut = out;
      return true;
    }
    out.Append(c);
  }
  return false;
}

// 从 JSON 对象片段提取整数字段。
bool ExtractJSONInt(const nsCString& aObj, const char* aKey, int64_t& aOut) {
  nsCString key;
  key.Append('"');
  key.Append(aKey);
  key.AppendLiteral("\":");
  int32_t at = aObj.Find(key.get());
  if (at < 0) {
    return false;
  }
  int32_t vs = at + key.Length();
  nsCString num;
  for (int32_t i = vs; i < static_cast<int32_t>(aObj.Length()); ++i) {
    char c = aObj.CharAt(i);
    if ((c >= '0' && c <= '9') || c == '-') {
      num.Append(c);
    } else {
      break;
    }
  }
  if (num.IsEmpty()) {
    return false;
  }
  nsresult rv = NS_OK;
  aOut = num.ToInteger64(&rv);
  return NS_SUCCEEDED(rv);
}

// 分页参数名表（架构 §5.3：page / offset / cursor 特征）。
const char* const kPageParams[] = {"page", "p", "pn", "pageNum",
                                   "page_no", "pageNo"};
const char* const kOffsetParams[] = {"offset", "start", "skip", "begin"};
const char* const kCursorParams[] = {"cursor", "next", "after", "next_cursor"};

}  // namespace

/* -------------------------- BKCHumanizer -------------------------- */

BKCHumanizer::BKCHumanizer() {
  mLastRequestTimeMs = PR_Now() / 1000;
  mSessionStartTimeMs = mLastRequestTimeMs;
}

uint32_t BKCHumanizer::PickIntervalMs() {
  // 泊松过程的间隔服从指数分布：-ln(U) * λ⁻¹，U∈(0,1)。
  // 以 [min,max] 的中值作为均值 λ⁻¹，用均匀随机源构造 U。
  uint64_t rnd = RandomUint64OrDie();
  double u = static_cast<double>(rnd & 0xFFFFFFFFFFFFFFULL) /
             static_cast<double>(0xFFFFFFFFFFFFFFULL);
  if (u <= 0.0) {
    u = 1e-9;
  }
  double mean = static_cast<double>(mMinIntervalMs + mMaxIntervalMs) / 2.0;
  double expSample = -std::log(u) * mean;

  // 截断到 [min, max*1.5]，避免极端长尾拖慢采集。
  double lo = static_cast<double>(mMinIntervalMs);
  double hi = static_cast<double>(mMaxIntervalMs) * 1.5;
  if (expSample < lo) {
    expSample = lo;
  }
  if (expSample > hi) {
    expSample = hi;
  }

  // 叠加会话节奏曲线与 ±jitter% 扰动。
  double result = expSample * SessionPaceFactor();
  int64_t jitterRange =
      static_cast<int64_t>(result) * mJitterPercent / 100;
  uint64_t jr = RandomUint64OrDie();
  int64_t jitter =
      jitterRange ? (static_cast<int64_t>(jr % (2 * jitterRange + 1)) -
                     jitterRange)
                  : 0;
  result += jitter;
  return result > 0 ? static_cast<uint32_t>(result) : mMinIntervalMs;
}

double BKCHumanizer::SessionPaceFactor() {
  // 模拟人类浏览节奏：初期稍快(0.85x)，中期平稳(1.0x)，后期变慢(1.25x)。
  // 以会话内请求数为自变量，用分段线性近似。
  uint32_t n = mSessionRequestCount;
  if (n < 5) {
    return 0.85 + n * 0.03;  // 0.85 -> 0.97
  }
  if (n < 20) {
    return 1.0;
  }
  // 20 之后逐渐放慢，封顶 1.3。
  double factor = 1.0 + static_cast<double>(n - 20) * 0.01;
  return factor > 1.3 ? 1.3 : factor;
}

bool BKCHumanizer::ShouldAllowRequest() {
  int64_t now = PR_Now() / 1000;  // ms

  // 速率窗口：丢弃 60 秒前的记录。
  while (!mRecentRequests.IsEmpty() &&
         now - mRecentRequests[0] >= 60 * 1000) {
    mRecentRequests.RemoveElementAt(0);
  }
  if (static_cast<uint32_t>(mRecentRequests.Length()) >=
      mRateLimitPerMinute) {
    return false;
  }

  // 间隔约束：距离上次请求需 >= 一个随机基础间隔的一个比例（放宽到 60%，
  // 避免过严导致采集过慢；真正的间隔控制在 NextDelayMs 体现）。
  uint32_t minGap = PickIntervalMs() * 6 / 10;
  if (now - mLastRequestTimeMs < minGap) {
    return false;
  }

  mLastRequestTimeMs = now;
  mRecentRequests.AppendElement(now);
  mSessionRequestCount++;
  return true;
}

uint32_t BKCHumanizer::NextDelayMs() { return PickIntervalMs(); }

void BKCHumanizer::SetIntervalRangeMs(uint32_t aMin, uint32_t aMax) {
  mMinIntervalMs = aMin;
  mMaxIntervalMs = (aMax >= aMin) ? aMax : aMin;
}
void BKCHumanizer::SetRateLimitPerMinute(uint32_t aLimit) {
  mRateLimitPerMinute = aLimit;
}
void BKCHumanizer::SetJitterPercent(uint32_t aPercent) {
  mJitterPercent = aPercent;
}

/* -------------------------- BKCCollector -------------------------- */

NS_IMPL_ISUPPORTS(BKCCollector, nsIBKCCollector, nsIObserver)

// static
already_AddRefed<BKCCollector> BKCCollector::GetSingleton() {
  if (!gBKCCollector) {
    gBKCCollector = new BKCCollector();
    ClearOnShutdown(&gBKCCollector, ShutdownPhase::XPCOMShutdown);
  }
  return do_AddRef(gBKCCollector);
}

BKCCollector::BKCCollector() {
  // 构造即零开销：不注册任何观察者。
}

nsresult BKCCollector::Init() {
  // profile-after-change 触发，仅登记自身为 observer（用于将来接收激活
  // topic）。当前 P0 通过 nsIBKCCollector 显式调用激活。
  return NS_OK;
}

nsresult BKCCollector::Shutdown() {
  if (mObserving) {
    StopObserving();
  }
  return NS_OK;
}

/* nsIBKCCollector */

NS_IMETHODIMP BKCCollector::Activate() {
  if (mActive) {
    return NS_OK;  // 幂等
  }
  nsresult rv = StartObserving();
  NS_ENSURE_SUCCESS(rv, rv);
  mActive = true;
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::Deactivate(const nsACString& aOutputPath) {
  if (!mActive) {
    return NS_OK;
  }
  // 先导出快照，再卸下观察者回到休眠。
  nsresult rv = WriteSnapshot(aOutputPath);
  NS_ENSURE_SUCCESS(rv, rv);
  StopObserving();
  mActive = false;

  MutexAutoLock lock(mDataLock);
  mRequests.Clear();
  mReplayRecords.Clear();  // 任务隔离：回放记录随任务结束清空。
  mBehaviorNodes.Clear();  // 行为图随任务结束清空。
  mVirtualListDOMJSON.Truncate();  // DOM 展开结果随任务结束清空。
  mDomVirtualListCount = 0;
  mDOMEventsJSON.Truncate();  // DOM 交互事件随任务结束清空。
  mDOMEvents.Clear();
  mAdShieldJSON.Truncate();  // 广告净化报告随任务结束清空。
  mAdShieldKills = 0;
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetActive(bool* aActive) {
  NS_ENSURE_ARG_POINTER(aActive);
  *aActive = mActive;
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetCapturedCount(uint32_t* aCount) {
  NS_ENSURE_ARG_POINTER(aCount);
  MutexAutoLock lock(mDataLock);
  *aCount = static_cast<uint32_t>(mRequests.Length());
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::ExportSnapshot(const nsACString& aOutputPath) {
  return WriteSnapshot(aOutputPath);
}

/* ---------- 行为拟人引擎参数（P1）---------- */

NS_IMETHODIMP BKCCollector::SetHumanizerInterval(uint32_t aMinMs,
                                                 uint32_t aMaxMs) {
  mHumanizer.SetIntervalRangeMs(aMinMs, aMaxMs);
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::SetHumanizerRateLimit(uint32_t aPerMinute) {
  mHumanizer.SetRateLimitPerMinute(aPerMinute);
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::SetHumanizerJitter(uint32_t aPercent) {
  mHumanizer.SetJitterPercent(aPercent);
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::SetVirtualListRowHeight(uint32_t aHeightPx) {
  mVirtualListRowHeightPx = aHeightPx;
  return NS_OK;
}

uint32_t BKCCollector::EstimateVirtualListItems() {
  MutexAutoLock lock(mDataLock);
  // 骨架算法：统计 JSON 类型响应的数量作为「潜在数据载荷」条数估计。
  // 完整的虚拟列表识别（占位高度/行高）需要 DOM actor 支持，见 README P1。
  uint32_t jsonPayloads = 0;
  for (const auto& rec : mRequests) {
    if (rec.mContentType.Contains("json")) {
      jsonPayloads++;
    }
  }
  return jsonPayloads;
}

NS_IMETHODIMP BKCCollector::ExpandVirtualLists(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  // L1 跳索引骨架：返回当前识别到的潜在数据载荷数。
  // 真正的 DOM 层虚拟列表展开由后续 JS actor 实现（架构文档 §6）。
  *aResult = EstimateVirtualListItems();
  return NS_OK;
}

/* -------------------------- L3 接口回放 -------------------------- */

// static
bool BKCCollector::DetectPagination(const nsCString& aURI,
                                    BKCPaginationEndpoint& aOut) {
  nsCOMPtr<nsIURI> uri;
  if (NS_FAILED(NS_NewURI(getter_AddRefs(uri), aURI)) || !uri) {
    return false;
  }
  nsCString query;
  if (NS_FAILED(uri->GetQuery(query)) || query.IsEmpty()) {
    return false;
  }

  nsCString value;
  // 1) page 类：step=1 递增。
  for (const char* name : kPageParams) {
    if (FindQueryParam(query, nsCString(name), value) && IsDigits(value)) {
      aOut.mParam = name;
      aOut.mStrategy = "increment";
      aOut.mStartValue = ParseUInt64(value);
      aOut.mStep = 1;
      aOut.mSourceURI = aURI;
      return true;
    }
  }
  // 2) offset 类：step 取 limit 参数（缺省 20）。
  for (const char* name : kOffsetParams) {
    if (FindQueryParam(query, nsCString(name), value) && IsDigits(value)) {
      nsCString limitVal;
      uint64_t step = 20;
      if (FindQueryParam(query, "limit"_ns, limitVal) && IsDigits(limitVal)) {
        step = ParseUInt64(limitVal);
      }
      aOut.mParam = name;
      aOut.mStrategy = "increment";
      aOut.mStartValue = ParseUInt64(value);
      aOut.mStep = step ? step : 20;
      aOut.mSourceURI = aURI;
      return true;
    }
  }
  // 3) cursor 类：值为数字时按 increment 递增；非数字 token 需站点返回
  //    下一页 cursor，内核无法凭空构造，暂不识别为可回放端点。
  for (const char* name : kCursorParams) {
    if (FindQueryParam(query, nsCString(name), value) && IsDigits(value)) {
      aOut.mParam = name;
      aOut.mStrategy = "increment";
      aOut.mStartValue = ParseUInt64(value);
      aOut.mStep = 1;
      aOut.mSourceURI = aURI;
      return true;
    }
  }
  return false;
}

void BKCCollector::CollectPaginationEndpoints(
    nsTArray<BKCPaginationEndpoint>& aOut) {
  MutexAutoLock lock(mDataLock);
  // 以 (host + path + param) 去重，避免同一接口重复回放。
  nsTArray<nsCString> seen;
  for (const auto& rec : mRequests) {
    // 只回放看起来像数据接口（JSON / 无扩展名 API 路径）的请求。
    bool looksLikeData =
        rec.mContentType.Contains("json") || rec.mURI.Contains("/api/") ||
        rec.mURI.Contains("json") || rec.mURI.Contains("list") ||
        rec.mURI.Contains("data");
    if (!looksLikeData) {
      continue;
    }
    BKCPaginationEndpoint ep;
    if (!DetectPagination(rec.mURI, ep)) {
      continue;
    }
    nsCOMPtr<nsIURI> uri;
    if (NS_FAILED(NS_NewURI(getter_AddRefs(uri), ep.mSourceURI)) || !uri) {
      continue;
    }
    nsCString path;
    (void)uri->GetFilePath(path);
    nsCString host;
    (void)uri->GetHost(host);
    nsCString key = host + path + ep.mParam;
    if (seen.Contains(key)) {
      continue;
    }
    seen.AppendElement(std::move(key));
    aOut.AppendElement(std::move(ep));
  }
}

nsresult BKCCollector::PerformReplayRequest(const nsCString& aURI,
                                            BKCReplayRecord& aOut) {
  aOut.mURI = aURI;
  aOut.mTimestampMs = PR_Now() / 1000;

  nsCOMPtr<nsIURI> uri;
  nsresult rv = NS_NewURI(getter_AddRefs(uri), aURI);
  NS_ENSURE_SUCCESS(rv, rv);

  // 用 systemPrincipal 主动发起，走浏览器原生网络栈：
  // 不注入页面脚本、不改 DOM、页面 JS 完全不可观测（架构 §2 红线）。
  nsCOMPtr<nsIChannel> channel;
  rv = NS_NewChannel(getter_AddRefs(channel), uri,
                     nsContentUtils::GetSystemPrincipal(),
                     nsILoadInfo::SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
                     nsIContentPolicy::TYPE_OTHER);
  NS_ENSURE_SUCCESS(rv, rv);

  nsCOMPtr<nsIInputStream> stream;
  rv = channel->Open(getter_AddRefs(stream));
  NS_ENSURE_SUCCESS(rv, rv);

  nsCString body;
  rv = NS_ReadInputStreamToString(stream, body, -1);
  NS_ENSURE_SUCCESS(rv, rv);

  nsCOMPtr<nsIHttpChannel> http = do_QueryInterface(channel);
  if (http) {
    (void)http->GetResponseStatus(&aOut.mStatus);
  }
  aOut.mBodyBytes = body.Length();
  // 样本截断到 512 字节，控制快照体积同时确认拿到真实数据。
  aOut.mBodySample = StringHead(body, 512);
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::ReplayPaginatedApis(uint32_t aMaxPages,
                                                uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  *aResult = 0;

  // 防止无限请求：硬上限与速率上限双重约束。
  const uint32_t kMaxPagesHardCap = 50;
  uint32_t maxPages = std::min(aMaxPages, kMaxPagesHardCap);

  nsTArray<BKCPaginationEndpoint> endpoints;
  CollectPaginationEndpoints(endpoints);

  // 回放期间置位 mReplaying，OnResponse 跳过这些主动请求，
  // 避免污染被动观察数据（保证「被动全量、主动单独记」的分离）。
  mReplaying = true;
  uint32_t completed = 0;
  for (const auto& ep : endpoints) {
    for (uint32_t i = 0; i < maxPages; ++i) {
      // 拟人化节流：每页请求前取一个带会话节奏 + jitter 的建议延迟。
      // 同步回放骨架用 PR_Sleep 落实节奏；生产环境应改为 nsITimer 异步调度。
      uint32_t delay = mHumanizer.NextDelayMs();
      PR_Sleep(PR_MillisecondsToInterval(delay));
      (void)mHumanizer.ShouldAllowRequest();  // 推进速率窗口与会话计数。

      uint64_t pageValue = ep.mStartValue + static_cast<uint64_t>(i) * ep.mStep;
      nsCString pageSpec = ReplaceQueryParamInURL(
          ep.mSourceURI, ep.mParam, UInt64ToString(pageValue));

      BKCReplayRecord rec;
      rec.mParam = ep.mParam;
      rec.mStrategy = ep.mStrategy;
      rec.mDelayMs = delay;
      if (NS_SUCCEEDED(PerformReplayRequest(pageSpec, rec))) {
        MutexAutoLock lock(mDataLock);
        mReplayRecords.AppendElement(std::move(rec));
        completed++;
      }
    }
  }
  mReplaying = false;
  *aResult = completed;
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetReplayedApiCount(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  MutexAutoLock lock(mDataLock);
  *aResult = static_cast<uint32_t>(mReplayRecords.Length());
  return NS_OK;
}

/* -------------------------- 行为路径图（P2，架构 §7）-------------------------- */

// static
nsCString BKCCollector::InitiatorTypeToString(uint32_t aContentPolicyType) {
  // 常量取自 dom/base/nsIContentPolicy.idl（ExtContentPolicyType）。
  switch (aContentPolicyType) {
    case 6:   return "navigation"_ns;    // TYPE_DOCUMENT
    case 7:   return "subdocument"_ns;   // TYPE_SUBDOCUMENT
    case 20:  return "fetch"_ns;         // TYPE_FETCH
    case 11:  return "xhr"_ns;           // TYPE_XMLHTTPREQUEST
    case 2:   return "script"_ns;        // TYPE_SCRIPT
    case 3:   return "image"_ns;         // TYPE_IMAGE
    case 4:   return "stylesheet"_ns;    // TYPE_STYLESHEET
    default:  return "other"_ns;
  }
}

void BKCCollector::BuildBehaviorGraph(nsTArray<BKCBehaviorNode>& aOut) {
  MutexAutoLock lock(mDataLock);

  // 收集所有请求的有序副本（filter 出静态资源，聚焦数据接口）。
  struct Candidate {
    const BKCRequestRecord* rec;
  };
  nsTArray<Candidate> candidates;
  for (const auto& rec : mRequests) {
    // 导航请求也要纳入：它作为行为锚点（但不挂为 api）。
    bool isNavigation = rec.mInitiatorType.Equals("navigation");
    // 数据接口 = fetch/xhr 类型，或内容类型为 json，或 URI 含 api/data/json。
    bool isDataApi =
        rec.mInitiatorType.Equals("fetch") ||
        rec.mInitiatorType.Equals("xhr") ||
        rec.mContentType.Contains("json") ||
        rec.mURI.Contains("/api/") || rec.mURI.Contains("json");
    bool isStaticAsset =
        rec.mInitiatorType.Equals("script") ||
        rec.mInitiatorType.Equals("image") ||
        rec.mInitiatorType.Equals("stylesheet");
    if ((isDataApi || isNavigation) && !isStaticAsset) {
      candidates.AppendElement(Candidate{&rec});
    }
  }

  // 聚合策略（P2 增强）：
  //  1) 对每个数据接口，优先在其前方 kBehaviorWindowMs 窗口内查找最近的
  //     真实 DOM 交互事件（click/submit/change/input），以其作为 trigger ——
  //     这是"用户做了什么 → 引发哪些接口"的精确因果，优于网络层推断。
  //  2) 无 DOM 事件时回退到原逻辑：顶层导航锚点 + 窗口聚合；无导航则以
  //     referrer 为触发源建 user-action 节点。
  //  3) 相邻接口归因到同一 DOM 事件时聚为同一节点，不重复开节点。
  nsTArray<BKCBehaviorNode> nodes;
  int64_t currentAnchorTime = 0;
  // 当前节点若由 DOM 事件建立，记录该事件时间戳用于合并相邻接口。
  int64_t currentDomEventTime = 0;

  auto newAnchor = [&](const nsCString& triggerURI,
                       const nsCString& triggerType, int64_t ts) {
    BKCBehaviorNode node;
    node.mTriggerURI = triggerURI;
    node.mTriggerType = triggerType;
    nodes.AppendElement(std::move(node));
    currentAnchorTime = ts;
    return ts;
  };

  // 查找 rec 前方窗口内最近的一个 DOM 事件（时间戳已对齐 epoch ms）。
  auto findDomEvent = [&](int64_t reqTime, BKCDOMEvent*& aFound) -> bool {
    if (!mDOMEventsEnabled || mDOMEvents.IsEmpty()) {
      return false;
    }
    const BKCDOMEvent* best = nullptr;
    for (const auto& ev : mDOMEvents) {
      // 事件必须发生在请求之前（允许 50ms 时钟误差），且在窗口内。
      int64_t delta = reqTime - ev.mTimestampMs;
      if (delta >= -50 && delta <= kBehaviorWindowMs) {
        if (!best || ev.mTimestampMs > best->mTimestampMs) {
          best = &ev;
        }
      }
    }
    if (best) {
      aFound = const_cast<BKCDOMEvent*>(best);
      return true;
    }
    return false;
  };

  for (const auto& cand : candidates) {
    const BKCRequestRecord& rec = *cand.rec;

    if (rec.mInitiatorType.Equals("navigation")) {
      // 文档导航：作为页面访问边界，开启新节点。
      currentDomEventTime = 0;
      newAnchor(rec.mURI, "navigation"_ns, rec.mTimestampMs);
      nodes.LastElement().mTriggerSource = "network-infer"_ns;
      continue;
    }

    // —— 优先用真实 DOM 事件归因 ——
    BKCDOMEvent* domEv = nullptr;
    if (findDomEvent(rec.mTimestampMs, domEv)) {
      // 若当前节点不是由同一 DOM 事件建立，则开新节点。
      if (currentDomEventTime != domEv->mTimestampMs) {
        nsCString desc = domEv->Describe();
        int64_t ts = newAnchor(desc, "dom-event"_ns, domEv->mTimestampMs);
        nodes.LastElement().mTriggerSource = "dom-event"_ns;
        nodes.LastElement().mTriggerElement = desc;
        currentDomEventTime = ts;
      }
    } else {
      // —— 回退：网络层推断 ——
      bool windowExpired =
          (currentAnchorTime == 0) ||
          (rec.mTimestampMs - currentAnchorTime > kBehaviorWindowMs);
      if (windowExpired) {
        nsCString trigger = rec.mReferrer.IsEmpty() ? rec.mHost : rec.mReferrer;
        newAnchor(trigger, "user-action"_ns, rec.mTimestampMs);
        nodes.LastElement().mTriggerSource = "network-infer"_ns;
        currentDomEventTime = 0;
      }
    }

    // 把当前接口挂到最近的行为节点。
    if (!nodes.IsEmpty()) {
      BKCBehaviorNode& node = nodes.LastElement();
      node.mApis.AppendElement(rec.mURI);
      node.mApisCount = node.mApis.Length();
      // 数据流标注：接口 → 推断的数据类型。
      nsCString dataFlow = rec.mURI;
      dataFlow.AppendLiteral(" -> ");
      dataFlow.Append(rec.mContentType.IsEmpty() ? "data"_ns : rec.mContentType);
      node.mDataFlow.AppendElement(std::move(dataFlow));
    }
  }

  aOut = std::move(nodes);
}

NS_IMETHODIMP BKCCollector::BuildBehaviorGraph(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  nsTArray<BKCBehaviorNode> nodes;
  BuildBehaviorGraph(nodes);
  MutexAutoLock lock(mDataLock);
  mBehaviorNodes = std::move(nodes);
  *aResult = static_cast<uint32_t>(mBehaviorNodes.Length());
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetBehaviorGraphCount(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  MutexAutoLock lock(mDataLock);
  *aResult = static_cast<uint32_t>(mBehaviorNodes.Length());
  return NS_OK;
}

/* -------------------------- DOM 虚拟列表展开（P2，架构 §6）-------------------------- */

NS_IMETHODIMP BKCCollector::IngestVirtualListDOM(const nsACString& aResultJSON) {
  MutexAutoLock lock(mDataLock);
  mVirtualListDOMJSON = aResultJSON;
  // 粗略统计列表数量：数 "containerTag" 键出现次数（每个 list 一项）。
  uint32_t count = 0;
  const nsCString& s = mVirtualListDOMJSON;
  int32_t offset = 0;
  while ((offset = s.Find("containerTag", offset)) >= 0) {
    count++;
    offset += 12;
  }
  mDomVirtualListCount = count;
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetDomVirtualListCount(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  MutexAutoLock lock(mDataLock);
  *aResult = mDomVirtualListCount;
  return NS_OK;
}

/* ---------- 行为图增强：DOM 交互事件（P2，架构 §7）---------- */

void BKCCollector::ParseDOMEvents(const nsACString& aJSON) {
  mDOMEvents.Clear();
  // 每个事件对象以 {"type": 开头，到下一个 } 结束。逐个提取字段。
  nsCString s(aJSON);
  int32_t pos = 0;
  while (true) {
    int32_t at = s.Find("\"type\"", pos);
    if (at < 0) {
      break;
    }
    int32_t open = s.RFindChar('{', at);
    int32_t close = s.FindChar('}', at);
    if (open < 0 || close < 0 || close <= open) {
      break;
    }
    nsCString obj;
    obj.Assign(Substring(s, open, close - open + 1));

    BKCDOMEvent ev;
    ExtractJSONString(obj, "type", ev.mType);
    int64_t ts = 0;
    if (ExtractJSONInt(obj, "timestampMs", ts)) {
      ev.mTimestampMs = ts;
    }
    ExtractJSONString(obj, "tag", ev.mTag);
    ExtractJSONString(obj, "id", ev.mId);
    ExtractJSONString(obj, "label", ev.mLabel);
    int64_t cnt = 1;
    if (ExtractJSONInt(obj, "count", cnt) && cnt > 0) {
      ev.mCount = static_cast<uint32_t>(cnt);
    }
    if (!ev.mType.IsEmpty()) {
      mDOMEvents.AppendElement(std::move(ev));
    }
    pos = close + 1;
  }
  // 按时间排序，供行为图的时序窗口归因使用。
  std::sort(mDOMEvents.begin(), mDOMEvents.end(),
            [](const BKCDOMEvent& a, const BKCDOMEvent& b) {
              return a.mTimestampMs < b.mTimestampMs;
            });
}

NS_IMETHODIMP BKCCollector::IngestDOMEvents(const nsACString& aEventsJSON) {
  MutexAutoLock lock(mDataLock);
  mDOMEventsJSON = aEventsJSON;
  // 读取 pref 门控：默认 true，可单独关闭 DOM 事件归因。
  mDOMEventsEnabled = mozilla::Preferences::GetBool(
      "bkc.collector.dom.events", true);
  ParseDOMEvents(aEventsJSON);
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetDomEventCount(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  MutexAutoLock lock(mDataLock);
  *aResult = static_cast<uint32_t>(mDOMEvents.Length());
  return NS_OK;
}

/* ------------------ 原始直链还原（v7，架构 §5.4）------------------ */

void BKCCollector::ParseDirectLinks(const nsACString& aJSON) {
  mDirectLinks.Clear();
  nsCString s(aJSON);
  int32_t pos = 0;
  // 每个直链对象以 {"title" 或 {"directUrl" 开头，到下一个 } 结束。
  while (true) {
    int32_t at = s.Find("\"directUrl\"", pos);
    if (at < 0) {
      break;
    }
    int32_t open = s.RFindChar('{', at);
    int32_t close = s.FindChar('}', at);
    if (open < 0 || close < 0 || close <= open) {
      break;
    }
    nsCString obj;
    obj.Assign(Substring(s, open, close - open + 1));

    BKCDirectLink link;
    ExtractJSONString(obj, "title", link.mTitle);
    ExtractJSONString(obj, "directUrl", link.mDirectUrl);
    ExtractJSONString(obj, "sourceUrl", link.mSourceUrl);
    ExtractJSONString(obj, "host", link.mHost);
    ExtractJSONString(obj, "method", link.mMethod);
    int64_t num = 0;
    if (ExtractJSONInt(obj, "rank", num) && num > 0) {
      link.mRank = static_cast<uint32_t>(num);
    }
    if (ExtractJSONInt(obj, "status", num) && num >= 0) {
      link.mStatus = static_cast<uint32_t>(num);
    }
    // 直链缺失时回退到 sourceUrl（仍是可点击链接，但诚实标注 method）。
    if (link.mDirectUrl.IsEmpty() && !link.mSourceUrl.IsEmpty()) {
      link.mDirectUrl = link.mSourceUrl;
      link.mMethod = "source-fallback"_ns;
    }
    if (!link.mDirectUrl.IsEmpty()) {
      mDirectLinks.AppendElement(std::move(link));
    }
    pos = close + 1;
  }
}

NS_IMETHODIMP BKCCollector::IngestDirectLinks(const nsACString& aLinksJSON) {
  MutexAutoLock lock(mDataLock);
  mDirectLinksJSON = aLinksJSON;
  ParseDirectLinks(aLinksJSON);
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetDirectLinkCount(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  MutexAutoLock lock(mDataLock);
  *aResult = static_cast<uint32_t>(mDirectLinks.Length());
  return NS_OK;
}

// v8 广告净化：接收扫描报告并统计 kill 判定数（架构 §5.6）。
NS_IMETHODIMP BKCCollector::IngestAdShield(const nsACString& aReportJSON) {
  MutexAutoLock lock(mDataLock);
  mAdShieldJSON = aReportJSON;
  mAdShieldKills = 0;
  // 统计 "verdict":"kill" 出现次数（轻量字符串扫描，不引入 JSON 解析器）。
  const char needle[] = "\"verdict\":\"kill\"";
  const size_t nlen = strlen(needle);
  const char* p = mAdShieldJSON.BeginReading();
  const char* end = mAdShieldJSON.EndReading();
  while (p + nlen <= end) {
    const char* hit =
        static_cast<const char*>(memchr(p, needle[0], static_cast<size_t>(end - p)));
    if (!hit || hit + nlen > end) {
      break;
    }
    if (strncmp(hit, needle, nlen) == 0) {
      mAdShieldKills++;
      p = hit + nlen;
    } else {
      p = hit + 1;
    }
  }
  return NS_OK;
}

NS_IMETHODIMP BKCCollector::GetAdShieldKillCount(uint32_t* aResult) {
  NS_ENSURE_ARG_POINTER(aResult);
  MutexAutoLock lock(mDataLock);
  *aResult = mAdShieldKills;
  return NS_OK;
}

// 从 HTML body 中提取 JS / meta 跳转目标（中转页常返回 200 + 脚本跳转）。
// 仅做字符串匹配，命中第一个 http(s) 目标即返回；不做脚本执行。
nsCString ExtractJSRedirectTarget(const nsCString& aBody) {
  // 常见模式：window.location.href="..."; location.replace("...")
  //           location.href='...'; window.location='...'
  //           <meta http-equiv="refresh" content="0;url=...">
  static const char* patterns[] = {
      "location.href=\"", "location.href='", "location.replace(\"",
      "location.replace('", "window.location=\"", "window.location='",
      "location=\"", "location='", "url=", "URL=",
  };
  for (const char* p : patterns) {
    int32_t at = aBody.Find(p);
    if (at >= 0) {
      int32_t vs = at + static_cast<int32_t>(strlen(p));
      char quote = 0;
      if (vs < static_cast<int32_t>(aBody.Length())) {
        char c = aBody.CharAt(vs);
        if (c == '"' || c == '\'') {
          quote = c;
          vs++;
        }
      }
      int32_t end = vs;
      while (end < static_cast<int32_t>(aBody.Length())) {
        char c = aBody.CharAt(end);
        if ((quote && c == quote) || (!quote && (c == '"' || c == '\'' || c == '>'))) {
          break;
        }
        end++;
      }
      nsCString cand;
      cand.Assign(Substring(aBody, vs, end - vs));
      if (StringBeginsWith(cand, "http://"_ns) ||
          StringBeginsWith(cand, "https://"_ns)) {
        return cand;
      }
    }
  }
  return nsCString();
}

NS_IMETHODIMP BKCCollector::ResolveRedirects(const nsACString& aURLsJSON,
                                              nsACString& aResult) {
  // 内核网络栈重定向跟随兜底：用 systemPrincipal 原生请求，让 Gecko 自动
  // 跟随 3xx，取最终 URI。全程页面不可观测（架构 §2 红线）。
  // 输入是 URL 字符串 JSON 数组；用轻量解析提取每个 "..." 值。
  nsTArray<nsCString> urls;
  nsCString s(aURLsJSON);
  int32_t pos = 0;
  while (true) {
    int32_t q1 = s.FindChar('"', pos);
    if (q1 < 0) {
      break;
    }
    int32_t q2 = s.FindChar('"', q1 + 1);
    if (q2 < 0) {
      break;
    }
    nsCString u;
    u.Assign(Substring(s, q1 + 1, q2 - q1 - 1));
    if (u.Length() > 8 &&
        (StringBeginsWith(u, "http://"_ns) ||
         StringBeginsWith(u, "https://"_ns))) {
      urls.AppendElement(std::move(u));
    }
    pos = q2 + 1;
  }

  // 防止无限请求：每条链接最多 50 跳，最多处理 50 条。
  const uint32_t kMaxResolve = 50;
  const uint32_t kMaxHops = 10;
  uint32_t n = std::min<uint32_t>(urls.Length(), kMaxResolve);

  nsCString out;
  out.AppendLiteral("{\"resolved\":[");
  bool wasResolving = mReplaying;
  mReplaying = true;  // 主动请求不进入被动观察数组。

  for (uint32_t i = 0; i < n; ++i) {
    uint32_t status = 0;
    uint32_t hops = 0;
    nsCString current(urls[i]);
    nsCString finalUrl(urls[i]);

    // 手动多跳跟随：Gecko 的同步 channel->Open() 不自动跟随 3xx，
    // 于是读 Location / JS 跳转目标，逐跳重新发起 systemPrincipal 请求。
    nsTArray<nsCString> visited;  // 防环。
    for (uint32_t hop = 0; hop < kMaxHops; ++hop) {
      if (visited.Contains(current)) {
        break;  // 检测到环，停止并保留当前 URI。
      }
      visited.AppendElement(current);

      nsCOMPtr<nsIURI> uri;
      if (NS_FAILED(NS_NewURI(getter_AddRefs(uri), current))) {
        break;
      }
      nsCOMPtr<nsIChannel> channel;
      nsresult rv = NS_NewChannel(
          getter_AddRefs(channel), uri, nsContentUtils::GetSystemPrincipal(),
          nsILoadInfo::SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
          nsIContentPolicy::TYPE_OTHER);
      if (NS_FAILED(rv)) {
        break;
      }
      nsCOMPtr<nsIHttpChannel> http = do_QueryInterface(channel);
      nsCOMPtr<nsIInputStream> stream;
      rv = channel->Open(getter_AddRefs(stream));
      if (NS_FAILED(rv)) {
        // 请求失败：保留当前 URI，不把它当成中转链接继续。
        finalUrl = current;
        break;
      }
      if (http) {
        (void)http->GetResponseStatus(&status);
      }
      // 当前跳的规范 URI 作为候选直链。
      nsCOMPtr<nsIURI> thisURI;
      if (NS_SUCCEEDED(channel->GetURI(getter_AddRefs(thisURI))) && thisURI) {
        nsCString spec;
        (void)thisURI->GetSpec(spec);
        if (!spec.IsEmpty()) {
          finalUrl = spec;
        }
      }

      nsCString next;
      bool moved = false;
      if (http && status >= 300 && status < 400) {
        nsCString loc;
        if (NS_SUCCEEDED(http->GetResponseHeader("Location"_ns, loc)) &&
            !loc.IsEmpty()) {
          next = loc;
          moved = true;
        }
      }
      // 200 但内容是 JS/meta 跳转页：读 body 提取目标。
      if (!moved && stream) {
        nsCString body;
        if (NS_SUCCEEDED(NS_ReadInputStreamToString(stream, body, 8192))) {
          nsCString target = ExtractJSRedirectTarget(body);
          if (!target.IsEmpty()) {
            next = target;
            moved = true;
          }
        }
      }
      if (stream) {
        (void)stream->Close();
      }

      if (!moved || next.IsEmpty()) {
        break;  // 到达落地页。
      }

      // 解析下一跳（相对 Location 以当前 URI 为 base）。
      nsCOMPtr<nsIURI> nextURI;
      nsresult nrv =
          NS_NewURI(getter_AddRefs(nextURI), next, nullptr, uri);
      if (NS_FAILED(nrv) || !nextURI) {
        break;
      }
      nsCString nextSpec;
      (void)nextURI->GetSpec(nextSpec);
      if (nextSpec.Equals(current)) {
        break;
      }
      current = nextSpec;
      hops++;
    }

    if (i > 0) {
      out.Append(',');
    }
    out.AppendLiteral("{\"inputUrl\":\"");
    out.Append(EscapeJSON(urls[i]));
    out.AppendLiteral("\",\"directUrl\":\"");
    out.Append(EscapeJSON(finalUrl));
    out.AppendLiteral("\",\"status\":");
    out.AppendInt(static_cast<int64_t>(status));
    out.AppendLiteral(",\"hops\":");
    out.AppendInt(static_cast<int64_t>(hops));
    out.AppendLiteral("}");
  }
  mReplaying = wasResolving;
  out.AppendLiteral("]}");
  aResult = out;
  return NS_OK;
}

/* 观察者管理 */

nsresult BKCCollector::StartObserving() {
  if (mObserving) {
    return NS_OK;
  }
  nsCOMPtr<nsIObserverService> obs = services::GetObserverService();
  NS_ENSURE_TRUE(obs, NS_ERROR_FAILURE);
  nsresult rv = obs->AddObserver(this, "http-on-examine-response", false);
  NS_ENSURE_SUCCESS(rv, rv);
  mObserving = true;
  return NS_OK;
}

nsresult BKCCollector::StopObserving() {
  if (!mObserving) {
    return NS_OK;
  }
  nsCOMPtr<nsIObserverService> obs = services::GetObserverService();
  if (obs) {
    obs->RemoveObserver(this, "http-on-examine-response");
  }
  mObserving = false;
  return NS_OK;
}

/* nsIObserver */

NS_IMETHODIMP BKCCollector::Observe(nsISupports* aSubject, const char* aTopic,
                                    const char16_t* aData) {
  if (!mActive) {
    return NS_OK;
  }

  if (strcmp(aTopic, "http-on-examine-response") == 0) {
    nsCOMPtr<nsIHttpChannel> channel = do_QueryInterface(aSubject);
    if (channel) {
      OnResponse(channel);
    }
  }
  // profile-after-change 通知为 category 激活占位，无需处理。
  return NS_OK;
}

void BKCCollector::OnResponse(nsIHttpChannel* aChannel) {
  // L3 回放期间的请求单独记入 mReplayRecords，不污染被动观察数据。
  if (mReplaying) {
    return;
  }

  // P0 被动观察：全量采集，不做采样节流——被动读取本身零外部特征，
  // 节流只用于 L3 主动回放（见 BKCHumanizer），不能过滤真实浏览产生的请求。
  // 同时记录拟人化调度器的下一次建议延迟，供 L3 复用。
  (void)mHumanizer.NextDelayMs();

  BKCRequestRecord rec;
  rec.mTimestampMs = PR_Now() / 1000;

  nsCOMPtr<nsIURI> uri;
  if (NS_SUCCEEDED(aChannel->GetURI(getter_AddRefs(uri))) && uri) {
    (void)uri->GetSpec(rec.mURI);
    (void)uri->GetHost(rec.mHost);
  }
  (void)aChannel->GetRequestMethod(rec.mMethod);
  (void)aChannel->GetResponseStatus(&rec.mStatus);
  (void)aChannel->GetContentType(rec.mContentType);

  // P2 行为归因线索：从 LoadInfo / referrerInfo 读，走浏览器自身数据通路。
  nsCOMPtr<nsILoadInfo> loadInfo = aChannel->LoadInfo();
  if (loadInfo) {
    uint32_t policyType = static_cast<uint32_t>(
        loadInfo->GetExternalContentPolicyType());
    rec.mInitiatorType = InitiatorTypeToString(policyType);
    rec.mTopLevel = loadInfo->GetIsTopLevelLoad();
  }
  // referrer 是行为归因的关键线索：接口请求由哪个页面发起。
  nsCOMPtr<nsIReferrerInfo> refInfo = aChannel->GetReferrerInfo();
  if (refInfo) {
    nsCOMPtr<nsIURI> refURI = refInfo->GetOriginalReferrer();
    if (refURI) {
      (void)refURI->GetSpec(rec.mReferrer);
    }
  }

  // 过滤掉过长的 URL，控制快照体积（数据类接口通常很短）。
  if (rec.mURI.Length() > 4096) {
    rec.mURI.Truncate(4096);
  }

  MutexAutoLock lock(mDataLock);
  mRequests.AppendElement(std::move(rec));
}

/* 快照导出 */

nsCString BKCCollector::EscapeJSON(const nsACString& aStr) {
  nsCString out;
  out.SetCapacity(aStr.Length() + 8);
  for (uint32_t i = 0; i < aStr.Length(); ++i) {
    char c = aStr.CharAt(i);
    switch (c) {
      case '"':
        out.AppendLiteral("\\\"");
        break;
      case '\\':
        out.AppendLiteral("\\\\");
        break;
      case '\n':
        out.AppendLiteral("\\n");
        break;
      case '\r':
        out.AppendLiteral("\\r");
        break;
      case '\t':
        out.AppendLiteral("\\t");
        break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          out.AppendLiteral("\\u00");
          static const char hex[] = "0123456789abcdef";
          out.Append(hex[(c >> 4) & 0xF]);
          out.Append(hex[c & 0xF]);
        } else {
          out.Append(c);
        }
    }
  }
  return out;
}

nsCString BKCCollector::SerializeSnapshotJSON() {
  MutexAutoLock lock(mDataLock);

  nsCString json;
  json.AppendLiteral("{\n");
  json.AppendLiteral("  \"schema\": \"bkc-snapshot-v8\",\n");
  json.AppendLiteral("  \"brand\": \"BKC (Browser Kernel Core)\",\n");
  json.AppendLiteral("  \"capturedAtMs\": ");
  json.AppendInt(PR_Now() / 1000);
  json.AppendLiteral(",\n");
  // v2 新增：拟人化引擎配置（可复现采集节奏）。
  json.AppendLiteral("  \"humanization\": {\n");
  json.AppendLiteral("    \"intervalMinMs\": ");
  json.AppendInt(static_cast<int64_t>(mHumanizer.IntervalMinMs()));
  json.AppendLiteral(",\n    \"rateLimitPerMinute\": ");
  json.AppendInt(static_cast<int64_t>(mHumanizer.RateLimitPerMinute()));
  json.AppendLiteral(",\n    \"jitterPercent\": ");
  json.AppendInt(static_cast<int64_t>(mHumanizer.JitterPercent()));
  json.AppendLiteral("\n  },\n");
  // v2 新增：数据化展开信息（骨架阶段为估计值）。
  uint32_t jsonPayloads = 0;
  for (const auto& rec : mRequests) {
    if (rec.mContentType.Contains("json")) {
      jsonPayloads++;
    }
  }
  json.AppendLiteral("  \"virtualList\": {\n");
  json.AppendLiteral("    \"rowHeightPx\": ");
  json.AppendInt(static_cast<int64_t>(mVirtualListRowHeightPx));
  json.AppendLiteral(",\n    \"estimatedItems\": ");
  json.AppendInt(static_cast<int64_t>(jsonPayloads));
  json.AppendLiteral("\n  },\n");
  json.AppendLiteral("  \"requestCount\": ");
  json.AppendInt(static_cast<int64_t>(mRequests.Length()));
  json.AppendLiteral(",\n");
  json.AppendLiteral("  \"requests\": [\n");

  for (size_t i = 0; i < mRequests.Length(); ++i) {
    const BKCRequestRecord& r = mRequests[i];
    json.AppendLiteral("    {\n");
    json.AppendLiteral("      \"method\": \"");
    json.Append(EscapeJSON(r.mMethod));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"uri\": \"");
    json.Append(EscapeJSON(r.mURI));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"host\": \"");
    json.Append(EscapeJSON(r.mHost));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"status\": ");
    json.AppendInt(r.mStatus);
    json.AppendLiteral(",\n");
    json.AppendLiteral("      \"contentType\": \"");
    json.Append(EscapeJSON(r.mContentType));
    json.AppendLiteral("\",\n");
    // v4 新增：行为归因线索。
    json.AppendLiteral("      \"initiatorType\": \"");
    json.Append(EscapeJSON(r.mInitiatorType));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"referrer\": \"");
    json.Append(EscapeJSON(r.mReferrer));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"topLevel\": ");
    if (r.mTopLevel) {
      json.AppendLiteral("true");
    } else {
      json.AppendLiteral("false");
    }
    json.AppendLiteral(",\n");
    json.AppendLiteral("      \"timestampMs\": ");
    json.AppendInt(r.mTimestampMs);
    json.AppendLiteral("\n    }");
    if (i + 1 < mRequests.Length()) {
      json.Append(',');
    }
    json.Append('\n');
  }
  json.AppendLiteral("  ],\n");

  // v3 新增：api_inventory —— L3 主动回放拿到的接口原始数据清单（架构 §7）。
  json.AppendLiteral("  \"apiInventory\": {\n");
  json.AppendLiteral("    \"replayCount\": ");
  json.AppendInt(static_cast<int64_t>(mReplayRecords.Length()));
  json.AppendLiteral(",\n    \"endpoints\": [\n");
  for (size_t i = 0; i < mReplayRecords.Length(); ++i) {
    const BKCReplayRecord& r = mReplayRecords[i];
    json.AppendLiteral("      {\n");
    json.AppendLiteral("        \"uri\": \"");
    json.Append(EscapeJSON(r.mURI));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("        \"param\": \"");
    json.Append(EscapeJSON(r.mParam));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("        \"strategy\": \"");
    json.Append(EscapeJSON(r.mStrategy));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("        \"status\": ");
    json.AppendInt(r.mStatus);
    json.AppendLiteral(",\n        \"bodyBytes\": ");
    json.AppendInt(static_cast<int64_t>(r.mBodyBytes));
    json.AppendLiteral(",\n        \"delayMs\": ");
    json.AppendInt(static_cast<int64_t>(r.mDelayMs));
    json.AppendLiteral(",\n        \"bodySample\": \"");
    json.Append(EscapeJSON(r.mBodySample));
    json.AppendLiteral("\",\n        \"timestampMs\": ");
    json.AppendInt(r.mTimestampMs);
    json.AppendLiteral("\n      }");
    if (i + 1 < mReplayRecords.Length()) {
      json.Append(',');
    }
    json.Append('\n');
  }
  json.AppendLiteral("    ]\n");
  json.AppendLiteral("  },\n");

  // v4 新增：behavior_graph —— 「触发源 → 接口序列」因果图（架构 §7）。
  json.AppendLiteral("  \"behaviorGraph\": [\n");
  for (size_t i = 0; i < mBehaviorNodes.Length(); ++i) {
    const BKCBehaviorNode& node = mBehaviorNodes[i];
    json.AppendLiteral("    {\n");
    json.AppendLiteral("      \"trigger\": \"");
    json.Append(EscapeJSON(node.mTriggerURI));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"triggerType\": \"");
    json.Append(EscapeJSON(node.mTriggerType));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"triggerSource\": \"");
    json.Append(EscapeJSON(node.mTriggerSource));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"triggerElement\": \"");
    json.Append(EscapeJSON(node.mTriggerElement));
    json.AppendLiteral("\",\n");
    json.AppendLiteral("      \"timestampMs\": ");
    json.AppendInt(node.mTimestampMs);
    json.AppendLiteral(",\n");
    json.AppendLiteral("      \"apisCount\": ");
    json.AppendInt(static_cast<int64_t>(node.mApisCount));
    json.AppendLiteral(",\n");
    json.AppendLiteral("      \"apis\": [\n");
    for (size_t j = 0; j < node.mApis.Length(); ++j) {
      json.AppendLiteral("        \"");
      json.Append(EscapeJSON(node.mApis[j]));
      json.AppendLiteral("\"");
      if (j + 1 < node.mApis.Length()) {
        json.Append(',');
      }
      json.Append('\n');
    }
    json.AppendLiteral("      ],\n");
    json.AppendLiteral("      \"dataFlow\": [\n");
    for (size_t j = 0; j < node.mDataFlow.Length(); ++j) {
      json.AppendLiteral("        \"");
      json.Append(EscapeJSON(node.mDataFlow[j]));
      json.AppendLiteral("\"");
      if (j + 1 < node.mDataFlow.Length()) {
        json.Append(',');
      }
      json.Append('\n');
    }
    json.AppendLiteral("      ]\n");
    json.AppendLiteral("    }");
    if (i + 1 < mBehaviorNodes.Length()) {
      json.Append(',');
    }
    json.Append('\n');
  }
  json.AppendLiteral("  ],\n");

  // v5 新增：virtualListDOM —— content 进程 JSActor 采集的虚拟列表展开结果。
  // 原始 JSON 由 JS 桥接层保证合法，直接嵌入（含 lists: [{containerTag,
  // rowHeight, estimatedItems, visited, collectedCount, items:[...]}]）。
  json.AppendLiteral("  \"virtualListDOM\": ");
  if (mVirtualListDOMJSON.IsEmpty()) {
    json.AppendLiteral("null,\n");
  } else {
    json.Append(mVirtualListDOMJSON);
    json.AppendLiteral(",\n");
  }

  // v6 新增：domEvents —— content 进程 JSActor 采集的真实 DOM 交互事件。
  // 原始 JSON 由 JS 桥接层保证合法，直接嵌入。只含交互骨架元数据，
  // 不含输入值内容（隐私红线，架构 §8.4）。
  json.AppendLiteral("  \"domEvents\": ");
  if (mDOMEventsJSON.IsEmpty()) {
    json.AppendLiteral("null,\n");
  } else {
    json.Append(mDOMEventsJSON);
    json.AppendLiteral(",\n");
  }

  // v7 新增：directLinks —— 原始落地直链（架构 §5.4）。
  // 优先由 content DOM actor 从搜索结果属性提取（零请求、不可观测），
  // 亦可由 resolveRedirects 内核网络栈跟随重定向兜底还原。
  json.AppendLiteral("  \"directLinks\": {\n");
  json.AppendLiteral("    \"count\": ");
  json.AppendInt(static_cast<int64_t>(mDirectLinks.Length()));
  json.AppendLiteral(",\n    \"links\": [\n");
  for (size_t i = 0; i < mDirectLinks.Length(); ++i) {
    const BKCDirectLink& l = mDirectLinks[i];
    json.AppendLiteral("      {\n");
    json.AppendLiteral("        \"rank\": ");
    json.AppendInt(static_cast<int64_t>(l.mRank));
    json.AppendLiteral(",\n        \"title\": \"");
    json.Append(EscapeJSON(l.mTitle));
    json.AppendLiteral("\",\n        \"directUrl\": \"");
    json.Append(EscapeJSON(l.mDirectUrl));
    json.AppendLiteral("\",\n        \"sourceUrl\": \"");
    json.Append(EscapeJSON(l.mSourceUrl));
    json.AppendLiteral("\",\n        \"host\": \"");
    json.Append(EscapeJSON(l.mHost));
    json.AppendLiteral("\",\n        \"method\": \"");
    json.Append(EscapeJSON(l.mMethod));
    json.AppendLiteral("\",\n        \"status\": ");
    json.AppendInt(static_cast<int64_t>(l.mStatus));
    json.AppendLiteral("\n      }");
    if (i + 1 < mDirectLinks.Length()) {
      json.Append(',');
    }
    json.Append('\n');
  }
  json.AppendLiteral("    ]\n");
  json.AppendLiteral("  },\n");

  // v8 新增：ads —— 广告净化扫描报告（架构 §5.6）。
  // 语境错位判定（成人/赌博内容信号 + 非此类宿主 + 插桩结构），词库本地
  // 运行不上传；浏览模式 kill 即隐藏，采集模式旁路打标。
  json.AppendLiteral("  \"ads\": {\n");
  json.AppendLiteral("    \"killCount\": ");
  json.AppendInt(static_cast<int64_t>(mAdShieldKills));
  json.AppendLiteral(",\n    \"report\": ");
  if (mAdShieldJSON.IsEmpty()) {
    json.AppendLiteral("null\n");
  } else {
    json.Append(mAdShieldJSON);
    json.Append('\n');
  }
  json.AppendLiteral("  }\n");
  json.AppendLiteral("}\n");
  return json;
}

nsresult BKCCollector::GetDefaultOutputPath(nsACString& aOutPath) {
  // 使用 profile 目录作为默认落点。
  nsCOMPtr<nsIFile> profDir;
  nsresult rv = NS_GetSpecialDirectory(NS_APP_USER_PROFILE_50_DIR,
                                       getter_AddRefs(profDir));
  NS_ENSURE_SUCCESS(rv, rv);
  rv = profDir->AppendNative("bkc-snapshot.json"_ns);
  NS_ENSURE_SUCCESS(rv, rv);
  return profDir->GetNativePath(aOutPath);
}

nsresult BKCCollector::WriteSnapshot(const nsACString& aOutputPath) {
  nsCString path(aOutputPath);
  if (path.IsEmpty()) {
    nsresult rv = GetDefaultOutputPath(path);
    NS_ENSURE_SUCCESS(rv, rv);
  }

  nsCOMPtr<nsIFile> file;
  nsresult rv = NS_NewNativeLocalFile(path, getter_AddRefs(file));
  NS_ENSURE_SUCCESS(rv, rv);

  nsCOMPtr<nsIOutputStream> stream;
  rv = NS_NewLocalFileOutputStream(getter_AddRefs(stream), file,
                                   PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE,
                                   0644);
  NS_ENSURE_SUCCESS(rv, rv);

  nsCString json = SerializeSnapshotJSON();
  uint32_t written = 0;
  rv = stream->Write(json.get(), json.Length(), &written);
  NS_ENSURE_SUCCESS(rv, rv);
  return stream->Close();
}

}  // namespace mozilla

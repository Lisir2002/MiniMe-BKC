# event-stats.sh — guest 侧事件脉冲统计判定器（音频通道 C，设计稿 §5）
# 输入：/dev/shm/bkc-events（宿主经 kwshm 写入：元数据区 4096B + 16B 定长记录）
#       记录布局（小端）：0..1 sampleId u16 | 2..3 gain i16 | 4..5 pan i16 |
#                        6..13 ts u64(ms) | 14 priority u8 | 15 pad
#       argv: $1=windowMs $2=concurrencyBudget
# 输出：单行 JSON（eventRate/peakConcurrent/loudnessSum/priorityHistogram——
#       并发预算决策依据；公式真源 = BKCSandboxAudio.computeEventStats。
#       guest 只做判定，不实际限流——触发调度/混音归 WebAudio）
# 退出码：0=完成 3=布局/数据不完整
WINMS=${1:?}; BUDGET=${2:?}
F=/dev/shm/bkc-events
if ! [ -r "$F" ]; then
  printf '{"ok":false,"error":"shm not readable"}\n'
  exit 3
fi
# 元数据区 offset 24 = retained（u32 LE）——交叉校验文件布局
RET=$(dd if="$F" bs=1 skip=24 count=4 2>/dev/null | od -An -tu4 | tr -d " ")
case "$RET" in ""|*[!0-9]*) printf '{"ok":false,"error":"bad metadata"}\n'; exit 3;; esac
EXPECT=$(( 4096 + RET * 16 ))
N=$(wc -c < "$F")
if [ "$N" != "$EXPECT" ]; then
  printf '{"ok":false,"error":"size mismatch","got":%s,"expect":%s}\n' "$N" "$EXPECT"
  exit 3
fi
tail -c +4097 "$F" | od -An -v -tu1 | awk -v winms="$WINMS" -v budget="$BUDGET" '
{
  for (i = 1; i <= NF; i++) b[n++] = $i + 0
}
END {
  if (n % 16 != 0) {
    printf("{\"ok\":false,\"error\":\"record misaligned\",\"got\":%d}\n", n)
    exit 3
  }
  e = n / 16
  minTs = -1; maxTs = -1; loud = 0
  for (r = 0; r < e; r++) {
    o = r * 16
    gain = b[o+2] + b[o+3] * 256
    if (gain >= 32768) gain -= 65536
    ts = 0
    pw = 1
    for (k = 0; k < 8; k++) { ts += b[o+6+k] * pw; pw *= 256 }
    if (minTs < 0 || ts < minTs) minTs = ts
    if (maxTs < 0 || ts > maxTs) maxTs = ts
    ga = gain < 0 ? -gain : gain
    loud += ga
    bk = int(ts / winms)
    bucket[bk]++
    if (bucket[bk] > peak) peak = bucket[bk]
    pri[b[o+14]]++
  }
  span = maxTs - minTs
  rate = (span > 0) ? e / (span / 1000) : e
  hist = ""
  sep = ""
  for (p = 0; p <= 255; p++) {
    if (pri[p] > 0) {
      hist = hist sep "\"p" p "\":" pri[p]
      sep = ","
    }
  }
  printf("{\"ok\":true,\"events\":%d,\"windowMs\":%d,\"budget\":%d,\"spanMs\":%d,\"eventRate\":%.3f,\"peakConcurrent\":%d,\"loudnessSum\":%d,\"priorityHistogram\":{%s}}\n", e, winms, budget, span, rate, peak, loud, hist)
}'

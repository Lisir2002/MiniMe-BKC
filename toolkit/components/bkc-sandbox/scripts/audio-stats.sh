# audio-stats.sh — guest 侧连续流 PCM 统计判定器（音频通道 A，设计稿 §3）
# 输入：/dev/shm/bkc-audio（宿主经 kwshm 写入：元数据区 4096B + 数据区）
#       argv: $1=sampleRate $2=channels $3=frameSamples $4=retained $5=windowFrames
# 输出：单行 JSON（rms/peak/zeroCrossRate/silenceRatio/dcOffset——响度统计、
#       VAD 雏形、直流偏置检测；公式真源 = BKCSandboxAudio.recomputePcmStats）
# 退出码：0=完成 3=布局/数据不完整
SR=${1:?}; CH=${2:?}; FS=${3:?}; RET=${4:?}; WIN=${5:?}
F=/dev/shm/bkc-audio
UNIT=$(( FS * CH * 2 ))
EXPECT=$(( 4096 + RET * UNIT ))
if ! [ -r "$F" ]; then
  printf '{"ok":false,"error":"shm not readable"}\n'
  exit 3
fi
N=$(wc -c < "$F")
if [ "$N" != "$EXPECT" ]; then
  printf '{"ok":false,"error":"size mismatch","got":%s,"expect":%s}\n' "$N" "$EXPECT"
  exit 3
fi
# 跳过元数据区与被窗口裁掉的历史帧，只取最近 WIN 帧（判定窗口上限由宿主保证）
SKIP=$(( 4096 + (RET - WIN) * UNIT ))
tail -c +$((SKIP + 1)) "$F" | od -An -v -tu1 | awk -v fs="$FS" -v ch="$CH" -v sr="$SR" '
{
  for (i = 1; i <= NF; i++) b[n++] = $i + 0
}
END {
  if (n % 2 != 0) {
    printf("{\"ok\":false,\"error\":\"odd byte count\",\"got\":%d}\n", n)
    exit 3
  }
  m = n / 2
  sum2 = 0; sum = 0; peak = 0; zc = 0; sil = 0
  prev = 0
  for (s = 0; s < m; s++) {
    v = b[2*s] + b[2*s+1] * 256
    if (v >= 32768) v -= 65536
    a = v < 0 ? -v : v
    sum2 += v * v
    sum += v
    if (a > peak) peak = a
    if (a < 256) sil++
    if (s > 0 && ((prev < 0) != (v < 0))) zc++
    prev = v
  }
  rms = sqrt(sum2 / m)
  zcr = (m > 1) ? zc / (m - 1) : 0
  printf("{\"ok\":true,\"sampleRate\":%d,\"channels\":%d,\"frameSamples\":%d,\"frames\":%d,\"samples\":%d,\"rms\":%.6f,\"peak\":%d,\"zeroCrossRate\":%.6f,\"silenceRatio\":%.6f,\"dcOffset\":%.8f}\n", sr, ch, fs, m / (fs * ch), m, rms, peak, zcr, sil / m, sum / m / 32768)
}'

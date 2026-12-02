# audio-prep.sh — guest 侧样本池离线预处理（音频通道 B，设计稿 §4）
# 输入：/mnt/… 样本池挂载（宿主 MemoryFs 写入的 PCM16 交错小端）
#       argv: $1=sampleRate $2=channels $3=guestPath $4..=文件名列表
# 输出：每文件一行 JSON（rms/peak/silenceHead/silenceTail/gain——增益表 +
#       静音裁剪点；公式真源 = BKCSandboxAudio.computeSamplePrep）
# 退出码：0=全部完成 3=文件缺失/不可读
SR=${1:?}; CH=${2:?}; DIR=${3:?}; shift 3
[ $# -ge 1 ] || { printf '{"ok":false,"error":"no sample files"}\n'; exit 3; }
RC=0
for NAME in "$@"; do
  F="$DIR/$NAME"
  if ! [ -r "$F" ]; then
    printf '{"ok":false,"file":"%s","error":"not readable"}\n' "$NAME"
    RC=3
    continue
  fi
  # 单样本上限 64MB 防御（样本池配额 16MB 已由宿主裁决，双保险）
  SZ=$(wc -c < "$F")
  if [ "$SZ" -gt $((64 * 1024 * 1024)) ] || [ $((SZ % 2)) -ne 0 ]; then
    printf '{"ok":false,"file":"%s","error":"bad size %s"}\n' "$NAME" "$SZ"
    RC=3
    continue
  fi
  od -An -v -tu1 -N "$SZ" "$F" | awk -v name="$NAME" -v sr="$SR" -v ch="$CH" '
  {
    for (i = 1; i <= NF; i++) b[n++] = $i + 0
  }
  END {
    m = n / 2
    sum2 = 0; peak = 0
    for (s = 0; s < m; s++) {
      v = b[2*s] + b[2*s+1] * 256
      if (v >= 32768) v -= 65536
      a = v < 0 ? -v : v
      sum2 += v * v
      if (a > peak) peak = a
    }
    rms = sqrt(sum2 / m)
    head = 0
    while (head < m) {
      v = b[2*head] + b[2*head+1] * 256
      if (v >= 32768) v -= 65536
      a = v < 0 ? -v : v
      if (a >= 256) break
      head++
    }
    tail = 0
    if (head < m) {
      while (tail < m - head) {
        s2 = m - 1 - tail
        v = b[2*s2] + b[2*s2+1] * 256
        if (v >= 32768) v -= 65536
        a = v < 0 ? -v : v
        if (a >= 256) break
        tail++
      }
    }
    gain = (rms >= 1) ? ((3000 / rms < 0.25) ? 0.25 : ((3000 / rms > 4.0) ? 4.0 : 3000 / rms)) : 1.0
    printf("{\"ok\":true,\"file\":\"%s\",\"sampleRate\":%d,\"channels\":%d,\"samples\":%d,\"rms\":%.6f,\"peak\":%d,\"silenceHead\":%d,\"silenceTail\":%d,\"gain\":%.4f}\n", name, sr, ch, m, rms, peak, head, tail, gain)
  }'
done
exit $RC

# image-stats.sh — guest 侧图像统计判定器（加强流通道图像通道，设计稿 §4.3）
# 输入：/dev/shm/bkc-img（宿主经 kwshm 写入的 RGBA 字节流，w*h*4）
#       argv: $1=width $2=height
# 输出：单行 JSON（统计骨架；真实内容判定词表为后续扩展，本地红线不变）
# 退出码：0=完成 3=尺寸/数据不完整
W=${1:?}; H=${2:?}
IMG=/dev/shm/bkc-img
EXPECT=$(( W * H * 4 ))
if ! [ -r "$IMG" ]; then
  printf '{"ok":false,"error":"shm not readable"}\n'
  exit 3
fi
N=$(wc -c < "$IMG")
if [ "$N" != "$EXPECT" ]; then
  printf '{"ok":false,"error":"size mismatch","got":%s,"expect":%s}\n' "$N" "$EXPECT"
  exit 3
fi
# od 逐字节十进制 → awk 按通道下标累加（RGBA 四通道循环）
od -An -v -tu1 -N "$EXPECT" "$IMG" | awk -v w="$W" -v h="$H" '
BEGIN { n = 0; sr = 0; sg = 0; sb = 0; sa = 0; amin = 255 }
{
  for (i = 1; i <= NF; i++) {
    v = $i + 0
    c = n % 4
    if (c == 0) sr += v
    else if (c == 1) sg += v
    else if (c == 2) sb += v
    else { sa += v; if (v < amin) amin = v }
    n++
  }
}
END {
  if (n != w * h * 4) {
    printf("{\"ok\":false,\"error\":\"count mismatch\",\"got\":%d}\n", n)
    exit 3
  }
  m = w * h
  br = (0.299 * sr + 0.587 * sg + 0.114 * sb) / m
  printf("{\"ok\":true,\"width\":%d,\"height\":%d,\"meanR\":%.2f,\"meanG\":%.2f,\"meanB\":%.2f,\"alphaMin\":%d,\"brightness\":%.2f}\n", w, h, sr / m, sg / m, sb / m, amin, br)
}'

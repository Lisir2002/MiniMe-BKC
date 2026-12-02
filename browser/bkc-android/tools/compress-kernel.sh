#!/usr/bin/env bash
# compress-kernel.sh —— 用 Firefox/Fennec 官方方法压缩 BKC 内核 libxul.so
#
# 方法来源（Mozilla 官方，非自定义）：
#   - Bug 1291913 "Use LZMA compression for libxul"
#   - Bug 1294736 "Add linker support for LZMA-compressed shared libraries"
#   - Bug 1498715 "Use faster XZ compression preset ..." （给出 release 正式参数）
#
# 官方 release 正式参数（MOZILLA_OFFICIAL / --enable-release）：
#   xz -zkf libxul.so --threads=1 --<BCJ> \
#      --lzma2=dict=8MiB,lc=3,lp=0,pb=2,mode=normal,nice=64,mf=bt4,depth=0
# 其中 <BCJ> 为与目标 ABI 匹配的分支/调用过滤器（x86 / x86-64 / arm / arm64）。
# 运行时由 mozglue 的 ElfLoader/Linker 按需解压（APKOpen.cpp / ElfLoader.cpp）。
#
# 本脚本对该机制做 faithful 复现：原始 libxul.so 保持不动，产出 <name>.xz 与
# SHA256SUMS，便于作为 release asset 分发与校验。
#
# 用法：
#   ./compress-kernel.sh [输入 libxul.so] [输出目录]
# 默认输入：../../obj-x86_64-pc-linux-gnu/dist/bin/libxul.so
# 默认输出：../kernel
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${1:-$ROOT/../../../obj-x86_64-pc-linux-gnu/dist/bin/libxul.so}"
OUT="${2:-$ROOT/../kernel}"

if [[ ! -f "$SRC" ]]; then
  echo "[错误] 找不到内核文件: $SRC" >&2
  exit 1
fi
command -v xz >/dev/null || { echo "[错误] 缺少 xz" >&2; exit 1; }

mkdir -p "$OUT"
NAME="$(basename "$SRC")"
DST="$OUT/${NAME}.xz"

# 依据 ELF 机器类型选择官方 BCJ 过滤器（保持与 ABI 一致）。
ARCH="$(readelf -h "$SRC" 2>/dev/null | awk -F: '/Machine:/{gsub(/^ +/,"",$2);print $2}' || true)"
case "$ARCH" in
  *"ARM aarch64"*|*"AArch64"*) BCJ="--arm64" ;;
  *"ARM"*)                     BCJ="--arm" ;;
  *"Advanced Micro Devices X86-64"*|*"Intel 80386"*) BCJ="--x86" ;;
  *)                           BCJ="--x86" ;;
esac
echo "[信息] ELF 架构: ${ARCH:-unknown} -> BCJ=${BCJ}"

# 官方 release 参数：dict=8MiB, lc=3, lp=0, pb=2, mode=normal, nice=64, mf=bt4, depth=0
# threads=0 使用全部可用核心加速（算法与参数不变，仅并行度不同）。
echo "[信息] 开始 XZ/LZMA2 压缩（官方 release 参数）..."
echo "       输入: $(stat -c%s "$SRC") bytes"
xz -z -k -f -T0 "$BCJ" \
  --lzma2=dict=8MiB,lc=3,lp=0,pb=2,mode=normal,nice=64,mf=bt4,depth=0 \
  --stdout "$SRC" > "$DST"

echo "[信息] 压缩完成:"
echo "       原始: $(stat -c%s "$SRC") bytes"
echo "       压缩: $(stat -c%s "$DST") bytes"
echo "       比率: $(awk -v a=$(stat -c%s "$SRC") -v b=$(stat -c%s "$DST") 'BEGIN{printf "%.1f%%", b/a*100}')"

# 生成校验和（release 分发校验用）。
(
  cd "$OUT"
  sha256sum "${NAME}.xz" > SHA256SUMS
  echo "[信息] 校验和已写入 $OUT/SHA256SUMS"
  cat SHA256SUMS
)

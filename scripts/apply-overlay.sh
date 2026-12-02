#!/usr/bin/env bash
# 把 MiniMe-BKC 的增量（overlay）叠加到一个 mozilla-central 树上。
# 幂等：重复执行不会重复插入。
#
# 用法: ./scripts/apply-overlay.sh /path/to/mozilla-central
set -euo pipefail

MOZ="${1:-}"
if [ -z "$MOZ" ] || [ ! -d "$MOZ/toolkit/components" ]; then
  echo "用法: $0 <mozilla-central 根目录>" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> 底本: $MOZ"
echo "==> 增量: $ROOT"

# 1) 组件目录（整体覆盖，保证与仓库一致）
for c in bkc-sandbox bkc-collector; do
  rm -rf "$MOZ/toolkit/components/$c"
  cp -R "$ROOT/toolkit/components/$c" "$MOZ/toolkit/components/$c"
  echo "[ok] 组件 $c"
done

# 2) toolkit/components/moz.build：DIRS 幂等登记（按字母序插在 bitsdownload 前）
python3 - "$MOZ/toolkit/components/moz.build" <<'PY'
import sys

path = sys.argv[1]
text = open(path, encoding="utf-8").read()
missing = [d for d in ("bkc-collector", "bkc-sandbox") if '"%s"' % d not in text]
if not missing:
    print("[skip] moz.build DIRS 已登记")
    raise SystemExit(0)

lines = text.splitlines(keepends=True)
anchor = next((i for i, l in enumerate(lines) if l.strip() == '"bitsdownload",'), None)
if anchor is None:
    sys.exit("找不到锚点 '\"bitsdownload\",'，请手动把 %s 加入 DIRS" % ", ".join(missing))

lines.insert(anchor, "".join('    "%s",\n' % d for d in missing))
open(path, "w", encoding="utf-8").write("".join(lines))
print("[ok] moz.build DIRS +", ", ".join(missing))
PY

# 3) prefs 追加（以 bkc.sandbox.enabled 为幂等标记）
PREFS="$MOZ/modules/libpref/init/all.js"
if grep -q 'bkc\.sandbox\.enabled' "$PREFS"; then
  echo "[skip] all.js prefs 已存在"
else
  { echo ""; cat "$ROOT/integration/prefs-bkc.js"; } >> "$PREFS"
  echo "[ok] all.js prefs 追加"
fi

# 4) browser.toml：测试表幂等追加
TOML="$MOZ/accessible/tests/browser/browser.toml"
if [ -f "$TOML" ]; then
  for f in browser_bkc_agent_a11y.js browser_bkc_agent_plane.js; do
    if grep -q "\"$f\"" "$TOML"; then
      echo "[skip] browser.toml 已含 $f"
    else
      printf '\n["%s"]\n' "$f" >> "$TOML"
      echo "[ok] browser.toml + $f"
    fi
  done
else
  echo "[warn] 未找到 $TOML，跳过测试登记"
fi

# 5) 浏览器端测试文件
mkdir -p "$MOZ/accessible/tests/browser"
cp "$ROOT/tests/browser/browser_bkc_agent_a11y.js" \
   "$ROOT/tests/browser/browser_bkc_agent_plane.js" \
   "$MOZ/accessible/tests/browser/"
echo "[ok] browser 测试文件"

echo
echo "[done] overlay 应用完成。下一步：cd \"$MOZ\" && ./mach build"

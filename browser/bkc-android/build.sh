#!/usr/bin/env bash
# BKC Browser 一键构建脚本
#
# 前置条件：
#   1. 安装 Android SDK（cmdline-tools + platform 35 + build-tools 35.0.0）
#   2. 设置 ANDROID_HOME 指向 SDK 根目录
#   3. 从 MiniMe-BKC 源码构建并发布 BKC GeckoView AAR 到 mavenLocal()
#      （见 README「构建 BKC GeckoView AAR」）
#
# 用法：
#   ./build.sh debug        # 构建 debug APK
#   ./build.sh release      # 构建 release APK（R8 混淆；未配置密钥则未签名）
#   ./build.sh check        # 仅做 Gradle 配置校验，不产出 APK
#
# 正式版签名（0.0.1-rc1）：在本脚本同目录的 local.properties 注入：
#   bkc.release.keystore=/abs/path/to/bkc-release.jks
#   bkc.release.storePassword=<store password>
#   bkc.release.keyAlias=<alias>
#   bkc.release.keyPassword=<key password>
# 也可用 -Pbkc.release.*=... 命令行传入。未注入时 release 走未签名构建。

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

MODE="${1:-debug}"

# --- 环境检查 ---
if [[ -z "${ANDROID_HOME:-}" && -z "${ANDROID_SDK_ROOT:-}" ]]; then
  echo "[错误] 未设置 ANDROID_HOME / ANDROID_SDK_ROOT，无法构建 APK。"
  echo "       请先安装 Android SDK 并设置环境变量。"
  exit 1
fi

if ! command -v java >/dev/null 2>&1; then
  echo "[错误] 未找到 java，请安装 JDK 17 或更高版本。"
  exit 1
fi

JAVA_MAJOR=$(java -version 2>&1 | head -1 | sed -E 's/.*"([0-9]+).*/\1/')
echo "[信息] Java 主版本: $JAVA_MAJOR"

# --- Gradle wrapper ---
if [[ ! -f gradle/wrapper/gradle-wrapper.jar ]]; then
  echo "[信息] 缺少 gradle-wrapper.jar，尝试用系统 gradle 生成..."
  if command -v gradle >/dev/null 2>&1; then
    gradle wrapper --gradle-version 8.7 --distribution-type bin
  else
    echo "[错误] 无系统 gradle 且缺 wrapper jar。请从 Gradle 官网下载 gradle-wrapper.jar 放入 gradle/wrapper/。"
    exit 1
  fi
fi

GRADLE="./gradlew"
chmod +x "$GRADLE"

# --- 签名状态提示 ---
if grep -q '^bkc.release.keystore=' local.properties 2>/dev/null; then
  echo "[信息] 检测到正式版签名密钥配置，release 构建将签名。"
else
  echo "[提示] 未配置正式版签名密钥；release 构建产出未签名 APK。"
fi

case "$MODE" in
  check)
    echo "[信息] Gradle 配置校验..."
    "$GRADLE" --no-daemon tasks --all
    ;;
  debug)
    echo "[信息] 构建 debug APK..."
    "$GRADLE" --no-daemon :app:assembleDebug
    echo "[完成] APK: app/build/outputs/apk/debug/app-debug.apk"
    ;;
  release)
    echo "[信息] 构建 release APK（R8 混淆压缩）..."
    "$GRADLE" --no-daemon :app:assembleRelease
    echo "[完成] APK:"
    echo "        签名版: app/build/outputs/apk/release/app-release.apk"
    echo "        未签名: app/build/outputs/apk/release/app-release-unsigned.apk"
    echo "        R8 映射: app/build/outputs/mapping/release/mapping.txt"
    ;;
  *)
    echo "用法: $0 {debug|release|check}"
    exit 1
    ;;
esac

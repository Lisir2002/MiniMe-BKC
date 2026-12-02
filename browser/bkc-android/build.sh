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
#   ./build.sh release      # 构建 release APK（未签名）
#   ./build.sh check        # 仅做 Gradle 配置校验，不产出 APK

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
    echo "[信息] 构建 release APK（未签名）..."
    "$GRADLE" --no-daemon :app:assembleRelease
    echo "[完成] APK: app/build/outputs/apk/release/app-release-unsigned.apk"
    ;;
  *)
    echo "用法: $0 {debug|release|check}"
    exit 1
    ;;
esac

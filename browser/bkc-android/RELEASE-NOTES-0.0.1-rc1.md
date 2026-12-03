# BKC Browser 0.0.1-rc1 发布说明

**版本**：`0.0.1-rc1`（`versionCode=1`，`versionName=0.0.1-rc1`）
**内核**：BKC 163.0a1（MiniMe-BKC，基于 Gecko 163.0a1 二次开发，含本仓库最新修改）
**日期**：2026-12-03

## 本版要点

1. **正式版分发密钥签名**：release 构建使用 2048-bit RSA 正式签名密钥（SHA256 指纹 `74:53:69:D0:5E:9F:75:3B:2E:05:3A:FD:96:E3:D3:00:43:A0:00:53:2D:92:2A:BF:A7:3B:04:C2:A5:94:98:35`，有效期至 2054-04-20）。密钥通过 `local.properties` 注入，不入库。
2. **R8 混淆压缩**：release 构建启用 `minifyEnabled=true` + `shrinkResources=true`，并配置保留 GeckoView JNI 桥接、Gson 模型、Android 组件；映射表由 AGP 产出在 `app/build/outputs/mapping/release/mapping.txt`。
3. **Firefox 官方方法压缩内核**：按 Mozilla Bug 1291913/1294736/1498715 的官方 XZ/LZMA2 参数压缩最新 `libxul.so`（315 MiB → 65 MiB，20.6%），产出 `kernel/libxul.so.xz` 与 `SHA256SUMS`。
4. **基础浏览功能**：多标签、导航、地址栏、书签、历史、下载记录、设置、主题、起始页（详见 `README.md`）。

## 组件校验

| 组件 | 值 |
|---|---|
| 内核版本 | BKC 163.0a1 |
| GeckoView AAR 版本 | 163.0a1（`bkc.geckoview.version`） |
| 内核原始大小 | 329,901,856 B |
| 内核压缩大小 | 67,940,684 B |
| 压缩 SHA256 | `10f74c0bfd3714644f269f137994e2ccb4ab26d38112965b9b323e1ead8864df` |

## 构建与验签

```bash
cd browser/bkc-android
# 1. 构建 BKC GeckoView AAR 并发布到 mavenLocal()（见 README）
# 2. 配置正式签名密钥（local.properties，见 build.sh）
# 3. 构建 release（R8 + 签名）
./build.sh release
# 产物：app/build/outputs/apk/release/app-release.apk
```

## 构建链验证（已用真内核完成）

0.0.1-rc1 发布 APK 已用**本仓库源码完整交叉编译的真 BKC GeckoView AAR（arm64, 163.0a1）** 重编并验证：

- 内核构建：NDK r30 交叉编译 aarch64 Gecko（`mach build` 成功），产出 `geckoview-debug.aar` 并以 `org.mozilla.geckoview:geckoview:163.0a1` 发布到 `mavenLocal()`；
- APK 内 `libxul.so` 指纹 `a6ff0ef2702d59f5…` 与内核构建产物逐一比对一致（208 MB，已剥离符号）；
- `:app:minifyReleaseWithR8` 成功（R8 mapping 34 MB）；
- `:app:assembleRelease` 成功，产出 `BKC-Browser-0.0.1-rc1.apk`（110 MB）；
- `apksigner verify` 通过，签名证书 SHA256 `745369d05e9f753b2e053afd96e3d30043a000532d922abfa73b04c2a5949835`，与正式密钥指纹一致。

期间修复的真实缺陷：

1. Gradle 未显式加载 `local.properties` 导致签名不生效；
2. GeckoView 可选依赖（GMS FIDO / Guava / snakeyaml）触发 R8 missing-class 告警；
3. Gradle 配置缓存残留旧 compileSdk（35.0）导致 `android-35.0` 解析失败——已清理缓存并在 mozconfig 显式指定 NDK/SDK 工具链路径；
4. 内核 AAR 依赖升级连锁要求：AGP 8.5.2 → **9.5.1**（`androidx.core 1.19.1` 要求 ≥9.1；AGP 9 内置 Kotlin，已移除独立 kotlin-android 插件、`packagingOptions`→`packaging`、移除 `kotlinOptions`）、Gradle 8.7 → **9.9.2**、Kotlin 1.9.24 → **2.4.21**、compileSdk 35 → **37.2**、minSdk 24 → **26**、build-tools 37.0.0；
5. 环境代理不稳：新增本地 Maven 缓存代理（404 透传 + 5xx 重试）与 `/tmp/gradle-fallback` 兜底仓库（见 `settings.gradle`）。

## 已知限制

- `settings.gradle` 中的本地兜底仓库 `/tmp/gradle-fallback` 与 `http://127.0.0.1:8899` 为本环境专用，正常网络环境下可删除。
- 本 release tag 交付：源码、Firefox 官方方法压缩的内核产物（`kernel/libxul.so.xz` + `SHA256SUMS`）、真内核 APK（GitHub Release 附件）、R8 与正式签名配置、已验证的构建链与发布说明。

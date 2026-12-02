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

## 已知限制

- 本 release tag 完成源码、内核压缩产物、R8 与签名配置；APK 二进制产物需在有 Android SDK/NDK 与 BKC GeckoView AAR（arm64）的环境构建后补充。

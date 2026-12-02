# BKC Browser for Android

基于 **BKC 内核**（Gecko 163.0a1 二次开发）的安卓浏览器 App。纯原生 Kotlin 实现，通过 GeckoView AAR 直接对接 BKC 内核的渲染、导航与 JS 执行能力。

> 本工程是独立 Gradle 项目，位于 `browser/bkc-android/`，**不参与 Gecko 自身构建**（无 `moz.build`）。它与内核的唯一接口是 `org.mozilla.geckoview:geckoview` AAR——该 AAR 由本仓库源码构建产出，因此 App 真正运行在 BKC 内核之上。

## 已实现的基础功能

| 模块 | 实现 | 落点 |
|---|---|---|
| 浏览引擎 | GeckoView 渲染 / 导航 / JS | `engine/GeckoEngine.kt` |
| 引擎抽象层 | UI 与引擎解耦，可替换实现 | `engine/BrowserEngine.kt` |
| 多标签 | 每标签独立 GeckoSession，隔离状态 | `session/SessionManager.kt` |
| 导航 | 前进 / 后退 / 刷新 / 主页 | `ui/MainActivity.kt` |
| 地址栏 | URL 判定 / 搜索引擎 / 回车导航 | `util/UrlUtils.kt` |
| 书签 | 添加 / 移除 / 列表 | `data/BrowserData.kt` |
| 历史 | 自动记录（上限 500）/ 清空 | `data/BrowserData.kt` |
| 下载记录 | 元数据登记（上限 200） | `data/BrowserData.kt` |
| 设置 | 默认搜索引擎 / 关于 | `ui/MainActivity.kt` |
| 菜单 | 新建标签 / 书签 / 历史 / 下载 / 设置 / 分享 / 关于 | `ui/MainActivity.kt` |
| 起始页 | 内建 data URI，无网络依赖 | `util/UrlUtils.kt` |
| 视觉 | 琥珀铜品牌色 + 暖深灰仪器外壳 | `res/values/colors.xml` |

按项目约定，本轮**不含定制功能**（Agent 控制台、沙箱监视器、采集工作台）——它们属于后续阶段。

## 架构：引擎桥接层

```
MainActivity (UI)
     │ 只依赖 BrowserEngine 接口
     ▼
BrowserEngine / EngineSession / SessionListener   ← engine/BrowserEngine.kt
     │ 唯一实现
     ▼
GeckoEngine (GeckoView AAR = BKC 内核)            ← engine/GeckoEngine.kt
```

UI 层没有 import 任何 GeckoView 类型。所有浏览能力经 `BrowserEngine` 抽象层；未来替换引擎实现只需换注入实例，UI 不用改。

## 构建 BKC GeckoView AAR

App 依赖的 AAR 由本仓库源码构建，经 `mavenLocal()` 解析：

```bash
cd <MiniMe-BKC 根目录>
# 1. 用安卓 mozconfig 配置（需 Android NDK）
MOZCONFIG=mobile/android/config/mozconfigs/android-arm64/debug ./mach configure
# 2. 构建 GeckoView
./mach build
# 3. 发布 GeckoView AAR 到 mavenLocal（~/.m2/repository）
./mach gradle :geckoview:publishGeckoviewPublicationToMavenLocal
```

发布后，本地 Maven 仓库应存在：
```
~/.m2/repository/org/mozilla/geckoview/geckoview/163.0a1/geckoview-163.0a1.aar
```

> 若你使用 Mozilla 官方发布的 GeckoView（非 BKC 内核），可直接把版本坐标换成官方版本号——但那样 App 运行的就不是 BKC 内核了。

## 构建 APK

前置条件：

- **JDK 17+**
- **Android SDK**：platform 35、build-tools 35.0.0、cmdline-tools
- **BKC GeckoView AAR** 已发布到 `mavenLocal()`（见上）
- 已设置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`

```bash
cd browser/bkc-android

# 方式一：一键脚本
./build.sh debug       # → app/build/outputs/apk/debug/app-debug.apk
./build.sh release     # → app/build/outputs/apk/release/app-release-unsigned.apk
./build.sh check       # 仅校验 Gradle 配置

# 方式二：Android Studio
#   File > Open > 选择 browser/bkc-android 目录，同步后 Run
```

## 目录结构

```
bkc-android/
├── build.sh                    # 一键构建
├── build.gradle / settings.gradle / gradle.properties
├── gradle/libs.versions.toml   # 依赖版本集中管理
└── app/
    ├── build.gradle
    └── src/main/
        ├── AndroidManifest.xml
        ├── java/com/bkc/browser/
        │   ├── BkcApplication.kt        # 进程入口
        │   ├── engine/                   # 引擎抽象 + GeckoView 实现
        │   ├── session/SessionManager.kt # 标签管理
        │   ├── data/BrowserData.kt       # 本地持久化
        │   ├── util/UrlUtils.kt          # URL/搜索/起始页
        │   └── ui/                       # MainActivity + TabAdapter
        └── res/                          # 主题/颜色/图标/布局/字符串
```

## 验证状态（诚实说明）

构建本 App 的沙箱环境**缺少 Android SDK/NDK，无法在此编译 APK**。已完成的验证：

- ✅ 21 个 XML 文件全部通过 XML 解析校验
- ✅ Kotlin 源码括号平衡、资源引用一致（34 处 `R.*` 全部有定义）
- ✅ 所有 GeckoView API 签名已对照内核源码 `geckoview/src/main/java/...` 逐一核对（`GeckoRuntime.create` / `GeckoSession.loadUri` / `onLocationChange` / `onProgressChange` / `onCanGoBack` 等）
- ⚠️ 完整 APK 编译与真机运行需在有 SDK + NDK + BKC AAR 的环境执行

下一步：在有 Android SDK 的环境跑 `./build.sh debug`，编译期会暴露任何遗漏的 API/资源问题，再据实修正。

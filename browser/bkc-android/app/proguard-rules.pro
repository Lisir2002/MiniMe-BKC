# ============================================================
# BKC Browser R8 规则（0.0.1-rc1 起 release 启用 minify + shrink）
# ============================================================

# --- GeckoView / BKC 内核 JNI 桥接 ---
# GeckoView 的 Java 类由 native 层按类名反射查找，且大量 delegate 回调经 JNI 分发，
# 必须整包保留，否则 R8 重命名后 JNI 找不到类/方法导致启动崩溃。
-keep class org.mozilla.geckoview.** { *; }
-keep interface org.mozilla.geckoview.** { *; }

# App 的引擎实现持有多态 delegate 与 @JvmName 桥接，保留以免签名变化。
-keep class com.bkc.browser.engine.** { *; }
-keep interface com.bkc.browser.engine.** { *; }

# --- Gson 反射模型 ---
# Gson 通过反射读写字段（TypeToken<List<Bookmark>> 等），字段名不可被混淆重命名。
-keep class com.bkc.browser.data.** { *; }
-keepclassmembers,allowobfuscation class * {
    @com.google.gson.annotations.SerializedName <fields>;
}

# --- Android 组件 / ViewBinding（manifest 与布局按类名实例化） ---
-keep public class * extends android.app.Activity
-keep public class * extends android.app.Application
-keep public class * extends android.app.Service
-keep public class * extends android.content.BroadcastReceiver
-keep public class * extends android.content.ContentProvider
-keep class * extends androidx.recyclerview.widget.RecyclerView$ViewHolder { *; }
-keep class com.bkc.browser.databinding.** { *; }

# --- JNI 通用规则 ---
-keepclasseswithmembernames class * {
    native <methods>;
}

# --- 枚举 / Parcelable / Serializable ---
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}
-keepclassmembers class * implements android.os.Parcelable {
    public static final android.os.Parcelable$Creator CREATOR;
}

# --- 保留行号，便于线上崩溃栈还原（R8 映射表另由 AGP 产出） ---
-keepattributes SourceFile,LineNumberTable,Signature,Exceptions,*Annotation*,EnclosingMethod,InnerClasses
-renamesourcefileattribute SourceFile

# --- 日志与崩溃捕获（manifest 声明的 Service/Provider 由 R8 自动保留，
#     这里显式保留日志类，避免反射/工具链场景方法名被裁剪）---
-keep class com.bkc.browser.log.** { *; }
-keep class com.bkc.browser.crash.** { *; }
-keepattributes SourceFile,LineNumberTable

# --- GeckoView 可选依赖（R8 missing-rules，AGP 自动生成）---
# GeckoView AAR 引用了若干本 App 未启用的可选依赖：GMS FIDO/WebAuthn、Guava、
# snakeyaml（仅 media/WebAuthn/debug 路径使用）。这些类在运行时不会走到，
# 按 AGP 生成的 missing_rules.txt 抑制告警，保证 R8 链接通过。
-dontwarn com.google.android.gms.**
-dontwarn com.google.common.collect.**
-dontwarn org.yaml.snakeyaml.**

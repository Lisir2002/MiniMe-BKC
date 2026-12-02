# GeckoView 的 JNI 桥接类不能被混淆
-keep class org.mozilla.geckoview.** { *; }
-keep class com.bkc.browser.engine.** { *; }

# Gson 反射用到的模型类
-keep class com.bkc.browser.data.** { *; }

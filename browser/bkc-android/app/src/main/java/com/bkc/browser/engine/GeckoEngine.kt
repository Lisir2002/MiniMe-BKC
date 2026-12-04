package com.bkc.browser.engine

import android.content.Context
import android.view.View
import com.bkc.browser.crash.GeckoCrashService
import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView

/**
 * 基于 BKC GeckoView（163.0a1）的引擎实现。
 *
 * 这是 App 与 BKC 内核的唯一接合点：渲染、导航、JS 执行全部由
 * GeckoRuntime + GeckoSession 完成。所有 API 调用均来自内核源码
 * geckoview/src/main/java/org/mozilla/geckoview/ 中的真实签名。
 */
class GeckoEngine private constructor(
    context: Context,
    private val runtime: GeckoRuntime,
) : BrowserEngine {

    private val geckoView: GeckoView = GeckoView(context).apply {
        setBackgroundColor(android.graphics.Color.WHITE)
    }

    override val view: View get() = geckoView

    private var attached: GeckoSessionImpl? = null

    override fun createSession(): EngineSession = GeckoSessionImpl(runtime)

    override fun attach(session: EngineSession) {
        val impl = session as? GeckoSessionImpl ?: return
        if (attached === impl) return
        attached = impl
        // 关键修复：遵循 GeckoView 官方顺序 —— 先 open(session)，再 setSession。
        // 原实现先 setSession 后 open，且 open 被推迟到 loadUri，
        // 导致首次加载 data: URI 时 session 尚未就绪 → 白屏/闪退。
        impl.ensureOpened()
        geckoView.setSession(impl.session)
        BkcLogger.i(TAG, "attach session: opened=${impl.isOpened}")
    }

    override fun shutdown() {
        attached?.close()
        attached = null
        runtime.shutdown()
        BkcLogger.i(TAG, "engine shutdown")
    }

    companion object {
        const val TAG = "GeckoEngine"

        /** 桌面 UA：让搜索引擎返回网页版结果，避免移动端强跳 App 下载页。 */
        const val DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"

        @Volatile
        private var INSTANCE: GeckoEngine? = null

        /** 进程级单例：runtime 只创建一次（与 geckoview_example 一致）。 */
        fun getInstance(context: Context): GeckoEngine {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: create(context.applicationContext).also { INSTANCE = it }
            }
        }

        private fun create(context: Context): GeckoEngine {
            BkcLogger.i(TAG, "Creating GeckoRuntime with BKC GeckoView 163.0a1")
            val settings = GeckoRuntimeSettings.Builder()
                .javaScriptEnabled(true)
                .aboutConfigEnabled(true)
                // 捕获网页 console 到 logcat（进而由日志系统记录），便于诊断页面白屏
                .consoleOutput(true)
                .remoteDebuggingEnabled(false)
                // 原生崩溃交给独立进程的 Service，写入外部日志目录
                .crashHandler(GeckoCrashService::class.java)
                .build()
            val runtime = GeckoRuntime.create(context, settings)
            BkcLogger.i(TAG, "GeckoRuntime created")
            installCleanExtension(runtime)
            return GeckoEngine(context, runtime)
        }

        /**
         * 安装内置 content-script 扩展：逐引擎隐藏搜索结果页里的“引导下载 App”组件。
         * ensureBuiltIn 必须在 Gecko handler thread 调用，这里用 try/catch 兜底，
         * 任何失败都不影响内核启动，避免回归已修复的闪退问题。
         */
        private fun installCleanExtension(runtime: GeckoRuntime) {
            try {
                val location = "resource://android/assets/bkc_clean/"
                runtime.webExtensionController
                    .ensureBuiltIn(location, "bkc-clean@bkc.browser")
                    .accept(
                        { BkcLogger.i(TAG, "clean extension installed") },
                        { e -> BkcLogger.w(TAG, "clean extension install failed: ${e?.message}") },
                    )
                BkcLogger.i(TAG, "clean extension install requested")
            } catch (t: Throwable) {
                BkcLogger.w(TAG, "clean extension install error: ${t.message}")
            }
        }
    }

    /** GeckoSession 的封装，实现 EngineSession 契约。 */
    private class GeckoSessionImpl(
        private val runtime: GeckoRuntime,
    ) : EngineSession {

        internal val session = GeckoSession().apply {
            // 使用桌面 UA：各搜索引擎在移动端 UA 下会强制跳转“下载 App”引导页，
            // 导致页面空白/加载失败。桌面 UA 让引擎返回可正常浏览的网页版结果。
            settings.setUserAgentMode(GeckoSessionSettings.USER_AGENT_MODE_DESKTOP)
            settings.setUserAgentOverride(DESKTOP_UA)
        }
        private val listeners = mutableListOf<SessionListener>()
        private var currentUri: String = BrowserEngine.HOME_URI
        private var currentTitle: String = ""
        private var backAvailable: Boolean = false
        private var forwardAvailable: Boolean = false
        private var opened: Boolean = false

        val isOpened: Boolean get() = opened

        init {
            session.setNavigationDelegate(object : GeckoSession.NavigationDelegate {
                override fun onLocationChange(
                    session: GeckoSession,
                    url: String?,
                    perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                    hasUserGesture: Boolean,
                ) {
                    currentUri = url ?: BrowserEngine.HOME_URI
                    BkcLogger.i(TAG, "onLocationChange: ${currentUri.take(160)}")
                    BkcLogger.breadcrumb("nav -> ${currentUri.take(80)}")
                    listeners.forEach { it.onLocationChange(currentUri) }
                }

                override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) {
                    backAvailable = canGoBack
                    listeners.forEach { it.onCanGoBackChanged(canGoBack) }
                }

                override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) {
                    forwardAvailable = canGoForward
                    listeners.forEach { it.onCanGoForwardChanged(canGoForward) }
                }

                override fun onLoadRequest(
                    session: GeckoSession,
                    request: GeckoSession.NavigationDelegate.LoadRequest,
                ): GeckoResult<AllowOrDeny>? {
                    BkcLogger.d(TAG, "onLoadRequest: ${request.uri.take(160)}")
                    listeners.forEach { it.onPageStart(request.uri) }
                    return null // null = ALLOW，遵循源码约定
                }
            })

            session.setProgressDelegate(object : GeckoSession.ProgressDelegate {
                override fun onPageStart(session: GeckoSession, url: String) {
                    listeners.forEach { it.onPageStart(url) }
                }

                override fun onPageStop(session: GeckoSession, success: Boolean) {
                    BkcLogger.i(TAG, "onPageStop: success=$success url=${currentUri.take(120)}")
                    listeners.forEach { it.onPageStop(success) }
                }

                override fun onProgressChange(session: GeckoSession, progress: Int) {
                    listeners.forEach { it.onProgress(progress) }
                }
            })

            session.setContentDelegate(object : GeckoSession.ContentDelegate {
                override fun onTitleChange(session: GeckoSession, title: String?) {
                    currentTitle = title ?: ""
                    BkcLogger.d(TAG, "onTitleChange: $currentTitle")
                    listeners.forEach { it.onTitleChange(currentTitle) }
                }

                override fun onCrash(session: GeckoSession) {
                    // 内容进程崩溃：GeckoView 会重启渲染进程，记录现场便于诊断
                    BkcLogger.e(TAG, "Content process CRASHED: $currentUri")
                    BkcLogger.breadcrumb("CONTENT CRASH: ${currentUri.take(80)}")
                }
            })
        }

        internal fun ensureOpened() {
            if (!opened) {
                BkcLogger.i(TAG, "session.open(runtime)")
                session.open(runtime)
                opened = true
            }
        }

        override fun loadUri(uri: String) {
            ensureOpened()
            currentUri = uri
            BkcLogger.i(TAG, "loadUri: ${uri.take(160)}")
            BkcLogger.breadcrumb("load ${uri.take(80)}")
            session.loadUri(uri)
        }

        /** 首领不依赖超长 data URI，直接把 HTML 字符串交给 GeckoView（规避白屏/闪退）。 */
        override fun loadHome(html: String) {
            ensureOpened()
            currentUri = BrowserEngine.HOME_URI
            BkcLogger.i(TAG, "loadHome via Loader.data (${html.length} chars)")
            session.load(GeckoSession.Loader().data(html, "text/html; charset=utf-8"))
        }

        override fun goBack() { if (opened) session.goBack() }
        override fun goForward() { if (opened) session.goForward() }
        override fun reload() { if (opened) session.reload() }
        override fun stop() { if (opened) session.stop() }

        override val canGoBack: Boolean get() = backAvailable
        override val canGoForward: Boolean get() = forwardAvailable
        override val uri: String get() = currentUri
        override val title: String get() = currentTitle

        override fun addListener(listener: SessionListener) {
            listeners += listener
        }

        override fun close() {
            if (opened) {
                BkcLogger.i(TAG, "session.close")
                session.close()
                opened = false
            }
        }
    }
}

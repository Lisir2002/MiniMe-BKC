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
import org.mozilla.geckoview.MediaSession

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

    @Volatile
    private var shutdown: Boolean = false
    override val isShutdown: Boolean get() = shutdown

    /** 进程级跟踪所有会话，便于进入后台时统一暂停媒体/失活，根除孤儿音频。 */
    private val allSessions = mutableListOf<GeckoSessionImpl>()

    override fun createSession(privateMode: Boolean): EngineSession =
        GeckoSessionImpl(runtime, privateMode).also { allSessions += it }

    /**
     * 抓取当前可见页缩略图（异步；失败回调 null）。
     *
     * 注：capturePixels() 返回全屏原图（约 8MB），缩放到卡片尺寸的工作
     * 交给 [com.bkc.browser.ui.TabThumbnailCache.put] 内的 normalize 统一完成，
     * 这样缓存里只留小图，多张缩略图也不会互相挤掉。
     */
    override fun captureThumbnail(tabId: Long, callback: (android.graphics.Bitmap?) -> Unit) {
        try {
            geckoView.capturePixels().accept(
                { bitmap -> callback(bitmap) },
                { e: Throwable? ->
                    BkcLogger.w(TAG, "captureThumbnail failed: ${e?.message}")
                    callback(null)
                },
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "captureThumbnail threw: ${t.message}")
            callback(null)
        }
    }

    override fun attach(session: EngineSession) {
        val impl = session as? GeckoSessionImpl ?: return
        if (attached === impl) return
        attached = impl
        // 关键修复：遵循 GeckoView 官方顺序 —— 先 open(session)，再 setSession。
        // 原实现先 setSession 后 open，且 open 被推迟到 loadUri，
        // 导致首次加载 data: URI 时 session 尚未就绪 → 白屏/闪退。
        impl.ensureOpened()
        geckoView.setSession(impl.session)
        // 会话就绪意味着内核消息通道必然可用，补写一次能力门控，
        // 兜住 runtime 刚创建时 EventDispatcher 尚未就绪导致的写入失败。
        BkcCapabilities.reapply()
        BkcLogger.i(TAG, "attach session: opened=${impl.isOpened}")
    }

    /**
     * 暂停所有会话里正在播放的媒体。
     * 关键：GeckoView 的解码在独立媒体进程，主进程被杀不会自动停声；
     * 必须在 Activity.onStop / onTaskRemoved 主动调用本方法。
     */
    override fun pauseAllMedia() {
        allSessions.forEach { it.pauseMedia() }
        BkcLogger.i(TAG, "pauseAllMedia: ${allSessions.size} sessions")
    }

    /** 后台失活：让 GeckoView 挂起渲染/媒体并降低内存；回前台再激活。 */
    override fun setSessionsActive(active: Boolean) {
        allSessions.forEach { it.setActive(active) }
        BkcLogger.i(TAG, "setSessionsActive($active): ${allSessions.size} sessions")
    }

    override fun shutdown() {
        if (shutdown) return
        shutdown = true
        pauseAllMedia()
        attached?.close()
        attached = null
        runtime.shutdown()
        BkcLogger.i(TAG, "engine shutdown")
    }

    companion object {
        const val TAG = "GeckoEngine"

        @Volatile
        private var INSTANCE: GeckoEngine? = null

        /** 进程级单例：runtime 只创建一次（与 geckoview_example 一致）。 */
        fun getInstance(context: Context): GeckoEngine {
            val current = INSTANCE
            if (current != null && !current.isShutdown) return current
            // 划掉任务后若进程被保留，旧 runtime 已 shutdown 不可复用 → 重建。
            return synchronized(this) {
                val again = INSTANCE
                if (again != null && !again.isShutdown) {
                    again
                } else {
                    create(context.applicationContext).also { INSTANCE = it }
                }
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
            // 默认启用内核的沙箱/加强流通道与智能采集能力，无需用户开关。
            // 沙箱代码与 unkernel.wasm 已随内核编进 omni.ja，这里只开 pref 门控。
            BkcCapabilities.enable(runtime)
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
                        { ext ->
                            BkcLogger.i(TAG, "clean extension installed")
                            BkcEvidence.record("EXT_INSTALL", "success id=${ext?.id ?: "null"}")
                            // rc19：资源统计改走扩展通道（内核 JSWindowActor 通道
                            // 在真机失效），bridge 接收 probe.js 的 native message。
                            if (ext != null) {
                                BkcExtensionBridge.attach(runtime, ext)
                            } else {
                                BkcEvidence.record("EXT_INSTALL_ERR", "extension is null")
                            }
                        },
                        { e ->
                            BkcLogger.w(TAG, "clean extension install failed: ${e?.message}")
                            BkcEvidence.record("EXT_INSTALL_ERR", e?.message ?: "unknown")
                        },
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
        private val privateMode: Boolean = false,
    ) : EngineSession {

        // 无痕模式必须在 session 构造时通过 GeckoSessionSettings 设定，open() 后不可改。
        // 内核已验证：GeckoSession(GeckoSessionSettings) 与 Builder.usePrivateMode 均为 public。
        internal val session = GeckoSession(
            GeckoSessionSettings.Builder()
                .usePrivateMode(privateMode)
                .build(),
        ).apply {
            // 默认使用 GeckoView 的移动端 UA，让六大引擎返回移动版页面。
            // 移动端强跳“下载 App”的组件由 bkc_clean 扩展按引擎注入 CSS/JS 隐藏。
        }

        override val isPrivate: Boolean get() = privateMode
        private val listeners = mutableListOf<SessionListener>()
        private var currentUri: String = BrowserEngine.HOME_URI
        private var currentTitle: String = ""
        private var backAvailable: Boolean = false
        private var forwardAvailable: Boolean = false
        private var opened: Boolean = false

        /** 当前活动的媒体会话（网页播放音视频时由 GeckoView 激活），用于后台暂停。 */
        private var activeMediaSession: MediaSession? = null

        val isOpened: Boolean get() = opened

        init {
            // 追踪网页媒体会话：进入后台时对其 pause()，根除“杀后台仍出声”。
            session.setMediaSessionDelegate(object : MediaSession.Delegate {
                override fun onActivated(s: GeckoSession, mediaSession: MediaSession) {
                    activeMediaSession = mediaSession
                    BkcLogger.i(TAG, "mediaSession activated")
                }

                override fun onDeactivated(s: GeckoSession, mediaSession: MediaSession) {
                    if (activeMediaSession === mediaSession) activeMediaSession = null
                    BkcLogger.i(TAG, "mediaSession deactivated")
                }
            })

            session.setNavigationDelegate(object : GeckoSession.NavigationDelegate {
                override fun onLocationChange(
                    session: GeckoSession,
                    url: String?,
                    perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                    hasUserGesture: Boolean,
                ) {
                    // 【引擎行根因修复 rc33】GeckoView 在重定向、文档切换的间隙会回调
                    // uri=null 或 about:blank 这类“无真实地址”的中间态。旧代码
                    // `url ?: HOME_URI` 会把它当成首页写入 currentUri，污染 tab.uri。
                    // 之后 onPageStop 用被污染的 tab.uri 判定“非搜索页”，引擎行就在
                    // 百度/抖音“换词”这类没有 pending 兜底的加载中被 100% 隐藏。
                    // 这里直接忽略无意义中间态，只在拿到真实 URL 时更新，保证
                    // currentUri 始终等于最后加载的真实页面地址。
                    if (url.isNullOrBlank() || url.equals("about:blank", true)) {
                        BkcLogger.d(TAG, "onLocationChange ignored transient: $url")
                        return
                    }
                    currentUri = url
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

                /**
                 * 处理 target="_blank" / window.open 的新窗口请求。
                 * 此前未实现，GeckoView 默认丢弃请求 → 用户点这类链接“没反应”。
                 * 修复：回调壳层在当前标签打开该链接（移动端浏览器通用做法），
                 * 返回 null 阻止内核再建无人 attach 的孤儿 session。
                 * loadUri 通过主线程 post 延迟，避免在新窗口回调里重入导航。
                 */
                override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                    BkcLogger.i(TAG, "onNewSession: ${uri.take(160)}")
                    // window.open() 常见的 about:blank 占位无需处理；真正链接才交给壳层。
                    if (uri.isNotBlank() && !uri.equals("about:blank", true)) {
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            listeners.forEach { it.onNewTabRequested(uri) }
                        }
                    }
                    return null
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
                    val n = BkcEvidence.bumpNav()
                    BkcEvidence.record("NAV", "#$n ${currentTitle.take(60)}")
                    BkcLogger.d(TAG, "onTitleChange: $currentTitle")
                    listeners.forEach { it.onTitleChange(currentTitle) }
                }

                override fun onCrash(session: GeckoSession) {
                    // 内容进程崩溃：GeckoView 会重启渲染进程，记录现场便于诊断
                    BkcLogger.e(TAG, "Content process CRASHED: $currentUri")
                    BkcLogger.breadcrumb("CONTENT CRASH: ${currentUri.take(80)}")
                }

                override fun onFirstContentfulPaint(session: GeckoSession) {
                    // 壳层首屏证据：这条回调由 ContentDelegateParent 的
                    // eventDispatcher 消息驱动，若计数增长说明 actor→Java 链通。
                    BkcExtensionBridge.noteJavaFcp()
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

        /** 暂停本会话正在播放的媒体（含网页 <video>/<audio>）。 */
        internal fun pauseMedia() {
            if (!opened) return
            try {
                activeMediaSession?.let {
                    BkcLogger.i(TAG, "pauseMedia: stopping active media session")
                    it.stop()
                }
                // 双保险：即便 mediaSession 尚未激活，stop() 也会终止仍在进行的媒体加载。
                session.stop()
            } catch (t: Throwable) {
                BkcLogger.w(TAG, "pauseMedia error: ${t.message}")
            }
        }

        /** 会话激活/失活：后台失活让 GeckoView 挂起渲染与媒体、释放资源。 */
        internal fun setActive(active: Boolean) {
            if (!opened) return
            try {
                session.setActive(active)
                BkcLogger.i(TAG, "setActive($active)")
            } catch (t: Throwable) {
                BkcLogger.w(TAG, "setActive error: ${t.message}")
            }
        }

        override fun close() {
            if (opened) {
                BkcLogger.i(TAG, "session.close")
                pauseMedia()
                session.close()
                opened = false
            }
        }
    }
}

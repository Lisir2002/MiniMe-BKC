package com.bkc.browser.engine

import android.content.Context
import android.view.View
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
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
        geckoView.setSession(impl.session)
    }

    override fun shutdown() {
        attached?.close()
        attached = null
        runtime.shutdown()
    }

    companion object {
        @Volatile
        private var INSTANCE: GeckoEngine? = null

        /** 进程级单例：runtime 只创建一次（与 geckoview_example 一致）。 */
        fun getInstance(context: Context): GeckoEngine {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: create(context.applicationContext).also { INSTANCE = it }
            }
        }

        private fun create(context: Context): GeckoEngine {
            val settings = GeckoRuntimeSettings.Builder()
                .javaScriptEnabled(true)
                .aboutConfigEnabled(true)
                .consoleOutput(false)
                .remoteDebuggingEnabled(false)
                .build()
            val runtime = GeckoRuntime.create(context, settings)
            return GeckoEngine(context, runtime)
        }
    }

    /** GeckoSession 的封装，实现 EngineSession 契约。 */
    private class GeckoSessionImpl(
        private val runtime: GeckoRuntime,
    ) : EngineSession {

        internal val session = GeckoSession()
        private val listeners = mutableListOf<SessionListener>()
        private var currentUri: String = BrowserEngine.HOME_URI
        private var currentTitle: String = ""
        private var backAvailable: Boolean = false
        private var forwardAvailable: Boolean = false
        private var opened = false

        init {
            session.setNavigationDelegate(object : GeckoSession.NavigationDelegate {
                override fun onLocationChange(
                    session: GeckoSession,
                    url: String?,
                    perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>,
                    hasUserGesture: Boolean,
                ) {
                    currentUri = url ?: BrowserEngine.HOME_URI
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
                    listeners.forEach { it.onPageStart(request.uri) }
                    return null // null = ALLOW，遵循源码约定
                }
            })

            session.setProgressDelegate(object : GeckoSession.ProgressDelegate {
                override fun onPageStart(session: GeckoSession, url: String) {
                    listeners.forEach { it.onPageStart(url) }
                }

                override fun onPageStop(session: GeckoSession, success: Boolean) {
                    listeners.forEach { it.onPageStop(success) }
                }

                override fun onProgressChange(session: GeckoSession, progress: Int) {
                    listeners.forEach { it.onProgress(progress) }
                }
            })

            session.setContentDelegate(object : GeckoSession.ContentDelegate {
                override fun onTitleChange(session: GeckoSession, title: String?) {
                    currentTitle = title ?: ""
                    listeners.forEach { it.onTitleChange(currentTitle) }
                }
            })
        }

        private fun ensureOpened() {
            if (!opened) {
                session.open(runtime)
                opened = true
            }
        }

        override fun loadUri(uri: String) {
            ensureOpened()
            currentUri = uri
            session.loadUri(uri)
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
                session.close()
                opened = false
            }
        }
    }
}

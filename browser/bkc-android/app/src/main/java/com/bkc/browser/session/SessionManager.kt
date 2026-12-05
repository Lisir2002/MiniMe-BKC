package com.bkc.browser.session

import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.EngineSession
import com.bkc.browser.engine.SessionListener

/**
 * 标签会话管理：维护一组 EngineSession，每个标签互相隔离。
 *
 * 对应桌面设计里"会话 = 内核实例 = 治理边界"的移动端形态——
 * 在这里每个标签是一个独立的 GeckoSession，切换标签即 attach 对应会话。
 */
class SessionManager(private val engine: BrowserEngine) {

    /** 一个标签：会话 + 展示状态。 */
    data class Tab(
        val id: Long,
        val session: EngineSession,
        var title: String = "新标签",
        var uri: String = BrowserEngine.HOME_URI,
    )

    private val tabs = mutableListOf<Tab>()
    private var activeIndex = 0
    private var seq = 0L
    private val listeners = mutableListOf<() -> Unit>()
    /** 切走当前标签前回调，用于抓取当前页缩略图。参数是即将失活的标签。 */
    private val beforeSwitchHooks = mutableListOf<(Tab) -> Unit>()
    /** 标签被关闭时回调（传 id），供外部清理缩略图缓存。 */
    private var onTabClosedHook: ((Long) -> Unit)? = null

    val activeTab: Tab? get() = tabs.getOrNull(activeIndex)
    val allTabs: List<Tab> get() = tabs.toList()

    /** 注册标签列表/激活项变化监听。 */
    fun addChangeListener(listener: () -> Unit) { listeners += listener }

    /** 注册"切走当前标签前"钩子（抓缩略图用）。 */
    fun addBeforeSwitchHook(hook: (Tab) -> Unit) { beforeSwitchHooks += hook }

    /** 注册标签关闭钩子（清理缩略图缓存用）。 */
    fun setOnTabClosedHook(hook: (Long) -> Unit) { onTabClosedHook = hook }

    private fun notifyChanged() = listeners.forEach { it() }

    /** 在切换 attach 之前通知外部抓当前页缩略图。 */
    private fun captureLeavingTab() {
        activeTab?.let { tab -> beforeSwitchHooks.forEach { runCatching { it(tab) } } }
    }

    /** 新建标签时可附加一个会话监听（用于进度条/历史等 UI 关注点）。 */
    fun newTab(uri: String = BrowserEngine.HOME_URI, extraListener: SessionListener? = null): Tab {
        val session = engine.createSession()
        val tab = Tab(id = ++seq, session = session, uri = uri)
        session.addListener(object : SessionListener {
            override fun onLocationChange(uri: String) {
                tab.uri = uri
                notifyChanged()
            }

            override fun onTitleChange(title: String) {
                tab.title = title.ifBlank { "新标签" }
                notifyChanged()
            }
        })
        if (extraListener != null) session.addListener(extraListener)
        // 切到新标签前，给即将失活的旧标签抓一张缩略图。
        if (tabs.isNotEmpty()) captureLeavingTab()
        tabs.add(tab)
        activeIndex = tabs.lastIndex
        // 关键顺序：先 attach（内部会 session.open + setSession），再加载内容。
        engine.attach(session)
        if (uri == BrowserEngine.HOME_URI) {
            // 首页用 Loader.data 直接加载 HTML，规避超长 data URI 白屏/闪退
            session.loadHome(com.bkc.browser.util.UrlUtils.homeHtml())
        } else {
            session.loadUri(uri)
        }
        notifyChanged()
        return tab
    }

    fun switchTo(index: Int) {
        if (index !in tabs.indices) return
        if (index != activeIndex) captureLeavingTab()
        activeIndex = index
        engine.attach(tabs[index].session)
        notifyChanged()
    }

    fun switchToId(id: Long) {
        val index = tabs.indexOfFirst { it.id == id }
        if (index >= 0) switchTo(index)
    }

    fun closeTab(index: Int) {
        if (index !in tabs.indices) return
        // 关闭的是当前标签时，失活前抓图（若关闭非当前标签则无需）。
        if (index == activeIndex) captureLeavingTab()
        val closed = tabs[index]
        onTabClosedHook?.invoke(closed.id)
        closed.session.close()
        tabs.removeAt(index)
        if (tabs.isEmpty()) {
            newTab()
        } else {
            if (activeIndex >= tabs.size) activeIndex = tabs.lastIndex
            engine.attach(tabs[activeIndex].session)
            notifyChanged()
        }
    }

    /** 恢复：冷启动时至少有一个标签。 */
    fun ensureAtLeastOne() {
        if (tabs.isEmpty()) newTab()
    }

    fun destroy() {
        tabs.forEach { it.session.close() }
        tabs.clear()
    }
}

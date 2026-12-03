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

    val activeTab: Tab? get() = tabs.getOrNull(activeIndex)
    val allTabs: List<Tab> get() = tabs.toList()

    /** 注册标签列表/激活项变化监听。 */
    fun addChangeListener(listener: () -> Unit) { listeners += listener }

    private fun notifyChanged() = listeners.forEach { it() }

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
        tabs[index].session.close()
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

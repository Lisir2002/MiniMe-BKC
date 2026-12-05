package com.bkc.browser.session

import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.EngineSession
import com.bkc.browser.engine.SessionListener

/**
 * 标签会话管理：维护一组 EngineSession，每个标签互相隔离。
 *
 * 对应桌面设计里"会话 = 内核实例 = 治理边界"的移动端形态——
 * 在这里每个标签是一个独立的 GeckoSession，切换标签即 attach 对应会话。
 *
 * 无痕浏览（rc28）：内核 GeckoView 的 usePrivateMode 只能在创建 session 时
 * 设定、open() 后不可切换。因此采用"双栈"设计：普通标签栈与隐私标签栈各自
 * 独立保存会话与导航状态，切换无痕模式即切换当前栈，不销毁页面，来回切换
 * 能恢复各自状态，实现真正的全局联动。
 */
class SessionManager(private val engine: BrowserEngine) {

    /** 一个标签：会话 + 展示状态。 */
    data class Tab(
        val id: Long,
        val session: EngineSession,
        var title: String = "新标签",
        var uri: String = BrowserEngine.HOME_URI,
        val isPrivate: Boolean = false,
    )

    /** 一个标签栈（普通 / 隐私各一份）。
     *  注意：id 计数器 seq 不在栈内，而由 SessionManager 全局统一分配，
     *  避免普通栈与隐私栈各自从 1 开始产生相同 id，导致 homeTabs/缩略图缓存串味。 */
    private class TabStack {
        val tabs = mutableListOf<Tab>()
        var activeIndex: Int = 0
    }

    private val normalStack = TabStack()
    private val privateStack = TabStack()
    private var currentStack: TabStack = normalStack
    private var seq = 0L

    /** 当前是否处于无痕模式。 */
    val isIncognito: Boolean get() = currentStack === privateStack

    private val listeners = mutableListOf<() -> Unit>()
    /** 新建标签时默认附加的会话监听（进度条/图层/历史等 UI 关注点）。
     *  由首次 newTab 传入并记住，供 setIncognito/closeTab 内部自动建标签时复用，
     *  避免新栈标签缺失 UI 监听导致进度条/图层同步失效。 */
    private var defaultExtraListener: SessionListener? = null
    /** 切走当前标签前回调，用于抓取当前页缩略图。参数是即将失活的标签。 */
    private val beforeSwitchHooks = mutableListOf<(Tab) -> Unit>()
    /** 标签被关闭时回调（传 id），供外部清理缩略图缓存。 */
    private var onTabClosedHook: ((Long) -> Unit)? = null

    val activeTab: Tab? get() = currentStack.tabs.getOrNull(currentStack.activeIndex)
    val allTabs: List<Tab> get() = currentStack.tabs.toList()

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

    /**
     * 切换全局无痕模式。切栈前抓当前标签缩略图，切栈后 attach 目标栈的活动会话。
     * 目标栈为空时自动建一个该模式的首页标签，保证任何模式至少一个标签。
     */
    fun setIncognito(enabled: Boolean) {
        if (enabled == isIncognito) return
        captureLeavingTab()
        currentStack = if (enabled) privateStack else normalStack
        if (currentStack.tabs.isEmpty()) {
            newTab(BrowserEngine.HOME_URI, null)
        } else {
            engine.attach(currentStack.tabs[currentStack.activeIndex].session)
            notifyChanged()
        }
    }

    /** 新建标签时可附加一个会话监听（用于进度条/历史等 UI 关注点）。 */
    fun newTab(uri: String = BrowserEngine.HOME_URI, extraListener: SessionListener? = null): Tab {
        val stack = currentStack
        val privateMode = stack === privateStack
        // 记住首次传入的 UI 监听，供内部自动建标签（切模式/关到空）复用。
        if (extraListener != null) defaultExtraListener = extraListener
        val effectiveListener = extraListener ?: defaultExtraListener
        val session = engine.createSession(privateMode)
        val tab = Tab(id = ++seq, session = session, uri = uri, isPrivate = privateMode)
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
        if (effectiveListener != null) session.addListener(effectiveListener)
        // 切到新标签前，给即将失活的旧标签抓一张缩略图。
        if (stack.tabs.isNotEmpty()) captureLeavingTab()
        stack.tabs.add(tab)
        stack.activeIndex = stack.tabs.lastIndex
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
        val stack = currentStack
        if (index !in stack.tabs.indices) return
        if (index != stack.activeIndex) captureLeavingTab()
        stack.activeIndex = index
        engine.attach(stack.tabs[index].session)
        notifyChanged()
    }

    fun switchToId(id: Long) {
        val index = currentStack.tabs.indexOfFirst { it.id == id }
        if (index >= 0) switchTo(index)
    }

    fun closeTab(index: Int) {
        val stack = currentStack
        if (index !in stack.tabs.indices) return
        // 关闭的是当前标签时，失活前抓图（若关闭非当前标签则无需）。
        if (index == stack.activeIndex) captureLeavingTab()
        val closed = stack.tabs[index]
        onTabClosedHook?.invoke(closed.id)
        closed.session.close()
        stack.tabs.removeAt(index)
        if (stack.tabs.isEmpty()) {
            newTab()
        } else {
            if (stack.activeIndex >= stack.tabs.size) stack.activeIndex = stack.tabs.lastIndex
            engine.attach(stack.tabs[stack.activeIndex].session)
            notifyChanged()
        }
    }

    /** 恢复：冷启动时至少有一个标签。 */
    fun ensureAtLeastOne() {
        if (currentStack.tabs.isEmpty()) newTab()
    }

    fun destroy() {
        (normalStack.tabs + privateStack.tabs).forEach { it.session.close() }
        normalStack.tabs.clear()
        privateStack.tabs.clear()
    }
}

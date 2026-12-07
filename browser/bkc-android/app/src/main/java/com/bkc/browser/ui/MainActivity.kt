package com.bkc.browser.ui

import android.content.Intent
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.LinearLayoutManager
import com.bkc.browser.BkcApplication
import com.bkc.browser.R
import com.bkc.browser.data.BrowserData
import com.bkc.browser.databinding.ActivityMainBinding
import com.bkc.browser.engine.BkcDiagnostics
import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.SessionListener
import com.bkc.browser.log.BkcLogger
import com.bkc.browser.session.SessionManager
import com.bkc.browser.util.SearchEngineDef
import com.bkc.browser.util.SearchEngines
import com.bkc.browser.util.UrlUtils

class MainActivity : AppCompatActivity() {

    private companion object {
        const val TAG = "MainActivity"
    }

    private lateinit var binding: ActivityMainBinding
    private lateinit var engine: BrowserEngine
    private lateinit var sessions: SessionManager
    private lateinit var data: BrowserData
    private lateinit var tabAdapter: TabAdapter
    private lateinit var windowAdapter: WindowAdapter
    private lateinit var libraryPage: LibraryPage

    /** 全屏搜索页（复刻视频设计）：手动 inflate 挂到根容器最上层。 */
    private lateinit var searchPageBinding: com.bkc.browser.databinding.PageSearchBinding

    private val homeTabs = mutableSetOf<Long>()
    private var webMode = true

    /** 最近一次用户输入的搜索词，切换引擎时复用，避免把上一引擎的 URL 当成关键词。 */
    private var currentQuery: String = ""

    /**
     * 切换引擎发起搜索时的目标结果页 URL（确定是搜索页）。
     * 抖音是 SPA + 风控站点，加载完成后常发生客户端路由/window.open 跳转，
     * 使 tab.uri 偏离 /search，onPageStop 若直接按它判定会误隐藏引擎行。
     * 记住目标 URL，仅用于本次搜索的首次 onPageStop 校正，用完即清，
     * 不影响后续点进结果网页时按真实 URL 隐藏引擎行。
     */
    private var pendingEngineSearchUri: String? = null

    /**
     * 粘性引擎搜索会话：标签ID -> 发起搜索时的目标结果页 URL。
     *
     * 根因（rc40 录屏 1000058407）：抖音是 SPA，搜索结果页加载后内部会不断跳转
     * （滚动加载、客户端路由、hash 变化），每次 onLocationChange 都会 notifyChanged →
     * refreshTabs → syncLayer → updateEngineBar(tab.uri)。跳变后的 tab.uri 已偏离 /search，
     * isSearchResultsPage 判 false → 引擎行被隐藏；而 pendingEngineSearchUri 只在首次
     * onPageStop 用一次就清空，后续没有兜底，引擎行就永久消失（录屏里时隐时现）。
     *
     * 修复：按标签记住"正处于某引擎搜索结果页"这一事实。只要该标签还停留在这次搜索的
     * 目标站点内，就持续显示引擎行，不受 SPA 跳变影响。只有用户主动导航到站外
     * （点进具体结果网页，host 变化）或切到别的标签时才清除，此时引擎行按真实 URL 隐藏。
     */
    private val engineSearchTabs = mutableMapOf<Long, String>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // targetSdk 35 默认 edge-to-edge，内容会绘制到状态栏后面导致顶栏与状态栏重叠。
        // 显式让 DecorView 为系统栏预留空间，顶栏不再压住状态栏时间/电量。
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, true)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        // Android 15(targetSdk 35) 强制 edge-to-edge，setDecorFitsSystemWindows(true) 会被忽略。
        // 用 insets 兜底：把状态栏高度作为根布局顶部内边距，顶栏不再压住时间/电量。
        // 若上一行已生效，则此处 insets.statusBars.top 为 0，不会重复加。
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(binding.root) { v, insets ->
            val statusTop =
                insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.statusBars()).top
            v.setPadding(v.paddingLeft, statusTop, v.paddingRight, v.paddingBottom)
            insets
        }

        engine = BkcApplication.from(application).obtainEngine()
        data = BrowserData(this)
        sessions = SessionManager(engine)

        binding.contentContainer.addView(engine.view)

        setupTabs()
        setupUrlBar()
        setupNavigation()
        setupBookmark() // 顶部收藏按钮：接上收藏/取消收藏监听（此前在隐藏容器从未启用）
        setupHome()
        setupMenu()
        setupWindows()

        // 收藏/历史独立页面：手动 inflate 挂到根容器最上层（覆盖层），
        // 避免 <include> 与 ViewBinding 的不确定性；点击条目回传壳层加载。
        val libBinding = com.bkc.browser.databinding.PageLibraryBinding.inflate(
            layoutInflater, binding.root, false,
        )
        binding.root.addView(libBinding.root)
        libraryPage = LibraryPage(libBinding, data) { url ->
            sessions.activeTab?.let { markWeb(it.id) }
            sessions.activeTab?.session?.loadUri(url)
            showBrowse()
        }

        // 全屏搜索页：手动 inflate 挂到根容器最上层，点击搜索框时覆盖显示。
        searchPageBinding = com.bkc.browser.databinding.PageSearchBinding.inflate(
            layoutInflater, binding.root, false,
        )
        binding.root.addView(searchPageBinding.root)
        searchPageBinding.root.visibility = View.GONE
        setupSearchPage()

        sessions.addChangeListener { refreshTabs() }

        // 切走当前标签前抓取真实缩略图；关闭标签时清理缓存。
        sessions.addBeforeSwitchHook { leaving ->
            if (leaving.id in homeTabs || leaving.uri == BrowserEngine.HOME_URI) {
                // 首页是原生层，运行时抓图不可靠；用稳定的自绘缩略插画。
                TabThumbnailCache.putArtwork(leaving.id, TabThumbnailCache.homeArtwork(this))
            } else {
                // 普通网页：内核缩放抓图（put 内置空白检测 + 缩放）。
                // 关键：异步回调时可能已切到别的标签，必须校验 id 仍是目标，
                // 否则会把新标签的画面存到旧标签名下（张冠李戴）。
                val targetId = leaving.id
                engine.captureThumbnail(targetId) { bitmap ->
                    if (sessions.activeTab?.id == targetId) {
                        TabThumbnailCache.put(targetId, bitmap)
                    }
                }
            }
        }
        sessions.setOnTabClosedHook { id -> TabThumbnailCache.remove(id) }

        val incoming = intent?.data?.toString()
        if (incoming != null && incoming.startsWith("http")) {
            sessions.newTab(incoming, uiSessionListener).also { markWeb(it.id) }
        } else {
            sessions.newTab(UrlUtils.aboutHome(), uiSessionListener).also { markHome(it.id) }
        }
        BkcLogger.i(TAG, "MainActivity.onCreate done, tabs=${sessions.allTabs.size}")
    }

    private fun isHomeTab(): Boolean {
        val tab = sessions.activeTab ?: return false
        val uri = tab.uri
        // 首页用 Loader.data 加载，uri 会变成 data:text/html…，不能只认 about:home。
        // 加 data:/about: 兜底，避免 homeTabs 集合被后台标签回调污染后误判为网页 → 白屏。
        return tab.id in homeTabs || uri == BrowserEngine.HOME_URI ||
            uri.startsWith("data:") || uri.startsWith("about:home")
    }

    private fun markHome(id: Long) { homeTabs.add(id) }
    private fun markWeb(id: Long) { homeTabs.remove(id) }

    /**
     * 新建首页标签的统一入口：先清掉共享的搜索框文本与 currentQuery，
     * 否则新标签会继承上一个标签的搜索关键词；同时收起输入法。
     */
    private fun newHomeTab() {
        binding.homeSearch.setText("")
        currentQuery = ""
        hideKeyboard()
        sessions.newTab(UrlUtils.aboutHome(), uiSessionListener).also { markHome(it.id) }
    }

    /** 收起软键盘（含对话框输入框），页面跳转/新建标签时调用。 */
    private fun hideKeyboard() {
        val imm = getSystemService(android.content.Context.INPUT_METHOD_SERVICE)
            as android.view.inputmethod.InputMethodManager
        val token = currentFocus?.windowToken ?: binding.root.windowToken
        imm.hideSoftInputFromWindow(token, 0)
        binding.root.clearFocus()
        binding.homeSearch.clearFocus()
    }

    /**
     * 切换全局无痕模式。内核 private mode 只能在建 session 时设定，
     * 因此由 SessionManager 切"双栈"实现，无需重建当前页面即可全局联动。
     */
    private fun toggleIncognito() {
        val turningOn = !sessions.isIncognito
        sessions.setIncognito(turningOn)
        refreshIncognitoUi()
        Toast.makeText(
            this,
            if (turningOn) R.string.msg_incognito_on else R.string.msg_incognito_off,
            Toast.LENGTH_SHORT,
        ).show()
        // 切换栈后活动标签已变化，强制刷新图层/地址栏/标签列表。
        refreshTabs()
    }

    /** 无痕态视觉联动：窗口标题、无痕入口文字、菜单项文字随模式变化。 */
    private fun refreshIncognitoUi() {
        val inc = sessions.isIncognito
        binding.windowTitleLabel.setText(
            if (inc) R.string.win_incognito_title else R.string.windows_title,
        )
        val incLabel = getString(if (inc) R.string.win_incognito_exit else R.string.win_incognito)
        // btnWinIncognito 的文字是其 LinearLayout 内第二个子 View（TextView）。
        (binding.btnWinIncognito.getChildAt(1) as? android.widget.TextView)?.text = incLabel
        val menuLabel = getString(
            if (inc) R.string.win_incognito_exit else R.string.home_item_incognito,
        )
        (binding.itemIncognito.getChildAt(1) as? android.widget.TextView)?.text = menuLabel
        // 标签按钮图标：无痕模式换成幽灵图标，普通模式恢复层叠卡片图标。
        // 角标（navTabCount）两模式统一浅蓝，不随模式变化。
        binding.navTabsIcon.setImageResource(
            if (inc) R.drawable.ic_h_incognito else R.drawable.ic_tabs_stack,
        )
    }

    /**
     * 网页加载完成后，为当前活动标签抓一张小缩略图。
     * 不再只在"切走时"抓——否则标签一直不切走就永远没有缩略图。
     * 异步回调校验 id：若期间已切到别的标签则丢弃，避免张冠李戴。
     */
    private fun captureActiveThumb(tabId: Long) {
        if (sessions.activeTab?.id != tabId) return
        val tab = sessions.activeTab ?: return
        if (tab.id in homeTabs || tab.uri == BrowserEngine.HOME_URI) {
            TabThumbnailCache.putArtwork(tabId, TabThumbnailCache.homeArtwork(this))
            return
        }
        // 稍等一帧，确保 compositor 已把新页面绘出，避免抓到过渡空白。
        binding.root.postDelayed({
            if (sessions.activeTab?.id != tabId) return@postDelayed
            engine.captureThumbnail(tabId) { bitmap ->
                if (sessions.activeTab?.id == tabId) TabThumbnailCache.put(tabId, bitmap)
            }
        }, 250)
    }

    private fun showHome() {
        binding.browseLayer.visibility = View.GONE
        binding.homeLayer.visibility = View.VISIBLE
        binding.searchLayer.visibility = View.VISIBLE
        binding.homeTabCount.text = sessions.allTabs.size.toString()
        closeMenu()
    }

    private fun showBrowse() {
        binding.homeLayer.visibility = View.GONE
        binding.searchLayer.visibility = View.GONE
        binding.browseLayer.visibility = View.VISIBLE
        closeMenu()
        // 引擎栏不在每次 showBrowse 时切换（导航中间态会频繁调用本方法，
        // 造成 GeckoView 视口抖动与点击落空）。统一在 onPageStop 加载完成后校正。
    }

    /**
     * 引擎快捷栏只在“搜索引擎结果页”显示。
     * 点进具体结果网页后，即使仍在 browseLayer，也隐藏这一行，把空间还给内容。
     *
     * 关键修复（rc30）：始终以“当前活动标签的真实 uri”为准，不依赖导航回调参数
     * （回调可能来自后台标签或加载中间态）。且只在可见性真正变化时 setVisibility，
     * 避免 contentContainer 反复 resize 导致 GeckoView 视口抖动、点击落空。
     */
    /**
     * 统一决策引擎行显示。
     * - 若活动标签记有粘性引擎搜索会话，且当前 URL 仍停留在该搜索目标站点内
     *   （抖音 SPA 的路由/hash 跳变都还在 douyin.com 域内），强制显示引擎行；
     * - 否则按给定 URL / 活动标签真实 URL 判定是否为搜索结果页。
     * 这样既修抖音 SPA 跳变误隐，又不影响"点进具体结果网页后隐藏引擎行"。
     */
    private fun updateEngineBar(uri: String? = null) {
        val tab = sessions.activeTab
        val realUri = uri ?: tab?.uri
        val sticky = tab?.id?.let { engineSearchTabs[it] }
        val withinStickySite = sticky != null && realUri != null &&
            UrlUtils.sameHost(sticky, realUri)
        val want = if (withinStickySite || SearchEngines.isSearchResultsPage(realUri)) {
            View.VISIBLE
        } else {
            View.GONE
        }
        if (binding.engineBar.visibility != want) {
            binding.engineBar.visibility = want
        }
    }

    private fun syncLayer() {
        if (isHomeTab()) {
            showHome()
            // 回到内建首页说明已彻底离开搜索，清掉该标签的粘性会话。
            sessions.activeTab?.id?.let { engineSearchTabs.remove(it) }
            updateEngineBar(null)
        } else {
            showBrowse()
            updateEngineBar(sessions.activeTab?.uri)
        }
    }

    private fun setupTabs() {
        tabAdapter = TabAdapter(
            onSelect = { id -> sessions.switchToId(id) },
            onClose = { id ->
                engineSearchTabs.remove(id)
                val idx = sessions.allTabs.indexOfFirst { it.id == id }
                if (idx >= 0) sessions.closeTab(idx)
            },
        )
        binding.tabRecycler.layoutManager =
            LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false)
        binding.tabRecycler.adapter = tabAdapter
        binding.btnNewTab.setOnClickListener { newHomeTab() }
    }

    private fun refreshTabs() {
        val active = sessions.activeTab
        tabAdapter.submit(sessions.allTabs, active?.id ?: -1)
        active?.let { tab ->
            if (binding.urlBar.text.toString() != tab.uri) {
                binding.urlBar.setText(tab.uri)
            }
            updateStar(tab.uri)
        }
        refreshNavButtons()
        val tabCount = sessions.allTabs.size
        // 数量徽标：单标签也显示（用户要求始终显示当前标签数）。
        binding.navTabCount.text = tabCount.toString()
        binding.navTabCount.visibility = View.VISIBLE
        binding.homeTabCount.text = tabCount.toString()
        val baseTitle = active?.title?.takeIf { it.isNotBlank() } ?: getString(R.string.app_name)
        // 无痕态全局标识：主界面地址栏标题带"无痕"前缀，一眼可辨当前模式。
        binding.navAddress.text = if (sessions.isIncognito) "无痕 · $baseTitle" else baseTitle
        if (binding.windowManager.visibility == View.VISIBLE) {
            windowAdapter.submit(sessions.allTabs, active?.id ?: -1, homeTabs)
            binding.windowCount.text = getString(R.string.win_tab_count, sessions.allTabs.size)
            refreshWindowChrome()
        }
        syncLayer()
    }

    /** 统一同步前进/后退按钮可用态，避免每个回调点各写一遍导致状态不一致。 */
    private fun refreshNavButtons() {
        val session = sessions.activeTab?.session
        binding.btnBack.isEnabled = session?.canGoBack == true
        binding.btnForward.isEnabled = session?.canGoForward == true
    }

    private fun setupUrlBar() {
        val go = { view: android.widget.TextView ->
            navigate(view.text.toString())
            view.clearFocus()
        }
        binding.urlBar.setOnEditorActionListener { view, actionId, event ->
            val isGo = actionId == EditorInfo.IME_ACTION_GO ||
                (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)
            if (isGo) { go(view); true } else false
        }
        binding.homeSearch.setOnEditorActionListener { view, actionId, event ->
            val isGo = actionId == EditorInfo.IME_ACTION_SEARCH ||
                actionId == EditorInfo.IME_ACTION_GO ||
                (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)
            if (isGo) { go(view); true } else false
        }
        // 首页搜索框点击弹出与网页地址栏一致的动画面板，两处体验统一。
        binding.homeSearchField.setOnClickListener { showAddressInput() }
        // 内层 EditText 同样注册监听（根因修复）：
        // homeSearch 占 homeSearchField 的大部分宽度（layout_weight=1）。rc36 起内层被设为
        // clickable=false/focusable=false、监听移到外层容器，但 EditText 的 Editor 触摸处理
        // 并不严格依赖 clickable 标志，仍可能消费 ACTION_DOWN，导致外层 OnClick 不触发，
        // 表现为"首页搜索框点击无响应"（网页页 navAddress 是单个 TextView，无此问题）。
        // 两处都注册即可保证无论事件被谁消费都能打开搜索页。
        binding.homeSearch.setOnClickListener { showAddressInput() }
    }

    private fun navigate(input: String) {
        if (input.isBlank()) return
        // 搜索/跳转发生即收起输入法：用户已确认输入，键盘应让出页面空间。
        hideKeyboard()
        // 用户从搜索框/地址栏手动提交新地址，视为离开原引擎搜索会话，先清除。
        sessions.activeTab?.id?.let { engineSearchTabs.remove(it) }
        val word = input.trim()
        val uri = UrlUtils.resolve(word, data.searchEngine)
        // 只有“搜索词”才更新 currentQuery；输入 URL 时保留上一次的搜索词。
        if (!looksLikeUrl(word)) currentQuery = word
        BkcLogger.breadcrumb("UI: navigate ${word.take(60)}")
        val tab = sessions.activeTab
        if (uri == BrowserEngine.HOME_URI) {
            if (tab != null) markHome(tab.id)
            tab?.session?.loadHome(UrlUtils.homeHtml())
            showHome()
        } else {
            if (tab != null) markWeb(tab.id)
            // 【rc42】搜索框提交的搜索也记录目标 URL + 粘性会话，与 searchWith 对称：
            // onPageStop 用目标结果页判定（target 优先），不再受加载中 tab.uri 波动影响。
            // 网页内换词搜索（commitSearchPage -> navigate）正是录屏 f_014-017 的路径。
            if (SearchEngines.isSearchResultsPage(uri)) {
                pendingEngineSearchUri = uri
                if (tab != null) engineSearchTabs[tab.id] = uri
            }
            tab?.session?.loadUri(uri)
            showBrowse()
        }
    }

    private fun setupNavigation() {
        // 前进/后退加边界判断：不可用时点击是空操作，且记日志便于诊断。
        binding.btnBack.setOnClickListener {
            val session = sessions.activeTab?.session
            if (session?.canGoBack == true) {
                BkcLogger.breadcrumb("UI: goBack")
                session.goBack()
            }
        }
        binding.btnForward.setOnClickListener {
            val session = sessions.activeTab?.session
            if (session?.canGoForward == true) {
                BkcLogger.breadcrumb("UI: goForward")
                session.goForward()
            }
        }
        binding.btnReload.setOnClickListener { sessions.activeTab?.session?.reload() }
        binding.btnHome.setOnClickListener {
            BkcLogger.breadcrumb("UI: home button")
            sessions.activeTab?.let { markHome(it.id) }
            sessions.activeTab?.session?.loadHome(UrlUtils.homeHtml())
            showHome()
        }
        // “更多菜单”按钮打开菜单面板；多窗口由独立的网格按钮承载，二者不再混淆。
        binding.btnMenu.setOnClickListener { openMenu() }
        // 标签页按钮：短按进入多窗口页；长按弹出快捷菜单（新建/关闭当前/管理）。
        binding.btnWindowsNav.setOnClickListener { openWindows() }
        binding.btnWindowsNav.setOnLongClickListener {
            showTabQuickMenu()
            true
        }
        // 顶部搜索组合与提问卡片已移除；底部地址栏点击后弹出输入框完成搜索/网址输入。
        binding.navAddress.setOnClickListener { showAddressInput() }

        setupQuickEngines()
    }

    private fun setupQuickEngines() {
        // 六个入口顺序与 SearchEngines.ALL 一致：360 / 百度 / 抖音 / Bing / 搜狗 / 谷歌
        val containers = listOf(
            binding.qSo360, binding.qBaidu, binding.qDouyin,
            binding.qBing, binding.qSogou, binding.qGoogle,
        )
        // 原生 favicon 加载失败时回退的自绘图标（仅这 6 个引擎图标可联网，其余仍自绘）。
        val fallbacks = listOf(
            R.drawable.ic_q_360, R.drawable.ic_q_baidu, R.drawable.ic_q_douyin,
            R.drawable.ic_q_bing, R.drawable.ic_q_sogou, R.drawable.ic_q_google,
        )
        val icons = listOf(
            binding.qIcon360, binding.qIconBaidu, binding.qIconDouyin,
            binding.qIconBing, binding.qIconSogou, binding.qIconGoogle,
        )
        containers.forEachIndexed { index, container ->
            val engine = SearchEngines.ALL[index]
            container.setOnClickListener { searchWith(engine) }
            EngineIconLoader.load(engine.key, engine.faviconUrl, fallbacks[index], icons[index])
        }
    }

    /**
     * 用指定引擎搜索“当前关键词”。
     * 修复：此前直接取地址栏文本，而地址栏被回填为当前 URL，导致切换引擎时
     * 把上一引擎的 search URL 当成关键词（如搜狗搜索“https://cn.bing.com/search?q=…”）。
     */
    private fun searchWith(engine: SearchEngineDef) {
        // 切换引擎搜索即视为一次跳转，收起输入法。
        hideKeyboard()
        data.searchEngine = engine.searchUrl
        val word = currentSearchWord()
        if (word.isBlank()) {
            showAddressInput(engine)
            return
        }
        currentQuery = word
        BkcLogger.breadcrumb("UI: engine ${engine.key} search ${word.take(40)}")
        val uri = engine.buildQuery(word)
        // 记录目标结果页 URL：抖音等 SPA/风控站点加载后 URL 会偏离 /search，
        // onPageStop 首次校正据此判定，避免切换引擎时引擎行被误隐藏。
        pendingEngineSearchUri = uri
        // 记录粘性引擎搜索会话：抖音等 SPA 搜索页内部路由跳变不再误隐藏引擎行。
        val tab = sessions.activeTab
        if (tab != null) {
            markWeb(tab.id)
            engineSearchTabs[tab.id] = uri
        }
        tab?.session?.loadUri(uri)
        showBrowse()
    }

    /** 关键词来源优先级：当前结果页 URL 解析 > 首页输入框 > 最近一次输入。 */
    private fun currentSearchWord(): String {
        val fromUrl = UrlUtils.extractSearchQuery(sessions.activeTab?.uri ?: "")
        if (fromUrl.isNotBlank()) {
            currentQuery = fromUrl
            return fromUrl
        }
        val fromHome = binding.homeSearch.text.toString().trim()
        if (fromHome.isNotBlank() && isHomeTab()) {
            currentQuery = fromHome
            return fromHome
        }
        return currentQuery.trim()
    }

    private fun looksLikeUrl(text: String): Boolean =
        text.startsWith("http", true) || text.startsWith("about:", true) ||
            text.startsWith("file:", true) || text.startsWith("data:", true) ||
            text.startsWith("bkc:", true) ||
            (text.contains(".") && !text.contains(" "))

    /**
     * 点击搜索框（网页地址栏 / 首页搜索框）打开全屏搜索页。
     * 复刻视频设计：顶部返回 + 描边输入框 + 搜索按钮，下方搜索历史/本地联想。
     * 搜索行为（URL 直接跳转 / 关键词走当前引擎）完全沿用原逻辑，未做改动。
     * [engine] 非空表示由引擎快捷入口触发，提交时用该引擎；否则用当前默认引擎。
     */
    private var searchPageEngine: SearchEngineDef? = null

    /**
     * 搜索页动画令牌。
     * 根因修复（首页点击搜索框无响应）：旧实现用 ViewPropertyAnimator.withEndAction 在退场动画结束时置 GONE，
     * 若在退场动画未结束时再次点击搜索框（重新 show），旧的 endAction 仍会在新动画结束后把搜索页置 GONE——
     * 表现为"点了没反应"；更严重时第二次 withEndAction 会抛
     * IllegalStateException("Previously set end action is not yet run") 直接打断点击。
     * 改为：令牌递增使上一次关闭的延迟回调失效；且不使用 withEndAction，避免异常。
     */
    private var searchPageAnimToken = 0
    private var searchPageOpen = false
    /** 网页入口（无引擎快捷）打开搜索页时：输入框留空待填写，下方展示"当前网页"卡片。 */
    private var searchPageShowCard = false

    private fun showAddressInput(engine: SearchEngineDef? = null) {
        BkcLogger.breadcrumb("UI: showAddressInput engine=${engine?.label ?: "default"}")
        searchPageEngine = engine
        // 令牌 +1 让上一次关闭的延迟 GONE 失效，保证"再次点击一定能打开"。
        searchPageAnimToken++
        searchPageOpen = true
        val openToken = searchPageAnimToken

        // —— 第 1 步：先让页面可见并处于稳定初态。
        // 关键：显示必须与"内容刷新"解耦。rc38 曾把 refreshSearchPanelState() 放在显示之前，
        // 一旦面板刷新抛异常，后面的 VISIBLE / 动画 / 聚焦 / 弹键盘全部被跳过，表现为
        // "点了没动画、输入框不聚焦、输入法不弹"。这里把显示提前，任何内容异常都不再阻断。
        val root = searchPageBinding.root
        root.visibility = View.VISIBLE
        root.alpha = 0f
        root.translationY = 24f

        // —— 第 2 步：内容准备（网页卡片 / 面板），单独 try-catch，失败只影响面板不影响显示。
        val fromWeb = engine == null && !isHomeTab()
        searchPageShowCard = fromWeb
        try {
            if (fromWeb) {
                val tab = sessions.activeTab
                val title = tab?.title?.takeIf { it.isNotBlank() && it != "新标签" }
                    ?: getString(R.string.app_name)
                val url = tab?.uri?.takeIf { it.isNotBlank() && !it.startsWith("data:") }
                    ?: "—"
                searchPageBinding.searchCurrentTitle.text = title
                searchPageBinding.searchCurrentUrl.text = url
            }
            val input = searchPageBinding.searchInput
            // 不要用 TYPE_TEXT_VARIATION_URI：多数中文输入法见到 URI 变体会强制切英文键盘，
            // 直接输入中文搜索词体验很差。用普通文本类型，网址照样能输入。
            input.inputType = android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
            // 无论首页还是网页，打开搜索页时输入框都留空待填写。
            input.setText("")
            input.setSelection(0)
            refreshSearchPanelState()
        } catch (t: Throwable) {
            // 面板刷新失败不能阻断搜索页显示与聚焦；降级为历史面板并如实记录。
            BkcLogger.e(TAG, "refreshSearchPanelState failed, fallback to history", t)
            searchPageBinding.searchCurrentPageCard.visibility = View.GONE
            searchPageBinding.searchSuggestList.visibility = View.GONE
            searchPageBinding.searchHistoryPanel.visibility = View.VISIBLE
        }

        // —— 第 3 步：进场动画。用 postDelayed 兜底强制归位，避免动画被打断时 alpha 卡在 0
        // 导致整页透明（同样表现为"没动画、点不到输入框"）。
        root.animate()
            .alpha(1f).translationY(0f).setDuration(220)
            .setInterpolator(android.view.animation.DecelerateInterpolator()).start()
        root.postDelayed({
            if (openToken == searchPageAnimToken && searchPageOpen) {
                root.alpha = 1f
                root.translationY = 0f
            }
        }, 260)

        // —— 第 4 步：聚焦 + 弹键盘。必须等 view 完成 attach/measure 后再做，
        // 同帧 requestFocus + SHOW_IMPLICIT 在多数机型上会被系统直接忽略。
        root.post {
            if (!searchPageOpen || openToken != searchPageAnimToken) return@post
            searchPageBinding.searchInput.focusAndShowKeyboard()
            BkcLogger.breadcrumb("UI: searchInput focused")
        }
    }

    /** 关闭全屏搜索页（带退场动画），并收起输入法。 */
    private fun closeSearchPage() {
        if (!searchPageOpen) {
            // 状态与可见性兜底对齐：若曾因异常路径出现"未标记打开但覆盖层仍可见"，
            // 强制隐藏，避免残留透明层拦截全屏点击（表现为首页/网页点击无响应）。
            if (::searchPageBinding.isInitialized &&
                searchPageBinding.root.visibility == View.VISIBLE
            ) {
                searchPageBinding.root.animate().cancel()
                searchPageBinding.root.visibility = View.GONE
                searchPageBinding.root.alpha = 1f
                searchPageBinding.root.translationY = 0f
            }
            return
        }
        searchPageOpen = false
        val token = ++searchPageAnimToken
        hideKeyboard()
        searchPageEngine = null
        val root = searchPageBinding.root
        root.animate()
            .alpha(0f).translationY(16f).setDuration(180)
            .setInterpolator(android.view.animation.AccelerateInterpolator()).start()
        // 用延迟回调替代 withEndAction：令牌校验确保只有"仍为关闭态"才真正置 GONE。
        // 若期间被重新打开（令牌变化 / searchPageOpen=true），此回调自动失效。
        root.postDelayed({
            if (token == searchPageAnimToken && !searchPageOpen) {
                root.visibility = View.GONE
                root.alpha = 1f
                root.translationY = 0f
            }
        }, 200)
    }

    /**
     * 让输入框真正拿到焦点并弹出软键盘。
     * - requestFocus(FOCUS_DOWN)：确保焦点落在输入框而非容器。
     * - SHOW_FORCED：SHOW_IMPLICIT 在页面刚显示、窗口尚未获得焦点时会被系统吞掉。
     * - 延迟二次重试：覆盖输入法首次未就绪的机型；校验搜索页仍处于打开态，避免关闭后误弹。
     */
    private fun android.widget.EditText.focusAndShowKeyboard() {
        isFocusable = true
        isFocusableInTouchMode = true
        requestFocus(android.view.View.FOCUS_DOWN)
        val imm = getSystemService(android.content.Context.INPUT_METHOD_SERVICE)
            as android.view.inputmethod.InputMethodManager
        imm.showSoftInput(this, android.view.inputmethod.InputMethodManager.SHOW_FORCED)
        postDelayed({
            if (!searchPageOpen || !isAttachedToWindow) return@postDelayed
            if (!hasFocus()) requestFocus(android.view.View.FOCUS_DOWN)
            imm.showSoftInput(this, android.view.inputmethod.InputMethodManager.SHOW_FORCED)
        }, 160)
    }

    // ===== 全屏搜索页（复刻视频设计） =====

    private fun setupSearchPage() {
        // 返回
        searchPageBinding.searchBack.setOnClickListener { closeSearchPage() }
        // 点击输入框本身：兜底聚焦并弹键盘（覆盖自动聚焦被系统吞掉的机型）。
        searchPageBinding.searchInput.setOnClickListener {
            (it as android.widget.EditText).focusAndShowKeyboard()
        }
        // 清除输入
        searchPageBinding.searchClear.setOnClickListener {
            searchPageBinding.searchInput.setText("")
            searchPageBinding.searchInput.focusAndShowKeyboard()
        }
        // 麦克风：沿用现有语音搜索占位提示
        searchPageBinding.searchMic.setOnClickListener {
            Toast.makeText(this, R.string.msg_voice_search, Toast.LENGTH_SHORT).show()
        }
        // 搜索按钮
        searchPageBinding.searchGo.setOnClickListener { commitSearchPage() }
        // 输入回车
        searchPageBinding.searchInput.setOnEditorActionListener { _, actionId, event ->
            val isGo = actionId == EditorInfo.IME_ACTION_SEARCH ||
                actionId == EditorInfo.IME_ACTION_GO ||
                (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)
            if (isGo) { commitSearchPage(); true } else false
        }
        // 输入变化：切换历史面板 / 本地联想列表，控制清除按钮显隐
        searchPageBinding.searchInput.addTextChangedListener(
            object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: android.text.Editable?) {
                    refreshSearchPanelState()
                }
            },
        )
        // 清空历史
        searchPageBinding.searchHistoryClear.setOnClickListener {
            data.clearHistory()
            refreshHistoryChips()
            refreshSearchPanelState()
        }
        // 当前网页卡片：复制链接
        searchPageBinding.searchCopyLink.setOnClickListener {
            val url = searchPageBinding.searchCurrentUrl.text?.toString().orEmpty()
            if (url.isBlank() || url == "—") return@setOnClickListener
            val cm = getSystemService(android.content.Context.CLIPBOARD_SERVICE)
                as android.content.ClipboardManager
            cm.setPrimaryClip(android.content.ClipData.newPlainText("url", url))
            Toast.makeText(this, R.string.msg_link_copied, Toast.LENGTH_SHORT).show()
        }
        // 当前网页卡片：分享链接
        searchPageBinding.searchShareLink.setOnClickListener {
            val url = searchPageBinding.searchCurrentUrl.text?.toString().orEmpty()
            if (url.isBlank() || url == "—") return@setOnClickListener
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, url)
            }
            startActivity(Intent.createChooser(intent, getString(R.string.action_share)))
        }
    }

    /**
     * 根据入口与输入内容切换空态面板：
     * - 网页入口 + 输入为空 → 当前网页卡片（标题在上、链接在下 + 复制/分享）；
     * - 首页/引擎入口 + 输入为空 → 历史胶囊；
     * - 任意入口 + 输入非空 → 本地历史匹配列表。
     */
    private fun refreshSearchPanelState() {
        val text = searchPageBinding.searchInput.text?.toString()?.trim().orEmpty()
        searchPageBinding.searchClear.visibility =
            if (text.isEmpty()) View.GONE else View.VISIBLE
        if (text.isEmpty()) {
            searchPageBinding.searchSuggestList.visibility = View.GONE
            if (searchPageShowCard) {
                searchPageBinding.searchHistoryPanel.visibility = View.GONE
                searchPageBinding.searchCurrentPageCard.visibility = View.VISIBLE
            } else {
                searchPageBinding.searchCurrentPageCard.visibility = View.GONE
                searchPageBinding.searchHistoryPanel.visibility = View.VISIBLE
                refreshHistoryChips()
            }
        } else {
            searchPageBinding.searchCurrentPageCard.visibility = View.GONE
            searchPageBinding.searchHistoryPanel.visibility = View.GONE
            searchPageBinding.searchSuggestList.visibility = View.VISIBLE
            refreshSuggestions(text)
        }
    }

    /** 用本地历史重建搜索历史胶囊。 */
    private fun refreshHistoryChips() {
        val group = searchPageBinding.searchHistoryChips
        group.removeAllViews()
        val entries = data.history.take(12)
        if (entries.isEmpty()) {
            val tip = TextView(this).apply {
                text = getString(R.string.empty_search_history)
                textSize = 13f
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.bkc_gray))
                setPadding(0, 12, 0, 12)
            }
            group.addView(tip)
            return
        }
        entries.forEach { entry ->
            val label = if (entry.title.isNotBlank()) entry.title else entry.url
            val chip = com.google.android.material.chip.Chip(this).apply {
                text = label
                isCheckable = false
                isClickable = true
                chipBackgroundColor = android.content.res.ColorStateList.valueOf(
                    ContextCompat.getColor(this@MainActivity, R.color.bkc_canvas),
                )
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.bkc_graphite))
                textSize = 13f
                setOnClickListener {
                    searchPageBinding.searchInput.setText(entry.url)
                    searchPageBinding.searchInput.setSelection(entry.url.length)
                }
            }
            group.addView(chip)
        }
    }

    /** 用本地历史做前缀包含匹配，替代视频里的网络联想词（不额外消耗流量）。 */
    private fun refreshSuggestions(query: String) {
        val rv = searchPageBinding.searchSuggestList
        val q = query.lowercase()
        val matches = data.history
            .map { if (it.title.isNotBlank()) it.title to it.url else it.url to it.url }
            .filter { (label, _) -> label.lowercase().contains(q) }
            .take(10)
            .map { (label, url) -> label to url }
        if (matches.isEmpty()) {
            rv.adapter = null
            return
        }
        rv.layoutManager = androidx.recyclerview.widget.LinearLayoutManager(this)
        rv.adapter = object : androidx.recyclerview.widget.RecyclerView.Adapter<SuggestVH>() {
            override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): SuggestVH {
                val tv = TextView(parent.context).apply {
                    layoutParams = androidx.recyclerview.widget.RecyclerView.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                    )
                    textSize = 15f
                    setTextColor(ContextCompat.getColor(context, R.color.bkc_ink))
                    setPadding(48, 28, 48, 28)
                    background = androidx.core.content.ContextCompat.getDrawable(
                        context, android.R.drawable.list_selector_background,
                    )
                }
                return SuggestVH(tv)
            }
            override fun onBindViewHolder(holder: SuggestVH, position: Int) {
                val (label, url) = matches[position]
                val spannable = android.text.SpannableString(label)
                val start = label.lowercase().indexOf(q)
                if (start >= 0) {
                    spannable.setSpan(
                        android.text.style.ForegroundColorSpan(
                            ContextCompat.getColor(this@MainActivity, R.color.bkc_blue),
                        ),
                        start, start + query.length, android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
                    )
                }
                (holder.itemView as TextView).text = spannable
                holder.itemView.setOnClickListener {
                    searchPageBinding.searchInput.setText(url)
                    searchPageBinding.searchInput.setSelection(url.length)
                }
            }
            override fun getItemCount() = matches.size
        }
    }

    private class SuggestVH(view: View) : androidx.recyclerview.widget.RecyclerView.ViewHolder(view)

    /** 提交搜索页输入：URL 直接跳转，关键词走当前（或触发）引擎。 */
    private fun commitSearchPage() {
        val text = searchPageBinding.searchInput.text?.toString()?.trim().orEmpty()
        if (text.isEmpty()) return
        val eng = searchPageEngine
        if (eng != null && !looksLikeUrl(text)) {
            currentQuery = text
            searchPageEngine = null
            closeSearchPage()
            searchWith(eng)
        } else {
            closeSearchPage()
            navigate(text)
        }
    }

    private val uiSessionListener = object : SessionListener {
        override fun onProgress(progress: Int) {
            binding.progress.progress = progress
            binding.progress.visibility =
                if (progress in 1..99) View.VISIBLE else View.GONE
        }

        override fun onLocationChange(uri: String) {
            val tab = sessions.activeTab ?: return
            when {
                // 前进/后退回到内建首页：切回首页层，并隐藏只在结果页出现的引擎栏。
                uri == BrowserEngine.HOME_URI || uri.startsWith("data:") || uri.startsWith("about:home") -> {
                    markHome(tab.id)
                    showHome()
                    updateEngineBar(null)
                }
                uri.startsWith("http://") || uri.startsWith("https://") || uri.startsWith("file://") -> {
                    markWeb(tab.id)
                    showBrowse()
                    // 粘性会话清理：用户从引擎搜索结果页点进站外结果网页（host 变化），
                    // 说明已离开这次搜索，清除会话，让引擎行按真实 URL 正常隐藏。
                    // 抖音 SPA 站内路由/hash 跳变 host 不变，不会误清。
                    val sticky = engineSearchTabs[tab.id]
                    if (sticky != null && !UrlUtils.sameHost(sticky, uri)) {
                        engineSearchTabs.remove(tab.id)
                        BkcLogger.breadcrumb("UI: engine session cleared (left site) -> ${uri.take(60)}")
                    }
                    // 【rc42】通用兜底：任何路径（navigate 搜索框提交 / onNewTabRequested
                    // 网页内跳转 / 前进后退）到达搜索结果页时，都自动建立粘性会话。
                    // 旧实现只有 searchWith（点引擎图标）会记录目标 URL，导致"在网页里
                    // 换词搜索"这类路径无粘性会话，百度加载中回调同源首页 /s 之外的
                    // url 时引擎行被隐藏且不再恢复（录屏 f_014-017）。
                    if (SearchEngines.isSearchResultsPage(uri)) {
                        if (engineSearchTabs[tab.id] == null) {
                            engineSearchTabs[tab.id] = uri
                            BkcLogger.breadcrumb("UI: engine session auto-track -> ${uri.take(60)}")
                        }
                    }
                    // 关键：导航中间态不切换引擎栏。加载过程中 URL 会多次变化，
                    // 若此时反复 setVisibility，contentContainer（GeckoView）高度反复
                    // 变化 56dp，视口 reflow 会让用户点击落空、引擎栏停在错误状态。
                    // 统一在 onPageStop 加载完成后一次性校正。
                }
                else -> return
            }
            // 导航完成后立即同步前进/后退按钮：GeckoView 的 canGo* 回调可能晚于 location 变化。
            refreshNavButtons()
        }

        /**
         * 页面里 target="_blank" / window.open 的链接（如百度“大家还在搜”词条）。
         * 内核默认会丢弃这类新窗口请求，导致用户点击没反应。
         * 修复：在当前活动标签打开该链接——移动端浏览器的通用做法。
         */
        override fun onNewTabRequested(uri: String) {
            if (uri.isBlank()) return
            BkcLogger.breadcrumb("UI: new-tab request -> ${uri.take(80)}")
            val tab = sessions.activeTab ?: return
            markWeb(tab.id)
            tab.session.loadUri(uri)
            showBrowse()
        }

        override fun onPageStop(success: Boolean) {
            binding.progress.visibility = View.GONE
            // 加载失败不再弹 Toast 打断浏览（重定向/被拦截会导致误报），仅记录日志。
            if (!success) {
                BkcLogger.w(TAG, "page load stopped unsuccessfully: ${sessions.activeTab?.uri}")
            }
            val tab = sessions.activeTab ?: return
            // 无痕会话不写入历史（内核不落库，全靠壳层控制）。
            if (!tab.isPrivate) data.addHistory(tab.title, tab.uri)
            // 加载完成后一次性校正引擎栏：以当前标签真实 uri 为准，
            // 修复“搜索结果页因中间态 url 误判导致引擎行消失且不恢复”的问题。
            // 放在加载完成而非导航中间态，避免 GeckoView 视口反复 resize。
            //
            // 切换引擎搜索时，优先用发起搜索的目标 URL 判定：抖音等 SPA 加载完成后
            // URL 会跳离 /search，按 tab.uri 判定会把引擎行误隐藏。用完即清，
            // 之后点进具体结果网页仍按真实 uri 隐藏引擎行。
            val target = pendingEngineSearchUri
            pendingEngineSearchUri = null
            updateEngineBar(target ?: tab.uri)
            // 加载完成后为当前标签抓一张小缩略图。仅在成功时抓，且 captureActiveThumb
            // 内部再次校验活动标签 id，避免后台标签的回调污染当前缩略图。
            if (success) captureActiveThumb(tab.id)
        }

        // 直接以当前活动会话的真实状态为准，忽略回调参数（可能来自后台标签）。
        override fun onCanGoBackChanged(canGoBack: Boolean) {
            binding.btnBack.isEnabled = sessions.activeTab?.session?.canGoBack == true
        }

        override fun onCanGoForwardChanged(canGoForward: Boolean) {
            binding.btnForward.isEnabled = sessions.activeTab?.session?.canGoForward == true
        }
    }

    private fun setupBookmark() {
        binding.btnStar.setOnClickListener {
            val tab = sessions.activeTab ?: return@setOnClickListener
            if (data.isBookmarked(tab.uri)) {
                data.removeBookmark(tab.uri)
                updateStar(tab.uri)
                Toast.makeText(this, R.string.msg_bookmark_removed, Toast.LENGTH_SHORT).show()
            } else {
                data.addBookmark(tab.title, tab.uri)
                updateStar(tab.uri)
                Toast.makeText(this, R.string.msg_bookmark_added, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun updateStar(uri: String) {
        binding.btnStar.setImageResource(
            if (data.isBookmarked(uri)) R.drawable.ic_star_filled else R.drawable.ic_star,
        )
    }

    private fun setupHome() {
        updateMode(true)
        binding.tvModeWeb.setOnClickListener { updateMode(true) }
        binding.tvModeAi.setOnClickListener { updateMode(false) }

        binding.btnHomeMenu.setOnClickListener { openMenu() }
        binding.btnTabSwitch.setOnClickListener { openWindows() }

        binding.btnVoice.setOnClickListener {
            Toast.makeText(this, R.string.msg_voice_search, Toast.LENGTH_SHORT).show()
        }
        binding.btnCamera.setOnClickListener {
            Toast.makeText(this, R.string.msg_camera_search, Toast.LENGTH_SHORT).show()
        }
    }

    private fun modeIcon(active: Boolean): Drawable? =
        if (active) ContextCompat.getDrawable(this, R.drawable.ic_h_search) else null

    private fun updateMode(web: Boolean) {
        webMode = web
        binding.tvModeWeb.setTextColor(
            ContextCompat.getColor(this, if (web) R.color.bkc_blue else R.color.bkc_gray)
        )
        binding.tvModeAi.setTextColor(
            ContextCompat.getColor(this, if (web) R.color.bkc_gray else R.color.bkc_blue)
        )
        val d = modeIcon(web)
        d?.setBounds(0, 0, 24, 24)
        binding.tvModeWeb.setCompoundDrawables(d, null, null, null)
    }

    private fun showWindowList() {
        val tabs = sessions.allTabs
        val labels = tabs.mapIndexed { i, t -> "${i + 1}. ${t.title}" }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle(R.string.home_item_windows)
            .setItems(labels) { _, which -> sessions.switchToId(tabs[which].id) }
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun setupWindows() {
        windowAdapter = WindowAdapter(
            onSelect = { id ->
                sessions.switchToId(id)
                closeWindows()
            },
            onClose = { id ->
                engineSearchTabs.remove(id)
                val idx = sessions.allTabs.indexOfFirst { it.id == id }
                if (idx >= 0) sessions.closeTab(idx)
            },
            onLongAction = { id -> showTabActions(id) },
        ).also { adapter ->
            adapter.onEmptyChanged = { empty ->
                binding.windowEmpty.visibility = if (empty) View.VISIBLE else View.GONE
            }
        }
        binding.windowRecycler.layoutManager =
            androidx.recyclerview.widget.GridLayoutManager(this, 1)
        binding.windowRecycler.adapter = windowAdapter

        // 标签页搜索：按标题/网址过滤卡片。
        binding.windowSearch.addTextChangedListener(object : android.text.TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                windowAdapter.filter(s?.toString() ?: "")
            }
            override fun afterTextChanged(s: android.text.Editable?) {}
        })
        binding.btnWinNew.setOnClickListener { newHomeTab() }
        binding.btnWinIncognito.setOnClickListener { toggleIncognito() }
        binding.btnWinBack.setOnClickListener { closeWindows() }
        binding.btnWinClear.setOnClickListener {
            while (sessions.allTabs.size > 1) {
                sessions.closeTab(sessions.allTabs.lastIndex)
            }
            sessions.activeTab?.session?.loadHome(UrlUtils.homeHtml())
            sessions.activeTab?.let { markHome(it.id) }
            Toast.makeText(this, R.string.msg_win_cleared, Toast.LENGTH_SHORT).show()
        }
    }

    /** 长按标签卡片的批量操作：关闭其他 / 关闭全部（保留一个）。 */
    private fun showTabActions(id: Long) {
        val labels = arrayOf(
            getString(R.string.win_close_others),
            getString(R.string.win_close_all),
        )
        AlertDialog.Builder(this)
            .setTitle(displayTabTitle(id))
            .setItems(labels) { _, which ->
                when (which) {
                    0 -> {
                        // 关闭除长按目标以外的所有标签：每轮实时找索引，避免快照失效。
                        while (true) {
                            val idx = sessions.allTabs.indexOfFirst { it.id != id }
                            if (idx < 0 || sessions.allTabs.size <= 1) break
                            sessions.closeTab(idx)
                        }
                    }
                    1 -> {
                        while (sessions.allTabs.size > 1) {
                            sessions.closeTab(sessions.allTabs.lastIndex)
                        }
                    }
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun displayTabTitle(id: Long): String {
        val tab = sessions.allTabs.firstOrNull { it.id == id } ?: return getString(R.string.app_name)
        return if (id in homeTabs || tab.uri == BrowserEngine.HOME_URI || tab.uri.startsWith("data:")) {
            "首页"
        } else {
            tab.title.ifBlank { "新标签" }
        }
    }

    /** 长按标签页按钮的快捷菜单。 */
    private fun showTabQuickMenu() {
        val labels = arrayOf(
            getString(R.string.tab_quick_new),
            getString(R.string.tab_quick_close),
            getString(R.string.tab_quick_manage),
        )
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(R.string.tab_quick_title)
            .setItems(labels) { _, which ->
                when (which) {
                    0 -> newHomeTab()
                    1 -> {
                        if (sessions.allTabs.size <= 1) {
                            Toast.makeText(this, R.string.tab_last_one, Toast.LENGTH_SHORT).show()
                        } else {
                            sessions.activeTab?.let { tab ->
                                val idx = sessions.allTabs.indexOfFirst { it.id == tab.id }
                                if (idx >= 0) sessions.closeTab(idx)
                            }
                        }
                    }
                    2 -> openWindows()
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun openWindows() {
        closeMenu()
        // 当前标签一直显示着、还没被"切走"，进多窗口页时补抓一张真实缩略图。
        sessions.activeTab?.let { cur ->
            if (cur.id in homeTabs || cur.uri == BrowserEngine.HOME_URI) {
                TabThumbnailCache.putArtwork(cur.id, TabThumbnailCache.homeArtwork(this))
                windowAdapter.notifyDataSetChanged()
            } else {
                val targetId = cur.id
                engine.captureThumbnail(targetId) { bitmap ->
                    if (bitmap != null && sessions.activeTab?.id == targetId) {
                        TabThumbnailCache.put(targetId, bitmap)
                        windowAdapter.notifyDataSetChanged()
                    }
                }
            }
        }
        windowAdapter.submit(sessions.allTabs, sessions.activeTab?.id ?: -1, homeTabs)
        binding.windowCount.text = getString(R.string.win_tab_count, sessions.allTabs.size)
        binding.windowManager.visibility = View.VISIBLE
        refreshWindowChrome()
    }

    /** 多窗口页的响应式外壳：搜索框/空态/网格列数随标签数变化。 */
    private fun refreshWindowChrome() {
        val count = sessions.allTabs.size
        binding.windowRecycler.layoutManager =
            androidx.recyclerview.widget.GridLayoutManager(this, if (count <= 1) 1 else 2)
        binding.windowSearch.visibility = if (count >= 3) View.VISIBLE else View.GONE
    }

    private fun closeWindows() {
        closeMenu()
        // 关键：返回前必须按当前标签重新同步图层。
        // 在标签页里新建/关闭标签会切换 session，而 Gecko 对已加载 session 不会重发
        // location 回调，图层可能停留在 browseLayer；不 syncLayer 就会露出被盖住的
        // 空白 homeHtml（表现为"从标签页返回一片白"）。
        syncLayer()
        binding.windowManager.visibility = View.GONE
    }

    private fun setupMenu() {
        binding.menuScrim.setOnClickListener { closeMenu() }
        binding.btnSheetCollapse.setOnClickListener { closeMenu() }

        binding.itemDownload.setOnClickListener { closeMenu(); showDownloads() }
        binding.itemFavorite.setOnClickListener { closeMenu(); showFavorite() }
        binding.itemVideo.setOnClickListener { closeMenu(); placeholder() }
        binding.itemNovel.setOnClickListener { closeMenu(); placeholder() }
        binding.itemTools.setOnClickListener { closeMenu(); placeholder() }
        binding.itemIncognito.setOnClickListener { closeMenu(); toggleIncognito() }
        binding.itemSaved.setOnClickListener { closeMenu(); showBookmarks() }
        binding.itemWindows.setOnClickListener { closeMenu(); openWindows() }
        binding.itemNight.setOnClickListener { closeMenu(); placeholder() }
        binding.itemExit.setOnClickListener { closeMenu(); finish() }

        binding.btnSettings.setOnClickListener { closeMenu(); showSettings() }
        binding.btnSheetShare.setOnClickListener { closeMenu(); shareCurrent() }
        binding.btnSheetRefresh.setOnClickListener { closeMenu(); sessions.activeTab?.session?.reload() }
        binding.aiBanner.setOnClickListener { closeMenu(); navigate("AI 搜索") }
    }

    private fun placeholder() {
        Toast.makeText(this, R.string.msg_placeholder, Toast.LENGTH_SHORT).show()
    }

    private fun openMenu() {
        binding.menuTabCount.text = sessions.allTabs.size.toString()
        binding.menuScrim.visibility = View.VISIBLE
        binding.menuExtras.visibility = View.VISIBLE
        binding.menuSheet.visibility = View.VISIBLE
    }

    private fun closeMenu() {
        binding.menuScrim.visibility = View.GONE
        binding.menuExtras.visibility = View.GONE
        binding.menuSheet.visibility = View.GONE
    }

    private fun showMenu() { openMenu() }

    private fun showListDialog(title: String, entries: List<Pair<String, String>>, emptyMsg: String, onPick: (String) -> Unit) {
        if (entries.isEmpty()) {
            Toast.makeText(this, emptyMsg, Toast.LENGTH_SHORT).show()
            return
        }
        val labels = entries.map { it.first }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(labels) { _, which -> onPick(entries[which].second) }
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun showFavorite() {
        // 收藏/历史已改为独立页面，页面内自带 tab 切换，直接打开收藏页。
        libraryPage.open(true)
    }

    private fun showBookmarks() {
        // 独立页面：收藏 / 历史 tab
        libraryPage.open(true)
    }

    private fun showHistory() {
        libraryPage.open(false)
    }

    private fun showDownloads() {
        val entries = data.downloads.map { it.name to it.url }
        showListDialog(getString(R.string.action_downloads), entries, getString(R.string.empty_downloads)) { url ->
            sessions.activeTab?.let { markWeb(it.id) }
            sessions.activeTab?.session?.loadUri(url)
            showBrowse()
        }
    }

    private fun showSettings() {
        val items = arrayOf(
            getString(R.string.settings_search_engine),
            getString(R.string.menu_logs),
            getString(R.string.settings_diagnostics),
            getString(R.string.settings_about),
        )
        AlertDialog.Builder(this)
            .setTitle(R.string.action_settings)
            .setItems(items) { _, which ->
                when (which) {
                    0 -> showEnginePicker()
                    1 -> showLogs()
                    2 -> showDiagnostics()
                    else -> showAbout()
                }
            }
            .show()
    }

    /** 内核能力诊断：读 bkc.diag.* pref，展示能力就绪状态与网页实际触发次数。 */
    private fun showDiagnostics() {
        val ctx = this
        val message = android.widget.TextView(ctx).apply {
            text = getString(R.string.diag_loading)
            textSize = 13f
            setPadding(48, 24, 48, 8)
            setTextIsSelectable(true)
        }
        // 诊断项较多，包一层滚动容器，避免小屏被裁掉看不到关键信息。
        val scroll = android.widget.ScrollView(ctx).apply {
            addView(
                message,
                android.widget.FrameLayout.LayoutParams(
                    android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                    android.widget.FrameLayout.LayoutParams.WRAP_CONTENT,
                ),
            )
        }
        // 打开即触发一次内核自检，并在 400/1200/2600ms 三次读取中实时刷新，
        // 避免“自检异步但只读一次 → 全是—”。
        fun refresh() {
            message.text = getString(R.string.diag_loading)
            BkcDiagnostics.ensureFresh(
                onProgress = { text -> message.text = text },
                onDone = { text -> message.text = text },
            )
        }
        val dialog = AlertDialog.Builder(ctx)
            .setTitle(R.string.settings_diagnostics)
            .setMessage(R.string.diag_hint)
            .setView(scroll)
            .setPositiveButton(R.string.diag_recheck, null)
            .setNeutralButton(R.string.diag_probe_search, null)
            .setNegativeButton(android.R.string.ok, null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { refresh() }
            // 独立入口：在当前页面上直接抓一次搜索结果列表，用结果证明能力是否真的生效。
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener {
                val btn = dialog.getButton(AlertDialog.BUTTON_NEUTRAL)
                btn.isEnabled = false
                btn.text = getString(R.string.diag_probing)
                BkcDiagnostics.probeSearch { result ->
                    btn.isEnabled = true
                    btn.text = getString(R.string.diag_probe_search)
                    showSearchProbeResult(result)
                    // 抓取会改变计数与时间戳，顺带刷新主面板。
                    refresh()
                }
            }
        }
        dialog.show()
        refresh()
    }

    /** 展示搜索结果抓取结果（独立弹窗，可滚动、可复制）。 */
    private fun showSearchProbeResult(result: String) {
        val view = android.widget.TextView(this).apply {
            text = result.ifBlank { getString(R.string.diag_probe_empty) }
            textSize = 12f
            setPadding(48, 24, 48, 8)
            setTextIsSelectable(true)
        }
        val scroll = android.widget.ScrollView(this).apply {
            addView(
                view,
                android.widget.FrameLayout.LayoutParams(
                    android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                    android.widget.FrameLayout.LayoutParams.WRAP_CONTENT,
                ),
            )
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.diag_probe_title)
            .setView(scroll)
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun showEnginePicker() {
        val engines = SearchEngines.ALL
        val labels = engines.map { it.label }.toTypedArray()
        val current = SearchEngines.keyOf(data.searchEngine)
        val checked = engines.indexOfFirst { it.key == current }.coerceAtLeast(0)
        AlertDialog.Builder(this)
            .setTitle(R.string.settings_search_engine)
            .setSingleChoiceItems(labels, checked) { dialog, which ->
                data.searchEngine = engines[which].searchUrl
                Toast.makeText(this, getString(R.string.msg_engine_set, engines[which].label), Toast.LENGTH_SHORT).show()
                dialog.dismiss()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showLogs() {
        val files = BkcLogger.logFiles()
        val dir = BkcLogger.logDirectory()?.absolutePath ?: "(unavailable)"
        if (files.isEmpty()) {
            Toast.makeText(this, "${getString(R.string.logs_empty)}\n$dir", Toast.LENGTH_LONG).show()
            return
        }
        val labels = files.map { "${it.name}  (${it.length() / 1024} KB)" }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("${getString(R.string.menu_logs)}\n$dir")
            .setItems(labels) { _, which -> shareLogFile(files[which]) }
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun shareLogFile(file: java.io.File) {
        try {
            val uri = androidx.core.content.FileProvider.getUriForFile(
                this, "$packageName.fileprovider", file
            )
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(intent, getString(R.string.logs_share)))
        } catch (e: Exception) {
            BkcLogger.e(TAG, "share log failed: ${file.name}", e)
            Toast.makeText(this, "分享失败: ${e.message}", Toast.LENGTH_SHORT).show()
        }
    }

    private fun showAbout() {
        AlertDialog.Builder(this)
            .setTitle(R.string.menu_about)
            .setMessage(R.string.about_text)
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun shareCurrent() {
        val uri = sessions.activeTab?.uri ?: return
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, uri)
        }
        startActivity(Intent.createChooser(intent, getString(R.string.action_share)))
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (::searchPageBinding.isInitialized && searchPageOpen) {
            closeSearchPage()
            return
        }
        if (libraryPage.isOpen()) {
            libraryPage.close()
            return
        }
        if (binding.windowManager.visibility == View.VISIBLE) {
            closeWindows()
            return
        }
        if (binding.menuScrim.visibility == View.VISIBLE) {
            closeMenu()
            return
        }
        val session = sessions.activeTab?.session
        if (!isHomeTab() && session?.canGoBack == true) {
            session.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onStart() {
        super.onStart()
        // 从后台回到前台：恢复会话激活状态，网页媒体可正常播放。
        if (::sessions.isInitialized) {
            engine.setSessionsActive(true)
            BkcLogger.i(TAG, "onStart: sessions activated")
        }
    }

    override fun onStop() {
        // 进入后台（含按 Home、切 App、锁屏）：先暂停所有媒体，再让会话失活。
        // 关键：GeckoView 媒体解码在独立子进程，主进程被系统回收后不会自动停声；
        // 必须在此主动 stop()，否则用户“杀后台”后视频仍在播放声音。
        if (::sessions.isInitialized) {
            engine.pauseAllMedia()
            engine.setSessionsActive(false)
            BkcLogger.i(TAG, "onStop: media paused, sessions deactivated")
        }
        super.onStop()
    }

    override fun onDestroy() {
        // 兜底：即便 onStop 未走到（极端时序），销毁时也确保停声。
        if (::engine.isInitialized) {
            engine.pauseAllMedia()
        }
        super.onDestroy()
        if (::sessions.isInitialized) {
            sessions.destroy()
        }
    }
}

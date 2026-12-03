package com.bkc.browser.ui

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.widget.ArrayAdapter
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.LinearLayoutManager
import com.bkc.browser.BkcApplication
import com.bkc.browser.R
import com.bkc.browser.data.BrowserData
import com.bkc.browser.databinding.ActivityMainBinding
import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.SessionListener
import com.bkc.browser.log.BkcLogger
import com.bkc.browser.session.SessionManager
import com.bkc.browser.util.UrlUtils

/** 浏览器主界面：地址栏、导航、标签栏、菜单，内容由 BKC GeckoView 承载。 */
class MainActivity : AppCompatActivity() {

    private companion object {
        const val TAG = "MainActivity"
    }

    private lateinit var binding: ActivityMainBinding
    private lateinit var engine: BrowserEngine
    private lateinit var sessions: SessionManager
    private lateinit var data: BrowserData
    private lateinit var tabAdapter: TabAdapter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        engine = BkcApplication.from(application).engine
        data = BrowserData(this)
        sessions = SessionManager(engine)

        // 内容区：GeckoView 是引擎提供的原生视图，动态注入
        binding.contentContainer.addView(engine.view)

        setupTabs()
        setupUrlBar()
        setupNavigation()
        setupMenu()
        setupBookmark()

        sessions.addChangeListener { refreshTabs() }

        // 冷启动保证至少一个标签；处理外部 VIEW intent
        val incoming = intent?.data?.toString()
        if (incoming != null && incoming.startsWith("http")) {
            sessions.newTab(incoming, uiSessionListener)
        } else {
            sessions.newTab(UrlUtils.aboutHome(), uiSessionListener)
        }
        BkcLogger.i(TAG, "MainActivity.onCreate done, tabs=${sessions.allTabs.size}")
    }

    private fun setupTabs() {
        tabAdapter = TabAdapter(
            onSelect = { id -> sessions.switchToId(id) },
            onClose = { id ->
                val idx = sessions.allTabs.indexOfFirst { it.id == id }
                if (idx >= 0) sessions.closeTab(idx)
            },
        )
        binding.tabRecycler.layoutManager =
            LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false)
        binding.tabRecycler.adapter = tabAdapter
        binding.btnNewTab.setOnClickListener { sessions.newTab(UrlUtils.aboutHome(), uiSessionListener) }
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
        binding.btnBack.isEnabled = active?.session?.canGoBack == true
        binding.btnForward.isEnabled = active?.session?.canGoForward == true
    }

    private fun setupUrlBar() {
        binding.urlBar.setOnEditorActionListener { view, actionId, event ->
            val isGo = actionId == EditorInfo.IME_ACTION_GO ||
                (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)
            if (isGo) {
                navigate(view.text.toString())
                view.clearFocus()
                true
            } else {
                false
            }
        }
    }

    private fun navigate(input: String) {
        val uri = UrlUtils.resolve(input, data.searchEngine)
        BkcLogger.breadcrumb("UI: navigate ${input.take(60)}")
        sessions.activeTab?.session?.loadUri(uri)
    }

    private fun setupNavigation() {
        binding.btnBack.setOnClickListener { sessions.activeTab?.session?.goBack() }
        binding.btnForward.setOnClickListener { sessions.activeTab?.session?.goForward() }
        binding.btnReload.setOnClickListener { sessions.activeTab?.session?.reload() }
        binding.btnHome.setOnClickListener {
            BkcLogger.breadcrumb("UI: home button")
            sessions.activeTab?.session?.loadHome(UrlUtils.homeHtml())
        }
    }

    /** UI 关注的会话事件：进度条、导航按钮、历史记录。每个新标签共享同一监听。 */
    private val uiSessionListener = object : SessionListener {
        override fun onProgress(progress: Int) {
            binding.progress.progress = progress
            binding.progress.visibility =
                if (progress in 1..99) android.view.View.VISIBLE else android.view.View.GONE
        }

        override fun onPageStop(success: Boolean) {
            binding.progress.visibility = android.view.View.GONE
            if (!success) Toast.makeText(this@MainActivity, R.string.msg_error_load, Toast.LENGTH_SHORT).show()
            sessions.activeTab?.let { data.addHistory(it.title, it.uri) }
        }

        override fun onCanGoBackChanged(canGoBack: Boolean) {
            binding.btnBack.isEnabled = canGoBack
        }

        override fun onCanGoForwardChanged(canGoForward: Boolean) {
            binding.btnForward.isEnabled = canGoForward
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

    private fun setupMenu() {
        binding.btnMenu.setOnClickListener { showMenu() }
    }

    private fun showMenu() {
        val items = arrayOf(
            getString(R.string.menu_new_tab),
            getString(R.string.menu_bookmarks),
            getString(R.string.menu_history),
            getString(R.string.menu_downloads),
            getString(R.string.menu_settings),
            getString(R.string.menu_share),
            getString(R.string.menu_logs),
            getString(R.string.menu_about),
        )
        AlertDialog.Builder(this)
            .setTitle(R.string.action_menu)
            .setItems(items) { _, which ->
                when (which) {
                    0 -> sessions.newTab(UrlUtils.aboutHome(), uiSessionListener)
                    1 -> showBookmarks()
                    2 -> showHistory()
                    3 -> showDownloads()
                    4 -> showSettings()
                    5 -> shareCurrent()
                    6 -> showLogs()
                    7 -> showAbout()
                    else -> { }
                }
            }
            .show()
    }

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

    private fun showBookmarks() {
        val entries = data.bookmarks.map { it.title to it.url }
        showListDialog(getString(R.string.action_bookmarks), entries, getString(R.string.empty_bookmarks)) { url ->
            sessions.activeTab?.session?.loadUri(url)
        }
    }

    private fun showHistory() {
        val entries = data.history.map { it.title to it.url }
        showListDialog(getString(R.string.action_history), entries, getString(R.string.empty_history)) { url ->
            sessions.activeTab?.session?.loadUri(url)
        }
    }

    private fun showDownloads() {
        val entries = data.downloads.map { it.name to it.url }
        showListDialog(getString(R.string.action_downloads), entries, getString(R.string.empty_downloads)) { url ->
            sessions.activeTab?.session?.loadUri(url)
        }
    }

    private fun showSettings() {
        val engines = arrayOf("Bing", "Google", "DuckDuckGo")
        AlertDialog.Builder(this)
            .setTitle(R.string.action_settings)
            .setItems(engines) { _, which ->
                val base = when (which) {
                    0 -> BrowserData.DEFAULT_SEARCH
                    1 -> "https://www.google.com/search?q="
                    else -> "https://duckduckgo.com/?q="
                }
                data.searchEngine = base
                Toast.makeText(this, "已设置: ${engines[which]}", Toast.LENGTH_SHORT).show()
            }
            .setNeutralButton(R.string.settings_about) { _, _ -> showAbout() }
            .show()
    }

    /** 展示外部日志目录中的文件，点击任一即可分享（便于用户取走崩溃日志）。 */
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
        val session = sessions.activeTab?.session
        if (session?.canGoBack == true) {
            session.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        sessions.destroy()
    }
}

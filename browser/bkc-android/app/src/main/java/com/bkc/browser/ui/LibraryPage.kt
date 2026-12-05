package com.bkc.browser.ui

import android.app.AlertDialog
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.bkc.browser.R
import com.bkc.browser.data.BrowserData
import com.bkc.browser.databinding.PageLibraryBinding
import com.bkc.browser.databinding.ItemLibEntryBinding
import com.bkc.browser.databinding.ItemLibSectionBinding
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 收藏 / 历史独立页面控制器。
 *
 * 视觉模仿参考图：顶部返回 + 收藏/历史/推送/追剧 tab（选中蓝色下划线）+ 搜索；
 * 第二行 chip 筛选；列表按「访问最多/今天/昨天/日期」分组，每条为圆形站点图标 +
 * 标题 + [网页] 标签 + URL + 时间；底部浮动工具条（清空 / 编辑 / 新建文件夹 / 同步）。
 *
 * 以全屏覆盖层实现，视觉上即独立页面；点击条目通过 [onOpenUrl] 回传壳层加载。
 * 无痕模式下历史本身不落库，此页展示的始终是普通数据（收藏/历史不含无痕记录）。
 */
class LibraryPage(
    private val binding: PageLibraryBinding,
    private val data: BrowserData,
    private val onOpenUrl: (String) -> Unit,
) {
    private enum class Tab { BOOKMARKS, HISTORY, PUSH, DRAMA }
    private var tab: Tab = Tab.BOOKMARKS
    private var editing = false
    private var filter: String = "all"
    private var keyword: String = ""

    private sealed class Row {
        data class Section(val title: String) : Row()
        data class Entry(val title: String, val url: String, val ts: Long) : Row()
    }
    private var rows = mutableListOf<Row>()

    private val adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        override fun getItemViewType(position: Int) = if (rows[position] is Row.Section) 0 else 1
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder =
            if (viewType == 0) {
                SectionVH(ItemLibSectionBinding.inflate(LayoutInflater.from(parent.context), parent, false))
            } else {
                EntryVH(ItemLibEntryBinding.inflate(LayoutInflater.from(parent.context), parent, false))
            }

        override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
            val row = rows[position]
            when (holder) {
                is SectionVH -> holder.bind((row as Row.Section).title)
                is EntryVH -> holder.bind((row as Row.Entry))
            }
        }
        override fun getItemCount() = rows.size
    }

    init {
        binding.libList.layoutManager = LinearLayoutManager(binding.root.context)
        binding.libList.adapter = adapter

        binding.libBack.setOnClickListener { close() }
        binding.tabBookmarks.setOnClickListener { switchTab(Tab.BOOKMARKS) }
        binding.tabHistory.setOnClickListener { switchTab(Tab.HISTORY) }
        binding.tabPush.setOnClickListener { switchTab(Tab.PUSH) }
        binding.tabDrama.setOnClickListener { switchTab(Tab.DRAMA) }
        binding.libSearch.setOnClickListener { showSearch() }

        binding.libActionClear.setOnClickListener { confirmClear() }
        binding.libActionEdit.setOnClickListener { toggleEdit() }
        binding.libActionFolder.setOnClickListener {
            Toast.makeText(binding.root.context, R.string.msg_placeholder, Toast.LENGTH_SHORT).show()
        }
        binding.libActionSync.setOnClickListener {
            Toast.makeText(binding.root.context, R.string.msg_placeholder, Toast.LENGTH_SHORT).show()
        }
    }

    fun open(bookmarks: Boolean) {
        tab = if (bookmarks) Tab.BOOKMARKS else Tab.HISTORY
        editing = false
        filter = "all"
        keyword = ""
        binding.root.visibility = View.VISIBLE
        applyTabUi()
        render()
    }

    fun close() {
        binding.root.visibility = View.GONE
    }

    fun isOpen(): Boolean = binding.root.visibility == View.VISIBLE

    private fun switchTab(next: Tab) {
        if (next == Tab.PUSH || next == Tab.DRAMA) {
            Toast.makeText(binding.root.context, R.string.msg_placeholder, Toast.LENGTH_SHORT).show()
            return
        }
        tab = next
        editing = false
        filter = "all"
        keyword = ""
        applyTabUi()
        render()
    }

    private fun applyTabUi() {
        val tabs = listOf(binding.tabBookmarks, binding.tabHistory, binding.tabPush, binding.tabDrama)
        val active = when (tab) {
            Tab.BOOKMARKS -> binding.tabBookmarks
            Tab.HISTORY -> binding.tabHistory
            Tab.PUSH -> binding.tabPush
            Tab.DRAMA -> binding.tabDrama
        }
        tabs.forEach { tv ->
            val on = tv === active
            tv.setTextColor(ContextCompat.getColor(binding.root.context,
                if (on) R.color.bkc_ink else R.color.bkc_gray))
            tv.paint.isFakeBoldText = on
        }
        // 下划线移动到选中 tab 中心。tab 与下划线不在同一坐标系（tab 在嵌套水平容器内），
        // 故用屏幕坐标差值计算平移量：先归零取基准，再动画到 tab 中心。
        active.post {
            binding.libTabUnderline.translationX = 0f
            val tabLoc = IntArray(2); active.getLocationOnScreen(tabLoc)
            val undLoc = IntArray(2); binding.libTabUnderline.getLocationOnScreen(undLoc)
            val dx = (tabLoc[0] + active.width / 2f) - (undLoc[0] + binding.libTabUnderline.width / 2f)
            binding.libTabUnderline.animate().translationX(dx).setDuration(180).start()
        }
        binding.libSyncHint.visibility = if (tab == Tab.BOOKMARKS) View.VISIBLE else View.GONE
        // 收藏底栏：新建文件夹/编辑/同步（隐藏清空）；历史底栏：清空/编辑（隐藏文件夹/同步）
        binding.libActionFolder.visibility = if (tab == Tab.BOOKMARKS) View.VISIBLE else View.GONE
        binding.libActionSync.visibility = if (tab == Tab.BOOKMARKS) View.VISIBLE else View.GONE
        binding.libActionClear.visibility = if (tab == Tab.HISTORY) View.VISIBLE else View.GONE
        (binding.libActionEdit.getChildAt(1) as? TextView)?.setText(
            if (editing) R.string.lib_done else R.string.lib_edit
        )
        renderChips()
    }

    private fun renderChips() {
        val ctx = binding.root.context
        val labels = if (tab == Tab.BOOKMARKS) {
            listOf("all" to R.string.lib_filter_ai, "web" to R.string.lib_filter_web,
                "short" to R.string.lib_filter_short, "news" to R.string.lib_filter_news,
                "video" to R.string.lib_filter_video)
        } else {
            listOf("all" to R.string.lib_filter_all, "web" to R.string.lib_filter_web,
                "news" to R.string.lib_filter_news, "video" to R.string.lib_filter_video,
                "short" to R.string.lib_filter_short, "novel" to R.string.lib_filter_novel)
        }
        binding.libChips.removeAllViews()
        labels.forEach { (key, res) ->
            val tv = TextView(ctx).apply {
                text = ctx.getString(res)
                textSize = 13f
                gravity = android.view.Gravity.CENTER
                setPadding(dp(16), dp(7), dp(16), dp(7))
                val on = key == filter
                background = ContextCompat.getDrawable(ctx,
                    if (on) R.drawable.bg_lib_chip_active else R.drawable.bg_lib_chip)
                setTextColor(ContextCompat.getColor(ctx,
                    if (on) R.color.bkc_blue_deep else R.color.bkc_gray))
                setOnClickListener { filter = key; render(); renderChips() }
            }
            binding.libChips.addView(tv, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { rightMargin = dp(8) })
        }
    }

    private fun render() {
        val source: List<Triple<String, String, Long>> = when (tab) {
            Tab.BOOKMARKS -> data.bookmarks.map { Triple(it.title, it.url, it.ts) }
            Tab.HISTORY -> data.history.map { Triple(it.title, it.url, it.ts) }
            else -> emptyList()
        }
        var filtered = source.filter { (title, url, _) ->
            val kwOk = keyword.isBlank() || title.contains(keyword, true) || url.contains(keyword, true)
            kwOk && matchesFilter(url)
        }
        rows = mutableListOf()
        if (filtered.isEmpty()) {
            rows.add(Row.Section(binding.root.context.getString(R.string.lib_empty)))
        } else {
            if (tab == Tab.HISTORY) {
                // 历史按时间分组：访问最多（前 3 条）/ 今天 / 昨天 / 具体日期
                val sorted = filtered.sortedByDescending { it.third }
                val most = sorted.take(3)
                rows.add(Row.Section(binding.root.context.getString(R.string.lib_section_most)))
                most.forEach { rows.add(Row.Entry(it.first, it.second, it.third)) }
                val rest = sorted.drop(3)
                var lastDay = ""
                rest.forEach { e ->
                    val day = dayLabel(e.third)
                    if (day != lastDay) { rows.add(Row.Section(day)); lastDay = day }
                    rows.add(Row.Entry(e.first, e.second, e.third))
                }
            } else {
                filtered = filtered.sortedByDescending { it.third }
                filtered.forEach { rows.add(Row.Entry(it.first, it.second, it.third)) }
            }
        }
        adapter.notifyDataSetChanged()
    }

    private fun matchesFilter(url: String): Boolean {
        if (filter == "all") return true
        if (filter == "web") return url.startsWith("http")
        val u = url.lowercase()
        return when (filter) {
            "video" -> listOf("video", "douyin", "bilibili", "tv", "movie").any { u.contains(it) }
            "short" -> listOf("short", "duanju", "短剧").any { u.contains(it) }
            "news" -> listOf("news", "article", "资讯", "baidu.com/s", "so.com/s").any { u.contains(it) }
            "novel" -> listOf("novel", "book", "read", "小说").any { u.contains(it) }
            "ai" -> listOf("ai", "chat", "gpt").any { u.contains(it) }
            else -> true
        }
    }

    private fun toggleEdit() {
        editing = !editing
        (binding.libActionEdit.getChildAt(1) as? TextView)?.setText(
            if (editing) R.string.lib_done else R.string.lib_edit
        )
        adapter.notifyDataSetChanged()
    }

    private fun confirmClear() {
        AlertDialog.Builder(binding.root.context)
            .setTitle(R.string.lib_clear)
            .setMessage(R.string.lib_confirm_clear)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                if (tab == Tab.HISTORY) data.clearHistory() else data.clearBookmarks()
                render()
                Toast.makeText(binding.root.context, R.string.msg_win_cleared, Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showSearch() {
        val ctx = binding.root.context
        val input = EditText(ctx).apply {
            hint = ctx.getString(R.string.lib_search_hint)
            setText(keyword)
        }
        AlertDialog.Builder(ctx)
            .setTitle(R.string.action_search)
            .setView(input)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                keyword = input.text?.toString()?.trim() ?: ""
                render()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun removeEntry(url: String) {
        if (tab == Tab.HISTORY) data.removeHistory(url) else data.removeBookmark(url)
        render()
        Toast.makeText(binding.root.context,
            if (tab == Tab.HISTORY) R.string.msg_history_deleted else R.string.msg_bookmark_deleted,
            Toast.LENGTH_SHORT).show()
    }

    private fun openUrl(url: String) {
        close()
        onOpenUrl(url)
    }

    private fun dayLabel(ts: Long): String {
        val ctx = binding.root.context
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.getDefault())
        val day = fmt.format(Date(ts))
        val today = fmt.format(Date())
        val yest = fmt.format(Date(System.currentTimeMillis() - 24 * 3600 * 1000L))
        return when (day) {
            today -> ctx.getString(R.string.lib_section_today)
            yest -> ctx.getString(R.string.lib_section_yesterday)
            else -> SimpleDateFormat("M月d日", Locale.getDefault()).format(Date(ts))
        }
    }

    private fun dp(value: Int) = (value * binding.root.context.resources.displayMetrics.density).toInt()

    private inner class SectionVH(val b: ItemLibSectionBinding) : RecyclerView.ViewHolder(b.root) {
        fun bind(title: String) { b.libSectionTitle.text = title }
    }

    private inner class EntryVH(val b: ItemLibEntryBinding) : RecyclerView.ViewHolder(b.root) {
        fun bind(entry: Row.Entry) {
            b.libEntryTitle.text = entry.title.ifBlank { entry.url }
            b.libEntryUrl.text = entry.url
            b.libEntryTime.text = timeLabel(entry.ts)
            b.libEntryDelete.visibility = if (editing) View.VISIBLE else View.GONE
            b.root.setOnClickListener {
                if (editing) return@setOnClickListener
                openUrl(entry.url)
            }
            b.libEntryDelete.setOnClickListener { removeEntry(entry.url) }
            // favicon：用 host 作 key 复用 EngineIconLoader（失败回退地球图标）
            val host = runCatching { URL(entry.url).host }.getOrDefault("")
            if (host.isNotBlank()) {
                EngineIconLoader.load("site:$host", "https://$host/favicon.ico",
                    R.drawable.ic_site_globe, b.libEntryFavicon)
            } else {
                b.libEntryFavicon.setImageResource(R.drawable.ic_site_globe)
            }
        }
    }

    private fun timeLabel(ts: Long): String =
        SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ts))
}

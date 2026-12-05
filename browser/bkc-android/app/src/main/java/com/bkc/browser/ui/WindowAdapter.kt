package com.bkc.browser.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import com.bkc.browser.R
import com.bkc.browser.session.SessionManager
import java.util.Locale

/**
 * 多窗口页标签卡片适配器。
 * - 当前标签：墨色描边 + "当前"徽标（黑白灰主题）。
 * - 首页标签：语义标题"首页"，内部 data: URI 不原样暴露。
 * - 真实缩略图优先；无有效缓存时回退到站点首字母占位。
 * - 支持按标题或网址关键字过滤 + 空态。
 */
class WindowAdapter(
    private val onSelect: (Long) -> Unit,
    private val onClose: (Long) -> Unit,
    private val onLongAction: (Long) -> Unit,
) : RecyclerView.Adapter<WindowAdapter.VH>() {

    private var allTabs: List<SessionManager.Tab> = emptyList()
    private var visible: List<SessionManager.Tab> = emptyList()
    private var activeId: Long = -1
    private var homeIds: Set<Long> = emptySet()
    private var keyword: String = ""

    var onEmptyChanged: ((Boolean) -> Unit)? = null

    fun submit(tabs: List<SessionManager.Tab>, activeId: Long, homeIds: Set<Long>) {
        this.allTabs = tabs
        this.activeId = activeId
        this.homeIds = homeIds
        applyFilter()
    }

    /** 搜索过滤：标题/网址包含关键字（忽略大小写），空关键字显示全部。 */
    fun filter(text: String) {
        keyword = text.trim().lowercase(Locale.ROOT)
        applyFilter()
    }

    private fun applyFilter() {
        visible = if (keyword.isEmpty()) {
            allTabs
        } else {
            allTabs.filter {
                displayTitle(it).lowercase(Locale.ROOT).contains(keyword) ||
                    displayUri(it).lowercase(Locale.ROOT).contains(keyword)
            }
        }
        onEmptyChanged?.invoke(visible.isEmpty() && allTabs.isNotEmpty())
        notifyDataSetChanged()
    }

    class VH(itemView: View) : RecyclerView.ViewHolder(itemView) {
        val root: View = itemView.findViewById(R.id.windowCardRoot)
        val title: TextView = itemView.findViewById(R.id.windowTitle)
        val url: TextView = itemView.findViewById(R.id.windowUrl)
        val favicon: TextView = itemView.findViewById(R.id.windowFavicon)
        val initial: TextView = itemView.findViewById(R.id.windowInitial)
        val thumb: ImageView = itemView.findViewById(R.id.windowThumb)
        val current: TextView = itemView.findViewById(R.id.windowCurrent)
        val close: ImageButton = itemView.findViewById(R.id.windowClose)
    }

    private fun isHome(tab: SessionManager.Tab): Boolean =
        tab.id in homeIds || tab.uri == HOME_URI || tab.uri.startsWith("data:")

    /** 语义标题：首页显示"首页"，其余显示真实标题。 */
    private fun displayTitle(tab: SessionManager.Tab): String = when {
        isHome(tab) -> "首页"
        else -> tab.title.ifBlank { "新标签" }
    }

    /** URI 友好化：内部 data:/about: 不再原样暴露。 */
    private fun displayUri(tab: SessionManager.Tab): String = when {
        isHome(tab) -> "本地起始页"
        tab.uri.startsWith("about:") -> "浏览器内部页"
        else -> tab.uri
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val view = LayoutInflater.from(parent.context).inflate(R.layout.item_window_card, parent, false)
        return VH(view)
    }

    override fun onBindViewHolder(holder: VH, position: Int) {
        val tab = visible[position]
        holder.title.text = displayTitle(tab)
        holder.url.text = displayUri(tab)
        holder.favicon.text = initialOf(tab)

        val bitmap = TabThumbnailCache.get(tab.id)
        if (bitmap != null && !bitmap.isRecycled) {
            holder.thumb.setImageBitmap(bitmap)
            holder.thumb.visibility = View.VISIBLE
            holder.initial.visibility = View.GONE
        } else {
            holder.thumb.visibility = View.GONE
            holder.initial.visibility = View.VISIBLE
            holder.initial.text = initialOf(tab)
        }

        val active = tab.id == activeId
        holder.root.setBackgroundResource(
            if (active) R.drawable.bg_window_card_active else R.drawable.bg_window_card,
        )
        holder.current.visibility = if (active) View.VISIBLE else View.GONE
        holder.itemView.setOnClickListener { onSelect(tab.id) }
        holder.itemView.setOnLongClickListener { onLongAction(tab.id); true }
        holder.close.setOnClickListener { onClose(tab.id) }
    }

    /** 站点首字母：首页取"首"，其余优先域名去 www 后的首字符。 */
    private fun initialOf(tab: SessionManager.Tab): String {
        if (isHome(tab)) return "首"
        val host = runCatching { java.net.URI(tab.uri).host }.getOrNull()
        val source = host?.removePrefix("www.")?.takeIf { it.isNotBlank() }
            ?: tab.title.takeIf { it.isNotBlank() }
            ?: return "B"
        return source.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "B"
    }

    override fun getItemCount(): Int = visible.size

    companion object {
        private const val HOME_URI = "about:home"
    }
}

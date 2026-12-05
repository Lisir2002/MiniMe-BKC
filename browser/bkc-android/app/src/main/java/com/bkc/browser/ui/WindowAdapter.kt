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
 * - 站点首字母：从标题/域名提取，避免依赖缩略图。
 * - 支持按标题或网址关键字过滤。
 */
class WindowAdapter(
    private val onSelect: (Long) -> Unit,
    private val onClose: (Long) -> Unit,
) : RecyclerView.Adapter<WindowAdapter.VH>() {

    private var allTabs: List<SessionManager.Tab> = emptyList()
    private var visible: List<SessionManager.Tab> = emptyList()
    private var activeId: Long = -1
    private var keyword: String = ""

    fun submit(tabs: List<SessionManager.Tab>, activeId: Long) {
        this.allTabs = tabs
        this.activeId = activeId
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
                it.title.lowercase(Locale.ROOT).contains(keyword) ||
                    it.uri.lowercase(Locale.ROOT).contains(keyword)
            }
        }
        notifyDataSetChanged()
    }

    class VH(itemView: View) : RecyclerView.ViewHolder(itemView) {
        val root: View = itemView.findViewById(R.id.windowCardRoot)
        val title: TextView = itemView.findViewById(R.id.windowTitle)
        val url: TextView = itemView.findViewById(R.id.windowUrl)
        val initial: TextView = itemView.findViewById(R.id.windowInitial)
        val thumb: ImageView = itemView.findViewById(R.id.windowThumb)
        val current: TextView = itemView.findViewById(R.id.windowCurrent)
        val close: ImageButton = itemView.findViewById(R.id.windowClose)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val view = LayoutInflater.from(parent.context).inflate(R.layout.item_window_card, parent, false)
        return VH(view)
    }

    override fun onBindViewHolder(holder: VH, position: Int) {
        val tab = visible[position]
        holder.title.text = tab.title.ifBlank { holder.itemView.context.getString(R.string.app_name) }
        holder.url.text = tab.uri
        holder.initial.text = initialOf(tab)
        // 真实缩略图优先；无缓存时回退到站点首字母占位。
        val bitmap = TabThumbnailCache.get(tab.id)
        if (bitmap != null && !bitmap.isRecycled) {
            holder.thumb.setImageBitmap(bitmap)
            holder.thumb.visibility = View.VISIBLE
            holder.initial.visibility = View.GONE
        } else {
            holder.thumb.visibility = View.GONE
            holder.initial.visibility = View.VISIBLE
        }
        val active = tab.id == activeId
        holder.root.setBackgroundResource(
            if (active) R.drawable.bg_window_card_active else R.drawable.bg_window_card,
        )
        holder.current.visibility = if (active) View.VISIBLE else View.GONE
        holder.itemView.setOnClickListener { onSelect(tab.id) }
        holder.close.setOnClickListener { onClose(tab.id) }
    }

    /** 站点首字母：优先取域名去 www 后的首字符，退化到标题首字符。 */
    private fun initialOf(tab: SessionManager.Tab): String {
        val host = runCatching { java.net.URI(tab.uri).host }.getOrNull()
        val source = host?.removePrefix("www.")?.takeIf { it.isNotBlank() }
            ?: tab.title.takeIf { it.isNotBlank() }
            ?: return "B"
        return source.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "B"
    }

    override fun getItemCount(): Int = visible.size
}

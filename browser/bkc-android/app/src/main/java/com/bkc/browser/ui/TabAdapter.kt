package com.bkc.browser.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import com.bkc.browser.R
import com.bkc.browser.session.SessionManager

/** 标签栏适配器：显示标题、激活态、关闭按钮。 */
class TabAdapter(
    private val onSelect: (Long) -> Unit,
    private val onClose: (Long) -> Unit,
) : RecyclerView.Adapter<TabAdapter.VH>() {

    private var tabs: List<SessionManager.Tab> = emptyList()
    private var activeId: Long = -1

    fun submit(tabs: List<SessionManager.Tab>, activeId: Long) {
        this.tabs = tabs
        this.activeId = activeId
        notifyDataSetChanged()
    }

    class VH(itemView: View) : RecyclerView.ViewHolder(itemView) {
        val root: View = itemView.findViewById(R.id.tabRoot)
        val title: TextView = itemView.findViewById(R.id.tabTitle)
        val close: ImageButton = itemView.findViewById(R.id.tabClose)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val view = LayoutInflater.from(parent.context).inflate(R.layout.item_tab, parent, false)
        return VH(view)
    }

    override fun onBindViewHolder(holder: VH, position: Int) {
        val tab = tabs[position]
        holder.title.text = tab.title
        val active = tab.id == activeId
        holder.root.setBackgroundResource(
            if (active) R.drawable.bg_tab_active else R.drawable.bg_tab_inactive,
        )
        holder.title.setTextColor(
            holder.itemView.context.getColor(
                if (active) R.color.bkc_paper else R.color.bkc_paper_dim,
            ),
        )
        holder.itemView.setOnClickListener { onSelect(tab.id) }
        holder.close.setOnClickListener { onClose(tab.id) }
    }

    override fun getItemCount(): Int = tabs.size
}

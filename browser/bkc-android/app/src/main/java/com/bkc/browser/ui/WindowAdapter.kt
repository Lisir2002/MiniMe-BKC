package com.bkc.browser.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import com.bkc.browser.R
import com.bkc.browser.session.SessionManager

class WindowAdapter(
    private val onSelect: (Long) -> Unit,
    private val onClose: (Long) -> Unit,
) : RecyclerView.Adapter<WindowAdapter.VH>() {

    private var tabs: List<SessionManager.Tab> = emptyList()
    private var activeId: Long = -1

    fun submit(tabs: List<SessionManager.Tab>, activeId: Long) {
        this.tabs = tabs
        this.activeId = activeId
        notifyDataSetChanged()
    }

    class VH(itemView: View) : RecyclerView.ViewHolder(itemView) {
        val root: View = itemView.findViewById(R.id.windowCardRoot)
        val title: TextView = itemView.findViewById(R.id.windowTitle)
        val url: TextView = itemView.findViewById(R.id.windowUrl)
        val close: ImageButton = itemView.findViewById(R.id.windowClose)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val view = LayoutInflater.from(parent.context).inflate(R.layout.item_window_card, parent, false)
        return VH(view)
    }

    override fun onBindViewHolder(holder: VH, position: Int) {
        val tab = tabs[position]
        holder.title.text = tab.title
        holder.url.text = tab.uri
        val active = tab.id == activeId
        holder.root.setBackgroundResource(
            if (active) R.drawable.bg_window_card_active else R.drawable.bg_window_card,
        )
        holder.itemView.setOnClickListener { onSelect(tab.id) }
        holder.close.setOnClickListener { onClose(tab.id) }
    }

    override fun getItemCount(): Int = tabs.size
}

package com.bkc.browser.data

import android.content.Context
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken

/** 数据模型。 */
data class Bookmark(val title: String, val url: String, val ts: Long = System.currentTimeMillis())
data class HistoryEntry(val title: String, val url: String, val ts: Long = System.currentTimeMillis())
data class DownloadEntry(val name: String, val url: String, val ts: Long = System.currentTimeMillis())

/** 轻量本地持久化：SharedPreferences + Gson。基础功能无需引入数据库。 */
class BrowserData(context: Context) {

    private val prefs = context.getSharedPreferences("bkc_browser_data", Context.MODE_PRIVATE)
    private val gson = Gson()

    private fun <T> load(key: String, type: java.lang.reflect.Type, fallback: () -> List<T>): List<T> {
        val raw = prefs.getString(key, null) ?: return fallback()
        return runCatching {
            gson.fromJson<List<T>>(raw, type) ?: fallback()
        }.getOrElse { fallback() }
    }

    private fun save(key: String, value: List<Any>) {
        prefs.edit().putString(key, gson.toJson(value)).apply()
    }

    // ---- 书签 ----
    private val bookmarkType = object : TypeToken<List<Bookmark>>() {}.type
    val bookmarks: List<Bookmark>
        get() = load("bookmarks", bookmarkType) { emptyList() }

    fun addBookmark(title: String, url: String): Boolean {
        if (bookmarks.any { it.url == url }) return false
        save("bookmarks", bookmarks + Bookmark(title, url))
        return true
    }

    fun removeBookmark(url: String) {
        save("bookmarks", bookmarks.filterNot { it.url == url })
    }

    fun clearBookmarks() = save("bookmarks", emptyList())

    fun isBookmarked(url: String): Boolean = bookmarks.any { it.url == url }

    // ---- 历史 ----
    private val historyType = object : TypeToken<List<HistoryEntry>>() {}.type
    val history: List<HistoryEntry>
        get() = load("history", historyType) { emptyList() }

    fun addHistory(title: String, url: String) {
        val urlLower = url.lowercase()
        if (urlLower.startsWith("data:") || urlLower.startsWith("about:")) return
        val filtered = history.filterNot { it.url == url }
        save("history", (listOf(HistoryEntry(title, url)) + filtered).take(MAX_HISTORY))
    }

    fun removeHistory(url: String) {
        save("history", history.filterNot { it.url == url })
    }

    fun clearHistory() = save("history", emptyList())

    // ---- 下载（记录元数据，实际下载由 GeckoView 的下载委托驱动）----
    private val downloadType = object : TypeToken<List<DownloadEntry>>() {}.type
    val downloads: List<DownloadEntry>
        get() = load("downloads", downloadType) { emptyList() }

    fun addDownload(name: String, url: String) {
        save("downloads", (listOf(DownloadEntry(name, url)) + downloads).take(MAX_DOWNLOADS))
    }

    // ---- 设置 ----
    var searchEngine: String
        get() = prefs.getString("search_engine", DEFAULT_SEARCH) ?: DEFAULT_SEARCH
        set(value) = prefs.edit().putString("search_engine", value).apply()

    var homepage: String
        get() = prefs.getString("homepage", "about:home") ?: "about:home"
        set(value) = prefs.edit().putString("homepage", value).apply()

    companion object {
        private const val MAX_HISTORY = 500
        private const val MAX_DOWNLOADS = 200
        const val DEFAULT_SEARCH = "https://cn.bing.com/search?q="
    }
}

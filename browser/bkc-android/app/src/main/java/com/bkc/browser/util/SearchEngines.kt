package com.bkc.browser.util

import java.net.URLEncoder

/**
 * 六大搜索引擎的集中定义：名称、搜索 URL 模板、默认标识、图标资源 Id 由 UI 层按 key 映射。
 * 所有引擎结果页都通过内置 WebExtension（bkc_clean）注入 CSS/JS，
 * 逐引擎隐藏“引导下载 App”的组件，不改动网页自身的搜索结果内容。
 */
data class SearchEngineDef(
    val key: String,
    val label: String,
    val searchUrl: String,
    /** 官方站点 favicon 地址，联网获取原生图标；失败时回退自绘 drawable。 */
    val faviconUrl: String = "",
) {
    fun buildQuery(word: String): String = searchUrl + URLEncoder.encode(word, "UTF-8")
}

object SearchEngines {
    const val BAIDU = "baidu"
    const val BING = "bing"
    const val SOGOU = "sogou"
    const val SO360 = "so360"
    const val GOOGLE = "google"
    const val DOUYIN = "douyin"

    /** 顺序即底部快捷栏从左到右：360 / 百度 / 抖音 / Bing / 搜狗 / 谷歌。 */
    val ALL: List<SearchEngineDef> = listOf(
        SearchEngineDef(SO360, "360搜索", "https://www.so.com/s?q=", "https://www.so.com/favicon.ico"),
        SearchEngineDef(BAIDU, "百度", "https://www.baidu.com/s?wd=", "https://www.baidu.com/favicon.ico"),
        SearchEngineDef(DOUYIN, "抖音搜索", "https://www.douyin.com/search/", "https://www.douyin.com/favicon.ico"),
        SearchEngineDef(BING, "Bing", "https://cn.bing.com/search?q=", "https://cn.bing.com/favicon.ico"),
        SearchEngineDef(SOGOU, "搜狗", "https://www.sogou.com/web?query=", "https://www.sogou.com/favicon.ico"),
        SearchEngineDef(GOOGLE, "谷歌", "https://www.google.com/search?q=", "https://www.google.com/favicon.ico"),
    )

    fun find(key: String): SearchEngineDef = ALL.firstOrNull { it.key == key } ?: ALL[0]

    /** 从搜索 URL 模板反查 key，供设置页/地址栏识别当前默认引擎。 */
    fun keyOf(urlTemplate: String): String =
        ALL.firstOrNull { it.searchUrl.equals(urlTemplate, ignoreCase = true) }?.key ?: BING

    /**
     * 当前页面是否为“搜索引擎的搜索结果页”，而非点进的具体结果网页。
     * 用于决定是否显示底部引擎快捷栏：结果页显示，进入具体网页后隐藏。
     *
     * 判定基于 host + path 前缀，避免外链 URL 里恰好带搜索参数时误判。
     *
     * 百度专项修复：不能用 java.net.URI 严格解析。百度在结果页内“换搜索词”后，
     * 生成的跳转 URL 的 query 常含未编码的空格、|、{}、^、反斜杠等字符，
     * URI 构造器会抛 URISyntaxException，旧代码 catch 后直接 return false，
     * 引擎行因此 100% 丢失（其余引擎的 query 都做了 percent-encoding，不复现）。
     * 结果页判定只需要 scheme/host/path 三段，它们全部位于 '?'/'#' 之前，
     * 与 query 内容无关。这里改为纯字符串切分，彻底不解析、不校验 query，
     * 任何脏字符都不会再让引擎行误隐藏。
     */
    fun isSearchResultsPage(uri: String?): Boolean {
        if (uri.isNullOrBlank()) return false
        val s = uri.trim()
        val sep = s.indexOf("://")
        if (sep <= 0) return false
        val scheme = s.substring(0, sep).lowercase()
        if (scheme != "http" && scheme != "https") return false

        // 只截取 '?'/'#' 之前的 scheme://authority/path，query/fragment 完全不参与判定。
        val rest = s.substring(sep + 3)
        var cut = rest.length
        for (i in rest.indices) {
            val c = rest[i]
            if (c == '?' || c == '#') { cut = i; break }
        }
        val authorityAndPath = rest.substring(0, cut)
        val slash = authorityAndPath.indexOf('/')
        var host = (if (slash >= 0) authorityAndPath.substring(0, slash) else authorityAndPath).lowercase()
        val colon = host.indexOf(':')
        if (colon >= 0) host = host.substring(0, colon) // 去端口
        val path = if (slash >= 0) authorityAndPath.substring(slash).lowercase() else ""
        if (host.isEmpty()) return false

        return when {
            host == "so.com" || host.endsWith(".so.com") ||
                host == "haosou.com" || host.endsWith(".haosou.com") ->
                path == "/s" || path.startsWith("/s/")
            // 百度 PC/移动版：/s?wd=… 、/s?word=… 、m.baidu.com/s?word=… 均属结果页。
            host == "baidu.com" || host.endsWith(".baidu.com") ||
                host == "baidu.cn" || host.endsWith(".baidu.cn") ->
                path == "/s" || path.startsWith("/s/")
            host == "douyin.com" || host.endsWith(".douyin.com") ->
                path.startsWith("/search")
            host == "bing.com" || host.endsWith(".bing.com") ->
                path == "/search" || path.startsWith("/search/")
            host == "sogou.com" || host.endsWith(".sogou.com") ->
                path == "/web" || path.startsWith("/web/")
            host == "google.com" || host.endsWith(".google.com") ||
                host == "google.com.hk" || host.endsWith(".google.com.hk") ->
                path == "/search" || path.startsWith("/search/")
            else -> false
        }
    }
}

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
        SearchEngineDef(SO360, "360搜索", "https://www.so.com/s?q="),
        SearchEngineDef(BAIDU, "百度", "https://www.baidu.com/s?wd="),
        SearchEngineDef(DOUYIN, "抖音搜索", "https://www.douyin.com/search/"),
        SearchEngineDef(BING, "Bing", "https://cn.bing.com/search?q="),
        SearchEngineDef(SOGOU, "搜狗", "https://www.sogou.com/web?query="),
        SearchEngineDef(GOOGLE, "谷歌", "https://www.google.com/search?q="),
    )

    fun find(key: String): SearchEngineDef = ALL.firstOrNull { it.key == key } ?: ALL[0]

    /** 从搜索 URL 模板反查 key，供设置页/地址栏识别当前默认引擎。 */
    fun keyOf(urlTemplate: String): String =
        ALL.firstOrNull { it.searchUrl.equals(urlTemplate, ignoreCase = true) }?.key ?: BING
}

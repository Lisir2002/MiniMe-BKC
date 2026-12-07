package com.bkc.browser.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 搜索引擎结果页判定回归测试。
 *
 * 重点覆盖百度“换词后引擎行 100% 丢失”：百度在结果页内换词生成的 URL，
 * query 里常含未编码的空格、|、{}、^、反斜杠等字符。旧的 java.net.URI
 * 严格解析会抛 URISyntaxException 并误判为非结果页，导致引擎行隐藏。
 */
class SearchEnginesTest {

    private fun shouldShow(uri: String) =
        assertTrue("应识别为结果页但被判丢失: $uri", SearchEngines.isSearchResultsPage(uri))

    @Test
    fun `百度换词脏query 全部识别为结果页`() {
        // 换词场景：query 含未编码空格/竖线/花括号/方括号/插入符/反斜杠
        shouldShow("https://www.baidu.com/s?wd=斗破苍穹 小说")
        shouldShow("https://www.baidu.com/s?wd=王者荣耀|攻略")
        shouldShow("https://www.baidu.com/s?wd=天气预报{}")
        shouldShow("https://www.baidu.com/s?wd=[]测试")
        shouldShow("https://www.baidu.com/s?wd=abc^def")
        shouldShow("https://www.baidu.com/s?wd=a\\b")
        shouldShow("https://www.baidu.com/s?ie=utf-8&wd=换词测试&tn=baidu")
    }

    @Test
    fun `百度常规结果页仍然识别`() {
        shouldShow("https://www.baidu.com/s?wd=斗破苍穹")
        shouldShow("https://www.baidu.com/s?wd=%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9")
        shouldShow("https://m.baidu.com/s?word=移动版换词")
        shouldShow("https://www.baidu.com/s?wd=x&ie=utf-8#frag")
    }

    @Test
    fun `百度端口与大小写 host 兼容`() {
        shouldShow("https://WWW.BAIDU.COM:443/s?wd=大小写|端口")
    }

    @Test
    fun `抖音切换目标URL 能被识别为结果页`() {
        // 引擎栏切换时用 buildQuery 拼出的目标 URL 校正，必须能判为结果页，
        // 才不会被抖音加载后的 SPA 跳转带偏。抖音关键词走 path，且常带 type 参数。
        shouldShow("https://www.douyin.com/search/%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9")
        shouldShow("https://www.douyin.com/search/%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9?type=general")
        shouldShow("https://www.douyin.com/search/王者荣耀|攻略")
        assertTrue(SearchEngines.isSearchResultsPage("https://www.douyin.com/search/斗破苍穹"))
        assertTrue(SearchEngines.isSearchResultsPage("https://www.douyin.com/search"))
    }

    @Test
    fun `六大引擎结果页均识别`() {
        assertTrue(SearchEngines.isSearchResultsPage("https://www.so.com/s?q=测试"))
        assertTrue(SearchEngines.isSearchResultsPage("https://www.douyin.com/search/测试"))
        assertTrue(SearchEngines.isSearchResultsPage("https://cn.bing.com/search?q=测试"))
        assertTrue(SearchEngines.isSearchResultsPage("https://www.sogou.com/web?query=测试"))
        assertTrue(SearchEngines.isSearchResultsPage("https://www.google.com/search?q=测试"))
        assertTrue(SearchEngines.isSearchResultsPage("https://www.baidu.com/s?wd=测试"))
    }

    @Test
    fun `具体结果网页与非结果URL 不显示引擎行`() {
        assertFalse(SearchEngines.isSearchResultsPage("https://baike.baidu.com/item/斗破苍穹/18824360"))
        assertFalse(SearchEngines.isSearchResultsPage("http://www.baidu.com/link?url=abc"))
        assertFalse(SearchEngines.isSearchResultsPage("https://www.baidu.com/"))
        assertFalse(SearchEngines.isSearchResultsPage("https://example.com/s?wd=测试"))
        assertFalse(SearchEngines.isSearchResultsPage("https://www.baidu.com/something?wd=测试"))
        assertFalse(SearchEngines.isSearchResultsPage(null))
        assertFalse(SearchEngines.isSearchResultsPage(""))
        assertFalse(SearchEngines.isSearchResultsPage("about:home"))
    }

    @Test
    fun `网页换词搜索后百度结果页与站内首页的粘性判定`() {
        // 录屏 f_014-017：从小说网页换词搜"斗破苍穹小说免费"回到百度结果页。
        // 目标结果页 URL 是 /s?wd=...，识别为结果页；加载中回调的同源首页 "/" 不是结果页。
        // 修复靠粘性会话（sameHost 同源）容忍这次回调，引擎行不再被误隐藏。
        val target = "https://www.baidu.com/s?wd=斗破苍穹小说免费"
        assertTrue(SearchEngines.isSearchResultsPage(target))
        assertFalse(SearchEngines.isSearchResultsPage("https://www.baidu.com/"))
        // 同源判定成立 -> 粘性会话生效，引擎行保持显示。
        assertTrue(UrlUtils.sameHost(target, "https://www.baidu.com/"))
        assertTrue(UrlUtils.sameHost(target, "https://www.baidu.com/s?wd=换词"))
    }

    @Test
    fun `抖音SPA站内跳变同host 站外结果页异host`() {
        val target = "https://www.douyin.com/search/%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9"
        // 抖音 SPA 站内路由/hash 跳变：同 host，应视为仍在搜索会话内，引擎行保持显示。
        assertTrue(UrlUtils.sameHost(target, "https://www.douyin.com/video/7123456789"))
        assertTrue(UrlUtils.sameHost(target, "https://www.douyin.com/search/王者荣耀|攻略?type=video"))
        assertTrue(UrlUtils.sameHost(target, "https://WWW.DOUYIN.COM:443/user/abc"))
        // 点进站外具体结果网页：异 host，应清除会话并隐藏引擎行。
        assertFalse(UrlUtils.sameHost(target, "https://www.ithome.com/0/斗破苍穹"))
        assertFalse(UrlUtils.sameHost(target, "https://m.douyin.com/video/abc"))
        // 含特殊字符的 URL 不能因 java.net.URI 抛异常而误判。
        assertTrue(UrlUtils.sameHost("https://www.baidu.com/s?wd=王者荣耀|攻略{}", "https://www.baidu.com/item/x"))
    }
}

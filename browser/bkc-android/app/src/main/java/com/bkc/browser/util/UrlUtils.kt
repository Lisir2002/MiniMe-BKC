package com.bkc.browser.util

import com.bkc.browser.engine.BrowserEngine
import java.net.URLDecoder
import java.net.URLEncoder

/** URL 判定与搜索工具：地址栏输入 -> 可加载的 URI。 */
object UrlUtils {

    private const val DEFAULT_ENGINE = "https://www.bing.com/search?q="

    /** 输入是网址还是搜索词？是网址则补全 scheme。 */
    fun resolve(input: String, searchEngine: String = DEFAULT_ENGINE): String {
        val trimmed = input.trim()
        if (trimmed.isEmpty()) return aboutHome()

        // 显式 scheme
        if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true) ||
            trimmed.startsWith("about:", true) || trimmed.startsWith("file:", true) ||
            trimmed.startsWith("data:", true) || trimmed.startsWith("bkc:", true)
        ) {
            return trimmed
        }

        // 带点的域名 -> 视为网址
        if (DOMAIN_PATTERN.matches(trimmed)) {
            return "https://$trimmed"
        }

        // 其余视为搜索词
        return searchEngine + URLEncoder.encode(trimmed, "UTF-8")
    }

    /** 起始页 HTML 内容（供 GeckoSession.Loader.data 直接加载，避免超长 data URI）。 */
    fun homeHtml(): String = HOME_HTML

    /**
     * 起始页 URI（兼容接口）。
     * 注意：超长 data URI 在部分 GeckoView 版本上会白屏/闪退，首页实际加载
     * 走 [homeHtml] + GeckoSession.Loader.data；此函数仅用于需要 URI 表示的场景。
     */
    fun aboutHome(): String = BrowserEngine.HOME_URI

    /** 从 URI 提取显示用的主机/标题。 */
    fun displayHost(uri: String): String = runCatching {
        java.net.URI(uri).host ?: uri
    }.getOrDefault(uri)

    /**
     * 纯字符串提取主机名（去端口、忽略大小写），不依赖 java.net.URI，
     * 因此抖音这类 query/path 含空格、`|`、`{}` 等字符的 URL 也不会抛异常。
     */
    fun hostOf(uri: String): String? {
        val sep = uri.indexOf("://")
        if (sep <= 0) return null
        val rest = uri.substring(sep + 3)
        val slash = rest.indexOf('/')
        var h = (if (slash >= 0) rest.substring(0, slash) else rest).lowercase()
        val colon = h.indexOf(':')
        if (colon >= 0) h = h.substring(0, colon)
        return h.ifBlank { null }
    }

    /** 两个 URL 是否同一主机（用于识别 SPA 站内路由跳变）。 */
    fun sameHost(a: String, b: String): Boolean {
        val ha = hostOf(a) ?: return false
        val hb = hostOf(b) ?: return false
        return ha == hb
    }

    /**
     * 从搜索结果页 URL 提取用户关键词，供切换搜索引擎时复用。
     * 兼容六大引擎的 query 参数（q/wd/query/word/keyword/kw/text）与抖音的 path 形式。
     * 若参数值本身是上一引擎的 URL（历史错误数据），最多再向内解析两层。
     */
    fun extractSearchQuery(uri: String): String = extractQuery(uri, 0)

    private fun extractQuery(raw: String, depth: Int): String {
        if (depth > 2) return ""
        val uri = raw.trim()
        if (uri.isEmpty() || uri == BrowserEngine.HOME_URI) return ""

        // 抖音：https://www.douyin.com/search/关键词
        DOUYIN_PATH.find(uri)?.let { return decodeQuery(it.groupValues[1]) }

        val queryPart = uri.substringAfter('?', "")
        if (queryPart.isEmpty()) return ""
        for (param in queryPart.split('&')) {
            val eq = param.indexOf('=')
            if (eq <= 0) continue
            val key = param.substring(0, eq).lowercase()
            if (key !in QUERY_KEYS) continue
            val value = decodeQuery(param.substring(eq + 1))
            if (value.startsWith("http", true)) {
                val nested = extractQuery(value, depth + 1)
                if (nested.isNotBlank()) return nested
            }
            if (value.isNotBlank()) return value
        }
        return ""
    }

    private val QUERY_KEYS = setOf("q", "wd", "query", "word", "keyword", "kw", "text")
    private val DOUYIN_PATH = Regex("douyin\\.com/search/([^?#]+)", RegexOption.IGNORE_CASE)

    private fun decodeQuery(value: String): String =
        runCatching { URLDecoder.decode(value.replace('+', ' '), "UTF-8") }.getOrDefault(value)

    private val DOMAIN_PATTERN = Regex(
        "^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+(:\\d+)?(/.*)?$",
    )

    private val HOME_HTML = """
        <!doctype html><html lang="zh"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>BKC</title><style>
        *{box-sizing:border-box;margin:0;padding:0}
        body{font-family:system-ui,-apple-system,sans-serif;background:#FAF8F3;color:#26231E;
             display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}
        .card{max-width:480px;width:100%;text-align:center}
        .mark{width:56px;height:56px;margin:0 auto 24px;background:#C8863C;
              clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%)}
        h1{font-size:24px;font-weight:600;letter-spacing:-.02em}
        .sub{color:#6E685C;font-size:14px;margin-top:8px}
        .line{height:1px;background:#EDE9DF;margin:32px 0}
        .grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px;text-align:left}
        .item{border:1px solid #EDE9DF;border-radius:8px;padding:14px;font-size:13px;color:#6E685C}
        .item b{display:block;color:#26231E;font-size:14px;margin-bottom:4px}
        </style></head><body><div class="card">
        <div class="mark"></div>
        <h1>欢迎使用 BKC Browser</h1>
        <div class="sub">由 BKC 内核驱动</div>
        <div class="line"></div>
        <div class="grid">
          <div class="item"><b>标签</b>多标签隔离浏览</div>
          <div class="item"><b>导航</b>前进后退与刷新</div>
          <div class="item"><b>书签</b>收藏常用站点</div>
          <div class="item"><b>历史</b>回溯访问记录</div>
        </div></div></body></html>
    """.trimIndent()
}

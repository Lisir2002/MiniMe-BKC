package com.bkc.browser.util

import com.bkc.browser.engine.BrowserEngine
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

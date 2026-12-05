package com.bkc.browser.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import android.widget.ImageView
import com.bkc.browser.log.BkcLogger
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * 搜索引擎快捷栏图标加载器。
 *
 * 需求：引擎图标改用联网获取的官方原生 favicon，更显"官方"；这些图标不自绘。
 * 其余 UI 图标仍沿用自绘 SVG（黑白灰主题），不受本类影响。
 *
 * 策略：
 * - 内存 LruCache 缓存已解码的图标，避免重复下载；
 * - 后台线程 HttpURLConnection 下载，主线程回写 ImageView；
 * - 任何失败（无网络/超时/解码失败/非图）静默回退到传入的自绘 drawable，
 *   保证离线也能看到图标，不影响浏览体验。
 */
object EngineIconLoader {
    private const val TAG = "EngineIconLoader"
    private val mainHandler = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()
    private val cache = object : LruCache<String, Bitmap>(64) {
        override fun sizeOf(key: String, value: Bitmap): Int = 1
    }

    /**
     * 加载引擎图标到 [view]。
     * @param key 缓存键（engine.key）
     * @param url 官方 favicon 地址
     * @param fallbackRes 下载失败时回退的自绘 drawable 资源 id
     */
    fun load(key: String, url: String, fallbackRes: Int, view: ImageView) {
        // 用 tag 防止列表/复用导致的错位回写：只有当前 tag 匹配的 view 才更新。
        view.tag = key
        cache.get(key)?.let { view.setImageBitmap(it); return }
        io.execute {
            val bitmap = try {
                download(url)
            } catch (t: Throwable) {
                BkcLogger.w(TAG, "load $key failed: ${t.message}")
                null
            }
            mainHandler.post {
                if (view.tag != key) return@post // view 已被复用，丢弃这次结果
                if (bitmap != null) {
                    cache.put(key, bitmap)
                    view.setImageBitmap(bitmap)
                } else {
                    view.setImageResource(fallbackRes)
                }
            }
        }
    }

    private fun download(urlStr: String): Bitmap? {
        if (urlStr.isBlank()) return null
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 4000
                readTimeout = 4000
                setRequestProperty("User-Agent", "Mozilla/5.0 (compatible; BKC Browser)")
                instanceFollowRedirects = true
            }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) return null
            conn.inputStream.use { stream ->
                val bytes = stream.readBytes()
                val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
                // 统一缩放到 26dp 级别的显示尺寸，避免 favicon 尺寸各异。
                val target = 96
                val largest = maxOf(decoded.width, decoded.height)
                if (largest <= target) return decoded
                val ratio = target.toFloat() / largest
                return Bitmap.createScaledBitmap(
                    decoded,
                    maxOf(1, (decoded.width * ratio).toInt()),
                    maxOf(1, (decoded.height * ratio).toInt()),
                    true,
                )
            }
        } finally {
            conn?.disconnect()
        }
    }
}

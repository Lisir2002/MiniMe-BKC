package com.bkc.browser.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.LruCache
import android.view.View

/**
 * 标签缩略图缓存：按标签 id 存当前页面的真实截图。
 *
 * 抓取时机：切换/关闭标签之前，对当前可见页调用 GeckoView.capturePixels()，
 * 异步拿到 Bitmap 后 put(id, bitmap)。多窗口卡片优先显示缓存缩略图，
 * 没有缓存（如刚新建还没渲染）时回退到站点首字母占位。
 *
 * 用 LruCache 限制内存，最多 16 张、按像素估算容量。
 */
object TabThumbnailCache {
    private val cache: LruCache<Long, Bitmap> = object : LruCache<Long, Bitmap>(16 * 1024) {
        override fun sizeOf(key: Long, value: Bitmap): Int {
            // 以 KB 计（bitmap 字节数 / 1024），上限 16*1024 KB = 16MB。
            return Math.max(1, value.byteCount / 1024)
        }

        override fun entryRemoved(
            evicted: Boolean,
            key: Long,
            oldValue: Bitmap,
            newValue: Bitmap?,
        ) {
            if (evicted && !oldValue.isRecycled) oldValue.recycle()
        }
    }

    fun put(id: Long, bitmap: Bitmap?) {
        if (bitmap == null || bitmap.isRecycled) return
        synchronized(this) { cache.put(id, bitmap) }
    }

    fun get(id: Long): Bitmap? = synchronized(this) { cache.get(id) }

    fun remove(id: Long) {
        synchronized(this) { cache.remove(id) }
    }

    fun clear() {
        synchronized(this) { cache.evictAll() }
    }

    /** 把任意 Android View（如原生首页 homeLayer）渲染成缩略图 Bitmap。 */
    fun fromView(view: View): Bitmap? = try {
        val w = if (view.width > 0) view.width else 720
        val h = if (view.height > 0) view.height else 1280
        // 卡片预览不需要全分辨率，缩到约 1/3，省内存。
        val scale = 0.34f
        val bw = Math.max(1, (w * scale).toInt())
        val bh = Math.max(1, (h * scale).toInt())
        val bitmap = Bitmap.createBitmap(bw, bh, Bitmap.Config.RGB_565)
        val canvas = Canvas(bitmap)
        canvas.scale(scale, scale)
        view.draw(canvas)
        bitmap
    } catch (t: Throwable) {
        null
    }
}

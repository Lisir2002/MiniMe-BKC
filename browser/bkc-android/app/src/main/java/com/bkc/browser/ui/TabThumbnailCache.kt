package com.bkc.browser.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.util.LruCache
import android.view.View
import androidx.core.content.ContextCompat
import com.bkc.browser.R
import kotlin.math.max

/**
 * 标签缩略图缓存：按标签 id 存当前页面的真实截图。
 *
 * 抓取时机：切换/关闭标签之前，对当前可见页调用 GeckoView.capturePixels()，
 * 异步拿到 Bitmap 后 put(id, bitmap)。多窗口卡片优先显示缓存缩略图，
 * 没有有效缓存（刚新建 / 抓到空白）时回退到站点首字母占位。
 *
 * 用 LruCache 限制内存，最多约 16MB。
 */
object TabThumbnailCache {
    /** 卡片预览最大边，超过则缩放，杜绝全屏原图挤爆缓存。 */
    private const val MAX_EDGE = 640

    private val cache: LruCache<Long, Bitmap> = object : LruCache<Long, Bitmap>(12 * 1024) {
        override fun sizeOf(key: Long, value: Bitmap): Int {
            return max(1, value.byteCount / 1024)
        }

        // 不在这里 recycle()：被 evict 的 Bitmap 可能仍被 RecyclerView 的
        // ImageView 引用着显示，recycle 会让正在显示的卡片变空白/异常。
        // 交给 GC 回收即可，缩略图已被缩到小图，常驻几张也不会占用过多内存。
    }

    fun put(id: Long, bitmap: Bitmap?) {
        if (bitmap == null || bitmap.isRecycled) return
        // 先缩到卡片尺寸再检测空白：小图采样更快，且缓存里只留小图。
        val scaled = normalize(bitmap)
        // 空白图不入缓存，避免全白缩略图吞掉首字母占位。
        if (isBlank(scaled)) return
        synchronized(this) { cache.put(id, scaled) }
    }

    /** 统一缩放到 MAX_EDGE 以内，双保险：即使引擎回调给了全屏图也不会撑爆缓存。 */
    private fun normalize(bitmap: Bitmap): Bitmap {
        val w = bitmap.width
        val h = bitmap.height
        val longest = max(w, h)
        if (longest <= MAX_EDGE) return bitmap
        val ratio = MAX_EDGE.toFloat() / longest
        val nw = max(1, (w * ratio).toInt())
        val nh = max(1, (h * ratio).toInt())
        return try {
            Bitmap.createScaledBitmap(bitmap, nw, nh, true)
        } catch (t: Throwable) {
            bitmap
        }
    }

    /** 直接放入（用于已知有效的自绘插画，跳过检测）。 */
    fun putArtwork(id: Long, bitmap: Bitmap?) {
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

    /**
     * 空白检测：对图像做稀疏采样，若所有采样点都是"接近白/接近透明/纯单色"，
     * 视为无效抓图（典型于可见性不对的 View.draw 或 compositor 未就绪）。
     */
    private fun isBlank(bitmap: Bitmap): Boolean {
        return try {
            val w = bitmap.width
            val h = bitmap.height
            if (w < 2 || h < 2) return true
            val stepX = max(1, w / 16)
            val stepY = max(1, h / 16)
            var first: Int? = null
            var distinct = 0
            for (y in 0 until h step stepY) {
                for (x in 0 until w step stepX) {
                    val c = bitmap.getPixel(x, y)
                    val a = Color.alpha(c)
                    // 透明像素不计入差异
                    if (a < 24) continue
                    if (first == null) {
                        first = c
                        distinct = 1
                    } else if (c != first && distinct < 2) {
                        // 允许少量差异，超过 2 种颜色即认为有内容
                        distinct = 2
                    }
                    if (distinct >= 2) return false
                }
            }
            // 走到这里说明只有一种（或全透明）颜色 → 空白
            true
        } catch (t: Throwable) {
            // 检测失败按"有内容"处理，避免误杀正常缩略图
            false
        }
    }

    /**
     * 把任意 Android View 渲染成缩略图 Bitmap。
     * 注意：GONE 或尚未布局的 View 会抓出空白，调用方应配合 isBlank 校验；
     * 首页请优先用 [homeArtwork]。
     */
    fun fromView(view: View): Bitmap? = try {
        val w = if (view.width > 0) view.width else 720
        val h = if (view.height > 0) view.height else 1280
        val scale = 0.34f
        val bw = max(1, (w * scale).toInt())
        val bh = max(1, (h * scale).toInt())
        val bitmap = Bitmap.createBitmap(bw, bh, Bitmap.Config.RGB_565)
        val canvas = Canvas(bitmap)
        canvas.scale(scale, scale)
        view.draw(canvas)
        bitmap
    } catch (t: Throwable) {
        null
    }

    /** 首页缩略插画：把自绘矢量 drawable 渲染成稳定的 Bitmap。 */
    fun homeArtwork(context: Context): Bitmap? = try {
        val d: Drawable = ContextCompat.getDrawable(context, R.drawable.ic_home_thumb)
            ?: return null
        val bw = 320
        val bh = 180
        val bitmap = Bitmap.createBitmap(bw, bh, Bitmap.Config.RGB_565)
        val canvas = Canvas(bitmap)
        d.setBounds(0, 0, bw, bh)
        d.draw(canvas)
        bitmap
    } catch (t: Throwable) {
        null
    }
}

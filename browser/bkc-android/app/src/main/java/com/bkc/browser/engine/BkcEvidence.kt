package com.bkc.browser.engine

import android.content.Context
import android.content.SharedPreferences
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 本地直达证据层（rc20）。
 *
 * 设计目的：彻底避开「用被怀疑的通道去验证通道本身」的自证循环。
 * 这里记录的每一步都直接写 App 自己的 SharedPreferences，不经过
 * GeckoPreferenceController、JSWindowActor、native messaging 或任何
 * 内核组件；诊断页直接读本文件展示。
 *
 * 因此它回答的是最纯粹的问题：
 *   - 扩展到底装没装成功？（含失败原文）
 *   - MessageDelegate 到底装没装成功？
 *   - 扩展消息到底有没有到达 Java？（含消息内容摘要）
 *   - Java 首屏回调到底触发过几次？
 *   - 页面导航到底发生过几次？
 *
 * 任何一步为 0/空，都能精确指向断点，不再需要猜。
 */
object BkcEvidence {

    private const val PREF_NAME = "bkc_evidence"
    private const val KEY_LOG = "log"
    private const val KEY_FCP = "fcp"
    private const val KEY_EXT_MSG = "extMsg"
    private const val KEY_NAV = "nav"
    private const val MAX_ENTRIES = 40
    private val fmt = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault())

    @Volatile
    private var prefs: SharedPreferences? = null

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
    }

    /** 记录一条带真实时间戳的事件；同时写日志 Strip， newest first。 */
    fun record(tag: String, detail: String) {
        val p = prefs ?: return
        val line = "${fmt.format(Date())}  $tag  $detail"
        try {
            val old = p.getString(KEY_LOG, "") ?: ""
            val lines = (line + "\n" + old).lineSequence().take(MAX_ENTRIES).joinToString("\n")
            p.edit().putString(KEY_LOG, lines).apply()
        } catch (t: Throwable) {
            android.util.Log.w("BkcEvidence", "record failed: ${t.message}")
        }
    }

    fun bumpFcp() = bump(KEY_FCP)
    fun bumpExtMsg() = bump(KEY_EXT_MSG)
    fun bumpNav() = bump(KEY_NAV)

    private fun bump(key: String): Long {
        val p = prefs ?: return 0L
        val v = (p.getLong(key, 0L) + 1L)
        try {
            p.edit().putLong(key, v).apply()
        } catch (t: Throwable) {
            android.util.Log.w("BkcEvidence", "bump failed: ${t.message}")
        }
        return v
    }

    /** 诊断页直接读取的快照，完全不依赖内核通道。 */
    fun snapshot(): String {
        val p = prefs ?: return "本地证据未初始化"
        val sb = StringBuilder()
        sb.append("Java 首屏回调次数：").append(p.getLong(KEY_FCP, 0L)).append('\n')
        sb.append("扩展消息到达次数：").append(p.getLong(KEY_EXT_MSG, 0L)).append('\n')
        sb.append("页面导航次数：").append(p.getLong(KEY_NAV, 0L)).append('\n')
        sb.append("事件流水（最近 ").append(MAX_ENTRIES).append(" 条）：\n")
        sb.append(p.getString(KEY_LOG, "")?.trim().orEmpty())
        return sb.toString().trim()
    }
}

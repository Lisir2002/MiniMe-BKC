package com.bkc.browser.engine

import android.os.Handler
import android.os.Looper
import com.bkc.browser.log.BkcLogger
import org.json.JSONObject
import org.mozilla.geckoview.GeckoPreferenceController
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.WebExtension
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 扩展统计桥（rc19）：接收内置扩展 probe.js 经 native messaging 回传的
 * 页面资源统计，写入 bkc.diag.* pref 供诊断页展示。
 *
 * 为什么走这条通道：内核 JSWindowActor 的 content→parent 消息通道在真机
 * 上整体失效（FCP 链与 pageshow 自触发链计数均为 0），而内置扩展的
 * content script 通道已被六引擎适配长期验证可用。链路：
 *
 *   probe.js → runtime.sendMessage → background.js
 *   → runtime.sendNativeMessage("bkc_diag", …)
 *   → 本桥 MessageDelegate → setGeckoPref(user 分支) → 诊断页
 *
 * 计数口径：进程内累计，首次回传前异步从 pref 恢复初值，
 * 保证 App 重启后计数继续累加而不是清零。
 */
object BkcExtensionBridge {

    private const val TAG = "BkcExtensionBridge"
    private const val NATIVE_APP = "bkc_diag"
    private const val PREFIX = "bkc.diag."

    private const val KEY_VIDEO = "media.video"
    private const val KEY_AUDIO = "media.audio"
    private const val KEY_IMAGE = "media.image"
    private const val KEY_FILE = "media.file"
    private const val KEY_PAGES = "media.pages"
    private const val KEY_EXT_PROBE = "events.extProbe"

    /** 需要恢复初值的数值型 pref。 */
    private val RESTORE_KEYS = listOf(
        PREFIX + KEY_VIDEO,
        PREFIX + KEY_AUDIO,
        PREFIX + KEY_IMAGE,
        PREFIX + KEY_FILE,
        PREFIX + KEY_PAGES,
        PREFIX + KEY_EXT_PROBE,
    )

    private val counters = HashMap<String, Long>()
    private val initialized = AtomicBoolean(false)
    private val pending = ConcurrentLinkedQueue<JSONObject>()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var runtimeRef: GeckoRuntime? = null

    /** 由引擎在 ensureBuiltIn 成功后调用，安装消息委托。 */
    fun attach(runtime: GeckoRuntime, extension: WebExtension) {
        runtimeRef = runtime
        try {
            extension.setMessageDelegate(
                object : WebExtension.MessageDelegate {
                    override fun onMessage(
                        nativeApp: String,
                        message: Any,
                        sender: WebExtension.MessageSender,
                    ): GeckoResult<Any>? {
                        try {
                            BkcEvidence.record("EXT_MSG", "nativeApp=$nativeApp type=${message.javaClass.simpleName}")
                            BkcEvidence.bumpExtMsg()
                            if (nativeApp != NATIVE_APP) return null
                            val json = message as? JSONObject ?: return null
                            if (json.optString("type") != "bkc-stats") return null
                            enqueue(json)
                        } catch (t: Throwable) {
                            BkcEvidence.record("EXT_MSG_ERR", t.message ?: "unknown")
                            BkcLogger.w(TAG, "onMessage error: ${t.message}")
                        }
                        return null
                    }
                },
                NATIVE_APP,
            )
            BkcEvidence.record("DELEGATE", "installed: $NATIVE_APP")
            BkcLogger.i(TAG, "message delegate installed for $NATIVE_APP")
            restoreCounters()
        } catch (t: Throwable) {
            BkcEvidence.record("DELEGATE_ERR", t.message ?: "unknown")
            BkcLogger.w(TAG, "attach failed: ${t.message}")
        }
    }

    /** 壳层首屏证据：Java ContentDelegate.onFirstContentfulPaint 每次调用 +1。 */
    fun noteJavaFcp() {
        val n = BkcEvidence.bumpFcp()
        BkcEvidence.record("JAVA_FCP", "#$n")
        // rc19 bug 修复：此前只加内存计数，从未写入 pref，诊断页必然显示 —。
        try {
            GeckoPreferenceController.setGeckoPref(
                PREFIX + "java.fcp",
                n.toString(),
                GeckoPreferenceController.PREF_BRANCH_USER,
            )
        } catch (t: Throwable) {
            BkcEvidence.record("JAVA_FCP_WRITE_ERR", t.message ?: "unknown")
        }
    }

    // ---- 内部实现 ----

    private fun enqueue(json: JSONObject) {
        pending.add(json)
        if (initialized.get()) {
            drain()
        }
    }

    /** 异步从 pref 恢复累计初值，完成后开始消费队列。 */
    private fun restoreCounters() {
        try {
            GeckoPreferenceController.getGeckoPrefs(RESTORE_KEYS).accept(
                { prefs: List<GeckoPreferenceController.GeckoPreference<*>>? ->
                    val byName = (prefs ?: emptyList()).associateBy { it.pref }
                    synchronized(counters) {
                        counters[KEY_VIDEO] = longOf(byName[PREFIX + KEY_VIDEO])
                        counters[KEY_AUDIO] = longOf(byName[PREFIX + KEY_AUDIO])
                        counters[KEY_IMAGE] = longOf(byName[PREFIX + KEY_IMAGE])
                        counters[KEY_FILE] = longOf(byName[PREFIX + KEY_FILE])
                        counters[KEY_PAGES] = longOf(byName[PREFIX + KEY_PAGES])
                        counters[KEY_EXT_PROBE] = longOf(byName[PREFIX + KEY_EXT_PROBE])
                    }
                    initialized.set(true)
                    BkcLogger.i(TAG, "counters restored, draining ${pending.size} pending")
                    drain()
                },
                { e: Throwable? ->
                    BkcLogger.w(TAG, "restore failed: ${e?.message}（从 0 开始累计）")
                    initialized.set(true)
                    drain()
                },
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "restore threw: ${t.message}")
            initialized.set(true)
            drain()
        }
    }

    private fun drain() {
        while (true) {
            val json = pending.poll() ?: return
            try {
                handleStats(json)
            } catch (t: Throwable) {
                BkcLogger.w(TAG, "handleStats error: ${t.message}")
            }
        }
    }

    private fun handleStats(json: JSONObject) {
        val stats = json.optJSONObject("stats")
        val url = json.optString("url", "")
        val now = System.currentTimeMillis()

        if (stats != null) {
            bump(KEY_VIDEO, stats.optLong("video", 0))
            bump(KEY_AUDIO, stats.optLong("audio", 0))
            bump(KEY_IMAGE, stats.optLong("image", 0))
            bump(KEY_FILE, stats.optLong("file", 0))
            bump(KEY_PAGES, 1)
            bump(KEY_EXT_PROBE, 1)

            writeStr(KEY_VIDEO, counters[KEY_VIDEO])
            writeStr(KEY_AUDIO, counters[KEY_AUDIO])
            writeStr(KEY_IMAGE, counters[KEY_IMAGE])
            writeStr(KEY_FILE, counters[KEY_FILE])
            writeStr(KEY_PAGES, counters[KEY_PAGES])
            writeStr(KEY_EXT_PROBE, counters[KEY_EXT_PROBE])
            writeStr("media.total", totalOfResources())
            writeStr(
                "media.lastSummary",
                "video=${stats.optLong("video", 0)} audio=${stats.optLong("audio", 0)} " +
                    "image=${stats.optLong("image", 0)} file=${stats.optLong("file", 0)}",
            )
            writeStr("media.lastUrl", url)
            writeStr("media.lastTs", now)
        }

        // 扩展通道存活证据。
        writeBool("extChannelAlive", true)
        writeStr("extChannelUrl", url)

        // 搜索结果列表：probe.js 在每个页面顺带提取（有结果才写）。
        val search = json.optJSONArray("search")
        if (search != null && search.length() > 0) {
            val sb = StringBuilder()
            for (i in 0 until search.length()) {
                val item = search.optJSONObject(i) ?: continue
                sb.append(i + 1).append(". ")
                    .append(item.optString("title", "")).append("  ")
                    .append(item.optString("host", ""))
                    .append("\n").append(item.optString("url", "")).append("\n")
            }
            writeStr("search.status", "ok")
            writeStr("search.count", search.length())
            writeStr("search.page", url)
            writeStr("search.ts", now)
            writeStr("search.lines", sb.toString().trim())
        }

        BkcLogger.i(TAG, "stats: url=${url.take(80)}")
    }

    private fun bump(key: String, delta: Long) {
        synchronized(counters) {
            counters[key] = (counters[key] ?: 0L) + delta
        }
    }

    private fun totalOfResources(): Long = synchronized(counters) {
        (counters[KEY_VIDEO] ?: 0) + (counters[KEY_AUDIO] ?: 0) +
            (counters[KEY_IMAGE] ?: 0) + (counters[KEY_FILE] ?: 0)
    }

    private fun longOf(pref: GeckoPreferenceController.GeckoPreference<*>?): Long =
        (pref?.value as? Number)?.toLong() ?: run {
            (pref?.value as? String)?.toLongOrNull() ?: 0L
        }

    private fun writeStr(suffix: String, value: Any?) {
        try {
            GeckoPreferenceController.setGeckoPref(
                PREFIX + suffix,
                value?.toString() ?: "",
                GeckoPreferenceController.PREF_BRANCH_USER,
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "write $suffix failed: ${t.message}")
        }
    }

    private fun writeBool(suffix: String, value: Boolean) {
        try {
            GeckoPreferenceController.setGeckoPref(
                PREFIX + suffix,
                value,
                GeckoPreferenceController.PREF_BRANCH_USER,
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "write $suffix failed: ${t.message}")
        }
    }
}

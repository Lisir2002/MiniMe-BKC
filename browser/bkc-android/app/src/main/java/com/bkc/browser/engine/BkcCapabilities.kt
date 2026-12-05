package com.bkc.browser.engine

import android.os.Handler
import android.os.Looper
import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.GeckoPreferenceController
import org.mozilla.geckoview.GeckoRuntime
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

/**
 * BKC 内核能力默认启用。
 *
 * MiniMe-BKC 在 Gecko 底座上二开了一组“加强流通道”能力：视频/图片/
 * 下载文件/音频四类载荷各走专属通道，带配额、审计与旁路判定。能力代码
 * （bkc-sandbox 目录下的 sys.mjs 模块）与 unkernel.wasm（13.4MB）已随内核编译进
 * AAR 的 omni.ja，JSPI（wasm_js_promise_integration）默认开启——运行前提已具备。
 * 仅剩这些 pref 门控在内核里默认 false（零开销待命），需宿主 App 显式打开。
 *
 * 关键修复（rc15）：setGeckoPref 走 GeckoView 的 EventDispatcher 消息通道，
 * 而 runtime 刚创建时该通道可能尚未就绪，写入会异步失败——旧实现只打一行日志
 * 就放弃，导致“沙箱/采集门控其实一直没开”。现在改为带退避的重试，直到
 * 全部写入成功或达到上限，并把结果写进 bkc.diag.caps* 供诊断页直接查看。
 */
object BkcCapabilities {

    private const val TAG = "BkcCapabilities"
    private const val MAX_ATTEMPTS = 25
    private const val RETRY_DELAY_MS = 300L

    /**
     * 需要默认打开的布尔 pref。
     * bkc.sandbox.enabled                     —— 内核沙箱/加强通道总门控
     * bkc.sandbox.content.fileChannel.enabled —— 文件/图像载荷专属流通道（音频通道复用此门控）
     * bkc.sandbox.agent.enabled               —— Agent 控制面（视频/图片内容事实采集）
     * bkc.collector.*                         —— 智能采集（DOM 虚拟列表/直链/广告净化/分页）
     */
    private val BOOL_PREFS = arrayOf(
        "bkc.sandbox.enabled",
        "bkc.sandbox.content.fileChannel.enabled",
        "bkc.sandbox.agent.enabled",
        "bkc.collector.dom.enabled",
        "bkc.collector.directLinks.enabled",
        "bkc.collector.adShield.enabled",
        "bkc.collector.searchPaginator.enabled",
        // 资源探测：视频/音频/图片/文件只读统计（诊断页计数来源）。
        "bkc.collector.media.enabled",
    )

    private val handler = Handler(Looper.getMainLooper())

    @Volatile private var attempt = 0
    @Volatile private var finished = false

    /** 在 runtime 就绪后调用；异步重试设置，直到全部生效或超限。 */
    fun enable(runtime: GeckoRuntime) {
        attempt = 0
        finished = false
        applyOnce()
    }

    /** 首个会话打开后补一次（此时内核消息通道必定就绪）。 */
    fun reapply() {
        if (finished) return
        attempt = 0
        applyOnce()
    }

    private fun applyOnce() {
        if (finished) return
        attempt += 1
        val ok = Collections.synchronizedList(mutableListOf<String>())
        val errors = Collections.synchronizedList(mutableListOf<String>())
        val remaining = AtomicInteger(BOOL_PREFS.size)

        fun finishOne() {
            if (remaining.decrementAndGet() > 0) return
            onAttemptDone(ok, errors)
        }

        for (name in BOOL_PREFS) {
            try {
                // setGeckoPref 是 Java 静态方法，Kotlin 必须用类名调用。
                GeckoPreferenceController.setGeckoPref(
                    name,
                    true,
                    GeckoPreferenceController.PREF_BRANCH_DEFAULT,
                ).accept(
                    { ok.add(name); finishOne() },
                    { e: Throwable? ->
                        errors.add("$name:${e?.message ?: "unknown"}")
                        finishOne()
                    },
                )
            } catch (t: Throwable) {
                // 某个 pref 未在内核声明时可能抛异常，逐个兜底，不影响其余能力。
                errors.add("$name:throw ${t.message}")
                finishOne()
            }
        }
    }

    private fun onAttemptDone(ok: List<String>, errors: List<String>) {
        val applied = ok.size
        BkcLogger.i(TAG, "attempt #$attempt applied=$applied/${BOOL_PREFS.size}")
        writeStatus(applied, errors.firstOrNull())

        if (applied == BOOL_PREFS.size) {
            finished = true
            BkcLogger.i(TAG, "all capability prefs applied")
            return
        }
        if (attempt >= MAX_ATTEMPTS) {
            BkcLogger.w(TAG, "capability prefs incomplete after $attempt attempts")
            return
        }
        handler.postDelayed({ applyOnce() }, RETRY_DELAY_MS)
    }

    /**
     * 把结果写回 bkc.diag.caps*。这既是状态展示，也顺带验证
     * “App → 内核 pref 通道”是否真的可用（诊断页会读回）。
     */
    private fun writeStatus(applied: Int, firstError: String?) {
        try {
            GeckoPreferenceController.setGeckoPref(
                "bkc.diag.capsApplied",
                applied,
                GeckoPreferenceController.PREF_BRANCH_DEFAULT,
            ).accept({ }, { e: Throwable? -> BkcLogger.w(TAG, "write capsApplied failed: ${e?.message}") })
            GeckoPreferenceController.setGeckoPref(
                "bkc.diag.capsAttempts",
                attempt,
                GeckoPreferenceController.PREF_BRANCH_DEFAULT,
            ).accept({ }, { e: Throwable? -> BkcLogger.w(TAG, "write capsAttempts failed: ${e?.message}") })
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "write caps status error: ${t.message}")
        }
        if (firstError != null) {
            try {
                GeckoPreferenceController.setGeckoPref(
                    "bkc.diag.capsError",
                    firstError.take(200),
                    GeckoPreferenceController.PREF_BRANCH_DEFAULT,
                ).accept({ }, { e: Throwable? -> BkcLogger.w(TAG, "write capsError failed: ${e?.message}") })
            } catch (t: Throwable) {
                BkcLogger.w(TAG, "write capsError error: ${t.message}")
            }
        }
    }
}

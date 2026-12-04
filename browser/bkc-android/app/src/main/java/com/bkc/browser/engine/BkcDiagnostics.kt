package com.bkc.browser.engine

import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.GeckoPreferenceController
import org.mozilla.geckoview.GeckoResult

/**
 * BKC 内核能力诊断读取器。
 *
 * 内核侧 BKCDiagnostics.sys.mjs 在 GeckoView 特权上下文运行自检与采集触发，
 * 把结果写进 bkc.diag.* pref。本类用 GeckoView 官方 API 读回这些 pref，
 * 让 App 诊断页能真实展示“能力是否就绪 / 网页是否用到”，而不是猜测。
 */
object BkcDiagnostics {

    private const val TAG = "BkcDiagnostics"
    private const val PREFIX = "bkc.diag."

    /** 诊断项：pref 后缀 → 中文标签。 */
    private val BOOLEAN_ITEMS = listOf(
        "jspi" to "JSPI（wasm 同步能力）",
        "wasmModule" to "unkernel.wasm 已编入且可读",
        "shim" to "沙箱 shim 已加载",
        "sandboxEnabled" to "沙箱总门控",
        "fileChannel" to "文件/图像/音频通道",
        "agent" to "Agent 控制面",
        "actorRegistered" to "采集器 actor 已注册",
        "collectorDom" to "DOM 采集门控",
        "collectorAdShield" to "广告净化门控",
        "collectorDirectLinks" to "直链还原门控",
        "distroConfigured" to "发行版镜像已配置",
    )

    private val EVENT_ITEMS = listOf(
        "events.directLink" to "直链还原触发次数",
        "events.adShield" to "广告净化触发次数",
        "events.virtualList" to "虚拟列表触发次数",
        "events.domEvent" to "DOM 事件采集次数",
        "events.total" to "采集总触发次数",
    )

    private val TEXT_ITEMS = listOf(
        "wasmBytes" to "wasm 字节数",
        "elapsedMs" to "自检耗时(ms)",
        "phase" to "自检阶段",
        "error" to "错误",
        "ts" to "自检时间戳",
    )

    /** 读取结果：一行行已格式化的诊断文本。 */
    fun read(onResult: (String) -> Unit) {
        val names = (BOOLEAN_ITEMS.map { PREFIX + it.first } +
            EVENT_ITEMS.map { PREFIX + it.first } +
            TEXT_ITEMS.map { PREFIX + it.first })
        GeckoPreferenceController.getGeckoPrefs(names).accept(
            { prefs: List<GeckoPreferenceController.GeckoPreference<*>>? ->
                val byName = (prefs ?: emptyList()).associateBy { it.pref }
                val sb = StringBuilder()
                sb.append("门控 / 能力：\n")
                appendBool(sb, byName, BOOLEAN_ITEMS)
                sb.append("\n网页触发计数：\n")
                appendText(sb, byName, EVENT_ITEMS)
                sb.append("\n自检详情：\n")
                appendText(sb, byName, TEXT_ITEMS)
                onResult(sb.toString())
            },
            { e: Throwable? ->
                BkcLogger.w(TAG, "read diagnostics failed: ${e?.message}")
                onResult("读取诊断失败：${e?.message ?: "未知错误"}")
            },
        )
    }

    /** 触发内核重新自检（写 bkc.diag.trigger=true，内核 observer 响应后写回结果）。 */
    fun trigger(onDone: () -> Unit) {
        GeckoPreferenceController.setGeckoPref(
            PREFIX + "trigger",
            true,
            GeckoPreferenceController.PREF_BRANCH_USER,
        ).accept(
            {
                BkcLogger.i(TAG, "self-check triggered")
                onDone()
            },
            { e: Throwable? ->
                BkcLogger.w(TAG, "trigger failed: ${e?.message}")
                onDone()
            },
        )
    }

    private fun appendBool(
        sb: StringBuilder,
        byName: Map<String, GeckoPreferenceController.GeckoPreference<*>>,
        items: List<Pair<String, String>>,
    ) {
        items.forEach { (suffix, label) ->
            val p = byName[PREFIX + suffix]
            val value = p?.value
            val mark = when {
                value is Boolean -> if (value) "已启用" else "未启用"
                else -> "未知"
            }
            sb.append("  $mark  $label\n")
        }
    }

    private fun appendText(
        sb: StringBuilder,
        byName: Map<String, GeckoPreferenceController.GeckoPreference<*>>,
        items: List<Pair<String, String>>,
    ) {
        items.forEach { (suffix, label) ->
            val value = byName[PREFIX + suffix]?.value?.toString().takeIf { it?.isNotBlank() == true } ?: "—"
            sb.append("  $label：$value\n")
        }
    }
}

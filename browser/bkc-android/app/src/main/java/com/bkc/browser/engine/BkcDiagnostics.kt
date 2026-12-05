package com.bkc.browser.engine

import android.os.Handler
import android.os.Looper
import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.GeckoPreferenceController

/**
 * BKC 内核能力诊断读取器。
 *
 * 分三层展示，目的是让“卡在哪一环”一眼可见，而不是笼统地全部显示“未知”：
 *
 *  1. 链路自检：App 是否能把 pref 写进内核并读回（appProbe）、
 *     内核启动钩子是否执行（startupSeen / startupModuleLoaded）、
 *     诊断模块是否被加载（initCalled / loadError）。
 *  2. 能力就绪：JSPI / wasm / shim / 各门控的自检结果。
 *  3. 真实生效：内核里实际的门控 pref 值（bkc.sandbox.* / bkc.collector.*）
 *     与网页触发计数（events.*）。
 */
object BkcDiagnostics {

    private const val TAG = "BkcDiagnostics"
    private const val PREFIX = "bkc.diag."
    private val mainHandler = Handler(Looper.getMainLooper())

    /** App → 内核 的往返探针：写入后读回，即可判断 pref 通道是否可用。 */
    private const val PROBE = PREFIX + "appProbe"

    private enum class Kind { BOOL, TEXT }

    private data class Item(val pref: String, val label: String, val kind: Kind)

    private fun b(suffix: String, label: String) = Item(PREFIX + suffix, label, Kind.BOOL)
    private fun t(suffix: String, label: String) = Item(PREFIX + suffix, label, Kind.TEXT)

    private val CHAIN_BOOT = listOf(
        b("startupSeen", "内核启动钩子已执行"),
        b("initCalled", "诊断模块已初始化"),
        b("observerReady", "自检触发监听已就绪"),
        t("startupModuleLoaded", "启动模块版本"),
        t("inlineCheck", "内联自检版本"),
        t("startupStage", "启动阶段"),
        t("loadVia", "模块加载路径"),
        t("diagVersion", "诊断模块版本"),
        t("loadError", "模块加载错误"),
        t("appProbe", "App→内核回读"),
    )

    private val CAPABILITY = listOf(
        b("jspi", "JSPI（wasm 同步能力）"),
        b("wasmModule", "unkernel.wasm 已编入且可读"),
        b("shim", "沙箱 shim 已加载"),
        b("sandboxEnabled", "沙箱总门控"),
        b("fileChannel", "文件/图像/音频通道"),
        b("agent", "Agent 控制面"),
        b("actorRegistered", "采集器 actor 已注册"),
        b("collectorDom", "DOM 采集门控"),
        b("collectorAdShield", "广告净化门控"),
        b("collectorDirectLinks", "直链还原门控"),
        b("distroConfigured", "发行版镜像已配置"),
    )

    /** 内核里真正生效的门控 pref（App 写入 default 分支）。 */
    private val REAL_GATES = listOf(
        Item("bkc.sandbox.enabled", "真实：沙箱总门控", Kind.BOOL),
        Item("bkc.collector.dom.enabled", "真实：DOM 采集", Kind.BOOL),
        Item("bkc.collector.directLinks.enabled", "真实：直链还原", Kind.BOOL),
        Item("bkc.collector.adShield.enabled", "真实：广告净化", Kind.BOOL),
        Item(PREFIX + "capsApplied", "能力写入成功数", Kind.TEXT),
        Item(PREFIX + "capsAttempts", "能力写入尝试次数", Kind.TEXT),
        Item(PREFIX + "capsError", "能力写入错误", Kind.TEXT),
    )

    private val EVENTS = listOf(
        t("events.directLink", "直链还原触发次数"),
        t("events.adShield", "广告净化触发次数"),
        t("events.virtualList", "虚拟列表触发次数"),
        t("events.domEvent", "DOM 事件采集次数"),
        t("events.total", "采集总触发次数"),
    )

    private val DETAIL = listOf(
        t("phase", "自检阶段"),
        t("wasmBytes", "wasm 字节数"),
        t("elapsedMs", "自检耗时(ms)"),
        t("error", "错误"),
        t("actorRegisterError", "actor 注册提示"),
        t("observerError", "触发监听错误"),
        t("ts", "自检时间戳"),
    )

    private val ALL_NAMES: List<String> = (
        CHAIN_BOOT + CAPABILITY + REAL_GATES + EVENTS + DETAIL
        ).map { it.pref }.distinct()

    /** 读取并格式化全部诊断项。 */
    fun read(onResult: (String) -> Unit) {
        try {
            GeckoPreferenceController.getGeckoPrefs(ALL_NAMES).accept(
                { prefs: List<GeckoPreferenceController.GeckoPreference<*>>? ->
                    val byName = (prefs ?: emptyList()).associateBy { it.pref }
                    val sb = StringBuilder()
                    appendSection(sb, "链路自检", CHAIN_BOOT, byName)
                    appendSection(sb, "门控 / 能力", CAPABILITY, byName)
                    appendSection(sb, "真实生效（内核 pref）", REAL_GATES, byName)
                    appendSection(sb, "网页触发计数", EVENTS, byName)
                    appendSection(sb, "自检详情", DETAIL, byName)
                    onResult(sb.toString())
                },
                { e: Throwable? ->
                    BkcLogger.w(TAG, "read diagnostics failed: ${e?.message}")
                    onResult("读取诊断失败：${e?.message ?: "未知错误"}")
                },
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "read threw: ${t.message}")
            onResult("读取诊断异常：${t.message ?: "未知"}")
        }
    }

    /**
     * 打开诊断页时调用：先写往返探针，再触发内核自检，最后分三次读取。
     * 三次读取覆盖慢设备上自检异步完成的情况。
     */
    fun ensureFresh(onProgress: (String) -> Unit, onDone: (String) -> Unit) {
        writeProbe {
            trigger {
                val delays = longArrayOf(400, 1200, 2600)
                fun readAt(index: Int) {
                    read { text ->
                        if (index == delays.lastIndex) {
                            onDone(text)
                        } else {
                            onProgress(text)
                            mainHandler.postDelayed(
                                { readAt(index + 1) },
                                delays[index + 1] - delays[index],
                            )
                        }
                    }
                }
                mainHandler.postDelayed({ readAt(0) }, delays[0])
            }
        }
    }

    /** 写往返探针（user 分支，确保能被读回）。 */
    private fun writeProbe(onDone: () -> Unit) {
        try {
            GeckoPreferenceController.setGeckoPref(
                PROBE,
                "ok",
                GeckoPreferenceController.PREF_BRANCH_USER,
            ).accept(
                { onDone() },
                { e: Throwable? ->
                    BkcLogger.w(TAG, "probe write failed: ${e?.message}")
                    onDone()
                },
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "probe write threw: ${t.message}")
            onDone()
        }
    }

    /** 触发内核重新自检（写 bkc.diag.trigger=true，内核 observer 响应后写回结果）。 */
    fun trigger(onDone: () -> Unit) {
        try {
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
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "trigger threw: ${t.message}")
            onDone()
        }
    }

    private fun appendSection(
        sb: StringBuilder,
        title: String,
        items: List<Item>,
        byName: Map<String, GeckoPreferenceController.GeckoPreference<*>>,
    ) {
        sb.append(title).append("：\n")
        items.forEach { item ->
            val value = byName[item.pref]?.value
            when (item.kind) {
                Kind.BOOL -> {
                    val mark = when {
                        value is Boolean -> if (value) "已启用" else "未启用"
                        else -> "未知"
                    }
                    sb.append("  ").append(mark).append("  ").append(item.label).append('\n')
                }
                Kind.TEXT -> {
                    val text = value?.toString()?.takeIf { it.isNotBlank() } ?: "—"
                    sb.append("  ").append(item.label).append("：").append(text).append('\n')
                }
            }
        }
        sb.append('\n')
    }
}

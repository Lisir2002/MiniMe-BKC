package com.bkc.browser.engine

import android.os.Handler
import android.os.Looper
import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.GeckoPreferenceController
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * BKC 内核能力诊断读取器。
 *
 * 分五层展示，目的是让“卡在哪一环”和“能力到底用没用上”都一眼可见：
 *
 *  1. 链路自检：App 是否能把 pref 写进内核并读回（appProbe）、
 *     内核启动钩子是否执行、诊断模块是否被加载。
 *  2. 门控 / 能力：JSPI / wasm / shim / 各通道与门控的自检结果。
 *  3. 资源获取真实生效：视频 / 音频 / 图片 / 文件四类分别累计，
 *     数据来自内核在**每个网页**首屏后的实际 DOM 统计，不是静态开关。
 *  4. 搜索结果获取：可手动抓取当前页面的结果列表，独立验证。
 *  5. 采集触发计数与自检详情。
 */
object BkcDiagnostics {

    private const val TAG = "BkcDiagnostics"
    private const val PREFIX = "bkc.diag."
    private val mainHandler = Handler(Looper.getMainLooper())

    /** App → 内核 的往返探针：写入后读回，即可判断 pref 通道是否可用。 */
    private const val PROBE = PREFIX + "appProbe"

    /** 搜索结果抓取的触发 pref（char 类型，写入递增 token）。 */
    private const val SEARCH_TRIGGER = PREFIX + "searchTrigger"

    private enum class Kind { BOOL, TEXT, TS }

    private data class Item(val pref: String, val label: String, val kind: Kind)

    private fun b(suffix: String, label: String) = Item(PREFIX + suffix, label, Kind.BOOL)
    private fun t(suffix: String, label: String) = Item(PREFIX + suffix, label, Kind.TEXT)
    private fun ts(suffix: String, label: String) = Item(PREFIX + suffix, label, Kind.TS)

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
        b("fileChannel", "文件通道（视频/音频/图片同源）"),
        b("mediaChannel", "资源探测通道"),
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

    /** 资源获取：由内核在每个 http 页面的首屏后统计并累计。 */
    private val MEDIA = listOf(
        t("media.video", "视频 累计获取"),
        t("media.audio", "音频 累计获取"),
        t("media.image", "图片 累计获取"),
        t("media.file", "文件 累计获取"),
        t("media.total", "资源合计"),
        t("media.pages", "已探测页面数"),
        t("media.lastSummary", "最近一页明细"),
        t("media.lastUrl", "最近一页地址"),
        ts("media.lastTs", "最近探测时间"),
        t("media.lastError", "最近探测错误"),
    )

    /** 搜索结果获取：手动触发，独立验证。 */
    private val SEARCH = listOf(
        t("search.status", "抓取状态"),
        t("search.count", "抓取条目数"),
        t("search.page", "抓取页面"),
        ts("search.ts", "抓取时间"),
        t("search.lines", "抓取结果"),
    )

    private val EVENTS = listOf(
        t("events.resourceProbe", "资源探测自触发次数（pageshow 链）"),
        t("events.pageReady", "页面首屏触发次数（FCP 链）"),
        t("events.directLink", "直链还原触发次数"),
        t("events.adShield", "广告净化触发次数"),
        t("events.virtualList", "虚拟列表触发次数"),
        t("events.domEvent", "DOM 事件采集次数"),
        t("events.searchList", "搜索结果抓取次数"),
        t("events.total", "采集总触发次数"),
    )

    /** actor 消息通道健康度：区分「actor 没注册」与「FCP 事件链断了」。 */
    private val ACTOR_HEALTH = listOf(
        b("probeActorAlive", "探测 actor 消息通道存活"),
        t("probeActorUrl", "探测通道最近回传页面"),
        t("lastPageHost", "最近页面域名"),
        t("lastPageTs", "最近页面时间"),
        t("actorRegisterError", "actor 注册错误"),
        t("searchTriggerError", "搜索抓取监听错误"),
    )

    private val DETAIL = listOf(
        t("phase", "自检阶段"),
        t("wasmBytes", "wasm 字节数"),
        t("elapsedMs", "自检耗时(ms)"),
        t("error", "错误"),
        t("actorRegisterError", "actor 注册提示"),
        t("observerError", "触发监听错误"),
        t("searchObserverError", "搜索抓取监听错误"),
        ts("ts", "自检时间"),
        t("lastPageHost", "最近页面域名"),
    )

    private val ALL_NAMES: List<String> = (
        CHAIN_BOOT + CAPABILITY + REAL_GATES + MEDIA + SEARCH + EVENTS + ACTOR_HEALTH + DETAIL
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
                    appendSection(sb, "资源获取真实生效（累计）", MEDIA, byName)
                    appendSection(sb, "搜索结果列表获取", SEARCH, byName)
                    appendSection(sb, "网页触发计数", EVENTS, byName)
                    appendSection(sb, "actor 通道健康", ACTOR_HEALTH, byName)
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

    /**
     * 手动抓取当前页面的搜索结果列表。
     *
     * 写入递增 token 触发内核 observer，然后分两次延迟读取
     * （actor 往返需要时间，单次读可能拿到 running 状态）。
     * 回调参数为可直接展示的结果文本。
     */
    fun probeSearch(onDone: (String) -> Unit) {
        val token = System.currentTimeMillis().toString()
        try {
            GeckoPreferenceController.setGeckoPref(
                SEARCH_TRIGGER,
                token,
                GeckoPreferenceController.PREF_BRANCH_USER,
            ).accept(
                {
                    BkcLogger.i(TAG, "search probe triggered: $token")
                    mainHandler.postDelayed({ readSearchOnce(onDone, retried = false) }, 700)
                },
                { e: Throwable? ->
                    BkcLogger.w(TAG, "search probe write failed: ${e?.message}")
                    onDone("触发失败：${e?.message ?: "未知错误"}")
                },
            )
        } catch (t: Throwable) {
            BkcLogger.w(TAG, "search probe threw: ${t.message}")
            onDone("触发异常：${t.message ?: "未知"}")
        }
    }

    private fun readSearchOnce(onDone: (String) -> Unit, retried: Boolean) {
        val names = SEARCH.map { it.pref }
        try {
            GeckoPreferenceController.getGeckoPrefs(names).accept(
                { prefs: List<GeckoPreferenceController.GeckoPreference<*>>? ->
                    val byName = (prefs ?: emptyList()).associateBy { it.pref }
                    val status = byName[PREFIX + "search.status"]?.value?.toString().orEmpty()
                    // 仍在 running 且未重试过 → 再等一会儿读一次。
                    if (!retried && (status.isBlank() || status == "running")) {
                        mainHandler.postDelayed(
                            { readSearchOnce(onDone, retried = true) },
                            900,
                        )
                        return@accept
                    }
                    val sb = StringBuilder()
                    appendSection(sb, "搜索结果列表获取", SEARCH, byName)
                    onDone(sb.toString().trim())
                },
                { e: Throwable? ->
                    onDone("读取抓取结果失败：${e?.message ?: "未知错误"}")
                },
            )
        } catch (t: Throwable) {
            onDone("读取抓取结果异常：${t.message ?: "未知"}")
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
                Kind.TS -> {
                    val raw = value?.toString()?.takeIf { it.isNotBlank() }
                    sb.append("  ").append(item.label).append("：")
                        .append(formatTs(raw)).append('\n')
                }
            }
        }
        sb.append('\n')
    }

    /** 毫秒时间戳 → 本地可读时间；无法解析时保留原值。 */
    private fun formatTs(raw: String?): String {
        if (raw.isNullOrBlank()) return "—"
        val millis = raw.toLongOrNull() ?: return raw
        return try {
            SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(millis))
        } catch (t: Throwable) {
            raw
        }
    }
}

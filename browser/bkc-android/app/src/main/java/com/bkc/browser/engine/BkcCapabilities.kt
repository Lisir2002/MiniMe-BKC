package com.bkc.browser.engine

import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.GeckoPreferenceController
import org.mozilla.geckoview.GeckoRuntime

/**
 * BKC 内核能力默认启用。
 *
 * MiniMe-BKC 在 Gecko 底座上二开了一组“加强流通道”能力：视频/图片/
 * 下载文件/音频四类载荷各走专属通道，带配额、审计与旁路判定。能力代码
 * （bkcsandbox 目录下的 sys.mjs 模块）与 unkernel.wasm（13.4MB）已随内核编译进 AAR 的
 * omni.ja，JSPI（wasm_js_promise_integration）默认开启——运行前提已具备。
 * 仅剩这些 pref 门控在内核里默认 false（零开销待命），需宿主 App 显式打开。
 *
 * 本类在 GeckoRuntime 创建后一次性把这些 pref 设为 default 分支：
 * - 不需要任何用户开关，App 默认就用上内核的加强流能力；
 * - 用 default 分支而非 user 分支，不写进用户 profile，升级/清理无残留；
 * - pref 设置是异步的，失败只记日志，绝不影响内核正常启动。
 */
object BkcCapabilities {

    private const val TAG = "BkcCapabilities"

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
    )

    /** 在 runtime 就绪后调用；异步设置，无返回值、无开关。 */
    fun enable(runtime: GeckoRuntime) {
        for (name in BOOL_PREFS) {
            try {
                // setGeckoPref 是 Java 静态方法，Kotlin 必须用类名调用。
                GeckoPreferenceController.setGeckoPref(
                    name,
                    true,
                    GeckoPreferenceController.PREF_BRANCH_DEFAULT,
                ).accept(
                    { BkcLogger.i(TAG, "pref enabled: $name") },
                    { e: Throwable? -> BkcLogger.w(TAG, "enable pref failed: $name (${e?.message})") },
                )
            } catch (t: Throwable) {
                // 某些 pref 在内核里未声明时 setGeckoPref 可能抛异常，逐个兜底，
                // 保证一个失败不影响其余能力启用。
                BkcLogger.w(TAG, "enable pref error: $name (${t.message})")
            }
        }
        BkcLogger.i(TAG, "BKC capability prefs requested: ${BOOL_PREFS.size}")
    }
}

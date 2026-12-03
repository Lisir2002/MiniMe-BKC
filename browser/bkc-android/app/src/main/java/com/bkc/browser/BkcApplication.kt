package com.bkc.browser

import android.app.Application
import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.GeckoEngine
import com.bkc.browser.log.BkcCrashHandler
import com.bkc.browser.log.BkcLogger
import com.bkc.browser.log.NativeCrashReporter

/** 应用入口：进程级持有引擎单例与本地数据。 */
class BkcApplication : Application() {

    /** 引擎实例（整个进程共享一个 GeckoRuntime）。 */
    lateinit var engine: BrowserEngine
        private set

    override fun onCreate() {
        // 日志系统必须最先初始化，后续所有组件（含崩溃捕获）才有可靠落盘点。
        BkcLogger.init(this)
        BkcCrashHandler.install(this)
        // 在引擎初始化之前读取「上一次崩溃原因」：native 崩溃不经过 Java handler，
        // 只能靠系统 ApplicationExitInfo 在本次启动回溯。放最前确保即使本次再崩，
        // 上次的 tombstone 也已经落盘。
        NativeCrashReporter.inspect(this)
        BkcLogger.i(TAG, "Application.onCreate: initializing engine")
        super.onCreate()
        try {
            engine = GeckoEngine.getInstance(this)
            BkcLogger.i(TAG, "Engine initialized: ${engine.javaClass.simpleName}")
        } catch (t: Throwable) {
            // 引擎初始化失败是最常见的启动闪退点，必须落盘后再抛出
            BkcLogger.e(TAG, "FATAL: engine initialization failed", t)
            throw t
        }
    }

    override fun onTerminate() {
        super.onTerminate()
        BkcLogger.i(TAG, "Application.onTerminate")
        if (::engine.isInitialized) {
            // 进程级引擎由系统回收，此处仅保留接口，避免重复 shutdown
        }
    }

    companion object {
        private const val TAG = "BkcApplication"
        fun from(application: Application): BkcApplication = application as BkcApplication
    }
}

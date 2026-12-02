package com.bkc.browser

import android.app.Application
import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.GeckoEngine

/** 应用入口：进程级持有引擎单例与本地数据。 */
class BkcApplication : Application() {

    /** 引擎实例（整个进程共享一个 GeckoRuntime）。 */
    lateinit var engine: BrowserEngine
        private set

    override fun onCreate() {
        super.onCreate()
        engine = GeckoEngine.getInstance(this)
    }

    override fun onTerminate() {
        super.onTerminate()
        if (::engine.isInitialized) {
            // 进程级引擎由系统回收，此处仅保留接口，避免重复 shutdown
        }
    }

    companion object {
        fun from(application: Application): BkcApplication = application as BkcApplication
    }
}

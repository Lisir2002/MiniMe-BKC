package com.bkc.browser

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Process
import com.bkc.browser.engine.BkcEvidence
import com.bkc.browser.engine.BrowserEngine
import com.bkc.browser.engine.GeckoEngine
import com.bkc.browser.log.BkcCrashHandler
import com.bkc.browser.log.BkcLogger
import com.bkc.browser.log.NativeCrashReporter

/** 应用入口：进程级持有引擎单例与本地数据。 */
class BkcApplication : Application() {

    /** 引擎实例（整个主进程共享一个 GeckoRuntime）。 */
    lateinit var engine: BrowserEngine
        private set

    override fun onCreate() {
        super.onCreate()

        // ============================================================
        // 关键：GeckoView 是多进程架构。merged manifest 中有 90 个子进程
        // （:gpu / :rdd / :media / :isolatedTab_N / :zygoteTab ...），
        // 每个子进程启动时 Android 都会实例化本 Application 并调用 onCreate()。
        //
        // 若在子进程里也执行下面的引擎初始化，就会在子进程中再创建一个
        // GeckoRuntime —— 它会递归 fork 更多子进程、重复 mmap 208MB 的
        // libxul.so，进程数与内存指数爆炸，最终被系统以 SIGKILL(信号 9) 杀死。
        // 这正是 rc1~rc3 日志里「三个 PID 反复重启、status=9 SIGNALED」的根因。
        //
        // Gecko 子进程由 org.mozilla.gecko.process.GeckoServiceChildProcess
        // 自行通过 GeckoThread.launch() 初始化，不依赖本 Application 的 engine。
        // 因此子进程必须立即跳过全部初始化。
        // ============================================================
        if (!isMainProcess(this)) {
            // 子进程：不初始化日志/崩溃捕获/引擎，避免多进程写同一日志文件与递归 fork。
            return
        }

        // 日志系统必须最先初始化，后续所有组件（含崩溃捕获）才有可靠落盘点。
        BkcLogger.init(this)
        // 本地直达证据层：不依赖任何内核/扩展通道，诊断页可直接读。
        BkcEvidence.init(this)
        BkcEvidence.record("APP", "main process started")
        BkcCrashHandler.install(this)
        // 在引擎初始化之前读取「上一次崩溃原因」：native 崩溃不经过 Java handler，
        // 只能靠系统 ApplicationExitInfo 在本次启动回溯。放最前确保即使本次再崩，
        // 上次的 tombstone 也已经落盘。
        NativeCrashReporter.inspect(this)
        BkcLogger.i(TAG, "Application.onCreate: initializing engine (main process)")
        try {
            engine = GeckoEngine.getInstance(this)
            BkcLogger.i(TAG, "Engine initialized: ${engine.javaClass.simpleName}")
        } catch (t: Throwable) {
            // 引擎初始化失败是最常见的启动闪退点，必须落盘后再抛出
            BkcLogger.e(TAG, "FATAL: engine initialization failed", t)
            throw t
        }
    }

    /**
     * 判断当前是否为主进程。
     *
     * 主进程名等于包名；Gecko 所有子进程名都带冒号前缀（":gpu" 等）。
     * API 28+ 用 Application.getProcessName()，低版本回退 ActivityManager 遍历。
     */
    private fun isMainProcess(context: Context): Boolean {
        val processName = currentProcessName(context) ?: return true // 取不到则保守按主进程处理
        return processName == context.packageName
    }

    private fun currentProcessName(context: Context): String? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return Application.getProcessName()
        }
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val myPid = Process.myPid()
            am?.runningAppProcesses?.firstOrNull { it.pid == myPid }?.processName
        } catch (e: Throwable) {
            null
        }
    }

    override fun onTerminate() {
        super.onTerminate()
        if (!isMainProcess(this)) return
        BkcLogger.i(TAG, "Application.onTerminate")
    }

    /**
     * 取得当前存活的引擎。划掉任务后若进程被系统保留，旧 runtime 已 shutdown；
     * 此时重新创建，避免用户立刻重开 App 时复用已关闭的 runtime 而崩溃。
     */
    fun obtainEngine(): BrowserEngine {
        if (!::engine.isInitialized || engine.isShutdown) {
            BkcLogger.w(TAG, "engine was shutdown, recreating for foreground")
            engine = GeckoEngine.getInstance(this)
        }
        return engine
    }

    companion object {
        private const val TAG = "BkcApplication"
        fun from(application: Application): BkcApplication = application as BkcApplication
    }
}

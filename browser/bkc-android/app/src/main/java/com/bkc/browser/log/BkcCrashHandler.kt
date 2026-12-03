package com.bkc.browser.log

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.os.Process
import java.io.File
import java.io.FileWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Java 层未捕获异常处理器。
 *
 * 参考 Android 官方与业界实践：
 *  - 保存系统默认 handler，写盘后交还给系统（保证 ANR/崩溃弹窗行为不变）；
 *  - 崩溃现场同步刷盘（主流程不可依赖异步线程）；
 *  - 报告包含：完整堆栈 + cause 链、线程信息、设备/ABI/内存、面包屑。
 *
 * 注意：GeckoView 的 native 崩溃走独立进程的 [com.bkc.browser.crash.GeckoCrashService]，
 * 不会经过这里；两者报告落在同一外部目录。
 */
class BkcCrashHandler private constructor(
    private val context: Context,
    private val defaultHandler: Thread.UncaughtExceptionHandler?,
) : Thread.UncaughtExceptionHandler {

    @SuppressLint("MissingPermission")
    override fun uncaughtException(thread: Thread, throwable: Throwable) {
        try {
            val report = buildReport(thread, throwable)
            BkcLogger.writeCrashReport(report)
            BkcLogger.e(TAG, "FATAL crash on '${thread.name}'", throwable)
        } catch (e: Throwable) {
            android.util.Log.e(TAG, "Failed to persist crash report", e)
        } finally {
            // 交还系统默认处理（显示标准的“应用已停止”对话框）
            defaultHandler?.uncaughtException(thread, throwable)
                ?: Process.killProcess(Process.myPid())
        }
    }

    private fun buildReport(thread: Thread, t: Throwable): String {
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(Date())
        val sb = StringBuilder()
        sb.append("\n########## CRASH REPORT ##########\n")
        sb.append("file=crash-java-$stamp.txt\n")
        sb.append("time=${SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date())}\n")
        sb.append("pid=${Process.myPid()}  tid=${Process.myTid()}\n")
        sb.append("thread=${thread.name} (priority=${thread.priority}, daemon=${thread.isDaemon})\n")
        sb.append("device=${Build.MANUFACTURER}/${Build.MODEL}  android=${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})\n")
        sb.append("abi=${Build.SUPPORTED_ABIS.joinToString(",")}\n")
        sb.append("app=${appVersion()}\n")
        runtimeMemory(sb)
        sb.append("----- breadcrumbs -----\n")
        sb.append(BkcLogger.snapshotBreadcrumbs())
        sb.append("----- stack trace -----\n")
        appendThrowable(sb, t)
        sb.append("----- thread states -----\n")
        try {
            for ((t, stack) in Thread.getAllStackTraces()) {
                if (t.isDaemon && t.name != thread.name) continue
                sb.append("  [${t.name}] state=${t.state} stackDepth=${stack.size}\n")
                stack.take(6).forEach { frame -> sb.append("      at ").append(frame).append('\n') }
            }
        } catch (e: Throwable) {
            sb.append("  (unavailable: ${e.message})\n")
        }
        sb.append("################################\n")
        return sb.toString()
    }

    private fun appendThrowable(sb: StringBuilder, t: Throwable, depth: Int = 0) {
        val prefix = if (depth == 0) "" else "Caused by: "
        sb.append(prefix).append(t.javaClass.name).append(": ").append(t.message).append('\n')
        t.stackTrace.take(30).forEach { frame ->
            sb.append("    at ").append(frame.toString()).append('\n')
        }
        t.cause?.let { appendThrowable(sb, it, depth + 1) }
    }

    private fun runtimeMemory(sb: StringBuilder) {
        try {
            val r = Runtime.getRuntime()
            sb.append("memory: max=${r.maxMemory() / 1048576}MB  total=${r.totalMemory() / 1048576}MB  free=${r.freeMemory() / 1048576}MB\n")
        } catch (e: Throwable) {
            sb.append("memory: unavailable\n")
        }
    }

    private fun appVersion(): String = try {
        val p = context.packageManager.getPackageInfo(context.packageName, 0)
        "${p.versionName}(${p.longVersionCode})"
    } catch (e: Throwable) {
        "unknown"
    }

    companion object {
        private const val TAG = "BkcCrashHandler"

        fun install(context: Context) {
            val previous = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler(BkcCrashHandler(context.applicationContext, previous))
        }
    }
}

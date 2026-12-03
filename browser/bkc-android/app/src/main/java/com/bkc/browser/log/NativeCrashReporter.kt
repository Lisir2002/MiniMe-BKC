package com.bkc.browser.log

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 读取「上一次进程退出原因」——native 崩溃诊断的关键一环。
 *
 * 背景：GeckoView 的 libxul.so 是 native 代码，SIGSEGV/SIGABRT 会让进程直接被内核
 * 杀死，Java 层的 Thread.UncaughtExceptionHandler 根本不会被调用，GeckoView 自己的
 * crashHandler 服务在启动早期崩溃时也来不及拉起。因此 Java 日志里看不到任何崩溃堆栈。
 *
 * 官方方案（API 30+，API 31+ 可读 native tombstone）：
 * ActivityManager.getHistoricalProcessExitReasons() 返回本应用进程（含 Gecko 子进程）
 * 的历史退出原因，其中 REASON_CRASH_NATIVE 的 getTraceInputStream() 是系统生成的
 * tombstone（protobuf 格式），含信号、故障地址、寄存器、native backtrace。
 *
 * 本类在每次 Application.onCreate 最早阶段调用，把「上次异常退出」落盘到外部日志目录：
 *  - 结构化字段（reason / pid / 进程名 / status 信号 / 内存）；
 *  - tombstone 原始 .pb 字节（可离线用 AOSP tombstone.proto 解析）；
 *  - 从 protobuf 提取的可打印字符串（直接可见崩溃函数名、库名、abort message）。
 *
 * 去重：用 SharedPreferences 记录已处理的 (timestamp@pid)，避免每次启动重复写。
 */
object NativeCrashReporter {

    private const val TAG = "NativeCrashReporter"
    private const val PREFS = "bkc_exit_inspector"
    private const val KEY_LAST = "last_handled_key"

    /** 在 BkcLogger.init() 之后、引擎初始化之前调用。 */
    fun inspect(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return // API < 30 不支持
        try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return
            val infos: List<ApplicationExitInfo> = am.getHistoricalProcessExitReasons(null, 0, 20)
            if (infos.isEmpty()) {
                BkcLogger.i(TAG, "no historical exit records")
                return
            }
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val lastHandled = prefs.getString(KEY_LAST, "") ?: ""
            // 列表按时间倒序；只处理最近一条「异常退出」，且必须是尚未处理过的。
            for (info in infos) {
                if (!isAbnormal(info.reason)) continue
                val key = "${info.timestamp}@${info.pid}"
                if (key == lastHandled) {
                    BkcLogger.i(TAG, "latest abnormal exit already handled: $key")
                    return
                }
                writeReport(context, info)
                prefs.edit().putString(KEY_LAST, key).apply()
                BkcLogger.i(TAG, "recorded previous exit: ${reasonName(info.reason)} key=$key")
                return
            }
        } catch (e: Throwable) {
            BkcLogger.e(TAG, "inspect failed", e)
        }
    }

    private fun isAbnormal(reason: Int): Boolean = when (reason) {
        ApplicationExitInfo.REASON_CRASH,
        ApplicationExitInfo.REASON_CRASH_NATIVE,
        ApplicationExitInfo.REASON_ANR,
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE,
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE,
        ApplicationExitInfo.REASON_LOW_MEMORY,
        ApplicationExitInfo.REASON_DEPENDENCY_DIED,
        ApplicationExitInfo.REASON_SIGNALED -> true
        else -> false
    }

    @SuppressLint("MissingPermission")
    private fun writeReport(context: Context, info: ApplicationExitInfo) {
        val dir = BkcLogger.logDirectory()
        if (dir == null) {
            BkcLogger.w(TAG, "log dir unavailable, skip exit report")
            return
        }
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(Date(info.timestamp))
        val sb = StringBuilder()
        sb.append("\n########## PREVIOUS PROCESS EXIT ##########\n")
        sb.append("file=crash-exit-$stamp.txt\n")
        sb.append("reason=${reasonName(info.reason)} (${info.reason})\n")
        sb.append("pid=${info.pid}  process=${info.processName}\n")
        sb.append("time=${SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date(info.timestamp))}\n")
        sb.append("status=${info.status}  (>0=exit code, <0=killed by signal -N)\n")
        sb.append("importance=${info.importance}  pss=${info.pss}KB  rss=${info.rss}KB\n")
        sb.append("description=${info.description ?: "(none)"}\n")
        sb.append("############################################\n")
        BkcLogger.writeCrashReport(sb.toString())

        // native 崩溃：保存 tombstone protobuf 原始字节 + 提取可读字符串
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            info.reason == ApplicationExitInfo.REASON_CRASH_NATIVE
        ) {
            try {
                val trace = info.traceInputStream
                if (trace == null) {
                    BkcLogger.writeCrashReport("\n[tombstone] traceInputStream = null (可能被环形缓冲覆盖)\n")
                } else {
                    val bytes = trace.readBytes()
                    val pbFile = File(dir, "tombstone-$stamp.pb")
                    FileOutputStream(pbFile).use { it.write(bytes) }
                    val strings = extractPrintable(bytes)
                    val rpt = buildString {
                        append("\n----- tombstone strings (protobuf ${bytes.size} bytes) -----\n")
                        append("saved=${pbFile.name}\n")
                        append(strings.joinToString("\n"))
                        append("\n----- end tombstone strings -----\n")
                    }
                    BkcLogger.writeCrashReport(rpt)
                    BkcLogger.i(TAG, "tombstone saved: ${bytes.size} bytes, ${strings.size} strings")
                }
            } catch (e: Throwable) {
                BkcLogger.e(TAG, "tombstone read failed", e)
                BkcLogger.writeCrashReport("\n[tombstone] read failed: ${e.javaClass.simpleName}: ${e.message}\n")
            }
        }
    }

    /** 从 protobuf 字节流提取连续可打印 ASCII（tombstone 里含函数名/库名/abort message）。 */
    private fun extractPrintable(bytes: ByteArray, minLen: Int = 4): List<String> {
        val out = ArrayList<String>()
        val cur = StringBuilder()
        for (b in bytes) {
            val c = b.toInt() and 0xFF
            if (c in 0x20..0x7E) {
                cur.append(c.toChar())
            } else {
                if (cur.length >= minLen) out.add(cur.toString())
                cur.setLength(0)
            }
        }
        if (cur.length >= minLen) out.add(cur.toString())
        // 去重并保持顺序，限制条数避免日志爆炸
        return out.distinct().take(300)
    }

    private fun reasonName(reason: Int): String = when (reason) {
        ApplicationExitInfo.REASON_CRASH -> "JAVA_CRASH"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "NATIVE_CRASH"
        ApplicationExitInfo.REASON_ANR -> "ANR"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INIT_FAILURE"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
        ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
        ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
        ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
        else -> "UNKNOWN"
    }
}

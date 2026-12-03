package com.bkc.browser.log

import android.content.Context
import android.os.Build
import android.os.Environment
import android.util.Log
import java.io.File
import java.io.FileWriter
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.ArrayDeque
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.locks.ReentrantLock

/**
 * BKC 日志系统 —— 分级日志 + 环形缓冲 + 落盘到外部目录。
 *
 * 设计依据（联网调研结论）：
 *  - Android 官方 app-specific 外部目录：getExternalFilesDir("logs")，
 *    Android 4.4+ 无需任何存储权限，用户可在
 *    /sdcard/Android/data/com.bkc.browser/files/logs 直接取日志。
 *  - 分级 + 时间戳 + 线程 + tag + 消息；单文件 512KB 轮转，最多 8 个文件；
 *    崩溃时同步 flush，正常运行时单线程异步落盘。
 *  - 面包屑（用户操作轨迹）在崩溃时随堆栈一起落盘，便于还原现场。
 */
object BkcLogger {

    enum class Level(val priority: Int, val short: Char) {
        VERBOSE(2, 'V'), DEBUG(3, 'D'), INFO(4, 'I'), WARN(5, 'W'), ERROR(6, 'E');
    }

    private const val MAX_FILE_BYTES = 512 * 1024L
    private const val MAX_FILES = 8
    private const val LOG_FILE = "bkc-browser.log"
    private const val BREADCRUMB_LIMIT = 60

    private val lock = ReentrantLock()
    private val writerExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "bkc-log-writer").apply { isDaemon = true }
    }
    private val breadcrumbs = ArrayDeque<String>(BREADCRUMB_LIMIT)
    private val timeFmt = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US)

    @Volatile
    private var logDir: File? = null
    @Volatile
    private var minLevel = Level.DEBUG
    @Volatile
    private var initialized = false

    /** 在 Application.onCreate 最先调用。 */
    fun init(context: Context, debug: Boolean = false) {
        if (initialized) return
        initialized = true
        minLevel = if (debug) Level.VERBOSE else Level.DEBUG
        val dir = resolveLogDir(context)
        logDir = dir
        rotateIfNeeded(dir)
        // 记录设备/版本头信息（不含 IMEI 等隐私标识）
        val header = buildString {
            append("===== BKC Browser log session =====\n")
            append("time=${nowFull()}  pid=${android.os.Process.myPid()}\n")
            append("app=${appVersion(context)}  device=${Build.MANUFACTURER}/${Build.MODEL}\n")
            append("android=${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})  abi=${Build.SUPPORTED_ABIS.firstOrNull()}\n")
            append("logDir=${dir.absolutePath}  externalMounted=${Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED}\n")
            append("===================================\n")
        }
        writeSync(header)
        i(TAG, "Logger initialized -> ${dir.absolutePath}")
    }

    /** 外部目录不可用时回退到内部 filesDir，保证日志永不丢失。 */
    private fun resolveLogDir(context: Context): File {
        val external = try {
            context.getExternalFilesDir("logs")
        } catch (e: Throwable) {
            null
        }
        val dir = if (external != null && external.canWrite()) {
            external
        } else {
            File(context.filesDir, "logs").also { it.mkdirs() }
        }
        try {
            if (!dir.exists()) dir.mkdirs()
        } catch (e: Throwable) {
            // 极端情况下连目录都建不了，仅保留内存日志
        }
        return dir
    }

    fun v(tag: String, msg: String, t: Throwable? = null) = log(Level.VERBOSE, tag, msg, t)
    fun d(tag: String, msg: String, t: Throwable? = null) = log(Level.DEBUG, tag, msg, t)
    fun i(tag: String, msg: String, t: Throwable? = null) = log(Level.INFO, tag, msg, t)
    fun w(tag: String, msg: String, t: Throwable? = null) = log(Level.WARN, tag, msg, t)
    fun e(tag: String, msg: String, t: Throwable? = null) = log(Level.ERROR, tag, msg, t)

    fun log(level: Level, tag: String, msg: String, t: Throwable? = null) {
        if (!initialized || level.priority < minLevel.priority) return
        val line = buildString {
            append(timeFmt.format(Date())).append(' ')
            append(level.short).append('/').append(tag).append(": ").append(msg).append('\n')
            if (t != null) {
                append(android.util.Log.getStackTraceString(t)).append('\n')
            }
        }
        // logcat 同步输出，便于 adb logcat 实时观察
        when (level) {
            Level.VERBOSE -> Log.v(tag, msg, t)
            Level.DEBUG -> Log.d(tag, msg, t)
            Level.INFO -> Log.i(tag, msg, t)
            Level.WARN -> Log.w(tag, msg, t)
            Level.ERROR -> Log.e(tag, msg, t)
        }
        writerExecutor.execute { writeAsync(line) }
    }

    /** 面包屑：记录关键用户操作，崩溃时一并落盘。 */
    fun breadcrumb(event: String) {
        val entry = "${timeFmt.format(Date())} $event"
        synchronized(breadcrumbs) {
            breadcrumbs.addLast(entry)
            while (breadcrumbs.size > BREADCRUMB_LIMIT) breadcrumbs.removeFirst()
        }
    }

    fun snapshotBreadcrumbs(): String = synchronized(breadcrumbs) {
        if (breadcrumbs.isEmpty()) "(no breadcrumbs)\n"
        else breadcrumbs.joinToString("\n", postfix = "\n")
    }

    /** 崩溃现场：必须同步写入，不能依赖异步线程池。 */
    fun writeCrashReport(report: String) = writeSync(report)

    /** 供 UI 分享/查看：返回外部日志目录。 */
    fun logDirectory(): File? = logDir

    fun logFiles(): List<File> =
        logDir?.listFiles { f -> f.isFile && f.name.startsWith("bkc-") }
            ?.sortedByDescending { it.lastModified() } ?: emptyList()

    private fun writeAsync(line: String) {
        try {
            lock.lock()
            val dir = logDir ?: return
            rotateIfNeeded(dir)
            FileWriter(File(dir, LOG_FILE), true).use { it.write(line) }
        } catch (e: IOException) {
            Log.w(TAG, "write log failed: ${e.message}")
        } finally {
            lock.unlock()
        }
    }

    /** 崩溃用同步写，与异步写共用同一把锁，避免交错。 */
    private fun writeSync(text: String) {
        try {
            lock.lock()
            val dir = logDir ?: return
            rotateIfNeeded(dir)
            FileWriter(File(dir, LOG_FILE), true).use { it.write(text) }
        } catch (e: Throwable) {
            Log.w(TAG, "sync write log failed: ${e.message}")
        } finally {
            lock.unlock()
        }
    }

    private fun rotateIfNeeded(dir: File) {
        val current = File(dir, LOG_FILE)
        if (current.exists() && current.length() >= MAX_FILE_BYTES) {
            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
            current.renameTo(File(dir, "bkc-$stamp.log"))
        }
        val files = dir.listFiles { f -> f.isFile && f.name.startsWith("bkc-") }
            ?.sortedByDescending { it.lastModified() } ?: return
        if (files.size > MAX_FILES) {
            files.drop(MAX_FILES).forEach { it.delete() }
        }
    }

    private fun appVersion(context: Context): String = try {
        val p = context.packageManager.getPackageInfo(context.packageName, 0)
        "${p.versionName}(${p.longVersionCode})"
    } catch (e: Throwable) {
        "unknown"
    }

    private fun nowFull(): String =
        SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date())

    private const val TAG = "BkcLogger"
}

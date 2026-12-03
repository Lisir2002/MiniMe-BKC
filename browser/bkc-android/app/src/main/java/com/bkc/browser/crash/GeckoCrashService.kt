package com.bkc.browser.crash

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import com.bkc.browser.log.BkcLogger
import org.mozilla.geckoview.GeckoRuntime
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * GeckoView 原生崩溃处理器（独立进程 :crash）。
 *
 * 依据 GeckoView 官方文档：设置 GeckoRuntimeSettings.Builder.crashHandler() 后，
 * 原生崩溃会以 GeckoRuntime.ACTION_CRASHED 启动本 Service，extras 中含
 * EXTRA_MINIDUMP_PATH / EXTRA_EXTRAS_PATH / EXTRA_UUID / EXTRA_FATAL 等。
 *
 * 本 Service 把 minidump 与 extras 复制到外部日志目录，便于离线分析；
 * 不上传任何数据（隐私优先，minidump 可能含 PII）。
 */
class GeckoCrashService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android 8+ 前台服务必须在启动后尽快调用 startForeground
        try {
            startForeground(NOTIFICATION_ID, buildNotification())
        } catch (e: Throwable) {
            Log.w(TAG, "startForeground failed: ${e.message}")
        }
        if (intent != null && GeckoRuntime.ACTION_CRASHED == intent.action) {
            handleCrash(intent)
        }
        stopSelf(startId)
        return START_NOT_STICKY
    }

    private fun buildNotification(): Notification {
        val channelId = "bkc_crash_capture"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val existing = nm?.getNotificationChannel(channelId)
            if (existing == null) {
                nm?.createNotificationChannel(
                    NotificationChannel(channelId, "崩溃日志捕获", NotificationManager.IMPORTANCE_LOW)
                )
            }
        }
        return NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("BKC 正在保存崩溃日志")
            .setContentText("日志将写入外部存储目录")
            .setOngoing(true)
            .build()
    }

    private fun handleCrash(intent: Intent) {
        try {
            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(Date())
            val minidumpPath = intent.getStringExtra(GeckoRuntime.EXTRA_MINIDUMP_PATH)
            val extrasPath = intent.getStringExtra(GeckoRuntime.EXTRA_EXTRAS_PATH)
            val processType = intent.getStringExtra(GeckoRuntime.EXTRA_CRASH_PROCESS_TYPE) ?: "unknown"
            val remoteType = intent.getStringExtra(GeckoRuntime.EXTRA_CRASH_REMOTE_TYPE) ?: "unknown"
            val visibility = intent.getStringExtra(GeckoRuntime.EXTRA_CRASH_PROCESS_VISIBILITY) ?: "unknown"

            val dir = externalLogDir(this)
            val report = StringBuilder()
            report.append("\n########## GECKO NATIVE CRASH ##########\n")
            report.append("file=crash-gecko-$stamp.txt\n")
            report.append("time=${SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date())}\n")
            report.append("processType=$processType  remoteType=$remoteType  visibility=$visibility  pid=${android.os.Process.myPid()}\n")
            report.append("minidumpPath=$minidumpPath\n")
            report.append("extrasPath=$extrasPath\n")
            // extras 里有许多结构化字段，挑关键项写入报告
            intent.extras?.keySet()?.sorted()?.forEach { key ->
                if (key in SET_KEYS) return@forEach
                val v = try { intent.extras?.get(key)?.toString() } catch (e: Throwable) { "<unreadable>" }
                if (v != null && v.length <= 512) report.append("extra[$key]=$v\n")
            }
            report.append("####################################\n")

            // 复制 minidump 到外部目录（保留现场，便于后续符号化分析）
            val copiedNames = mutableListOf<String>()
            minidumpPath?.let { copyTo(it, File(dir, "minidump-$stamp.dmp"), copiedNames) }
            extrasPath?.let { copyTo(it, File(dir, "extras-$stamp.json"), copiedNames) }
            report.append("copied=${copiedNames.joinToString(",")}\n")

            BkcLogger.writeCrashReport(report.toString())
            BkcLogger.e(TAG, "Gecko native crash captured, processType=$processType")
        } catch (e: Throwable) {
            Log.e(TAG, "Failed to handle Gecko crash", e)
        }
    }

    private fun copyTo(src: String, dst: File, copied: MutableList<String>) {
        try {
            val source = File(src)
            if (!source.exists()) return
            FileInputStream(source).use { input ->
                FileOutputStream(dst).use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                    }
                    output.flush()
                }
            }
            copied.add(dst.name)
        } catch (e: Throwable) {
            Log.w(TAG, "copy minidump/extras failed: ${e.message}")
        }
    }

    /** 独立进程不能使用 BkcLogger 的目录缓存，这里按同样规则解析。 */
    private fun externalLogDir(context: Context): File {
        val external = try { context.getExternalFilesDir("logs") } catch (e: Throwable) { null }
        val dir = if (external != null && external.canWrite()) external else File(context.filesDir, "logs")
        if (!dir.exists()) try { dir.mkdirs() } catch (e: Throwable) { }
        return dir
    }

    private companion object {
        const val TAG = "GeckoCrashService"
        const val NOTIFICATION_ID = 1001
        val SET_KEYS = setOf(
            GeckoRuntime.EXTRA_MINIDUMP_PATH,
            GeckoRuntime.EXTRA_EXTRAS_PATH,
            GeckoRuntime.EXTRA_CRASH_PROCESS_TYPE,
            GeckoRuntime.EXTRA_CRASH_REMOTE_TYPE,
            GeckoRuntime.EXTRA_CRASH_PROCESS_VISIBILITY,
        )
    }
}

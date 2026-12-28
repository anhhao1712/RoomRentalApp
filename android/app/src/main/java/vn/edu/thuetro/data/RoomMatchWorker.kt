package vn.edu.thuetro.data

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import vn.edu.thuetro.ui.NotificationHelper
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Worker chạy ngầm định kỳ bằng WorkManager để đồng bộ các phòng mới phù hợp
 * ngay cả khi người dùng đóng ứng dụng hoặc FCM bị trễ.
 */
class RoomMatchWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val session = SessionManager(applicationContext)
        if (session.token.isNullOrBlank()) {
            return Result.success()
        }

        val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val forceScan = inputData.getBoolean(KEY_FORCE_SCAN, false)
        val lastSyncTs = prefs.getString(KEY_LAST_SYNC_TS, null)

        return try {
            val api = ApiClient.service(applicationContext)
            if (forceScan) {
                runCatching { api.scanRoomMatches() }
            }

            val response = api.matchNotifications(since = if (forceScan) null else lastSyncTs)
            if (!response.success) {
                return if (runAttemptCount < 2) Result.retry() else Result.failure()
            }

            val freshMatches = response.data.orEmpty()
                .filter { !NotificationHelper.isAlreadyShown(applicationContext, it.id) }
            val displayedCount = NotificationHelper.showRoomMatchBatch(applicationContext, freshMatches)

            val newestTs = freshMatches
                .mapNotNull { it.createdAt?.takeIf(String::isNotBlank) }
                .maxOrNull() ?: currentUtcIso()
            prefs.edit().putString(KEY_LAST_SYNC_TS, newestTs).apply()

            Result.success(workDataOf(KEY_NOTIFIED_COUNT to displayedCount))
        } catch (_: Exception) {
            if (runAttemptCount < 3) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val WORK_NAME_PERIODIC = "room_match_periodic_sync"
        const val WORK_NAME_IMMEDIATE = "room_match_immediate_scan"
        const val KEY_FORCE_SCAN = "force_scan"
        const val KEY_NOTIFIED_COUNT = "notified_count"
        private const val PREFS_NAME = "thue_tro_match_sync"
        private const val KEY_LAST_SYNC_TS = "last_sync_ts"

        fun schedulePeriodic(context: Context) {
            val appCtx = context.applicationContext
            if (SessionManager(appCtx).token.isNullOrBlank()) return

            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val request = PeriodicWorkRequestBuilder<RoomMatchWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()

            WorkManager.getInstance(appCtx).enqueueUniquePeriodicWork(
                WORK_NAME_PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                request
            )
        }

        fun triggerImmediateScan(context: Context, forceScan: Boolean = true): UUID {
            val appCtx = context.applicationContext
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val request = OneTimeWorkRequestBuilder<RoomMatchWorker>()
                .setConstraints(constraints)
                .setInputData(workDataOf(KEY_FORCE_SCAN to forceScan))
                .build()

            WorkManager.getInstance(appCtx).enqueueUniqueWork(
                WORK_NAME_IMMEDIATE,
                ExistingWorkPolicy.REPLACE,
                request
            )
            return request.id
        }

        fun cancelAll(context: Context) {
            val appCtx = context.applicationContext
            WorkManager.getInstance(appCtx).apply {
                cancelUniqueWork(WORK_NAME_PERIODIC)
                cancelUniqueWork(WORK_NAME_IMMEDIATE)
            }
            appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .clear()
                .apply()
            NotificationHelper.clearShownHistory(appCtx)
        }

        private fun currentUtcIso(): String =
            SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }.format(Date())
    }
}

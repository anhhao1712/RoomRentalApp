package vn.edu.thuetro.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.TaskStackBuilder
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.toBitmap
import coil.ImageLoader
import coil.request.ImageRequest
import coil.request.SuccessResult
import kotlinx.coroutines.withTimeoutOrNull
import vn.edu.thuetro.R
import vn.edu.thuetro.data.AppNotification

/**
 * Tạo kênh thông báo hệ thống và hiển thị thông báo phòng phù hợp (BigPictureStyle + Deep Link).
 */
object NotificationHelper {
    const val CHANNEL_ID = "room_match_channel"
    private const val CHANNEL_NAME = "Gợi ý phòng phù hợp"
    private const val GROUP_KEY_ROOM_MATCH = "vn.edu.thuetro.ROOM_MATCH_GROUP"
    private const val SUMMARY_NOTIFICATION_ID = 90001
    private const val PREFS_NAME = "thue_tro_match_sync"
    private const val KEY_SHOWN_IDS = "shown_ids"
    private const val MAX_SHOWN_IDS = 100

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return

        val channel = NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Thông báo tự động khi có phòng trọ phù hợp với sở thích của bạn."
            enableVibration(true)
            enableLights(true)
        }
        manager.createNotificationChannel(channel)
    }

    /** Thông báo tin nhắn và lịch xem phòng. */
    @SuppressLint("MissingPermission")
    fun showPush(context: Context, data: Map<String, String>) {
        if (!hasNotificationPermission(context)) return
        val isChat = data["type"] == "CHAT"
        val conversationId = data["conversationId"].orEmpty()
        if (isChat && conversationId == ChatActivity.visibleConversationId) return

        val channelId = if (isChat) "chat_channel" else "request_channel"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val name = if (isChat) "Tin nhắn" else "Lịch xem phòng"
            context.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(channelId, name, NotificationManager.IMPORTANCE_HIGH))
        }

        val target = if (isChat) {
            Intent(context, ChatActivity::class.java)
                .putExtra("conversation_id", conversationId)
                .putExtra("other_user_id", data["senderId"]?.toLongOrNull() ?: -1L)
                .putExtra("other_user_name", data["title"])
        } else {
            Intent(context, RequestsActivity::class.java)
        }
        // Mỗi cuộc trò chuyện hoặc yêu cầu chỉ giữ một thông báo.
        val id = (if (isChat) conversationId else data["notificationId"].orEmpty()).hashCode()
        val pendingIntent = TaskStackBuilder.create(context)
            .addNextIntent(Intent(context, MainActivity::class.java))
            .addNextIntent(target)
            .getPendingIntent(id, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

        val body = data["body"].orEmpty()
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_bell)
            .setColor(ContextCompat.getColor(context, R.color.primary))
            .setContentTitle(data["title"].orEmpty())
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        NotificationManagerCompat.from(context).notify(id, notification)
    }

    fun hasNotificationPermission(context: Context): Boolean {
        val runtimeGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        return runtimeGranted && NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun isAlreadyShown(context: Context, notificationId: Long): Boolean {
        if (notificationId <= 0L) return false
        return readShownIds(context).contains(notificationId.toString())
    }

    fun clearShownHistory(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_SHOWN_IDS)
            .apply()
    }

    @SuppressLint("MissingPermission")
    suspend fun showRoomMatchNotification(
        context: Context,
        notification: AppNotification,
        postSummary: Boolean = false
    ): Boolean {
        ensureChannel(context)
        if (!hasNotificationPermission(context)) return false
        if (notification.id > 0L && isAlreadyShown(context, notification.id)) return false

        val bitmap = loadRoomBitmap(context, notification.roomImage)
        val pendingIntent = buildDeepLinkPendingIntent(context, notification.roomId, notification.id)
        val subText = buildSubText(notification)

        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_bell)
            .setColor(ContextCompat.getColor(context, R.color.primary))
            .setContentTitle(notification.title.ifBlank { "Có phòng trọ phù hợp mới" })
            .setContentText(notification.body.ifBlank { "Nhấn để xem chi tiết phòng phù hợp." })
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setGroup(GROUP_KEY_ROOM_MATCH)
            .apply {
                if (!subText.isNullOrBlank()) setSubText(subText)
                if (bitmap != null) {
                    setLargeIcon(bitmap)
                    setStyle(
                        NotificationCompat.BigPictureStyle()
                            .bigPicture(bitmap)
                            .bigLargeIcon(null as Bitmap?)
                            .setSummaryText(notification.body)
                    )
                } else {
                    setStyle(NotificationCompat.BigTextStyle().bigText(buildExpandedBody(notification)))
                }
            }

        val notifKey = notificationIdFor(notification)
        NotificationManagerCompat.from(context).notify(notifKey, builder.build())
        if (notification.id > 0L) markAsShown(context, notification.id)

        if (postSummary) {
            postSummaryNotification(context, listOf(notification))
        }
        return true
    }

    @SuppressLint("MissingPermission")
    suspend fun showRoomMatchBatch(context: Context, notifications: List<AppNotification>): Int {
        if (notifications.isEmpty()) return 0
        ensureChannel(context)
        if (!hasNotificationPermission(context)) return 0

        val displayed = mutableListOf<AppNotification>()
        for (item in notifications.take(5)) {
            if (item.id > 0L && isAlreadyShown(context, item.id)) continue
            if (showRoomMatchNotification(context, item, postSummary = false)) {
                displayed.add(item)
            }
        }
        if (displayed.size >= 2) {
            postSummaryNotification(context, displayed)
        }
        return displayed.size
    }

    @SuppressLint("MissingPermission")
    private fun postSummaryNotification(context: Context, items: List<AppNotification>) {
        if (!hasNotificationPermission(context)) return
        val inbox = NotificationCompat.InboxStyle()
            .setBigContentTitle("${items.size} phòng phù hợp mới dành cho bạn")
        items.take(5).forEach { item ->
            inbox.addLine("${item.title} — ${item.body}")
        }

        val openListIntent = TaskStackBuilder.create(context).apply {
            addNextIntent(Intent(context, MainActivity::class.java))
            addNextIntent(Intent(context, NotificationsActivity::class.java))
        }.getPendingIntent(
            SUMMARY_NOTIFICATION_ID,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val summary = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_bell)
            .setColor(ContextCompat.getColor(context, R.color.primary))
            .setContentTitle("${items.size} phòng phù hợp mới")
            .setContentText("Nhấn để xem danh sách phòng vừa khớp tiêu chí của bạn.")
            .setStyle(inbox)
            .setGroup(GROUP_KEY_ROOM_MATCH)
            .setGroupSummary(true)
            .setAutoCancel(true)
            .setContentIntent(openListIntent)
            .build()

        NotificationManagerCompat.from(context).notify(SUMMARY_NOTIFICATION_ID, summary)
    }

    private fun buildDeepLinkPendingIntent(
        context: Context,
        roomId: Long?,
        notificationId: Long
    ): PendingIntent? {
        val stack = TaskStackBuilder.create(context).apply {
            addNextIntent(Intent(context, MainActivity::class.java))
            if (roomId != null && roomId > 0L) {
                addNextIntent(
                    Intent(context, RoomDetailActivity::class.java)
                        .putExtra("room_id", roomId)
                )
            } else {
                addNextIntent(Intent(context, NotificationsActivity::class.java))
            }
        }
        val requestCode = ((roomId ?: notificationId) and 0x7FFFFFFFL).toInt().coerceAtLeast(1)
        return stack.getPendingIntent(
            requestCode,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private suspend fun loadRoomBitmap(context: Context, imageUrl: String?): Bitmap? {
        val cleanUrl = imageUrl?.trim().orEmpty()
        if (cleanUrl.isEmpty()) return null
        return withTimeoutOrNull(4_000L) {
            runCatching {
                val loader = ImageLoader(context)
                val request = ImageRequest.Builder(context)
                    .data(cleanUrl)
                    .allowHardware(false)
                    .size(800, 450)
                    .build()
                val result = loader.execute(request) as? SuccessResult ?: return@runCatching null
                val drawable = result.drawable
                (drawable as? BitmapDrawable)?.bitmap ?: drawable.toBitmap()
            }.getOrNull()
        }
    }

    private fun buildSubText(notification: AppNotification): String? {
        val parts = mutableListOf<String>()
        notification.matchScore?.let { parts.add("Phù hợp $it%") }
        notification.roomPrice?.let { if (it > 0L) parts.add("${it.compactMoney()}/tháng") }
        return if (parts.isEmpty()) null else parts.joinToString(" • ")
    }

    private fun buildExpandedBody(notification: AppNotification): String {
        val reasons = notification.matchReasons.filter { it.isNotBlank() }
        return if (reasons.isEmpty()) {
            notification.body
        } else {
            "${notification.body}\n${reasons.joinToString(" • ")}"
        }
    }

    private fun notificationIdFor(notification: AppNotification): Int {
        val raw = if (notification.id > 0L) notification.id else (notification.roomId ?: System.currentTimeMillis())
        val mapped = (raw % Int.MAX_VALUE).toInt()
        return if (mapped == SUMMARY_NOTIFICATION_ID || mapped <= 0) 91000 else mapped
    }

    private fun readShownIds(context: Context): List<String> {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_SHOWN_IDS, "")
            .orEmpty()
        if (raw.isBlank()) return emptyList()
        return raw.split(",").filter { it.isNotBlank() }
    }

    private fun markAsShown(context: Context, notificationId: Long) {
        val idStr = notificationId.toString()
        val updated = (readShownIds(context).filter { it != idStr } + idStr).takeLast(MAX_SHOWN_IDS)
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SHOWN_IDS, updated.joinToString(","))
            .apply()
    }
}

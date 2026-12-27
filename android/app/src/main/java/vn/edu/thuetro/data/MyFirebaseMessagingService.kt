package vn.edu.thuetro.data

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import vn.edu.thuetro.ui.NotificationHelper

/**
 * Nhận push message từ Firebase Cloud Messaging ngay cả khi ứng dụng đã đóng
 * và hiển thị Android System Notification kèm ảnh phòng & deep link.
 */
class MyFirebaseMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        FcmTokenManager.uploadToken(applicationContext, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        val session = SessionManager(applicationContext)
        if (session.token.isNullOrBlank()) return
        // Bỏ qua push gửi cho tài khoản khác từng đăng nhập trên máy này.
        val recipientId = data["recipientId"]?.toLongOrNull()
        if (recipientId != null && recipientId != session.userId) return

        if (data["type"] != "ROOM_MATCH") {
            NotificationHelper.showPush(applicationContext, data)
            return
        }

        val notifId = data["notificationId"]?.toLongOrNull() ?: System.currentTimeMillis()
        val roomId = data["roomId"]?.toLongOrNull()
        val title = data["title"].orEmpty()
        val body = data["body"].orEmpty()
        val imageUrl = data["imageUrl"]?.takeIf { it.isNotBlank() }
        val matchScore = data["matchScore"]?.toIntOrNull()
        val roomPrice = data["roomPrice"]?.toLongOrNull()
        val roomDistrict = data["roomDistrict"]?.takeIf { it.isNotBlank() }
        val matchReasons = parseReasons(data["matchReasons"])

        val notification = AppNotification(
            id = notifId,
            userId = SessionManager(applicationContext).userId,
            type = "ROOM_MATCH",
            title = title,
            body = body,
            roomId = roomId,
            matchScore = matchScore,
            matchReasons = matchReasons,
            roomImage = imageUrl,
            roomPrice = roomPrice,
            roomDistrict = roomDistrict
        )

        CoroutineScope(Dispatchers.IO).launch {
            NotificationHelper.showRoomMatchNotification(applicationContext, notification)
        }
    }

    private fun parseReasons(raw: String?): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    arr.optString(i)?.takeIf { it.isNotBlank() }?.let(::add)
                }
            }
        }.getOrDefault(emptyList())
    }
}

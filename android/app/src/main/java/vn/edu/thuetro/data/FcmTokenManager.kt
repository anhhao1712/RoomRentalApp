package vn.edu.thuetro.data

import kotlinx.coroutines.withTimeoutOrNull
import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Đồng bộ FCM device token lên backend khi đã cấu hình Firebase (google-services.json).
 */
object FcmTokenManager {

    fun syncTokenIfAvailable(context: Context) {
        val appCtx = context.applicationContext
        if (SessionManager(appCtx).token.isNullOrBlank()) return
        if (!isFirebaseReady(appCtx)) return

        runCatching {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                val clean = token?.trim().orEmpty()
                if (clean.isEmpty()) return@addOnSuccessListener
                uploadToken(appCtx, clean)
            }
        }
    }

    fun uploadToken(context: Context, token: String?) {
        val appCtx = context.applicationContext
        if (SessionManager(appCtx).token.isNullOrBlank()) return
        CoroutineScope(Dispatchers.IO).launch {
            runCatching {
                ApiClient.service(appCtx).updateAlertSettings(
                    AlertSettingsUpdateRequest(fcmToken = token ?: "")
                )
            }
        }
    }

    /** Gọi trước khi xóa phiên để server ngừng đẩy thông báo tới máy này. */
    suspend fun unregister(context: Context) {
        val appCtx = context.applicationContext
        withTimeoutOrNull(3_000L) {
            runCatching {
                ApiClient.service(appCtx).updateAlertSettings(AlertSettingsUpdateRequest(fcmToken = ""))
            }
        }
    }

    private fun isFirebaseReady(context: Context): Boolean = runCatching {
        FirebaseApp.getApps(context).isNotEmpty() || FirebaseApp.initializeApp(context) != null
    }.getOrDefault(false)
}

package vn.edu.thuetro.vision

import android.graphics.Bitmap
import android.graphics.Rect

enum class CheckStatus {
    PASS,
    WARN,
    REJECT
}

data class QualityCheckItem(
    val layer: Int,
    val name: String,
    val status: CheckStatus,
    val scoreLabel: String,
    val detail: String
)

data class ImageScanResult(
    val workingBitmap: Bitmap,
    val originalWidth: Int,
    val originalHeight: Int,
    val dHash: String,
    val checks: List<QualityCheckItem>,
    val textSpamBoxes: List<Rect>,
    val faceBoxes: List<Rect>,
    val detectedLabels: List<String>,
    val elapsedMs: Long,
    val hasFaceBlurApplied: Boolean = false
) {
    val overallStatus: CheckStatus
        get() = when {
            checks.any { it.status == CheckStatus.REJECT } -> CheckStatus.REJECT
            checks.any { it.status == CheckStatus.WARN } -> CheckStatus.WARN
            else -> CheckStatus.PASS
        }

    val canUpload: Boolean
        get() = overallStatus != CheckStatus.REJECT

    val passCount: Int
        get() = checks.count { it.status == CheckStatus.PASS }

    val rejectCount: Int
        get() = checks.count { it.status == CheckStatus.REJECT }

    val warnCount: Int
        get() = checks.count { it.status == CheckStatus.WARN }
}

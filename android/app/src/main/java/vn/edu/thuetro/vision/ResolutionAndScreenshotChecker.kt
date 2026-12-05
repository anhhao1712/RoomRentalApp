package vn.edu.thuetro.vision

import android.graphics.Bitmap
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Tầng 1: Kiểm tra độ phân giải gốc & phát hiện ảnh chụp màn hình (screenshot).
 */
object ResolutionAndScreenshotChecker {

    private const val MIN_SHORT_SIDE_PX = 500
    private const val SCREENSHOT_ASPECT_THRESHOLD = 2.05

    fun analyze(bitmap: Bitmap, originalWidth: Int, originalHeight: Int): QualityCheckItem {
        val shortSide = min(originalWidth, originalHeight)
        val longSide = max(originalWidth, originalHeight)
        val aspectRatio = if (shortSide > 0) longSide.toDouble() / shortSide.toDouble() else 0.0
        val sizeLabel = "${originalWidth} × ${originalHeight}"

        if (shortSide < MIN_SHORT_SIDE_PX) {
            return QualityCheckItem(
                layer = 1,
                name = "Độ phân giải & Khung hình",
                status = CheckStatus.REJECT,
                scoreLabel = sizeLabel,
                detail = "Ảnh quá nhỏ (cạnh ngắn < ${MIN_SHORT_SIDE_PX}px), dễ vỡ nét khi người thuê phóng to."
            )
        }

        val hasUniformBars = hasUniformTopBottomLetterbox(bitmap)
        val isTallPortrait = originalHeight > originalWidth && aspectRatio > SCREENSHOT_ASPECT_THRESHOLD
        val isLikelyScreenshot = isTallPortrait || (aspectRatio > 1.75 && hasUniformBars)

        if (isLikelyScreenshot) {
            val ratioText = String.format(Locale.US, "%.2f:1", aspectRatio)
            return QualityCheckItem(
                layer = 1,
                name = "Độ phân giải & Khung hình",
                status = CheckStatus.WARN,
                scoreLabel = "$sizeLabel ($ratioText)",
                detail = "Nghi ngờ ảnh chụp màn hình (khung dài / có viền đen trắng). Nên dùng ảnh chụp gốc của phòng."
            )
        }

        return QualityCheckItem(
            layer = 1,
            name = "Độ phân giải & Khung hình",
            status = CheckStatus.PASS,
            scoreLabel = sizeLabel,
            detail = "Độ phân giải đạt chuẩn hiển thị sắc nét."
        )
    }

    /**
     * Phát hiện 2 dải màu đồng nhất (đen hoặc trắng) ở 5% đầu và 5% cuối ảnh — dấu hiệu screenshot từ MXH.
     */
    private fun hasUniformTopBottomLetterbox(source: Bitmap): Boolean {
        val scaled = BitmapDecodeHelper.scaleToMaxSide(source, 200)
        val w = scaled.width
        val h = scaled.height
        val bandH = (h * 0.05).toInt().coerceAtLeast(3)
        if (w < 20 || h < bandH * 4) return false

        val topStd = regionLuminanceStdDev(scaled, 0, bandH)
        val bottomStd = regionLuminanceStdDev(scaled, h - bandH, h)
        if (scaled !== source && !scaled.isRecycled) scaled.recycle()
        return topStd < 7.5 && bottomStd < 7.5
    }

    private fun regionLuminanceStdDev(bitmap: Bitmap, startY: Int, endY: Int): Double {
        val w = bitmap.width
        val rows = (endY - startY).coerceAtLeast(1)
        val pixels = IntArray(w * rows)
        bitmap.getPixels(pixels, 0, w, 0, startY, w, rows)
        var sum = 0.0
        var sumSq = 0.0
        for (p in pixels) {
            val lum = 0.299 * ((p shr 16) and 0xFF) +
                0.587 * ((p shr 8) and 0xFF) +
                0.114 * (p and 0xFF)
            sum += lum
            sumSq += lum * lum
        }
        val n = pixels.size.toDouble()
        val mean = sum / n
        return sqrt((sumSq / n - mean * mean).coerceAtLeast(0.0))
    }
}

package vn.edu.thuetro.vision

import android.graphics.Bitmap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Tầng 2: Phát hiện ảnh mờ / rung tay bằng Phương sai Toán tử Laplacian trên lưới 3×3 (Kotlin thuần).
 *
 * Việc chia lưới 3×3 và lấy trung bình Top 3 ô sắc nét nhất tránh báo lỗi oan trên ảnh phòng trọ
 * có nhiều mảng tường trắng trơn nhưng đồ nội thất vẫn rõ nét.
 */
object BlurDetector {

    const val REJECT_THRESHOLD = 80.0
    const val WARN_THRESHOLD = 140.0
    private const val ANALYSIS_MAX_SIDE = 400

    data class BlurMetrics(
        val gridTop3Variance: Double,
        val fullImageVariance: Double
    )

    fun computeMetrics(source: Bitmap): BlurMetrics {
        val scaled = BitmapDecodeHelper.scaleToMaxSide(source, ANALYSIS_MAX_SIDE)
        val w = scaled.width
        val h = scaled.height
        if (w < 6 || h < 6) {
            if (scaled !== source && !scaled.isRecycled) scaled.recycle()
            return BlurMetrics(0.0, 0.0)
        }

        val pixels = IntArray(w * h)
        scaled.getPixels(pixels, 0, w, 0, 0, w, h)
        if (scaled !== source && !scaled.isRecycled) scaled.recycle()

        val gray = DoubleArray(w * h) { i ->
            val p = pixels[i]
            0.299 * ((p shr 16) and 0xFF) +
                0.587 * ((p shr 8) and 0xFF) +
                0.114 * (p and 0xFF)
        }

        var fullSum = 0.0
        var fullSumSq = 0.0
        var fullN = 0

        val cellVars = ArrayList<Double>(9)
        val cw = max(1, w / 3)
        val ch = max(1, h / 3)

        for (gy in 0 until 3) {
            val y0 = max(1, gy * ch)
            val y1 = if (gy == 2) h - 1 else min(h - 1, (gy + 1) * ch)
            for (gx in 0 until 3) {
                val x0 = max(1, gx * cw)
                val x1 = if (gx == 2) w - 1 else min(w - 1, (gx + 1) * cw)
                var sum = 0.0
                var sumSq = 0.0
                var n = 0
                for (y in y0 until y1) {
                    val rowOffset = y * w
                    for (x in x0 until x1) {
                        val idx = rowOffset + x
                        val lap = gray[idx - 1] + gray[idx + 1] +
                            gray[idx - w] + gray[idx + w] -
                            4.0 * gray[idx]
                        sum += lap
                        sumSq += lap * lap
                        n += 1
                    }
                }
                if (n > 0) {
                    val mean = sum / n
                    val variance = (sumSq / n - mean * mean).coerceAtLeast(0.0)
                    cellVars.add(variance)
                    fullSum += sum
                    fullSumSq += sumSq
                    fullN += n
                }
            }
        }

        val top3Avg = if (cellVars.isEmpty()) 0.0 else cellVars.sortedDescending().take(3).average()
        val fullVar = if (fullN > 0) {
            val m = fullSum / fullN
            (fullSumSq / fullN - m * m).coerceAtLeast(0.0)
        } else {
            0.0
        }
        return BlurMetrics(top3Avg, fullVar)
    }

    fun analyze(source: Bitmap): QualityCheckItem {
        val metrics = computeMetrics(source)
        val score = metrics.gridTop3Variance
        val scoreInt = score.roundToInt()

        return when {
            score < REJECT_THRESHOLD -> QualityCheckItem(
                layer = 2,
                name = "Độ nét (Chống mờ)",
                status = CheckStatus.REJECT,
                scoreLabel = "$scoreInt / ${REJECT_THRESHOLD.toInt()} (Mờ)",
                detail = "Ảnh bị mờ, out nét hoặc rung tay (Laplacian = $scoreInt). Vui lòng chụp lại rõ nét hơn."
            )
            score < WARN_THRESHOLD -> QualityCheckItem(
                layer = 2,
                name = "Độ nét (Chống mờ)",
                status = CheckStatus.WARN,
                scoreLabel = "$scoreInt (Trung bình)",
                detail = "Ảnh hơi kém nét ở một số góc. Có thể đăng nhưng nên chụp lại chắc tay để thu hút hơn."
            )
            else -> QualityCheckItem(
                layer = 2,
                name = "Độ nét (Chống mờ)",
                status = CheckStatus.PASS,
                scoreLabel = "$scoreInt (Sắc nét)",
                detail = "Chi tiết nội thất và cạnh tường rõ nét, đạt chuẩn."
            )
        }
    }
}

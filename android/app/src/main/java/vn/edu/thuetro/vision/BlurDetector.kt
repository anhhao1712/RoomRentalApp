package vn.edu.thuetro.vision

import android.graphics.Bitmap
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Phát hiện ảnh mờ / mất nét / rung tay bằng kết hợp:
 *  - Chỉ số mờ cảm nhận 4 hướng (Crete Perceptual Blur Metric: ngang, dọc, 2 đường chéo)
 *  - Phương sai Laplacian theo lưới 3×3 ở độ phân giải 960px
 *
 * Bắt nhạy cả ảnh out nét lẫn ảnh rung tay nặng (motion blur) có vùng sáng/cửa sổ tương phản gắt.
 */
object BlurDetector {

    const val PERCEPTUAL_BLUR_REJECT_THRESHOLD = 0.54
    const val LAPLACIAN_REJECT_THRESHOLD = 45.0
    private const val ANALYSIS_MAX_SIDE = 960
    private const val BLUR_RADIUS = 4
    private const val MIN_EDGE_GRADIENT = 3.0

    data class BlurMetrics(
        val perceptualBlur: Double,
        val gridTop3Variance: Double,
        val fullImageVariance: Double
    )

    fun computeMetrics(source: Bitmap): BlurMetrics {
        val scaled = BitmapDecodeHelper.scaleToMaxSide(source, ANALYSIS_MAX_SIDE)
        val w = scaled.width
        val h = scaled.height
        if (w < 12 || h < 12) {
            if (scaled !== source && !scaled.isRecycled) scaled.recycle()
            return BlurMetrics(1.0, 0.0, 0.0)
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

        val blurH = boxBlurHorizontal(gray, w, h, BLUR_RADIUS)
        val blurV = boxBlurVertical(gray, w, h, BLUR_RADIUS)
        val blur2D = boxBlurVertical(blurH, w, h, BLUR_RADIUS)

        val scoreH = directionalBlurScore(gray, blurH, w, h, dx = 1, dy = 0)
        val scoreV = directionalBlurScore(gray, blurV, w, h, dx = 0, dy = 1)
        val scoreD1 = directionalBlurScore(gray, blur2D, w, h, dx = 1, dy = 1)
        val scoreD2 = directionalBlurScore(gray, blur2D, w, h, dx = -1, dy = 1)
        val perceptualBlur = maxOf(scoreH, scoreV, scoreD1, scoreD2)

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
        return BlurMetrics(perceptualBlur, top3Avg, fullVar)
    }

    private fun boxBlurHorizontal(src: DoubleArray, w: Int, h: Int, radius: Int): DoubleArray {
        val dst = DoubleArray(w * h)
        val prefix = DoubleArray(w + 1)
        for (y in 0 until h) {
            val row = y * w
            prefix[0] = 0.0
            for (x in 0 until w) {
                prefix[x + 1] = prefix[x] + src[row + x]
            }
            for (x in 0 until w) {
                val x0 = max(0, x - radius)
                val x1 = min(w - 1, x + radius)
                dst[row + x] = (prefix[x1 + 1] - prefix[x0]) / (x1 - x0 + 1)
            }
        }
        return dst
    }

    private fun boxBlurVertical(src: DoubleArray, w: Int, h: Int, radius: Int): DoubleArray {
        val dst = DoubleArray(w * h)
        val prefix = DoubleArray(h + 1)
        for (x in 0 until w) {
            prefix[0] = 0.0
            for (y in 0 until h) {
                prefix[y + 1] = prefix[y] + src[y * w + x]
            }
            for (y in 0 until h) {
                val y0 = max(0, y - radius)
                val y1 = min(h - 1, y + radius)
                dst[y * w + x] = (prefix[y1 + 1] - prefix[y0]) / (y1 - y0 + 1)
            }
        }
        return dst
    }

    private fun directionalBlurScore(
        orig: DoubleArray,
        blurred: DoubleArray,
        w: Int,
        h: Int,
        dx: Int,
        dy: Int
    ): Double {
        val xStart = if (dx < 0) -dx else 0
        val xEnd = if (dx > 0) w - dx else w
        val yEnd = if (dy > 0) h - dy else h

        var sumGrad = 0.0
        var sumDrop = 0.0

        for (y in 0 until yEnd) {
            val rowA = y * w
            val rowB = (y + dy) * w
            for (x in xStart until xEnd) {
                val iA = rowA + x
                val iB = rowB + x + dx
                val df = abs(orig[iB] - orig[iA])
                if (df >= MIN_EDGE_GRADIENT) {
                    val db = abs(blurred[iB] - blurred[iA])
                    sumGrad += df
                    if (df > db) sumDrop += (df - db)
                }
            }
        }

        if (sumGrad <= 1e-6) return 1.0
        return (1.0 - sumDrop / sumGrad).coerceIn(0.0, 1.0)
    }

    fun analyze(source: Bitmap): QualityCheckItem {
        val metrics = computeMetrics(source)
        val blurPct = (metrics.perceptualBlur * 100).roundToInt()
        val lapInt = metrics.gridTop3Variance.roundToInt()

        return if (metrics.perceptualBlur >= PERCEPTUAL_BLUR_REJECT_THRESHOLD ||
            metrics.gridTop3Variance < LAPLACIAN_REJECT_THRESHOLD
        ) {
            QualityCheckItem(
                layer = 2,
                name = "Độ nét",
                status = CheckStatus.REJECT,
                scoreLabel = "Mờ ($blurPct%)",
                detail = "Ảnh bị mờ hoặc rung tay. Vui lòng chụp lại rõ nét hơn."
            )
        } else {
            QualityCheckItem(
                layer = 2,
                name = "Độ nét",
                status = CheckStatus.PASS,
                scoreLabel = "Đạt ($lapInt)",
                detail = "Ảnh rõ nét."
            )
        }
    }
}

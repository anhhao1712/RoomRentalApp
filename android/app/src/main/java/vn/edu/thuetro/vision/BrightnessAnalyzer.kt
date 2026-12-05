package vn.edu.thuetro.vision

import android.graphics.Bitmap
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Tầng 3: Phân tích ánh sáng & độ tương phản qua Histogram 256 mức xám (Kotlin thuần).
 */
object BrightnessAnalyzer {

    private const val ANALYSIS_MAX_SIDE = 320

    data class ExposureMetrics(
        val meanBrightness: Double,
        val contrastStdDev: Double,
        val darkRatio: Double,
        val overexposedRatio: Double
    )

    fun computeMetrics(source: Bitmap): ExposureMetrics {
        val scaled = BitmapDecodeHelper.scaleToMaxSide(source, ANALYSIS_MAX_SIDE)
        val w = scaled.width
        val h = scaled.height
        val total = w * h
        if (total <= 0) {
            if (scaled !== source && !scaled.isRecycled) scaled.recycle()
            return ExposureMetrics(0.0, 0.0, 1.0, 0.0)
        }

        val pixels = IntArray(total)
        scaled.getPixels(pixels, 0, w, 0, 0, w, h)
        if (scaled !== source && !scaled.isRecycled) scaled.recycle()

        val hist = IntArray(256)
        var sum = 0.0
        var sumSq = 0.0

        for (p in pixels) {
            val r = (p shr 16) and 0xFF
            val g = (p shr 8) and 0xFF
            val b = p and 0xFF
            val lum = (0.299 * r + 0.587 * g + 0.114 * b).roundToInt().coerceIn(0, 255)
            hist[lum] += 1
            sum += lum
            sumSq += lum * lum
        }

        var darkCount = 0
        for (i in 0 until 45) darkCount += hist[i]
        var brightCount = 0
        for (i in 246..255) brightCount += hist[i]

        val n = total.toDouble()
        val mean = sum / n
        val stdDev = sqrt((sumSq / n - mean * mean).coerceAtLeast(0.0))

        return ExposureMetrics(
            meanBrightness = mean,
            contrastStdDev = stdDev,
            darkRatio = darkCount / n,
            overexposedRatio = brightCount / n
        )
    }

    fun analyze(source: Bitmap): QualityCheckItem {
        val m = computeMetrics(source)
        val meanInt = m.meanBrightness.roundToInt()
        val darkPct = (m.darkRatio * 100).roundToInt()
        val brightPct = (m.overexposedRatio * 100).roundToInt()
        val stdInt = m.contrastStdDev.roundToInt()

        return when {
            m.darkRatio > 0.65 || m.meanBrightness < 38.0 -> QualityCheckItem(
                layer = 3,
                name = "Ánh sáng & Tương phản",
                status = CheckStatus.REJECT,
                scoreLabel = "Quá tối (TB $meanInt/255)",
                detail = "Ảnh thiếu sáng nghiêm trọng ($darkPct% vùng tối), không nhìn rõ không gian phòng. Hãy bật đèn hoặc chụp ban ngày."
            )
            m.overexposedRatio > 0.50 || m.meanBrightness > 232.0 -> QualityCheckItem(
                layer = 3,
                name = "Ánh sáng & Tương phản",
                status = CheckStatus.REJECT,
                scoreLabel = "Cháy sáng ($brightPct%)",
                detail = "Ảnh bị lóa/cháy sáng quá mức, mất chi tiết phòng. Hãy tránh chụp ngược thẳng cửa sổ hoặc đèn."
            )
            m.contrastStdDev < 20.0 -> QualityCheckItem(
                layer = 3,
                name = "Ánh sáng & Tương phản",
                status = CheckStatus.REJECT,
                scoreLabel = "Mờ đục (ĐLC $stdInt)",
                detail = "Ảnh gần như đơn sắc hoặc bị che ống kính, không đủ độ tương phản."
            )
            m.darkRatio > 0.45 || m.overexposedRatio > 0.32 || m.contrastStdDev < 30.0 -> QualityCheckItem(
                layer = 3,
                name = "Ánh sáng & Tương phản",
                status = CheckStatus.WARN,
                scoreLabel = "TB $meanInt/255",
                detail = "Ánh sáng chưa thật sự cân bằng (vùng tối $darkPct%, lóa $brightPct%). Bật thêm đèn phòng sẽ đẹp hơn."
            )
            else -> QualityCheckItem(
                layer = 3,
                name = "Ánh sáng & Tương phản",
                status = CheckStatus.PASS,
                scoreLabel = "Cân bằng (TB $meanInt)",
                detail = "Độ sáng và tương phản hài hòa, nhìn rõ không gian phòng."
            )
        }
    }
}

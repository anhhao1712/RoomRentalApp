package vn.edu.thuetro.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Hỗ trợ ẩn danh khuôn mặt (pixelate + box blur trực tiếp trên Bitmap) và vẽ khung trực quan
 * khoanh vùng lỗi (SĐT/chữ rác, khuôn mặt) lên ảnh xem trước.
 */
object PrivacyFaceBlurHelper {

    /**
     * Trả về bản sao Bitmap đã làm mờ các vùng khuôn mặt (có mở rộng lề 12% cho tự nhiên và kín đáo).
     */
    fun blurRegions(source: Bitmap, regions: List<Rect>): Bitmap {
        val output = source.copy(Bitmap.Config.ARGB_8888, true)
        if (regions.isEmpty()) return output

        val w = output.width
        val h = output.height

        for (raw in regions) {
            val padX = (raw.width() * 0.12f).roundToInt()
            val padY = (raw.height() * 0.12f).roundToInt()
            val left = (raw.left - padX).coerceIn(0, w - 1)
            val top = (raw.top - padY).coerceIn(0, h - 1)
            val right = (raw.right + padX).coerceIn(left + 1, w)
            val bottom = (raw.bottom + padY).coerceIn(top + 1, h)
            val regionW = right - left
            val regionH = bottom - top
            if (regionW < 4 || regionH < 4) continue

            // Kích thước khối mosaic tỉ lệ với kích thước khuôn mặt để nhìn sạch sẽ, không thể nhận diện lại
            val blockSize = max(12, min(regionW, regionH) / 7)
            val pixels = IntArray(regionW * regionH)
            output.getPixels(pixels, 0, regionW, left, top, regionW, regionH)

            var by = 0
            while (by < regionH) {
                val yEnd = min(regionH, by + blockSize)
                var bx = 0
                while (bx < regionW) {
                    val xEnd = min(regionW, bx + blockSize)
                    var sumR = 0
                    var sumG = 0
                    var sumB = 0
                    var count = 0
                    for (y in by until yEnd) {
                        val row = y * regionW
                        for (x in bx until xEnd) {
                            val c = pixels[row + x]
                            sumR += (c shr 16) and 0xFF
                            sumG += (c shr 8) and 0xFF
                            sumB += c and 0xFF
                            count += 1
                        }
                    }
                    val avgColor = Color.rgb(sumR / count, sumG / count, sumB / count)
                    for (y in by until yEnd) {
                        val row = y * regionW
                        for (x in bx until xEnd) {
                            pixels[row + x] = avgColor
                        }
                    }
                    bx += blockSize
                }
                by += blockSize
            }
            output.setPixels(pixels, 0, regionW, left, top, regionW, regionH)
        }
        return output
    }

    /**
     * Vẽ khung khoanh vùng trực quan trên ảnh preview (không làm thay đổi ảnh gốc dùng để upload).
     */
    fun renderAnnotatedPreview(
        source: Bitmap,
        spamBoxes: List<Rect>,
        faceBoxes: List<Rect>,
        facesBlurred: Boolean
    ): Bitmap {
        val preview = BitmapDecodeHelper.scaleToMaxSide(source, 960).copy(Bitmap.Config.ARGB_8888, true)
        if (spamBoxes.isEmpty() && faceBoxes.isEmpty()) return preview

        val scaleX = preview.width.toFloat() / source.width.toFloat().coerceAtLeast(1f)
        val scaleY = preview.height.toFloat() / source.height.toFloat().coerceAtLeast(1f)
        val canvas = Canvas(preview)
        val strokeW = max(3f, preview.width / 180f)
        val textSize = max(24f, preview.width / 28f)

        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = strokeW
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
        }
        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            this.textSize = textSize
            isFakeBoldText = true
        }

        fun drawBox(raw: Rect, color: Int, label: String) {
            val rect = RectF(
                (raw.left * scaleX).coerceIn(strokeW, preview.width - strokeW),
                (raw.top * scaleY).coerceIn(strokeW, preview.height - strokeW),
                (raw.right * scaleX).coerceIn(strokeW, preview.width - strokeW),
                (raw.bottom * scaleY).coerceIn(strokeW, preview.height - strokeW)
            )
            strokePaint.color = color
            canvas.drawRoundRect(rect, 8f, 8f, strokePaint)

            val pad = textSize * 0.35f
            val labelW = textPaint.measureText(label) + pad * 2
            val labelH = textSize + pad * 1.4f
            val tagTop = if (rect.top - labelH >= 0f) rect.top - labelH else rect.top
            val tagRect = RectF(
                rect.left.coerceAtMost((preview.width - labelW).coerceAtLeast(0f)),
                tagTop,
                (rect.left + labelW).coerceAtMost(preview.width.toFloat()),
                (tagTop + labelH).coerceAtMost(preview.height.toFloat())
            )
            fillPaint.color = color
            canvas.drawRoundRect(tagRect, 6f, 6f, fillPaint)
            canvas.drawText(label, tagRect.left + pad, tagRect.bottom - pad * 0.85f, textPaint)
        }

        spamBoxes.forEach { drawBox(it, Color.parseColor("#DC2626"), "SĐT / Chữ rác") }
        val faceColor = if (facesBlurred) Color.parseColor("#16A34A") else Color.parseColor("#D97706")
        val faceLabel = if (facesBlurred) "Đã làm mờ" else "Khuôn mặt"
        faceBoxes.forEach { drawBox(it, faceColor, faceLabel) }

        return preview
    }
}

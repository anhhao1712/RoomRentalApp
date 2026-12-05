package vn.edu.thuetro.vision

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

data class DecodedImage(
    val bitmap: Bitmap,
    val originalWidth: Int,
    val originalHeight: Int
)

object BitmapDecodeHelper {

    /**
     * Giải mã Uri an toàn (không OOM), xoay đúng hướng EXIF và giữ độ phân giải đủ nét để phân tích/tải lên.
     */
    fun decodeForScan(context: Context, uri: Uri, maxWorkingSide: Int = 1600): DecodedImage? {
        val resolver = context.contentResolver

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        val rawW = bounds.outWidth
        val rawH = bounds.outHeight
        if (rawW <= 0 || rawH <= 0) return null

        val orientation = runCatching {
            resolver.openInputStream(uri)?.use {
                ExifInterface(it).getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_NORMAL
                )
            } ?: ExifInterface.ORIENTATION_NORMAL
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

        val rotated90 = orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
            orientation == ExifInterface.ORIENTATION_ROTATE_270 ||
            orientation == ExifInterface.ORIENTATION_TRANSPOSE ||
            orientation == ExifInterface.ORIENTATION_TRANSVERSE

        val origW = if (rotated90) rawH else rawW
        val origH = if (rotated90) rawW else rawH

        var sampleSize = 1
        while (max(rawW / sampleSize, rawH / sampleSize) > maxWorkingSide * 2) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, decodeOpts)
        } ?: return null

        val oriented = applyExifOrientation(decoded, orientation)
        val working = scaleToMaxSide(oriented, maxWorkingSide, recycleSource = oriented !== decoded)
        if (oriented !== decoded && working !== oriented) {
            oriented.recycle()
        }
        if (working !== decoded && !decoded.isRecycled) {
            decoded.recycle()
        }
        val argbMutable = if (working.config == Bitmap.Config.ARGB_8888 && working.isMutable) {
            working
        } else {
            val copy = working.copy(Bitmap.Config.ARGB_8888, true)
            if (copy !== working && !working.isRecycled) working.recycle()
            copy
        }
        return DecodedImage(argbMutable, origW, origH)
    }

    fun scaleToMaxSide(source: Bitmap, maxSide: Int, recycleSource: Boolean = false): Bitmap {
        val currentMax = max(source.width, source.height)
        if (currentMax <= maxSide) return source
        val ratio = maxSide.toFloat() / currentMax.toFloat()
        val targetW = (source.width * ratio).roundToInt().coerceAtLeast(1)
        val targetH = (source.height * ratio).roundToInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(source, targetW, targetH, true)
        if (recycleSource && scaled !== source && !source.isRecycled) {
            source.recycle()
        }
        return scaled
    }

    fun compressToJpegBytes(bitmap: Bitmap, quality: Int = 88): ByteArray {
        return ByteArrayOutputStream().use { out ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(50, 95), out)
            out.toByteArray()
        }
    }

    private fun applyExifOrientation(bitmap: Bitmap, orientation: Int): Bitmap {
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                matrix.postRotate(90f)
                matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                matrix.postRotate(270f)
                matrix.postScale(-1f, 1f)
            }
            else -> return bitmap
        }
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }
}

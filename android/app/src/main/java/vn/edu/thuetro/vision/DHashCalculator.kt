package vn.edu.thuetro.vision

import android.graphics.Bitmap
import vn.edu.thuetro.data.ImageHashCheckResponse
import java.util.Locale

/**
 * Tầng 4: Phát hiện ảnh trùng lặp gần đúng bằng Perceptual Difference Hash (dHash 64-bit)
 * và khoảng cách Hamming.
 */
object DHashCalculator {

    const val LOCAL_DUPLICATE_MAX_DISTANCE = 5
    const val REMOTE_STRICT_REJECT_DISTANCE = 3

    /**
     * Tính chuỗi dHash 64-bit (16 ký tự hex viết thường):
     * Thu ảnh về 9×8 xám → so sánh độ sáng pixel[x] > pixel[x + 1] trên từng hàng.
     */
    fun computeDHash(source: Bitmap): String {
        val small = Bitmap.createScaledBitmap(source, 9, 8, true)
        val pixels = IntArray(9 * 8)
        small.getPixels(pixels, 0, 9, 0, 0, 9, 8)
        if (small !== source && !small.isRecycled) small.recycle()

        val gray = DoubleArray(9 * 8) { i ->
            val p = pixels[i]
            0.299 * ((p shr 16) and 0xFF) +
                0.587 * ((p shr 8) and 0xFF) +
                0.114 * (p and 0xFF)
        }

        var hashBits = 0UL
        for (y in 0 until 8) {
            val rowOffset = y * 9
            for (x in 0 until 8) {
                hashBits = hashBits shl 1
                if (gray[rowOffset + x] > gray[rowOffset + x + 1]) {
                    hashBits = hashBits or 1UL
                }
            }
        }
        return String.format(Locale.US, "%016x", hashBits.toLong())
    }

    fun hammingDistance(hashA: String, hashB: String): Int {
        val a = hashA.trim().lowercase(Locale.US)
        val b = hashB.trim().lowercase(Locale.US)
        if (a.length != 16 || b.length != 16) return 64
        val valA = a.toULongOrNull(16) ?: return 64
        val valB = b.toULongOrNull(16) ?: return 64
        return (valA xor valB).countOneBits()
    }

    fun similarityPercent(distance: Int): Int {
        val clamped = distance.coerceIn(0, 64)
        return (((64 - clamped) * 100.0) / 64.0).toInt()
    }

    fun evaluate(
        candidateHash: String,
        localExistingHashes: Collection<String>,
        remoteCheck: ImageHashCheckResponse?
    ): QualityCheckItem {
        val minLocalDistance = localExistingHashes
            .map { hammingDistance(candidateHash, it) }
            .minOrNull()

        if (minLocalDistance != null && minLocalDistance <= LOCAL_DUPLICATE_MAX_DISTANCE) {
            val sim = similarityPercent(minLocalDistance)
            return QualityCheckItem(
                layer = 4,
                name = "Kiểm tra ảnh trùng (dHash)",
                status = CheckStatus.REJECT,
                scoreLabel = "Trùng $sim%",
                detail = "Ảnh này trùng với ảnh bạn vừa thêm trong tin đăng (khoảng cách Hamming = $minLocalDistance). Hãy chọn góc chụp khác."
            )
        }

        if (remoteCheck != null && remoteCheck.duplicate) {
            val dist = remoteCheck.distance ?: 0
            val sim = remoteCheck.similarity ?: similarityPercent(dist)
            val roomRef = remoteCheck.roomTitle?.let { " \"$it\"" }.orEmpty()
            val ownerRef = if (remoteCheck.isSameOwner) {
                "một tin đăng khác của bạn"
            } else {
                remoteCheck.ownerName?.let { "chủ trọ $it" } ?: "một chủ trọ khác"
            }

            if (!remoteCheck.isSameOwner && dist <= REMOTE_STRICT_REJECT_DISTANCE) {
                return QualityCheckItem(
                    layer = 4,
                    name = "Kiểm tra ảnh trùng (dHash)",
                    status = CheckStatus.REJECT,
                    scoreLabel = "Trùng $sim% hệ thống",
                    detail = "Ảnh trùng $sim% với tin$roomRef của $ownerRef. Hệ thống từ chối ảnh sao chép để chống tin ảo."
                )
            }
            return QualityCheckItem(
                layer = 4,
                name = "Kiểm tra ảnh trùng (dHash)",
                status = CheckStatus.WARN,
                scoreLabel = "Giống $sim%",
                detail = "Ảnh giống $sim% với tin$roomRef của $ownerRef. Nên dùng ảnh chụp mới thực tế của phòng."
            )
        }

        return QualityCheckItem(
            layer = 4,
            name = "Kiểm tra ảnh trùng (dHash)",
            status = CheckStatus.PASS,
            scoreLabel = "Ảnh mới",
            detail = "Không trùng với các ảnh đã thêm và chưa xuất hiện trên hệ thống."
        )
    }
}

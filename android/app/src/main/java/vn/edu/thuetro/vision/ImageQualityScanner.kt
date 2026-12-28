package vn.edu.thuetro.vision

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import vn.edu.thuetro.data.ImageHashCheckResponse

/**
 * Bộ điều phối kiểm định chất lượng ảnh 6 tầng chạy song song On-Device trước khi tải lên Cloudinary:
 *  1. Độ phân giải & chống ảnh chụp màn hình
 *  2. Độ nét (Laplacian Variance lưới 3×3) — từ chối ảnh mờ
 *  3. Độ sáng & tương phản (Histogram 256 mức xám)
 *  4. Chống ảnh trùng lặp (dHash 64-bit cục bộ + kiểm tra trùng trên server)
 *  5. Quét chữ spam / SĐT chèn lên ảnh (ML Kit Text Recognition offline)
 *  6. Kiểm tra chủ đề phòng & phát hiện khuôn mặt (ML Kit Image Labeling + Face Detection offline)
 */
object ImageQualityScanner {

    suspend fun scan(
        context: Context,
        uri: Uri,
        localExistingHashes: Collection<String> = emptyList(),
        remoteHashChecker: (suspend (String) -> ImageHashCheckResponse?)? = null
    ): ImageScanResult? = withContext(Dispatchers.Default) {
        val startMs = System.currentTimeMillis()
        val decoded = BitmapDecodeHelper.decodeForScan(context, uri) ?: return@withContext null
        val bitmap = decoded.bitmap

        coroutineScope {
            val layer1 = async {
                ResolutionAndScreenshotChecker.analyze(bitmap, decoded.originalWidth, decoded.originalHeight)
            }
            val layer2 = async {
                BlurDetector.analyze(bitmap)
            }
            val layer3 = async {
                BrightnessAnalyzer.analyze(bitmap)
            }
            val layer4 = async {
                val hash = DHashCalculator.computeDHash(bitmap)
                val remote = runCatching { remoteHashChecker?.invoke(hash) }.getOrNull()
                hash to DHashCalculator.evaluate(hash, localExistingHashes, remote)
            }
            val layer5 = async {
                MlKitVisionAnalyzer.analyzeTextSpam(bitmap)
            }
            val layer6 = async {
                MlKitVisionAnalyzer.analyzeTopicAndFaces(bitmap)
            }

            val check1 = layer1.await()
            val check2 = layer2.await()
            val check3 = layer3.await()
            val (dHash, check4) = layer4.await()
            val textReport = layer5.await()
            val topicReport = layer6.await()

            val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(1L)
            ImageScanResult(
                workingBitmap = bitmap,
                originalWidth = decoded.originalWidth,
                originalHeight = decoded.originalHeight,
                dHash = dHash,
                checks = listOf(check1, check2, check3, check4, textReport.check, topicReport.check),
                textSpamBoxes = textReport.spamBoxes,
                faceBoxes = topicReport.faceBoxes,
                detectedLabels = topicReport.detectedLabels,
                elapsedMs = elapsed
            )
        }
    }

    /**
     * Áp dụng làm mờ khuôn mặt lên bản sao Bitmap và cập nhật trạng thái Tầng 6 thành ĐẠT.
     */
    suspend fun applyFaceBlur(result: ImageScanResult): ImageScanResult = withContext(Dispatchers.Default) {
        if (result.faceBoxes.isEmpty()) return@withContext result
        val blurredBitmap = PrivacyFaceBlurHelper.blurRegions(result.workingBitmap, result.faceBoxes)
        val updatedChecks = result.checks.map { item ->
            if (item.layer == 6) {
                item.copy(
                    status = CheckStatus.PASS,
                    scoreLabel = "Đã làm mờ ${result.faceBoxes.size} mặt",
                    detail = "Đã tự động làm mờ khuôn mặt trên ảnh để bảo vệ quyền riêng tư trước khi tải lên."
                )
            } else {
                item
            }
        }
        result.copy(
            workingBitmap = blurredBitmap,
            checks = updatedChecks,
            hasFaceBlurApplied = true
        )
    }
}

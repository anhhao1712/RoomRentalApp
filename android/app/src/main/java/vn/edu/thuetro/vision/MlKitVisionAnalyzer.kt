package vn.edu.thuetro.vision

import android.graphics.Bitmap
import android.graphics.Rect
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetectorOptions
import com.google.mlkit.vision.label.ImageLabeling
import com.google.mlkit.vision.label.defaults.ImageLabelerOptions
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.roundToInt

data class TextSpamReport(
    val check: QualityCheckItem,
    val spamBoxes: List<Rect>
)

data class TopicAndPrivacyReport(
    val check: QualityCheckItem,
    val faceBoxes: List<Rect>,
    val detectedLabels: List<String>
)

/**
 * Tầng 5 & Tầng 6: Phân tích chữ spam/SĐT, kiểm tra chủ đề phòng và nhận diện khuôn mặt
 * bằng Google ML Kit On-Device (chạy offline 100%, không cần API key).
 */
object MlKitVisionAnalyzer {

    private val phoneRegex = Regex("""(?:\+?84|0)[\s.\-]*(?:3|5|7|8|9)(?:[\s.\-]*\d){8}""")
    private val urlRegex = Regex(
        """(?:https?://|www\.|\b[a-z0-9-]+\.(?:com|vn|net|org|io)\b|zalo\.me|fb\.com|facebook\.com)""",
        RegexOption.IGNORE_CASE
    )

    private val roomKeywords = setOf(
        "room", "interior", "interior design", "furniture", "bed", "bedroom", "living room",
        "bathroom", "kitchen", "floor", "flooring", "wall", "ceiling", "window", "door",
        "curtain", "table", "desk", "chair", "cabinet", "closet", "shelf", "cabinetry",
        "air conditioner", "fan", "lamp", "lighting", "building", "house", "home", "apartment",
        "real estate", "balcony", "stairs", "hallway", "tile", "wood", "property", "couch",
        "sofa", "mattress", "sink", "shower", "toilet", "refrigerator", "washing machine",
        "appliance", "television", "pillow", "cushion", "wardrobe", "shelving", "mirror",
        "architecture", "facade", "porch", "corridor", "loft", "studio", "home appliance"
    )

    private val offTopicKeywords = setOf(
        "food", "dish", "meal", "cuisine", "fast food", "dessert", "cake", "drink", "beverage",
        "coffee", "snack", "fruit", "vegetable", "selfie", "meme", "cartoon", "comics", "anime",
        "cat", "dog", "pet", "animal", "bird", "fish", "insect", "flower", "bouquet", "forest",
        "mountain", "beach", "ocean", "sea", "sunset", "sky", "car", "motorcycle", "vehicle",
        "bicycle", "truck", "receipt", "money", "currency", "cosmetics", "lipstick", "jewellery"
    )

    private val textRecognizer by lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }

    private val imageLabeler by lazy {
        ImageLabeling.getClient(
            ImageLabelerOptions.Builder()
                .setConfidenceThreshold(0.55f)
                .build()
        )
    }

    private val faceDetector by lazy {
        FaceDetection.getClient(
            FaceDetectorOptions.Builder()
                .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
                .setMinFaceSize(0.08f)
                .build()
        )
    }

    /** Tầng 5: Quét SĐT, link quảng cáo và mật độ chữ chèn lên ảnh. */
    suspend fun analyzeTextSpam(bitmap: Bitmap): TextSpamReport {
        return runCatching {
            val image = InputImage.fromBitmap(bitmap, 0)
            val visionText = textRecognizer.process(image).awaitResult()
            val imageArea = (bitmap.width.toDouble() * bitmap.height.toDouble()).coerceAtLeast(1.0)

            var hasPhone = false
            var hasUrl = false
            var totalTextArea = 0.0
            val spamBoxes = mutableListOf<Rect>()

            for (block in visionText.textBlocks) {
                val text = block.text.trim()
                if (text.isEmpty()) continue
                val box = block.boundingBox
                if (box != null) {
                    totalTextArea += (box.width().coerceAtLeast(0).toDouble() * box.height().coerceAtLeast(0).toDouble())
                }
                val blockHasPhone = phoneRegex.containsMatchIn(text)
                val blockHasUrl = urlRegex.containsMatchIn(text)
                if (blockHasPhone) hasPhone = true
                if (blockHasUrl) hasUrl = true
                if ((blockHasPhone || blockHasUrl) && box != null) {
                    spamBoxes.add(Rect(box))
                }
            }

            // Kiểm tra trên toàn văn bản phòng trường hợp SĐT bị tách qua 2 block sát nhau
            if (!hasPhone && phoneRegex.containsMatchIn(visionText.text)) {
                hasPhone = true
                if (spamBoxes.isEmpty()) {
                    visionText.textBlocks.mapNotNull { it.boundingBox }.forEach { spamBoxes.add(Rect(it)) }
                }
            }

            val textCoverage = (totalTextArea / imageArea).coerceIn(0.0, 1.0)
            val coveragePct = (textCoverage * 100).roundToInt()

            if (textCoverage > 0.20 && spamBoxes.isEmpty()) {
                visionText.textBlocks.mapNotNull { it.boundingBox }.forEach { spamBoxes.add(Rect(it)) }
            }

            val check = when {
                hasPhone || hasUrl -> {
                    val reason = listOfNotNull(
                        if (hasPhone) "số điện thoại" else null,
                        if (hasUrl) "link/website quảng cáo" else null
                    ).joinToString(" và ")
                    QualityCheckItem(
                        layer = 5,
                        name = "Chữ rác & SĐT trên ảnh",
                        status = CheckStatus.REJECT,
                        scoreLabel = "Phát hiện vi phạm",
                        detail = "Phát hiện chèn $reason lên ảnh phòng. Vui lòng dùng ảnh sạch để đảm bảo quy định đăng tin."
                    )
                }
                textCoverage > 0.20 -> QualityCheckItem(
                    layer = 5,
                    name = "Chữ rác & SĐT trên ảnh",
                    status = CheckStatus.REJECT,
                    scoreLabel = "Chữ chiếm $coveragePct%",
                    detail = "Chữ chèn che phủ quá nhiều diện tích ảnh ($coveragePct% > 20%). Hãy chọn ảnh chụp thật không chèn chữ."
                )
                textCoverage > 0.10 -> QualityCheckItem(
                    layer = 5,
                    name = "Chữ rác & SĐT trên ảnh",
                    status = CheckStatus.WARN,
                    scoreLabel = "Chữ chiếm $coveragePct%",
                    detail = "Ảnh có khá nhiều chữ/watermark ($coveragePct%). Nên dùng ảnh gốc để người thuê xem rõ phòng."
                )
                else -> QualityCheckItem(
                    layer = 5,
                    name = "Chữ rác & SĐT trên ảnh",
                    status = CheckStatus.PASS,
                    scoreLabel = "Ảnh sạch",
                    detail = "Không phát hiện số điện thoại, link quảng cáo hay chữ rác chèn lên ảnh."
                )
            }
            TextSpamReport(check, spamBoxes)
        }.getOrElse {
            TextSpamReport(
                QualityCheckItem(
                    layer = 5,
                    name = "Chữ rác & SĐT trên ảnh",
                    status = CheckStatus.PASS,
                    scoreLabel = "Bỏ qua nhẹ",
                    detail = "Không thể khởi chạy bộ quét chữ offline trên thiết bị này."
                ),
                emptyList()
            )
        }
    }

    /** Tầng 6: Kiểm tra chủ đề ảnh phòng (Image Labeling) và nhận diện khuôn mặt (Face Detection). */
    suspend fun analyzeTopicAndFaces(bitmap: Bitmap): TopicAndPrivacyReport {
        val image = InputImage.fromBitmap(bitmap, 0)

        val labels = runCatching {
            imageLabeler.process(image).awaitResult()
        }.getOrDefault(emptyList())

        val faces = runCatching {
            faceDetector.process(image).awaitResult()
        }.getOrDefault(emptyList())

        val labelNames = labels.take(5).map { it.text }
        val faceBoxes = faces.map { Rect(it.boundingBox) }

        val matchedRoomLabels = labels.filter { lbl ->
            val key = lbl.text.lowercase(Locale.US)
            roomKeywords.any { kw -> key == kw || key.contains(kw) }
        }
        val strongOffTopic = labels.filter { lbl ->
            val key = lbl.text.lowercase(Locale.US)
            lbl.confidence >= 0.72f && offTopicKeywords.any { kw -> key == kw || key.contains(kw) }
        }

        val check = when {
            strongOffTopic.isNotEmpty() && matchedRoomLabels.isEmpty() -> {
                val detected = strongOffTopic.take(2).joinToString(", ") { it.text }
                QualityCheckItem(
                    layer = 6,
                    name = "Chủ đề phòng & Quyền riêng tư",
                    status = CheckStatus.REJECT,
                    scoreLabel = "Sai chủ đề ($detected)",
                    detail = "Ảnh không liên quan đến phòng trọ/nội thất (AI nhận diện: $detected). Vui lòng chọn ảnh thực tế của phòng."
                )
            }
            faceBoxes.isNotEmpty() -> {
                QualityCheckItem(
                    layer = 6,
                    name = "Chủ đề phòng & Quyền riêng tư",
                    status = CheckStatus.WARN,
                    scoreLabel = "${faceBoxes.size} khuôn mặt",
                    detail = "Phát hiện ${faceBoxes.size} khuôn mặt trong ảnh. Bạn có thể bấm \"Tự làm mờ khuôn mặt\" bên dưới để bảo vệ quyền riêng tư."
                )
            }
            matchedRoomLabels.isNotEmpty() -> {
                val topRoom = matchedRoomLabels.first().text
                QualityCheckItem(
                    layer = 6,
                    name = "Chủ đề phòng & Quyền riêng tư",
                    status = CheckStatus.PASS,
                    scoreLabel = "Hợp lệ ($topRoom)",
                    detail = "Nội dung phù hợp không gian phòng/nội thất và không dính khuôn mặt người."
                )
            }
            else -> {
                val hint = labelNames.firstOrNull()?.let { " ($it)" }.orEmpty()
                QualityCheckItem(
                    layer = 6,
                    name = "Chủ đề phòng & Quyền riêng tư",
                    status = CheckStatus.PASS,
                    scoreLabel = "Hợp lệ$hint",
                    detail = "Không phát hiện nội dung sai chủ đề hay khuôn mặt cần che mờ."
                )
            }
        }

        return TopicAndPrivacyReport(check, faceBoxes, labelNames)
    }

    private suspend fun <T> Task<T>.awaitResult(): T = suspendCancellableCoroutine { cont ->
        addOnSuccessListener { result ->
            if (cont.isActive) cont.resume(result)
        }
        addOnFailureListener { err ->
            if (cont.isActive) cont.resumeWithException(err)
        }
        addOnCanceledListener {
            cont.cancel()
        }
    }
}

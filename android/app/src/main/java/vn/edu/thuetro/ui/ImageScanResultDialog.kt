package vn.edu.thuetro.ui

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.view.LayoutInflater
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.lifecycle.LifecycleCoroutineScope
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.button.MaterialButton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import vn.edu.thuetro.R
import vn.edu.thuetro.vision.CheckStatus
import vn.edu.thuetro.vision.ImageQualityScanner
import vn.edu.thuetro.vision.ImageScanResult
import vn.edu.thuetro.vision.PrivacyFaceBlurHelper

/**
 * BottomSheet hiển thị kết quả kiểm định ảnh AI 6 tầng, ảnh xem trước có khung khoanh vùng lỗi,
 * nút 1-chạm tự làm mờ khuôn mặt và khóa nút tải lên nếu có tiêu chí TỪ CHỐI.
 */
object ImageScanResultDialog {

    fun show(
        context: Context,
        scope: LifecycleCoroutineScope,
        initialResult: ImageScanResult,
        onConfirmUpload: (ImageScanResult) -> Unit,
        onChooseAnother: () -> Unit
    ) {
        var currentResult = initialResult
        var previewBitmap: Bitmap? = null

        val dialog = BottomSheetDialog(context)
        val inflater = LayoutInflater.from(context)
        val root = inflater.inflate(R.layout.dialog_image_quality_scan, null)
        dialog.setContentView(root)
        dialog.behavior.state = BottomSheetBehavior.STATE_EXPANDED
        dialog.behavior.skipCollapsed = true

        val scanMetaText = root.findViewById<TextView>(R.id.scanMetaText)
        val previewImage = root.findViewById<ImageView>(R.id.scanPreviewImage)
        val verdictBadge = root.findViewById<TextView>(R.id.verdictBadge)
        val verdictSummary = root.findViewById<TextView>(R.id.verdictSummary)
        val btnBlurFaces = root.findViewById<MaterialButton>(R.id.btnBlurFaces)
        val checksContainer = root.findViewById<LinearLayout>(R.id.checksContainer)
        val btnChooseAnother = root.findViewById<MaterialButton>(R.id.btnChooseAnother)
        val btnConfirmUpload = root.findViewById<MaterialButton>(R.id.btnConfirmUpload)

        fun render(result: ImageScanResult) {
            scanMetaText.text =
                "Quét ${result.checks.size} tầng trong ${result.elapsedMs}ms • ${result.passCount}/${result.checks.size} đạt • dHash: ${result.dHash.take(8)}..."

            scope.launch {
                val annotated = withContext(Dispatchers.Default) {
                    PrivacyFaceBlurHelper.renderAnnotatedPreview(
                        source = result.workingBitmap,
                        spamBoxes = result.textSpamBoxes,
                        faceBoxes = result.faceBoxes,
                        facesBlurred = result.hasFaceBlurApplied
                    )
                }
                val old = previewBitmap
                previewBitmap = annotated
                previewImage.setImageBitmap(annotated)
                if (old != null && old !== annotated && !old.isRecycled) old.recycle()
            }

            when (result.overallStatus) {
                CheckStatus.PASS -> {
                    verdictBadge.setChip("ĐẠT CHUẨN", 0xFFDCFCE7.toInt(), 0xFF15803D.toInt())
                    verdictSummary.text = "Ảnh sắc nét, ánh sáng tốt và hợp lệ. Bạn có thể tải ảnh lên ngay."
                    verdictSummary.setTextColor(0xFF15803D.toInt())
                    verdictSummary.backgroundTintList = ColorStateList.valueOf(0xFFF0FDF4.toInt())
                }
                CheckStatus.WARN -> {
                    verdictBadge.setChip("CẢNH BÁO (${result.warnCount})", 0xFFFEF3C7.toInt(), 0xFFB45309.toInt())
                    verdictSummary.text = "Ảnh có ${result.warnCount} lưu ý nhỏ. Bạn vẫn có thể tải lên hoặc xử lý/chọn ảnh đẹp hơn."
                    verdictSummary.setTextColor(0xFFB45309.toInt())
                    verdictSummary.backgroundTintList = ColorStateList.valueOf(0xFFFFFBEB.toInt())
                }
                CheckStatus.REJECT -> {
                    verdictBadge.setChip("TỪ CHỐI (${result.rejectCount} lỗi)", 0xFFFEE2E2.toInt(), 0xFFDC2626.toInt())
                    verdictSummary.text = "Ảnh vi phạm ${result.rejectCount} tiêu chí bắt buộc nên bị khóa tải lên. Hãy chọn hoặc chụp ảnh khác."
                    verdictSummary.setTextColor(0xFFDC2626.toInt())
                    verdictSummary.backgroundTintList = ColorStateList.valueOf(0xFFFEF2F2.toInt())
                }
            }

            if (result.faceBoxes.isNotEmpty() && !result.hasFaceBlurApplied) {
                btnBlurFaces.visibility = View.VISIBLE
                btnBlurFaces.isEnabled = true
                btnBlurFaces.text = "Tự làm mờ ${result.faceBoxes.size} khuôn mặt trên ảnh"
            } else {
                btnBlurFaces.visibility = View.GONE
            }

            checksContainer.removeAllViews()
            result.checks.forEach { item ->
                val row = inflater.inflate(R.layout.item_quality_check, checksContainer, false)
                row.findViewById<TextView>(R.id.checkName).text = "${item.layer}. ${item.name}"
                row.findViewById<TextView>(R.id.checkScore).text = item.scoreLabel
                row.findViewById<TextView>(R.id.checkDetail).text = item.detail
                val chip = row.findViewById<TextView>(R.id.checkStatusChip)
                when (item.status) {
                    CheckStatus.PASS -> chip.setChip("ĐẠT", 0xFFDCFCE7.toInt(), 0xFF15803D.toInt())
                    CheckStatus.WARN -> chip.setChip("CẢNH BÁO", 0xFFFEF3C7.toInt(), 0xFFB45309.toInt())
                    CheckStatus.REJECT -> chip.setChip("TỪ CHỐI", 0xFFFEE2E2.toInt(), 0xFFDC2626.toInt())
                }
                checksContainer.addView(row)
            }

            btnConfirmUpload.isEnabled = result.canUpload
            btnConfirmUpload.alpha = if (result.canUpload) 1f else 0.45f
            btnConfirmUpload.text = if (result.canUpload) "Tải ảnh lên" else "Không thể tải lên"
        }

        btnBlurFaces.setOnClickListener {
            btnBlurFaces.isEnabled = false
            btnBlurFaces.text = "Đang làm mờ khuôn mặt..."
            scope.launch {
                val previous = currentResult
                val updated = ImageQualityScanner.applyFaceBlur(previous)
                currentResult = updated
                if (previous.workingBitmap !== updated.workingBitmap && !previous.workingBitmap.isRecycled) {
                    previous.workingBitmap.recycle()
                }
                render(updated)
            }
        }

        btnChooseAnother.setOnClickListener {
            dialog.dismiss()
            onChooseAnother()
        }

        btnConfirmUpload.setOnClickListener {
            if (!currentResult.canUpload) return@setOnClickListener
            val approved = currentResult
            dialog.setOnDismissListener(null)
            dialog.dismiss()
            if (previewBitmap != null && !previewBitmap!!.isRecycled) {
                previewBitmap!!.recycle()
                previewBitmap = null
            }
            onConfirmUpload(approved)
        }

        dialog.setOnDismissListener {
            if (previewBitmap != null && !previewBitmap!!.isRecycled) {
                previewBitmap!!.recycle()
                previewBitmap = null
            }
            if (!currentResult.workingBitmap.isRecycled) {
                currentResult.workingBitmap.recycle()
            }
        }

        render(currentResult)
        dialog.show()
    }
}

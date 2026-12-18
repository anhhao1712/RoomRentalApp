package vn.edu.thuetro.ui

import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.RatingBar
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.children
import androidx.lifecycle.lifecycleScope
import coil.load
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.chip.Chip
import com.google.android.material.chip.ChipGroup
import com.google.android.material.textfield.TextInputEditText
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import vn.edu.thuetro.R
import vn.edu.thuetro.data.ApiClient
import vn.edu.thuetro.data.CreateReviewRequest

/** Viết đánh giá hai lớp: chấm sao + thẻ cho phòng và cho chủ trọ, nhận xét và tối đa 3 ảnh. */
class ReviewFormActivity : AppCompatActivity() {
    private val roomId by lazy { intent.getLongExtra("room_id", -1L) }
    private val images = mutableListOf<String>()
    private val maxImages = 3
    private val pickImage = registerForActivityResult(ActivityResultContracts.GetContent()) { uri -> uri?.let { uploadImage(it) } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_review_form)
        applySafeArea()
        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }
        findViewById<TextView>(R.id.roomTitleText).text = intent.getStringExtra("room_title").orEmpty()
        findViewById<TextInputEditText>(R.id.commentInput).enableVietnameseIme()

        findViewById<View>(R.id.btnAddImage).setOnClickListener {
            if (images.size >= maxImages) toast("Chỉ được thêm tối đa $maxImages ảnh.") else pickImage.launch("image/*")
        }
        findViewById<View>(R.id.btnSubmitReview).setOnClickListener { submit() }
        loadTags()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private fun loadTags() = lifecycleScope.launch {
        try {
            val tags = ApiClient.service(this@ReviewFormActivity).reviewTags().data ?: return@launch
            fillChips(findViewById(R.id.roomTagGroup), tags.room)
            fillChips(findViewById(R.id.landlordTagGroup), tags.landlord)
        } catch (e: Exception) {
            toast(e.friendlyErrorMessage("Không tải được danh sách thẻ nhận xét."))
        }
    }

    private fun fillChips(group: ChipGroup, tags: List<String>) {
        group.removeAllViews()
        tags.forEach { name ->
            group.addView(Chip(this).apply {
                text = name
                isCheckable = true
            })
        }
    }

    private fun selectedTags(group: ChipGroup): List<String> =
        group.children.filterIsInstance<Chip>().filter { it.isChecked }.map { it.text.toString() }.toList()

    private fun uploadImage(uri: Uri) = lifecycleScope.launch {
        try {
            val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
            if (bytes == null) {
                toast("Không đọc được ảnh đã chọn.")
                return@launch
            }
            if (bytes.size > 5 * 1024 * 1024) {
                toast("Ảnh quá lớn, vui lòng chọn ảnh dưới 5 MB.")
                return@launch
            }
            toast("Đang tải ảnh lên...")
            val mimeType = contentResolver.getType(uri) ?: "image/jpeg"
            val extension = if (mimeType.contains("png")) "png" else "jpg"
            val part = MultipartBody.Part.createFormData("image", "review.$extension", bytes.toRequestBody(mimeType.toMediaTypeOrNull()))
            val response = ApiClient.service(this@ReviewFormActivity).uploadImage(part, "review")
            val url = response.data?.get("url")
            if (!response.success || url == null) {
                toast(response.message.ifBlank { "Tải ảnh lên thất bại." })
                return@launch
            }
            images += url
            renderImages()
        } catch (e: Exception) {
            toast(e.friendlyErrorMessage("Không tải được ảnh lên."))
        }
    }

    private fun renderImages() {
        val container = findViewById<LinearLayout>(R.id.imagePreview)
        container.removeAllViews()
        images.forEachIndexed { index, url ->
            container.addView(ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(72), dp(72)).apply { marginEnd = dp(8) }
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundColor(0xFFE2E8F0.toInt())
                contentDescription = "Ảnh đánh giá, chạm để bỏ"
                load(url) { crossfade(true) }
                setOnClickListener {
                    images.removeAt(index)
                    renderImages()
                }
            })
        }
        findViewById<View>(R.id.imageHint).visibility = if (images.isEmpty()) View.GONE else View.VISIBLE
    }

    private fun submit() {
        val roomRating = findViewById<RatingBar>(R.id.roomRatingBar).rating.toInt()
        val landlordRating = findViewById<RatingBar>(R.id.landlordRatingBar).rating.toInt()
        if (roomRating < 1 || landlordRating < 1) {
            toast("Vui lòng chấm sao cho cả phòng và chủ trọ.")
            return
        }
        val comment = findViewById<TextInputEditText>(R.id.commentInput).text?.toString()?.trim().orEmpty()
        val button = findViewById<MaterialButton>(R.id.btnSubmitReview)
        button.isEnabled = false
        button.text = "Đang gửi..."
        lifecycleScope.launch {
            try {
                val response = ApiClient.service(this@ReviewFormActivity).createReview(
                    roomId,
                    CreateReviewRequest(
                        roomRating = roomRating,
                        landlordRating = landlordRating,
                        comment = comment.ifBlank { null },
                        roomTags = selectedTags(findViewById(R.id.roomTagGroup)),
                        landlordTags = selectedTags(findViewById(R.id.landlordTagGroup)),
                        images = images.toList()
                    )
                )
                toast(response.message.ifBlank { "Cảm ơn bạn đã đánh giá." })
                if (response.success) {
                    finish()
                    return@launch
                }
            } catch (e: Exception) {
                toast(e.friendlyErrorMessage("Không gửi được đánh giá."))
            }
            button.isEnabled = true
            button.text = "Gửi đánh giá"
        }
    }
}

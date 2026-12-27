package vn.edu.thuetro.ui

import android.content.Intent
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import coil.load
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.chip.ChipGroup
import kotlinx.coroutines.launch
import vn.edu.thuetro.R
import vn.edu.thuetro.data.ApiClient
import vn.edu.thuetro.data.Review
import vn.edu.thuetro.data.ReviewsResponse
import kotlin.math.roundToInt

/** Xem tổng quan điểm, lọc và đọc đánh giá của một phòng; người đủ điều kiện có nút "Viết đánh giá". */
class ReviewsActivity : AppCompatActivity() {
    private val roomId by lazy { intent.getLongExtra("room_id", -1L) }
    private val roomTitle by lazy { intent.getStringExtra("room_title").orEmpty() }
    private var starFilter: String? = null
    private var onlyImages = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_reviews)
        applySafeArea()
        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }

        findViewById<ChipGroup>(R.id.filterGroup).setOnCheckedStateChangeListener { _, ids ->
            starFilter = null
            onlyImages = false
            when (ids.firstOrNull()) {
                R.id.chip5 -> starFilter = "5"
                R.id.chip4 -> starFilter = "4"
                R.id.chip3 -> starFilter = "3"
                R.id.chipImages -> onlyImages = true
            }
            load()
        }
        findViewById<View>(R.id.btnWriteReview).setOnClickListener {
            startActivity(
                Intent(this, ReviewFormActivity::class.java)
                    .putExtra("room_id", roomId)
                    .putExtra("room_title", roomTitle)
            )
        }
    }

    // Quay lại từ màn hình viết đánh giá thì tải lại để thấy đánh giá mới.
    override fun onResume() {
        super.onResume()
        load()
    }

    private fun load() = lifecycleScope.launch {
        try {
            val response = ApiClient.service(this@ReviewsActivity).roomReviews(roomId, starFilter, if (onlyImages) true else null)
            val data = response.data
            if (data == null) {
                toast(response.message.ifBlank { "Không tải được đánh giá." })
                return@launch
            }
            render(data)
        } catch (e: Exception) {
            toast(e.friendlyErrorMessage("Không tải được đánh giá."))
        }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private fun render(data: ReviewsResponse) {
        val summary = data.summary
        findViewById<TextView>(R.id.avgText).text = if (summary.count > 0) vi1(summary.avg) else "–"
        findViewById<TextView>(R.id.avgStars).text = starsText(summary.avg.roundToInt())
        findViewById<TextView>(R.id.countText).text = "${summary.count} đánh giá"

        val breakdown = findViewById<LinearLayout>(R.id.breakdownContainer)
        breakdown.removeAllViews()
        for (star in 5 downTo 1) {
            val row = LayoutInflater.from(this).inflate(R.layout.item_rating_bar, breakdown, false)
            val count = summary.breakdown[star.toString()] ?: 0
            row.findViewById<TextView>(R.id.barLabel).text = "$star ★"
            row.findViewById<ProgressBar>(R.id.barProgress).progress = if (summary.count > 0) count * 100 / summary.count else 0
            row.findViewById<TextView>(R.id.barCount).text = count.toString()
            breakdown.addView(row)
        }

        val container = findViewById<LinearLayout>(R.id.reviewListContainer)
        container.removeAllViews()
        data.reviews.forEach { container.addView(createReviewView(container, it)) }
        findViewById<View>(R.id.emptyText).visibility = if (data.reviews.isEmpty()) View.VISIBLE else View.GONE

        findViewById<View>(R.id.btnWriteReview).visibility = if (data.canReview) View.VISIBLE else View.GONE
        val reason = findViewById<TextView>(R.id.reviewBlockReason)
        reason.visibility = if (data.canReview || data.reviewBlockReason.isNullOrBlank()) View.GONE else View.VISIBLE
        reason.text = data.reviewBlockReason.orEmpty()
    }

    private fun createReviewView(parent: LinearLayout, review: Review): View {
        val view = LayoutInflater.from(this).inflate(R.layout.item_review, parent, false)
        view.findViewById<ImageView>(R.id.reviewerAvatar).loadAvatar(review.reviewerAvatarUrl)
        view.findViewById<TextView>(R.id.reviewerName).text = review.reviewerName
        view.findViewById<TextView>(R.id.reviewDate).text = review.createdAt.relativeTime()
        view.findViewById<View>(R.id.verifiedBadge).visibility = if (review.isVerifiedVisit) View.VISIBLE else View.GONE
        view.findViewById<TextView>(R.id.ratingLine).text =
            "Phòng: ${starsText(review.roomRating)}\nChủ trọ: ${starsText(review.landlordRating)}"

        val tags = (review.roomTags.orEmpty() + review.landlordTags.orEmpty())
        val tagsView = view.findViewById<TextView>(R.id.tagsLine)
        tagsView.visibility = if (tags.isEmpty()) View.GONE else View.VISIBLE
        tagsView.text = tags.joinToString("  •  ")

        val comment = view.findViewById<TextView>(R.id.commentText)
        comment.visibility = if (review.comment.isNullOrBlank()) View.GONE else View.VISIBLE
        comment.text = review.comment.orEmpty()

        val images = review.images.orEmpty()
        val imageRow = view.findViewById<LinearLayout>(R.id.imageRow)
        imageRow.visibility = if (images.isEmpty()) View.GONE else View.VISIBLE
        images.forEachIndexed { index, url ->
            val image = ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(72), dp(72)).apply { marginEnd = dp(8) }
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundColor(0xFFE2E8F0.toInt())
                contentDescription = "Ảnh đánh giá"
                load(url) { crossfade(true) }
                setOnClickListener { openPhotoViewer(images, index, roomTitle) }
            }
            imageRow.addView(image)
        }
        return view
    }
}

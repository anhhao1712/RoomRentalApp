package vn.edu.thuetro.ui

import vn.edu.thuetro.data.NearbyInfo
import vn.edu.thuetro.data.Room
import java.util.Locale

private val vi = Locale("vi", "VN")

/** 4.6 -> "4,6" (dấu phẩy kiểu Việt Nam). */
fun vi1(value: Double): String = String.format(vi, "%.1f", value)

/** 850 -> "850 m", 1500 -> "1,5 km". */
fun formatDistance(meters: Int): String =
    if (meters < 1000) "$meters m" else String.format(vi, "%.1f km", meters / 1000.0).replace(",0 km", " km")

/** 3 -> "★★★☆☆" */
fun starsText(count: Int): String = "★".repeat(count.coerceIn(0, 5)) + "☆".repeat(5 - count.coerceIn(0, 5))

/** Tên hiển thị của các loại tiện ích xung quanh (khớp với server/src/constants.js). */
val NEARBY_LABELS: LinkedHashMap<String, String> = linkedMapOf(
    "school" to "Trường học",
    "market" to "Chợ / Siêu thị",
    "health" to "Bệnh viện / Nhà thuốc",
    "bus" to "Trạm xe buýt",
    "park" to "Công viên"
)

/** Dòng tóm tắt trên thẻ phòng: sao, số lượt xem và khoảng cách (nếu có). */
fun Room.ratingLine(): String {
    val rating = if (ratingCount > 0) "★ ${vi1(ratingAvg)} ($ratingCount)" else "Chưa có đánh giá"
    val parts = mutableListOf(rating, "$viewCount lượt xem")
    distanceM?.let { parts += "Cách ${formatDistance(it)}" }
    return parts.joinToString(" • ")
}

/** Lý do đề xuất, ví dụ "Phù hợp 85% • Đúng khu vực TP. Thủ Đức". Trả về null nếu không có. */
fun Room.recommendationText(): String? {
    val reasons = matchReasons?.takeIf { it.isNotEmpty() } ?: return null
    val prefix = if (personalized == true && matchScore != null) "Phù hợp $matchScore%" else "Nổi bật"
    return prefix + " • " + reasons.joinToString(" • ")
}

/** Văn bản liệt kê tiện ích xung quanh theo từng loại. */
fun nearbySummaryText(info: NearbyInfo?): String {
    if (info == null) return "Chưa có dữ liệu tiện ích xung quanh."
    if (info.source == "owner") {
        // Chủ trọ khai báo theo mức khoảng cách, không có tên địa điểm cụ thể.
        return NEARBY_LABELS.entries.joinToString("\n") { (id, label) ->
            val nearest = info.categories[id]?.nearestM
            if (nearest == null) "• $label: không có trong ${formatDistance(info.radius)}" else "• $label: trong ${formatDistance(nearest)}"
        }
    }
    return NEARBY_LABELS.entries.joinToString("\n") { (id, label) ->
        val data = info.categories[id]
        val nearest = data?.nearestM
        if (data == null || nearest == null) {
            "• $label: không có trong ${formatDistance(info.radius)}"
        } else {
            val name = data.places?.firstOrNull()?.name
            val place = if (name != null) "$name • " else ""
            "• $label: $place${formatDistance(nearest)} (${data.count} nơi)"
        }
    }
}

// Đánh giá hai lớp (Phòng + Chủ trọ) kiểu Shopee: trung bình Bayes, thống kê tăng dần, kiểm tra dữ liệu.
const GLOBAL_AVERAGE = 4.0;   // C: điểm trung bình chung khi chưa có nhiều dữ liệu
const CONFIDENCE_MIN = 5;     // m: ngưỡng số đánh giá để tin điểm trung bình
const MAX_COMMENT_LENGTH = 1000;
const MAX_REVIEW_IMAGES = 3;
const VIEW_DEBOUNCE_MS = 30 * 60 * 1000;

const ROOM_TAGS = ['Đúng mô tả', 'Sạch sẽ', 'Yên tĩnh', 'Giá hợp lý', 'An ninh tốt', 'Thoáng mát'];
const LANDLORD_TAGS = ['Thân thiện', 'Phản hồi nhanh', 'Minh bạch điện nước', 'Hỗ trợ tốt'];

/** R_bayes = v/(v+m)*R + m/(v+m)*C. Chưa có đánh giá nào thì bằng C. */
function bayesianAverage(avg, count, globalAvg = GLOBAL_AVERAGE, m = CONFIDENCE_MIN) {
  const v = Number(count) || 0;
  if (v <= 0) return globalAvg;
  const r = Number(avg) || 0;
  return (v / (v + m)) * r + (m / (v + m)) * globalAvg;
}

function emptyStats() {
  return { sum: 0, count: 0, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
}

/** Đọc thống kê đã lưu trên document. prefix = 'rating' (phòng) hoặc 'landlordRating' (chủ trọ). */
function statsFromDoc(doc, prefix) {
  const data = doc || {};
  const stats = emptyStats();
  stats.sum = Number(data[`${prefix}Sum`]) || 0;
  stats.count = Number(data[`${prefix}Count`]) || 0;
  const breakdown = data[`${prefix}Breakdown`] || {};
  for (const star of [1, 2, 3, 4, 5]) stats.breakdown[star] = Number(breakdown[star]) || 0;
  return stats;
}

/** Thêm một lượt chấm sao, trả về thống kê mới (không sửa bản cũ). */
function applyRating(stats, rating) {
  const star = Number(rating);
  if (!Number.isInteger(star) || star < 1 || star > 5) throw new Error('Số sao phải từ 1 đến 5.');
  const next = { sum: stats.sum + star, count: stats.count + 1, breakdown: { ...stats.breakdown } };
  next.breakdown[star] += 1;
  return next;
}

function average(stats) {
  return stats.count > 0 ? stats.sum / stats.count : 0;
}

/** Các trường cần ghi lại lên document sau khi cập nhật thống kê. */
function statsToFields(stats, prefix) {
  return {
    [`${prefix}Sum`]: stats.sum,
    [`${prefix}Count`]: stats.count,
    [`${prefix}Breakdown`]: stats.breakdown,
    [`${prefix}Avg`]: average(stats)
  };
}

/** Bản tóm tắt gửi cho app: điểm trung bình, số đánh giá, điểm Bayes và phân bố sao. */
function summarize(stats) {
  return {
    avg: Number(average(stats).toFixed(2)),
    count: stats.count,
    bayesian: Number(bayesianAverage(average(stats), stats.count).toFixed(2)),
    breakdown: { ...stats.breakdown }
  };
}

function cleanTags(value, allowed) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((tag) => allowed.includes(tag)))];
}

function validateStar(value, label) {
  const star = Number(value);
  if (!Number.isInteger(star) || star < 1 || star > 5) return `Vui lòng chấm ${label} từ 1 đến 5 sao.`;
  return null;
}

/** Kiểm tra và chuẩn hóa nội dung đánh giá. Trả về { error } hoặc { value }. */
function validateReviewInput(body) {
  const input = body || {};
  const error = validateStar(input.roomRating, 'phòng') || validateStar(input.landlordRating, 'chủ trọ');
  if (error) return { error };
  const comment = String(input.comment ?? '').trim();
  if (comment.length > MAX_COMMENT_LENGTH) return { error: `Nhận xét tối đa ${MAX_COMMENT_LENGTH} ký tự.` };
  const images = Array.isArray(input.images)
    ? input.images.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url)).slice(0, MAX_REVIEW_IMAGES)
    : [];
  return {
    value: {
      roomRating: Number(input.roomRating),
      landlordRating: Number(input.landlordRating),
      comment: comment || null,
      roomTags: cleanTags(input.roomTags, ROOM_TAGS),
      landlordTags: cleanTags(input.landlordTags, LANDLORD_TAGS),
      images
    }
  };
}

/** Ai được đánh giá: không phải chủ phòng, chưa đánh giá, và đã được chủ trọ chấp nhận lịch xem phòng. */
function reviewEligibility({ isOwner, hasReviewed, hasAcceptedRequest }) {
  if (isOwner) return { canReview: false, reason: 'Chủ trọ không thể đánh giá phòng của mình.' };
  if (hasReviewed) return { canReview: false, reason: 'Bạn đã đánh giá phòng này rồi.' };
  if (!hasAcceptedRequest) return { canReview: false, reason: 'Bạn cần được chủ trọ chấp nhận lịch xem phòng trước khi đánh giá.' };
  return { canReview: true, reason: null };
}

/** Lọc đánh giá theo số sao (3 nghĩa là từ 3★ trở xuống) và theo có ảnh. */
function filterReviews(reviews, { star = '', hasImages = false } = {}) {
  return reviews.filter((review) => {
    if (hasImages && !(review.images || []).length) return false;
    if (star === '3') return review.roomRating <= 3;
    if (['1', '2', '4', '5'].includes(String(star))) return review.roomRating === Number(star);
    return true;
  });
}

/** Chống tăng lượt xem ảo: cùng một tài khoản xem lại cùng phòng trong 30 phút chỉ tính một lượt. */
function shouldCountView(lastViewedAtIso, nowMs = Date.now(), windowMs = VIEW_DEBOUNCE_MS) {
  if (!lastViewedAtIso) return true;
  const last = Date.parse(lastViewedAtIso);
  if (Number.isNaN(last)) return true;
  return nowMs - last >= windowMs;
}

module.exports = {
  GLOBAL_AVERAGE, CONFIDENCE_MIN, MAX_REVIEW_IMAGES, ROOM_TAGS, LANDLORD_TAGS,
  bayesianAverage, emptyStats, statsFromDoc, applyRating, average, statsToFields, summarize,
  validateReviewInput, reviewEligibility, filterReviews, shouldCountView
};

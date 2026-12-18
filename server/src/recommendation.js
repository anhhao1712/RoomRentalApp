// "Đề xuất cho bạn": hồ sơ hành vi ngầm (Implicit Feedback) + điểm phù hợp (Content-Based Match Score).
const { AMENITIES, AREAS } = require('./constants');
const { bayesianAverage } = require('./rating');

const BEHAVIOR_WEIGHTS = { SEARCH: 1, VIEW: 2, FAVORITE: 4, REQUEST: 6 };
const PRICE_STD_FLOOR = 800000;
const WEIGHTS = { district: 0.3, price: 0.25, amenity: 0.2, rating: 0.15, popularity: 0.1 };
const COLD_WEIGHTS = { rating: 0.6, popularity: 0.25, freshness: 0.15 };
const NEUTRAL = 0.5; // thiếu thông tin thì không phạt, không thưởng

const cityOfDistrict = (district) => AREAS.find((area) => area.district === district)?.city || null;
const clamp01 = (value) => Math.min(1, Math.max(0, value));

function pricePoint(behavior) {
  const min = Number(behavior.minPrice);
  const max = Number(behavior.maxPrice);
  const hasMin = Number.isFinite(min) && min > 0;
  const hasMax = Number.isFinite(max) && max > 0 && max < 1e12;
  if (hasMin && hasMax) return (min + max) / 2;
  if (hasMax) return max;
  if (hasMin) return min;
  return null;
}

/** Tổng hợp tối đa 30 hành vi gần nhất thành hồ sơ sở thích. Trả về null nếu chưa có hành vi. */
function buildPreferences(behaviors) {
  const list = (behaviors || []).filter((item) => item && BEHAVIOR_WEIGHTS[item.type]);
  if (!list.length) return null;
  const districtWeights = {};
  const amenityWeights = {};
  const points = [];
  for (const item of list) {
    const weight = Number(item.weight) || BEHAVIOR_WEIGHTS[item.type];
    if (item.district) districtWeights[item.district] = (districtWeights[item.district] || 0) + weight;
    for (const id of item.amenityIds || []) amenityWeights[id] = (amenityWeights[id] || 0) + weight;
    const point = pricePoint(item);
    if (point != null) points.push({ point, weight });
  }
  let avgPrice = null;
  let priceStd = PRICE_STD_FLOOR;
  const total = points.reduce((sum, item) => sum + item.weight, 0);
  if (total > 0) {
    avgPrice = points.reduce((sum, item) => sum + item.point * item.weight, 0) / total;
    const variance = points.reduce((sum, item) => sum + item.weight * (item.point - avgPrice) ** 2, 0) / total;
    priceStd = Math.max(PRICE_STD_FLOOR, Math.sqrt(variance));
  }
  return { districtWeights, amenityWeights, avgPrice, priceStd, sampleSize: list.length };
}

function hasSignal(pref) {
  return Boolean(pref && (Object.keys(pref.districtWeights).length || Object.keys(pref.amenityWeights).length || pref.avgPrice != null));
}

function districtScore(pref, room) {
  const entries = Object.entries(pref.districtWeights);
  if (!entries.length) return NEUTRAL;
  const top = Math.max(...entries.map(([, weight]) => weight));
  const own = pref.districtWeights[room.district];
  if (own) return clamp01(own / top);
  const sameCity = entries.some(([district]) => cityOfDistrict(district) && cityOfDistrict(district) === room.city);
  return sameCity ? 0.4 : 0;
}

/** Hàm Gaussian: giá càng sát tầm giá hay tìm, điểm càng gần 1. */
function priceScore(pref, room) {
  if (pref.avgPrice == null) return NEUTRAL;
  const sigma = Math.max(PRICE_STD_FLOOR, pref.priceStd);
  return Math.exp(-((room.price - pref.avgPrice) ** 2) / (2 * sigma ** 2));
}

/** Cosine giữa vector 6 tiện ích của phòng (0/1) và vector ưa thích của người dùng. */
function amenityScore(pref, room) {
  const user = AMENITIES.map((item) => pref.amenityWeights[item.id] || 0);
  const roomVector = AMENITIES.map((item) => ((room.amenityIds || []).includes(item.id) ? 1 : 0));
  const userNorm = Math.sqrt(user.reduce((sum, v) => sum + v * v, 0));
  if (userNorm === 0) return NEUTRAL;
  const roomNorm = Math.sqrt(roomVector.reduce((sum, v) => sum + v * v, 0));
  if (roomNorm === 0) return 0;
  const dot = user.reduce((sum, v, i) => sum + v * roomVector[i], 0);
  return clamp01(dot / (userNorm * roomNorm));
}

function ratingScore(room, landlord) {
  const roomBayes = bayesianAverage(room.ratingAvg, room.ratingCount);
  const landlordBayes = bayesianAverage(landlord?.landlordRatingAvg, landlord?.landlordRatingCount);
  return clamp01((0.7 * roomBayes + 0.3 * landlordBayes) / 5);
}

function popularityScore(room) {
  const raw = Math.log(1 + (Number(room.viewCount) || 0) + 3 * (Number(room.favoriteCount) || 0));
  return clamp01(raw / Math.log(100));
}

function freshnessScore(room, nowMs) {
  const created = Date.parse(room.createdAt);
  if (Number.isNaN(created)) return 0;
  const ageDays = Math.max(0, (nowMs - created) / 86400000);
  return Math.exp(-ageDays / 30);
}

function millions(value) {
  return `${(value / 1e6).toFixed(1).replace(/\.0$/, '').replace('.', ',')} triệu`;
}

/**
 * Điểm phù hợp 0..100 kèm tối đa 3 lý do ngắn gọn.
 * Người dùng mới (chưa có hành vi) dùng điểm "nổi bật" và personalized = false.
 */
function computeMatchScore(pref, room, { landlord = null, nowMs = Date.now() } = {}) {
  const rating = ratingScore(room, landlord);
  const popularity = popularityScore(room);
  const reasons = [];
  const addCommonReasons = () => {
    if ((room.ratingCount || 0) > 0 && bayesianAverage(room.ratingAvg, room.ratingCount) >= 4.3) reasons.push('Đánh giá cao');
    if (popularity >= 0.5) reasons.push('Nhiều người quan tâm');
  };

  if (!hasSignal(pref)) {
    const freshness = freshnessScore(room, nowMs);
    addCommonReasons();
    if (freshness >= 0.8) reasons.push('Tin mới đăng');
    const score = 100 * (COLD_WEIGHTS.rating * rating + COLD_WEIGHTS.popularity * popularity + COLD_WEIGHTS.freshness * freshness);
    return { score: Math.round(score), reasons: reasons.slice(0, 3), personalized: false };
  }

  const district = districtScore(pref, room);
  const price = priceScore(pref, room);
  const amenity = amenityScore(pref, room);
  const score = 100 * (WEIGHTS.district * district + WEIGHTS.price * price + WEIGHTS.amenity * amenity + WEIGHTS.rating * rating + WEIGHTS.popularity * popularity);

  if (Object.keys(pref.districtWeights).length && district >= 0.9) reasons.push(`Đúng khu vực ${room.district}`);
  if (pref.avgPrice != null && price >= 0.7) reasons.push(`Giá sát tầm bạn tìm (~${millions(pref.avgPrice)})`);
  const liked = AMENITIES.filter((item) => (pref.amenityWeights[item.id] || 0) > 0 && (room.amenityIds || []).includes(item.id));
  if (liked.length) reasons.push(`Có ${liked.slice(0, 2).map((item) => item.name).join(', ')}`);
  addCommonReasons();
  return { score: Math.round(score), reasons: reasons.slice(0, 3), personalized: true };
}

/** Chấm điểm toàn bộ phòng và sắp xếp từ cao xuống thấp (hòa điểm thì tin mới hơn xếp trước). */
function rankRooms(rooms, pref, { landlordOf = () => null, nowMs = Date.now() } = {}) {
  return rooms
    .map((room) => ({ room, ...computeMatchScore(pref, room, { landlord: landlordOf(room), nowMs }) }))
    .sort((a, b) => b.score - a.score || String(b.room.createdAt).localeCompare(String(a.room.createdAt)));
}

module.exports = {
  BEHAVIOR_WEIGHTS, buildPreferences, hasSignal, districtScore, priceScore, amenityScore, ratingScore,
  popularityScore, freshnessScore, computeMatchScore, rankRooms
};

const { AMENITIES, AREAS } = require('./constants');
const { normalizeText, parseAmenityIds } = require('./search-helpers');

const BEHAVIOR_WEIGHTS = Object.freeze({
  SEARCH: 1,
  VIEW: 2,
  FAVORITE: 4,
  REQUEST: 6
});

const DAILY_MATCH_LIMIT = 5;
const DEFAULT_MIN_MATCH_SCORE = 75;
const MIN_PRICE_STD = 800_000;
const PRICE_DROP_RATIO = 0.05;
const MAX_BEHAVIOR_WINDOW = 30;
const DEFAULT_PRIOR_RATING = 4.0;

function formatCompactMoney(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num >= 1_000_000) {
    const millions = num / 1_000_000;
    const rounded = Math.round(millions * 10) / 10;
    const text = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', ',');
    return `${text} triệu`;
  }
  if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
  return `${Math.round(num)} đ`;
}

function findAreaByDistrict(district) {
  const norm = normalizeText(district);
  if (!norm) return null;
  return AREAS.find((area) => normalizeText(area.district) === norm) || null;
}

function findCityForDistrict(district) {
  return findAreaByDistrict(district)?.city || null;
}

function normalizePriceBound(value, existingValue, fieldLabel) {
  if (value === undefined) return existingValue ?? null;
  if (value === null || (typeof value === 'string' && !value.trim())) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${fieldLabel} không hợp lệ.`);
  }
  return Math.round(num);
}

/**
 * Chuẩn hóa và kiểm tra hợp lệ cài đặt thông báo phòng phù hợp của người dùng.
 * Hỗ trợ cập nhật từng phần (trường undefined giữ nguyên giá trị cũ).
 */
function normalizeAlertSettings(raw = {}, existing = null) {
  const base = existing && typeof existing === 'object' ? existing : {};
  const input = raw && typeof raw === 'object' ? raw : {};

  const enabled = input.enabled !== undefined
    ? Boolean(input.enabled)
    : (base.enabled !== undefined ? Boolean(base.enabled) : true);

  let minMatchScore;
  if (input.minMatchScore !== undefined && input.minMatchScore !== null) {
    const parsed = Number(input.minMatchScore);
    if (!Number.isFinite(parsed)) {
      throw new Error('Ngưỡng độ phù hợp không hợp lệ.');
    }
    minMatchScore = Math.min(95, Math.max(50, Math.round(parsed)));
  } else if (base.minMatchScore !== undefined && base.minMatchScore !== null) {
    const parsed = Number(base.minMatchScore);
    minMatchScore = Number.isFinite(parsed)
      ? Math.min(95, Math.max(50, Math.round(parsed)))
      : DEFAULT_MIN_MATCH_SCORE;
  } else {
    minMatchScore = DEFAULT_MIN_MATCH_SCORE;
  }

  let customDistrict;
  if (input.customDistrict !== undefined) {
    const trimmed = input.customDistrict == null ? '' : String(input.customDistrict).trim();
    if (!trimmed) {
      customDistrict = null;
    } else {
      const matchedArea = findAreaByDistrict(trimmed);
      if (!matchedArea) {
        throw new Error('Khu vực nhận thông báo không hợp lệ.');
      }
      customDistrict = matchedArea.district;
    }
  } else {
    customDistrict = base.customDistrict || null;
  }

  const customMinPrice = normalizePriceBound(input.customMinPrice, base.customMinPrice, 'Giá tối thiểu');
  const customMaxPrice = normalizePriceBound(input.customMaxPrice, base.customMaxPrice, 'Giá tối đa');
  if (customMinPrice != null && customMaxPrice != null && customMinPrice > customMaxPrice) {
    throw new Error('Giá tối thiểu không được lớn hơn giá tối đa.');
  }

  let customAmenities;
  if (input.customAmenities !== undefined) {
    const validIds = parseAmenityIds(input.customAmenities).filter((id) => AMENITIES.some((item) => item.id === id));
    customAmenities = validIds;
  } else {
    customAmenities = Array.isArray(base.customAmenities)
      ? parseAmenityIds(base.customAmenities).filter((id) => AMENITIES.some((item) => item.id === id))
      : [];
  }

  let fcmToken;
  if (input.fcmToken !== undefined) {
    if (input.fcmToken == null) {
      fcmToken = null;
    } else if (typeof input.fcmToken !== 'string') {
      throw new Error('FCM token không hợp lệ.');
    } else {
      const trimmedToken = input.fcmToken.trim();
      if (trimmedToken.length > 4096) throw new Error('FCM token không hợp lệ.');
      fcmToken = trimmedToken || null;
    }
  } else {
    fcmToken = typeof base.fcmToken === 'string' && base.fcmToken.trim() ? base.fcmToken.trim() : null;
  }

  return {
    enabled,
    minMatchScore,
    customDistrict,
    customMinPrice,
    customMaxPrice,
    customAmenities,
    fcmToken
  };
}

function extractBehaviorPrice(behavior) {
  const direct = Number(behavior?.price);
  if (Number.isFinite(direct) && direct > 0) return direct;

  const rawMin = Number(behavior?.minPrice);
  const rawMax = Number(behavior?.maxPrice);
  const hasMin = Number.isFinite(rawMin) && rawMin > 0 && rawMin < 100_000_000;
  const hasMax = Number.isFinite(rawMax) && rawMax > 0 && rawMax < 100_000_000;
  if (hasMin && hasMax && rawMax >= rawMin) return (rawMin + rawMax) / 2;
  if (hasMax) return rawMax;
  if (hasMin) return rawMin;
  return null;
}

/**
 * Tổng hợp hồ sơ sở thích từ tối đa 30 hành vi gần nhất (SEARCH/VIEW/FAVORITE/REQUEST).
 */
function aggregatePreferences(behaviors = []) {
  const recent = (Array.isArray(behaviors) ? behaviors : [])
    .slice()
    .sort((a, b) => String(b?.createdAt || '').localeCompare(String(a?.createdAt || '')))
    .slice(0, MAX_BEHAVIOR_WINDOW);

  if (recent.length === 0) {
    return {
      districtWeights: {},
      cityWeights: {},
      avgPrice: null,
      priceStd: MIN_PRICE_STD,
      minSuggestedPrice: null,
      maxSuggestedPrice: null,
      amenityWeights: {},
      topDistricts: [],
      topAmenityIds: [],
      sampleCount: 0,
      summaryText: null,
      updatedAt: null
    };
  }

  const districtWeights = {};
  const cityWeights = {};
  const amenityWeights = {};
  const priceSamples = [];

  for (const item of recent) {
    const type = String(item?.type || '').toUpperCase();
    const fallbackWeight = BEHAVIOR_WEIGHTS[type] || 1;
    const rawWeight = Number(item?.weight);
    const w = Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : fallbackWeight;

    const rawDistrict = String(item?.district || '').trim();
    if (rawDistrict) {
      const area = findAreaByDistrict(rawDistrict);
      const districtKey = area ? area.district : rawDistrict;
      districtWeights[districtKey] = (districtWeights[districtKey] || 0) + w;
      const cityKey = area ? area.city : String(item?.city || '').trim();
      if (cityKey) {
        cityWeights[cityKey] = (cityWeights[cityKey] || 0) + w;
      }
    }

    const price = extractBehaviorPrice(item);
    if (price != null) {
      priceSamples.push({ price, weight: w });
    }

    const amenityIds = parseAmenityIds(item?.amenityIds);
    for (const aid of amenityIds) {
      if (AMENITIES.some((a) => a.id === aid)) {
        const key = String(aid);
        amenityWeights[key] = (amenityWeights[key] || 0) + w;
      }
    }
  }

  let avgPrice = null;
  let priceStd = MIN_PRICE_STD;
  let minSuggestedPrice = null;
  let maxSuggestedPrice = null;

  if (priceSamples.length > 0) {
    const totalW = priceSamples.reduce((acc, s) => acc + s.weight, 0);
    const weightedMean = priceSamples.reduce((acc, s) => acc + s.price * s.weight, 0) / totalW;
    avgPrice = Math.round(weightedMean);
    const weightedVar = priceSamples.reduce((acc, s) => acc + s.weight * Math.pow(s.price - avgPrice, 2), 0) / totalW;
    priceStd = Math.max(MIN_PRICE_STD, Math.round(Math.sqrt(weightedVar)));
    minSuggestedPrice = Math.max(0, Math.round((avgPrice - priceStd) / 100_000) * 100_000);
    maxSuggestedPrice = Math.round((avgPrice + priceStd) / 100_000) * 100_000;
  }

  const topDistricts = Object.entries(districtWeights)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([district]) => district);

  const topAmenityIds = Object.entries(amenityWeights)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([id]) => Number(id));

  const summaryParts = [];
  if (topDistricts.length > 0) {
    summaryParts.push(topDistricts.slice(0, 2).join(', '));
  }
  if (minSuggestedPrice != null && maxSuggestedPrice != null) {
    const minStr = formatCompactMoney(minSuggestedPrice).replace(' triệu', '');
    const maxStr = formatCompactMoney(maxSuggestedPrice);
    summaryParts.push(`${minStr}–${maxStr}`);
  }
  if (topAmenityIds.length > 0) {
    const names = topAmenityIds
      .slice(0, 2)
      .map((id) => AMENITIES.find((a) => a.id === id)?.name)
      .filter(Boolean);
    if (names.length > 0) summaryParts.push(names.join(', '));
  }

  return {
    districtWeights,
    cityWeights,
    avgPrice,
    priceStd,
    minSuggestedPrice,
    maxSuggestedPrice,
    amenityWeights,
    topDistricts,
    topAmenityIds,
    sampleCount: recent.length,
    summaryText: summaryParts.length > 0 ? summaryParts.join(' • ') : null,
    updatedAt: recent[0]?.createdAt || null
  };
}

function computeDistrictScore(userPref, room, alertSettings) {
  const roomDistrict = String(room?.district || '').trim();
  const roomDistrictNorm = normalizeText(roomDistrict);
  const roomCityNorm = normalizeText(room?.city || findCityForDistrict(roomDistrict) || '');

  const customDistrict = String(alertSettings?.customDistrict || '').trim();
  if (customDistrict) {
    const customNorm = normalizeText(customDistrict);
    if (roomDistrictNorm && roomDistrictNorm === customNorm) {
      return { score: 1.0, matched: true, reason: `Đúng khu vực ${roomDistrict}` };
    }
    const customCityNorm = normalizeText(findCityForDistrict(customDistrict) || '');
    if (roomCityNorm && customCityNorm && roomCityNorm === customCityNorm) {
      return { score: 0.4, matched: false, reason: null };
    }
    return { score: 0.0, matched: false, reason: null };
  }

  const weights = userPref?.districtWeights || {};
  const entries = Object.entries(weights);
  if (entries.length === 0) {
    return { score: 0.5, matched: false, reason: null };
  }
  const maxWeight = Math.max(...entries.map(([, w]) => Number(w) || 0), 0);
  if (maxWeight <= 0) {
    return { score: 0.5, matched: false, reason: null };
  }

  const matchedEntry = entries.find(([d]) => normalizeText(d) === roomDistrictNorm);
  if (matchedEntry) {
    const ratio = Math.min(1.0, Math.max(0.0, Number(matchedEntry[1]) / maxWeight));
    return {
      score: ratio,
      matched: ratio >= 0.6,
      reason: ratio >= 0.6 ? `Đúng khu vực ${roomDistrict}` : null
    };
  }

  const sameCity = entries.some(([d]) => {
    const c = findCityForDistrict(d);
    return c && roomCityNorm && normalizeText(c) === roomCityNorm;
  });
  return { score: sameCity ? 0.4 : 0.0, matched: false, reason: null };
}

function computePriceScore(userPref, room, alertSettings) {
  const price = Number(room?.price);
  if (!Number.isFinite(price) || price <= 0) return { score: 0.0, reason: null };

  const customMin = alertSettings?.customMinPrice != null ? Number(alertSettings.customMinPrice) : null;
  const customMax = alertSettings?.customMaxPrice != null ? Number(alertSettings.customMaxPrice) : null;

  if (customMin != null || customMax != null) {
    const withinMin = customMin == null || price >= customMin;
    const withinMax = customMax == null || price <= customMax;
    if (withinMin && withinMax) {
      return {
        score: 1.0,
        reason: customMax != null
          ? `Dưới ${formatCompactMoney(customMax)}`
          : `Giá ${formatCompactMoney(price)} phù hợp`
      };
    }
    const excess = !withinMax ? (price - customMax) : (customMin - price);
    const anchor = customMax || customMin || price;
    const sigma = Math.max(MIN_PRICE_STD, anchor * 0.25);
    const score = Math.exp(-Math.pow(excess, 2) / (2 * sigma * sigma));
    return { score, reason: score >= 0.75 ? `Giá ${formatCompactMoney(price)} gần tầm giá` : null };
  }

  const avgPrice = Number(userPref?.avgPrice);
  if (!Number.isFinite(avgPrice) || avgPrice <= 0) {
    return { score: 0.5, reason: null };
  }
  const sigma = Math.max(MIN_PRICE_STD, Number(userPref?.priceStd) || MIN_PRICE_STD);
  const score = Math.exp(-Math.pow(price - avgPrice, 2) / (2 * sigma * sigma));
  return {
    score,
    reason: score >= 0.75 ? `Giá ${formatCompactMoney(price)} hợp tầm tìm` : null
  };
}

function computeAmenityScore(userPref, room, alertSettings) {
  const roomIds = new Set(parseAmenityIds(room?.amenityIds));
  const customAmenities = parseAmenityIds(alertSettings?.customAmenities);
  const targetVec = new Array(AMENITIES.length).fill(0);

  if (customAmenities.length > 0) {
    AMENITIES.forEach((a, idx) => {
      if (customAmenities.includes(a.id)) targetVec[idx] = 1;
    });
  } else {
    const weights = userPref?.amenityWeights || {};
    AMENITIES.forEach((a, idx) => {
      const w = Number(weights[String(a.id)] ?? weights[a.id] ?? 0);
      if (Number.isFinite(w) && w > 0) targetVec[idx] = w;
    });
  }

  const targetNorm = Math.sqrt(targetVec.reduce((acc, v) => acc + v * v, 0));
  if (targetNorm === 0) {
    return { score: 0.5, reason: null };
  }

  const roomVec = AMENITIES.map((a) => (roomIds.has(a.id) ? 1 : 0));
  const roomNorm = Math.sqrt(roomVec.reduce((acc, v) => acc + v * v, 0));
  if (roomNorm === 0) {
    return { score: 0.0, reason: null };
  }

  const dot = AMENITIES.reduce((acc, _, idx) => acc + roomVec[idx] * targetVec[idx], 0);
  const cosine = Math.min(1.0, Math.max(0.0, dot / (roomNorm * targetNorm)));

  const matchedNames = AMENITIES
    .filter((a, idx) => roomVec[idx] === 1 && targetVec[idx] > 0)
    .sort((a, b) => targetVec[AMENITIES.indexOf(b)] - targetVec[AMENITIES.indexOf(a)])
    .slice(0, 2)
    .map((a) => a.name);

  return {
    score: cosine,
    reason: matchedNames.length > 0 ? `Có ${matchedNames.join(', ')}` : null
  };
}

function computeRatingScore(room, owner = null) {
  const roomRating = Number.isFinite(Number(room?.bayesianScore))
    ? Number(room.bayesianScore)
    : (Number.isFinite(Number(room?.ratingAvg)) && Number(room?.ratingCount) > 0
      ? (Number(room.ratingCount) / (Number(room.ratingCount) + 5)) * Number(room.ratingAvg) +
        (5 / (Number(room.ratingCount) + 5)) * DEFAULT_PRIOR_RATING
      : DEFAULT_PRIOR_RATING);

  const landlordRating = Number.isFinite(Number(owner?.landlordRatingAvg)) && Number(owner?.landlordRatingCount) > 0
    ? (Number(owner.landlordRatingCount) / (Number(owner.landlordRatingCount) + 5)) * Number(owner.landlordRatingAvg) +
      (5 / (Number(owner.landlordRatingCount) + 5)) * DEFAULT_PRIOR_RATING
    : DEFAULT_PRIOR_RATING;

  return Math.min(1.0, Math.max(0.0, (0.7 * roomRating + 0.3 * landlordRating) / 5.0));
}

function computePopularityScore(room) {
  const views = Math.max(0, Number(room?.viewCount) || 0);
  const favs = Math.max(0, Number(room?.favoriteCount) || 0);
  if (views === 0 && favs === 0) {
    // Phòng vừa đăng chưa có lượt xem: giữ mức cơ sở 0.5 để không bị phạt bất công
    return 0.5;
  }
  return Math.min(1.0, Math.log(1 + views + 3 * favs) / Math.log(100));
}

/**
 * Chấm điểm phù hợp Content-Based (0–100%) dùng chung cho Tính năng 1 & Tính năng 2.
 */
function computeMatchScore(userPref, room, alertSettings = null, options = {}) {
  const district = computeDistrictScore(userPref, room, alertSettings);
  const price = computePriceScore(userPref, room, alertSettings);
  const amenity = computeAmenityScore(userPref, room, alertSettings);
  const rating = computeRatingScore(room, options.owner || null);
  const popularity = computePopularityScore(room);

  const raw = 100 * (
    0.30 * district.score +
    0.25 * price.score +
    0.20 * amenity.score +
    0.15 * rating +
    0.10 * popularity
  );
  const matchScore = Math.max(0, Math.min(100, Math.round(raw)));

  const reasons = [];
  if (options.triggerReason === 'PRICE_DROP') reasons.push('Vừa giảm giá');
  if (options.triggerReason === 'REOPENED') reasons.push('Phòng vừa trống lại');
  for (const candidate of [district.reason, price.reason, amenity.reason]) {
    if (candidate && reasons.length < 3 && !reasons.includes(candidate)) {
      reasons.push(candidate);
    }
  }
  if (reasons.length === 0 && room?.district) {
    reasons.push(`Khu vực ${room.district}`);
  }

  return {
    matchScore,
    matchReasons: reasons.slice(0, 3),
    breakdown: {
      district: Number(district.score.toFixed(3)),
      price: Number(price.score.toFixed(3)),
      amenity: Number(amenity.score.toFixed(3)),
      rating: Number(rating.toFixed(3)),
      popularity: Number(popularity.toFixed(3))
    }
  };
}

/**
 * Kiểm tra cập nhật phòng có đủ điều kiện kích hoạt matching hay không:
 * - Chuyển trạng thái sang AVAILABLE (từ RESERVED/RENTED/HIDDEN)
 * - Hoặc phòng AVAILABLE giảm giá >= 5%
 */
function shouldTriggerRoomMatch(prevRoom, nextRoom) {
  if (!prevRoom || !nextRoom || nextRoom.deletedAt) {
    return { trigger: false, reason: null };
  }
  if (nextRoom.status !== 'AVAILABLE') {
    return { trigger: false, reason: null };
  }
  if (prevRoom.status !== 'AVAILABLE') {
    return { trigger: true, reason: 'REOPENED' };
  }
  const prevPrice = Number(prevRoom.price);
  const nextPrice = Number(nextRoom.price);
  if (Number.isFinite(prevPrice) && Number.isFinite(nextPrice) && prevPrice > 0 && nextPrice <= prevPrice * (1 - PRICE_DROP_RATIO)) {
    return { trigger: true, reason: 'PRICE_DROP' };
  }
  return { trigger: false, reason: null };
}

function buildMatchNotificationContent(room, matchScore, matchReasons = [], triggerReason = 'NEW_ROOM') {
  const districtLabel = room?.district ? ` • ${room.district}` : '';
  const prefix = triggerReason === 'PRICE_DROP'
    ? 'Giảm giá • '
    : (triggerReason === 'REOPENED' ? 'Phòng trống lại • ' : '');
  const title = `${prefix}Phù hợp ${matchScore}%${districtLabel}`;

  const priceText = formatCompactMoney(room?.price);
  const reasonText = matchReasons.filter(Boolean).slice(0, 2).join(' • ');
  const parts = [room?.title || 'Phòng trọ mới'];
  if (priceText) parts.push(`${priceText}/tháng`);
  if (reasonText) parts.push(reasonText);

  return {
    title,
    body: parts.join(' — ')
  };
}

module.exports = {
  BEHAVIOR_WEIGHTS,
  DAILY_MATCH_LIMIT,
  DEFAULT_MIN_MATCH_SCORE,
  MIN_PRICE_STD,
  PRICE_DROP_RATIO,
  MAX_BEHAVIOR_WINDOW,
  formatCompactMoney,
  normalizeAlertSettings,
  aggregatePreferences,
  computeMatchScore,
  shouldTriggerRoomMatch,
  buildMatchNotificationContent
};

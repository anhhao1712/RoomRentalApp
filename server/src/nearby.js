// Tiện ích XUNG QUANH phòng: khoảng cách Haversine, dữ liệu OpenStreetMap (Overpass) và các bộ lọc.
const { NEARBY_CATEGORIES } = require('./constants');

const EARTH_RADIUS_M = 6371000;
const STORE_RADIUS_M = 1500;      // bán kính khi tìm và lưu tiện ích cho mỗi phòng
const MAX_AROUND_RADIUS_M = 20000;
// Overpass là dịch vụ công cộng miễn phí nên hay quá tải (mã 429/502/504); vì vậy có nhiều máy chủ để thử lần lượt.
// Có thể đặt OVERPASS_URL trong .env (nhiều địa chỉ cách nhau bằng dấu phẩy) để ưu tiên máy chủ riêng.
const DEFAULT_OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

function overpassEndpoints(env = process.env) {
  const custom = String(env.OVERPASS_URL || '').split(',').map((item) => item.trim()).filter(Boolean);
  return custom.length ? custom : DEFAULT_OVERPASS_URLS;
}

// Mỗi loại tiện ích ứng với các thẻ (tag) trên OpenStreetMap.
const OSM_RULES = {
  school: [['amenity', ['school', 'university', 'college', 'kindergarten']]],
  market: [['amenity', ['marketplace']], ['shop', ['supermarket', 'convenience', 'mall']]],
  health: [['amenity', ['hospital', 'clinic', 'pharmacy', 'doctors']]],
  bus: [['highway', ['bus_stop']], ['amenity', ['bus_station']]],
  park: [['leisure', ['park', 'garden']]]
};
const CATEGORY_IDS = NEARBY_CATEGORIES.map((item) => item.id);

const toRad = (deg) => (deg * Math.PI) / 180;

/** Khoảng cách theo đường chim bay giữa hai tọa độ, đơn vị mét. */
function haversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

const hasCoordinates = (room) => typeof room?.latitude === 'number' && typeof room?.longitude === 'number';

/** Hình chữ nhật bao quanh điểm (xấp xỉ), dùng cho truy vấn bbox của Overpass. */
function boundingBox(latitude, longitude, radius) {
  const dLat = radius / 111320;
  const dLng = radius / (111320 * Math.max(0.1, Math.cos(toRad(latitude))));
  const round = (value) => Number(value.toFixed(5));
  return { south: round(latitude - dLat), west: round(longitude - dLng), north: round(latitude + dLat), east: round(longitude + dLng) };
}

/**
 * Câu truy vấn Overpass QL lấy các điểm tiện ích trong khung bao quanh phòng.
 * Dùng bbox + so khớp chính xác + chỉ node/way để truy vấn nhẹ (Overpass công cộng hay quá tải);
 * khoảng cách thật được lọc lại bằng Haversine sau khi nhận kết quả.
 */
function buildOverpassQuery(latitude, longitude, radius = STORE_RADIUS_M) {
  const { south, west, north, east } = boundingBox(latitude, longitude, radius);
  const parts = [];
  for (const rules of Object.values(OSM_RULES)) {
    for (const [key, values] of rules) {
      for (const value of values) parts.push(`nw["${key}"="${value}"](${south},${west},${north},${east});`);
    }
  }
  return `[out:json][timeout:25];(${parts.join('')});out center tags 250;`;
}

/** Một phần tử OSM thuộc loại tiện ích nào (null nếu không thuộc loại nào). */
function classifyElement(tags) {
  if (!tags) return null;
  for (const [category, rules] of Object.entries(OSM_RULES)) {
    if (rules.some(([key, values]) => values.includes(tags[key]))) return category;
  }
  return null;
}

/** Gom kết quả OSM thành { school: { count, nearestM, places[] }, ... } cho mọi loại. */
function summarizeElements(elements, origin, { maxPlaces = 5, radius = Infinity } = {}) {
  const categories = {};
  for (const id of CATEGORY_IDS) categories[id] = { count: 0, nearestM: null, places: [] };
  const seen = new Set();
  for (const element of elements || []) {
    const category = classifyElement(element.tags);
    const lat = element.lat ?? element.center?.lat;
    const lng = element.lon ?? element.center?.lon;
    if (!category || typeof lat !== 'number' || typeof lng !== 'number') continue;
    const key = `${element.type}${element.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const distanceM = Math.round(haversineMeters(origin.latitude, origin.longitude, lat, lng));
    if (distanceM > radius) continue;
    const entry = categories[category];
    entry.count += 1;
    entry.places.push({ name: element.tags?.name || element.tags?.['name:vi'] || null, distanceM, latitude: lat, longitude: lng });
  }
  for (const entry of Object.values(categories)) {
    entry.places.sort((a, b) => a.distanceM - b.distanceM);
    entry.nearestM = entry.places.length ? entry.places[0].distanceM : null;
    entry.places = entry.places.slice(0, maxPlaces);
  }
  return categories;
}

/** Overpass báo lỗi bằng trang HTML/XML (thường vẫn mã 200). Rút ra câu lỗi thật để dễ chẩn đoán. */
function describeOverpassError(text) {
  const body = String(text || '');
  const strong = body.match(/<strong[^>]*>\s*Error\s*<\/strong>\s*:?\s*([^<]+)/i);
  if (strong) return `Overpass báo lỗi: ${strong[1].trim()}`;
  const plain = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return `Overpass trả về dữ liệu không phải JSON: ${plain.slice(0, 160) || '(rỗng)'}`;
}

async function readOverpassJson(response) {
  if (typeof response.text !== 'function') return response.json();
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(describeOverpassError(text)); }
  if (json.remark && /runtime error|timed out|out of memory/i.test(json.remark)) throw new Error(`Overpass báo lỗi: ${json.remark}`);
  return json;
}

/** Gọi Overpass API (miễn phí, không cần khóa). Thử lần lượt từng máy chủ, mỗi máy chủ có giới hạn thời gian chờ. */
async function fetchNearby({ latitude, longitude, radius = STORE_RADIUS_M, fetchImpl = fetch, endpoint, endpoints, timeoutMs = 30000, logger = console.warn }) {
  const list = endpoint ? [endpoint] : endpoints || overpassEndpoints();
  const body = `data=${encodeURIComponent(buildOverpassQuery(latitude, longitude, radius))}`;
  let lastError = null;
  for (const url of list) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'ThueTro-StudentProject/1.0' },
        body,
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Overpass trả về mã ${response.status}.`);
      const json = await readOverpassJson(response);
      return {
        radius,
        updatedAt: new Date().toISOString(),
        source: 'OpenStreetMap',
        categories: summarizeElements(json.elements, { latitude, longitude }, { radius })
      };
    } catch (error) {
      lastError = error;
      logger(`Overpass (${url}) lỗi: ${error.message}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('Chưa cấu hình máy chủ Overpass nào.');
}

/** Các mức khoảng cách chủ trọ có thể khai báo (mét). */
const MANUAL_BANDS = [500, 1000, 1500];

/**
 * Chủ trọ tự khai báo tiện ích gần phòng (phương án dự phòng khi dịch vụ OpenStreetMap không dùng được).
 * Đầu vào: { categories: { school: 500, market: 1000, bus: 0, ... } } (0 hoặc thiếu = không có trong 1,5 km).
 * Dùng cùng cấu trúc với dữ liệu tự động để bộ lọc hoạt động như nhau; source = 'owner'.
 */
function buildManualNearby(input, nowIso = new Date().toISOString()) {
  const provided = input && typeof input.categories === 'object' && input.categories ? input.categories : null;
  if (!provided) return { error: 'Thiếu danh sách tiện ích cần khai báo.' };
  const categories = {};
  for (const id of CATEGORY_IDS) {
    const value = Number(provided[id]);
    const band = MANUAL_BANDS.includes(value) ? value : null;
    categories[id] = { count: band ? 1 : 0, nearestM: band, places: [] };
  }
  return { value: { radius: STORE_RADIUS_M, updatedAt: nowIso, source: 'owner', categories } };
}

/** Tham số lọc "có tiện ích gần phòng": ?nearby=school,market&nearbyRadius=1000. */
function parseNearbyFilter(query) {
  const raw = query.nearby == null ? '' : Array.isArray(query.nearby) ? query.nearby.join(',') : String(query.nearby);
  const categories = [...new Set(raw.split(',').map((item) => item.trim()).filter((item) => CATEGORY_IDS.includes(item)))];
  if (!categories.length) return null;
  const radius = Number(query.nearbyRadius);
  return { categories, radius: Number.isFinite(radius) && radius > 0 ? Math.min(radius, STORE_RADIUS_M) : 1000 };
}

/** Phòng chỉ khớp khi MỌI loại đã chọn đều có ít nhất một điểm trong bán kính. Phòng chưa có dữ liệu bị loại. */
function matchesNearbyFilter(room, filter) {
  if (!filter) return true;
  const data = room?.nearby?.categories;
  if (!data) return false;
  return filter.categories.every((id) => typeof data[id]?.nearestM === 'number' && data[id].nearestM <= filter.radius);
}

/** Tham số "tìm quanh một địa điểm": ?aroundLat=..&aroundLng=..&aroundRadius=1000 (mét). */
function parseAround(query) {
  if (query.aroundLat == null || query.aroundLng == null || query.aroundLat === '' || query.aroundLng === '') return null;
  const latitude = Number(query.aroundLat);
  const longitude = Number(query.aroundLng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const radius = Number(query.aroundRadius);
  return { latitude, longitude, radius: Number.isFinite(radius) && radius > 0 ? Math.min(radius, MAX_AROUND_RADIUS_M) : 1000 };
}

/** Khoảng cách (mét) từ điểm gốc tới phòng, hoặc null nếu phòng chưa có tọa độ. */
function distanceToRoom(room, around) {
  return hasCoordinates(room) ? Math.round(haversineMeters(around.latitude, around.longitude, room.latitude, room.longitude)) : null;
}

module.exports = {
  STORE_RADIUS_M, MANUAL_BANDS, buildManualNearby, CATEGORY_IDS, OSM_RULES, DEFAULT_OVERPASS_URLS, overpassEndpoints, haversineMeters, hasCoordinates, boundingBox, describeOverpassError, buildOverpassQuery, classifyElement,
  summarizeElements, fetchNearby, parseNearbyFilter, matchesNearbyFilter, parseAround, distanceToRoom
};

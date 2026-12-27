const test = require('node:test');
const assert = require('node:assert/strict');
const rating = require('../src/rating');
const reco = require('../src/recommendation');
const nearby = require('../src/nearby');

// ---------- Đánh giá ----------
test('bayesian average ranks a well-reviewed room above a single 5-star review', () => {
  const single = rating.bayesianAverage(5, 1);
  const many = rating.bayesianAverage(4.8, 20);
  assert.equal(single.toFixed(2), '4.17');
  assert.equal(many.toFixed(2), '4.64');
  assert.ok(many > single);
  assert.equal(rating.bayesianAverage(0, 0), rating.GLOBAL_AVERAGE);
});

test('applyRating accumulates sum, count and breakdown without mutating the old stats', () => {
  const start = rating.emptyStats();
  const next = rating.applyRating(rating.applyRating(start, 5), 3);
  assert.equal(start.count, 0);
  assert.equal(next.count, 2);
  assert.equal(next.sum, 8);
  assert.deepEqual(next.breakdown, { 1: 0, 2: 0, 3: 1, 4: 0, 5: 1 });
  assert.equal(rating.average(next), 4);
  assert.throws(() => rating.applyRating(next, 6));
  const fields = rating.statsToFields(next, 'landlordRating');
  assert.equal(fields.landlordRatingAvg, 4);
  assert.deepEqual(rating.statsFromDoc(fields, 'landlordRating'), next);
});

test('review validation checks stars, comment length, tags and image count', () => {
  assert.ok(rating.validateReviewInput({ roomRating: 0, landlordRating: 5 }).error);
  assert.ok(rating.validateReviewInput({ roomRating: 5, landlordRating: 5.5 }).error);
  assert.ok(rating.validateReviewInput({ roomRating: 5, landlordRating: 5, comment: 'a'.repeat(1001) }).error);
  const { value } = rating.validateReviewInput({
    roomRating: '4', landlordRating: 5, comment: '  Phòng sạch  ',
    roomTags: ['Sạch sẽ', 'Sạch sẽ', 'không có thật'], landlordTags: ['Thân thiện'],
    images: ['https://a/1.jpg', 'javascript:alert(1)', 'https://a/2.jpg', 'https://a/3.jpg', 'https://a/4.jpg']
  });
  assert.equal(value.roomRating, 4);
  assert.equal(value.comment, 'Phòng sạch');
  assert.deepEqual(value.roomTags, ['Sạch sẽ']);
  assert.equal(value.images.length, 3);
});

test('only non-owners with an accepted request and no review can review', () => {
  assert.equal(rating.reviewEligibility({ isOwner: true, hasReviewed: false, hasAcceptedRequest: true }).canReview, false);
  assert.equal(rating.reviewEligibility({ isOwner: false, hasReviewed: true, hasAcceptedRequest: true }).canReview, false);
  assert.equal(rating.reviewEligibility({ isOwner: false, hasReviewed: false, hasAcceptedRequest: false }).canReview, false);
  assert.equal(rating.reviewEligibility({ isOwner: false, hasReviewed: false, hasAcceptedRequest: true }).canReview, true);
});

test('review filters: 3 means three stars or fewer, and images-only', () => {
  const list = [{ roomRating: 5, images: [] }, { roomRating: 3, images: ['x'] }, { roomRating: 1, images: [] }, { roomRating: 4, images: ['y'] }];
  assert.equal(rating.filterReviews(list, { star: '5' }).length, 1);
  assert.equal(rating.filterReviews(list, { star: '3' }).length, 2);
  assert.equal(rating.filterReviews(list, { hasImages: true }).length, 2);
  assert.equal(rating.filterReviews(list, {}).length, 4);
});

test('a repeated view within 30 minutes is not counted again', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  assert.equal(rating.shouldCountView(null, now), true);
  assert.equal(rating.shouldCountView('2026-12-01T09:45:00Z', now), false);
  assert.equal(rating.shouldCountView('2026-12-01T09:29:00Z', now), true);
  assert.equal(rating.shouldCountView('không hợp lệ', now), true);
});

// ---------- Đề xuất ----------
const roomA = { id: 1, district: 'TP. Thủ Đức', city: 'TP. Hồ Chí Minh', price: 3200000, amenityIds: [1, 2], ratingAvg: 4.6, ratingCount: 12, viewCount: 40, favoriteCount: 5, createdAt: '2026-11-20T00:00:00Z' };
const roomB = { id: 2, district: 'Quận 1', city: 'TP. Hồ Chí Minh', price: 9000000, amenityIds: [6], ratingAvg: 0, ratingCount: 0, viewCount: 0, favoriteCount: 0, createdAt: '2026-11-25T00:00:00Z' };
const behaviors = [
  { type: 'FAVORITE', district: 'TP. Thủ Đức', minPrice: 3000000, maxPrice: 3000000, amenityIds: [1, 2] },
  { type: 'SEARCH', district: 'TP. Thủ Đức', minPrice: 2500000, maxPrice: 3500000, amenityIds: [2] }
];

test('preferences are weighted by behavior type and fall back to null without behavior', () => {
  assert.equal(reco.buildPreferences([]), null);
  const pref = reco.buildPreferences(behaviors);
  assert.equal(pref.districtWeights['TP. Thủ Đức'], 5);
  assert.equal(pref.amenityWeights[2], 5);
  assert.equal(pref.amenityWeights[1], 4);
  assert.equal(Math.round(pref.avgPrice), 3000000);
  assert.ok(pref.priceStd >= 800000);
});

test('a matching room scores higher than a mismatched one for a user with history', () => {
  const pref = reco.buildPreferences(behaviors);
  const a = reco.computeMatchScore(pref, roomA, { nowMs: Date.parse('2026-12-01T00:00:00Z') });
  const b = reco.computeMatchScore(pref, roomB, { nowMs: Date.parse('2026-12-01T00:00:00Z') });
  assert.equal(a.personalized, true);
  assert.ok(a.score > b.score + 30, `${a.score} vs ${b.score}`);
  assert.ok(a.reasons.some((text) => text.includes('Thủ Đức')));
  assert.ok(a.reasons.length <= 3);
  assert.ok(a.score <= 100 && b.score >= 0);
});

test('new users get a non-personalized "featured" ranking', () => {
  const ranked = reco.rankRooms([roomB, roomA], null, { nowMs: Date.parse('2026-12-01T00:00:00Z') });
  assert.equal(ranked[0].room.id, 1);
  assert.equal(ranked[0].personalized, false);
});

// ---------- Tiện ích xung quanh ----------
test('haversine gives sensible distances', () => {
  assert.equal(nearby.haversineMeters(10.77, 106.66, 10.77, 106.66), 0);
  const oneHundredth = nearby.haversineMeters(10.0, 106.0, 10.01, 106.0);
  assert.ok(Math.abs(oneHundredth - 1112) < 5, String(oneHundredth));
  const hcmToHanoi = nearby.haversineMeters(10.8231, 106.6297, 21.0285, 105.8542) / 1000;
  assert.ok(hcmToHanoi > 1110 && hcmToHanoi < 1180, String(hcmToHanoi));
});

test('overpass query uses a bounding box around the room and covers every category', () => {
  const query = nearby.buildOverpassQuery(10.87, 106.8, 1500);
  const match = query.match(/\((\d+\.\d+),(\d+\.\d+),(\d+\.\d+),(\d+\.\d+)\)/);
  assert.ok(match, query.slice(0, 200));
  const [south, west, north, east] = match.slice(1).map(Number);
  assert.ok(south < 10.87 && north > 10.87 && west < 106.8 && east > 106.8);
  assert.ok(Math.abs((north - south) * 111320 - 3000) < 20, 'khung cao khoảng 2 x bán kính');
  assert.ok(!query.includes('around'));
  for (const word of ['school', 'supermarket', 'pharmacy', 'bus_stop', 'park']) assert.ok(query.includes(word), word);
});

test('OSM elements are classified, deduplicated and summarized per category', () => {
  assert.equal(nearby.classifyElement({ amenity: 'university' }), 'school');
  assert.equal(nearby.classifyElement({ shop: 'convenience' }), 'market');
  assert.equal(nearby.classifyElement({ highway: 'bus_stop' }), 'bus');
  assert.equal(nearby.classifyElement({ amenity: 'bar' }), null);
  const origin = { latitude: 10.87, longitude: 106.8 };
  const elements = [
    { type: 'node', id: 1, lat: 10.8705, lon: 106.8, tags: { amenity: 'school', name: 'THPT A' } },
    { type: 'node', id: 1, lat: 10.8705, lon: 106.8, tags: { amenity: 'school', name: 'THPT A' } },
    { type: 'way', id: 2, center: { lat: 10.88, lon: 106.8 }, tags: { amenity: 'pharmacy' } },
    { type: 'node', id: 3, tags: { amenity: 'school' } }
  ];
  const result = nearby.summarizeElements(elements, origin);
  assert.equal(result.school.count, 1);
  assert.equal(result.school.places[0].name, 'THPT A');
  assert.ok(result.school.nearestM > 40 && result.school.nearestM < 70);
  assert.equal(result.health.count, 1);
  assert.equal(result.health.places[0].name, null);
  assert.equal(result.park.nearestM, null);
});

test('elements outside the requested radius are ignored', () => {
  const origin = { latitude: 10.87, longitude: 106.8 };
  const far = { type: 'node', id: 7, lat: 10.89, lon: 106.8, tags: { amenity: 'school' } }; // ~2,2 km
  assert.equal(nearby.summarizeElements([far], origin, { radius: 1500 }).school.count, 0);
  assert.equal(nearby.summarizeElements([far], origin).school.count, 1);
});

test('Overpass HTML/XML error pages are turned into a readable message', async () => {
  const page = '<?xml version="1.0" encoding="UTF-8"?><html><body><p><strong style="color:#FF0000">Error</strong>: runtime error: Query timed out in "query" at line 1 after 26 seconds. </p></body></html>';
  assert.match(nearby.describeOverpassError(page), /Query timed out/);
  assert.match(nearby.describeOverpassError('<html><body>Bad gateway</body></html>'), /Bad gateway/);
  const htmlFetch = async () => ({ ok: true, text: async () => page });
  await assert.rejects(nearby.fetchNearby({ latitude: 1, longitude: 1, fetchImpl: htmlFetch, endpoint: 'http://x', logger: () => {} }), /Query timed out/);
  const remarkFetch = async () => ({ ok: true, text: async () => JSON.stringify({ elements: [], remark: 'runtime error: Query timed out in "query"' }) });
  await assert.rejects(nearby.fetchNearby({ latitude: 1, longitude: 1, fetchImpl: remarkFetch, endpoint: 'http://x', logger: () => {} }), /timed out/);
  const okFetch = async () => ({ ok: true, text: async () => JSON.stringify({ elements: [] }) });
  assert.equal((await nearby.fetchNearby({ latitude: 1, longitude: 1, fetchImpl: okFetch, endpoint: 'http://x' })).categories.school.count, 0);
});

test('fetchNearby builds a POST request and tolerates server errors', async () => {
  let seen;
  const okFetch = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ elements: [{ type: 'node', id: 9, lat: 10.8701, lon: 106.8, tags: { highway: 'bus_stop' } }] }) }; };
  const data = await nearby.fetchNearby({ latitude: 10.87, longitude: 106.8, fetchImpl: okFetch, endpoint: 'http://overpass.test' });
  assert.equal(seen.url, 'http://overpass.test');
  assert.equal(seen.init.method, 'POST');
  assert.match(decodeURIComponent(seen.init.body), /bus_stop/);
  assert.equal(data.categories.bus.count, 1);
  await assert.rejects(nearby.fetchNearby({ latitude: 1, longitude: 1, fetchImpl: async () => ({ ok: false, status: 429 }), logger: () => {} }), /429/);
});

test('fetchNearby falls back to the next server when the first one answers 502', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === 'http://a') return { ok: false, status: 502 };
    return { ok: true, json: async () => ({ elements: [{ type: 'node', id: 1, lat: 10.8701, lon: 106.8, tags: { amenity: 'school' } }] }) };
  };
  const data = await nearby.fetchNearby({ latitude: 10.87, longitude: 106.8, fetchImpl, endpoints: ['http://a', 'http://b'], logger: () => {} });
  assert.deepEqual(calls, ['http://a', 'http://b']);
  assert.equal(data.categories.school.count, 1);
  await assert.rejects(nearby.fetchNearby({ latitude: 1, longitude: 1, fetchImpl: async () => ({ ok: false, status: 502 }), endpoints: ['http://a', 'http://b'], logger: () => {} }), /502/);
  assert.deepEqual(nearby.overpassEndpoints({ OVERPASS_URL: 'http://x, http://y' }), ['http://x', 'http://y']);
  assert.equal(nearby.overpassEndpoints({}).length, nearby.DEFAULT_OVERPASS_URLS.length);
});

test('nearby filters require every selected category within the radius', () => {
  const room = { nearby: { categories: { school: { nearestM: 400 }, market: { nearestM: 1200 }, bus: { nearestM: null } } } };
  assert.equal(nearby.parseNearbyFilter({}), null);
  const filter = nearby.parseNearbyFilter({ nearby: 'school,market,khong-co', nearbyRadius: '1000' });
  assert.deepEqual(filter, { categories: ['school', 'market'], radius: 1000 });
  assert.equal(nearby.matchesNearbyFilter(room, filter), false);
  assert.equal(nearby.matchesNearbyFilter(room, nearby.parseNearbyFilter({ nearby: 'school', nearbyRadius: '500' })), true);
  assert.equal(nearby.matchesNearbyFilter(room, nearby.parseNearbyFilter({ nearby: 'bus' })), false);
  assert.equal(nearby.matchesNearbyFilter({}, nearby.parseNearbyFilter({ nearby: 'school' })), false);
  assert.equal(nearby.matchesNearbyFilter({}, null), true);
  assert.equal(nearby.parseNearbyFilter({ nearby: 'school', nearbyRadius: '99999' }).radius, 1500);
});

test('around-a-point search parses input and measures distance, skipping rooms without coordinates', () => {
  assert.equal(nearby.parseAround({}), null);
  assert.equal(nearby.parseAround({ aroundLat: 'x', aroundLng: '1' }), null);
  assert.equal(nearby.parseAround({ aroundLat: '95', aroundLng: '1' }), null);
  const around = nearby.parseAround({ aroundLat: '10.87', aroundLng: '106.8', aroundRadius: '2000' });
  assert.deepEqual(around, { latitude: 10.87, longitude: 106.8, radius: 2000 });
  assert.equal(nearby.distanceToRoom({ latitude: 10.871, longitude: 106.8 }, around), 111);
  assert.equal(nearby.distanceToRoom({}, around), null);
});

test('owner-declared nearby amenities use the same shape as automatic data and work with the filter', () => {
  assert.ok(nearby.buildManualNearby({}).error);
  assert.ok(nearby.buildManualNearby(null).error);
  const { value } = nearby.buildManualNearby({ categories: { school: 500, market: 1000, health: 0, bus: 3000, unknown: 500 } }, '2026-12-18T00:00:00Z');
  assert.equal(value.source, 'owner');
  assert.equal(value.categories.school.nearestM, 500);
  assert.equal(value.categories.market.nearestM, 1000);
  assert.equal(value.categories.health.nearestM, null);
  assert.equal(value.categories.bus.nearestM, null, 'mức không hợp lệ bị bỏ qua');
  assert.equal(value.categories.park.count, 0);
  assert.equal(value.categories.unknown, undefined);
  const room = { nearby: value };
  assert.equal(nearby.matchesNearbyFilter(room, nearby.parseNearbyFilter({ nearby: 'school', nearbyRadius: '500' })), true);
  assert.equal(nearby.matchesNearbyFilter(room, nearby.parseNearbyFilter({ nearby: 'market', nearbyRadius: '500' })), false);
  assert.equal(nearby.matchesNearbyFilter(room, nearby.parseNearbyFilter({ nearby: 'school,market', nearbyRadius: '1000' })), true);
});

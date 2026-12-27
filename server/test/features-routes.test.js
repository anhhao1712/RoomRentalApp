// Kiểm thử các API mới bằng Firestore giả lập trong bộ nhớ (không cần mạng, không cần khóa Firebase).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const features = require('../src/features');

const INC = (n) => ({ __inc: n });
const DEL = { __del: true };
const admin = { firestore: { FieldValue: { increment: INC, delete: () => DEL } } };

function createFakeDb() {
  const store = new Map();
  const applyFields = (base, data) => {
    const out = { ...base };
    for (const [key, value] of Object.entries(data)) {
      if (value && value.__inc !== undefined) out[key] = (Number(out[key]) || 0) + value.__inc;
      else if (value && value.__del) delete out[key];
      else out[key] = value;
    }
    return out;
  };
  const docRef = (path) => ({
    path,
    id: path.split('/').pop(),
    async get() { return { exists: store.has(path), data: () => store.get(path), id: path.split('/').pop() }; },
    async set(data, options) { store.set(path, options?.merge ? applyFields(store.get(path) || {}, data) : applyFields({}, data)); },
    async update(data) { if (!store.has(path)) throw new Error('not found'); store.set(path, applyFields(store.get(path), data)); },
    async delete() { store.delete(path); },
    collection: (name) => collectionRef(`${path}/${name}`)
  });
  const collectionRef = (path) => query(path, [], null, null);
  function query(path, filters, order, max) {
    const api = {
      doc: (id) => docRef(`${path}/${id}`),
      where: (field, op, value) => query(path, [...filters, [field, op, value]], order, max),
      orderBy: (field, dir = 'asc') => query(path, filters, [field, dir], max),
      limit: (n) => query(path, filters, order, n),
      async get() {
        let docs = [...store.entries()]
          .filter(([key]) => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/'))
          .filter(([, data]) => filters.every(([field, , value]) => data[field] === value))
          .map(([key, data]) => ({ id: key.split('/').pop(), data: () => data }));
        if (order) docs.sort((a, b) => (String(a.data()[order[0]]).localeCompare(String(b.data()[order[0]]))) * (order[1] === 'desc' ? -1 : 1));
        if (max != null) docs = docs.slice(0, max);
        return { docs, empty: docs.length === 0 };
      }
    };
    return api;
  }
  return {
    collection: collectionRef,
    store,
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data) => writes.push(() => ref.set(data)),
        update: (ref, data) => writes.push(() => ref.update(data))
      };
      const result = await fn(tx);
      for (const write of writes) await write();
      return result;
    }
  };
}

async function setup() {
  const db = createFakeDb();
  await db.collection('users').doc('1').set({ id: 1, fullName: 'Chủ trọ', role: 'LANDLORD' });
  await db.collection('users').doc('2').set({ id: 2, fullName: 'Người thuê A', role: 'TENANT' });
  await db.collection('users').doc('3').set({ id: 3, fullName: 'Người thuê B', role: 'TENANT' });
  const baseRoom = { ownerId: 1, status: 'AVAILABLE', price: 3200000, district: 'TP. Thủ Đức', city: 'TP. Hồ Chí Minh', amenityIds: [1, 2], createdAt: '2026-11-20T00:00:00Z', deletedAt: null };
  await db.collection('rooms').doc('10').set({ id: 10, title: 'Phòng 10', ...baseRoom });
  await db.collection('rooms').doc('11').set({ id: 11, title: 'Phòng 11', ...baseRoom, district: 'Quận 1', price: 9000000, amenityIds: [6] });

  const ok = (res, message = '', data = null, status = 200) => res.status(status).json({ success: true, message, data });
  const fail = (res, message, status = 400) => res.status(status).json({ success: false, message, data: null });
  const getUser = async (id) => { const s = await db.collection('users').doc(String(id)).get(); return s.exists ? s.data() : null; };
  const roomById = async (id) => { const s = await db.collection('rooms').doc(String(id)).get(); return s.exists && !s.data().deletedAt ? s.data() : null; };
  const optionalViewer = (req) => (req.headers['x-user'] ? { id: Number(req.headers['x-user']) } : null);
  const loadUsersMap = async (ids) => { const map = new Map(); for (const id of new Set(ids)) { const u = await getUser(id); if (u) map.set(String(id), u); } return map; };
  const roomDto = async (room) => ({ id: room.id, title: room.title, ratingCount: room.ratingCount || 0 });
  const requireRole = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : fail(res, 'Không đủ quyền.', 403));

  const app = express();
  app.use(express.json());
  const deps = { db, admin, ok, fail, getUser, roomById, roomDto, loadUsersMap, optionalViewer, requireRole };
  features.registerPublicRoutes(app, deps);
  app.use('/api', async (req, res, next) => {
    const id = Number(req.headers['x-user']);
    const user = id ? await getUser(id) : null;
    if (!user) return fail(res, 'Bạn cần đăng nhập.', 401);
    req.user = { id: user.id, role: user.role };
    return next();
  });
  features.registerPrivateRoutes(app, deps);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, user, body) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': String(user) } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { db, call, close: () => server.close() };
}

test('review flow: eligibility, aggregation for room and landlord, duplicates and listing', async () => {
  const { db, call, close } = await setup();
  try {
    const review = { roomRating: 5, landlordRating: 4, comment: 'Phòng sạch, chủ trọ nhiệt tình', roomTags: ['Sạch sẽ'], landlordTags: ['Thân thiện'] };
    assert.equal((await call('POST', '/api/rooms/10/reviews', null, review)).status, 401);
    assert.equal((await call('POST', '/api/rooms/10/reviews', 1, review)).status, 403, 'chủ phòng không được tự đánh giá');
    const early = await call('POST', '/api/rooms/10/reviews', 2, review);
    assert.equal(early.status, 403, 'chưa có lịch xem được chấp nhận');
    assert.match(early.body.message, /chấp nhận/);

    const before = await call('GET', '/api/rooms/10/reviews', 2);
    assert.equal(before.body.data.canReview, false);

    await db.collection('rentalRequests').doc('500').set({ id: 500, roomId: 10, tenantId: 2, ownerId: 1, status: 'ACCEPTED' });
    assert.equal((await call('GET', '/api/rooms/10/reviews', 2)).body.data.canReview, true);
    assert.equal((await call('POST', '/api/rooms/10/reviews', 2, { ...review, roomRating: 9 })).status, 400);

    const created = await call('POST', '/api/rooms/10/reviews', 2, review);
    assert.equal(created.status, 201);
    assert.equal(created.body.data.summary.count, 1);
    assert.equal((await call('POST', '/api/rooms/10/reviews', 2, review)).status, 409, 'đã đánh giá thì không được gửi lại');

    const room = (await db.collection('rooms').doc('10').get()).data();
    assert.equal(room.ratingCount, 1);
    assert.equal(room.ratingAvg, 5);
    assert.equal(room.bayesianScore, 4.17);
    const landlord = (await db.collection('users').doc('1').get()).data();
    assert.equal(landlord.landlordRatingCount, 1);
    assert.equal(landlord.landlordRatingAvg, 4);

    const listed = await call('GET', '/api/rooms/10/reviews');
    assert.equal(listed.body.data.reviews.length, 1);
    assert.equal(listed.body.data.reviews[0].reviewerName, 'Người thuê A');
    assert.equal(listed.body.data.reviews[0].isVerifiedVisit, true);
    assert.equal(listed.body.data.canReview, false);
    assert.equal((await call('GET', '/api/rooms/10/reviews?star=5')).body.data.reviews.length, 1);
    assert.equal((await call('GET', '/api/rooms/10/reviews?star=3')).body.data.reviews.length, 0);

    const landlordReviews = await call('GET', '/api/users/1/reviews');
    assert.equal(landlordReviews.body.data.summary.avg, 4);
    assert.equal(landlordReviews.body.data.reviews[0].roomTitle, 'Phòng 10');
  } finally { close(); }
});

test('view counter ignores the owner and repeated views within 30 minutes', async () => {
  const { db, call, close } = await setup();
  try {
    assert.deepEqual((await call('POST', '/api/rooms/10/view', 3)).body.data, { counted: true, viewCount: 1 });
    assert.equal((await call('POST', '/api/rooms/10/view', 3)).body.data.counted, false);
    assert.equal((await call('POST', '/api/rooms/10/view', 1)).body.data.counted, false);
    assert.equal((await call('POST', '/api/rooms/10/view', 2)).body.data.viewCount, 2);
    assert.equal((await db.collection('rooms').doc('10').get()).data().viewCount, 2);
    const behaviors = await db.collection('users').doc('3').collection('behaviors').get();
    assert.equal(behaviors.docs.length, 1);
    assert.equal(behaviors.docs[0].data().type, 'VIEW');
    assert.equal((await call('POST', '/api/rooms/999/view', 3)).status, 404);
  } finally { close(); }
});

test('recommendations: featured for new users, personalized once behavior exists, own rooms excluded', async () => {
  const { db, call, close } = await setup();
  try {
    const cold = await call('GET', '/api/rooms/recommended', 3);
    assert.equal(cold.status, 200);
    assert.equal(cold.body.data.length, 2);
    assert.equal(cold.body.data[0].personalized, false);

    await features.recordBehavior(db, 3, { type: 'FAVORITE', roomId: 10, district: 'TP. Thủ Đức', minPrice: 3200000, maxPrice: 3200000, amenityIds: [1, 2] });
    const warm = await call('GET', '/api/rooms/recommended?limit=1', 3);
    assert.equal(warm.body.data.length, 1);
    assert.equal(warm.body.data[0].id, 10);
    assert.equal(warm.body.data[0].personalized, true);
    assert.ok(warm.body.data[0].matchScore > 50);
    assert.ok(warm.body.data[0].matchReasons.length >= 1);

    const owner = await call('GET', '/api/rooms/recommended', 1);
    assert.equal(owner.body.data.length, 0, 'phòng của chính chủ trọ không được đề xuất cho họ');
    const anonymous = await call('GET', '/api/rooms/recommended');
    assert.equal(anonymous.body.data.length, 2);
  } finally { close(); }
});

test('refreshRoomNearby stores the summary on the room and public lists are exposed', async () => {
  const { db, call, close } = await setup();
  try {
    const fetchImpl = async () => ({ ok: true, json: async () => ({ elements: [{ type: 'node', id: 1, lat: 10.8705, lon: 106.8, tags: { amenity: 'school', name: 'THPT A' } }] }) });
    const nearby = await features.refreshRoomNearby(db, 10, 10.87, 106.8, { fetchImpl, endpoint: 'http://x' });
    assert.equal(nearby.categories.school.count, 1);
    const saved = (await db.collection('rooms').doc('10').get()).data();
    assert.equal(saved.nearby.categories.school.places[0].name, 'THPT A');
    assert.ok(saved.nearbyUpdatedAt);

    const categories = await call('GET', '/api/nearby-categories');
    assert.equal(categories.body.data.length, 5);
    const tags = await call('GET', '/api/review-tags');
    assert.ok(tags.body.data.room.includes('Sạch sẽ'));
  } finally { close(); }
});

test('owners can declare nearby amenities by hand; others cannot', async () => {
  const { db, call, close } = await setup();
  try {
    const body = { categories: { school: 500, market: 1000, health: 0, bus: 1500, park: 0 } };
    assert.equal((await call('PUT', '/api/rooms/10/nearby', null, body)).status, 401);
    assert.equal((await call('PUT', '/api/rooms/10/nearby', 2, body)).status, 403, 'người thuê không được khai báo');
    assert.equal((await call('PUT', '/api/rooms/10/nearby', 1, {})).status, 400);
    assert.equal((await call('PUT', '/api/rooms/999/nearby', 1, body)).status, 404);
    const saved = await call('PUT', '/api/rooms/10/nearby', 1, body);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.data.source, 'owner');
    const room = (await db.collection('rooms').doc('10').get()).data();
    assert.equal(room.nearby.categories.school.nearestM, 500);
    assert.equal(room.nearby.categories.health.nearestM, null);
    assert.ok(room.nearbyUpdatedAt);
  } finally { close(); }
});

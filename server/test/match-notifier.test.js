const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DAILY_MATCH_LIMIT,
  MIN_PRICE_STD,
  normalizeAlertSettings,
  aggregatePreferences,
  computeMatchScore,
  shouldTriggerRoomMatch,
  buildMatchNotificationContent
} = require('../src/match-scoring');
const {
  recordBehavior,
  notifyMatchingTenants,
  scanMatchesForUser
} = require('../src/match-notifier');

function createMockDb(seed = {}) {
  const store = new Map();

  function getBucket(path) {
    if (!store.has(path)) store.set(path, new Map());
    return store.get(path);
  }

  function applyDotUpdate(target, patch) {
    const next = { ...target };
    for (const [k, v] of Object.entries(patch)) {
      if (!k.includes('.')) {
        next[k] = v;
      } else {
        const parts = k.split('.');
        let cursor = next;
        for (let i = 0; i < parts.length - 1; i++) {
          cursor[parts[i]] = cursor[parts[i]] && typeof cursor[parts[i]] === 'object' ? { ...cursor[parts[i]] } : {};
          cursor = cursor[parts[i]];
        }
        cursor[parts[parts.length - 1]] = v;
      }
    }
    return next;
  }

  function collectionRef(path) {
    return {
      doc(id) {
        const docId = String(id);
        return {
          id: docId,
          async get() {
            const data = getBucket(path).get(docId);
            return { exists: data !== undefined, id: docId, data: () => (data ? structuredClone(data) : undefined) };
          },
          async set(data) {
            getBucket(path).set(docId, structuredClone(data));
          },
          async update(patch) {
            const prev = getBucket(path).get(docId) || {};
            getBucket(path).set(docId, applyDotUpdate(prev, structuredClone(patch)));
          },
          collection(sub) {
            return collectionRef(`${path}/${docId}/${sub}`);
          }
        };
      },
      where(field, op, value) {
        assert.equal(op, '==');
        return {
          async get() {
            const bucket = getBucket(path);
            const docs = [];
            for (const [docId, data] of bucket.entries()) {
              if (data[field] === value) {
                docs.push({ id: docId, data: () => structuredClone(data) });
              }
            }
            return { empty: docs.length === 0, size: docs.length, docs };
          }
        };
      },
      async get() {
        const bucket = getBucket(path);
        const docs = [];
        for (const [docId, data] of bucket.entries()) {
          docs.push({ id: docId, data: () => structuredClone(data) });
        }
        return { empty: docs.length === 0, size: docs.length, docs };
      }
    };
  }

  for (const [colPath, entries] of Object.entries(seed)) {
    const bucket = getBucket(colPath);
    for (const [id, doc] of Object.entries(entries)) {
      bucket.set(String(id), structuredClone(doc));
    }
  }

  return {
    collection: (name) => collectionRef(name),
    _dump: (path) => Array.from(getBucket(path).values())
  };
}

test('normalizeAlertSettings applies defaults, supports partial updates, and validates inputs', () => {
  const defaults = normalizeAlertSettings({});
  assert.deepEqual(defaults, {
    enabled: true,
    minMatchScore: 75,
    customDistrict: null,
    customMinPrice: null,
    customMaxPrice: null,
    customAmenities: [],
    fcmToken: null
  });

  const configured = normalizeAlertSettings({
    enabled: true,
    minMatchScore: 82,
    customDistrict: 'tp. thủ đức',
    customMaxPrice: 3500000,
    customAmenities: [2, 1, 2, 99],
    fcmToken: ' fcm-abc '
  });
  assert.equal(configured.customDistrict, 'TP. Thủ Đức');
  assert.deepEqual(configured.customAmenities, [2, 1]);
  assert.equal(configured.fcmToken, 'fcm-abc');

  const tokenOnlyUpdate = normalizeAlertSettings({ fcmToken: 'fcm-xyz' }, configured);
  assert.equal(tokenOnlyUpdate.minMatchScore, 82);
  assert.equal(tokenOnlyUpdate.customDistrict, 'TP. Thủ Đức');
  assert.equal(tokenOnlyUpdate.customMaxPrice, 3500000);
  assert.equal(tokenOnlyUpdate.fcmToken, 'fcm-xyz');

  const clamped = normalizeAlertSettings({ minMatchScore: 10 }, configured);
  assert.equal(clamped.minMatchScore, 50);

  assert.throws(() => normalizeAlertSettings({ customDistrict: 'Quận Sao Hỏa' }));
  assert.throws(() => normalizeAlertSettings({ customMinPrice: 4000000, customMaxPrice: 3000000 }));
});

test('aggregatePreferences weights recent behaviors and computes Gaussian price bounds', () => {
  const behaviors = [
    { type: 'SEARCH', weight: 1, district: 'Quận 1', maxPrice: 6000000, amenityIds: [1], createdAt: '2026-12-01T08:00:00.000Z' },
    { type: 'VIEW', weight: 2, district: 'TP. Thủ Đức', price: 3200000, amenityIds: [1, 2], createdAt: '2026-12-02T08:00:00.000Z' },
    { type: 'FAVORITE', weight: 4, district: 'TP. Thủ Đức', price: 3000000, amenityIds: [1, 2, 4], createdAt: '2026-12-03T08:00:00.000Z' },
    { type: 'REQUEST', weight: 6, district: 'TP. Thủ Đức', price: 3100000, amenityIds: [2], createdAt: '2026-12-04T08:00:00.000Z' }
  ];

  const pref = aggregatePreferences(behaviors);
  assert.equal(pref.sampleCount, 4);
  assert.equal(pref.topDistricts[0], 'TP. Thủ Đức');
  assert.equal(pref.districtWeights['TP. Thủ Đức'], 12);
  assert.ok(pref.priceStd >= MIN_PRICE_STD);
  assert.ok(pref.avgPrice >= 3000000 && pref.avgPrice <= 3500000);
  assert.equal(pref.topAmenityIds[0], 2);
  assert.ok(pref.summaryText.includes('TP. Thủ Đức'));
});

test('computeMatchScore scores matching rooms higher than mismatched rooms and supports custom overrides', () => {
  const pref = aggregatePreferences([
    { type: 'REQUEST', weight: 6, district: 'TP. Thủ Đức', price: 3200000, amenityIds: [1, 2, 4], createdAt: '2026-12-05T10:00:00.000Z' }
  ]);

  const goodRoom = {
    id: 101,
    district: 'TP. Thủ Đức',
    city: 'TP. Hồ Chí Minh',
    price: 3200000,
    amenityIds: [1, 2, 4]
  };
  const farRoom = {
    id: 102,
    district: 'TP. Biên Hòa',
    city: 'Đồng Nai',
    price: 8500000,
    amenityIds: []
  };

  const goodResult = computeMatchScore(pref, goodRoom, { minMatchScore: 75 });
  const farResult = computeMatchScore(pref, farRoom, { minMatchScore: 75 });
  assert.ok(goodResult.matchScore >= 85, `Expected >= 85, got ${goodResult.matchScore}`);
  assert.ok(farResult.matchScore <= 35, `Expected <= 35, got ${farResult.matchScore}`);
  assert.ok(goodResult.matchReasons.some((r) => r.includes('TP. Thủ Đức')));

  const overridden = computeMatchScore(pref, {
    id: 103,
    district: 'Quận 7',
    city: 'TP. Hồ Chí Minh',
    price: 2800000,
    amenityIds: [2]
  }, {
    customDistrict: 'Quận 7',
    customMaxPrice: 3000000,
    customAmenities: [2]
  }, { triggerReason: 'PRICE_DROP' });
  assert.ok(overridden.matchScore >= 85);
  assert.equal(overridden.matchReasons[0], 'Vừa giảm giá');
});

test('shouldTriggerRoomMatch detects reopened rooms and >= 5% price drops only', () => {
  assert.deepEqual(
    shouldTriggerRoomMatch({ status: 'RENTED', price: 3000000 }, { status: 'AVAILABLE', price: 3000000 }),
    { trigger: true, reason: 'REOPENED' }
  );
  assert.deepEqual(
    shouldTriggerRoomMatch({ status: 'AVAILABLE', price: 4000000 }, { status: 'AVAILABLE', price: 3800000 }),
    { trigger: true, reason: 'PRICE_DROP' }
  );
  assert.deepEqual(
    shouldTriggerRoomMatch({ status: 'AVAILABLE', price: 4000000 }, { status: 'AVAILABLE', price: 3900000 }),
    { trigger: false, reason: null }
  );
  assert.deepEqual(
    shouldTriggerRoomMatch({ status: 'AVAILABLE', price: 4000000 }, { status: 'HIDDEN', price: 2000000 }),
    { trigger: false, reason: null }
  );
});

test('notifyMatchingTenants persists notifications, sends FCM, enforces dedup & daily limit, and cleans bad tokens', async () => {
  let nextId = 1000;
  const now = () => '2026-12-18T10:00:00.000Z';
  const numberId = () => ++nextId;

  const db = createMockDb({
    users: {
      1: { id: 1, role: 'LANDLORD', fullName: 'Chủ Trọ A', avatarUrl: null },
      2: {
        id: 2,
        role: 'TENANT',
        fullName: 'Người Thuê B',
        alertSettings: { enabled: true, minMatchScore: 75, customDistrict: 'TP. Thủ Đức', customMaxPrice: 3500000, customAmenities: [1, 2], fcmToken: 'valid-token' }
      },
      3: {
        id: 3,
        role: 'TENANT',
        fullName: 'Người Thuê C (tắt thông báo)',
        alertSettings: { enabled: false, minMatchScore: 75, customDistrict: 'TP. Thủ Đức', fcmToken: 'off-token' }
      },
      4: {
        id: 4,
        role: 'TENANT',
        fullName: 'Người Thuê D (token hỏng)',
        alertSettings: { enabled: true, minMatchScore: 75, customDistrict: 'TP. Thủ Đức', customMaxPrice: 4000000, fcmToken: 'dead-token' }
      }
    }
  });

  const sentPayloads = [];
  const mockAdmin = {
    messaging: () => ({
      async send(payload) {
        if (payload.token === 'dead-token') {
          const err = new Error('Token expired');
          err.code = 'messaging/registration-token-not-registered';
          throw err;
        }
        sentPayloads.push(payload);
      }
    })
  };

  const room = {
    id: 501,
    ownerId: 1,
    title: 'Phòng mới máy lạnh Thủ Đức',
    district: 'TP. Thủ Đức',
    city: 'TP. Hồ Chí Minh',
    price: 3200000,
    amenityIds: [1, 2],
    images: ['https://example.com/room.jpg'],
    status: 'AVAILABLE',
    deletedAt: null
  };

  const firstRun = await notifyMatchingTenants(room, { db, admin: mockAdmin, triggerReason: 'NEW_ROOM', now, numberId });
  assert.deepEqual(firstRun.notifiedUserIds.sort(), [2, 4]);
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].token, 'valid-token');
  assert.equal(sentPayloads[0].data.type, 'ROOM_MATCH');
  assert.equal(sentPayloads[0].data.roomId, '501');

  // Token lỗi phải được dọn sạch
  const user4Snap = await db.collection('users').doc('4').get();
  assert.equal(user4Snap.data().alertSettings.fcmToken, null);

  // Chống gửi trùng lần 2 cùng cặp (user, room)
  const secondRun = await notifyMatchingTenants(room, { db, admin: mockAdmin, triggerReason: 'PRICE_DROP', now, numberId });
  assert.equal(secondRun.matchedCount, 0);

  // Kiểm tra giới hạn tối đa DAILY_MATCH_LIMIT (5 thông báo/ngày)
  for (let i = 0; i < DAILY_MATCH_LIMIT; i++) {
    await notifyMatchingTenants({ ...room, id: 600 + i }, { db, admin: mockAdmin, triggerReason: 'NEW_ROOM', now, numberId });
  }
  const user2Notifs = db._dump('notifications').filter((n) => n.userId === 2 && n.type === 'ROOM_MATCH');
  assert.equal(user2Notifs.length, DAILY_MATCH_LIMIT);
});

test('recordBehavior + scanMatchesForUser automatically learn preferences and create match notifications', async () => {
  let nextId = 2000;
  const now = () => '2026-12-18T11:00:00.000Z';
  const numberId = () => ++nextId;

  const db = createMockDb({
    users: {
      10: { id: 10, role: 'LANDLORD', fullName: 'Chủ Trọ X' },
      20: { id: 20, role: 'TENANT', fullName: 'Sinh Viên Y', alertSettings: { enabled: true, minMatchScore: 75 } }
    },
    rooms: {
      701: {
        id: 701,
        ownerId: 10,
        title: 'Phòng đẹp gần ĐH Quốc Gia',
        district: 'TP. Thủ Đức',
        city: 'TP. Hồ Chí Minh',
        price: 3100000,
        amenityIds: [1, 2, 4],
        images: ['https://example.com/701.jpg'],
        status: 'AVAILABLE',
        deletedAt: null
      }
    }
  });

  await recordBehavior({
    db,
    userId: 20,
    type: 'FAVORITE',
    room: { id: 700, district: 'TP. Thủ Đức', city: 'TP. Hồ Chí Minh', price: 3000000, amenityIds: [1, 2, 4] },
    now,
    numberId
  });

  const user20 = (await db.collection('users').doc('20').get()).data();
  const scanResult = await scanMatchesForUser(user20, { db, admin: null, now, numberId });
  assert.equal(scanResult.createdCount, 1);
  assert.equal(scanResult.notifications[0].roomId, 701);

  const content = buildMatchNotificationContent(
    { title: 'Phòng đẹp', district: 'TP. Thủ Đức', price: 3100000 },
    92,
    ['Đúng khu vực TP. Thủ Đức'],
    'NEW_ROOM'
  );
  assert.ok(content.title.includes('92%'));
  assert.ok(content.body.includes('3,1 triệu'));
});

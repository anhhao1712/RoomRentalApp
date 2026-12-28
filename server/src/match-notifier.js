const {
  BEHAVIOR_WEIGHTS,
  DAILY_MATCH_LIMIT,
  aggregatePreferences,
  normalizeAlertSettings,
  computeMatchScore,
  buildMatchNotificationContent
} = require('./match-scoring');

function hasExplicitFilters(alertSettings) {
  return Boolean(
    alertSettings.customDistrict ||
    alertSettings.customMinPrice != null ||
    alertSettings.customMaxPrice != null ||
    (Array.isArray(alertSettings.customAmenities) && alertSettings.customAmenities.length > 0)
  );
}

/**
 * Ghi nhận hành vi tìm kiếm / xem / lưu / đặt lịch xem phòng (Implicit Feedback)
 * và cập nhật cache users/{userId}/meta/preferences từ 30 hành vi gần nhất.
 */
async function recordBehavior({ db, userId, type, room = null, query = null, now, numberId }) {
  try {
    const uid = Number(userId);
    const normalizedType = String(type || '').toUpperCase();
    if (!Number.isSafeInteger(uid) || uid <= 0 || !BEHAVIOR_WEIGHTS[normalizedType]) return null;

    const ts = now();
    const id = numberId();
    const entry = {
      id,
      type: normalizedType,
      weight: BEHAVIOR_WEIGHTS[normalizedType],
      roomId: room?.id ?? null,
      district: room?.district || query?.district || null,
      city: room?.city || null,
      price: room?.price ?? null,
      minPrice: query?.minPrice ?? room?.price ?? null,
      maxPrice: query?.maxPrice ?? room?.price ?? null,
      amenityIds: Array.isArray(room?.amenityIds)
        ? room.amenityIds
        : (Array.isArray(query?.amenityIds) ? query.amenityIds : []),
      createdAt: ts
    };

    const userRef = db.collection('users').doc(String(uid));
    await userRef.collection('behaviors').doc(String(id)).set(entry);

    const behaviorsSnap = await userRef.collection('behaviors').get();
    const behaviors = behaviorsSnap.docs.map((doc) => doc.data());
    const aggregated = {
      ...aggregatePreferences(behaviors),
      updatedAt: ts
    };
    await userRef.collection('meta').doc('preferences').set(aggregated);
    return aggregated;
  } catch (err) {
    console.error('Ghi nhận hành vi người dùng thất bại:', err.message);
    return null;
  }
}

async function getUserLearnedPreferences(db, userId) {
  const snap = await db.collection('users').doc(String(userId)).collection('meta').doc('preferences').get();
  if (snap.exists) return snap.data();

  const behaviorsSnap = await db.collection('users').doc(String(userId)).collection('behaviors').get();
  if (behaviorsSnap.empty) return aggregatePreferences([]);
  return aggregatePreferences(behaviorsSnap.docs.map((doc) => doc.data()));
}

async function getUserDailyMatchCount(db, userId, nowIso) {
  const dayPrefix = String(nowIso || new Date().toISOString()).slice(0, 10);
  const snap = await db.collection('notifications').where('userId', '==', Number(userId)).get();
  return snap.docs
    .map((doc) => doc.data())
    .filter((item) => item.type === 'ROOM_MATCH' && String(item.createdAt || '').startsWith(dayPrefix))
    .length;
}

async function sendFcmMatchPush({ admin, db, tenant, notification }) {
  const token = tenant?.alertSettings?.fcmToken;
  if (!token || typeof admin?.messaging !== 'function') return { sent: false, reason: 'NO_TOKEN' };

  try {
    const messaging = admin.messaging();
    await messaging.send({
      token,
      data: {
        type: 'ROOM_MATCH',
        recipientId: String(tenant.id),
        notificationId: String(notification.id),
        roomId: String(notification.roomId),
        title: String(notification.title || ''),
        body: String(notification.body || ''),
        imageUrl: String(notification.roomImage || ''),
        matchScore: String(notification.matchScore ?? ''),
        matchReasons: JSON.stringify(notification.matchReasons || []),
        roomPrice: String(notification.roomPrice ?? ''),
        roomDistrict: String(notification.roomDistrict || '')
      },
      android: {
        priority: 'high'
      }
    });
    return { sent: true };
  } catch (err) {
    const code = err?.code || err?.errorInfo?.code || '';
    if (
      code === 'messaging/registration-token-not-registered' ||
      code === 'messaging/invalid-registration-token'
    ) {
      try {
        await db.collection('users').doc(String(tenant.id)).update({
          'alertSettings.fcmToken': null
        });
      } catch (_) {
        // Bỏ qua lỗi dọn token cũ
      }
    }
    console.error(`Gửi FCM cho user ${tenant.id} thất bại:`, err.message);
    return { sent: false, reason: code || 'SEND_ERROR' };
  }
}

async function persistRoomMatchNotification({ db, admin, tenant, owner, room, match, triggerReason, now, numberId }) {
  const ts = now();
  const notifId = numberId();
  const { title, body } = buildMatchNotificationContent(room, match.matchScore, match.matchReasons, triggerReason);

  const notification = {
    id: notifId,
    userId: Number(tenant.id),
    type: 'ROOM_MATCH',
    title,
    body,
    roomId: room.id,
    requestId: null,
    matchScore: match.matchScore,
    matchReasons: match.matchReasons,
    roomImage: room.images?.[0] || null,
    roomPrice: room.price ?? null,
    roomDistrict: room.district || null,
    triggerReason,
    actorId: owner?.id || room.ownerId || null,
    actorName: owner?.fullName || 'Chủ trọ',
    actorAvatarUrl: owner?.avatarUrl || null,
    isRead: false,
    createdAt: ts
  };

  await Promise.all([
    db.collection('notifications').doc(String(notifId)).set(notification),
    db.collection('users').doc(String(tenant.id)).collection('matchedHistory').doc(String(room.id)).set({
      roomId: room.id,
      matchScore: match.matchScore,
      notificationId: notifId,
      triggerReason,
      matchedAt: ts
    })
  ]);

  await sendFcmMatchPush({ admin, db, tenant, notification });
  return notification;
}

/**
 * Event-driven Matching Engine: chạy nền sau khi chủ trọ đăng/sửa/mở lại phòng AVAILABLE.
 */
async function notifyMatchingTenants(room, { db, admin, triggerReason = 'NEW_ROOM', now, numberId }) {
  if (!room || room.status !== 'AVAILABLE' || room.deletedAt) {
    return { matchedCount: 0, notifiedUserIds: [] };
  }

  const tsNow = now();
  const [ownerSnap, tenantsSnap] = await Promise.all([
    db.collection('users').doc(String(room.ownerId)).get(),
    db.collection('users').where('role', '==', 'TENANT').get()
  ]);
  const owner = ownerSnap.exists ? ownerSnap.data() : null;
  const notifiedUserIds = [];

  for (const tenantDoc of tenantsSnap.docs) {
    const tenant = tenantDoc.data();
    if (!tenant || tenant.id === room.ownerId) continue;

    let alertSettings;
    try {
      alertSettings = normalizeAlertSettings(tenant.alertSettings);
    } catch {
      alertSettings = normalizeAlertSettings({});
    }
    if (!alertSettings.enabled) continue;

    const tenantRef = db.collection('users').doc(String(tenant.id));
    const [historySnap, dailyCount, learnedPref] = await Promise.all([
      tenantRef.collection('matchedHistory').doc(String(room.id)).get(),
      getUserDailyMatchCount(db, tenant.id, tsNow),
      getUserLearnedPreferences(db, tenant.id)
    ]);

    if (historySnap.exists) continue;
    if (dailyCount >= DAILY_MATCH_LIMIT) continue;
    if ((learnedPref?.sampleCount || 0) === 0 && !hasExplicitFilters(alertSettings)) continue;

    const match = computeMatchScore(learnedPref, room, alertSettings, { triggerReason, owner });
    if (match.matchScore < alertSettings.minMatchScore) continue;

    await persistRoomMatchNotification({
      db,
      admin,
      tenant: { ...tenant, alertSettings },
      owner,
      room,
      match,
      triggerReason,
      now,
      numberId
    });
    notifiedUserIds.push(tenant.id);
  }

  return {
    matchedCount: notifiedUserIds.length,
    notifiedUserIds
  };
}

/**
 * Quét chủ động các phòng AVAILABLE hiện có cho 1 người dùng (phục vụ nút "Quét phòng ngay").
 */
async function scanMatchesForUser(user, { db, admin, now, numberId }) {
  if (!user) return { scannedCount: 0, createdCount: 0, notifications: [] };
  const alertSettings = normalizeAlertSettings(user.alertSettings);
  if (!alertSettings.enabled) {
    return { scannedCount: 0, createdCount: 0, notifications: [] };
  }

  const tsNow = now();
  const userRef = db.collection('users').doc(String(user.id));
  const [roomsSnap, historySnap, dailyCount, learnedPref] = await Promise.all([
    db.collection('rooms').where('status', '==', 'AVAILABLE').get(),
    userRef.collection('matchedHistory').get(),
    getUserDailyMatchCount(db, user.id, tsNow),
    getUserLearnedPreferences(db, user.id)
  ]);

  const matchedRoomIds = new Set(historySnap.docs.map((doc) => String(doc.id)));
  const remainingDaily = Math.max(0, DAILY_MATCH_LIMIT - dailyCount);
  const maxToCreate = Math.min(3, remainingDaily);

  const candidates = roomsSnap.docs
    .map((doc) => doc.data())
    .filter((room) => !room.deletedAt && room.ownerId !== user.id && !matchedRoomIds.has(String(room.id)));

  if (maxToCreate === 0 || ((learnedPref?.sampleCount || 0) === 0 && !hasExplicitFilters(alertSettings))) {
    return { scannedCount: candidates.length, createdCount: 0, notifications: [] };
  }

  const scored = candidates
    .map((room) => ({
      room,
      match: computeMatchScore(learnedPref, room, alertSettings, { triggerReason: 'SCAN' })
    }))
    .filter((item) => item.match.matchScore >= alertSettings.minMatchScore)
    .sort((a, b) => b.match.matchScore - a.match.matchScore)
    .slice(0, maxToCreate);

  const notifications = [];
  for (const item of scored) {
    const ownerSnap = await db.collection('users').doc(String(item.room.ownerId)).get();
    const owner = ownerSnap.exists ? ownerSnap.data() : null;
    const notif = await persistRoomMatchNotification({
      db,
      admin,
      tenant: { ...user, alertSettings },
      owner,
      room: item.room,
      match: item.match,
      triggerReason: 'SCAN',
      now,
      numberId
    });
    notifications.push(notif);
  }

  return {
    scannedCount: candidates.length,
    createdCount: notifications.length,
    notifications
  };
}

module.exports = {
  recordBehavior,
  getUserLearnedPreferences,
  getUserDailyMatchCount,
  notifyMatchingTenants,
  scanMatchesForUser
};

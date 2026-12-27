// Các API mới: đánh giá phòng/chủ trọ, lượt xem, đề xuất cho bạn và tiện ích xung quanh.
const { NEARBY_CATEGORIES } = require('./constants');
const rating = require('./rating');
const { buildPreferences, rankRooms, BEHAVIOR_WEIGHTS } = require('./recommendation');
const { fetchNearby, hasCoordinates, haversineMeters, buildManualNearby } = require('./nearby');

const randomId = () => Date.now() + Math.floor(Math.random() * 1000);

/** Ghi một hành vi ngầm của người dùng (không bao giờ làm hỏng request chính). */
async function recordBehavior(db, userId, behavior) {
  try {
    const id = randomId();
    await db.collection('users').doc(String(userId)).collection('behaviors').doc(String(id)).set({
      id,
      type: behavior.type,
      weight: BEHAVIOR_WEIGHTS[behavior.type],
      roomId: behavior.roomId ?? null,
      district: behavior.district ?? null,
      minPrice: behavior.minPrice ?? null,
      maxPrice: behavior.maxPrice ?? null,
      amenityIds: behavior.amenityIds || [],
      createdAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Ghi hành vi thất bại:', error.message);
  }
}

/** Hành vi gắn với một phòng cụ thể (xem, lưu, gửi yêu cầu). */
function behaviorFromRoom(type, room) {
  return { type, roomId: room.id, district: room.district || null, minPrice: room.price, maxPrice: room.price, amenityIds: room.amenityIds || [] };
}

/** Tìm tiện ích xung quanh và lưu vào bản ghi phòng. Ném lỗi nếu dịch vụ OSM không phản hồi. */
async function refreshRoomNearby(db, roomId, latitude, longitude, options = {}) {
  const nearby = await fetchNearby({ latitude, longitude, ...options });
  await db.collection('rooms').doc(String(roomId)).update({ nearby, nearbyUpdatedAt: nearby.updatedAt });
  return nearby;
}

/** Sau khi đăng/sửa phòng: cập nhật tiện ích xung quanh ở chế độ nền, không làm chậm phản hồi. */
function syncNearbyInBackground({ db, admin }, before, after) {
  const latitude = after.latitude !== undefined ? after.latitude : before?.latitude;
  const longitude = after.longitude !== undefined ? after.longitude : before?.longitude;
  const roomId = before?.id ?? after.id;
  if (latitude === null || longitude === null) {
    db.collection('rooms').doc(String(roomId)).update({ nearby: admin.firestore.FieldValue.delete(), nearbyUpdatedAt: null }).catch(() => {});
    return;
  }
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return;
  const moved = !hasCoordinates(before) || haversineMeters(before.latitude, before.longitude, latitude, longitude) > 30;
  if (before?.nearby && !moved) return;
  // Dịch vụ OSM hay quá tải: nếu lỗi thì thử lại sau 1 phút, tối đa 2 lần nữa.
  const attempt = (retriesLeft) => refreshRoomNearby(db, roomId, latitude, longitude).catch((error) => {
    console.error('Cập nhật tiện ích xung quanh thất bại:', error.message);
    if (retriesLeft > 0) setTimeout(() => attempt(retriesLeft - 1), 60000).unref?.();
  });
  attempt(2);
}

function reviewDto(review) {
  return {
    id: review.id,
    roomId: review.roomId,
    roomTitle: review.roomTitle || null,
    reviewerId: review.reviewerId,
    reviewerName: review.reviewerName || 'Người thuê',
    reviewerAvatarUrl: review.reviewerAvatarUrl || null,
    roomRating: review.roomRating,
    landlordRating: review.landlordRating,
    comment: review.comment || null,
    roomTags: review.roomTags || [],
    landlordTags: review.landlordTags || [],
    images: review.images || [],
    isVerifiedVisit: Boolean(review.isVerifiedVisit),
    createdAt: review.createdAt
  };
}

const byNewest = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));

/** Các API công khai (đăng ký TRƯỚC `/api/rooms/:id` và TRƯỚC middleware đăng nhập). */
function registerPublicRoutes(app, deps) {
  const { db, ok, fail, optionalViewer, getUser, roomById, roomDto, loadUsersMap } = deps;

  app.get('/api/review-tags', (_, res) => ok(res, '', { room: rating.ROOM_TAGS, landlord: rating.LANDLORD_TAGS }));
  app.get('/api/nearby-categories', (_, res) => ok(res, '', NEARBY_CATEGORIES));

  // Đề xuất cho bạn: có hồ sơ hành vi thì cá nhân hóa, chưa có thì xếp theo độ nổi bật.
  app.get('/api/rooms/recommended', async (req, res) => {
    try {
      const viewer = optionalViewer(req);
      const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 12));
      const rooms = (await db.collection('rooms').where('status', '==', 'AVAILABLE').get()).docs
        .map((doc) => doc.data())
        .filter((room) => !room.deletedAt && (!viewer || room.ownerId !== viewer.id));
      const ownerCache = await loadUsersMap(rooms.map((room) => room.ownerId));
      const behaviors = viewer
        ? (await db.collection('users').doc(String(viewer.id)).collection('behaviors').orderBy('createdAt', 'desc').limit(30).get()).docs.map((doc) => doc.data())
        : [];
      const ranked = rankRooms(rooms, buildPreferences(behaviors), { landlordOf: (room) => ownerCache.get(String(room.ownerId)) }).slice(0, limit);
      const data = await Promise.all(ranked.map(async (item) => ({
        ...(await roomDto(item.room, viewer?.id ?? null, ownerCache)),
        matchScore: item.score,
        matchReasons: item.reasons,
        personalized: item.personalized
      })));
      return ok(res, '', data);
    } catch (error) { return fail(res, error.message, 500); }
  });

  app.get('/api/rooms/:id/reviews', async (req, res) => {
    try {
      const room = await roomById(req.params.id);
      if (!room) return fail(res, 'Không tìm thấy phòng.', 404);
      const viewer = optionalViewer(req);
      const all = (await db.collection('reviews').where('roomId', '==', room.id).get()).docs.map((doc) => doc.data()).sort(byNewest);
      const reviews = rating.filterReviews(all, { star: String(req.query.star || ''), hasImages: req.query.hasImages === 'true' });

      let eligibility = { canReview: false, reason: 'Hãy đăng nhập để đánh giá phòng.' };
      let hasReviewed = false;
      if (viewer) {
        hasReviewed = all.some((review) => review.reviewerId === viewer.id);
        const accepted = room.ownerId === viewer.id || hasReviewed
          ? false
          : !(await db.collection('rentalRequests').where('roomId', '==', room.id).where('tenantId', '==', viewer.id).where('status', '==', 'ACCEPTED').get()).empty;
        eligibility = rating.reviewEligibility({ isOwner: room.ownerId === viewer.id, hasReviewed, hasAcceptedRequest: accepted });
      }
      return ok(res, '', {
        summary: rating.summarize(rating.statsFromDoc(room, 'rating')),
        canReview: eligibility.canReview,
        reviewBlockReason: eligibility.reason,
        hasReviewed,
        reviews: reviews.map(reviewDto)
      });
    } catch (error) { return fail(res, error.message, 500); }
  });

  app.get('/api/users/:id/reviews', async (req, res) => {
    try {
      const user = await getUser(req.params.id);
      if (!user) return fail(res, 'Không tìm thấy người dùng.', 404);
      const reviews = (await db.collection('reviews').where('landlordId', '==', user.id).get()).docs.map((doc) => doc.data()).sort(byNewest);
      return ok(res, '', {
        summary: rating.summarize(rating.statsFromDoc(user, 'landlordRating')),
        reviews: reviews.map(reviewDto)
      });
    } catch (error) { return fail(res, error.message, 500); }
  });
}

/** Các API cần đăng nhập (đăng ký SAU middleware đăng nhập). */
function registerPrivateRoutes(app, deps) {
  const { db, admin, ok, fail, getUser, roomById, requireRole } = deps;

  // Đếm lượt xem: một tài khoản xem lại cùng phòng trong 30 phút chỉ tính một lượt.
  app.post('/api/rooms/:id/view', async (req, res) => {
    try {
      const room = await roomById(req.params.id);
      if (!room) return fail(res, 'Không tìm thấy phòng.', 404);
      const current = room.viewCount || 0;
      if (room.ownerId === req.user.id) return ok(res, '', { counted: false, viewCount: current });
      const viewRef = db.collection('roomViews').doc(`${room.id}_${req.user.id}`);
      const snap = await viewRef.get();
      if (!rating.shouldCountView(snap.exists ? snap.data().lastViewedAt : null)) return ok(res, '', { counted: false, viewCount: current });
      await viewRef.set({ roomId: room.id, userId: req.user.id, lastViewedAt: new Date().toISOString() });
      await db.collection('rooms').doc(String(room.id)).update({ viewCount: admin.firestore.FieldValue.increment(1) });
      recordBehavior(db, req.user.id, behaviorFromRoom('VIEW', room));
      return ok(res, '', { counted: true, viewCount: current + 1 });
    } catch (error) { return fail(res, error.message, 500); }
  });

  // Gửi đánh giá hai lớp. Mỗi người một đánh giá cho mỗi phòng; thống kê cập nhật trong một transaction.
  app.post('/api/rooms/:id/reviews', async (req, res) => {
    try {
      const room = await roomById(req.params.id);
      if (!room) return fail(res, 'Không tìm thấy phòng.', 404);
      if (room.ownerId === req.user.id) return fail(res, 'Chủ trọ không thể đánh giá phòng của mình.', 403);
      const parsed = rating.validateReviewInput(req.body);
      if (parsed.error) return fail(res, parsed.error);
      const accepted = !(await db.collection('rentalRequests').where('roomId', '==', room.id).where('tenantId', '==', req.user.id).where('status', '==', 'ACCEPTED').get()).empty;
      const eligibility = rating.reviewEligibility({ isOwner: false, hasReviewed: false, hasAcceptedRequest: accepted });
      if (!eligibility.canReview) return fail(res, eligibility.reason, 403);

      const reviewer = await getUser(req.user.id);
      const value = parsed.value;
      const reviewRef = db.collection('reviews').doc(`${room.id}_${req.user.id}`);
      const roomRef = db.collection('rooms').doc(String(room.id));
      const ownerRef = db.collection('users').doc(String(room.ownerId));
      const id = randomId();
      let summary;
      await db.runTransaction(async (tx) => {
        const [reviewSnap, roomSnap, ownerSnap] = await Promise.all([tx.get(reviewRef), tx.get(roomRef), tx.get(ownerRef)]);
        if (reviewSnap.exists) throw Object.assign(new Error('Bạn đã đánh giá phòng này rồi.'), { status: 409 });
        const roomStats = rating.applyRating(rating.statsFromDoc(roomSnap.data(), 'rating'), value.roomRating);
        const ownerStats = rating.applyRating(rating.statsFromDoc(ownerSnap.data(), 'landlordRating'), value.landlordRating);
        summary = rating.summarize(roomStats);
        tx.set(reviewRef, {
          id, roomId: room.id, roomTitle: room.title, landlordId: room.ownerId,
          reviewerId: req.user.id, reviewerName: reviewer?.fullName || 'Người thuê', reviewerAvatarUrl: reviewer?.avatarUrl || null,
          ...value, isVerifiedVisit: true, createdAt: new Date().toISOString()
        });
        tx.update(roomRef, { ...rating.statsToFields(roomStats, 'rating'), bayesianScore: summary.bayesian });
        tx.update(ownerRef, rating.statsToFields(ownerStats, 'landlordRating'));
      });
      return ok(res, 'Cảm ơn bạn đã đánh giá.', { id, summary }, 201);
    } catch (error) { return fail(res, error.message, error.status || 500); }
  });

  // Chủ trọ tự khai báo tiện ích gần phòng (dự phòng khi OpenStreetMap không dùng được).
  app.put('/api/rooms/:id/nearby', async (req, res) => {
    try {
      const room = await roomById(req.params.id);
      if (!room) return fail(res, 'Không tìm thấy phòng.', 404);
      if (req.user.role !== 'ADMIN' && room.ownerId !== req.user.id) return fail(res, 'Không có quyền thực hiện với phòng này.', 403);
      const built = buildManualNearby(req.body);
      if (built.error) return fail(res, built.error);
      await db.collection('rooms').doc(String(room.id)).update({ nearby: built.value, nearbyUpdatedAt: built.value.updatedAt });
      return ok(res, 'Đã lưu tiện ích xung quanh do bạn khai báo.', built.value);
    } catch (error) { return fail(res, error.message, 500); }
  });

  // Chủ trọ bấm "Tìm lại tiện ích xung quanh" (hoặc dùng khi thử nghiệm). Trả lỗi 502 nếu dịch vụ OSM không phản hồi.
  app.post('/api/rooms/:id/nearby/refresh', async (req, res) => {
    try {
      const room = await roomById(req.params.id);
      if (!room) return fail(res, 'Không tìm thấy phòng.', 404);
      if (req.user.role !== 'ADMIN' && room.ownerId !== req.user.id) return fail(res, 'Không có quyền thực hiện với phòng này.', 403);
      if (!hasCoordinates(room)) return fail(res, 'Phòng chưa có vị trí trên bản đồ. Hãy chọn vị trí trước.');
      try {
        return ok(res, 'Đã cập nhật tiện ích xung quanh.', await refreshRoomNearby(db, room.id, room.latitude, room.longitude));
      } catch (error) {
        console.error('Overpass lỗi:', error.message);
        return fail(res, 'Chưa lấy được dữ liệu tiện ích xung quanh. Vui lòng thử lại sau.', 502);
      }
    } catch (error) { return fail(res, error.message, 500); }
  });
}

module.exports = { registerPublicRoutes, registerPrivateRoutes, recordBehavior, behaviorFromRoom, refreshRoomNearby, syncNearbyInBackground };

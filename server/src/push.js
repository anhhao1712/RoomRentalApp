// Đẩy thông báo FCM (data message) tới thiết bị của một người dùng.
const INVALID_TOKEN = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'];

async function sendPush({ db, admin }, userId, data) {
  try {
    const ref = db.collection('users').doc(String(userId));
    const snap = await ref.get();
    const token = snap.exists ? snap.data().alertSettings?.fcmToken : null;
    if (!token) return false;
    const payload = Object.fromEntries(
      Object.entries({ ...data, recipientId: userId }).map(([key, value]) => [key, String(value ?? '')])
    );
    try {
      await admin.messaging().send({ token, data: payload, android: { priority: 'high' } });
    } catch (error) {
      if (INVALID_TOKEN.includes(error.code)) await ref.update({ 'alertSettings.fcmToken': null });
      throw error;
    }
    return true;
  } catch (error) {
    console.error(`Gửi push cho user ${userId} thất bại:`, error.message);
    return false;
  }
}

// Một thiết bị chỉ thuộc về tài khoản đăng nhập gần nhất.
async function releaseToken(db, token, ownerId) {
  const snap = await db.collection('users').where('alertSettings.fcmToken', '==', token).get();
  await Promise.all(snap.docs
    .filter((doc) => doc.id !== String(ownerId))
    .map((doc) => doc.ref.update({ 'alertSettings.fcmToken': null })));
}

module.exports = { sendPush, releaseToken };

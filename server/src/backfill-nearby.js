// Tính tiện ích xung quanh cho các phòng ĐÃ CÓ tọa độ mà chưa có dữ liệu (ví dụ dữ liệu mẫu).
// Chạy: npm run backfill:nearby   (mỗi phòng cách nhau vài giây để tôn trọng giới hạn của Overpass)
require('dotenv').config();
const { db } = require('./firebase');
const { refreshRoomNearby } = require('./features');
const { hasCoordinates } = require('./nearby');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const rooms = (await db.collection('rooms').get()).docs.map((doc) => doc.data()).filter((room) => !room.deletedAt && hasCoordinates(room) && !room.nearby);
  console.log(`Có ${rooms.length} phòng cần cập nhật.`);
  let failures = 0;
  for (const room of rooms) {
    try {
      const nearby = await refreshRoomNearby(db, room.id, room.latitude, room.longitude);
      const summary = Object.entries(nearby.categories).map(([id, item]) => `${id}:${item.count}`).join(' ');
      failures = 0;
      console.log(`✓ Phòng ${room.id} (${room.title}) -> ${summary}`);
    } catch (error) {
      failures += 1;
      console.error(`✗ Phòng ${room.id}: ${error.message}`);
      if (failures >= 2) {
        console.error('Thất bại liên tiếp 2 phòng nên dừng sớm. Hãy chạy: npm run check:overpass để xem máy chủ nào dùng được.');
        process.exit(1);
      }
    }
    await sleep(3000);
  }
  process.exit(0);
})();

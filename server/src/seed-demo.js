// Đặt file này vào: server/src/seed-demo.js
// Chạy (từ thư mục server):  node src/seed-demo.js
// Thêm 20 phòng mẫu (id 101-120) cho chủ trọ chutro_demo (id 2). Chạy lại nhiều lần vẫn an toàn (ghi đè cùng id).
require('dotenv').config();
const { db } = require('./firebase');

const IMGS = [
  'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?auto=format&fit=crop&w=900&q=80',
  'https://images.unsplash.com/photo-1560185007-cde436f6a4d0?auto=format&fit=crop&w=900&q=80',
  'https://images.unsplash.com/photo-1502672023488-70e25813eb80?auto=format&fit=crop&w=900&q=80'
];
// amenityIds: 1 Wi-Fi, 2 Máy lạnh, 3 Gác lửng, 4 Bãi xe, 5 Camera, 6 Máy giặt
// [tiêu đề, địa chỉ, phường, quận (phải khớp constants.js), giá, diện tích, tối đa, tiện ích, vĩ độ, kinh độ, trạng thái]
const DATA = [
  ['Phòng trọ sinh viên gần ĐH Công nghệ Thông tin', '12 Đường Hàn Thuyên', 'Linh Trung', 'TP. Thủ Đức', 2500000, 18, 2, [1, 4], 10.8702, 106.8030, 'AVAILABLE'],
  ['Phòng có gác, ban công thoáng', '45 Võ Văn Ngân', 'Bình Thọ', 'TP. Thủ Đức', 3200000, 24, 2, [1, 3, 4], 10.8508, 106.7585, 'AVAILABLE'],
  ['Studio full nội thất Thảo Điền', '8 Xuân Thủy', 'Thảo Điền', 'TP. Thủ Đức', 5500000, 30, 2, [1, 2, 5, 6], 10.8036, 106.7370, 'AVAILABLE'],
  ['Phòng trọ giá rẻ gần chợ Bình Thạnh', '67 Bạch Đằng', 'Phường 15', 'Bình Thạnh', 2800000, 20, 2, [1, 4], 10.8029, 106.7108, 'AVAILABLE'],
  ['Căn hộ mini có máy giặt riêng', '210 Điện Biên Phủ', 'Phường 17', 'Bình Thạnh', 6200000, 38, 3, [1, 2, 5, 6], 10.7990, 106.7117, 'AVAILABLE'],
  ['Phòng mới xây, giờ giấc tự do', '33 Phan Văn Trị', 'Phường 5', 'Gò Vấp', 3000000, 22, 2, [1, 4, 5], 10.8272, 106.6869, 'AVAILABLE'],
  ['Phòng gác lửng gần ĐH Công nghiệp', '99 Nguyễn Văn Bảo', 'Phường 4', 'Gò Vấp', 3500000, 26, 3, [1, 2, 3], 10.8222, 106.6860, 'AVAILABLE'],
  ['Phòng trọ yên tĩnh, an ninh tốt', '15 Phan Xích Long', 'Phường 2', 'Phú Nhuận', 4500000, 25, 2, [1, 2, 5], 10.7992, 106.6836, 'AVAILABLE'],
  ['Căn hộ dịch vụ gần sân bay', '56 Cộng Hòa', 'Phường 12', 'Tân Bình', 5800000, 32, 2, [1, 2, 4, 6], 10.8010, 106.6492, 'AVAILABLE'],
  ['Phòng trọ gần ĐH Bách Khoa', '27 Lý Thường Kiệt', 'Phường 7', 'Quận 10', 4000000, 22, 2, [1, 4], 10.7726, 106.6600, 'AVAILABLE'],
  ['Phòng đầy đủ tiện nghi trung tâm Quận 1', '5 Nguyễn Thị Minh Khai', 'Bến Nghé', 'Quận 1', 8500000, 28, 2, [1, 2, 5, 6], 10.7860, 106.7000, 'AVAILABLE'],
  ['Phòng trọ Quận 3 gần Hồ Con Rùa', '18 Võ Văn Tần', 'Phường 6', 'Quận 3', 7000000, 26, 2, [1, 2, 5], 10.7765, 106.6903, 'RESERVED'],
  ['Phòng trọ gần Lotte Mart Quận 7', '120 Huỳnh Tấn Phát', 'Tân Thuận Đông', 'Quận 7', 4800000, 24, 2, [1, 2, 4], 10.7510, 106.7322, 'AVAILABLE'],
  ['Phòng có gác, gần cầu Phú Mỹ', '41 Nguyễn Thị Thập', 'Tân Phong', 'Quận 7', 3800000, 25, 3, [1, 3, 4], 10.7406, 106.7208, 'AVAILABLE'],
  ['Phòng trọ gần ĐH Tôn Đức Thắng', '73 Lê Văn Lương', 'Tân Hưng', 'Quận 7', 3600000, 21, 2, [1, 4, 5], 10.7378, 106.7003, 'AVAILABLE'],
  ['Phòng trọ Quận 12 giá sinh viên', '9 Tô Ký', 'Tân Chánh Hiệp', 'Quận 12', 2200000, 18, 2, [1, 4], 10.8620, 106.6130, 'AVAILABLE'],
  ['Phòng rộng Bình Tân, có chỗ nấu ăn', '88 Tên Lửa', 'Bình Trị Đông B', 'Bình Tân', 2600000, 22, 3, [1, 4, 6], 10.7500, 106.6120, 'AVAILABLE'],
  ['Căn hộ mini Dĩ An gần KTX ĐHQG', '14 Đường Tân Lập', 'Đông Hòa', 'TP. Dĩ An', 2400000, 20, 2, [1, 4], 10.8950, 106.7810, 'AVAILABLE'],
  ['Phòng trọ Thủ Dầu Một gần Becamex', '60 Đại lộ Bình Dương', 'Phú Hòa', 'TP. Thủ Dầu Một', 2000000, 18, 2, [1, 4], 10.9800, 106.6600, 'RENTED'],
  ['Phòng trọ Biên Hòa gần KCN', '25 Phạm Văn Thuận', 'Tân Mai', 'TP. Biên Hòa', 1800000, 20, 2, [1, 4], 10.9500, 106.8200, 'AVAILABLE']
];

async function main() {
  const base = Date.now();
  const batch = db.batch();
  DATA.forEach((d, i) => {
    const [title, address, ward, district, price, area, maxTenants, amenityIds, latitude, longitude, status] = d;
    const id = 101 + i;
    const city = ['TP. Dĩ An', 'TP. Thủ Dầu Một'].includes(district) ? 'Bình Dương' : district === 'TP. Biên Hòa' ? 'Đồng Nai' : 'TP. Hồ Chí Minh';
    const stamp = new Date(base - i * 3600 * 1000).toISOString(); // mỗi phòng cách nhau 1 giờ để sắp xếp "mới nhất"
    batch.set(db.collection('rooms').doc(String(id)), {
      id, ownerId: 2, title, description: 'Phòng sạch sẽ, thoáng mát, chủ nhà thân thiện. Liên hệ để xem phòng trực tiếp.',
      address, ward, district, city, price, area, maxTenants, deposit: price,
      electricityPrice: 3500, waterPrice: 15000, internetFee: amenityIds.includes(1) ? 100000 : 0,
      status, images: [IMGS[i % IMGS.length]], amenityIds, latitude, longitude,
      createdAt: stamp, updatedAt: stamp, deletedAt: null
    }, { merge: true });
  });
  await batch.commit();
  console.log('Đã thêm ' + DATA.length + ' phòng mẫu (id 101-120).');
}
main().catch((e) => { console.error(e); process.exit(1); });

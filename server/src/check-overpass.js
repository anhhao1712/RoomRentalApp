// Kiểm tra từng máy chủ Overpass có dùng được từ mạng của bạn không.
// Chạy: npm run check:overpass
const { overpassEndpoints, fetchNearby, describeOverpassError } = require('./nearby');

const USER_AGENT = 'ThueTro-StudentProject/1.0';
const SAMPLE = { latitude: 10.87, longitude: 106.803 }; // khu vực Thủ Đức, chỉ để thử

async function probe(label, task) {
  const started = Date.now();
  try {
    const result = await task();
    console.log(`  ✓ ${label} (${Date.now() - started} ms) ${result || ''}`);
  } catch (error) {
    console.log(`  ✗ ${label} (${Date.now() - started} ms): ${error.message}`);
  }
}

(async () => {
  for (const endpoint of overpassEndpoints()) {
    console.log(`\n== ${endpoint}`);
    const base = endpoint.replace(/interpreter\/?$/, '');

    await probe('trạng thái máy chủ', async () => {
      const response = await fetch(`${base}status`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
      const text = (await response.text()).trim();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${describeOverpassError(text)}`);
      return `HTTP ${response.status} | ${text.split('\n').filter((line) => /slot|rate/i.test(line)).slice(0, 2).join(' | ')}`;
    });

    await probe('truy vấn nhỏ', async () => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
        body: `data=${encodeURIComponent('[out:json][timeout:10];node(1);out;')}`,
        signal: AbortSignal.timeout(20000)
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${describeOverpassError(text)}`);
      JSON.parse(text);
      return `HTTP ${response.status}, JSON hợp lệ`;
    });

    await probe('truy vấn tiện ích thật', async () => {
      const data = await fetchNearby({ ...SAMPLE, endpoint, logger: () => {} });
      const counts = Object.entries(data.categories).map(([id, item]) => `${id}:${item.count}`).join(' ');
      return counts;
    });
  }
  console.log('\nXong. Máy chủ nào có dấu ✓ ở dòng "truy vấn tiện ích thật" là dùng được.');
})();

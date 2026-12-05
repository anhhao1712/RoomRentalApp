const DHASH_REGEX = /^[0-9a-f]{16}$/i;
const DEFAULT_MAX_HAMMING_DISTANCE = 5;

function normalizeDHash(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return DHASH_REGEX.test(trimmed) ? trimmed : null;
}

function isValidDHash(value) {
  return normalizeDHash(value) !== null;
}

/**
 * Tính khoảng cách Hamming (0..64) giữa hai chuỗi dHash 64-bit dạng 16 ký tự hex.
 */
function hammingDistance(hashA, hashB) {
  const a = normalizeDHash(hashA);
  const b = normalizeDHash(hashB);
  if (!a || !b) return 64;
  let xor = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    count += 1;
  }
  return count;
}

function similarityPercent(distance) {
  const clamped = Math.max(0, Math.min(64, Number(distance) || 0));
  return Math.round(((64 - clamped) / 64) * 100);
}

/**
 * Tìm ảnh trùng lặp gần đúng nhất trong danh sách hash đã lưu.
 */
function findDuplicateImageHash(candidateHash, records, options = {}) {
  const normalized = normalizeDHash(candidateHash);
  if (!normalized || !Array.isArray(records) || records.length === 0) {
    return { duplicate: false };
  }
  const maxDistance = Number.isFinite(options.maxDistance) ? options.maxDistance : DEFAULT_MAX_HAMMING_DISTANCE;
  const ignoreRoomId = options.ignoreRoomId != null ? Number(options.ignoreRoomId) : null;
  const currentOwnerId = options.currentOwnerId != null ? Number(options.currentOwnerId) : null;

  let best = null;
  for (const record of records) {
    if (!record || record.deletedAt) continue;
    if (ignoreRoomId != null && record.roomId != null && Number(record.roomId) === ignoreRoomId) continue;
    const targetHash = normalizeDHash(record.hash);
    if (!targetHash) continue;
    const distance = hammingDistance(normalized, targetHash);
    if (distance <= maxDistance && (!best || distance < best.distance)) {
      best = {
        duplicate: true,
        distance,
        similarity: similarityPercent(distance),
        hash: targetHash,
        url: record.url || null,
        roomId: record.roomId != null ? Number(record.roomId) : null,
        roomTitle: record.roomTitle || null,
        ownerId: record.ownerId != null ? Number(record.ownerId) : null,
        isSameOwner: currentOwnerId != null && record.ownerId != null
          ? Number(record.ownerId) === currentOwnerId
          : false
      };
    }
  }
  return best || { duplicate: false };
}

module.exports = {
  DEFAULT_MAX_HAMMING_DISTANCE,
  normalizeDHash,
  isValidDHash,
  hammingDistance,
  similarityPercent,
  findDuplicateImageHash
};

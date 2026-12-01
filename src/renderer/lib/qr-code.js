// ISO/IEC 18004 byte-mode QR Code encoder (error correction level L).

const ECC_PER_BLOCK = [
  7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28,
  28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
];
const BLOCKS = [
  1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8,
  8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
];
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function rawModules(version) {
  const base = (16 * version + 128) * version + 64;
  if (version < 2) return base;
  const count = Math.floor(version / 7) + 2;
  return base - ((25 * count - 10) * count - 55) - (version >= 7 ? 36 : 0);
}

function dataCapacity(version) {
  return Math.floor(rawModules(version) / 8) - ECC_PER_BLOCK[version - 1] * BLOCKS[version - 1];
}

function bch(data, degree, generator) {
  let remainder = data;
  for (let i = 0; i < degree; i++) {
    remainder = (remainder << 1) ^ ((remainder >>> (degree - 1)) * generator);
  }
  return (data << degree) | remainder;
}

function multiplyGf(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function drawFormat(mask, size, set) {
  const bits = bch((1 << 3) | mask, 10, 0x537) ^ 0x5412;
  const bit = (i) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
}

function linePenalty(line) {
  const size = line.length;
  const history = [0, 0, 0, 0, 0, 0, 0];
  const push = (length) => {
    history.pop();
    history.unshift(history[0] === 0 ? length + size : length);
  };
  const finders = () => {
    const n = history[1];
    const core = n > 0 && history[2] === n && history[3] === n * 3 && history[4] === n && history[5] === n;
    return (
      (core && history[0] >= n * 4 && history[6] >= n ? 1 : 0)
      + (core && history[6] >= n * 4 && history[0] >= n ? 1 : 0)
    );
  };
  let result = 0;
  let color = false;
  let run = 0;
  for (const dark of line) {
    if (dark === color) {
      run++;
      if (run === 5) result += 3;
      if (run > 5) result++;
      continue;
    }
    push(run);
    if (!color) result += finders() * 40;
    color = dark;
    run = 1;
  }
  if (color) {
    push(run);
    run = 0;
  }
  push(run + size);
  return result + finders() * 40;
}

export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let version = null;
  for (let v = 1; v <= 40; v++) {
    if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= dataCapacity(v) * 8) {
      version = v;
      break;
    }
  }
  if (version === null) {
    throw new RangeError(`Text is too long for a QR Code: ${bytes.length} bytes`);
  }

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));
  const setFixed = (x, y, dark) => {
    modules[y][x] = dark;
    reserved[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) {
          setFixed(x, y, distance !== 2 && distance !== 4);
        }
      }
    }
  }

  if (version > 1) {
    const count = Math.floor(version / 7) + 2;
    const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const positions = [6, ...Array.from({ length: count - 1 }, (_, i) => size - 7 - (count - 2 - i) * step)];
    const last = positions.length - 1;
    positions.forEach((cx, i) => {
      positions.forEach((cy, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            setFixed(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      });
    });
  }

  drawFormat(0, size, setFixed);
  if (version >= 7) {
    const bits = bch(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      const dark = ((bits >>> i) & 1) === 1;
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  const capacity = dataCapacity(version);
  const bits = [];
  const appendBits = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  appendBits(0b0100, 4);
  appendBits(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) appendBits(byte, 8);
  appendBits(0, Math.min(4, capacity * 8 - bits.length));
  appendBits(0, (8 - (bits.length % 8)) % 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  for (let i = 0; data.length < capacity; i++) {
    data.push(i % 2 === 0 ? 0xec : 0x11);
  }

  const blockCount = BLOCKS[version - 1];
  const eccCount = ECC_PER_BLOCK[version - 1];
  const rawBytes = Math.floor(rawModules(version) / 8);
  const shortBlocks = blockCount - (rawBytes % blockCount);
  const shortLength = Math.floor(rawBytes / blockCount) - eccCount;

  const divisor = Array(eccCount).fill(0);
  divisor[eccCount - 1] = 1;
  let root = 1;
  for (let i = 0; i < eccCount; i++) {
    for (let j = 0; j < eccCount; j++) {
      divisor[j] = multiplyGf(divisor[j], root);
      if (j + 1 < eccCount) divisor[j] ^= divisor[j + 1];
    }
    root = multiplyGf(root, 2);
  }

  const split = Array.from({ length: blockCount }, (_, i) => {
    const start = i * shortLength + Math.max(0, i - shortBlocks);
    return data.slice(start, start + shortLength + (i < shortBlocks ? 0 : 1));
  });
  const eccBlocks = split.map((block) =>
    block.reduce(
      (remainder, byte) => {
        const factor = byte ^ remainder[0];
        return [...remainder.slice(1), 0].map((value, idx) => value ^ multiplyGf(divisor[idx], factor));
      },
      Array(eccCount).fill(0),
    ),
  );
  const codewords = [];
  for (let i = 0; i < shortLength + 1; i++) {
    for (const row of split) if (i < row.length) codewords.push(row[i]);
  }
  for (let i = 0; i < eccCount; i++) {
    for (const row of eccBlocks) codewords.push(row[i]);
  }

  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical;
        if (reserved[y][x] || bitIndex >= codewords.length * 8) continue;
        modules[y][x] = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
        bitIndex++;
      }
    }
  }

  let best = null;
  let bestScore = Infinity;
  for (let index = 0; index < MASKS.length; index++) {
    const mask = MASKS[index];
    const masked = modules.map((row, y) => row.map((dark, x) => dark !== (!reserved[y][x] && mask(x, y))));
    drawFormat(index, size, (x, y, dark) => {
      masked[y][x] = dark;
    });
    const columns = masked.map((_, x) => masked.map((row) => row[x]));
    const lines = [...masked, ...columns].reduce((sum, line) => sum + linePenalty(line), 0);
    let boxes = 0;
    let darkCount = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (masked[y][x]) darkCount++;
        if (y > 0 && x > 0
          && masked[y][x] === masked[y][x - 1]
          && masked[y][x] === masked[y - 1][x - 1]
          && masked[y][x] === masked[y - 1][x]) {
          boxes++;
        }
      }
    }
    const total = size * size;
    const score = lines + boxes * 3 + (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10;
    if (score < bestScore) {
      bestScore = score;
      best = masked;
    }
  }
  return best;
}

export function encodeQrSvg(text, border = 4) {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length + border * 2;
  const parts = [];
  for (let y = 0; y < matrix.length; y++) {
    for (let x = 0; x < matrix.length; x++) {
      if (matrix[y][x]) parts.push(`M${x + border},${y + border}h1v1h-1z`);
    }
  }
  return { size, path: parts.join('') };
}

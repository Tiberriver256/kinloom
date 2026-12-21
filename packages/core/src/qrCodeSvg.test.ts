import { describe, expect, it } from 'vitest';
import { generateQrCodeMatrix, QR_DEFAULT_QUIET_ZONE_MODULES, renderQrCodeSvg } from './qrCodeSvg.js';

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

/** Evaluates Reed-Solomon syndromes at alpha^0..alpha^(ecCount-1); all must be 0 for a valid codeword. */
function verifyRsBlockSyndromes(dataBlock: Uint8Array, ecBlock: Uint8Array): boolean {
  const full = new Uint8Array(dataBlock.length + ecBlock.length);
  full.set(dataBlock, 0);
  full.set(ecBlock, dataBlock.length);
  for (let i = 0; i < ecBlock.length; i += 1) {
    const root = GF_EXP[i] ?? 1;
    let evalVal = 0;
    for (let j = 0; j < full.length; j += 1) {
      evalVal = gfMul(evalVal, root) ^ (full[j] ?? 0);
    }
    if (evalVal !== 0) return false;
  }
  return true;
}

const VERSION_EC_M_BLOCKS: readonly (readonly [number, number, number, number, number, number])[] = [
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44],
  [404, 30, 1, 50, 4, 51],
];

const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
];

function isMaskFlipped(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

/** Independent decoder that verifies format info, unmasks data modules, checks RS syndromes, and decodes Byte mode UTF-8 payload. */
function decodeQrMatrixForTest(
  modules: Uint8Array,
  size: number
): {
  readonly ecLevelBits: number;
  readonly maskPattern: number;
  readonly decodedText: string;
} {
  const version = (size - 17) / 4;
  // Read primary format info copy (around top-left finder)
  let fmt1 = 0;
  for (let i = 0; i <= 5; i += 1) fmt1 |= (modules[i * size + 8] ?? 0) << i;
  fmt1 |= (modules[7 * size + 8] ?? 0) << 6;
  fmt1 |= (modules[8 * size + 8] ?? 0) << 7;
  fmt1 |= (modules[8 * size + 7] ?? 0) << 8;
  for (let i = 9; i < 15; i += 1) fmt1 |= (modules[8 * size + (14 - i)] ?? 0) << i;

  // Read secondary format info copy (top-right + bottom-left)
  let fmt2 = 0;
  for (let i = 0; i < 8; i += 1) fmt2 |= (modules[8 * size + (size - 1 - i)] ?? 0) << i;
  for (let i = 8; i < 15; i += 1) fmt2 |= (modules[(size - 15 + i) * size + 8] ?? 0) << i;

  expect(fmt1).toBe(fmt2);

  const unmaskedFmt = fmt1 ^ 0x5412;
  const ecLevelBits = (unmaskedFmt >>> 13) & 0b11;
  const maskPattern = (unmaskedFmt >>> 10) & 0b111;

  // Build function mask independently
  const isFn = new Uint8Array(size * size);
  const markFn = (r: number, c: number): void => {
    if (r >= 0 && c >= 0 && r < size && c < size) isFn[r * size + c] = 1;
  };
  for (let r = 0; r <= 8; r += 1) for (let c = 0; c <= 8; c += 1) markFn(r, c);
  for (let r = 0; r <= 8; r += 1) for (let c = size - 8; c < size; c += 1) markFn(r, c);
  for (let r = size - 8; r < size; r += 1) for (let c = 0; c <= 8; c += 1) markFn(r, c);
  for (let i = 8; i < size - 8; i += 1) {
    markFn(6, i);
    markFn(i, 6);
  }
  const centers = ALIGNMENT_CENTERS[version - 1] ?? [];
  for (const cr of centers) {
    for (const cc of centers) {
      if ((cr <= 8 && cc <= 8) || (cr <= 8 && cc >= size - 9) || (cr >= size - 9 && cc <= 8)) continue;
      for (let dr = -2; dr <= 2; dr += 1) for (let dc = -2; dc <= 2; dc += 1) markFn(cr + dr, cc + dc);
    }
  }
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      markFn(b, a);
      markFn(a, b);
    }
  }

  // Extract interleaved codewords
  const spec = VERSION_EC_M_BLOCKS[version - 1]!;
  const [totalCw, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw] = spec;
  const codewords = new Uint8Array(totalCw);
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = right - dc;
        const idx = r * size + c;
        if (isFn[idx]) continue;
        if (bitIdx < totalCw * 8) {
          const rawBit = modules[idx] ?? 0;
          const unmasked = isMaskFlipped(maskPattern, r, c) ? rawBit ^ 1 : rawBit;
          codewords[bitIdx >>> 3] = ((codewords[bitIdx >>> 3] ?? 0) << 1) | unmasked;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // De-interleave data and EC blocks and verify Reed-Solomon syndromes
  const totalBlocks = g1Blocks + g2Blocks;
  const dataBlocks = Array.from(
    { length: totalBlocks },
    (_, i) => new Uint8Array(i < g1Blocks ? g1DataCw : g2DataCw)
  );
  const ecBlocks = Array.from({ length: totalBlocks }, () => new Uint8Array(ecPerBlock));
  let pos = 0;
  const maxDataLen = Math.max(g1DataCw, g2DataCw);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      const blk = dataBlocks[b]!;
      if (col < blk.length) {
        blk[col] = codewords[pos] ?? 0;
        pos += 1;
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      ecBlocks[b]![col] = codewords[pos] ?? 0;
      pos += 1;
    }
  }
  for (let b = 0; b < totalBlocks; b += 1) {
    expect(verifyRsBlockSyndromes(dataBlocks[b]!, ecBlocks[b]!)).toBe(true);
  }

  // Reconstruct sequential data bits and parse Byte mode payload
  const allData = new Uint8Array(g1Blocks * g1DataCw + g2Blocks * g2DataCw);
  let off = 0;
  for (const blk of dataBlocks) {
    allData.set(blk, off);
    off += blk.length;
  }
  let cursor = 0;
  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i += 1) {
      const byte = allData[cursor >>> 3] ?? 0;
      val = (val << 1) | ((byte >>> (7 - (cursor & 7))) & 1);
      cursor += 1;
    }
    return val;
  };
  const mode = readBits(4);
  expect(mode).toBe(0b0100);
  const charCount = readBits(version <= 9 ? 8 : 16);
  const bytes = new Uint8Array(charCount);
  for (let i = 0; i < charCount; i += 1) {
    bytes[i] = readBits(8);
  }
  return {
    ecLevelBits,
    maskPattern,
    decodedText: new TextDecoder().decode(bytes),
  };
}

describe('qrCodeSvg (deterministic zero-dependency ISO/IEC 18004 QR code generator)', () => {
  it('generates deterministic, spec-compliant EC Level M QR matrices and decodes payloads across versions 1–10', () => {
    const testUrls = [
      'https://a.ex', // v1 (12 bytes)
      'https://archive.example.com', // v2 (27 bytes)
      'https://tiberriver256.github.io/kinloom', // v3 (39 bytes)
      'https://archive.example.com/family-chronicle/editions/alder-history-2026', // v5 (72 bytes)
      // v8+ (exercises multi-group interleaving + version info 6x3 blocks)
      `https://archive.example.com/${'genealogy-chronicle-'.repeat(7)}index`,
      // v11 (exercises 16-bit byte-mode character count indicator + multi-group interleaving)
      `https://archive.example.com/${'archival-collection-segment-'.repeat(7)}home`,
    ];

    for (const url of testUrls) {
      const m1 = generateQrCodeMatrix(url);
      const m2 = generateQrCodeMatrix(url);
      expect(m1.version).toBe(m2.version);
      expect(m1.maskPattern).toBe(m2.maskPattern);
      expect(m1.errorCorrectionLevel).toBe('M');
      expect(Array.from(m1.modules)).toEqual(Array.from(m2.modules));

      // Verify dark module at (size - 8, 8)
      expect(m1.modules[(m1.size - 8) * m1.size + 8]).toBe(1);

      // Verify finder pattern borders at top-left, top-right, bottom-left
      for (const [tr, lc] of [
        [0, 0],
        [0, m1.size - 7],
        [m1.size - 7, 0],
      ] as const) {
        for (let i = 0; i < 7; i += 1) {
          expect(m1.modules[tr * m1.size + lc + i]).toBe(1);
          expect(m1.modules[(tr + 6) * m1.size + lc + i]).toBe(1);
          expect(m1.modules[(tr + i) * m1.size + lc]).toBe(1);
          expect(m1.modules[(tr + i) * m1.size + lc + 6]).toBe(1);
        }
        expect(m1.modules[(tr + 3) * m1.size + lc + 3]).toBe(1);
      }

      // Independently decode & verify Reed-Solomon syndromes + exact UTF-8 round-trip
      const decoded = decodeQrMatrixForTest(m1.modules, m1.size);
      expect(decoded.ecLevelBits).toBe(0b00); // Level M
      expect(decoded.maskPattern).toBe(m1.maskPattern);
      expect(decoded.decodedText).toBe(url);
    }
  });

  it('renders deterministic SVG with a 4-module quiet zone and crisp path runs', () => {
    const url = 'https://archive.example.com';
    const svg1 = renderQrCodeSvg(url);
    const svg2 = renderQrCodeSvg(url);
    expect(svg1).toBe(svg2);

    const matrix = generateQrCodeMatrix(url);
    const expectedTotal = matrix.size + QR_DEFAULT_QUIET_ZONE_MODULES * 2;
    expect(svg1).toContain(`viewBox="0 0 ${expectedTotal} ${expectedTotal}"`);
    expect(svg1).toContain(`<rect width="${expectedTotal}" height="${expectedTotal}" fill="#FFFFFF"/>`);
    expect(svg1).toContain('fill="#1B2A4A"');

    // Verify every path segment starts and ends strictly inside the 4-module quiet zone
    const pathMatch = /d="([^"]+)"/.exec(svg1);
    expect(pathMatch).not.toBeNull();
    const segRe = /M(\d+) (\d+)h(\d+)v1h-\d+Z/g;
    let count = 0;
    for (const m of (pathMatch?.[1] ?? '').matchAll(segRe)) {
      const x = Number(m[1]);
      const y = Number(m[2]);
      const w = Number(m[3]);
      expect(x).toBeGreaterThanOrEqual(QR_DEFAULT_QUIET_ZONE_MODULES);
      expect(y).toBeGreaterThanOrEqual(QR_DEFAULT_QUIET_ZONE_MODULES);
      expect(x + w).toBeLessThanOrEqual(expectedTotal - QR_DEFAULT_QUIET_ZONE_MODULES);
      expect(y + 1).toBeLessThanOrEqual(expectedTotal - QR_DEFAULT_QUIET_ZONE_MODULES);
      count += 1;
    }
    expect(count).toBeGreaterThan(20);

    // Custom colors and larger quiet zone
    const customSvg = renderQrCodeSvg(url, {
      darkColor: '#1D2D44',
      lightColor: '#F5F0E6',
      quietZoneModules: 6,
    });
    expect(customSvg).toContain(`viewBox="0 0 ${matrix.size + 12} ${matrix.size + 12}"`);
    expect(customSvg).toContain('fill="#1D2D44"');
    expect(customSvg).toContain('fill="#F5F0E6"');
  });

  it('throws a RangeError when the payload exceeds maximum supported capacity', () => {
    const oversized = `https://archive.example.com/${'a'.repeat(700)}`;
    expect(() => generateQrCodeMatrix(oversized)).toThrow(RangeError);
  });

  it('sanitizes malformed SVG colors and non-finite quiet zone options', () => {
    const svg = renderQrCodeSvg('https://archive.example.com', {
      darkColor: '" onload="alert(1)',
      lightColor: 'url(https://evil.example)',
      quietZoneModules: Number.NaN,
    });
    const matrix = generateQrCodeMatrix('https://archive.example.com');
    const expectedTotal = matrix.size + QR_DEFAULT_QUIET_ZONE_MODULES * 2;
    expect(svg).toContain(`viewBox="0 0 ${expectedTotal} ${expectedTotal}"`);
    expect(svg).toContain('fill="#1B2A4A"');
    expect(svg).toContain('fill="#FFFFFF"');
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('evil.example');
  });
});

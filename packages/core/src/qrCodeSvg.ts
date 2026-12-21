/**
 * Deterministic, zero-dependency ISO/IEC 18004 QR Code encoder & SVG renderer.
 *
 * Supports Byte mode (UTF-8), Error Correction Level M, Versions 1–20
 * (up to 666 UTF-8 bytes), 4-module quiet zone, and optimal mask selection
 * using all four ISO/IEC 18004 penalty rules (N1–N4).
 */

const TEXT_ENCODER = new TextEncoder();

export const QR_DEFAULT_QUIET_ZONE_MODULES = 4;
export const QR_MAX_UTF8_BYTES = 666;
const SAFE_QR_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function sanitizeQrHexColor(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return trimmed && SAFE_QR_HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

/**
 * ISO/IEC 18004 Error Correction Level M parameters for Versions 1–20:
 * [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCw, group2Blocks, group2DataCw]
 */
const VERSION_EC_M_TABLE: readonly (readonly [number, number, number, number, number, number])[] = [
  // v1..v5
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  // v6..v10
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44],
  // v11..v15
  [404, 30, 1, 50, 4, 51],
  [466, 22, 6, 36, 2, 37],
  [532, 22, 8, 37, 1, 38],
  [581, 24, 4, 40, 5, 41],
  [655, 24, 5, 41, 5, 42],
  // v16..v20
  [733, 28, 7, 45, 3, 46],
  [815, 28, 10, 46, 1, 47],
  [901, 26, 9, 43, 4, 44],
  [991, 26, 3, 44, 11, 45],
  [1085, 26, 3, 41, 13, 42],
];

/** ISO/IEC 18004 alignment pattern center coordinates for Versions 1–20. */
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
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

function byteAt(arr: Uint8Array | readonly number[], idx: number): number {
  return Number(arr[idx]);
}

const FALLBACK_VERSION_SPEC: readonly [number, number, number, number, number, number] = [
  26, 10, 1, 16, 0, 0,
];

function getVersionSpec(version: number): readonly [number, number, number, number, number, number] {
  return VERSION_EC_M_TABLE[version - 1] ?? FALLBACK_VERSION_SPEC;
}

/** GF(256) exponent and logarithm lookup tables using primitive polynomial 0x11d. */
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = byteAt(GF_EXP, i - 255);
  }
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : byteAt(GF_EXP, byteAt(GF_LOG, a) + byteAt(GF_LOG, b));
}

function buildRsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = byteAt(GF_EXP, i);
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = byteAt(poly, j);
      next[j] = byteAt(next, j) ^ coeff;
      next[j + 1] = byteAt(next, j + 1) ^ gfMul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = byteAt(data, i) ^ byteAt(rem, 0);
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] = byteAt(rem, j) ^ gfMul(byteAt(gen, j + 1), factor);
      }
    }
  }
  return rem;
}

function selectVersionForBytePayload(byteLength: number): number {
  for (let v = 1; v <= VERSION_EC_M_TABLE.length; v += 1) {
    const spec = getVersionSpec(v);
    const dataCodewords = spec[2] * spec[3] + spec[4] * spec[5];
    const countBits = v <= 9 ? 8 : 16;
    const requiredBits = 4 + countBits + byteLength * 8;
    if (requiredBits <= dataCodewords * 8) {
      return v;
    }
  }
  throw new RangeError(
    `QR code payload exceeds maximum supported capacity (${byteLength} UTF-8 bytes; max 666 bytes at EC level M).`
  );
}

function encodeByteModeDataCodewords(
  payload: Uint8Array,
  version: number,
  dataCodewordCount: number
): Uint8Array {
  const bits: number[] = [];
  const pushBits = (value: number, width: number): void => {
    for (let i = width - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };

  // Mode indicator 0100 (Byte mode)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for v1–v9, 16 bits for v10–v20)
  pushBits(payload.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < payload.length; i += 1) {
    pushBits(byteAt(payload, i), 8);
  }

  const maxBits = dataCodewordCount * 8;
  // Terminator: up to 4 zero bits (brings 4-mod-8 byte-mode stream to byte boundary)
  const terminatorLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }

  const codewords = new Uint8Array(dataCodewordCount);
  const byteCount = bits.length / 8;
  for (let i = 0; i < byteCount; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | byteAt(bits, i * 8 + b);
    }
    codewords[i] = byte;
  }

  // Alternating pad codewords 0xEC, 0x11
  let padIdx = 0;
  for (let i = byteCount; i < dataCodewordCount; i += 1) {
    codewords[i] = padIdx % 2 === 0 ? 0xec : 0x11;
    padIdx += 1;
  }

  return codewords;
}

function buildInterleavedCodewords(dataCodewords: Uint8Array, version: number): Uint8Array {
  const [totalCodewords, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw] = getVersionSpec(version);

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let cursor = 0;

  for (let i = 0; i < g1Blocks; i += 1) {
    const block = dataCodewords.subarray(cursor, cursor + g1DataCw);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, ecPerBlock));
    cursor += g1DataCw;
  }
  for (let i = 0; i < g2Blocks; i += 1) {
    const block = dataCodewords.subarray(cursor, cursor + g2DataCw);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, ecPerBlock));
    cursor += g2DataCw;
  }

  const out = new Uint8Array(totalCodewords);
  let outPos = 0;
  const maxDataLen = Math.max(g1DataCw, g2DataCw);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        out[outPos] = byteAt(block, col);
        outPos += 1;
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (const ec of ecBlocks) {
      out[outPos] = byteAt(ec, col);
      outPos += 1;
    }
  }

  return out;
}

function computeFormatInfoBits(maskPattern: number): number {
  // Error correction level M indicator = 00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionInfoBits(version: number): number {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function isMaskBitFlipped(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function buildFunctionMatrix(version: number): {
  readonly size: number;
  readonly modules: Uint8Array;
  readonly isFunction: Uint8Array;
} {
  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  const setFn = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    const idx = r * size + c;
    modules[idx] = dark ? 1 : 0;
    isFunction[idx] = 1;
  };

  // Finder patterns (7x7) + 1-module white separators
  const drawFinder = (topRow: number, leftCol: number): void => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = topRow + dr;
        const c = leftCol + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onOuterBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (onOuterBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFn(6, i, dark);
    setFn(i, 6, dark);
  }

  // Alignment patterns (5x5)
  const centers = ALIGNMENT_CENTERS[version - 1] ?? [];
  for (const cr of centers) {
    for (const cc of centers) {
      // Skip positions overlapping finder patterns
      const overlapsTopLeft = cr <= 8 && cc <= 8;
      const overlapsTopRight = cr <= 8 && cc >= size - 9;
      const overlapsBottomLeft = cr >= size - 9 && cc <= 8;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info modules
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFn(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFn(size - 1 - i, 8, false);
  }

  // Dark module
  setFn(size - 8, 8, true);

  // Version info (6x3 blocks for version >= 7)
  if (version >= 7) {
    const vBits = computeVersionInfoBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(b, a, dark);
      setFn(a, b, dark);
    }
  }

  return { size, modules, isFunction };
}

function writeFormatInfo(modules: Uint8Array, size: number, maskPattern: number): void {
  const formatBits = computeFormatInfoBits(maskPattern);
  const bit = (i: number): number => (formatBits >>> i) & 1;

  // Around top-left finder
  for (let i = 0; i <= 5; i += 1) {
    modules[i * size + 8] = bit(i);
  }
  modules[7 * size + 8] = bit(6);
  modules[8 * size + 8] = bit(7);
  modules[8 * size + 7] = bit(8);
  for (let i = 9; i < 15; i += 1) {
    modules[8 * size + (14 - i)] = bit(i);
  }

  // Split across top-right and bottom-left finders
  for (let i = 0; i < 8; i += 1) {
    modules[8 * size + (size - 1 - i)] = bit(i);
  }
  for (let i = 8; i < 15; i += 1) {
    modules[(size - 15 + i) * size + 8] = bit(i);
  }
}

function placeDataCodewords(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  codewords: Uint8Array
): void {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const col = right - dc;
        const idx = row * size + col;
        if (isFunction[idx]) {
          continue;
        }
        let dark = 0;
        if (bitIndex < totalBits) {
          const byte = byteAt(codewords, bitIndex >>> 3);
          dark = (byte >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[idx] = dark;
      }
    }
    upward = !upward;
  }
}

function evaluateMaskPenalty(modules: Uint8Array, size: number): number {
  let penalty = 0;

  // Rule N1: adjacent modules in row/column in same color (>= 5 -> 3 + (run - 5))
  for (let r = 0; r < size; r += 1) {
    let runColor = byteAt(modules, r * size);
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      const color = byteAt(modules, r * size + c);
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) {
          penalty += 3 + (runLen - 5);
        }
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) {
      penalty += 3 + (runLen - 5);
    }
  }

  for (let c = 0; c < size; c += 1) {
    let runColor = byteAt(modules, c);
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      const color = byteAt(modules, r * size + c);
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) {
          penalty += 3 + (runLen - 5);
        }
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) {
      penalty += 3 + (runLen - 5);
    }
  }

  // Rule N2: 2x2 blocks of same color (+3 each)
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = byteAt(modules, r * size + c);
      if (
        v === byteAt(modules, r * size + c + 1) &&
        v === byteAt(modules, (r + 1) * size + c) &&
        v === byteAt(modules, (r + 1) * size + c + 1)
      ) {
        penalty += 3;
      }
    }
  }

  // Rule N3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side (+40 each)
  const matchesFinderPattern = (get: (i: number) => number, start: number): boolean => {
    const p1 =
      get(start) === 1 &&
      get(start + 1) === 0 &&
      get(start + 2) === 1 &&
      get(start + 3) === 1 &&
      get(start + 4) === 1 &&
      get(start + 5) === 0 &&
      get(start + 6) === 1 &&
      get(start + 7) === 0 &&
      get(start + 8) === 0 &&
      get(start + 9) === 0 &&
      get(start + 10) === 0;
    const p2 =
      get(start) === 0 &&
      get(start + 1) === 0 &&
      get(start + 2) === 0 &&
      get(start + 3) === 0 &&
      get(start + 4) === 1 &&
      get(start + 5) === 0 &&
      get(start + 6) === 1 &&
      get(start + 7) === 1 &&
      get(start + 8) === 1 &&
      get(start + 9) === 0 &&
      get(start + 10) === 1;
    return p1 || p2;
  };

  for (let r = 0; r < size; r += 1) {
    const rowOff = r * size;
    for (let c = 0; c <= size - 11; c += 1) {
      if (matchesFinderPattern((i) => byteAt(modules, rowOff + i), c)) {
        penalty += 40;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r <= size - 11; r += 1) {
      if (matchesFinderPattern((i) => byteAt(modules, i * size + c), r)) {
        penalty += 40;
      }
    }
  }

  // Rule N4: balance of dark modules vs 50%
  let darkCount = 0;
  for (let i = 0; i < modules.length; i += 1) {
    darkCount += byteAt(modules, i);
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

export interface QrCodeMatrix {
  readonly version: number;
  readonly size: number;
  readonly maskPattern: number;
  readonly errorCorrectionLevel: 'M';
  /** Row-major flat array of length `size * size` where `1` is dark and `0` is light. */
  readonly modules: Uint8Array;
}

export interface RenderQrCodeSvgOptions {
  readonly quietZoneModules?: number | undefined;
  readonly darkColor?: string | undefined;
  readonly lightColor?: string | undefined;
}

/**
 * Generates a deterministic ISO/IEC 18004 QR code matrix (Error Correction Level M, Byte mode).
 */
export function generateQrCodeMatrix(text: string): QrCodeMatrix {
  const payload = TEXT_ENCODER.encode(text);
  const version = selectVersionForBytePayload(payload.length);
  const spec = getVersionSpec(version);
  const dataCodewordCount = spec[2] * spec[3] + spec[4] * spec[5];
  const dataCodewords = encodeByteModeDataCodewords(payload, version, dataCodewordCount);
  const interleaved = buildInterleavedCodewords(dataCodewords, version);

  const { size, modules: baseModules, isFunction } = buildFunctionMatrix(version);
  placeDataCodewords(baseModules, isFunction, size, interleaved);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Uint8Array(baseModules);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c;
        if (!isFunction[idx] && isMaskBitFlipped(mask, r, c)) {
          candidate[idx] = byteAt(candidate, idx) ^ 1;
        }
      }
    }
    writeFormatInfo(candidate, size, mask);
    const penalty = evaluateMaskPenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return {
    version,
    size,
    maskPattern: bestMask,
    errorCorrectionLevel: 'M',
    modules: bestModules,
  };
}

/**
 * Encodes dark modules of a {@link QrCodeMatrix} into a single run-length-compressed SVG `<path>` `d`
 * attribute string offset by `quietZone` modules.
 */
export function buildQrCodeSvgPathData(matrix: QrCodeMatrix, quietZone: number): string {
  const pathSegments: string[] = [];
  for (let r = 0; r < matrix.size; r += 1) {
    let c = 0;
    while (c < matrix.size) {
      if ((matrix.modules[r * matrix.size + c] ?? 0) === 1) {
        const startCol = c;
        while (c < matrix.size && (matrix.modules[r * matrix.size + c] ?? 0) === 1) {
          c += 1;
        }
        const runWidth = c - startCol;
        pathSegments.push(`M${startCol + quietZone} ${r + quietZone}h${runWidth}v1h-${runWidth}Z`);
      } else {
        c += 1;
      }
    }
  }
  return pathSegments.join('');
}

/**
 * Renders a deterministic, crisp SVG QR code with a 4-module quiet zone (ISO/IEC 18004, EC Level M).
 */
export function renderQrCodeSvg(text: string, options: RenderQrCodeSvgOptions = {}): string {
  const rawQuietZone = options.quietZoneModules;
  const quietZone =
    typeof rawQuietZone === 'number' && Number.isFinite(rawQuietZone)
      ? Math.max(QR_DEFAULT_QUIET_ZONE_MODULES, Math.floor(rawQuietZone))
      : QR_DEFAULT_QUIET_ZONE_MODULES;
  const darkColor = sanitizeQrHexColor(options.darkColor, '#1B2A4A');
  const lightColor = sanitizeQrHexColor(options.lightColor, '#FFFFFF');
  const matrix = generateQrCodeMatrix(text);
  const totalModules = matrix.size + quietZone * 2;
  const pathData = buildQrCodeSvgPathData(matrix, quietZone);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalModules} ${totalModules}" shape-rendering="crispEdges">` +
    `<rect width="${totalModules}" height="${totalModules}" fill="${lightColor}"/>` +
    `<path d="${pathData}" fill="${darkColor}"/>` +
    `</svg>`
  );
}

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
    GF_EXP[i] = GF_EXP[i - 255] as number;
  }
})();

const RS_GENERATOR_CACHE = new Map<number, Uint8Array>();

function getRsGeneratorPoly(degree: number): Uint8Array {
  const cached = RS_GENERATOR_CACHE.get(degree);
  if (cached) {
    return cached;
  }
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i] as number;
    const logRoot = GF_LOG[root] as number;
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = poly[j] as number;
      next[j] = (next[j] as number) ^ coeff;
      if (coeff !== 0 && root !== 0) {
        next[j + 1] = (next[j + 1] as number) ^ (GF_EXP[(GF_LOG[coeff] as number) + logRoot] as number);
      }
    }
    poly = next;
  }
  RS_GENERATOR_CACHE.set(degree, poly);
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = getRsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  const lastIdx = ecCount - 1;
  for (let i = 0; i < data.length; i += 1) {
    const factor = (data[i] as number) ^ (rem[0] as number);
    if (factor === 0) {
      for (let j = 0; j < lastIdx; j += 1) {
        rem[j] = rem[j + 1] as number;
      }
      rem[lastIdx] = 0;
    } else {
      const logFactor = GF_LOG[factor] as number;
      for (let j = 0; j < lastIdx; j += 1) {
        const g = gen[j + 1] as number;
        rem[j] =
          (rem[j + 1] as number) ^ (g === 0 ? 0 : (GF_EXP[(GF_LOG[g] as number) + logFactor] as number));
      }
      const gLast = gen[ecCount] as number;
      rem[lastIdx] = gLast === 0 ? 0 : (GF_EXP[(GF_LOG[gLast] as number) + logFactor] as number);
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
  const codewords = new Uint8Array(dataCodewordCount);
  const len = payload.length;
  let pos = 0;
  let prevLow: number;

  // Mode indicator 0100 (4 bits) + character count (8 bits for v1–v9, 16 bits for v10–v20)
  if (version <= 9) {
    codewords[0] = 0x40 | ((len >>> 4) & 0x0f);
    prevLow = len & 0x0f;
    pos = 1;
  } else {
    codewords[0] = 0x40 | ((len >>> 12) & 0x0f);
    codewords[1] = (len >>> 4) & 0xff;
    prevLow = len & 0x0f;
    pos = 2;
  }

  for (let i = 0; i < len; i += 1) {
    const b = payload[i] as number;
    codewords[pos] = (prevLow << 4) | (b >>> 4);
    prevLow = b & 0x0f;
    pos += 1;
  }

  // Final low nibble + 4-bit zero terminator completes the byte boundary
  codewords[pos] = prevLow << 4;
  pos += 1;

  // Alternating pad codewords 0xEC, 0x11
  let padIdx = 0;
  for (let i = pos; i < dataCodewordCount; i += 1) {
    codewords[i] = (padIdx & 1) === 0 ? 0xec : 0x11;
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
  const blockCount = dataBlocks.length;
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < blockCount; b += 1) {
      const block = dataBlocks[b] as Uint8Array;
      if (col < block.length) {
        out[outPos] = block[col] as number;
        outPos += 1;
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < blockCount; b += 1) {
      const ec = ecBlocks[b] as Uint8Array;
      out[outPos] = ec[col] as number;
      outPos += 1;
    }
  }

  return out;
}

const FORMAT_INFO_BITS = new Int32Array(8);
for (let maskPattern = 0; maskPattern < 8; maskPattern += 1) {
  // Error correction level M indicator = 00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  FORMAT_INFO_BITS[maskPattern] = ((data << 10) | rem) ^ 0x5412;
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

interface FunctionMatrixTemplate {
  readonly size: number;
  readonly modules: Uint8Array;
  readonly isFunction: Uint8Array;
}

const FUNCTION_MATRIX_CACHE = new Array<FunctionMatrixTemplate | undefined>(VERSION_EC_M_TABLE.length + 1);

function getFunctionMatrixTemplate(version: number): FunctionMatrixTemplate {
  const cached = FUNCTION_MATRIX_CACHE[version];
  if (cached) {
    return cached;
  }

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
    const dark = (i & 1) === 0;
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

  const template: FunctionMatrixTemplate = { size, modules, isFunction };
  FUNCTION_MATRIX_CACHE[version] = template;
  return template;
}

function writeFormatInfo(modules: Uint8Array, size: number, maskPattern: number): void {
  const formatBits = FORMAT_INFO_BITS[maskPattern] as number;

  // Around top-left finder
  for (let i = 0; i <= 5; i += 1) {
    modules[i * size + 8] = (formatBits >>> i) & 1;
  }
  modules[7 * size + 8] = (formatBits >>> 6) & 1;
  modules[8 * size + 8] = (formatBits >>> 7) & 1;
  modules[8 * size + 7] = (formatBits >>> 8) & 1;
  const row8 = 8 * size;
  for (let i = 9; i < 15; i += 1) {
    modules[row8 + (14 - i)] = (formatBits >>> i) & 1;
  }

  // Split across top-right and bottom-left finders
  for (let i = 0; i < 8; i += 1) {
    modules[row8 + (size - 1 - i)] = (formatBits >>> i) & 1;
  }
  for (let i = 8; i < 15; i += 1) {
    modules[(size - 15 + i) * size + 8] = (formatBits >>> i) & 1;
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
      const rowOff = row * size;
      for (let dc = 0; dc < 2; dc += 1) {
        const idx = rowOff + right - dc;
        if (isFunction[idx]) {
          continue;
        }
        let dark = 0;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3] as number;
          dark = (byte >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[idx] = dark;
      }
    }
    upward = !upward;
  }
}

function applyMaskInto(
  dest: Uint8Array,
  base: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  mask: number
): void {
  dest.set(base);
  switch (mask) {
    case 0:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        for (let c = r & 1; c < size; c += 2) {
          const idx = rowOff + c;
          if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
        }
      }
      return;
    case 1:
      for (let r = 0; r < size; r += 2) {
        const rowOff = r * size;
        for (let c = 0; c < size; c += 1) {
          const idx = rowOff + c;
          if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
        }
      }
      return;
    case 2:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        for (let c = 0; c < size; c += 3) {
          const idx = rowOff + c;
          if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
        }
      }
      return;
    case 3:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        const cStart = (3 - (r % 3)) % 3;
        for (let c = cStart; c < size; c += 3) {
          const idx = rowOff + c;
          if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
        }
      }
      return;
    case 4:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        const rHalf = r >>> 1;
        for (let c = 0; c < size; c += 1) {
          if (((rHalf + ((c / 3) | 0)) & 1) === 0) {
            const idx = rowOff + c;
            if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
          }
        }
      }
      return;
    case 5:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        for (let c = 0; c < size; c += 1) {
          if ((r * c) % 6 === 0) {
            const idx = rowOff + c;
            if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
          }
        }
      }
      return;
    case 6:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        for (let c = 0; c < size; c += 1) {
          const rc = r * c;
          if ((((rc & 1) + (rc % 3)) & 1) === 0) {
            const idx = rowOff + c;
            if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
          }
        }
      }
      return;
    case 7:
      for (let r = 0; r < size; r += 1) {
        const rowOff = r * size;
        for (let c = 0; c < size; c += 1) {
          if (((((r + c) & 1) + ((r * c) % 3)) & 1) === 0) {
            const idx = rowOff + c;
            if (!isFunction[idx]) dest[idx] = (dest[idx] as number) ^ 1;
          }
        }
      }
      return;
    default:
      return;
  }
}

// 11-bit finder-like penalty patterns: 10111010000 (0x5d0) and 00001011101 (0x05d)
const FINDER_PENALTY_P1 = 0b10111010000;
const FINDER_PENALTY_P2 = 0b00001011101;
const FINDER_PENALTY_MASK = 0x7ff;

const MAX_QR_SIZE = VERSION_EC_M_TABLE.length * 4 + 17;
const RUN_TAIL_TABLE: readonly string[] = Array.from({ length: MAX_QR_SIZE + 1 }, (_, w) => `h${w}v1h-${w}Z`);
const SMALL_INT_STRINGS: readonly string[] = Array.from({ length: MAX_QR_SIZE + 32 }, (_, n) => String(n));

function evaluateMaskPenalty(modules: Uint8Array, size: number, limitPenalty: number): number {
  let penalty = 0;
  let darkCount = 0;
  const lastRow = size - 1;

  // Row pass: Rule N1 (adjacent runs), Rule N2 (2x2 blocks), Rule N3 (rolling 11-bit finder), Rule N4 (dark total)
  for (let r = 0; r < size; r += 1) {
    const rowOff = r * size;
    let runColor = modules[rowOff] as number;
    let runLen = 1;
    let bits = runColor;
    darkCount += runColor;
    if (r < lastRow) {
      const nextRowOff = rowOff + size;
      for (let c = 1; c < size; c += 1) {
        const color = modules[rowOff + c] as number;
        darkCount += color;
        if (color === runColor) {
          runLen += 1;
          if (
            color === (modules[nextRowOff + c - 1] as number) &&
            color === (modules[nextRowOff + c] as number)
          ) {
            penalty += 3;
          }
        } else {
          if (runLen >= 5) {
            penalty += runLen - 2;
          }
          runColor = color;
          runLen = 1;
        }
        bits = ((bits << 1) | color) & FINDER_PENALTY_MASK;
        if (c >= 10 && (bits === FINDER_PENALTY_P1 || bits === FINDER_PENALTY_P2)) {
          penalty += 40;
        }
      }
    } else {
      for (let c = 1; c < size; c += 1) {
        const color = modules[rowOff + c] as number;
        darkCount += color;
        if (color === runColor) {
          runLen += 1;
        } else {
          if (runLen >= 5) {
            penalty += runLen - 2;
          }
          runColor = color;
          runLen = 1;
        }
        bits = ((bits << 1) | color) & FINDER_PENALTY_MASK;
        if (c >= 10 && (bits === FINDER_PENALTY_P1 || bits === FINDER_PENALTY_P2)) {
          penalty += 40;
        }
      }
    }
    if (runLen >= 5) {
      penalty += runLen - 2;
    }
  }

  // Rule N4: balance of dark modules vs 50% (all penalty terms are non-negative, so early-exit is exact)
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;
  if (penalty >= limitPenalty) {
    return penalty;
  }

  // Column pass: Rule N1 (adjacent runs) and Rule N3 (rolling 11-bit finder patterns)
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[c] as number;
    let runLen = 1;
    let bits = runColor;
    let idx = size + c;
    for (let r = 1; r < size; r += 1) {
      const color = modules[idx] as number;
      idx += size;
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) {
          penalty += runLen - 2;
        }
        runColor = color;
        runLen = 1;
      }
      bits = ((bits << 1) | color) & FINDER_PENALTY_MASK;
      if (r >= 10 && (bits === FINDER_PENALTY_P1 || bits === FINDER_PENALTY_P2)) {
        penalty += 40;
      }
    }
    if (runLen >= 5) {
      penalty += runLen - 2;
    }
    if (penalty >= limitPenalty) {
      return penalty;
    }
  }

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

  const template = getFunctionMatrixTemplate(version);
  const { size, isFunction } = template;
  const baseModules = new Uint8Array(template.modules);
  placeDataCodewords(baseModules, isFunction, size, interleaved);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = new Uint8Array(size * size);
  let scratch = new Uint8Array(size * size);

  for (let mask = 0; mask < 8; mask += 1) {
    applyMaskInto(scratch, baseModules, isFunction, size, mask);
    writeFormatInfo(scratch, size, mask);
    const penalty = evaluateMaskPenalty(scratch, size, bestPenalty);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      const swap = bestModules;
      bestModules = scratch;
      scratch = swap;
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
  const { size, modules } = matrix;
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const rowOff = r * size;
    const yCoord = r + quietZone;
    const yStr = yCoord < SMALL_INT_STRINGS.length ? (SMALL_INT_STRINGS[yCoord] as string) : String(yCoord);
    let c = 0;
    while (c < size) {
      if ((modules[rowOff + c] as number) === 1) {
        const startCol = c;
        c += 1;
        while (c < size && (modules[rowOff + c] as number) === 1) {
          c += 1;
        }
        const xCoord = startCol + quietZone;
        const xStr =
          xCoord < SMALL_INT_STRINGS.length ? (SMALL_INT_STRINGS[xCoord] as string) : String(xCoord);
        const runWidth = c - startCol;
        const tail =
          runWidth < RUN_TAIL_TABLE.length
            ? (RUN_TAIL_TABLE[runWidth] as string)
            : `h${runWidth}v1h-${runWidth}Z`;
        parts.push(`M${xStr} ${yStr}${tail}`);
      } else {
        c += 1;
      }
    }
  }
  return parts.join('');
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

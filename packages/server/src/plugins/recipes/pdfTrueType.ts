/**
 * Pure-TypeScript TrueType parser, glyph width measurer, per-document TTF subsetter,
 * and PDF Type0 CIDFont (`Identity-H` + `ToUnicode` CMap) builder.
 * Runs in both Node.js and Cloudflare Workers with zero native binaries or external deps.
 */

export interface TrueTypeMetrics {
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  readonly italicAngle: number;
  readonly bbox: readonly [number, number, number, number];
  readonly flags: number;
  readonly stemV: number;
  readonly numGlyphs: number;
  readonly numberOfHMetrics: number;
  readonly indexToLocFormat: number;
}

interface TableEntry {
  readonly tag: string;
  readonly offset: number;
  readonly length: number;
}

export interface ParsedTrueTypeFont {
  readonly data: Uint8Array;
  readonly tables: ReadonlyMap<string, TableEntry>;
  readonly metrics: TrueTypeMetrics;
  readonly cmap: ReadonlyMap<number, number>;
  /** Flat BMP (U+0000..U+FFFF) codepoint-to-GID lookup table (0 = unmapped). */
  readonly bmpGid?: Uint16Array;
  readonly advanceWidths: readonly number[];
  readonly lsbs: readonly number[];
  readonly locaOffsets: readonly number[];
}

const HEX_BYTE_UPPER: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).toUpperCase().padStart(2, '0')
);

/**
 * Formats a 16-bit unsigned integer as 4 uppercase hex digits without `toString`/`padStart` churn.
 */
export function toHex4(value: number): string {
  const hi = (value >>> 8) & 0xff;
  const lo = value & 0xff;
  return `${HEX_BYTE_UPPER[hi] ?? '00'}${HEX_BYTE_UPPER[lo] ?? '00'}`;
}

export interface SubsetFontResult {
  readonly subsetBytes: Uint8Array;
  readonly subsetTag: string;
  readonly oldToNewGid: ReadonlyMap<number, number>;
  readonly newGidToUnicode: ReadonlyMap<number, number>;
  readonly newAdvanceWidths: readonly number[];
  readonly metrics: TrueTypeMetrics;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readI16(bytes: Uint8Array, offset: number): number {
  const v = readU16(bytes, offset);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function writeU16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function parseCmapFormat4(data: Uint8Array, subOffset: number): Map<number, number> {
  const map = new Map<number, number>();
  const segCountX2 = readU16(data, subOffset + 6);
  const segCount = segCountX2 >> 1;
  const endCodesStart = subOffset + 14;
  const startCodesStart = endCodesStart + segCountX2 + 2;
  const idDeltaStart = startCodesStart + segCountX2;
  const idRangeOffsetStart = idDeltaStart + segCountX2;

  for (let i = 0; i < segCount; i += 1) {
    const endCode = readU16(data, endCodesStart + i * 2);
    const startCode = readU16(data, startCodesStart + i * 2);
    if (startCode === 0xffff && endCode === 0xffff) {
      break;
    }
    const idDelta = readI16(data, idDeltaStart + i * 2);
    const idRangeOffsetPos = idRangeOffsetStart + i * 2;
    const idRangeOffset = readU16(data, idRangeOffsetPos);

    for (let cp = startCode; cp <= endCode; cp += 1) {
      let gid = 0;
      if (idRangeOffset === 0) {
        gid = (cp + idDelta) & 0xffff;
      } else {
        const glyphIdxPos = idRangeOffsetPos + idRangeOffset + (cp - startCode) * 2;
        if (glyphIdxPos + 2 <= data.byteLength) {
          const rawGid = readU16(data, glyphIdxPos);
          if (rawGid !== 0) {
            gid = (rawGid + idDelta) & 0xffff;
          }
        }
      }
      if (gid !== 0) {
        map.set(cp, gid);
      }
    }
  }
  return map;
}

export function parseTrueTypeFont(
  data: Uint8Array,
  options?: { readonly italic?: boolean }
): ParsedTrueTypeFont {
  const numTables = readU16(data, 4);
  const tables = new Map<string, TableEntry>();
  for (let i = 0; i < numTables; i += 1) {
    const recOffset = 12 + i * 16;
    const tag = String.fromCharCode(
      data[recOffset] ?? 0,
      data[recOffset + 1] ?? 0,
      data[recOffset + 2] ?? 0,
      data[recOffset + 3] ?? 0
    );
    const offset = readU32(data, recOffset + 8);
    const length = readU32(data, recOffset + 12);
    tables.set(tag, { tag, offset, length });
  }

  const head = tables.get('head');
  const hhea = tables.get('hhea');
  const maxp = tables.get('maxp');
  const hmtx = tables.get('hmtx');
  const loca = tables.get('loca');
  const cmapTable = tables.get('cmap');
  const os2 = tables.get('OS/2');
  const post = tables.get('post');

  if (!head || !hhea || !maxp || !hmtx || !loca || !cmapTable) {
    throw new Error('Invalid TrueType font: missing required sfnt tables.');
  }

  const unitsPerEm = readU16(data, head.offset + 18);
  const xMin = readI16(data, head.offset + 36);
  const yMin = readI16(data, head.offset + 38);
  const xMax = readI16(data, head.offset + 40);
  const yMax = readI16(data, head.offset + 42);
  const indexToLocFormat = readI16(data, head.offset + 50);

  const ascent = readI16(data, hhea.offset + 4);
  const descent = readI16(data, hhea.offset + 6);
  const numberOfHMetrics = readU16(data, hhea.offset + 34);
  const numGlyphs = readU16(data, maxp.offset + 4);

  const capHeight = os2 && os2.length >= 90 ? readI16(data, os2.offset + 88) : Math.round(ascent * 0.72);
  const italicAngle = post ? readI16(data, post.offset + 4) : options?.italic ? -12 : 0;

  // Parse cmap (prefer Windows Unicode BMP platform 3 encoding 1, or Unicode platform 0)
  let cmap = new Map<number, number>();
  const numSubtables = readU16(data, cmapTable.offset + 2);
  for (let i = 0; i < numSubtables; i += 1) {
    const rec = cmapTable.offset + 4 + i * 8;
    const platformId = readU16(data, rec);
    const encodingId = readU16(data, rec + 2);
    const subOffset = cmapTable.offset + readU32(data, rec + 4);
    if ((platformId === 3 && encodingId === 1) || platformId === 0) {
      if (readU16(data, subOffset) === 4) {
        cmap = parseCmapFormat4(data, subOffset);
        if (platformId === 3 && encodingId === 1) {
          break;
        }
      }
    }
  }

  // Parse hmtx
  const advanceWidths: number[] = new Array<number>(numGlyphs);
  const lsbs: number[] = new Array<number>(numGlyphs);
  let lastAdvance = 0;
  for (let gid = 0; gid < numGlyphs; gid += 1) {
    if (gid < numberOfHMetrics) {
      lastAdvance = readU16(data, hmtx.offset + gid * 4);
      advanceWidths[gid] = lastAdvance;
      lsbs[gid] = readI16(data, hmtx.offset + gid * 4 + 2);
    } else {
      advanceWidths[gid] = lastAdvance;
      lsbs[gid] = readI16(data, hmtx.offset + numberOfHMetrics * 4 + (gid - numberOfHMetrics) * 2);
    }
  }

  // Parse loca
  const locaOffsets: number[] = new Array<number>(numGlyphs + 1);
  for (let gid = 0; gid <= numGlyphs; gid += 1) {
    locaOffsets[gid] =
      indexToLocFormat === 0
        ? readU16(data, loca.offset + gid * 2) * 2
        : readU32(data, loca.offset + gid * 4);
  }

  const bmpGid = new Uint16Array(65536);
  for (const [cp, gid] of cmap) {
    if (cp >= 0 && cp <= 0xffff) {
      bmpGid[cp] = gid;
    }
  }

  const flags = options?.italic ? 98 : 34; // Serif (2) + Nonsymbolic (32) [+ Italic (64)]
  return {
    data,
    tables,
    metrics: {
      unitsPerEm,
      ascent,
      descent,
      capHeight,
      italicAngle,
      bbox: [xMin, yMin, xMax, yMax],
      flags,
      stemV: 80,
      numGlyphs,
      numberOfHMetrics,
      indexToLocFormat,
    },
    cmap,
    bmpGid,
    advanceWidths,
    lsbs,
    locaOffsets,
  };
}

export function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3000 && cp <= 0x30ff) || // CJK symbols, Hiragana, Katakana
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Unified Ideographs Extension A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0xff00 && cp <= 0xffef) // Halfwidth and Fullwidth Forms
  );
}

/**
 * Measures the width of a Unicode string in PDF points for a given font and font size.
 * CJK characters default to 1.0 em (1000 PDF units).
 */
export function measureUnicodeTextWidth(font: ParsedTrueTypeFont, text: string, fontSize: number): number {
  const unitsPerEm = font.metrics.unitsPerEm;
  const scale = fontSize / unitsPerEm;
  const halfFontSize = fontSize * 0.5;
  const halfEm = unitsPerEm * 0.5;
  const advanceWidths = font.advanceWidths;
  const bmpGid = font.bmpGid;
  const len = text.length;
  let widthPt = 0;

  if (bmpGid) {
    for (let i = 0; i < len; i += 1) {
      const c = text.charCodeAt(i);
      if (c < 0xd800 || c > 0xdfff) {
        const gid = bmpGid[c] ?? 0;
        if (gid !== 0) {
          widthPt += (advanceWidths[gid] ?? halfEm) * scale;
        } else if (c >= 0x3000 && isCjkCodePoint(c)) {
          widthPt += fontSize;
        } else {
          widthPt += halfFontSize;
        }
      } else {
        let cp = c;
        if (c <= 0xdbff && i + 1 < len) {
          const next = text.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            cp = ((c - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
            i += 1;
          }
        }
        const gid = font.cmap.get(cp);
        if (gid !== undefined) {
          widthPt += (advanceWidths[gid] ?? halfEm) * scale;
        } else if (isCjkCodePoint(cp)) {
          widthPt += fontSize;
        } else {
          widthPt += halfFontSize;
        }
      }
    }
    return widthPt;
  }

  for (let i = 0; i < len; i += 1) {
    const c = text.charCodeAt(i);
    let cp = c;
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((c - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    const gid = font.cmap.get(cp);
    if (gid !== undefined) {
      widthPt += (advanceWidths[gid] ?? halfEm) * scale;
    } else if (isCjkCodePoint(cp)) {
      widthPt += fontSize;
    } else {
      widthPt += halfFontSize;
    }
  }
  return widthPt;
}

function collectCompositeComponentGids(
  data: Uint8Array,
  glyfOffset: number,
  glyphStart: number,
  glyphEnd: number,
  out: number[]
): void {
  if (glyphEnd - glyphStart < 10) {
    return;
  }
  const numberOfContours = readI16(data, glyfOffset + glyphStart);
  if (numberOfContours >= 0) {
    return;
  }
  let pos = glyfOffset + glyphStart + 10;
  const end = glyfOffset + glyphEnd;
  while (pos + 4 <= end) {
    const flags = readU16(data, pos);
    const componentGid = readU16(data, pos + 2);
    out.push(componentGid);
    pos += 4;
    pos += (flags & 0x0001) !== 0 ? 4 : 2; // ARG_1_AND_2_ARE_WORDS
    if ((flags & 0x0008) !== 0) {
      pos += 2; // WE_HAVE_A_SCALE
    } else if ((flags & 0x0040) !== 0) {
      pos += 4; // WE_HAVE_AN_X_AND_Y_SCALE
    } else if ((flags & 0x0080) !== 0) {
      pos += 8; // WE_HAVE_A_TWO_BY_TWO
    }
    if ((flags & 0x0020) === 0) {
      break; // MORE_COMPONENTS
    }
  }
}

function rewriteCompositeGlyph(glyphCopy: Uint8Array, oldToNewGid: ReadonlyMap<number, number>): void {
  if (glyphCopy.byteLength < 10) {
    return;
  }
  const numberOfContours = readI16(glyphCopy, 0);
  if (numberOfContours >= 0) {
    return;
  }
  let pos = 10;
  while (pos + 4 <= glyphCopy.byteLength) {
    const flags = readU16(glyphCopy, pos);
    const oldCompGid = readU16(glyphCopy, pos + 2);
    const newCompGid = oldToNewGid.get(oldCompGid) ?? 0;
    writeU16(glyphCopy, pos + 2, newCompGid);
    pos += 4;
    pos += (flags & 0x0001) !== 0 ? 4 : 2;
    if ((flags & 0x0008) !== 0) {
      pos += 2;
    } else if ((flags & 0x0040) !== 0) {
      pos += 4;
    } else if ((flags & 0x0080) !== 0) {
      pos += 8;
    }
    if ((flags & 0x0020) === 0) {
      break;
    }
  }
}

function buildCmapFormat4Table(codepointToNewGid: ReadonlyMap<number, number>): Uint8Array {
  const entries = [...codepointToNewGid.entries()]
    .filter(([cp]) => cp >= 0 && cp <= 0xffff)
    .sort((a, b) => a[0] - b[0]);

  // Build contiguous segments where newGid increments by 1 alongside cp
  interface Seg {
    start: number;
    end: number;
    delta: number;
  }
  const segs: Seg[] = [];
  for (const [cp, gid] of entries) {
    const prev = segs[segs.length - 1];
    const delta = (gid - cp) & 0xffff;
    if (prev && prev.end + 1 === cp && prev.delta === delta) {
      prev.end = cp;
    } else {
      segs.push({ start: cp, end: cp, delta });
    }
  }
  // Sentinel segment
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });

  const segCount = segs.length;
  const segCountX2 = segCount * 2;
  let searchRange = 1;
  let entrySelector = 0;
  while (searchRange * 2 <= segCount) {
    searchRange *= 2;
    entrySelector += 1;
  }
  searchRange *= 2;
  const rangeShift = segCountX2 - searchRange;

  const subtableLen = 16 + segCount * 8;
  const totalLen = 12 + subtableLen; // cmap header (4) + 1 encoding record (8) + format 4 subtable
  const buf = new Uint8Array(totalLen);

  // cmap header
  writeU16(buf, 0, 0); // version
  writeU16(buf, 2, 1); // numTables
  // Encoding record: Platform 3 (Windows), Encoding 1 (Unicode BMP)
  writeU16(buf, 4, 3);
  writeU16(buf, 6, 1);
  writeU32(buf, 8, 12);

  // Format 4 subtable
  let p = 12;
  writeU16(buf, p, 4);
  writeU16(buf, p + 2, subtableLen);
  writeU16(buf, p + 4, 0); // language
  writeU16(buf, p + 6, segCountX2);
  writeU16(buf, p + 8, searchRange);
  writeU16(buf, p + 10, entrySelector);
  writeU16(buf, p + 12, rangeShift);
  p += 14;

  for (const seg of segs) {
    writeU16(buf, p, seg.end);
    p += 2;
  }
  writeU16(buf, p, 0); // reservedPad
  p += 2;
  for (const seg of segs) {
    writeU16(buf, p, seg.start);
    p += 2;
  }
  for (const seg of segs) {
    writeU16(buf, p, seg.delta);
    p += 2;
  }
  for (let i = 0; i < segCount; i += 1) {
    writeU16(buf, p, 0); // idRangeOffset = 0 (delta-only)
    p += 2;
  }

  return buf;
}

function calcTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const nLongs = Math.ceil(bytes.byteLength / 4);
  for (let i = 0; i < nLongs; i += 1) {
    const off = i * 4;
    const val =
      (((bytes[off] ?? 0) << 24) |
        ((bytes[off + 1] ?? 0) << 16) |
        ((bytes[off + 2] ?? 0) << 8) |
        (bytes[off + 3] ?? 0)) >>>
      0;
    sum = (sum + val) >>> 0;
  }
  return sum;
}

/**
 * Subsets a parsed TrueType font to only the specified Unicode codepoints (plus `.notdef`
 * and any composite glyph components), remapping glyph IDs contiguously from 0..N-1.
 */
export function subsetTrueTypeFont(
  font: ParsedTrueTypeFont,
  usedCodepoints: ReadonlySet<number>,
  subsetTag = 'KINLOO'
): SubsetFontResult {
  const glyfEntry = font.tables.get('glyf');
  if (!glyfEntry) {
    throw new Error('Cannot subset TrueType font without glyf table.');
  }

  // Always include GID 0 (.notdef)
  const usedOldGids = new Set<number>([0]);
  const oldGidToUnicode = new Map<number, number>();
  const queue: number[] = [];

  for (const cp of usedCodepoints) {
    const gid = font.cmap.get(cp);
    if (gid !== undefined && gid < font.metrics.numGlyphs) {
      if (!usedOldGids.has(gid)) {
        usedOldGids.add(gid);
        queue.push(gid);
      }
      if (!oldGidToUnicode.has(gid)) {
        oldGidToUnicode.set(gid, cp);
      }
    }
  }

  // Recursively include composite glyph components
  while (queue.length > 0) {
    const gid = queue.pop();
    if (gid === undefined) {
      break;
    }
    const gStart = font.locaOffsets[gid] ?? 0;
    const gEnd = font.locaOffsets[gid + 1] ?? gStart;
    const components: number[] = [];
    collectCompositeComponentGids(font.data, glyfEntry.offset, gStart, gEnd, components);
    for (const compGid of components) {
      if (compGid < font.metrics.numGlyphs && !usedOldGids.has(compGid)) {
        usedOldGids.add(compGid);
        queue.push(compGid);
      }
    }
  }

  const sortedOldGids = [...usedOldGids].sort((a, b) => a - b);
  const oldToNewGid = new Map<number, number>();
  const newGidToUnicode = new Map<number, number>();
  const codepointToNewGid = new Map<number, number>();
  const newAdvanceWidths: number[] = [];

  sortedOldGids.forEach((oldGid, newGid) => {
    oldToNewGid.set(oldGid, newGid);
    newAdvanceWidths.push(font.advanceWidths[oldGid] ?? 0);
    const cp = oldGidToUnicode.get(oldGid);
    if (cp !== undefined) {
      newGidToUnicode.set(newGid, cp);
    }
  });
  for (const cp of usedCodepoints) {
    const oldGid = font.cmap.get(cp);
    if (oldGid !== undefined) {
      const newGid = oldToNewGid.get(oldGid);
      if (newGid !== undefined) {
        codepointToNewGid.set(cp, newGid);
      }
    }
  }

  const newNumGlyphs = sortedOldGids.length;

  // Build new glyf and long-format loca tables
  const glyphBlobs: Uint8Array[] = [];
  const newLoca = new Uint8Array((newNumGlyphs + 1) * 4);
  let glyfCursor = 0;

  for (let newGid = 0; newGid < newNumGlyphs; newGid += 1) {
    const oldGid = sortedOldGids[newGid] ?? 0;
    writeU32(newLoca, newGid * 4, glyfCursor);
    const gStart = font.locaOffsets[oldGid] ?? 0;
    const gEnd = font.locaOffsets[oldGid + 1] ?? gStart;
    const rawLen = Math.max(0, gEnd - gStart);
    if (rawLen > 0) {
      const paddedLen = (rawLen + 3) & ~3;
      const copy = new Uint8Array(paddedLen);
      copy.set(font.data.subarray(glyfEntry.offset + gStart, glyfEntry.offset + gEnd), 0);
      rewriteCompositeGlyph(copy, oldToNewGid);
      glyphBlobs.push(copy);
      glyfCursor += paddedLen;
    }
  }
  writeU32(newLoca, newNumGlyphs * 4, glyfCursor);
  const newGlyf = new Uint8Array(Math.max(4, glyfCursor));
  let glyfPos = 0;
  for (const blob of glyphBlobs) {
    newGlyf.set(blob, glyfPos);
    glyfPos += blob.byteLength;
  }

  // Build new hmtx table
  const newHmtx = new Uint8Array(newNumGlyphs * 4);
  for (let newGid = 0; newGid < newNumGlyphs; newGid += 1) {
    const oldGid = sortedOldGids[newGid] ?? 0;
    writeU16(newHmtx, newGid * 4, font.advanceWidths[oldGid] ?? 0);
    writeU16(newHmtx, newGid * 4 + 2, (font.lsbs[oldGid] ?? 0) & 0xffff);
  }

  // Clone and patch head, hhea, maxp, post (format 3.0)
  const copyTable = (tag: string): Uint8Array | null => {
    const entry = font.tables.get(tag);
    if (!entry) {
      return null;
    }
    return font.data.slice(entry.offset, entry.offset + entry.length);
  };

  const newHead = copyTable('head');
  const newHhea = copyTable('hhea');
  const newMaxp = copyTable('maxp');
  if (!newHead || !newHhea || !newMaxp) {
    throw new Error('Missing core sfnt tables while subsetting.');
  }
  writeU32(newHead, 8, 0); // checkSumAdjustment = 0 before calculation
  writeU16(newHead, 50, 1); // indexToLocFormat = 1 (long 32-bit offsets)
  writeU16(newHhea, 34, newNumGlyphs); // numberOfHMetrics
  writeU16(newMaxp, 4, newNumGlyphs); // numGlyphs

  // Format 3.0 post table (32 bytes, no glyph names needed)
  const newPost = new Uint8Array(32);
  const origPost = copyTable('post');
  if (origPost && origPost.byteLength >= 32) {
    newPost.set(origPost.subarray(0, 32), 0);
  }
  writeU32(newPost, 0, 0x00030000);

  const newCmap = buildCmapFormat4Table(codepointToNewGid);

  const outputTables: { tag: string; data: Uint8Array }[] = [
    { tag: 'cmap', data: newCmap },
    { tag: 'glyf', data: newGlyf },
    { tag: 'head', data: newHead },
    { tag: 'hhea', data: newHhea },
    { tag: 'hmtx', data: newHmtx },
    { tag: 'loca', data: newLoca },
    { tag: 'maxp', data: newMaxp },
    { tag: 'post', data: newPost },
  ];

  for (const optTag of ['OS/2', 'cvt ', 'fpgm', 'name', 'prep'] as const) {
    const copy = copyTable(optTag);
    if (copy) {
      outputTables.push({ tag: optTag, data: copy });
    }
  }
  outputTables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const numOut = outputTables.length;
  let searchRange = 1;
  let entrySelector = 0;
  while (searchRange * 2 <= numOut) {
    searchRange *= 2;
    entrySelector += 1;
  }
  searchRange *= 16;
  const rangeShift = numOut * 16 - searchRange;

  const headerSize = 12 + numOut * 16;
  let totalSize = headerSize;
  const offsets: number[] = [];
  for (const tbl of outputTables) {
    offsets.push(totalSize);
    totalSize += (tbl.data.byteLength + 3) & ~3;
  }

  const subsetBytes = new Uint8Array(totalSize);
  // Offset table (sfntVersion = 0x00010000 for TrueType)
  writeU32(subsetBytes, 0, 0x00010000);
  writeU16(subsetBytes, 4, numOut);
  writeU16(subsetBytes, 6, searchRange);
  writeU16(subsetBytes, 8, entrySelector);
  writeU16(subsetBytes, 10, rangeShift);

  let headFileOffset = 0;
  for (let i = 0; i < numOut; i += 1) {
    const tbl = outputTables[i];
    const tblOffset = offsets[i] ?? 0;
    if (!tbl) {
      continue;
    }
    const recOff = 12 + i * 16;
    for (let c = 0; c < 4; c += 1) {
      subsetBytes[recOff + c] = tbl.tag.charCodeAt(c);
    }
    writeU32(subsetBytes, recOff + 4, calcTableChecksum(tbl.data));
    writeU32(subsetBytes, recOff + 8, tblOffset);
    writeU32(subsetBytes, recOff + 12, tbl.data.byteLength);
    subsetBytes.set(tbl.data, tblOffset);
    if (tbl.tag === 'head') {
      headFileOffset = tblOffset;
    }
  }

  // Compute and write head.checkSumAdjustment
  const fontChecksum = calcTableChecksum(subsetBytes);
  const adjustment = (0xb1b0afba - fontChecksum) >>> 0;
  writeU32(subsetBytes, headFileOffset + 8, adjustment);

  return {
    subsetBytes,
    subsetTag,
    oldToNewGid,
    newGidToUnicode,
    newAdvanceWidths,
    metrics: font.metrics,
  };
}

/**
 * Formats a PDF `/W` width array for a subsetted CIDFontType2 in 1000-unit PDF glyph space.
 */
export function buildPdfCidWidthsArray(subset: SubsetFontResult): string {
  const scale = 1000 / subset.metrics.unitsPerEm;
  const scaled = subset.newAdvanceWidths.map((w) => Math.round(w * scale));
  return `[0 [${scaled.join(' ')}]]`;
}

/**
 * Builds a PDF `/ToUnicode` CMap stream mapping 16-bit glyph IDs (or UTF-16BE codes) to Unicode.
 */
export function buildToUnicodeCmapStream(gidToUnicode: ReadonlyMap<number, number>): string {
  const entries = [...gidToUnicode.entries()].sort((a, b) => a[0] - b[0]);
  const lines: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];

  // PDF spec limits each beginbfchar block to at most 100 entries
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    for (const [gid, cp] of chunk) {
      lines.push(`<${toHex4(gid)}> <${toHex4(cp)}>`);
    }
    lines.push('endbfchar');
  }

  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return lines.join('\n');
}

/**
 * Encodes a Unicode string as a PDF UTF-16BE hex string with BOM (`<FEFF...>`)
 * for `/Info` dictionary entries (`/Title`, `/Author`, `/Creator`).
 */
export function encodePdfUtf16BeHex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i += 1) {
    hex += toHex4(text.charCodeAt(i));
  }
  return `<${hex}>`;
}

export function decodeHexToBytes(hex: string): Uint8Array {
  const clean = hex.replaceAll(/\s+/g, '');
  const out = new Uint8Array(clean.length >>> 1);
  for (let i = 0; i < out.byteLength; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

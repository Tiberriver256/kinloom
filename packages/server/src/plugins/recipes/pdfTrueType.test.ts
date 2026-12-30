import { describe, expect, it } from 'vitest';
import {
  buildPdfCidWidthsArray,
  buildToUnicodeCmapStream,
  decodeHexToBytes,
  encodePdfUtf16BeHex,
  isCjkCodePoint,
  measureUnicodeTextWidth,
  parseTrueTypeFont,
  subsetTrueTypeFont,
  toHex4,
} from './pdfTrueType.js';

function writeU16(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 8) & 0xff;
  buf[off + 1] = val & 0xff;
}

function writeU32(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

/**
 * Builds a minimal valid synthetic TrueType (sfnt) font binary in memory for deterministic testing.
 */
function buildSyntheticTtf(
  options: {
    shortLoca?: boolean;
    includeOs2?: boolean;
    includePost?: boolean;
    includeGlyf?: boolean;
    includeOptionalTables?: boolean;
    platformZeroOnly?: boolean;
    includeRangeOffsetSegment?: boolean;
    compositeFlags?: readonly number[];
  } = {}
): Uint8Array {
  const numGlyphs = 6; // 0=.notdef, 1='A', 2='B', 3=component, 4=composite, 5=extra monospaced
  const numberOfHMetrics = 4; // GIDs 4..5 reuse lastAdvance
  const indexToLocFormat = options.shortLoca ? 0 : 1;

  // head (54 bytes)
  const head = new Uint8Array(54);
  writeU16(head, 18, 1000); // unitsPerEm
  writeU16(head, 36, 0);
  writeU16(head, 38, 0xff00); // yMin = -256
  writeU16(head, 40, 800);
  writeU16(head, 42, 900);
  writeU16(head, 50, indexToLocFormat);

  // hhea (36 bytes)
  const hhea = new Uint8Array(36);
  writeU16(hhea, 4, 800); // ascent
  writeU16(hhea, 6, 0xff00); // descent = -256
  writeU16(hhea, 34, numberOfHMetrics);

  // maxp (6 bytes)
  const maxp = new Uint8Array(6);
  writeU16(maxp, 4, numGlyphs);

  // hmtx: 4 * 4 bytes + 2 * 2 bytes = 20 bytes
  const hmtx = new Uint8Array(numberOfHMetrics * 4 + (numGlyphs - numberOfHMetrics) * 2);
  const advs = [500, 600, 700, 450];
  for (let i = 0; i < numberOfHMetrics; i += 1) {
    writeU16(hmtx, i * 4, advs[i] ?? 500);
    writeU16(hmtx, i * 4 + 2, 10);
  }
  writeU16(hmtx, numberOfHMetrics * 4, 12);
  writeU16(hmtx, numberOfHMetrics * 4 + 2, 14);

  // glyf: build simple glyph blobs + composite glyph at GID 4
  const glyphBlobs: Uint8Array[] = [];
  for (let gid = 0; gid < numGlyphs; gid += 1) {
    if (gid === 4 && options.compositeFlags && options.compositeFlags.length > 0) {
      const parts: number[] = [
        0xff,
        0xff, // numberOfContours = -1 (composite)
        0,
        0,
        0,
        0,
        0,
        100,
        0,
        100, // bbox
      ];
      for (let ci = 0; ci < options.compositeFlags.length; ci += 1) {
        const baseFlags = options.compositeFlags[ci] ?? 0;
        const hasMore = ci + 1 < options.compositeFlags.length;
        const flags = hasMore ? baseFlags | 0x0020 : baseFlags & ~0x0020;
        const compGid = ci === 0 ? 3 : 2;
        parts.push((flags >>> 8) & 0xff, flags & 0xff, (compGid >>> 8) & 0xff, compGid & 0xff);
        const argBytes = (flags & 0x0001) !== 0 ? 4 : 2;
        for (let b = 0; b < argBytes; b += 1) parts.push(0);
        if ((flags & 0x0008) !== 0) {
          parts.push(0x40, 0x00);
        } else if ((flags & 0x0040) !== 0) {
          parts.push(0x40, 0x00, 0x40, 0x00);
        } else if ((flags & 0x0080) !== 0) {
          parts.push(0x40, 0x00, 0, 0, 0, 0, 0x40, 0x00);
        }
      }
      while (parts.length % 4 !== 0) parts.push(0);
      glyphBlobs.push(new Uint8Array(parts));
    } else if (gid === 5) {
      glyphBlobs.push(new Uint8Array(0)); // empty glyph (like space)
    } else {
      const simple = new Uint8Array(12);
      writeU16(simple, 0, 1); // 1 contour (non-composite)
      glyphBlobs.push(simple);
    }
  }

  let glyfTotal = 0;
  const offsets: number[] = [];
  for (const blob of glyphBlobs) {
    offsets.push(glyfTotal);
    glyfTotal += blob.byteLength;
  }
  offsets.push(glyfTotal);

  const glyf = new Uint8Array(Math.max(4, glyfTotal));
  let gp = 0;
  for (const blob of glyphBlobs) {
    glyf.set(blob, gp);
    gp += blob.byteLength;
  }

  const loca = new Uint8Array(indexToLocFormat === 0 ? (numGlyphs + 1) * 2 : (numGlyphs + 1) * 4);
  for (let i = 0; i <= numGlyphs; i += 1) {
    const off = offsets[i] ?? 0;
    if (indexToLocFormat === 0) {
      writeU16(loca, i * 2, off >>> 1);
    } else {
      writeU32(loca, i * 4, off);
    }
  }

  // cmap: format 4 mapping 'A'(65)->1, 'B'(66)->2, 'C'(67)->4 (composite), and optionally 'D'(68)->0, 'E'(69)->5 via idRangeOffset
  const segCount = options.includeRangeOffsetSegment ? 4 : 3;
  const segCountX2 = segCount * 2;
  const glyphIdArrayBytes = options.includeRangeOffsetSegment ? 4 : 0;
  const subLen = 16 + segCount * 8 + glyphIdArrayBytes;
  const cmapRecords = options.platformZeroOnly ? 1 : 2;
  const cmapHeaderLen = 4 + cmapRecords * 8;
  const cmap = new Uint8Array(cmapHeaderLen + subLen);
  writeU16(cmap, 0, 0);
  writeU16(cmap, 2, cmapRecords);
  if (options.platformZeroOnly) {
    writeU16(cmap, 4, 0);
    writeU16(cmap, 6, 3);
    writeU32(cmap, 8, cmapHeaderLen);
  } else {
    // Platform 0 first, then Platform 3 encoding 1 (exercises both branches and early break)
    writeU16(cmap, 4, 0);
    writeU16(cmap, 6, 3);
    writeU32(cmap, 8, cmapHeaderLen);
    writeU16(cmap, 12, 3);
    writeU16(cmap, 14, 1);
    writeU32(cmap, 16, cmapHeaderLen);
  }

  let p = cmapHeaderLen;
  writeU16(cmap, p, 4); // format 4
  writeU16(cmap, p + 2, subLen);
  writeU16(cmap, p + 6, segCountX2);
  p += 14;
  // endCodes
  writeU16(cmap, p, 66); // A..B
  p += 2;
  writeU16(cmap, p, 67); // C
  p += 2;
  if (options.includeRangeOffsetSegment) {
    writeU16(cmap, p, 69); // D..E
    p += 2;
  }
  writeU16(cmap, p, 0xffff);
  p += 2;
  // reservedPad
  writeU16(cmap, p, 0);
  p += 2;
  // startCodes
  writeU16(cmap, p, 65);
  p += 2;
  writeU16(cmap, p, 67);
  p += 2;
  if (options.includeRangeOffsetSegment) {
    writeU16(cmap, p, 68);
    p += 2;
  }
  writeU16(cmap, p, 0xffff);
  p += 2;
  // idDeltas
  writeU16(cmap, p, (1 - 65) & 0xffff); // 65->1, 66->2
  p += 2;
  writeU16(cmap, p, (4 - 67) & 0xffff); // 67->4
  p += 2;
  if (options.includeRangeOffsetSegment) {
    writeU16(cmap, p, 0);
    p += 2;
  }
  writeU16(cmap, p, 1);
  p += 2;
  // idRangeOffsets
  writeU16(cmap, p, 0);
  p += 2;
  writeU16(cmap, p, 0);
  p += 2;
  if (options.includeRangeOffsetSegment) {
    // offset from this entry (seg 2) past seg 3 (2 bytes) to glyphIdArray = 4 bytes
    writeU16(cmap, p, 4);
    p += 2;
  }
  writeU16(cmap, p, 0);
  p += 2;
  if (options.includeRangeOffsetSegment) {
    writeU16(cmap, p, 0); // 'D' maps to 0 (unmapped)
    writeU16(cmap, p + 2, 5); // 'E' maps to GID 5
  }

  const tables: Array<{ tag: string; data: Uint8Array }> = [
    { tag: 'cmap', data: cmap },
    { tag: 'head', data: head },
    { tag: 'hhea', data: hhea },
    { tag: 'hmtx', data: hmtx },
    { tag: 'loca', data: loca },
    { tag: 'maxp', data: maxp },
  ];
  if (options.includeGlyf !== false) {
    tables.push({ tag: 'glyf', data: glyf });
  }
  if (options.includeOs2) {
    const os2 = new Uint8Array(96);
    writeU16(os2, 88, 710); // sCapHeight
    tables.push({ tag: 'OS/2', data: os2 });
  }
  if (options.includePost) {
    const post = new Uint8Array(32);
    writeU16(post, 4, 0xfff4); // italicAngle = -12
    tables.push({ tag: 'post', data: post });
  }
  if (options.includeOptionalTables) {
    tables.push({ tag: 'name', data: new Uint8Array(8) });
    tables.push({ tag: 'cvt ', data: new Uint8Array(4) });
  }

  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const headerSize = 12 + tables.length * 16;
  let total = headerSize;
  const tableOffsets: number[] = [];
  for (const t of tables) {
    tableOffsets.push(total);
    total += (t.data.byteLength + 3) & ~3;
  }

  const sfnt = new Uint8Array(total);
  writeU32(sfnt, 0, 0x00010000);
  writeU16(sfnt, 4, tables.length);
  for (let i = 0; i < tables.length; i += 1) {
    const t = tables[i];
    const off = tableOffsets[i] ?? 0;
    if (!t) continue;
    const rec = 12 + i * 16;
    for (let c = 0; c < 4; c += 1) {
      sfnt[rec + c] = t.tag.charCodeAt(c);
    }
    writeU32(sfnt, rec + 8, off);
    writeU32(sfnt, rec + 12, t.data.byteLength);
    sfnt.set(t.data, off);
  }
  return sfnt;
}

describe('pdfTrueType parser, measurer, subsetter, and PDF CMap helpers', () => {
  it('parses short-loca and long-loca fonts, OS/2, post, italic fallback, and idRangeOffset cmap segments', () => {
    // Missing required tables throws
    expect(() => parseTrueTypeFont(new Uint8Array(16))).toThrow(/missing required sfnt tables/i);

    const shortFont = parseTrueTypeFont(
      buildSyntheticTtf({
        shortLoca: true,
        includeOs2: false,
        includePost: false,
        platformZeroOnly: true,
        includeRangeOffsetSegment: true,
      }),
      { italic: true }
    );
    expect(shortFont.metrics.capHeight).toBe(Math.round(800 * 0.72));
    expect(shortFont.metrics.italicAngle).toBe(-12);
    expect(shortFont.metrics.flags).toBe(98);
    expect(shortFont.cmap.get(65)).toBe(1);
    expect(shortFont.cmap.get(68)).toBeUndefined(); // rawGid === 0 skipped
    expect(shortFont.cmap.get(69)).toBe(5);
    expect(shortFont.advanceWidths[5]).toBe(450); // inherited from lastAdvance

    const nonItalicNoPost = parseTrueTypeFont(buildSyntheticTtf({ includeOs2: true, includePost: false }), {
      italic: false,
    });
    expect(nonItalicNoPost.metrics.capHeight).toBe(710);
    expect(nonItalicNoPost.metrics.italicAngle).toBe(0);
    expect(nonItalicNoPost.metrics.flags).toBe(34);

    const withPost = parseTrueTypeFont(buildSyntheticTtf({ includeOs2: true, includePost: true }));
    expect(withPost.metrics.italicAngle).toBe(-12);
  });

  it('measures Unicode widths with and without bmpGid across ASCII, CJK, astral surrogate pairs, and unpaired surrogates', () => {
    const base = parseTrueTypeFont(buildSyntheticTtf());
    // Add an astral codepoint to cmap to test mapped astral lookup too
    const astralCmap = new Map(base.cmap);
    astralCmap.set(0x1f333, 2); // 🌳 -> GID 2 (advance 700)
    const fontWithBmp = { ...base, cmap: astralCmap };
    const { bmpGid: _omitBmp, ...baseWithoutBmp } = base;
    const fontWithoutBmp = { ...baseWithoutBmp, cmap: astralCmap };

    // A(600) + B(700) + 中(CJK=1000) + '?'(unmapped=500) + 🌳(mapped astral=700) + 🚀(unmapped astral=500) + unpaired \uD800(500)
    const sample = 'AB中?🌳🚀\uD800';
    const expected = (600 + 700 + 1000 + 500 + 700 + 500 + 500) * (10 / 1000);
    expect(measureUnicodeTextWidth(fontWithBmp, sample, 10)).toBeCloseTo(expected, 10);
    expect(measureUnicodeTextWidth(fontWithoutBmp, sample, 10)).toBeCloseTo(expected, 10);

    expect(isCjkCodePoint(0x3042)).toBe(true); // Hiragana
    expect(isCjkCodePoint(0x3400)).toBe(true); // Ext A
    expect(isCjkCodePoint(0x4e00)).toBe(true); // CJK Unified
    expect(isCjkCodePoint(0xac00)).toBe(true); // Hangul
    expect(isCjkCodePoint(0xf900)).toBe(true); // CJK Compat
    expect(isCjkCodePoint(0xff10)).toBe(true); // Fullwidth
    expect(isCjkCodePoint(0x0041)).toBe(false);
  });

  it('subsets fonts with composite glyphs (all transform flags) and formats PDF CID widths, ToUnicode CMaps, and UTF-16BE hex', () => {
    const noGlyfFont = parseTrueTypeFont(buildSyntheticTtf({ includeGlyf: false }));
    expect(() => subsetTrueTypeFont(noGlyfFont, new Set([65]))).toThrow(/without glyf table/i);

    // Composite glyph referencing GID 3 and GID 2 with word args, scale, xy-scale, and 2x2 matrix flags
    const font = parseTrueTypeFont(
      buildSyntheticTtf({
        includeOs2: true,
        includePost: true,
        includeOptionalTables: true,
        compositeFlags: [0x0001 | 0x0008, 0x0040, 0x0080],
      })
    );
    const subset = subsetTrueTypeFont(font, new Set([65, 67, 9999]), 'ALDERA');
    expect(subset.subsetTag).toBe('ALDERA');
    // GID 0 (.notdef), GID 1 ('A'), GID 2 (composite component), GID 3 (composite component), GID 4 ('C')
    expect([...subset.oldToNewGid.keys()].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    expect(buildPdfCidWidthsArray(subset)).toBe('[0 [500 600 700 450 450]]');

    // Re-parse the subsetted TTF to verify structural validity
    const reparsed = parseTrueTypeFont(subset.subsetBytes);
    expect(reparsed.metrics.numGlyphs).toBe(5);
    expect(reparsed.cmap.get(65)).toBe(1);
    expect(reparsed.cmap.get(67)).toBe(4);

    // Build ToUnicode CMap with > 100 entries to exercise 100-entry bfchar chunking
    const manyEntries = new Map<number, number>();
    for (let i = 1; i <= 105; i += 1) {
      manyEntries.set(i, 0x0040 + i);
    }
    const cmapStream = buildToUnicodeCmapStream(manyEntries);
    expect(cmapStream).toContain('100 beginbfchar');
    expect(cmapStream).toContain('5 beginbfchar');

    expect(toHex4(0x0041)).toBe('0041');
    expect(encodePdfUtf16BeHex('Hi')).toBe('<FEFF00480069>');
    expect(Array.from(decodeHexToBytes('48 69\n0A'))).toEqual([0x48, 0x69, 0x0a]);
  });
});

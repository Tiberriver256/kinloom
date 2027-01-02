import type { BrowserRenderBinding } from '@kinloom/core';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { inchesToPoints, roundToThousandth } from './geometry.js';
import type {
  BookCompiledPage,
  CompiledBookDocument,
  CoverDimensionsResult,
  PdfBoxPt,
  PdfRendererPort,
} from './types.js';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('latin1');

type PdfFontKey = 'F1' | 'F2' | 'F3' | 'F4';

const WINANSI_MAP: Readonly<Record<number, string>> = {
  8211: '\\226', // en-dash –
  8212: '\\227', // em-dash —
  8216: '\\221', // left single quote ‘
  8217: '\\222', // right single quote ’
  8220: '\\223', // left double quote “
  8221: '\\224', // right double quote ”
  8226: '\\225', // bullet •
  8230: '\\205', // ellipsis …
  183: '\\267', // middle dot ·
  176: '\\260', // degree °
};

/**
 * Escapes text for PDF 1.4 literal strings inside parentheses `(...)` using
 * WinAnsiEncoding octal escapes so archival punctuation (en/em-dashes, smart quotes,
 * bullets, interpuncts, degree signs, and Latin-1 accents) renders natively in Type1 fonts.
 */
export function encodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x5c) {
      out += '\\\\';
    } else if (code === 0x28) {
      out += '\\(';
    } else if (code === 0x29) {
      out += '\\)';
    } else if (code >= 0x20 && code <= 0x7e) {
      out += raw[i];
    } else if (code === 0x0a || code === 0x0d || code === 0x09) {
      out += ' ';
    } else if (WINANSI_MAP[code]) {
      out += WINANSI_MAP[code];
    } else if (code >= 0xa0 && code <= 0xff) {
      out += `\\${code.toString(8).padStart(3, '0')}`;
    } else {
      out += ' ';
    }
  }
  return out;
}

function formatPdfNumber(value: number): string {
  const rounded = roundToThousandth(value);
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

function formatPdfBox(box: PdfBoxPt): string {
  return `[${formatPdfNumber(box.x0)} ${formatPdfNumber(box.y0)} ${formatPdfNumber(box.x1)} ${formatPdfNumber(box.y1)}]`;
}

/**
 * Lightweight Standard-14 AFM width estimator (in points) for Times-Roman/Bold/Italic and Courier.
 */
function charWidthRatio(ch: string, font: PdfFontKey): number {
  if (font === 'F4') {
    return 0.6;
  }
  const boldBoost = font === 'F2' ? 1.02 : font === 'F3' ? 0.97 : 1.0;
  if (ch === ' ') return 0.25 * boldBoost;
  if ("ilIjtfr.,:;!|'`".includes(ch)) return 0.29 * boldBoost;
  if ('()[]-'.includes(ch)) return 0.34 * boldBoost;
  if ('mwMW'.includes(ch)) return 0.88 * boldBoost;
  if ('—–'.includes(ch)) return 0.92 * boldBoost;
  if (ch >= 'A' && ch <= 'Z') return 0.72 * boldBoost;
  if (ch >= '0' && ch <= '9') return 0.5 * boldBoost;
  return 0.49 * boldBoost;
}

function measureTextPt(text: string, font: PdfFontKey, sizePt: number, trackingPt = 0): number {
  if (!text) {
    return 0;
  }
  let width = 0;
  for (const ch of text) {
    width += charWidthRatio(ch, font) * sizePt;
  }
  if (text.length > 1 && trackingPt !== 0) {
    width += (text.length - 1) * trackingPt;
  }
  return width;
}

function wrapTextToWidth(
  text: string,
  font: PdfFontKey,
  sizePt: number,
  maxWidthPt: number,
  trackingPt = 0
): string[] {
  const cleaned = text.replaceAll(/\s+/g, ' ').trim();
  if (!cleaned) {
    return [];
  }
  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else {
      const candidate = `${current} ${word}`;
      if (measureTextPt(candidate, font, sizePt, trackingPt) <= maxWidthPt) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

function drawText(
  ops: string[],
  params: {
    readonly text: string;
    readonly font: PdfFontKey;
    readonly sizePt: number;
    readonly x: number;
    readonly y: number;
    readonly width?: number;
    readonly align?: 'left' | 'center' | 'right';
    readonly trackingPt?: number;
    readonly rgb?: readonly [number, number, number];
  }
): void {
  const tracking = params.trackingPt ?? 0;
  const align = params.align ?? 'left';
  let drawX = params.x;
  if (params.width !== undefined && align !== 'left') {
    const textW = measureTextPt(params.text, params.font, params.sizePt, tracking);
    if (align === 'center') {
      drawX = params.x + (params.width - textW) / 2;
    } else if (align === 'right') {
      drawX = params.x + params.width - textW;
    }
  }
  const [r, g, b] = params.rgb ?? [0.102, 0.114, 0.137];
  ops.push('BT');
  ops.push(`${formatPdfNumber(r)} ${formatPdfNumber(g)} ${formatPdfNumber(b)} rg`);
  ops.push(`/${params.font} ${formatPdfNumber(params.sizePt)} Tf`);
  if (tracking !== 0) {
    ops.push(`${formatPdfNumber(tracking)} Tc`);
  }
  ops.push(`1 0 0 1 ${formatPdfNumber(drawX)} ${formatPdfNumber(params.y)} Tm`);
  ops.push(`(${encodePdfLiteralString(params.text)}) Tj`);
  if (tracking !== 0) {
    ops.push('0 Tc');
  }
  ops.push('ET');
}

function drawDiamondDivider(
  ops: string[],
  centerX: number,
  y: number,
  halfSpanPt: number,
  rgb: readonly [number, number, number] = [0.69, 0.553, 0.341]
): void {
  const [r, g, b] = rgb;
  const d = 3.2;
  ops.push('q');
  ops.push(`${formatPdfNumber(r)} ${formatPdfNumber(g)} ${formatPdfNumber(b)} RG 0.65 w`);
  ops.push(
    `${formatPdfNumber(centerX - halfSpanPt)} ${formatPdfNumber(y)} m ${formatPdfNumber(centerX - 8)} ${formatPdfNumber(y)} l S`
  );
  ops.push(
    `${formatPdfNumber(centerX + 8)} ${formatPdfNumber(y)} m ${formatPdfNumber(centerX + halfSpanPt)} ${formatPdfNumber(y)} l S`
  );
  ops.push(`${formatPdfNumber(r)} ${formatPdfNumber(g)} ${formatPdfNumber(b)} rg`);
  ops.push(
    `${formatPdfNumber(centerX)} ${formatPdfNumber(y + d)} m ${formatPdfNumber(centerX + d)} ${formatPdfNumber(y)} l ${formatPdfNumber(centerX)} ${formatPdfNumber(y - d)} l ${formatPdfNumber(centerX - d)} ${formatPdfNumber(y)} l f`
  );
  ops.push('Q');
}

function drawKinloomMarkVector(
  ops: string[],
  centerX: number,
  centerY: number,
  sizePt: number,
  primaryRgb: readonly [number, number, number] = [0.788, 0.643, 0.361],
  accentRgb: readonly [number, number, number] = [0.961, 0.941, 0.902]
): void {
  const half = sizePt / 2;
  const x0 = centerX - half;
  const y0 = centerY - half;
  const sc = sizePt / 24;
  const px = (v: number) => formatPdfNumber(x0 + v * sc);
  const py = (v: number) => formatPdfNumber(y0 + (24 - v) * sc);
  const [pr, pg, pb] = primaryRgb;
  const [ar, ag, ab] = accentRgb;
  ops.push('q');
  ops.push(`${formatPdfNumber(Math.max(0.8, sizePt * 0.085))} w 1 J`);
  ops.push(`${formatPdfNumber(pr)} ${formatPdfNumber(pg)} ${formatPdfNumber(pb)} RG`);
  ops.push(`${px(8)} ${py(2.5)} m ${px(8)} ${py(13.5)} l ${px(8)} ${py(18.5)} m ${px(8)} ${py(21.5)} l S`);
  ops.push(`${px(16)} ${py(2.5)} m ${px(16)} ${py(5.5)} l ${px(16)} ${py(10.5)} m ${px(16)} ${py(21.5)} l S`);
  ops.push(
    `${px(2.5)} ${py(16)} m ${px(13.5)} ${py(16)} l ${px(18.5)} ${py(16)} m ${px(21.5)} ${py(16)} l S`
  );
  ops.push(`${formatPdfNumber(ar)} ${formatPdfNumber(ag)} ${formatPdfNumber(ab)} RG`);
  ops.push(`${px(2.5)} ${py(8)} m ${px(5.5)} ${py(8)} l ${px(10.5)} ${py(8)} m ${px(21.5)} ${py(8)} l S`);
  ops.push('Q');
}

interface TransferableArrayBuffer {
  transfer?(newByteLength?: number): ArrayBuffer;
}

export interface StampPdfPrepressBoxesOptions {
  readonly allowTransferInputBuffer?: boolean | undefined;
}

const PDF_HEADER_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-

function hasPdfHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PDF_HEADER_BYTES.length) {
    return false;
  }
  for (let i = 0; i < PDF_HEADER_BYTES.length; i += 1) {
    if (bytes[i] !== PDF_HEADER_BYTES[i]) {
      return false;
    }
  }
  return true;
}

function hasPdfEof(bytes: Uint8Array): boolean {
  const tailStart = Math.max(0, bytes.byteLength - 64);
  return TEXT_DECODER.decode(bytes.subarray(tailStart)).trimEnd().endsWith('%%EOF');
}

function findAsciiSequence(bytes: Uint8Array, start: number, end: number, needle: string): number {
  const needleLen = needle.length;
  if (needleLen === 0 || end - start < needleLen) {
    return -1;
  }
  const first = needle.charCodeAt(0);
  const limit = end - needleLen;
  outer: for (let i = start; i <= limit; i += 1) {
    if (bytes[i] !== first) {
      continue;
    }
    for (let j = 1; j < needleLen; j += 1) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        continue outer;
      }
    }
    return i;
  }
  return -1;
}

interface ParsedPdfXrefTable {
  /** Latest byte offset for each active generation-0 indirect object ID. */
  readonly latestOffsets: Map<number, number>;
}

/**
 * Parses an uncompressed PDF `xref` table chain starting at `startXrefOffset`,
 * following `/Prev` pointers from newest to oldest. Returns `null` if the PDF
 * uses a compressed XRef stream or has malformed/synthetic offsets so callers
 * can safely fall back to sequential scanning.
 */
function parsePdfXrefTable(pdfBytes: Uint8Array, startXrefOffset: number): ParsedPdfXrefTable | null {
  const totalLen = pdfBytes.byteLength;
  const latestOffsets = new Map<number, number>();
  const visitedXrefs = new Set<number>();
  let cursorOffset = startXrefOffset;

  while (cursorOffset >= 0 && cursorOffset < totalLen && !visitedXrefs.has(cursorOffset)) {
    visitedXrefs.add(cursorOffset);
    // Allow optional leading whitespace before `xref`
    let pos = cursorOffset;
    while (
      pos < totalLen &&
      (pdfBytes[pos] === 0x20 || pdfBytes[pos] === 0x0a || pdfBytes[pos] === 0x0d || pdfBytes[pos] === 0x09)
    ) {
      pos += 1;
    }
    if (
      pos + 4 > totalLen ||
      pdfBytes[pos] !== 0x78 || // x
      pdfBytes[pos + 1] !== 0x72 || // r
      pdfBytes[pos + 2] !== 0x65 || // e
      pdfBytes[pos + 3] !== 0x66 // f
    ) {
      return null;
    }
    // Locate the trailer dictionary that terminates this xref table.
    // XRef tables are small ASCII text blocks (20 bytes per object); scan forward
    // in bounded chunks up to 8 MiB max.
    const maxSearchEnd = Math.min(totalLen, pos + 8 * 1024 * 1024);
    const trailerPos = findAsciiSequence(pdfBytes, pos + 4, maxSearchEnd, 'trailer');
    if (trailerPos < 0) {
      return null;
    }
    const xrefText = TEXT_DECODER.decode(pdfBytes.subarray(pos + 4, trailerPos));
    const lines = xrefText.split(/\r?\n/);
    let lineIdx = 0;
    while (lineIdx < lines.length) {
      const line = lines[lineIdx]?.trim() ?? '';
      lineIdx += 1;
      if (line.length === 0) {
        continue;
      }
      const subMatch = /^(\d+)\s+(\d+)$/.exec(line);
      if (!subMatch) {
        return null;
      }
      const firstId = Number(subMatch[1]);
      const count = Number(subMatch[2]);
      if (
        !Number.isSafeInteger(firstId) ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        lineIdx + count > lines.length
      ) {
        return null;
      }
      for (let i = 0; i < count; i += 1) {
        const entryLine = lines[lineIdx + i]?.trim() ?? '';
        const entryMatch = /^(\d{10})\s+(\d{5})\s+([nf])$/.exec(entryLine);
        if (!entryMatch) {
          return null;
        }
        if (entryMatch[3] === 'n' && entryMatch[2] === '00000') {
          const objId = firstId + i;
          const byteOffset = Number(entryMatch[1]);
          if (byteOffset <= 0 || byteOffset >= totalLen) {
            return null;
          }
          if (!latestOffsets.has(objId)) {
            latestOffsets.set(objId, byteOffset);
          }
        }
      }
      lineIdx += count;
    }

    // Parse trailer slice for `/Prev`
    const trailerEnd = Math.min(totalLen, trailerPos + 4096);
    const trailerText = TEXT_DECODER.decode(pdfBytes.subarray(trailerPos, trailerEnd));
    const prevMatch = /\/Prev\s+(\d+)/.exec(trailerText);
    if (!prevMatch) {
      break;
    }
    cursorOffset = Number(prevMatch[1]);
  }

  if (latestOffsets.size === 0) {
    return null;
  }
  return { latestOffsets };
}

/**
 * Reads only the indirect object header/dictionary at `offset`, stopping immediately
 * before `stream` or right after `endobj` so multi-megabyte binary image payloads
 * are never touched or decoded.
 */
function readPdfObjectHeaderAt(
  pdfBytes: Uint8Array,
  objId: number,
  offset: number
): { readonly header: string; readonly hasStream: boolean; readonly matched: boolean } {
  const totalLen = pdfBytes.byteLength;
  const maxEnd = Math.min(totalLen, offset + 16384);
  const streamIdx = findAsciiSequence(pdfBytes, offset, maxEnd, 'stream');
  const endObjIdx = findAsciiSequence(pdfBytes, offset, streamIdx >= 0 ? streamIdx : maxEnd, 'endobj');
  let sliceEnd: number;
  let hasStream = false;
  if (endObjIdx >= 0 && (streamIdx < 0 || endObjIdx < streamIdx)) {
    sliceEnd = endObjIdx + 6;
  } else if (streamIdx >= 0) {
    sliceEnd = streamIdx;
    hasStream = true;
  } else {
    sliceEnd = maxEnd;
  }
  const header = TEXT_DECODER.decode(pdfBytes.subarray(offset, sliceEnd));
  const prefixMatch = /^\s*(\d+)\s+0\s+obj\b/.exec(header);
  if (!prefixMatch || Number(prefixMatch[1]) !== objId) {
    return { header: '', hasStream: false, matched: false };
  }
  return { header, hasStream, matched: true };
}

/**
 * Stamps exact PDF /BleedBox and /TrimBox entries into every /Type /Page dictionary
 * of a Chromium/Playwright-generated PDF. Uses O(objects) `xref` table seeks to skip
 * multi-megabyte binary image streams completely, falling back to 64 KiB overlapping
 * byte windows only when an uncompressed `xref` table has non-standard offsets.
 */
export function stampPdfPrepressBoxes(
  pdfBytes: Uint8Array,
  bleedBox: PdfBoxPt,
  trimBox: PdfBoxPt,
  options?: StampPdfPrepressBoxesOptions
): Uint8Array {
  if (pdfBytes.byteLength < 32 || !hasPdfHeader(pdfBytes)) {
    return pdfBytes;
  }
  const tailWindow = TEXT_DECODER.decode(pdfBytes.subarray(Math.max(0, pdfBytes.byteLength - 4096)));
  const startxrefMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tailWindow);
  const lastTrailerIdx = tailWindow.lastIndexOf('trailer');
  const trailerSlice =
    lastTrailerIdx >= 0
      ? tailWindow.slice(lastTrailerIdx)
      : tailWindow.slice(Math.max(0, tailWindow.length - 1024));
  const sizeMatch = /\/Size\s+(\d+)/.exec(trailerSlice);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(trailerSlice);
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(trailerSlice);
  const idMatch = /\/ID\s*(\[[\s\S]*?\])/.exec(trailerSlice);
  if (!startxrefMatch || !sizeMatch || !rootMatch) {
    return pdfBytes;
  }

  const prevXref = Number(startxrefMatch[1]);
  const size = Number(sizeMatch[1]);
  const rootRef = rootMatch[1] ?? '1 0 R';
  const boxes = `/BleedBox ${formatPdfBox(bleedBox)} /TrimBox ${formatPdfBox(trimBox)}`;

  const seenObjIds = new Set<number>();
  const updates: Array<{ id: number; body: string }> = [];

  const maybeCollectObjectUpdate = (id: number, dict: string): void => {
    if (seenObjIds.has(id)) {
      return;
    }
    if (/\/Type\s*\/Page\b(?!s)/.test(dict) && /\/MediaBox\s*\[/.test(dict) && !/\/TrimBox\b/.test(dict)) {
      seenObjIds.add(id);
      const updatedDict = dict.replace(/(\/MediaBox\s*\[[^\]]+\])/, `$1 ${boxes}`);
      updates.push({ id, body: updatedDict });
    } else if (/\/Marked\s+true\b/.test(dict) && /\/Suspects\s+false\b/.test(dict)) {
      // ISO 32000-1 Table 321 defaults /Suspects to false when omitted; omitting explicit `/Suspects false`
      // preserves Tagged PDF compliance while silencing Poppler <= 23.08's Catalog::getMarkInfo boolean bug.
      seenObjIds.add(id);
      const cleanedMarkDict = dict.replace(/\s*\/Suspects\s+false\b/g, '');
      updates.push({ id, body: cleanedMarkDict });
    }
  };

  // Fast path: jump straight to the `xref` table at `prevXref` and inspect only
  // non-stream object headers (skips all multi-megabyte binary image streams).
  const parsedXref = parsePdfXrefTable(pdfBytes, prevXref);
  let xrefFastPathSucceeded = false;
  if (parsedXref) {
    xrefFastPathSucceeded = true;
    const singleObjRe = /^\s*(\d+)\s+0\s+obj\b\s*(<<[\s\S]*>>)\s*endobj\b/;
    for (const [objId, objOffset] of parsedXref.latestOffsets) {
      const inspected = readPdfObjectHeaderAt(pdfBytes, objId, objOffset);
      if (!inspected.matched) {
        xrefFastPathSucceeded = false;
        updates.length = 0;
        seenObjIds.clear();
        break;
      }
      if (inspected.hasStream) {
        continue;
      }
      if (!inspected.header.includes('/Page') && !inspected.header.includes('/Suspects')) {
        continue;
      }
      const m = singleObjRe.exec(inspected.header);
      if (m?.[2]) {
        maybeCollectObjectUpdate(objId, m[2]);
      }
    }
  }

  if (!xrefFastPathSucceeded) {
    let hasXrefTable = false;
    const XREF_SCAN_CHUNK = 65536;
    const XREF_SCAN_OVERLAP = 16;
    for (let end = pdfBytes.byteLength; end > 0; end -= XREF_SCAN_CHUNK - XREF_SCAN_OVERLAP) {
      const start = Math.max(0, end - XREF_SCAN_CHUNK);
      if (TEXT_DECODER.decode(pdfBytes.subarray(start, end)).includes('\nxref\n')) {
        hasXrefTable = true;
        break;
      }
      if (start === 0) {
        break;
      }
    }
    if (!hasXrefTable) {
      return pdfBytes;
    }

    const PAGE_SCAN_CHUNK = 65536;
    const PAGE_SCAN_OVERLAP = 16384;
    for (let offset = 0; offset < pdfBytes.byteLength; offset += PAGE_SCAN_CHUNK - PAGE_SCAN_OVERLAP) {
      const end = Math.min(pdfBytes.byteLength, offset + PAGE_SCAN_CHUNK);
      const windowText = TEXT_DECODER.decode(pdfBytes.subarray(offset, end));
      if (windowText.includes('/Page') || windowText.includes('/Suspects')) {
        const pageObjRe =
          /(\d+)\s+0\s+obj\b\s*(<<(?:(?!\bendobj\b|\bobj\b|\bstream\b)[\s\S])*?>>)\s*endobj\b/g;
        let m: RegExpExecArray | null = pageObjRe.exec(windowText);
        while (m !== null) {
          maybeCollectObjectUpdate(Number(m[1]), m[2] ?? '');
          m = pageObjRe.exec(windowText);
        }
      }
      if (end === pdfBytes.byteLength) {
        break;
      }
    }
  }

  if (updates.length === 0) {
    return pdfBytes;
  }

  updates.sort((a, b) => a.id - b.id);
  const oldByteLength = pdfBytes.byteLength;
  let cursor = oldByteLength;
  const encodedParts: Uint8Array[] = [];
  const pushUtf8 = (str: string): void => {
    const bytes = TEXT_ENCODER.encode(str);
    encodedParts.push(bytes);
    cursor += bytes.byteLength;
  };
  pushUtf8('\n');
  const xrefEntries: Array<{ id: number; offset: number }> = [];
  for (const upd of updates) {
    xrefEntries.push({ id: upd.id, offset: cursor });
    pushUtf8(`${upd.id} 0 obj\n${upd.body}\nendobj\n`);
  }
  const newXrefOffset = cursor;
  const trailerLines: string[] = ['xref\n'];
  for (const entry of xrefEntries) {
    trailerLines.push(`${entry.id} 1\n${String(entry.offset).padStart(10, '0')} 00000 n \n`);
  }
  const infoPart = infoMatch?.[1] ? ` /Info ${infoMatch[1]}` : '';
  const idPart = idMatch?.[1] ? ` /ID ${idMatch[1].replace(/\s+/g, ' ')}` : '';
  trailerLines.push(
    `trailer\n<< /Size ${size} /Root ${rootRef}${infoPart}${idPart} /Prev ${prevXref} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`
  );
  pushUtf8(trailerLines.join(''));

  const totalAppendLen = encodedParts.reduce((sum, arr) => sum + arr.byteLength, 0);
  const appendBytes = new Uint8Array(totalAppendLen);
  let writeOff = 0;
  for (const partBytes of encodedParts) {
    appendBytes.set(partBytes, writeOff);
    writeOff += partBytes.byteLength;
  }
  const newByteLength = oldByteLength + appendBytes.byteLength;
  const backingBuffer = pdfBytes.buffer as ArrayBuffer & TransferableArrayBuffer;
  if (
    options?.allowTransferInputBuffer &&
    pdfBytes.byteOffset === 0 &&
    oldByteLength === backingBuffer.byteLength &&
    typeof backingBuffer.transfer === 'function'
  ) {
    const grownBuffer = backingBuffer.transfer(newByteLength);
    const combined = new Uint8Array(grownBuffer);
    combined.set(appendBytes, oldByteLength);
    return combined;
  }

  const combined = new Uint8Array(newByteLength);
  combined.set(pdfBytes, 0);
  combined.set(appendBytes, oldByteLength);
  return combined;
}

interface PdfPageSpec {
  readonly mediaBox: PdfBoxPt;
  readonly bleedBox: PdfBoxPt;
  readonly trimBox: PdfBoxPt;
  readonly contentStream: string;
}

function buildPdfDocumentBytes(params: {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly pages: readonly PdfPageSpec[];
}): Uint8Array {
  const objects: string[] = [];
  const addObject = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObject('');
  const pagesId = addObject('');
  const infoId = addObject(
    `<< /Title (${encodePdfLiteralString(params.title)}) /Author (${encodePdfLiteralString(params.author)}) /Subject (${encodePdfLiteralString(params.subject)}) /Creator (Kinloom Archival Press ${encodePdfLiteralString(KINLOOM_SERVER_VERSION)}) /Producer (Kinloom Pure-TS Prepress PDF Engine) >>`
  );
  const fontSerifId = addObject(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>'
  );
  const fontSerifBoldId = addObject(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>'
  );
  const fontSerifItalicId = addObject(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>'
  );
  const fontMonoId = addObject(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'
  );

  const fontDict = `<< /F1 ${fontSerifId} 0 R /F2 ${fontSerifBoldId} 0 R /F3 ${fontSerifItalicId} 0 R /F4 ${fontMonoId} 0 R >>`;
  const pageObjectIds: number[] = [];

  for (const page of params.pages) {
    const streamBytes = TEXT_ENCODER.encode(page.contentStream);
    const contentId = addObject(
      `<< /Length ${streamBytes.byteLength} >>\nstream\n${page.contentStream}\nendstream`
    );
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox ${formatPdfBox(page.mediaBox)} /BleedBox ${formatPdfBox(page.bleedBox)} /TrimBox ${formatPdfBox(page.trimBox)} /Resources << /Font ${fontDict} >> /Contents ${contentId} 0 R >>`
    );
    pageObjectIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Count ${pageObjectIds.length} /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] >>`;

  const chunks: string[] = ['%PDF-1.4\n%KinloomArchivalPDF\n'];
  const offsets: number[] = [0];
  let byteOffset = TEXT_ENCODER.encode(chunks[0] ?? '').byteLength;

  for (let i = 0; i < objects.length; i += 1) {
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    offsets.push(byteOffset);
    chunks.push(entry);
    byteOffset += TEXT_ENCODER.encode(entry).byteLength;
  }

  const xrefStart = byteOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  chunks.push(xrefLines.join(''), trailer);
  return TEXT_ENCODER.encode(chunks.join(''));
}

function buildInteriorPageStream(doc: CompiledBookDocument, page: BookCompiledPage): string {
  const geom = doc.report.interiorGeometry;
  const w = geom.bleedWidthPt;
  const h = geom.bleedHeightPt;
  const isVerso = page.pageNumber % 2 === 0;
  const innerMarginPt = inchesToPoints(geom.bleedIn + Math.max(geom.insideGutterIn, 0.875));
  const outerMarginPt = inchesToPoints(geom.bleedIn + 0.725);
  const topMarginPt = inchesToPoints(geom.bleedIn + 0.78);
  const bottomMarginPt = inchesToPoints(geom.bleedIn + 0.96);

  const leftX = isVerso ? outerMarginPt : innerMarginPt;
  const rightX = w - (isVerso ? innerMarginPt : outerMarginPt);
  const contentW = rightX - leftX;
  const centerX = leftX + contentW / 2;
  const topY = h - topMarginPt;
  const bottomY = bottomMarginPt;
  const folioY = inchesToPoints(geom.bleedIn + 0.52);

  const NAVY: readonly [number, number, number] = [0.106, 0.165, 0.29];
  const GOLD: readonly [number, number, number] = [0.541, 0.42, 0.243];
  const MUTED: readonly [number, number, number] = [0.361, 0.333, 0.286];
  const INK: readonly [number, number, number] = [0.102, 0.114, 0.137];

  const ops: string[] = [];

  // Archival paper background (#FCF9F2) across full bleed canvas
  ops.push('q');
  ops.push('0.988 0.976 0.949 rg');
  ops.push(`0 0 ${formatPdfNumber(w)} ${formatPdfNumber(h)} re f`);
  ops.push('Q');

  if (page.kind === 'blank-verso') {
    return ops.join('\n');
  }

  const suppressHead =
    page.suppressRunningHead ??
    (page.kind === 'half-title' ||
      page.kind === 'frontispiece' ||
      page.kind === 'title' ||
      page.kind === 'copyright' ||
      page.kind === 'dedication' ||
      page.kind === 'chapter-opener' ||
      page.kind === 'colophon');

  const suppressFolio =
    page.suppressFolio ??
    (page.kind === 'half-title' ||
      page.kind === 'frontispiece' ||
      page.kind === 'title' ||
      page.kind === 'copyright' ||
      page.kind === 'dedication' ||
      page.kind === 'colophon');

  // Mirrored Single-Title Running Head (Times-Roman tracked small caps, NEVER Courier)
  if (!suppressHead) {
    const headY = h - inchesToPoints(geom.bleedIn + 0.48);
    ops.push('0.831 0.784 0.706 RG 0.45 w');
    ops.push(
      `${formatPdfNumber(leftX)} ${formatPdfNumber(headY - 6)} m ${formatPdfNumber(rightX)} ${formatPdfNumber(headY - 6)} l S`
    );
    const headLabel = (isVerso ? doc.report.title : page.sectionTitle).toUpperCase();
    drawText(ops, {
      text: headLabel,
      font: 'F1',
      sizePt: 7.5,
      x: leftX,
      y: headY,
      width: contentW,
      align: isVerso ? 'left' : 'right',
      trackingPt: 1.1,
      rgb: MUTED,
    });
  }

  // Dedicated Page-Kind Renderers
  if (page.kind === 'half-title') {
    const anchorY = h * 0.62;
    const wrapped = wrapTextToWidth(page.heading || doc.report.title, 'F1', 24, contentW * 0.8);
    let y = anchorY;
    for (const line of wrapped) {
      drawText(ops, {
        text: line,
        font: 'F1',
        sizePt: 24,
        x: leftX,
        y,
        width: contentW,
        align: 'center',
        rgb: NAVY,
      });
      y -= 30;
    }
    drawDiamondDivider(ops, centerX, y - 6, 42);
  } else if (page.kind === 'title') {
    // Double-rule archival border
    ops.push('q');
    ops.push('0.831 0.784 0.706 RG 0.8 w');
    ops.push(
      `${formatPdfNumber(leftX)} ${formatPdfNumber(bottomY)} ${formatPdfNumber(contentW)} ${formatPdfNumber(topY - bottomY)} re S`
    );
    ops.push('0.69 0.553 0.341 RG 0.45 w');
    ops.push(
      `${formatPdfNumber(leftX + 5)} ${formatPdfNumber(bottomY + 5)} ${formatPdfNumber(contentW - 10)} ${formatPdfNumber(topY - bottomY - 10)} re S`
    );
    ops.push('Q');

    drawText(ops, {
      text: `${doc.report.familyName.toUpperCase()} · ARCHIVAL MONOGRAPH`,
      font: 'F1',
      sizePt: 8.5,
      x: leftX,
      y: topY - 56,
      width: contentW,
      align: 'center',
      trackingPt: 1.8,
      rgb: GOLD,
    });

    const titleWrapped = wrapTextToWidth(doc.report.title, 'F2', 28, contentW - 80);
    let ty = h * 0.58;
    for (const l of titleWrapped) {
      drawText(ops, {
        text: l,
        font: 'F2',
        sizePt: 28,
        x: leftX,
        y: ty,
        width: contentW,
        align: 'center',
        rgb: NAVY,
      });
      ty -= 34;
    }
    drawDiamondDivider(ops, centerX, ty - 4, 48);

    const subWrapped = wrapTextToWidth(doc.report.subtitle, 'F3', 12.5, contentW - 120);
    let sy = ty - 28;
    for (const l of subWrapped) {
      drawText(ops, {
        text: l,
        font: 'F3',
        sizePt: 12.5,
        x: leftX,
        y: sy,
        width: contentW,
        align: 'center',
        rgb: MUTED,
      });
      sy -= 17;
    }

    drawText(ops, {
      text: 'KINLOOM ARCHIVAL PRESS',
      font: 'F1',
      sizePt: 8.5,
      x: leftX,
      y: bottomY + 50,
      width: contentW,
      align: 'center',
      trackingPt: 1.8,
      rgb: NAVY,
    });
    drawText(ops, {
      text: `${doc.report.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition'} · ${doc.report.generatedAt.slice(0, 4)}`,
      font: 'F3',
      sizePt: 8.5,
      x: leftX,
      y: bottomY + 34,
      width: contentW,
      align: 'center',
      rgb: MUTED,
    });
  } else if (page.kind === 'copyright' || page.kind === 'dedication' || page.kind === 'colophon') {
    const isDed = page.kind === 'dedication';
    const isCol = page.kind === 'colophon';
    let y = isDed ? h * 0.58 : isCol ? h * 0.56 : bottomY + 165;
    if (isCol) {
      drawText(ops, {
        text: 'COLOPHON',
        font: 'F1',
        sizePt: 9,
        x: leftX,
        y: y + 26,
        width: contentW,
        align: 'center',
        trackingPt: 2.0,
        rgb: GOLD,
      });
      drawDiamondDivider(ops, centerX, y + 10, 38);
    } else if (isDed) {
      drawDiamondDivider(ops, centerX, y + 26, 36);
    }
    const maxW = isDed || isCol ? contentW * 0.72 : contentW * 0.78;
    const startX = isDed || isCol ? leftX + (contentW - maxW) / 2 : leftX;
    for (const rawLine of page.lines) {
      const font: PdfFontKey = isDed ? 'F3' : 'F1';
      const sizePt = isDed ? 12 : 9.2;
      const wrapped = wrapTextToWidth(rawLine, font, sizePt, maxW);
      for (const l of wrapped) {
        drawText(ops, {
          text: l,
          font,
          sizePt,
          x: startX,
          y,
          width: maxW,
          align: isDed || isCol ? 'center' : 'left',
          rgb: INK,
        });
        y -= isDed ? 18 : 13.5;
      }
      y -= 5;
    }
    if (isDed) {
      drawDiamondDivider(ops, centerX, y - 6, 36);
    }
  } else if (page.kind === 'chapter-opener') {
    let y = topY - 64;
    const chKicker = page.sectionTitle.includes('·')
      ? (page.sectionTitle.split('·')[0] ?? 'CHAPTER').trim().toUpperCase()
      : 'CHAPTER';
    drawText(ops, {
      text: chKicker,
      font: 'F1',
      sizePt: 9,
      x: leftX,
      y: y + 26,
      width: contentW,
      align: 'center',
      trackingPt: 2.2,
      rgb: GOLD,
    });
    const titleWrapped = wrapTextToWidth(page.heading, 'F2', 24, contentW - 40);
    for (const tl of titleWrapped) {
      drawText(ops, {
        text: tl,
        font: 'F2',
        sizePt: 24,
        x: leftX,
        y,
        width: contentW,
        align: 'center',
        rgb: NAVY,
      });
      y -= 28;
    }
    y += 10;
    y -= 20;
    drawDiamondDivider(ops, centerX, y, 48);
    y -= 22;
    if (page.subtitle) {
      drawText(ops, {
        text: page.subtitle,
        font: 'F3',
        sizePt: 11,
        x: leftX,
        y,
        width: contentW,
        align: 'center',
        rgb: MUTED,
      });
      y -= 28;
    }
    // Render subject roster in balanced 2 columns
    if (page.lines.length > 0) {
      ops.push('0.831 0.784 0.706 RG 0.5 w');
      ops.push(
        `${formatPdfNumber(leftX)} ${formatPdfNumber(y + 8)} m ${formatPdfNumber(rightX)} ${formatPdfNumber(y + 8)} l S`
      );
      y -= 10;
      const colGap = 28;
      const colW = (contentW - colGap) / 2;
      const perCol = Math.ceil(page.lines.length / 2);
      for (let i = 0; i < page.lines.length; i += 1) {
        const colIdx = i < perCol ? 0 : 1;
        const rowIdx = colIdx === 0 ? i : i - perCol;
        const ry = y - rowIdx * 13.5;
        if (ry < bottomY + 10) {
          continue;
        }
        const rx = leftX + colIdx * (colW + colGap);
        const wrapped = wrapTextToWidth(page.lines[i] ?? '', 'F1', 9, colW);
        drawText(ops, { text: wrapped[0] ?? '', font: 'F1', sizePt: 9, x: rx, y: ry, rgb: INK });
      }
    }
  } else if (page.kind === 'toc') {
    let y = topY - 14;
    drawText(ops, { text: page.heading, font: 'F2', sizePt: 20, x: leftX, y, rgb: NAVY });
    y -= 18;
    if (page.subtitle) {
      drawText(ops, { text: page.subtitle, font: 'F3', sizePt: 10.5, x: leftX, y, rgb: MUTED });
      y -= 14;
    }
    ops.push('0.831 0.784 0.706 RG 0.6 w');
    ops.push(
      `${formatPdfNumber(leftX)} ${formatPdfNumber(y)} m ${formatPdfNumber(rightX)} ${formatPdfNumber(y)} l S`
    );
    y -= 22;

    for (const raw of page.lines) {
      if (y < bottomY + 12) {
        break;
      }
      const parts = raw.split(/\s{2,}/);
      const label = parts[0] ?? raw;
      const folio = parts[1] ?? '';
      drawText(ops, { text: label, font: 'F1', sizePt: 10, x: leftX, y, rgb: INK });
      if (folio) {
        drawText(ops, {
          text: folio,
          font: 'F2',
          sizePt: 10,
          x: leftX,
          y,
          width: contentW,
          align: 'right',
          rgb: NAVY,
        });
        const labelW = measureTextPt(label, 'F1', 10);
        const folioW = measureTextPt(folio, 'F2', 10);
        const dotStart = leftX + labelW + 8;
        const dotEnd = rightX - folioW - 8;
        if (dotEnd > dotStart + 12) {
          ops.push('q 0.72 0.68 0.60 RG 0.5 w [1 3] 0 d');
          ops.push(
            `${formatPdfNumber(dotStart)} ${formatPdfNumber(y + 2)} m ${formatPdfNumber(dotEnd)} ${formatPdfNumber(y + 2)} l S Q`
          );
        }
      }
      y -= 17;
    }
  } else {
    // 2-column archival layout for biographies, endnotes, gazetteer, index, overview, plates, notes-ledger
    let y = topY - 12;
    if (page.heading) {
      drawText(ops, { text: page.heading, font: 'F2', sizePt: 18, x: leftX, y, rgb: NAVY });
      y -= 16;
    }
    if (page.subtitle) {
      drawText(ops, { text: page.subtitle, font: 'F3', sizePt: 10, x: leftX, y, rgb: MUTED });
      y -= 12;
    }
    ops.push('0.831 0.784 0.706 RG 0.55 w');
    ops.push(
      `${formatPdfNumber(leftX)} ${formatPdfNumber(y)} m ${formatPdfNumber(rightX)} ${formatPdfNumber(y)} l S`
    );
    y -= 16;

    if (page.kind === 'notes-ledger') {
      ops.push('0.831 0.784 0.706 RG 0.5 w');
      for (let ly = y; ly >= bottomY + 12; ly -= 28) {
        ops.push(
          `${formatPdfNumber(leftX)} ${formatPdfNumber(ly)} m ${formatPdfNumber(rightX)} ${formatPdfNumber(ly)} l S`
        );
      }
    } else {
      // Reserve footnote height accurately via word wrapping (Times-Roman 7.5pt, NEVER clipped!)
      const wrappedFootnotes: string[] = [];
      for (const fn of page.footnotes) {
        wrappedFootnotes.push(...wrapTextToWidth(fn, 'F1', 7.5, contentW - 14));
      }
      const fnHeight = wrappedFootnotes.length > 0 ? wrappedFootnotes.length * 10 + 16 : 0;
      const colBottomY = bottomY + fnHeight;

      const useTwoCols = page.lines.length > 4 && contentW >= 420;
      const colGap = 24;
      const colW = useTwoCols ? (contentW - colGap) / 2 : contentW;
      const bodyFontSize = page.kind === 'endnotes' || page.kind === 'index' ? 8.4 : 9.2;
      const lineStep = page.kind === 'endnotes' || page.kind === 'index' ? 11.2 : 12.6;

      // Group lines into atomic blocks (each entry/paragraph stays together — zero mid-entry column splits!)
      interface AtomicBlock {
        readonly lines: Array<{ text: string; indent: number; bold: boolean; isKeyLine: boolean }>;
        readonly height: number;
      }
      const blocks: AtomicBlock[] = [];
      for (const rawLine of page.lines) {
        if (rawLine === '') {
          blocks.push({ lines: [], height: 7 });
          continue;
        }
        const isSubhead =
          (rawLine.endsWith(':') && rawLine.length < 44 && !rawLine.startsWith('•')) ||
          (page.kind === 'biography' && /\(\d{4}–\d{4}\)$/.test(rawLine) && rawLine.length < 60);
        const isKeyLine =
          page.kind === 'biography' &&
          /^(?:Lifespan|Primary Place|Parents|Biological Parents|Adoptive Parents|Spouse):/.test(rawLine);
        const isHanging =
          page.kind === 'endnotes' ||
          rawLine.startsWith('• ') ||
          /^\d+\.\s/.test(rawLine) ||
          /^\[\d+\]\s/.test(rawLine);
        const hangIndent = isHanging ? 12 : 0;
        const wrapped = wrapTextToWidth(rawLine, isSubhead ? 'F2' : 'F1', bodyFontSize, colW - hangIndent);
        const lines = wrapped.map((wl, idx) => ({
          text: wl,
          indent: idx > 0 ? hangIndent : 0,
          bold: isSubhead,
          isKeyLine: isKeyLine && idx === 0,
        }));
        blocks.push({ lines, height: lines.length * lineStep + (isSubhead ? 3 : 2) });
      }
      if (page.kind === 'biography') {
        let lastKeyIdx = -1;
        for (let bi = 0; bi < blocks.length; bi += 1) {
          if (blocks[bi]?.lines[0]?.isKeyLine) lastKeyIdx = bi;
        }
        if (lastKeyIdx >= 0 && lastKeyIdx < blocks.length - 1) {
          blocks.splice(lastKeyIdx + 1, 0, { lines: [], height: 8 });
        }
      }

      // Compute non-dropping 2-column split point: NEVER exceed available column height in Col 1!
      const availColH = Math.max(80, y - colBottomY);
      let splitBlockIdx = blocks.length;
      if (useTwoCols) {
        const chronoIdx =
          page.kind === 'biography'
            ? blocks.findIndex((b) => b.lines[0]?.text === 'Chronological Life Events:')
            : -1;
        if (chronoIdx > 0) {
          splitBlockIdx = chronoIdx;
        } else {
          const totalH = blocks.reduce((sum, b) => sum + b.height, 0);
          const targetCol1H = Math.min(availColH - 4, totalH / 2 + 12);
          let acc = 0;
          splitBlockIdx = blocks.length;
          for (let bi = 0; bi < blocks.length; bi += 1) {
            const bh = blocks[bi]?.height ?? 0;
            if (bi > 0 && acc + bh > targetCol1H) {
              splitBlockIdx = bi;
              break;
            }
            acc += bh;
          }
        }
      }

      const drawColumnBlocks = (colBlocks: readonly AtomicBlock[], colIdx: number): void => {
        let curY = y;
        for (const blk of colBlocks) {
          if (blk.lines.length === 0) {
            curY -= blk.height;
            continue;
          }
          if (curY - blk.height < colBottomY) {
            break;
          }
          for (const item of blk.lines) {
            const x = leftX + colIdx * (colW + colGap) + item.indent;
            if (page.kind === 'index') {
              const parts = item.text.split(/\s{2,}/);
              if (parts.length >= 2) {
                const term = parts[0] ?? '';
                const pg = parts[1] ?? '';
                drawText(ops, { text: term, font: 'F1', sizePt: bodyFontSize, x, y: curY, rgb: INK });
                drawText(ops, {
                  text: pg,
                  font: 'F2',
                  sizePt: bodyFontSize,
                  x,
                  y: curY,
                  width: colW,
                  align: 'right',
                  rgb: NAVY,
                });
                const tw = measureTextPt(term, 'F1', bodyFontSize);
                const pw = measureTextPt(pg, 'F2', bodyFontSize);
                if (colW - tw - pw > 14) {
                  ops.push('q 0.72 0.68 0.60 RG 0.5 w [1 3] 0 d');
                  ops.push(
                    `${formatPdfNumber(x + tw + 6)} ${formatPdfNumber(curY + 2)} m ${formatPdfNumber(x + colW - pw - 6)} ${formatPdfNumber(curY + 2)} l S Q`
                  );
                }
                curY -= lineStep;
                continue;
              }
            }
            if (item.isKeyLine && item.text.includes(':')) {
              const colonIdx = item.text.indexOf(':');
              const keyPart = item.text.slice(0, colonIdx + 1);
              const valPart = item.text.slice(colonIdx + 1);
              drawText(ops, { text: keyPart, font: 'F2', sizePt: bodyFontSize, x, y: curY, rgb: NAVY });
              const keyW = measureTextPt(keyPart, 'F2', bodyFontSize);
              drawText(ops, {
                text: valPart,
                font: 'F1',
                sizePt: bodyFontSize,
                x: x + keyW,
                y: curY,
                rgb: INK,
              });
            } else {
              drawText(ops, {
                text: item.text,
                font: item.bold ? 'F2' : 'F1',
                sizePt: bodyFontSize,
                x,
                y: curY,
                rgb: item.bold ? NAVY : INK,
              });
            }
            curY -= lineStep;
          }
          curY -= 2;
        }
      };

      drawColumnBlocks(blocks.slice(0, splitBlockIdx), 0);
      if (useTwoCols && splitBlockIdx < blocks.length) {
        const midX = leftX + colW + colGap / 2;
        ops.push('0.855 0.824 0.769 RG 0.5 w');
        ops.push(
          `${formatPdfNumber(midX)} ${formatPdfNumber(y + 4)} m ${formatPdfNumber(midX)} ${formatPdfNumber(colBottomY + 4)} l S`
        );
        drawColumnBlocks(blocks.slice(splitBlockIdx), 1);
      }

      // Draw wrapped footnotes cleanly at foot
      if (wrappedFootnotes.length > 0) {
        const fnRuleY = bottomY + fnHeight - 6;
        ops.push('0.831 0.784 0.706 RG 0.45 w');
        ops.push(
          `${formatPdfNumber(leftX)} ${formatPdfNumber(fnRuleY)} m ${formatPdfNumber(rightX)} ${formatPdfNumber(fnRuleY)} l S`
        );
        let fy = fnRuleY - 10;
        for (const fl of wrappedFootnotes) {
          drawText(ops, { text: fl, font: 'F1', sizePt: 7.5, x: leftX, y: fy, rgb: MUTED });
          fy -= 10;
        }
      }
    }
  }

  // Folio (outer-edge mirrored OR centered drop folio; strictly >= 0.52in from trim)
  if (!suppressFolio) {
    const folioLabel = page.displayFolio ?? String(page.pageNumber);
    drawText(ops, {
      text: folioLabel,
      font: 'F1',
      sizePt: 9,
      x: leftX,
      y: folioY,
      width: contentW,
      align: page.isDropFolio ? 'center' : isVerso ? 'left' : 'right',
      rgb: MUTED,
    });
  }

  return ops.join('\n');
}

function buildCoverSpreadStream(doc: CompiledBookDocument, dims: CoverDimensionsResult): string {
  const w = dims.totalWidthPt;
  const h = dims.totalHeightPt;
  const wrapPt = inchesToPoints(dims.wrapAllowanceIn);
  const spinePt = inchesToPoints(dims.spineWidthIn);
  const trimWPt = (w - 2 * wrapPt - spinePt) / 2;
  const trimHPt = h - 2 * wrapPt;

  const backX = wrapPt;
  const spineX = wrapPt + trimWPt;
  const frontX = spineX + spinePt;

  const GOLD: readonly [number, number, number] = [0.788, 0.643, 0.361];
  const GOLD_MUTED: readonly [number, number, number] = [0.62, 0.498, 0.278];
  const IVORY: readonly [number, number, number] = [0.961, 0.941, 0.902];
  const PARCHMENT: readonly [number, number, number] = [0.839, 0.812, 0.761];

  const ops: string[] = [];

  // Full-bleed archival indigo cloth background (#162235)
  ops.push('q');
  ops.push('0.114 0.176 0.267 rg');
  ops.push(`0 0 ${formatPdfNumber(w)} ${formatPdfNumber(h)} re f`);
  ops.push('Q');

  // Hinge-compensated Front Cover Double-Rule Mitered Gold Frame
  const hingePt = 32;
  const outerPadPt = 45;
  const fX0 = frontX + hingePt;
  const fY0 = wrapPt + outerPadPt;
  const fW = trimWPt - hingePt - outerPadPt;
  const fH = trimHPt - 2 * outerPadPt;
  const fCenterX = fX0 + fW / 2;

  ops.push('q');
  ops.push('0.788 0.643 0.361 RG 1.5 w');
  ops.push(
    `${formatPdfNumber(fX0)} ${formatPdfNumber(fY0)} ${formatPdfNumber(fW)} ${formatPdfNumber(fH)} re S`
  );
  ops.push('0.62 0.498 0.278 RG 0.55 w');
  ops.push(
    `${formatPdfNumber(fX0 + 6)} ${formatPdfNumber(fY0 + 6)} ${formatPdfNumber(fW - 12)} ${formatPdfNumber(fH - 12)} re S`
  );
  // 4 Mitered Gold Corner Ornaments
  ops.push('0.788 0.643 0.361 RG 1.0 w');
  const cs = 10;
  for (const [cx, cy] of [
    [fX0, fY0],
    [fX0 + fW - cs, fY0],
    [fX0, fY0 + fH - cs],
    [fX0 + fW - cs, fY0 + fH - cs],
  ] as const) {
    ops.push(`${formatPdfNumber(cx)} ${formatPdfNumber(cy)} ${cs} ${cs} re S`);
  }
  // Centered diamond crest near top
  const crestY = fY0 + fH - 86;
  const cr = 18;
  ops.push('0.62 0.498 0.278 RG 0.7 w');
  ops.push(
    `${formatPdfNumber(fCenterX)} ${formatPdfNumber(crestY + cr)} m ${formatPdfNumber(fCenterX + cr)} ${formatPdfNumber(crestY)} l ${formatPdfNumber(fCenterX)} ${formatPdfNumber(crestY - cr)} l ${formatPdfNumber(fCenterX - cr)} ${formatPdfNumber(crestY)} l h S`
  );
  ops.push(
    `${formatPdfNumber(fCenterX - 66)} ${formatPdfNumber(crestY)} m ${formatPdfNumber(fCenterX - cr - 10)} ${formatPdfNumber(crestY)} l S`
  );
  ops.push(
    `${formatPdfNumber(fCenterX + cr + 10)} ${formatPdfNumber(crestY)} m ${formatPdfNumber(fCenterX + 66)} ${formatPdfNumber(crestY)} l S`
  );
  ops.push('Q');
  drawKinloomMarkVector(ops, fCenterX, crestY, 18, GOLD, IVORY);

  // Front Cover Centered Typography
  drawText(ops, {
    text: `${doc.report.familyName.toUpperCase()} · ARCHIVAL MONOGRAPH`,
    font: 'F1',
    sizePt: 8.5,
    x: fX0 + 24,
    y: fY0 + fH - 44,
    width: fW - 48,
    align: 'center',
    trackingPt: 2.0,
    rgb: GOLD,
  });

  const titleLines = wrapTextToWidth(doc.report.title, 'F2', 28, fW - 96);
  let titleY = fY0 + fH * 0.56;
  for (const tl of titleLines) {
    drawText(ops, {
      text: tl,
      font: 'F2',
      sizePt: 28,
      x: fX0 + 24,
      y: titleY,
      width: fW - 48,
      align: 'center',
      rgb: IVORY,
    });
    titleY -= 34;
  }

  drawDiamondDivider(ops, fCenterX, titleY - 4, 48, GOLD);

  const subLines = wrapTextToWidth(doc.report.subtitle, 'F3', 12.5, fW - 110);
  let subY = titleY - 28;
  for (const sl of subLines) {
    drawText(ops, {
      text: sl,
      font: 'F3',
      sizePt: 12.5,
      x: fX0 + 24,
      y: subY,
      width: fW - 48,
      align: 'center',
      rgb: PARCHMENT,
    });
    subY -= 17;
  }

  drawText(ops, {
    text: 'KINLOOM ARCHIVAL PRESS',
    font: 'F1',
    sizePt: 8.5,
    x: fX0 + 24,
    y: fY0 + 42,
    width: fW - 48,
    align: 'center',
    trackingPt: 2.0,
    rgb: GOLD,
  });
  drawText(ops, {
    text: `ARCHIVAL EDITION · ${doc.report.generatedAt.slice(0, 4)}`,
    font: 'F1',
    sizePt: 7.5,
    x: fX0 + 24,
    y: fY0 + 26,
    width: fW - 48,
    align: 'center',
    trackingPt: 1.6,
    rgb: GOLD_MUTED,
  });

  // Back Cover Editorial Frame, Summary, Stats & Protected Barcode Quiet Zone
  const bX0 = backX + outerPadPt;
  const bY0 = wrapPt + 27;
  const bW = trimWPt - outerPadPt - hingePt;
  const bH = trimHPt - outerPadPt - 27;

  ops.push('q');
  ops.push('0.62 0.498 0.278 RG 0.65 w');
  ops.push(
    `${formatPdfNumber(bX0)} ${formatPdfNumber(bY0)} ${formatPdfNumber(bW)} ${formatPdfNumber(bH)} re S`
  );
  ops.push('Q');

  const bx = bX0 + 42;
  const bw = bW - 84;
  let by = bY0 + bH - 54;
  drawText(ops, {
    text: 'ABOUT THIS ARCHIVE',
    font: 'F1',
    sizePt: 8.5,
    x: bx,
    y: by,
    trackingPt: 2.0,
    rgb: GOLD,
  });
  by -= 22;
  drawText(ops, { text: doc.report.title, font: 'F3', sizePt: 15, x: bx, y: by, rgb: IVORY });
  by -= 12;
  ops.push('0.788 0.643 0.361 RG 0.7 w');
  ops.push(
    `${formatPdfNumber(bx)} ${formatPdfNumber(by)} m ${formatPdfNumber(bx + 48)} ${formatPdfNumber(by)} l S`
  );
  by -= 22;

  const summaryProse = `This hardcover archival monograph preserves ${doc.report.counts.includedPeople} documented lives, ${doc.report.counts.includedEvents} life events, ${doc.report.counts.includedPlaces} historic localities, and ${doc.report.counts.includedSources} archival sources of the ${doc.report.familyName} archive.`;
  for (const sl of wrapTextToWidth(summaryProse, 'F1', 10, bw)) {
    drawText(ops, { text: sl, font: 'F1', sizePt: 10, x: bx, y: by, rgb: PARCHMENT });
    by -= 15;
  }

  // 4-column Archival Inventory Ledger anchored cleanly at vertical midpoint
  by = bY0 + bH * 0.46;
  ops.push('0.62 0.498 0.278 RG 0.5 w');
  ops.push(
    `${formatPdfNumber(bx)} ${formatPdfNumber(by)} m ${formatPdfNumber(bx + bw)} ${formatPdfNumber(by)} l S`
  );
  by -= 24;
  const statItems = [
    { num: String(doc.report.counts.includedPeople), label: 'DOCUMENTED LIVES' },
    { num: String(doc.report.counts.includedEvents), label: 'LIFE EVENTS' },
    { num: String(doc.report.counts.includedMedia), label: 'ARCHIVAL PLATES' },
    { num: String(doc.report.counts.includedSources), label: 'ARCHIVAL SOURCES' },
  ];
  const statColW = bw / 4;
  statItems.forEach((st, idx) => {
    const sx = bx + idx * statColW;
    drawText(ops, { text: st.num, font: 'F2', sizePt: 17, x: sx, y: by, rgb: GOLD });
    drawText(ops, {
      text: st.label,
      font: 'F1',
      sizePt: 6.5,
      x: sx,
      y: by - 13,
      trackingPt: 0.9,
      rgb: PARCHMENT,
    });
  });
  by -= 26;
  ops.push('0.62 0.498 0.278 RG 0.5 w');
  ops.push(
    `${formatPdfNumber(bx)} ${formatPdfNumber(by)} m ${formatPdfNumber(bx + bw)} ${formatPdfNumber(by)} l S`
  );

  // Bottom-left colophon strictly clear of the right-hand barcode zone
  const barcodeLeftX = inchesToPoints(dims.barcodeClearanceIn.xIn);
  const colophonMaxW = Math.max(180, barcodeLeftX - bx - 24);
  drawKinloomMarkVector(ops, bx + 6, bY0 + 65, 11, GOLD, IVORY);
  drawText(ops, {
    text: 'KINLOOM ARCHIVAL PRESS',
    font: 'F1',
    sizePt: 8,
    x: bx + 18,
    y: bY0 + 62,
    trackingPt: 1.6,
    rgb: GOLD,
  });
  let cy = bY0 + 46;
  for (const cl of wrapTextToWidth(doc.report.colophonNotice, 'F3', 8.2, colophonMaxW)) {
    drawText(ops, { text: cl, font: 'F3', sizePt: 8.2, x: bx, y: cy, rgb: PARCHMENT });
    cy -= 11.5;
  }

  // Spine: Raised-band gold head/tail rules + Top-to-Bottom US/UK standard centered serif title
  const bandX0 = spineX + spinePt * 0.16;
  const bandX1 = spineX + spinePt * 0.84;
  ops.push('q');
  ops.push('0.788 0.643 0.361 RG 1.4 w');
  ops.push(
    `${formatPdfNumber(bandX0)} ${formatPdfNumber(fY0 + fH)} m ${formatPdfNumber(bandX1)} ${formatPdfNumber(fY0 + fH)} l S`
  );
  ops.push(
    `${formatPdfNumber(bandX0)} ${formatPdfNumber(fY0)} m ${formatPdfNumber(bandX1)} ${formatPdfNumber(fY0)} l S`
  );
  ops.push('0.62 0.498 0.278 RG 0.55 w');
  ops.push(
    `${formatPdfNumber(bandX0)} ${formatPdfNumber(fY0 + fH - 3.5)} m ${formatPdfNumber(bandX1)} ${formatPdfNumber(fY0 + fH - 3.5)} l S`
  );
  ops.push(
    `${formatPdfNumber(bandX0)} ${formatPdfNumber(fY0 + 3.5)} m ${formatPdfNumber(bandX1)} ${formatPdfNumber(fY0 + 3.5)} l S`
  );
  ops.push('Q');

  if (dims.allowSpineText) {
    const spineLabel = doc.report.title.toUpperCase();
    const spineSize =
      spinePt >= 64
        ? Math.min(13.5, Math.max(11.5, spinePt * 0.16))
        : Math.max(7.5, Math.min(10, dims.maxSpineTextHeightIn * 36));
    const spineTextW = measureTextPt(spineLabel, 'F2', spineSize, 1.1);
    const spineStartY = wrapPt + (trimHPt + spineTextW) / 2;
    const spineBaselineX = spineX + (spinePt - spineSize * 0.52) / 2;
    drawKinloomMarkVector(ops, spineX + spinePt / 2, fY0 + 26, spinePt >= 64 ? 16 : 11, GOLD, IVORY);
    ops.push('BT');
    ops.push('0.961 0.941 0.902 rg');
    ops.push(`/F2 ${formatPdfNumber(spineSize)} Tf`);
    ops.push('1.1 Tc');
    // Top-to-bottom US/UK trade hardcover rotation matrix [0 -1 1 0 x y]
    ops.push(`0 -1 1 0 ${formatPdfNumber(spineBaselineX)} ${formatPdfNumber(spineStartY)} Tm`);
    ops.push(`(${encodePdfLiteralString(spineLabel)}) Tj`);
    ops.push('0 Tc');
    ops.push('ET');
  }

  return ops.join('\n');
}

/**
 * Pure-TypeScript deterministic PDF 1.4 renderer with zero native binaries or headless browser dependencies.
 * Runs identically in Node CLI and Cloudflare Workers isolates while stamping exact MediaBox, BleedBox,
 * and TrimBox coordinates on every page.
 */
export function createDeterministicPdfRenderer(): PdfRendererPort {
  return {
    adapterKind: 'deterministic-pdf',
    async renderInterior(doc: CompiledBookDocument): Promise<Uint8Array> {
      const geom = doc.report.interiorGeometry;
      const pageSpecs: PdfPageSpec[] = doc.pages.map((page) => ({
        mediaBox: geom.mediaBoxPt,
        bleedBox: geom.bleedBoxPt,
        trimBox: geom.trimBoxPt,
        contentStream: buildInteriorPageStream(doc, page),
      }));
      return buildPdfDocumentBytes({
        title: doc.report.title,
        author: doc.report.familyName,
        subject: doc.report.colophonNotice,
        pages: pageSpecs,
      });
    },
    async renderCover(
      doc: CompiledBookDocument,
      overrideCoverDimensions?: CoverDimensionsResult
    ): Promise<Uint8Array> {
      const dims = overrideCoverDimensions ?? doc.report.coverDimensions;
      const wrapPt = inchesToPoints(dims.wrapAllowanceIn);
      const mediaBox: PdfBoxPt = { x0: 0, y0: 0, x1: dims.totalWidthPt, y1: dims.totalHeightPt };
      const trimBox: PdfBoxPt = {
        x0: wrapPt,
        y0: wrapPt,
        x1: roundToThousandth(dims.totalWidthPt - wrapPt),
        y1: roundToThousandth(dims.totalHeightPt - wrapPt),
      };
      return buildPdfDocumentBytes({
        title: `${doc.report.title} — Hardcover Casewrap Cover`,
        author: doc.report.familyName,
        subject: `SKU ${dims.providerSku} · Spine ${dims.spineWidthIn}\u00A0in.`,
        pages: [
          {
            mediaBox,
            bleedBox: mediaBox,
            trimBox,
            contentStream: buildCoverSpreadStream(doc, dims),
          },
        ],
      });
    },
  };
}

export interface InspectedPdfPrepress {
  readonly validHeader: boolean;
  readonly validEof: boolean;
  readonly byteLength: number;
  readonly pageCount: number;
  readonly embeddedImageCount: number;
  readonly mediaBoxPt: PdfBoxPt | null;
  readonly bleedBoxPt: PdfBoxPt | null;
  readonly trimBoxPt: PdfBoxPt | null;
  readonly rawText: string;
}

function parseLastPdfBox(raw: string, boxName: 'MediaBox' | 'BleedBox' | 'TrimBox'): PdfBoxPt | null {
  const re = new RegExp(
    `\\/${boxName}\\s*\\[\\s*(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s*\\]`,
    'g'
  );
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null = re.exec(raw);
  while (m !== null) {
    lastMatch = m;
    m = re.exec(raw);
  }
  if (!lastMatch) {
    return null;
  }
  return {
    x0: Number(lastMatch[1]),
    y0: Number(lastMatch[2]),
    x1: Number(lastMatch[3]),
    y1: Number(lastMatch[4]),
  };
}

/**
 * Inspects a PDF binary for header/EOF validity, exact page count, and PDF prepress boxes.
 * Uses O(objects) `xref` table seeks to skip multi-megabyte binary image streams and
 * decodes `rawText` lazily only when a caller explicitly reads it.
 */
export function inspectPdfPrepress(bytes: Uint8Array): InspectedPdfPrepress {
  const validHeader = hasPdfHeader(bytes);
  const validEof = hasPdfEof(bytes);
  let cachedRawText: string | undefined;
  const getRawText = (): string => {
    if (cachedRawText === undefined) {
      cachedRawText = TEXT_DECODER.decode(bytes);
    }
    return cachedRawText;
  };

  if (validHeader && bytes.byteLength >= 32) {
    const tailWindow = TEXT_DECODER.decode(bytes.subarray(Math.max(0, bytes.byteLength - 4096)));
    const startxrefMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tailWindow);
    if (startxrefMatch) {
      const parsedXref = parsePdfXrefTable(bytes, Number(startxrefMatch[1]));
      if (parsedXref) {
        const sortedEntries = Array.from(parsedXref.latestOffsets.entries()).sort((a, b) => a[1] - b[1]);
        const seenPageObjIds = new Set<number>();
        let embeddedImageCount = 0;
        let mediaBoxPt: PdfBoxPt | null = null;
        let bleedBoxPt: PdfBoxPt | null = null;
        let trimBoxPt: PdfBoxPt | null = null;
        let fastPathOk = true;

        for (let i = 0; i < sortedEntries.length; i += 1) {
          const entry = sortedEntries[i];
          if (!entry) {
            continue;
          }
          const [objId, objOffset] = entry;
          const inspected = readPdfObjectHeaderAt(bytes, objId, objOffset);
          if (!inspected.matched) {
            fastPathOk = false;
            break;
          }
          const hdr = inspected.header;
          if (!inspected.hasStream && hdr.includes('/Page') && /\/Type\s*\/Page\b(?!s)/.test(hdr)) {
            seenPageObjIds.add(objId);
          }
          if (hdr.includes('/Image')) {
            const imgMatches = hdr.match(/\/Subtype\s*\/Image\b/g);
            if (imgMatches) {
              embeddedImageCount += imgMatches.length;
            }
          }
          if (hdr.includes('Box')) {
            const mb = parseLastPdfBox(hdr, 'MediaBox');
            if (mb) {
              mediaBoxPt = mb;
            }
            const bb = parseLastPdfBox(hdr, 'BleedBox');
            if (bb) {
              bleedBoxPt = bb;
            }
            const tb = parseLastPdfBox(hdr, 'TrimBox');
            if (tb) {
              trimBoxPt = tb;
            }
          }
        }

        if (fastPathOk) {
          return {
            validHeader,
            validEof,
            byteLength: bytes.byteLength,
            pageCount: seenPageObjIds.size,
            embeddedImageCount,
            mediaBoxPt,
            bleedBoxPt,
            trimBoxPt,
            get rawText(): string {
              return getRawText();
            },
          };
        }
      }
    }
  }

  const raw = getRawText();
  const seenPageObjIds = new Set<number>();
  const pageObjRe = /(\d+)\s+0\s+obj\b\s*(<<(?:(?!\bendobj\b|\bobj\b|\bstream\b)[\s\S])*?>>)\s*endobj\b/g;
  let objMatch: RegExpExecArray | null = pageObjRe.exec(raw);
  while (objMatch !== null) {
    const objId = Number(objMatch[1]);
    const dict = objMatch[2] ?? '';
    if (/\/Type\s*\/Page\b(?!s)/.test(dict)) {
      seenPageObjIds.add(objId);
    }
    objMatch = pageObjRe.exec(raw);
  }
  const pageMatches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = seenPageObjIds.size > 0 ? seenPageObjIds.size : pageMatches ? pageMatches.length : 0;
  const embeddedImageMatches = raw.match(/\/Subtype\s*\/Image\b/g);
  const embeddedImageCount = embeddedImageMatches ? embeddedImageMatches.length : 0;

  return {
    validHeader,
    validEof,
    byteLength: bytes.byteLength,
    pageCount,
    embeddedImageCount,
    mediaBoxPt: parseLastPdfBox(raw, 'MediaBox'),
    bleedBoxPt: parseLastPdfBox(raw, 'BleedBox'),
    trimBoxPt: parseLastPdfBox(raw, 'TrimBox'),
    rawText: raw,
  };
}

export const CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE = '2026-03-24';

export type CloudflareBrowserBinding = BrowserRenderBinding;

export interface CloudflareBrowserBindingPdfRendererOptions {
  readonly binding: CloudflareBrowserBinding;
}

export function isCloudflareBrowserQuickActionBinding(value: unknown): value is CloudflareBrowserBinding {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { quickAction?: unknown }).quickAction === 'function'
  );
}

function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export interface CloudflareBrowserPdfRendererOptions {
  readonly accountId: string;
  readonly apiToken: string;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

const TRANSIENT_BROWSER_HTTP_STATUSES = new Set([429, 502, 503, 504]);

function isTransientBrowserStatus(status: number): boolean {
  return TRANSIENT_BROWSER_HTTP_STATUSES.has(status);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildCloudflareBrowserPdfPayload(html: string, widthIn: number, heightIn: number) {
  return {
    html,
    gotoOptions: { waitUntil: 'load', timeout: 60000 },
    pdfOptions: {
      preferCSSPageSize: true,
      printBackground: true,
      width: `${widthIn}in`,
      height: `${heightIn}in`,
      margin: { top: '0in', right: '0in', bottom: '0in', left: '0in' },
    },
  };
}

/**
 * Cloudflare Browser Rendering PDF adapter (works in Cloudflare Workers and Node).
 * Calls POST /accounts/{accountId}/browser-rendering/pdf with preferCSSPageSize=true.
 */
export function createCloudflareBrowserPdfRenderer(
  options: CloudflareBrowserPdfRendererOptions
): PdfRendererPort {
  const baseUrl = trimTrailingSlashes(options.apiBaseUrl ?? 'https://api.cloudflare.com/client/v4');
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function renderHtmlToPdf(html: string, widthIn: number, heightIn: number): Promise<Uint8Array> {
    const endpoint = `${baseUrl}/accounts/${encodeURIComponent(options.accountId)}/browser-rendering/pdf`;
    let payloadJson: string | null = JSON.stringify(
      buildCloudflareBrowserPdfPayload(html, widthIn, heightIn)
    );
    let lastStatus = 0;
    let lastDetail = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiToken}`,
          'content-type': 'application/json',
        },
        body: payloadJson,
      });
      if (res.ok) {
        payloadJson = null;
        return new Uint8Array(await res.arrayBuffer());
      }
      lastStatus = res.status;
      lastDetail = await res.text().catch(() => '');
      if (attempt === 0 && isTransientBrowserStatus(res.status)) {
        await sleepMs(1200);
        continue;
      }
      break;
    }
    throw new Error(
      `Cloudflare Browser Rendering PDF request failed (${lastStatus}): ${lastDetail.slice(0, 240)}`
    );
  }

  return {
    adapterKind: 'cloudflare-browser-rendering',
    async renderInterior(doc: CompiledBookDocument): Promise<Uint8Array> {
      const geom = doc.report.interiorGeometry;
      const rawBytes = await renderHtmlToPdf(doc.interiorHtml, geom.bleedWidthIn, geom.bleedHeightIn);
      return stampPdfPrepressBoxes(rawBytes, geom.bleedBoxPt, geom.trimBoxPt, {
        allowTransferInputBuffer: true,
      });
    },
    async renderCover(
      doc: CompiledBookDocument,
      overrideCoverDimensions?: CoverDimensionsResult
    ): Promise<Uint8Array> {
      const dims = overrideCoverDimensions ?? doc.report.coverDimensions;
      const wrapPt = inchesToPoints(dims.wrapAllowanceIn);
      const bleedBox: PdfBoxPt = { x0: 0, y0: 0, x1: dims.totalWidthPt, y1: dims.totalHeightPt };
      const trimBox: PdfBoxPt = {
        x0: wrapPt,
        y0: wrapPt,
        x1: roundToThousandth(dims.totalWidthPt - wrapPt),
        y1: roundToThousandth(dims.totalHeightPt - wrapPt),
      };
      const rawBytes = await renderHtmlToPdf(doc.coverHtml, dims.totalWidthIn, dims.totalHeightIn);
      return stampPdfPrepressBoxes(rawBytes, bleedBox, trimBox, {
        allowTransferInputBuffer: true,
      });
    },
  };
}

/**
 * Native Cloudflare Workers Browser Run Quick Actions (`env.BROWSER`) PDF adapter.
 * Calls `env.BROWSER.quickAction('pdf', ...)` directly with zero API token configuration
 * (requires Workers `compatibility_date >= "2026-03-24"`).
 */
export function createCloudflareBrowserBindingPdfRenderer(
  options: CloudflareBrowserBindingPdfRendererOptions
): PdfRendererPort {
  async function renderHtmlToPdf(html: string, widthIn: number, heightIn: number): Promise<Uint8Array> {
    if (!isCloudflareBrowserQuickActionBinding(options.binding)) {
      throw new Error(
        `Cloudflare Browser Binding env.BROWSER.quickAction('pdf', ...) is not available. Ensure wrangler.jsonc sets compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}".`
      );
    }

    let payload: Record<string, unknown> | null = buildCloudflareBrowserPdfPayload(html, widthIn, heightIn);
    let res: Response | null = null;
    let lastStatus = 0;
    let lastDetail = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        res = await options.binding.quickAction('pdf', payload);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (attempt === 0 && /429|rate|timeout|temporar|busy/i.test(detail)) {
          await sleepMs(1200);
          continue;
        }
        throw new Error(
          `Cloudflare Browser Binding env.BROWSER.quickAction('pdf', ...) threw an error (requires compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}"): ${detail.slice(0, 240)}`
        );
      }
      if (res.ok) {
        break;
      }
      lastStatus = res.status;
      lastDetail = await res.text().catch(() => '');
      if (attempt === 0 && isTransientBrowserStatus(res.status)) {
        res = null;
        await sleepMs(1200);
        continue;
      }
      throw new Error(
        `Cloudflare Browser Binding env.BROWSER.quickAction('pdf', ...) failed (${lastStatus}; requires compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}"): ${lastDetail.slice(0, 240)}`
      );
    }
    if (!res) {
      throw new Error(
        `Cloudflare Browser Binding env.BROWSER.quickAction('pdf', ...) failed (${lastStatus}): ${lastDetail.slice(0, 240)}`
      );
    }

    payload = null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!hasPdfMagicBytes(bytes)) {
      throw new Error(
        `Cloudflare Browser Binding env.BROWSER.quickAction('pdf', ...) returned an empty or invalid PDF payload (${bytes.byteLength} bytes; expected %PDF- header with compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}").`
      );
    }
    return bytes;
  }

  return {
    adapterKind: 'cloudflare-browser-binding',
    async renderInterior(doc: CompiledBookDocument): Promise<Uint8Array> {
      const geom = doc.report.interiorGeometry;
      const rawBytes = await renderHtmlToPdf(doc.interiorHtml, geom.bleedWidthIn, geom.bleedHeightIn);
      return stampPdfPrepressBoxes(rawBytes, geom.bleedBoxPt, geom.trimBoxPt, {
        allowTransferInputBuffer: true,
      });
    },
    async renderCover(
      doc: CompiledBookDocument,
      overrideCoverDimensions?: CoverDimensionsResult
    ): Promise<Uint8Array> {
      const dims = overrideCoverDimensions ?? doc.report.coverDimensions;
      const wrapPt = inchesToPoints(dims.wrapAllowanceIn);
      const bleedBox: PdfBoxPt = { x0: 0, y0: 0, x1: dims.totalWidthPt, y1: dims.totalHeightPt };
      const trimBox: PdfBoxPt = {
        x0: wrapPt,
        y0: wrapPt,
        x1: roundToThousandth(dims.totalWidthPt - wrapPt),
        y1: roundToThousandth(dims.totalHeightPt - wrapPt),
      };
      const rawBytes = await renderHtmlToPdf(doc.coverHtml, dims.totalWidthIn, dims.totalHeightIn);
      return stampPdfPrepressBoxes(rawBytes, bleedBox, trimBox, {
        allowTransferInputBuffer: true,
      });
    },
  };
}

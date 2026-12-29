#!/usr/bin/env node
/**
 * Automated PDF Layout Linter & Visual Workbench for Kinloom End-User Documentation Guides.
 * Modeled on Kinloom's Book Publishing `layoutLinter.ts` + `book-preview-workbench.mjs`.
 * Zero external npm dependencies (uses Node built-ins + Typst + Poppler `pdftotext`/`pdftoppm`/`pdfinfo`).
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { findLegacyCapabilityDrift } from '../app/lib/guideChrome.mjs';
import { GUIDE_LAYOUT_SPEC, prepareGuideCompileJobs } from './build-guide-pdfs.mjs';

const execFileAsync = promisify(execFile);

function getDefaultConcurrency() {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : 4;
  return Math.max(1, Math.min(4, cpus));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const runners = Array.from({ length: limit }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function spawnWithInputAsync(bin, args, inputText) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (status) => {
      resolve({
        status,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
    if (inputText !== undefined) {
      child.stdin.end(inputText, 'utf8');
    } else {
      child.stdin.end();
    }
  });
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DOCS_DIR = path.resolve(THIS_DIR, '..');
const DEFAULT_OUT_DIR = path.join(DEFAULT_DOCS_DIR, '.audit-out', 'pdf');

const DEFAULT_THRESHOLDS = Object.freeze({
  minLeadingEm: 0.92,
  minEnumSpacingPt: 11.0,
  minListSpacingPt: 9.0,
  minTocLineGapPt: 3.5,
  minMarginIn: 0.85,
  maxInlineCodeBaselinePt: 0.5,
  marginTolerancePt: 5.0,
  widowFillThreshold: 0.15,
  minTaskPageFill: 0.18,
  maxTaskPageFill: 0.92,
  maxPixelMarginBleedRatio: 0.002,
});

function unescapeXmlEntities(raw) {
  return raw
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&#39;', "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)));
}

function parseAttrNumber(attrs, name) {
  const re = new RegExp(`\\b${name}="([^"]+)"`);
  const match = re.exec(attrs);
  if (!match?.[1]) return 0;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parsePdftotextBboxLayout(xml) {
  const pages = [];
  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/g;
  let pageMatch = pageRe.exec(xml);
  let physicalPage = 0;

  while (pageMatch !== null) {
    physicalPage += 1;
    const pageAttrs = pageMatch[1] ?? '';
    const pageBody = pageMatch[2] ?? '';
    const widthPt = parseAttrNumber(pageAttrs, 'width');
    const heightPt = parseAttrNumber(pageAttrs, 'height');

    const lines = [];
    const lineRe = /<line\b([^>]*)>([\s\S]*?)<\/line>/g;
    let lineMatch = lineRe.exec(pageBody);

    while (lineMatch !== null) {
      const lineAttrs = lineMatch[1] ?? '';
      const lineBody = lineMatch[2] ?? '';
      const words = [];
      const wordRe = /<word\b([^>]*)>([\s\S]*?)<\/word>/g;
      let wordMatch = wordRe.exec(lineBody);

      while (wordMatch !== null) {
        const wAttrs = wordMatch[1] ?? '';
        const wText = unescapeXmlEntities(wordMatch[2] ?? '');
        if (wText.length > 0) {
          words.push({
            xMin: parseAttrNumber(wAttrs, 'xMin'),
            yMin: parseAttrNumber(wAttrs, 'yMin'),
            xMax: parseAttrNumber(wAttrs, 'xMax'),
            yMax: parseAttrNumber(wAttrs, 'yMax'),
            text: wText,
          });
        }
        wordMatch = wordRe.exec(lineBody);
      }

      if (words.length > 0) {
        lines.push({
          xMin: parseAttrNumber(lineAttrs, 'xMin'),
          yMin: parseAttrNumber(lineAttrs, 'yMin'),
          xMax: parseAttrNumber(lineAttrs, 'xMax'),
          yMax: parseAttrNumber(lineAttrs, 'yMax'),
          words,
          text: words.map((w) => w.text).join(' '),
        });
      }
      lineMatch = lineRe.exec(pageBody);
    }

    pages.push({ physicalPage, widthPt, heightPt, lines });
    pageMatch = pageRe.exec(xml);
  }

  return pages;
}

/**
 * Streaming zero-dependency PNG decoder (8-bit RGB / RGBA / Grayscale from `pdftoppm -png`)
 * that measures true visual ink bounds and outer margin cleanliness row-by-row using two
 * scanline buffers instead of allocating a full-page decoded pixel buffer.
 */
function measurePngInkGeometry(pngPath, spec) {
  const pngBuffer = fs.readFileSync(pngPath);
  if (pngBuffer.length < 24 || pngBuffer.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('Invalid PNG header');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;

  while (offset + 8 <= pngBuffer.length) {
    const len = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (type === 'IHDR') {
      width = pngBuffer.readUInt32BE(dataStart);
      height = pngBuffer.readUInt32BE(dataStart + 4);
      bitDepth = pngBuffer[dataStart + 8];
      colorType = pngBuffer[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(pngBuffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6 && colorType !== 0)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * bpp;
  const raw = zlib.inflateSync(idatChunks.length === 1 ? idatChunks[0] : Buffer.concat(idatChunks));

  const pxPerInX = width / spec.paperWidthIn;
  const pxPerInY = height / spec.paperHeightIn;

  const contentLeftPx = Math.floor(spec.marginLeftIn * pxPerInX);
  const contentRightPx = Math.ceil((spec.paperWidthIn - spec.marginRightIn) * pxPerInX);
  const contentTopPx = Math.floor(spec.marginTopIn * pxPerInY);
  const contentBottomPx = Math.ceil((spec.paperHeightIn - spec.marginBottomIn) * pxPerInY);
  const outerSafetyPx = Math.max(4, Math.floor(0.18 * pxPerInX));
  const leftMarginCheckEndPx = Math.max(0, contentLeftPx - Math.ceil(6 * (pxPerInX / 72)));
  const rightMarginCheckStartPx = Math.min(width, contentRightPx + Math.ceil(6 * (pxPerInX / 72)));

  // Check clear dead zone between body bottom and running footer (footer sits at ~30% descent below contentBottom)
  const pxPerPtY = pxPerInY / 72;
  const bottomDeadZoneStartPx = contentBottomPx + Math.ceil(5 * pxPerPtY);
  const bottomDeadZoneEndPx = Math.floor(contentBottomPx + spec.marginBottomIn * 72 * 0.2 * pxPerPtY);
  const maxRow = Math.min(height, Math.max(contentBottomPx, bottomDeadZoneEndPx));

  let inkMinY = null;
  let inkMaxY = null;
  let sideMarginInkPixels = 0;
  let sideMarginTotalPixels = 0;
  let bottomMarginIntrusionPixels = 0;

  let prevRow = new Uint8Array(stride);
  let currRow = new Uint8Array(stride);
  const rowStep = stride + 1;

  for (let y = 0; y < maxRow; y += 1) {
    const rowInStart = y * rowStep;
    const filter = raw[rowInStart];
    const dataStart = rowInStart + 1;

    if (filter === 0) {
      currRow.set(raw.subarray(dataStart, dataStart + stride));
    } else if (filter === 1) {
      for (let x = 0; x < bpp; x += 1) {
        currRow[x] = raw[dataStart + x];
      }
      for (let x = bpp; x < stride; x += 1) {
        currRow[x] = (raw[dataStart + x] + currRow[x - bpp]) & 0xff;
      }
    } else if (filter === 2) {
      for (let x = 0; x < stride; x += 1) {
        currRow[x] = (raw[dataStart + x] + prevRow[x]) & 0xff;
      }
    } else if (filter === 3) {
      for (let x = 0; x < bpp; x += 1) {
        currRow[x] = (raw[dataStart + x] + (prevRow[x] >> 1)) & 0xff;
      }
      for (let x = bpp; x < stride; x += 1) {
        currRow[x] = (raw[dataStart + x] + ((currRow[x - bpp] + prevRow[x]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let x = 0; x < bpp; x += 1) {
        currRow[x] = (raw[dataStart + x] + prevRow[x]) & 0xff;
      }
      for (let x = bpp; x < stride; x += 1) {
        const a = currRow[x - bpp];
        const b = prevRow[x];
        const c = prevRow[x - bpp];
        const p = a + b - c;
        let pa = p - a;
        if (pa < 0) pa = -pa;
        let pb = p - b;
        if (pb < 0) pb = -pb;
        let pc = p - c;
        if (pc < 0) pc = -pc;
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        currRow[x] = (raw[dataStart + x] + pred) & 0xff;
      }
    } else {
      currRow.set(raw.subarray(dataStart, dataStart + stride));
    }

    if (y >= contentTopPx && y < contentBottomPx) {
      let rowHasInk = false;
      if (bpp === 1) {
        for (let x = contentLeftPx; x < contentRightPx; x += 2) {
          if (currRow[x] < 245) {
            rowHasInk = true;
            break;
          }
        }
        for (let x = outerSafetyPx; x < leftMarginCheckEndPx; x += 2) {
          sideMarginTotalPixels += 1;
          if (currRow[x] < 245) sideMarginInkPixels += 1;
        }
        for (let x = rightMarginCheckStartPx; x < width - outerSafetyPx; x += 2) {
          sideMarginTotalPixels += 1;
          if (currRow[x] < 245) sideMarginInkPixels += 1;
        }
      } else {
        const xStep = bpp * 2;
        for (let idx = contentLeftPx * bpp, end = contentRightPx * bpp; idx < end; idx += xStep) {
          if (currRow[idx] < 245 || currRow[idx + 1] < 245 || currRow[idx + 2] < 245) {
            rowHasInk = true;
            break;
          }
        }
        for (let idx = outerSafetyPx * bpp, end = leftMarginCheckEndPx * bpp; idx < end; idx += xStep) {
          sideMarginTotalPixels += 1;
          if (currRow[idx] < 245 || currRow[idx + 1] < 245 || currRow[idx + 2] < 245) {
            sideMarginInkPixels += 1;
          }
        }
        for (
          let idx = rightMarginCheckStartPx * bpp, end = (width - outerSafetyPx) * bpp;
          idx < end;
          idx += xStep
        ) {
          sideMarginTotalPixels += 1;
          if (currRow[idx] < 245 || currRow[idx + 1] < 245 || currRow[idx + 2] < 245) {
            sideMarginInkPixels += 1;
          }
        }
      }
      if (rowHasInk) {
        if (inkMinY === null) inkMinY = y;
        inkMaxY = y;
      }
    } else if (y >= bottomDeadZoneStartPx && y < bottomDeadZoneEndPx) {
      if (bpp === 1) {
        for (let x = contentLeftPx; x < contentRightPx; x += 2) {
          if (currRow[x] < 245) {
            bottomMarginIntrusionPixels += 1;
          }
        }
      } else {
        const xStep = bpp * 2;
        for (let idx = contentLeftPx * bpp, end = contentRightPx * bpp; idx < end; idx += xStep) {
          if (currRow[idx] < 245 || currRow[idx + 1] < 245 || currRow[idx + 2] < 245) {
            bottomMarginIntrusionPixels += 1;
          }
        }
      }
    }

    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }

  const contentHeightPx = Math.max(1, contentBottomPx - contentTopPx);
  const visualFillRatio =
    inkMaxY !== null ? Math.max(0, Math.min(1.25, (inkMaxY - contentTopPx + 1) / contentHeightPx)) : 0;

  return {
    widthPx: width,
    heightPx: height,
    inkMinYPt: inkMinY !== null ? round2((inkMinY / pxPerInY) * 72) : null,
    inkMaxYPt: inkMaxY !== null ? round2((inkMaxY / pxPerInY) * 72) : null,
    visualFillRatio: round4(visualFillRatio),
    sideMarginInkRatio: round4(sideMarginTotalPixels > 0 ? sideMarginInkPixels / sideMarginTotalPixels : 0),
    bottomMarginIntrusionPixels,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

async function queryGuideLayoutReportAsync(typstBin, typstSource, docsDir) {
  const evalRes = await spawnWithInputAsync(
    typstBin,
    ['eval', 'query(<kinloom-guide-layout-report>).first().value', '--in', '-', '--root', docsDir],
    typstSource
  );
  if (evalRes.status === 0) {
    return {
      probes: JSON.parse(evalRes.stdout),
      stderr: (evalRes.stderr ?? '').trim(),
    };
  }
  const res = await spawnWithInputAsync(
    typstBin,
    ['query', '-', '<kinloom-guide-layout-report>', '--field', 'value', '--one', '--root', docsDir],
    typstSource
  );
  const stderr = (res.stderr ?? '').trim();
  if (res.status !== 0) {
    throw new Error(`typst eval/query failed:\n${stderr || res.stdout}`);
  }
  return {
    probes: JSON.parse(res.stdout),
    stderr,
  };
}

function lintTypstSourceGuardrails(typstSource, thresholds) {
  const violations = [];
  const add = (code, severity, message, measured) => {
    violations.push({ code, severity, physicalPage: 0, message, measured });
  };

  const parLeadingMatch = /#set\s+par\([\s\S]*?leading:\s*([0-9.]+)em/.exec(typstSource);
  const leadingEm = parLeadingMatch ? Number.parseFloat(parLeadingMatch[1]) : null;
  if (leadingEm === null || leadingEm < thresholds.minLeadingEm) {
    add(
      'TYPOGRAPHY_GUARDRAIL',
      'error',
      `Body paragraph leading ${leadingEm ?? 'missing'}em is below minimum ${thresholds.minLeadingEm}em.`,
      { leadingEm: leadingEm ?? 'missing', minLeadingEm: thresholds.minLeadingEm }
    );
  }

  const enumBlockMatch = /#set\s+enum\(([\s\S]*?)\n\)/.exec(typstSource);
  const enumSpacingMatch = /#set\s+enum\([\s\S]*?spacing:\s*([0-9.]+)pt/.exec(typstSource);
  const enumSpacingPt = enumSpacingMatch ? Number.parseFloat(enumSpacingMatch[1]) : null;
  if (enumSpacingPt === null || enumSpacingPt < thresholds.minEnumSpacingPt) {
    add(
      'TYPOGRAPHY_GUARDRAIL',
      'error',
      `Numbered list spacing ${enumSpacingPt ?? 'missing'}pt is below minimum ${thresholds.minEnumSpacingPt}pt.`,
      { enumSpacingPt: enumSpacingPt ?? 'missing', minEnumSpacingPt: thresholds.minEnumSpacingPt }
    );
  }
  if (!enumBlockMatch || !/tight:\s*false\b/.test(enumBlockMatch[1])) {
    add(
      'TYPOGRAPHY_GUARDRAIL',
      'error',
      'Numbered list (#set enum) must explicitly set tight: false so step spacing is never collapsed.',
      {}
    );
  }

  const listBlockMatch = /#set\s+list\(([\s\S]*?)\n\)/.exec(typstSource);
  const listSpacingMatch = /#set\s+list\([\s\S]*?spacing:\s*([0-9.]+)pt/.exec(typstSource);
  const listSpacingPt = listSpacingMatch ? Number.parseFloat(listSpacingMatch[1]) : null;
  if (listSpacingPt === null || listSpacingPt < thresholds.minListSpacingPt) {
    add(
      'TYPOGRAPHY_GUARDRAIL',
      'error',
      `Bullet list spacing ${listSpacingPt ?? 'missing'}pt is below minimum ${thresholds.minListSpacingPt}pt.`,
      { listSpacingPt: listSpacingPt ?? 'missing', minListSpacingPt: thresholds.minListSpacingPt }
    );
  }
  if (!listBlockMatch || !/tight:\s*false\b/.test(listBlockMatch[1])) {
    add(
      'TYPOGRAPHY_GUARDRAIL',
      'error',
      'Bullet list (#set list) must explicitly set tight: false so list item spacing is never collapsed.',
      {}
    );
  }

  const marginBlockMatch = /margin:\s*\(([\s\S]*?)\)/.exec(typstSource);
  if (!marginBlockMatch) {
    add('TYPOGRAPHY_GUARDRAIL', 'error', 'Page margin configuration missing in Typst source.', {});
  } else {
    for (const side of ['top', 'bottom', 'left', 'right']) {
      const m = new RegExp(`${side}:\\s*([0-9.]+)in`).exec(marginBlockMatch[1]);
      const val = m ? Number.parseFloat(m[1]) : null;
      if (val === null || val < thresholds.minMarginIn) {
        add(
          'TYPOGRAPHY_GUARDRAIL',
          'error',
          `Page ${side} margin ${val ?? 'missing'}in is below minimum ${thresholds.minMarginIn}in.`,
          { side, valueIn: val ?? 'missing', minMarginIn: thresholds.minMarginIn }
        );
      }
    }
  }

  const baselineMatches = [...typstSource.matchAll(/baseline:\s*([+-]?[0-9.]+)pt/g)];
  for (const bm of baselineMatches) {
    const shift = Math.abs(Number.parseFloat(bm[1]));
    if (shift > thresholds.maxInlineCodeBaselinePt) {
      add(
        'TYPOGRAPHY_GUARDRAIL',
        'error',
        `Inline code baseline shift ${bm[1]}pt exceeds maximum ${thresholds.maxInlineCodeBaselinePt}pt.`,
        { baselinePt: shift, maxInlineCodeBaselinePt: thresholds.maxInlineCodeBaselinePt }
      );
      break;
    }
  }

  if (/#underline\[/.test(typstSource)) {
    add(
      'TYPOGRAPHY_GUARDRAIL',
      'error',
      'Bare #underline[...] found without explicit offset/evade descender protection.',
      {}
    );
  }

  return violations;
}

export function lintExtractedTextHygiene(bboxPages) {
  const violations = [];
  const gmailRe = new RegExp(`[a-z0-9._%+-]+@${['gmail', 'com'].join('\\.')}`, 'i');
  const exportRe = new RegExp(['ancestry', 'export'].join('-'), 'i');
  const rawTypstRe = /#(?:block|box|text|link|par|underline|heading|table|image)\s*[[(]/;
  const rawMarkdownRe = /(?:^|\s)(?:##\s|<Callout\b|<OptionalFeature\b|!\[[^\]]+\]\()/;
  const unresolvedRefRe = /\[\?\]|\{\{[A-Z0-9_:-]+\}\}/;

  for (const page of bboxPages) {
    const fullText = page.lines.map((l) => l.text).join('\n');
    const joinedText = page.lines.map((l) => l.text).join(' ');
    if (gmailRe.test(fullText) || exportRe.test(fullText)) {
      violations.push({
        code: 'PRIVATE_LEAK',
        severity: 'error',
        physicalPage: page.physicalPage,
        message: `Page ${page.physicalPage} matched a private data leak pattern in extracted PDF text.`,
        measured: {},
      });
    }
    if (rawTypstRe.test(fullText)) {
      const m = rawTypstRe.exec(fullText);
      violations.push({
        code: 'RAW_SYNTAX_LEAK',
        severity: 'error',
        physicalPage: page.physicalPage,
        message: `Page ${page.physicalPage} contains leaked raw Typst syntax '${m?.[0]}'.`,
        measured: { token: m?.[0] ?? '' },
      });
    }
    if (rawMarkdownRe.test(fullText)) {
      const m = rawMarkdownRe.exec(fullText);
      violations.push({
        code: 'RAW_SYNTAX_LEAK',
        severity: 'error',
        physicalPage: page.physicalPage,
        message: `Page ${page.physicalPage} contains leaked raw Markdown/MDX syntax '${m?.[0]?.trim()}'.`,
        measured: { token: m?.[0]?.trim() ?? '' },
      });
    }
    if (unresolvedRefRe.test(fullText)) {
      const m = unresolvedRefRe.exec(fullText);
      violations.push({
        code: 'UNRESOLVED_REF',
        severity: 'error',
        physicalPage: page.physicalPage,
        message: `Page ${page.physicalPage} contains unresolved placeholder '${m?.[0]}'.`,
        measured: { token: m?.[0] ?? '' },
      });
    }
    for (const drift of findLegacyCapabilityDrift(joinedText)) {
      violations.push({
        code: 'CAPABILITY_DRIFT',
        severity: 'error',
        physicalPage: page.physicalPage,
        message: `Page ${page.physicalPage} contains banned legacy capability claim '${drift.match}': ${drift.reason}`,
        measured: { ruleId: drift.ruleId, match: drift.match },
      });
    }
  }
  return violations;
}

function buildTaskSpans(probes) {
  const byRoute = new Map();
  for (const p of probes) {
    const v = p.val ?? {};
    if (v.kind === 'task-start' && v.route) {
      byRoute.set(v.route, {
        route: v.route,
        title: v.title ?? v.route,
        part: v.part ?? 1,
        hasScreenshot: Boolean(v.hasScreenshot),
        hasTable: Boolean(v.hasTable),
        startPage: p.physPage,
        endPage: p.physPage,
        endYPt: p.yPt,
      });
    } else if (v.kind === 'task-end' && v.route && byRoute.has(v.route)) {
      const rec = byRoute.get(v.route);
      rec.endPage = Math.max(rec.endPage, p.physPage);
      if (p.physPage === rec.endPage) {
        rec.endYPt = p.yPt;
      }
    }
  }
  return [...byRoute.values()];
}

function buildPdfPngShards(pdfPath, prefixPath, totalPages, dpi, concurrency) {
  if (totalPages <= 0) {
    return [];
  }
  const targetShards = Math.max(1, Math.min(totalPages, concurrency * 2));
  const chunkSize = Math.max(1, Math.ceil(totalPages / targetShards));
  const shards = [];
  for (let start = 1; start <= totalPages; start += chunkSize) {
    const end = Math.min(totalPages, start + chunkSize - 1);
    shards.push({ pdfPath, prefixPath, dpi, start, end });
  }
  return shards;
}

function listRenderedPngs(prefixPath) {
  const dir = path.dirname(prefixPath);
  const base = path.basename(prefixPath);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${base}-`) && f.endsWith('.png'))
    .toSorted((a, b) => {
      const na = Number.parseInt(a.slice(base.length + 1, -4), 10);
      const nb = Number.parseInt(b.slice(base.length + 1, -4), 10);
      return na - nb;
    });
  return files.map((f) => path.join(dir, f));
}

function buildContactSheetJobs({
  typstBin,
  guideSlug,
  guideTitle,
  sansFont,
  pageRecords,
  contactSheetsDir,
  workRootDir,
}) {
  fs.mkdirSync(contactSheetsDir, { recursive: true });
  const pagesPerSheet = 9;
  const cols = 3;
  const jobs = [];

  for (let start = 0; start < pageRecords.length; start += pagesPerSheet) {
    const chunk = pageRecords.slice(start, start + pagesPerSheet);
    const sheetIdx = Math.floor(start / pagesPerSheet) + 1;
    const sheetFile = `contact-sheet-${guideSlug}-${sheetIdx}.png`;
    const sheetPath = path.join(contactSheetsDir, sheetFile);
    const pageRange = `pp. ${chunk[0].physicalPage}–${chunk[chunk.length - 1].physicalPage}`;

    const cells = chunk
      .map((pg) => {
        const relImg = '/' + path.relative(workRootDir, pg.pngPath).replaceAll(path.sep, '/');
        const statusColor = pg.errorCount > 0 ? '#991b1b' : pg.warningCount > 0 ? '#92400e' : '#166534';
        const statusBg = pg.errorCount > 0 ? '#fee2e2' : pg.warningCount > 0 ? '#fef3c7' : '#dcfce7';
        const statusText =
          pg.errorCount > 0
            ? `${pg.errorCount} ERR`
            : pg.warningCount > 0
              ? `${pg.warningCount} WARN`
              : 'PASS';
        const fillPct = `${Math.round(pg.visualFillRatio * 100)}%`;
        const borderColor = pg.errorCount > 0 ? '#b91c1c' : '#d8cfc0';
        return [
          `block(fill: rgb("#fffdf8"), stroke: 0.75pt + rgb("${borderColor}"), radius: 4pt, inset: 5pt)[`,
          `  #grid(columns: (1fr, auto), align: (left + horizon, right + horizon),`,
          `    [#text(size: 7.5pt, weight: "bold", fill: rgb("#23272e"))[p.${pg.physicalPage}] #text(size: 6.8pt, fill: rgb("#5c5549"))[· ${pg.role} · fill ${fillPct}]],`,
          `    [#box(fill: rgb("${statusBg}"), radius: 3pt, inset: (x: 4pt, y: 1.5pt))[#text(size: 6.4pt, weight: "bold", fill: rgb("${statusColor}"))[${statusText}]]]`,
          `  )`,
          `  #v(3pt)`,
          `  #box(stroke: 0.45pt + rgb("#e5dccb"))[#image("${relImg}", width: 100%)]`,
          `]`,
        ].join('\n');
      })
      .join(',\n');

    const typSource = `
#set page(width: 11in, height: auto, margin: 0.35in, fill: rgb("#f6f2e8"))
#set text(font: "${String(sansFont).replaceAll('"', '\\"')}", size: 8pt, fill: rgb("#23272e"))
#grid(columns: (1fr, auto), align: (left + bottom, right + bottom),
  [#text(size: 11pt, weight: "bold")[${guideTitle.replaceAll('"', '\\"')} · Contact Sheet ${sheetIdx}]],
  [#text(size: 8.5pt, fill: rgb("#5c5549"))[${pageRange} (${pageRecords.length} pages total)]],
)
#v(6pt)
#grid(
  columns: (${Array.from({ length: cols }, () => '1fr').join(', ')}),
  column-gutter: 8pt,
  row-gutter: 8pt,
  ${cells}
)
`;
    jobs.push({
      typstBin,
      guideSlug,
      name: `${guideTitle} · Sheet ${sheetIdx} (${pageRange})`,
      filename: sheetFile,
      absPath: sheetPath,
      relativePath: path.relative(workRootDir, sheetPath).replaceAll(path.sep, '/'),
      workRootDir,
      typSource,
    });
  }

  return jobs;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderWorkbenchHtml({ guides, generatedAt }) {
  const totalErrors = guides.reduce((s, g) => s + g.errorCount, 0);
  const totalWarnings = guides.reduce((s, g) => s + g.warningCount, 0);
  const totalPages = guides.reduce((s, g) => s + g.totalPages, 0);
  const statusClass = totalErrors === 0 && totalWarnings === 0 ? 'pass' : totalErrors === 0 ? 'warn' : 'fail';
  const statusLabel =
    totalErrors === 0 && totalWarnings === 0
      ? 'PASS (0 errors, 0 warnings)'
      : `${totalErrors === 0 ? 'WARN' : 'FAIL'} (${totalErrors} errors, ${totalWarnings} warnings)`;

  const sheetCards = guides
    .flatMap((g) => g.contactSheets)
    .map(
      (s) => `<figure class="sheet-card">
      <figcaption><strong>${escapeHtml(s.name)}</strong> · ${(s.bytes / 1024).toFixed(1)} KiB</figcaption>
      <a href="${escapeHtml(s.relativePath)}" target="_blank" rel="noreferrer">
        <img src="${escapeHtml(s.relativePath)}" alt="${escapeHtml(s.name)}" loading="lazy"/>
      </a>
    </figure>`
    )
    .join('\n');

  const guideSections = guides
    .map((g) => {
      const violsByPage = new Map();
      for (const v of g.violations) {
        const list = violsByPage.get(v.physicalPage) ?? [];
        list.push(v);
        violsByPage.set(v.physicalPage, list);
      }

      const violationList =
        g.violations.length === 0
          ? '<p class="ok-note">Zero layout linter errors or warnings detected.</p>'
          : `<ul class="viol-list">${g.violations
              .map(
                (v) =>
                  `<li class="viol-${escapeHtml(v.severity)}"><code>${escapeHtml(v.code)}</code> [${escapeHtml(v.severity)}] ${v.physicalPage > 0 ? `p.${v.physicalPage}` : 'source'}: ${escapeHtml(v.message)}</li>`
              )
              .join('')}</ul>`;

      const pageTiles = g.pages
        .map((pg) => {
          const pViols = violsByPage.get(pg.physicalPage) ?? [];
          const errCount = pViols.filter((v) => v.severity === 'error').length;
          const warnCount = pViols.filter((v) => v.severity === 'warning').length;
          const badge =
            errCount > 0
              ? `<span class="badge fail">${errCount} err</span>`
              : warnCount > 0
                ? `<span class="badge warn">${warnCount} warn</span>`
                : '<span class="badge pass">PASS</span>';
          const fillPct = Math.round(pg.visualFillRatio * 100);
          return `<figure class="page-card ${errCount > 0 ? 'has-error' : warnCount > 0 ? 'has-warn' : ''}">
            <figcaption>
              <div><strong>p.${pg.physicalPage}</strong> ${badge}</div>
              <div class="meta">${escapeHtml(pg.role)} · fill ${fillPct}%${pg.taskTitle ? ` · ${escapeHtml(pg.taskTitle)}` : ''}</div>
            </figcaption>
            <a href="${escapeHtml(pg.relativePath)}" target="_blank" rel="noreferrer">
              <img src="${escapeHtml(pg.relativePath)}" alt="Page ${pg.physicalPage}" loading="lazy"/>
            </a>
          </figure>`;
        })
        .join('\n');

      return `<section class="edition">
        <header class="edition-head">
          <h2>${escapeHtml(g.title)} <code>${escapeHtml(g.filename)}</code></h2>
          <div class="edition-stats">
            <span>Pages: <strong>${g.totalPages}</strong></span>
            <span>Tasks: <strong>${g.taskCount}</strong></span>
            <span>Errors: <strong>${g.errorCount}</strong></span>
            <span>Warnings: <strong>${g.warningCount}</strong></span>
            <span>Min Task Fill: <strong>${g.minTaskFillPct !== null ? `${g.minTaskFillPct}%` : 'n/a'}</strong></span>
            <span>Max Task Fill: <strong>${g.maxTaskFillPct !== null ? `${g.maxTaskFillPct}%` : 'n/a'}</strong></span>
            <span>Orphan Headings: <strong>${g.counts.orphanHeadings}</strong></span>
            <span>Widow Spills: <strong>${g.counts.widowSpills}</strong></span>
            <span>Margin Bleeds: <strong>${g.counts.marginBleeds}</strong></span>
          </div>
        </header>
        ${violationList}
        <div class="page-grid">${pageTiles}</div>
      </section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Kinloom User Guide PDF Layout Linter & Visual Workbench</title>
  <style>
    :root { color-scheme: light; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f6f2e8; color: #23272e; }
    .topbar { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; padding: 16px 24px; background: #23272e; color: #f8f4ea; }
    .topbar h1 { margin: 0; font-size: 18px; letter-spacing: 0.02em; }
    .pill { padding: 4px 12px; border-radius: 999px; font-weight: 700; font-size: 12px; }
    .pill.pass { background: #14532d; color: #dcfce7; }
    .pill.warn { background: #78350f; color: #fef3c7; }
    .pill.fail { background: #7f1d1d; color: #fee2e2; }
    main { max-width: 1480px; margin: 0 auto; padding: 20px 24px 48px; }
    .sheets { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 16px; margin-bottom: 28px; }
    .sheet-card, .page-card { margin: 0; background: #fffdf8; border: 1px solid #d7cbb8; border-radius: 6px; padding: 10px; }
    .page-card.has-error { border-color: #b91c1c; background: #fff5f5; }
    .page-card.has-warn { border-color: #b45309; background: #fffbeb; }
    figure img { width: 100%; height: auto; display: block; border: 1px solid #e5dccb; margin-top: 8px; }
    figcaption { font-size: 13px; }
    .meta { color: #5c5549; font-size: 11px; margin-top: 2px; }
    .edition { margin-top: 32px; }
    .edition-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; border-bottom: 1px solid #cbbda6; padding-bottom: 8px; }
    .edition-head h2 { margin: 0; font-size: 17px; }
    .edition-stats { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: #47423a; }
    .viol-list { background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; padding: 10px 14px 10px 28px; font-size: 13px; color: #7f1d1d; }
    .viol-warning { color: #92400e; }
    .ok-note { color: #166534; font-size: 13px; font-weight: 600; }
    .page-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 14px; margin-top: 12px; }
    .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; margin-left: 6px; }
    .badge.pass { background: #dcfce7; color: #166534; }
    .badge.warn { background: #fef3c7; color: #92400e; }
    .badge.fail { background: #fee2e2; color: #991b1b; }
  </style>
</head>
<body>
  <header class="topbar">
    <div>
      <h1>Kinloom User Guide PDF Layout Linter &amp; Visual Workbench</h1>
      <div style="font-size:12px;opacity:0.82;">Generated ${escapeHtml(generatedAt)} · ${guides.length} guide(s) · ${totalPages} pages · ${totalErrors} errors · ${totalWarnings} warnings</div>
    </div>
    <span class="pill ${statusClass}">${escapeHtml(statusLabel)}</span>
  </header>
  <main>
    <section>
      <h2 style="margin-top:0;font-size:16px;">Contact Sheets (3×3 per sheet)</h2>
      <div class="sheets">${sheetCards}</div>
    </section>
    ${guideSections}
  </main>
</body>
</html>`;
}

export async function verifyGuidePdfs({
  docsDir = DEFAULT_DOCS_DIR,
  outDir = DEFAULT_OUT_DIR,
  typstBin = 'typst',
  dpi = 150,
  thresholds = DEFAULT_THRESHOLDS,
  concurrency = getDefaultConcurrency(),
} = {}) {
  const pagesDir = path.join(outDir, 'pages');
  const contactSheetsDir = path.join(outDir, 'contact-sheets');
  const typstDir = path.join(outDir, 'typst');
  fs.mkdirSync(pagesDir, { recursive: true });
  fs.mkdirSync(contactSheetsDir, { recursive: true });
  fs.mkdirSync(typstDir, { recursive: true });

  // Clean stale PNGs before regenerating so page-count reductions leave no ghosts.
  for (const dir of [pagesDir, contactSheetsDir]) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.png')) {
        fs.unlinkSync(path.join(dir, f));
      }
    }
  }

  // Prepare both Typst sources once, then compile PDFs and evaluate layout probes concurrently.
  const preparedJobs = prepareGuideCompileJobs({ docsDir, outDir, typstBin, emitTypstDir: typstDir });
  const typstTasks = [];
  for (let idx = 0; idx < preparedJobs.length; idx += 1) {
    typstTasks.push({ kind: 'compile', idx, job: preparedJobs[idx] });
    typstTasks.push({ kind: 'query', idx, job: preparedJobs[idx] });
  }

  const compiledItems = new Array(preparedJobs.length);
  const queryResults = new Array(preparedJobs.length);

  await runWithConcurrency(typstTasks, concurrency, async (task) => {
    if (task.kind === 'compile') {
      const compile = await spawnWithInputAsync(
        typstBin,
        ['compile', '--root', docsDir, '-', task.job.pdfPath],
        task.job.typstSource
      );
      const stderr = (compile.stderr ?? '').trim();
      if (compile.status !== 0) {
        throw new Error(`Typst compile failed for ${task.job.filename}:\n${stderr || compile.stdout}`);
      }
      if (/warning:/i.test(stderr)) {
        throw new Error(`Typst emitted warnings for ${task.job.filename}:\n${stderr}`);
      }
      const stat = fs.statSync(task.job.pdfPath);
      if (stat.size < 2048) {
        throw new Error(`Compiled PDF ${task.job.filename} is unexpectedly small (${stat.size} bytes).`);
      }
      compiledItems[task.idx] = { ...task.job, bytes: stat.size };
    } else {
      queryResults[task.idx] = await queryGuideLayoutReportAsync(typstBin, task.job.typstSource, docsDir);
    }
  });

  // Extract bbox layouts concurrently for all compiled editions so page counts are known for pdftoppm sharding.
  const bboxPagesByEdition = await Promise.all(
    compiledItems.map(async (item) => {
      const { stdout: bboxXml } = await execFileAsync('pdftotext', ['-bbox-layout', item.pdfPath, '-'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      return parsePdftotextBboxLayout(bboxXml);
    })
  );

  // Rasterize all PDF pages concurrently via bounded page-range shards across editions.
  const renderShards = [];
  for (let idx = 0; idx < compiledItems.length; idx += 1) {
    const item = compiledItems[idx];
    const slug = item.filename.includes('admin') ? 'admin' : 'family';
    const prefixPath = path.join(pagesDir, slug);
    renderShards.push(
      ...buildPdfPngShards(item.pdfPath, prefixPath, bboxPagesByEdition[idx].length, dpi, concurrency)
    );
  }

  await runWithConcurrency(renderShards, concurrency, async (shard) => {
    try {
      await execFileAsync(
        'pdftoppm',
        [
          '-png',
          '-r',
          String(shard.dpi),
          '-f',
          String(shard.start),
          '-l',
          String(shard.end),
          shard.pdfPath,
          shard.prefixPath,
        ],
        { encoding: 'utf8' }
      );
    } catch (err) {
      throw new Error(
        `pdftoppm failed for ${shard.pdfPath} (pp. ${shard.start}-${shard.end}): ${err.stderr || err.stdout || err.message}`
      );
    }
  });

  const guideDrafts = [];
  const allContactSheetJobs = [];

  for (let editionIdx = 0; editionIdx < compiledItems.length; editionIdx += 1) {
    const item = compiledItems[editionIdx];
    const slug = item.filename.includes('admin') ? 'admin' : 'family';
    const title = item.filename.includes('admin')
      ? 'Kinloom Site Administrator Supplement'
      : 'Kinloom Family Member Guide';

    const violations = [...lintTypstSourceGuardrails(item.typstSource, thresholds)];

    const { probes, stderr: queryStderr } = queryResults[editionIdx];
    if (/warning:/i.test(queryStderr)) {
      violations.push({
        code: 'TYPST_WARNING',
        severity: 'error',
        physicalPage: 0,
        message: `Typst query emitted warnings for ${item.filename}: ${queryStderr}`,
        measured: {},
      });
    }

    const bboxPages = bboxPagesByEdition[editionIdx];
    violations.push(...lintExtractedTextHygiene(bboxPages));

    const pngPaths = listRenderedPngs(path.join(pagesDir, slug));
    if (pngPaths.length !== bboxPages.length) {
      violations.push({
        code: 'PAGE_COUNT_MISMATCH',
        severity: 'error',
        physicalPage: 0,
        message: `Rendered PNG count (${pngPaths.length}) does not match PDF page count (${bboxPages.length}).`,
        measured: { pngCount: pngPaths.length, pdfPages: bboxPages.length },
      });
    }

    const taskSpans = buildTaskSpans(probes);
    const tocStartPage = probes.find((p) => p.val?.kind === 'toc-start')?.physPage ?? 2;
    const tocEndPage = probes.find((p) => p.val?.kind === 'toc-end')?.physPage ?? tocStartPage;
    const partOpenerPages = new Set(
      probes.filter((p) => p.val?.kind === 'part-opener').map((p) => p.physPage)
    );
    const headingsByPage = new Map();
    const contentProbesByPage = new Map();

    for (const p of probes) {
      const k = p.val?.kind;
      if (k === 'heading') {
        const list = headingsByPage.get(p.physPage) ?? [];
        list.push(p);
        headingsByPage.set(p.physPage, list);
      } else if (k === 'figure' || k === 'table' || k === 'callout' || k === 'optional-feature') {
        const list = contentProbesByPage.get(p.physPage) ?? [];
        list.push(p);
        contentProbesByPage.set(p.physPage, list);
      }
    }

    const pageTaskMap = new Map();
    for (const span of taskSpans) {
      for (let pg = span.startPage; pg <= span.endPage; pg += 1) {
        let role = 'task-single';
        if (span.startPage !== span.endPage) {
          if (pg === span.startPage) role = 'task-first';
          else if (pg === span.endPage) role = 'task-final';
          else role = 'task-continuation';
        }
        pageTaskMap.set(pg, { role, span });
      }
    }

    const contentLeftPt = GUIDE_LAYOUT_SPEC.marginLeftIn * 72;
    const contentRightPt = (GUIDE_LAYOUT_SPEC.paperWidthIn - GUIDE_LAYOUT_SPEC.marginRightIn) * 72;
    const contentTopPt = GUIDE_LAYOUT_SPEC.marginTopIn * 72;
    const contentBottomPt = (GUIDE_LAYOUT_SPEC.paperHeightIn - GUIDE_LAYOUT_SPEC.marginBottomIn) * 72;
    const contentHeightPt = contentBottomPt - contentTopPt;

    const counts = {
      orphanHeadings: 0,
      widowSpills: 0,
      marginBleeds: 0,
      overcrowded: 0,
      underfilled: 0,
    };

    const pageRecords = [];

    for (let i = 0; i < bboxPages.length; i += 1) {
      const bboxPage = bboxPages[i];
      const pNum = bboxPage.physicalPage;
      const pngPath = pngPaths[i];
      const pngGeom = pngPath ? measurePngInkGeometry(pngPath, GUIDE_LAYOUT_SPEC) : null;

      let role = 'other';
      let taskTitle = null;
      let taskRoute = null;
      let taskSpan = null;
      if (pNum === 1) {
        role = 'cover';
      } else if (pNum >= tocStartPage && pNum <= tocEndPage) {
        role = 'toc';
      } else if (partOpenerPages.has(pNum)) {
        role = 'part-opener';
      } else if (pageTaskMap.has(pNum)) {
        const assigned = pageTaskMap.get(pNum);
        role = assigned.role;
        taskTitle = assigned.span.title;
        taskRoute = assigned.span.route;
        taskSpan = assigned.span;
      }

      const bodyLines = bboxPage.lines.filter(
        (ln) => ln.yMax > contentTopPt - 2 && ln.yMin < contentBottomPt + 2
      );

      // 1. Word bbox margin bleed check (allow Poppler's full font ascender box on top display headings)
      let wordBleeds = 0;
      for (const ln of bodyLines) {
        const lineHeightPt = ln.yMax - ln.yMin;
        const topAscenderAllowancePt = lineHeightPt > 16 ? 8.5 : thresholds.marginTolerancePt;
        for (const w of ln.words) {
          if (
            w.xMin < contentLeftPt - thresholds.marginTolerancePt ||
            w.xMax > contentRightPt + thresholds.marginTolerancePt ||
            w.yMin < contentTopPt - topAscenderAllowancePt ||
            w.yMax > contentBottomPt + thresholds.marginTolerancePt
          ) {
            wordBleeds += 1;
          }
        }
      }
      if (wordBleeds > 0) {
        counts.marginBleeds += 1;
        violations.push({
          code: 'MARGIN_BLEED',
          severity: 'error',
          physicalPage: pNum,
          message: `Page ${pNum} (${role}) has ${wordBleeds} word(s) outside live content margins.`,
          measured: { wordBleeds, contentLeftPt, contentRightPt, contentTopPt, contentBottomPt },
        });
      }

      // 2. Rendered PNG pixel margin bleed check (catches boxes, lines, or images escaping margins)
      if (
        pngGeom &&
        (pngGeom.sideMarginInkRatio > thresholds.maxPixelMarginBleedRatio ||
          pngGeom.bottomMarginIntrusionPixels > 12)
      ) {
        counts.marginBleeds += 1;
        violations.push({
          code: 'PIXEL_MARGIN_BLEED',
          severity: 'error',
          physicalPage: pNum,
          message: `Page ${pNum} (${role}) has rendered ink intruding into page margins (sideRatio=${pngGeom.sideMarginInkRatio}, bottomPx=${pngGeom.bottomMarginIntrusionPixels}).`,
          measured: {
            sideMarginInkRatio: pngGeom.sideMarginInkRatio,
            bottomMarginIntrusionPixels: pngGeom.bottomMarginIntrusionPixels,
          },
        });
      }

      // 3. Orphan heading check: heading at bottom of page with no following content on same page
      const pageHeadings = headingsByPage.get(pNum) ?? [];
      const pageContentProbes = contentProbesByPage.get(pNum) ?? [];
      for (const h of pageHeadings) {
        const hasLineBelow = bodyLines.some((ln) => ln.yMin > h.yPt + 20);
        const hasBlockBelow = pageContentProbes.some((cp) => cp.yPt > h.yPt + 4);
        if (!hasLineBelow && !hasBlockBelow) {
          counts.orphanHeadings += 1;
          violations.push({
            code: 'ORPHAN_HEADING',
            severity: 'error',
            physicalPage: pNum,
            message: `Page ${pNum} has orphan heading "${h.val?.text ?? ''}" at y=${round2(h.yPt)}pt with no following body content.`,
            measured: { headingText: h.val?.text ?? '', yPt: round2(h.yPt) },
          });
        }
      }

      const textMaxY = bodyLines.length > 0 ? Math.max(...bodyLines.map((l) => l.yMax)) : contentTopPt;
      const textFillRatio = round4(Math.max(0, (textMaxY - contentTopPt) / contentHeightPt));
      const visualFillRatio = pngGeom ? pngGeom.visualFillRatio : textFillRatio;

      // 4. Widow spill check on trailing pages of multi-page tasks
      if (role === 'task-final' && visualFillRatio < thresholds.widowFillThreshold) {
        counts.widowSpills += 1;
        violations.push({
          code: 'WIDOW_SPILL_PAGE',
          severity: 'error',
          physicalPage: pNum,
          message: `Page ${pNum} ("${taskTitle}") is a widow spill page with only ${Math.round(visualFillRatio * 100)}% vertical fill (< ${Math.round(thresholds.widowFillThreshold * 100)}%).`,
          measured: { visualFillRatio, taskRoute, bodyLineCount: bodyLines.length },
        });
      }

      // 4b. Empirical TOC row breathing-room check (prevents descender/ascender collisions on TOC pages)
      if (role === 'toc' && thresholds.minTocLineGapPt > 0) {
        const tocEntryLines = bodyLines.filter((ln) => ln.text !== 'Contents');
        let minObservedGapPt = Infinity;
        let tightPair = null;
        for (let li = 1; li < tocEntryLines.length; li += 1) {
          const prev = tocEntryLines[li - 1];
          const curr = tocEntryLines[li];
          // Only compare stacked rows (skip same-row fragments)
          if (curr.yMin <= prev.yMin + 1) continue;
          const gapPt = curr.yMin - prev.yMax;
          if (gapPt < minObservedGapPt) {
            minObservedGapPt = gapPt;
            tightPair = `${prev.text.slice(0, 32)} -> ${curr.text.slice(0, 32)}`;
          }
        }
        if (Number.isFinite(minObservedGapPt) && minObservedGapPt < thresholds.minTocLineGapPt) {
          violations.push({
            code: 'TOC_LINE_SPACING_TIGHT',
            severity: 'error',
            physicalPage: pNum,
            message: `TOC page ${pNum} has tight vertical gap ${round2(minObservedGapPt)}pt (< ${thresholds.minTocLineGapPt}pt) between "${tightPair}".`,
            measured: {
              minObservedGapPt: round2(minObservedGapPt),
              minTocLineGapPt: thresholds.minTocLineGapPt,
            },
          });
        }
      }

      // 5. Task page density bounds (skip cover, TOC, and part-openers which have intentional editorial whitespace)
      const isTaskPage = role.startsWith('task-');
      if (isTaskPage) {
        if (visualFillRatio > thresholds.maxTaskPageFill) {
          counts.overcrowded += 1;
          violations.push({
            code: 'PAGE_OVERCROWDED',
            severity: 'warning',
            physicalPage: pNum,
            message: `Page ${pNum} (${role}${taskTitle ? ` · "${taskTitle}"` : ''}) fills ${Math.round(visualFillRatio * 100)}% of live height (> ${Math.round(thresholds.maxTaskPageFill * 100)}%).`,
            measured: { visualFillRatio, textFillRatio, taskRoute },
          });
        } else if (
          visualFillRatio < thresholds.minTaskPageFill &&
          !(role === 'task-final' && visualFillRatio < thresholds.widowFillThreshold)
        ) {
          counts.underfilled += 1;
          violations.push({
            code: 'PAGE_UNDERFILLED',
            severity: 'warning',
            physicalPage: pNum,
            message: `Page ${pNum} (${role}${taskTitle ? ` · "${taskTitle}"` : ''}) fills only ${Math.round(visualFillRatio * 100)}% of live height (< ${Math.round(thresholds.minTaskPageFill * 100)}%).`,
            measured: { visualFillRatio, textFillRatio, taskRoute },
          });
        }
      }

      const pageViols = violations.filter((v) => v.physicalPage === pNum);
      pageRecords.push({
        physicalPage: pNum,
        role,
        taskTitle,
        taskRoute,
        bodyLineCount: bodyLines.length,
        textFillRatio,
        visualFillRatio,
        sideMarginInkRatio: pngGeom?.sideMarginInkRatio ?? 0,
        pngPath,
        relativePath: pngPath ? path.relative(outDir, pngPath).replaceAll(path.sep, '/') : '',
        errorCount: pageViols.filter((v) => v.severity === 'error').length,
        warningCount: pageViols.filter((v) => v.severity === 'warning').length,
      });
    }

    const sheetJobs = buildContactSheetJobs({
      typstBin,
      guideSlug: slug,
      guideTitle: title,
      sansFont: item.fonts.sans,
      pageRecords,
      contactSheetsDir,
      workRootDir: outDir,
    });
    const sheetStartIdx = allContactSheetJobs.length;
    allContactSheetJobs.push(...sheetJobs);

    const taskFillPcts = pageRecords
      .filter((p) => p.role.startsWith('task-'))
      .map((p) => Math.round(p.visualFillRatio * 100));

    const errorCount = violations.filter((v) => v.severity === 'error').length;
    const warningCount = violations.filter((v) => v.severity === 'warning').length;

    guideDrafts.push({
      sheetStartIdx,
      sheetCount: sheetJobs.length,
      report: {
        slug,
        title,
        filename: item.filename,
        pdfPath: item.pdfPath,
        bytes: item.bytes,
        fonts: item.fonts,
        totalPages: bboxPages.length,
        taskCount: taskSpans.length,
        minTaskFillPct: taskFillPcts.length > 0 ? Math.min(...taskFillPcts) : null,
        maxTaskFillPct: taskFillPcts.length > 0 ? Math.max(...taskFillPcts) : null,
        avgTaskFillPct:
          taskFillPcts.length > 0
            ? Math.round(taskFillPcts.reduce((a, b) => a + b, 0) / taskFillPcts.length)
            : null,
        errorCount,
        warningCount,
        passed: errorCount === 0 && warningCount === 0,
        counts,
        violations,
        contactSheets: [],
        pages: pageRecords,
      },
    });
  }

  // Compile all 3x3 contact sheets concurrently with bounded workers while preserving sheet order.
  const compiledSheets = await runWithConcurrency(allContactSheetJobs, concurrency, async (job) => {
    const res = await spawnWithInputAsync(
      job.typstBin,
      ['compile', '--format', 'png', '--ppi', '120', '--root', job.workRootDir, '-', job.absPath],
      job.typSource
    );
    if (res.status !== 0) {
      throw new Error(`Contact sheet compile failed for ${job.filename}: ${res.stderr || res.stdout}`);
    }
    const stat = fs.statSync(job.absPath);
    return {
      name: job.name,
      filename: job.filename,
      absPath: job.absPath,
      relativePath: job.relativePath,
      bytes: stat.size,
    };
  });

  const guideReports = guideDrafts.map((draft) => ({
    ...draft.report,
    contactSheets: compiledSheets.slice(draft.sheetStartIdx, draft.sheetStartIdx + draft.sheetCount),
  }));

  const generatedAt = new Date().toISOString();
  const scorecard = {
    generatedAt,
    layoutSpec: GUIDE_LAYOUT_SPEC,
    thresholds,
    totalErrors: guideReports.reduce((s, g) => s + g.errorCount, 0),
    totalWarnings: guideReports.reduce((s, g) => s + g.warningCount, 0),
    passed: guideReports.every((g) => g.errorCount === 0 && g.warningCount === 0),
    guides: guideReports,
  };

  const scorecardPath = path.join(outDir, 'scorecard.json');
  fs.writeFileSync(scorecardPath, JSON.stringify(scorecard, null, 2) + '\n', 'utf8');

  const workbenchPath = path.join(outDir, 'workbench.html');
  fs.writeFileSync(workbenchPath, renderWorkbenchHtml({ guides: guideReports, generatedAt }), 'utf8');

  return { scorecard, scorecardPath, workbenchPath };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--docs-dir' && argv[i + 1]) {
      args.docsDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--out-dir' && argv[i + 1]) {
      args.outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--typst-bin' && argv[i + 1]) {
      args.typstBin = argv[i + 1];
      i += 1;
    } else if (flag === '--dpi' && argv[i + 1]) {
      args.dpi = Number.parseInt(argv[i + 1], 10);
      i += 1;
    }
  }
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  verifyGuidePdfs(cli)
    .then(({ scorecard, scorecardPath, workbenchPath }) => {
      for (const g of scorecard.guides) {
        console.log(
          `${g.filename}: ${g.totalPages} pages (${g.taskCount} tasks) · fill ${g.minTaskFillPct}–${g.maxTaskFillPct}% (avg ${g.avgTaskFillPct}%) · ${g.errorCount} error(s), ${g.warningCount} warning(s)`
        );
        for (const v of g.violations) {
          console.log(`  [${v.severity.toUpperCase()}] ${v.code} p.${v.physicalPage}: ${v.message}`);
        }
      }
      console.log(`Scorecard: ${scorecardPath}`);
      console.log(`Workbench: ${workbenchPath}`);
      if (scorecard.totalErrors > 0) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

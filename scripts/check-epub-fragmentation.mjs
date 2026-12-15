#!/usr/bin/env node
/**
 * EPUB 3.0 Structural Validator & Playwright Multi-Viewport Fragmentation Checker.
 *
 * Enforces:
 *   1. Strict EPUB 3.0 ZIP/container/OPF/XHTML well-formedness, link/asset resolution,
 *      zero raw Typst/HTML-escape artifacts, and optional `epubcheck` when installed.
 *   2. Playwright Chromium rendering across 3 variable containers:
 *      - Mobile 360x640 @ 100% font scale
 *      - Mobile 360x640 @ 175% accessibility font scale (`html { font-size: 175% !important; }`)
 *      - Tablet 768x1024 @ 100% font scale
 *   3. Zero horizontal overflow (`scrollWidth <= innerWidth`), valid loaded images inside
 *      viewport width, and CSS fragmentation rules (`break-after: avoid` on headings,
 *      `break-inside: avoid` on figures).
 *   4. Side-by-side `< 60 KB` baseline JPEG contact sheet across all 3 containers.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const THIS_FILE = fileURLToPath(import.meta.url);
const MAX_CONTACT_SHEET_BYTES = 58 * 1024;

export const EPUB_CONTAINERS = [
  { id: 'mobile-360-100', label: 'Mobile 360px (100%)', width: 360, height: 640, fontScalePct: 100 },
  { id: 'mobile-360-175', label: 'Mobile 360px (175%)', width: 360, height: 640, fontScalePct: 175 },
  { id: 'tablet-768-100', label: 'Tablet 768px (100%)', width: 768, height: 1024, fontScalePct: 100 },
];

const RAW_ARTIFACT_PATTERNS = [
  { label: 'raw-typst-set', re: /#(?:set|let|show|block|grid|columns|par|text|metadata)\s*[([]/ },
  { label: 'raw-page-token', re: /\{\{(?:CHART_)?PG:[^}]+\}\}/ },
  { label: 'double-escaped-entity', re: /&amp;(?:amp|lt|gt|quot|nbsp|#\d+);/i },
];

function escapeXmlSimple(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Parses a ZIP buffer via local headers & central directory without external unzip dependencies.
 */
export function parseZipEntries(zipBytes) {
  const buf = zipBytes instanceof Uint8Array ? Buffer.from(zipBytes) : Buffer.from(zipBytes);
  const entries = [];
  let offset = 0;

  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const flags = buf.readUInt16LE(offset + 6);
    const method = buf.readUInt16LE(offset + 8);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const uncompressedSize = buf.readUInt32LE(offset + 22);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const rawPayload = buf.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) {
      data = rawPayload;
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawPayload);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for entry "${name}".`);
    }
    entries.push({
      name,
      method,
      flags,
      extraLen,
      compressedSize,
      uncompressedSize,
      data,
    });
    offset = dataStart + compressedSize;
  }

  return entries;
}

function parseXmlTagAttrs(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m = re.exec(attrStr);
  while (m !== null) {
    attrs[m[1]] = m[2];
    m = re.exec(attrStr);
  }
  return attrs;
}

function resolveZipRelativePath(baseDir, href) {
  const clean = decodeURIComponent(href.split('#')[0].split('?')[0]);
  if (!clean) return null;
  const joined = baseDir ? path.posix.join(baseDir, clean) : clean;
  return path.posix.normalize(joined).replace(/^\/+/, '');
}

function findHostEpubcheck() {
  try {
    execFileSync('epubcheck', ['--version'], { stdio: 'ignore' });
    return 'epubcheck';
  } catch {
    return null;
  }
}

/**
 * Pure structural EPUB 3.0 validator (container, OPF 3.0, manifest, spine, internal links, artifacts).
 */
export function validateEpub3Structure(epubBytes, optionalEpubPath) {
  const violations = [];
  const entries = parseZipEntries(epubBytes);
  const entryMap = new Map(entries.map((e) => [e.name, e]));

  if (entries.length === 0) {
    violations.push({
      code: 'EPUB_EMPTY_ZIP',
      severity: 'error',
      file: '(zip)',
      message: 'EPUB archive contains zero ZIP entries.',
    });
    return { passed: false, violations, entries, opfDir: '', manifestItems: [], spineHrefs: [] };
  }

  // 1. First entry must be uncompressed `mimetype` with exact ASCII payload and zero extra bytes
  const first = entries[0];
  const mimetypeText = first.data.toString('utf8');
  if (first.name !== 'mimetype') {
    violations.push({
      code: 'EPUB_MIMETYPE_ORDER',
      severity: 'error',
      file: first.name,
      message: `First ZIP entry must be "mimetype", found "${first.name}".`,
    });
  }
  if (first.method !== 0) {
    violations.push({
      code: 'EPUB_MIMETYPE_COMPRESSED',
      severity: 'error',
      file: 'mimetype',
      message: `EPUB "mimetype" entry must be stored uncompressed (method 0), found method ${first.method}.`,
    });
  }
  if (first.extraLen !== 0) {
    violations.push({
      code: 'EPUB_MIMETYPE_EXTRA',
      severity: 'error',
      file: 'mimetype',
      message: `EPUB "mimetype" entry must have zero extra field bytes, found ${first.extraLen}.`,
    });
  }
  if (mimetypeText !== 'application/epub+zip') {
    violations.push({
      code: 'EPUB_MIMETYPE_CONTENT',
      severity: 'error',
      file: 'mimetype',
      message: `EPUB "mimetype" content must be exact "application/epub+zip", found "${mimetypeText}".`,
    });
  }

  // 2. META-INF/container.xml -> OPF path
  const containerEntry = entryMap.get('META-INF/container.xml');
  let opfPath = '';
  if (!containerEntry) {
    violations.push({
      code: 'EPUB_CONTAINER_MISSING',
      severity: 'error',
      file: 'META-INF/container.xml',
      message: 'Missing required META-INF/container.xml.',
    });
  } else {
    const containerXml = containerEntry.data.toString('utf8');
    const rootfileMatch = /<rootfile\b([^>]+)\/?>/i.exec(containerXml);
    const rfAttrs = rootfileMatch?.[1] ? parseXmlTagAttrs(rootfileMatch[1]) : {};
    opfPath = rfAttrs['full-path'] ?? '';
    if (!opfPath || !entryMap.has(opfPath)) {
      violations.push({
        code: 'EPUB_OPF_MISSING',
        severity: 'error',
        file: 'META-INF/container.xml',
        message: `container.xml rootfile "${opfPath || '(missing)'}" does not resolve to an entry in the ZIP.`,
      });
    }
  }

  const opfDir = opfPath ? path.posix.dirname(opfPath) : '';
  const normalizedOpfDir = opfDir === '.' ? '' : opfDir;
  const manifestItems = [];
  const manifestById = new Map();
  const spineHrefs = [];

  if (opfPath && entryMap.has(opfPath)) {
    const opfXml = entryMap.get(opfPath).data.toString('utf8');
    const pkgMatch = /<package\b([^>]+)>/i.exec(opfXml);
    const pkgAttrs = pkgMatch?.[1] ? parseXmlTagAttrs(pkgMatch[1]) : {};
    if (pkgAttrs.version !== '3.0') {
      violations.push({
        code: 'EPUB_OPF_VERSION',
        severity: 'error',
        file: opfPath,
        message: `OPF package version must be "3.0", found "${pkgAttrs.version ?? '(missing)'}".`,
      });
    }
    for (const reqTag of ['dc:identifier', 'dc:title', 'dc:language']) {
      if (!new RegExp(`<${reqTag}\\b[^>]*>[^<]+</${reqTag}>`, 'i').test(opfXml)) {
        violations.push({
          code: 'EPUB_OPF_METADATA_MISSING',
          severity: 'error',
          file: opfPath,
          message: `OPF metadata is missing required <${reqTag}> element.`,
        });
      }
    }
    if (!/<meta\b[^>]*property="dcterms:modified"[^>]*>[^<]+<\/meta>/i.test(opfXml)) {
      violations.push({
        code: 'EPUB_OPF_MODIFIED_MISSING',
        severity: 'error',
        file: opfPath,
        message: 'OPF 3.0 metadata is missing required dcterms:modified property.',
      });
    }

    const itemRe = /<item\b([^>]+)\/?>/gi;
    let im = itemRe.exec(opfXml);
    while (im !== null) {
      const attrs = parseXmlTagAttrs(im[1]);
      if (attrs.id && attrs.href) {
        const zipPath = resolveZipRelativePath(normalizedOpfDir, attrs.href);
        const item = {
          id: attrs.id,
          href: attrs.href,
          mediaType: attrs['media-type'] ?? '',
          properties: attrs.properties ?? '',
          zipPath,
        };
        manifestItems.push(item);
        manifestById.set(attrs.id, item);
        if (!zipPath || !entryMap.has(zipPath)) {
          violations.push({
            code: 'EPUB_MANIFEST_ASSET_MISSING',
            severity: 'error',
            file: opfPath,
            message: `Manifest item "${attrs.id}" (${attrs.href}) does not exist in ZIP.`,
          });
        }
      }
      im = itemRe.exec(opfXml);
    }

    const hasNav = manifestItems.some((it) => it.properties.split(/\s+/).includes('nav'));
    if (!hasNav) {
      violations.push({
        code: 'EPUB_NAV_MISSING',
        severity: 'error',
        file: opfPath,
        message: 'OPF 3.0 manifest is missing required properties="nav" navigation document.',
      });
    }
    const hasCoverImage = manifestItems.some((it) => it.properties.split(/\s+/).includes('cover-image'));
    if (!hasCoverImage) {
      violations.push({
        code: 'EPUB_COVER_IMAGE_MISSING',
        severity: 'error',
        file: opfPath,
        message: 'OPF 3.0 manifest is missing properties="cover-image" item.',
      });
    }

    const spineRe = /<itemref\b([^>]+)\/?>/gi;
    let sm = spineRe.exec(opfXml);
    while (sm !== null) {
      const attrs = parseXmlTagAttrs(sm[1]);
      const item = attrs.idref ? manifestById.get(attrs.idref) : undefined;
      if (!item) {
        violations.push({
          code: 'EPUB_SPINE_IDREF_MISSING',
          severity: 'error',
          file: opfPath,
          message: `Spine itemref "${attrs.idref ?? ''}" does not match any manifest item.`,
        });
      } else {
        spineHrefs.push(item.href);
      }
      sm = spineRe.exec(opfXml);
    }
    if (spineHrefs.length === 0) {
      violations.push({
        code: 'EPUB_SPINE_EMPTY',
        severity: 'error',
        file: opfPath,
        message: 'OPF spine contains zero itemref entries.',
      });
    }
  }

  // 3. Collect all IDs across XHTML files so internal `#fragment` links are verified too
  const xhtmlItems = manifestItems.filter((it) => it.mediaType === 'application/xhtml+xml');
  const idsByZipPath = new Map();
  for (const item of xhtmlItems) {
    if (!item.zipPath || !entryMap.has(item.zipPath)) continue;
    const text = entryMap.get(item.zipPath).data.toString('utf8');
    const ids = new Set();
    const idRe = /\bid="([^"]+)"/g;
    let m = idRe.exec(text);
    while (m !== null) {
      ids.add(m[1]);
      m = idRe.exec(text);
    }
    idsByZipPath.set(item.zipPath, ids);
  }

  // 4. Verify internal href/src links & zero raw Typst/HTML-escape artifacts in every XHTML file
  for (const item of xhtmlItems) {
    if (!item.zipPath || !entryMap.has(item.zipPath)) continue;
    const xhtml = entryMap.get(item.zipPath).data.toString('utf8');
    const itemDir = path.posix.dirname(item.zipPath) === '.' ? '' : path.posix.dirname(item.zipPath);

    for (const pat of RAW_ARTIFACT_PATTERNS) {
      const match = pat.re.exec(xhtml);
      if (match) {
        violations.push({
          code: 'EPUB_RAW_ARTIFACT',
          severity: 'error',
          file: item.href,
          message: `${item.href} contains raw ${pat.label} artifact: "${match[0].slice(0, 60)}".`,
        });
      }
    }

    const refRe = /\b(href|src)="([^"]+)"/gi;
    let rm = refRe.exec(xhtml);
    while (rm !== null) {
      const attr = rm[1].toLowerCase();
      const rawRef = rm[2].trim();
      if (!rawRef || /^(?:https?:|mailto:|tel:|data:|urn:)/i.test(rawRef)) {
        rm = refRe.exec(xhtml);
        continue;
      }
      const [filePart, fragPart] = rawRef.split('#');
      const targetZipPath = filePart ? resolveZipRelativePath(itemDir, filePart) : item.zipPath;
      if (!targetZipPath || !entryMap.has(targetZipPath)) {
        violations.push({
          code: 'EPUB_BROKEN_REFERENCE',
          severity: 'error',
          file: item.href,
          message: `${item.href} has unresolved ${attr}="${rawRef}" (missing "${targetZipPath}").`,
        });
      } else if (fragPart && idsByZipPath.has(targetZipPath)) {
        const targetIds = idsByZipPath.get(targetZipPath);
        if (!targetIds.has(fragPart)) {
          violations.push({
            code: 'EPUB_BROKEN_FRAGMENT',
            severity: 'error',
            file: item.href,
            message: `${item.href} links to missing fragment "${rawRef}" in "${targetZipPath}".`,
          });
        }
      }
      rm = refRe.exec(xhtml);
    }
  }

  // 5. Optional host epubcheck pass when installed
  const epubcheckBin = findHostEpubcheck();
  let epubcheckRan = false;
  if (epubcheckBin && optionalEpubPath && fs.existsSync(optionalEpubPath)) {
    epubcheckRan = true;
    try {
      execFileSync(epubcheckBin, [optionalEpubPath], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      const stderr = String(err?.stderr ?? err?.stdout ?? err?.message ?? 'epubcheck failed');
      violations.push({
        code: 'EPUBCHECK_ERROR',
        severity: 'error',
        file: path.basename(optionalEpubPath),
        message: `epubcheck reported errors: ${stderr.slice(0, 300)}`,
      });
    }
  }

  return {
    passed: violations.every((v) => v.severity !== 'error'),
    violations,
    entries,
    opfDir: normalizedOpfDir,
    manifestItems,
    spineHrefs,
    epubcheckRan,
  };
}

function contentTypeForEpubAsset(filePath) {
  const low = filePath.toLowerCase();
  if (low.endsWith('.xhtml')) return 'application/xhtml+xml; charset=utf-8';
  if (low.endsWith('.html')) return 'text/html; charset=utf-8';
  if (low.endsWith('.css')) return 'text/css; charset=utf-8';
  if (low.endsWith('.svg')) return 'image/svg+xml';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.opf') || low.endsWith('.xml')) return 'application/xml; charset=utf-8';
  return 'application/octet-stream';
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const target = path.resolve(rootDir, rel);
      if (
        !target.startsWith(path.resolve(rootDir)) ||
        !fs.existsSync(target) ||
        fs.statSync(target).isDirectory()
      ) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'content-type': contentTypeForEpubAsset(target),
        'cache-control': 'no-store',
      });
      fs.createReadStream(target).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to resolve ephemeral EPUB preview port.'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function selectKeyChaptersForPlaywright(spineHrefs) {
  const picked = [];
  const addIfPresent = (href) => {
    if (href && spineHrefs.includes(href) && !picked.includes(href)) {
      picked.push(href);
    }
  };
  addIfPresent('cover.xhtml');
  addIfPresent('title.xhtml');
  addIfPresent('quick-finder.xhtml');
  addIfPresent('nav.xhtml');
  addIfPresent('preface.xhtml');
  for (const href of spineHrefs) {
    if (/^ch-\d+\.xhtml$/i.test(href)) {
      addIfPresent(href);
    }
  }
  addIfPresent('living-connections.xhtml');
  addIfPresent('gazetteer.xhtml');
  addIfPresent('endnotes.xhtml');
  addIfPresent('index.xhtml');
  addIfPresent('colophon.xhtml');
  return picked.length > 0 ? picked : spineHrefs.slice(0, 8);
}

async function composeEpubContactSheet(tiles, sheetPath) {
  const tileW = 260;
  const tileH = 380;
  const headerH = 26;
  const pad = 12;
  const gap = 10;
  const cols = Math.min(3, Math.max(1, tiles.length));
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  const canvasW = pad * 2 + cols * tileW + (cols - 1) * gap;
  const canvasH = pad * 2 + rows * (tileH + headerH) + (rows - 1) * gap;

  const labelParts = [];
  const composites = [];

  for (let i = 0; i < tiles.length; i += 1) {
    const tile = tiles[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + gap);
    const y = pad + row * (tileH + headerH + gap);
    const statusColor = tile.hasError ? '#991b1b' : '#166534';
    const badge = tile.hasError ? `FAIL (${tile.errorCount})` : 'PASS';
    const labelText = `${tile.label} | ${badge}`;

    labelParts.push(
      `<rect x="${x}" y="${y}" width="${tileW}" height="${headerH}" fill="#ede6d6"/>`,
      `<text x="${x + 7}" y="${y + 17}" fill="${statusColor}" font-family="DejaVu Sans, sans-serif" font-size="10.5" font-weight="700">${escapeXmlSimple(labelText.slice(0, 38))}</text>`,
      `<rect x="${x - 1}" y="${y + headerH - 1}" width="${tileW + 2}" height="${tileH + 2}" fill="none" stroke="${tile.hasError ? '#b91c1c' : '#c7bcaa'}" stroke-width="1"/>`
    );

    const resized = await sharp(tile.imagePath)
      .resize(tileW, tileH, { fit: 'contain', background: { r: 252, g: 249, b: 242, alpha: 1 } })
      .png()
      .toBuffer();
    composites.push({ input: resized, left: x, top: y + headerH });
  }

  const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
    <rect width="${canvasW}" height="${canvasH}" fill="#f5efe2"/>
    ${labelParts.join('\n    ')}
  </svg>`;

  const basePng = await sharp(Buffer.from(bgSvg)).composite(composites).png().toBuffer();

  let bestJpeg = null;
  const scales = [1.0, 0.85, 0.72, 0.6];
  const qualities = [70, 60, 52, 44, 36];

  outer: for (const scale of scales) {
    const targetW = Math.round(canvasW * scale);
    for (const quality of qualities) {
      const candidate = await sharp(basePng)
        .resize({ width: targetW })
        .jpeg({ quality, progressive: false, chromaSubsampling: '4:2:0' })
        .toBuffer();
      bestJpeg = candidate;
      if (candidate.byteLength <= MAX_CONTACT_SHEET_BYTES) {
        break outer;
      }
    }
  }

  fs.mkdirSync(path.dirname(sheetPath), { recursive: true });
  fs.writeFileSync(sheetPath, bestJpeg);
  return {
    name: path.basename(sheetPath),
    path: sheetPath,
    bytes: bestJpeg.byteLength,
  };
}

/**
 * Runs full EPUB 3.0 structural validation + Playwright multi-viewport fragmentation checks.
 */
export async function checkEpubFragmentation({
  epubBytes,
  epubPath,
  outDir,
  sheetsDir,
  contactSheetName = 'sheet-05-epub-fragmentation.jpg',
  skipContactSheet = false,
}) {
  const resolvedOut = path.resolve(outDir);
  const extractedDir = path.join(resolvedOut, 'extracted');
  const shotsDir = path.join(resolvedOut, 'screenshots');
  fs.rmSync(extractedDir, { recursive: true, force: true });
  fs.mkdirSync(extractedDir, { recursive: true });
  fs.mkdirSync(shotsDir, { recursive: true });

  const resolvedEpubPath = epubPath ?? path.join(resolvedOut, 'book.epub');
  if (epubBytes && !epubPath) {
    fs.writeFileSync(resolvedEpubPath, epubBytes);
  }
  const bytes = epubBytes ?? fs.readFileSync(resolvedEpubPath);

  const structural = validateEpub3Structure(bytes, resolvedEpubPath);
  const violations = [...structural.violations];

  // Extract all ZIP entries safely inside extractedDir
  for (const entry of structural.entries) {
    const safeRel = path.posix.normalize(entry.name).replace(/^\/+/, '');
    if (safeRel.startsWith('..')) continue;
    const dest = path.resolve(extractedDir, safeRel);
    if (!dest.startsWith(path.resolve(extractedDir))) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.data);
  }

  const serveRoot = structural.opfDir ? path.join(extractedDir, structural.opfDir) : extractedDir;
  const xhtmlItems = structural.manifestItems.filter((it) => it.mediaType === 'application/xhtml+xml');
  const keyChapters = selectKeyChaptersForPlaywright(structural.spineHrefs);

  const { server, baseUrl } = await startStaticServer(serveRoot);
  const browser = await chromium.launch();
  const chapterChecks = [];
  const contactTiles = [];

  try {
    // Strict XML well-formedness check for EVERY XHTML manifest file using Blink's real XML DOMParser
    const xmlPage = await browser.newPage();
    for (const item of xhtmlItems) {
      const fullPath = path.join(serveRoot, item.href);
      if (!fs.existsSync(fullPath)) continue;
      const xmlText = fs.readFileSync(fullPath, 'utf8');
      const parseErr = await xmlPage.evaluate((src) => {
        const doc = new DOMParser().parseFromString(src, 'application/xml');
        const err = doc.querySelector('parsererror');
        return err ? (err.textContent?.trim().slice(0, 220) ?? 'XML parsererror') : null;
      }, xmlText);
      if (parseErr) {
        violations.push({
          code: 'EPUB_XHTML_MALFORMED',
          severity: 'error',
          file: item.href,
          message: `${item.href} failed strict XML well-formedness parsing: ${parseErr}`,
        });
      }
    }
    await xmlPage.close();

    // Pick 2 representative chapters for the 6-tile (2x3) EPUB fragmentation contact sheet:
    // Row 1: Primary dossier chapter (`ch-001.xhtml`), Row 2: Quick Finder / Title (`quick-finder.xhtml` or `title.xhtml`)
    const sheetChapter1 = keyChapters.find((h) => /^ch-001\.xhtml$/i.test(h)) ?? keyChapters[0];
    const sheetChapter2 =
      keyChapters.find((h) => h === 'quick-finder.xhtml') ??
      keyChapters.find((h) => h === 'title.xhtml') ??
      keyChapters[1];
    const sheetChapters = [sheetChapter1, sheetChapter2].filter(Boolean);

    for (const container of EPUB_CONTAINERS) {
      const context = await browser.newContext({
        viewport: { width: container.width, height: container.height },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();

      for (const href of keyChapters) {
        const url = `${baseUrl}/${href}`;
        const response = await page.goto(url, { waitUntil: 'networkidle' });
        if (!response || response.status() >= 400) {
          violations.push({
            code: 'EPUB_CHAPTER_LOAD_FAILED',
            severity: 'error',
            file: href,
            viewport: container.id,
            message: `Failed to load ${href} at ${container.label} (HTTP ${response?.status() ?? 'none'}).`,
          });
          continue;
        }

        if (container.fontScalePct !== 100) {
          await page.addStyleTag({
            content: `html { font-size: ${container.fontScalePct}% !important; }`,
          });
          await page.waitForTimeout(40);
        }

        const metrics = await page.evaluate(() => {
          const innerW = window.innerWidth;
          const scrollW = document.documentElement.scrollWidth;
          const overflowing = [];
          if (scrollW > innerW) {
            const all = document.querySelectorAll('body *');
            for (const el of all) {
              const rect = el.getBoundingClientRect();
              if (rect.width > 0 && rect.right > innerW + 1) {
                overflowing.push({
                  tag: el.tagName.toLowerCase(),
                  cls: (el.getAttribute('class') ?? '').slice(0, 40),
                  right: Math.round(rect.right * 10) / 10,
                  width: Math.round(rect.width * 10) / 10,
                  text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48),
                });
                if (overflowing.length >= 6) break;
              }
            }
          }

          const brokenImages = [];
          const overflowImages = [];
          const imgs = [...document.querySelectorAll('img')];
          for (const img of imgs) {
            const src = img.getAttribute('src') ?? '';
            if (!img.complete || img.naturalWidth <= 0) {
              brokenImages.push({ src, complete: img.complete, naturalWidth: img.naturalWidth });
            }
            const rect = img.getBoundingClientRect();
            if (rect.right > innerW + 1) {
              overflowImages.push({ src, right: Math.round(rect.right * 10) / 10, innerW });
            }
          }

          const badHeadingBreak = [];
          for (const h of document.querySelectorAll('h1, h2, h3')) {
            const cs = getComputedStyle(h);
            const ba = cs.breakAfter || cs.pageBreakAfter || '';
            if (ba !== 'avoid' && ba !== 'avoid-page') {
              badHeadingBreak.push({
                tag: h.tagName.toLowerCase(),
                breakAfter: ba,
                text: (h.textContent ?? '').trim().slice(0, 40),
              });
            }
          }

          const badFigureBreak = [];
          for (const fig of document.querySelectorAll('figure')) {
            const cs = getComputedStyle(fig);
            const bi = cs.breakInside || cs.pageBreakInside || '';
            if (bi !== 'avoid' && bi !== 'avoid-page') {
              badFigureBreak.push({
                cls: fig.getAttribute('class') ?? '',
                breakInside: bi,
              });
            }
          }

          return {
            innerW,
            scrollW,
            overflowing,
            imageCount: imgs.length,
            brokenImages,
            overflowImages,
            badHeadingBreak,
            badFigureBreak,
          };
        });

        const chapterErrors = [];
        if (metrics.scrollW > metrics.innerW) {
          const sample = metrics.overflowing
            .map((o) => `<${o.tag}${o.cls ? `.${o.cls}` : ''}> right=${o.right}px ("${o.text}")`)
            .join('; ');
          const v = {
            code: 'EPUB_HORIZONTAL_OVERFLOW',
            severity: 'error',
            file: href,
            viewport: container.id,
            message: `${href} overflowed horizontally at ${container.label} (scrollWidth=${metrics.scrollW}px > innerWidth=${metrics.innerW}px). Offenders: ${sample || 'root'}`,
            measured: { scrollWidth: metrics.scrollW, innerWidth: metrics.innerW },
          };
          violations.push(v);
          chapterErrors.push(v);
        }
        for (const bi of metrics.brokenImages) {
          const v = {
            code: 'EPUB_BROKEN_IMAGE',
            severity: 'error',
            file: href,
            viewport: container.id,
            message: `${href} has broken image "${bi.src}" at ${container.label} (complete=${bi.complete}, naturalWidth=${bi.naturalWidth}).`,
          };
          violations.push(v);
          chapterErrors.push(v);
        }
        for (const oi of metrics.overflowImages) {
          const v = {
            code: 'EPUB_IMAGE_OVERFLOW',
            severity: 'error',
            file: href,
            viewport: container.id,
            message: `${href} image "${oi.src}" exceeds viewport width at ${container.label} (right=${oi.right}px > ${oi.innerW}px).`,
          };
          violations.push(v);
          chapterErrors.push(v);
        }
        if (metrics.badHeadingBreak.length > 0) {
          const v = {
            code: 'EPUB_HEADING_BREAK_RULE',
            severity: 'error',
            file: href,
            viewport: container.id,
            message: `${href} has ${metrics.badHeadingBreak.length} heading(s) missing break-after: avoid at ${container.label}.`,
          };
          violations.push(v);
          chapterErrors.push(v);
        }
        if (metrics.badFigureBreak.length > 0) {
          const v = {
            code: 'EPUB_FIGURE_BREAK_RULE',
            severity: 'error',
            file: href,
            viewport: container.id,
            message: `${href} has ${metrics.badFigureBreak.length} figure(s) missing break-inside: avoid at ${container.label}.`,
          };
          violations.push(v);
          chapterErrors.push(v);
        }

        chapterChecks.push({
          href,
          viewport: container.id,
          label: container.label,
          scrollWidth: metrics.scrollW,
          innerWidth: metrics.innerW,
          imageCount: metrics.imageCount,
          errorCount: chapterErrors.length,
        });

        if (!skipContactSheet && sheetChapters.includes(href)) {
          // For ch-001, scroll gently to the first Chronological Life Events table if present on 175% or keep top view
          const safeFile = href.replace(/[^a-z0-9]+/gi, '-');
          const shotPath = path.join(shotsDir, `${safeFile}-${container.id}.png`);
          await page.screenshot({ path: shotPath, fullPage: false });
          contactTiles.push({
            chapterIdx: sheetChapters.indexOf(href),
            containerIdx: EPUB_CONTAINERS.indexOf(container),
            label: `${href.replace('.xhtml', '')} ${container.width}px ${container.fontScalePct}%`,
            imagePath: shotPath,
            hasError: chapterErrors.length > 0,
            errorCount: chapterErrors.length,
          });
        }
      }

      await context.close();
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  // Order tiles row-by-row: chapter 0 across [360@100%, 360@175%, 768@100%], then chapter 1 across [360@100%, 360@175%, 768@100%]
  contactTiles.sort((a, b) => a.chapterIdx - b.chapterIdx || a.containerIdx - b.containerIdx);

  let contactSheet = null;
  if (!skipContactSheet && contactTiles.length > 0 && sheetsDir) {
    contactSheet = await composeEpubContactSheet(contactTiles, path.join(sheetsDir, contactSheetName));
  }

  const errorCount = violations.filter((v) => v.severity === 'error').length;
  const warningCount = violations.filter((v) => v.severity === 'warning').length;

  return {
    passed: errorCount === 0,
    errorCount,
    warningCount,
    epubcheckRan: Boolean(structural.epubcheckRan),
    spineCount: structural.spineHrefs.length,
    checkedChapters: keyChapters,
    chapterChecks,
    violations,
    contactSheet,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  let epubPath = '';
  let outDir = path.resolve('.book-preview/epub-check');
  let sheetsDir = path.resolve('.book-preview/sheets');
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--epub' && argv[i + 1]) {
      epubPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--out' && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--sheets-dir' && argv[i + 1]) {
      sheetsDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--json') {
      json = true;
    }
  }
  if (!epubPath) {
    console.error(
      'Usage: node scripts/check-epub-fragmentation.mjs --epub <file.epub> [--out <dir>] [--sheets-dir <dir>] [--json]'
    );
    process.exitCode = 1;
    return;
  }
  const result = await checkEpubFragmentation({ epubPath, outDir, sheetsDir });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `EPUB Fragmentation Check: ${result.passed ? 'PASS' : 'FAIL'} (${result.errorCount} errors, ${result.checkedChapters.length} chapters x ${EPUB_CONTAINERS.length} containers)`
    );
    if (result.contactSheet) {
      console.log(
        `  Contact sheet: ${result.contactSheet.name} (${(result.contactSheet.bytes / 1024).toFixed(1)} KB)`
      );
    }
    for (const v of result.violations) {
      console.log(
        `  ${v.severity.toUpperCase()} [${v.code}] ${v.file}${v.viewport ? ` @ ${v.viewport}` : ''}: ${v.message}`
      );
    }
  }
  if (!result.passed) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  await main();
}

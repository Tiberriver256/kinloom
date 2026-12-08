import {
  type ArchiveBundle,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
} from '@kinloom/core';

type BookEvent = ArchiveBundle['events'][number];
type BookSource = ArchiveBundle['sources'][number];

import { formatArchivalDate, formatEvidenceExplainedSource } from './bookFormatting.js';
import { compileArchivalBook } from './compiler.js';
import { runBookPrivacyGate } from './privacyGate.js';
import type { BookBuildReport, BookCompileOptions } from './types.js';

export interface CompiledBookEpub {
  readonly bytes: Uint8Array;
  readonly report: BookBuildReport;
  readonly fileName: string;
  readonly chapterCount: number;
  readonly embeddedImages: number;
}

interface ZipInputEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly storeOnly?: boolean;
}

const UTF8_ENCODER = new TextEncoder();

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC32_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') {
    return null;
  }
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    void writer.write(copy);
    void writer.close();
    const ab = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  }
}

async function buildEpubZip(entries: readonly ZipInputEntry[]): Promise<Uint8Array> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const uncompressed = entry.data;
    const crc = crc32(uncompressed);

    let method = 0;
    let payload = uncompressed;
    if (!entry.storeOnly && uncompressed.byteLength > 64) {
      const compressed = await deflateRaw(uncompressed);
      if (compressed && compressed.byteLength < uncompressed.byteLength) {
        method = 8;
        payload = compressed;
      }
    }

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0x5821, true); // fixed deterministic DOS date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, uncompressed.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5821, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, uncompressed.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, payload);
    centralParts.push(centralHeader);
    offset += localHeader.byteLength + payload.byteLength;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.byteLength;
  }

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function slugId(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'item';
}

function decodeBase64(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function parseDataImageUri(
  uri: string
): { readonly mime: string; readonly ext: string; readonly bytes: Uint8Array } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(uri.trim());
  if (!match?.[1] || !match[2]) {
    return null;
  }
  const mimeRaw = match[1].toLowerCase();
  const mime = mimeRaw === 'image/jpg' ? 'image/jpeg' : mimeRaw;
  const ext =
    mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  try {
    return { mime, ext, bytes: decodeBase64(match[2].replace(/\s+/g, '')) };
  } catch {
    return null;
  }
}

function renderInlineMarkdownToXhtml(raw: string): string {
  // Strip wiki mention tokens [[person:id|Label]] -> Label and citation tags [^src_id]
  const stripped = raw
    .replace(/\[\[(?:person|place|event|source|media):[^|\]]+\|([^\]]+)\]\]/gi, '$1')
    .replace(/\[\[(?:person|place|event|source|media):([^\]]+)\]\]/gi, '$1')
    .replace(/\[\^[^\]]+\]/g, '');
  let escaped = escapeXml(stripped);
  escaped = escaped.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  escaped = escaped.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return escaped;
}

function renderNarrativeMarkdownToXhtml(bodyMd: string): string {
  const lines = bodyMd.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let paraLines: string[] = [];
  let listItems: string[] = [];

  const flushPara = (): void => {
    if (paraLines.length === 0) {
      return;
    }
    const text = paraLines.join(' ').trim();
    if (text) {
      blocks.push(`<p>${renderInlineMarkdownToXhtml(text)}</p>`);
    }
    paraLines = [];
  };

  const flushList = (): void => {
    if (listItems.length === 0) {
      return;
    }
    blocks.push(
      `<ul>${listItems.map((item) => `<li>${renderInlineMarkdownToXhtml(item)}</li>`).join('')}</ul>`
    );
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch?.[2]) {
      flushPara();
      flushList();
      blocks.push(`<h4 class="bio-subhead">${renderInlineMarkdownToXhtml(headingMatch[2])}</h4>`);
      continue;
    }
    const bulletMatch = /^[-*]\s+(.+)$/.exec(line);
    if (bulletMatch?.[1]) {
      flushPara();
      listItems.push(bulletMatch[1]);
      continue;
    }
    if (line.startsWith('>')) {
      flushPara();
      flushList();
      const quoteText = line.replace(/^>+\s*/, '').trim();
      if (quoteText) {
        blocks.push(`<blockquote><p>${renderInlineMarkdownToXhtml(quoteText)}</p></blockquote>`);
      }
      continue;
    }
    flushList();
    paraLines.push(line);
  }
  flushPara();
  flushList();
  return blocks.join('\n');
}

function wrapXhtml(title: string, body: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">',
    '<head>',
    '  <meta charset="UTF-8"/>',
    `  <title>${escapeXml(title)}</title>`,
    '  <link rel="stylesheet" type="text/css" href="style.css"/>',
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

const EPUB_STYLESHEET = `body {
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.55;
  margin: 0.6em 0.8em;
  color: #1e2329;
}
h1, h2, h3, h4 {
  font-family: Georgia, "Times New Roman", serif;
  color: #1b2a41;
  page-break-after: avoid;
  break-after: avoid;
}
h1 { font-size: 1.8em; margin: 0.4em 0 0.25em; }
h2 { font-size: 1.35em; border-bottom: 1px solid #c9bfa9; padding-bottom: 0.2em; margin: 1.2em 0 0.5em; }
h3 { font-size: 1.15em; margin: 1.1em 0 0.2em; }
h4.bio-subhead { font-size: 1em; font-style: italic; margin: 0.85em 0 0.2em; color: #562e07; }
p { margin: 0.45em 0; text-align: left; }
.title-block { text-align: center; margin: 2em 0 1.5em; }
.title-kicker { font-size: 0.8em; letter-spacing: 0.12em; text-transform: uppercase; color: #562e07; }
.title-sub { font-size: 1.05em; font-style: italic; color: #4e4a42; margin-top: 0.4em; }
.meta-box { border-top: 1px solid #c9bfa9; border-bottom: 1px solid #c9bfa9; padding: 0.65em 0; margin: 1em 0; font-size: 0.9em; color: #4e4a42; }
.person-card { border-top: 1px solid #d7ceb8; padding-top: 0.8em; margin-top: 1.2em; }
.lifespan { font-size: 0.92em; color: #562e07; font-style: italic; margin: 0 0 0.45em; }
.vital-dl { font-size: 0.9em; margin: 0.4em 0 0.7em; }
.vital-dl dt { font-weight: bold; display: inline; }
.vital-dl dd { display: inline; margin: 0 0.8em 0 0.25em; }
.portrait-fig { margin: 0.6em 0 0.8em; text-align: center; page-break-inside: avoid; break-inside: avoid; }
.portrait-fig img { max-width: 70%; max-height: 280px; height: auto; border: 1px solid #c9bfa9; }
.portrait-fig figcaption { font-size: 0.82em; color: #4e4a42; font-style: italic; margin-top: 0.25em; }
table.chronology { width: 100%; border-collapse: collapse; margin: 0.6em 0 0.9em; font-size: 0.88em; }
table.chronology th, table.chronology td { border-bottom: 1px solid #ddd5c3; padding: 0.32em 0.45em; text-align: left; vertical-align: top; }
table.chronology th { color: #1b2a41; border-bottom: 1.5px solid #1b2a41; }
.fleuron { text-align: center; color: #8c7a5b; margin: 1.2em 0; letter-spacing: 0.35em; }
blockquote { border-left: 3px solid #c9bfa9; padding-left: 0.8em; margin: 0.6em 0; color: #3a362e; font-style: italic; }
ol.sources-list { font-size: 0.86em; padding-left: 1.5em; }
ol.sources-list li { margin-bottom: 0.4em; }
`;

function extractSortYear(edtf?: string | null): number {
  if (!edtf) {
    return 9999;
  }
  const match = /(\d{4})/.exec(edtf);
  return match?.[1] ? Number.parseInt(match[1], 10) : 9999;
}

export async function compileArchivalBookEpub(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: BookCompileOptions | undefined;
}): Promise<CompiledBookEpub> {
  const opts = params.options ?? {};
  const generatedAtIso = opts.generatedAtIso ?? new Date().toISOString();
  const modifiedUtc = `${generatedAtIso.slice(0, 19).replace(/Z$/, '')}Z`;

  // Share the exact same privacy gate and report pipeline as PDF compilation.
  const compiled = compileArchivalBook({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    options: {
      ...opts,
      edition: opts.edition ?? 'public',
      includeLiving: opts.includeLiving ?? false,
      allowLivingPortraits: opts.allowLivingPortraits ?? false,
      acknowledgeReviewFlags: true,
      allowExceedMaxPages: true,
      generatedAtIso,
    },
  });

  const redacted = runBookPrivacyGate({
    bundle: params.bundle,
    edition: opts.edition ?? 'public',
    includeLiving: opts.includeLiving ?? false,
    allowLivingPortraits: opts.allowLivingPortraits ?? false,
    siteConfig: params.siteConfig,
    referenceYear: opts.referenceYear ?? (Number.parseInt(generatedAtIso.slice(0, 4), 10) || 2026),
  });

  const title = compiled.report.title;
  const subtitle = compiled.report.subtitle;
  const bookUuid = `urn:uuid:kinloom-${slugId(title)}-${slugId(opts.branchId ?? 'complete')}`;

  const placesById = new Map<string, Place>();
  for (const pl of redacted.places) {
    placesById.set(pl.id, pl);
  }
  const eventsByPerson = new Map<string, BookEvent[]>();
  for (const ev of redacted.events) {
    const seen = new Set<string>();
    for (const pt of ev.participants) {
      if (seen.has(pt.person_id)) continue;
      seen.add(pt.person_id);
      const list = eventsByPerson.get(pt.person_id) ?? [];
      list.push(ev);
      eventsByPerson.set(pt.person_id, list);
    }
  }
  const narrativesByPerson = new Map<string, Narrative[]>();
  for (const nar of redacted.narratives) {
    if (!nar.subject_person_id) {
      continue;
    }
    const list = narrativesByPerson.get(nar.subject_person_id) ?? [];
    list.push(nar);
    narrativesByPerson.set(nar.subject_person_id, list);
  }
  const mediaByPerson = new Map<string, MediaItem[]>();
  for (const med of redacted.media) {
    if (!med.person_id) continue;
    const list = mediaByPerson.get(med.person_id) ?? [];
    list.push(med);
    mediaByPerson.set(med.person_id, list);
  }

  // Track embedded data-URI images so Kindle renders portraits natively without broken external URLs.
  const embeddedImages: {
    readonly id: string;
    readonly href: string;
    readonly mime: string;
    readonly bytes: Uint8Array;
  }[] = [];
  const imageHrefByUri = new Map<string, string>();

  const registerImage = (uri: string | undefined): string | null => {
    if (!uri) {
      return null;
    }
    const existing = imageHrefByUri.get(uri);
    if (existing) {
      return existing;
    }
    const parsed = parseDataImageUri(uri);
    if (!parsed) {
      return null;
    }
    const idx = embeddedImages.length + 1;
    const id = `img-${String(idx).padStart(4, '0')}`;
    const href = `images/${id}.${parsed.ext}`;
    embeddedImages.push({ id, href, mime: parsed.mime, bytes: parsed.bytes });
    imageHrefByUri.set(uri, href);
    return href;
  };

  // Group included people by branch label for clean chapter structure.
  const branchLabelById = new Map<string, string>();
  for (const br of params.siteConfig.branches) {
    branchLabelById.set(br.id, br.label);
  }
  const branchFilter = opts.branchId?.trim().toLowerCase();
  const includedPeopleList = branchFilter
    ? redacted.people.filter((p) => (p.lineage_group || '').toLowerCase() === branchFilter)
    : redacted.people;
  const groups = new Map<string, Person[]>();
  for (const person of includedPeopleList) {
    const brKey = person.lineage_group || 'family';
    const list = groups.get(brKey) ?? [];
    list.push(person);
    groups.set(brKey, list);
  }

  const sortedGroups = Array.from(groups.entries()).sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
  );

  const chapters: {
    readonly id: string;
    readonly href: string;
    readonly title: string;
    readonly xhtml: string;
  }[] = [];

  // Title & Colophon page
  const titleBody = [
    '<div class="title-block">',
    `  <p class="title-kicker">${escapeXml(params.siteConfig.site.title)}</p>`,
    `  <h1>${escapeXml(title)}</h1>`,
    subtitle ? `  <p class="title-sub">${escapeXml(subtitle)}</p>` : '',
    opts.dedication ? `  <p class="title-sub">${escapeXml(opts.dedication)}</p>` : '',
    '</div>',
    '<div class="meta-box">',
    `  <p><strong>Edition:</strong> Kindle / E-Reader (EPUB 3.0) · ${compiled.report.counts.includedPeople} Ancestors · ${redacted.sources.length} Sources</p>`,
    `  <p><strong>Privacy Protection:</strong> ${escapeXml(compiled.report.colophonNotice)}</p>`,
    `  <p><strong>Compiled:</strong> ${escapeXml(formatArchivalDate(generatedAtIso.slice(0, 10)) || generatedAtIso.slice(0, 10))}</p>`,
    '</div>',
  ]
    .filter(Boolean)
    .join('\n');

  chapters.push({
    id: 'ch-title',
    href: 'title.xhtml',
    title: 'Title & Colophon',
    xhtml: wrapXhtml(title, titleBody),
  });

  // One chapter per family branch
  let branchIdx = 0;
  for (const [brKey, peopleInBranch] of sortedGroups) {
    branchIdx += 1;
    const chapterTitle =
      sortedGroups.length === 1
        ? 'Family Biographies'
        : `${branchLabelById.get(brKey) ?? brKey.replaceAll('_', ' ')} Branch`;
    const sortedPeople = [...peopleInBranch].sort(
      (a, b) =>
        extractSortYear(a.birth_edtf) - extractSortYear(b.birth_edtf) ||
        a.full_name.localeCompare(b.full_name)
    );

    const sections: string[] = [`<h2>${escapeXml(chapterTitle)}</h2>`];
    for (let i = 0; i < sortedPeople.length; i++) {
      const person = sortedPeople[i];
      if (!person) {
        continue;
      }
      const lifespan = formatDeceasedLifespan(person);
      const pEvents = [...(eventsByPerson.get(person.id) ?? [])].sort(
        (a, b) => extractSortYear(a.edtf_date) - extractSortYear(b.edtf_date)
      );
      const pNarratives = narrativesByPerson.get(person.id) ?? [];
      const pMedia = mediaByPerson.get(person.id) ?? [];

      const portraitSrc =
        registerImage(person.portrait_url ?? undefined) ??
        registerImage(pMedia.find((m) => m.kind === 'portrait')?.file);

      const parts: string[] = [
        `<section class="person-card" id="person-${escapeXml(slugId(person.id))}">`,
        `  <h3>${escapeXml(person.full_name)}</h3>`,
        `  <p class="lifespan">${escapeXml(lifespan)}</p>`,
      ];

      if (portraitSrc) {
        parts.push(
          '  <figure class="portrait-fig">',
          `    <img src="${escapeXml(portraitSrc)}" alt="${escapeXml(person.full_name)}"/>`,
          `    <figcaption>${escapeXml(person.full_name)}</figcaption>`,
          '  </figure>'
        );
      }

      const vitalRows: string[] = [];
      const birthEv = pEvents.find((ev) => ev.category === 'birth');
      const deathEv = pEvents.find((ev) => ev.category === 'death');
      if (person.birth_edtf || birthEv?.place_id) {
        const bDate = formatArchivalDate(person.birth_edtf || birthEv?.edtf_date);
        const bPlace = birthEv?.place_id ? placesById.get(birthEv.place_id)?.name : '';
        const bVal = [bDate, bPlace].filter(Boolean).join(' — ');
        if (bVal) {
          vitalRows.push(`<dt>Born:</dt><dd>${escapeXml(bVal)}</dd>`);
        }
      }
      if (person.death_edtf || deathEv?.place_id) {
        const dDate = formatArchivalDate(person.death_edtf || deathEv?.edtf_date);
        const dPlace = deathEv?.place_id ? placesById.get(deathEv.place_id)?.name : '';
        const dVal = [dDate, dPlace].filter(Boolean).join(' — ');
        if (dVal) {
          vitalRows.push(`<dt>Died:</dt><dd>${escapeXml(dVal)}</dd>`);
        }
      }
      if (vitalRows.length > 0) {
        parts.push(`  <dl class="vital-dl">${vitalRows.join(' ')}</dl>`);
      }

      if (pNarratives.length > 0) {
        for (const nar of pNarratives) {
          parts.push(renderNarrativeMarkdownToXhtml(nar.body_md));
        }
      }

      if (pEvents.length > 0) {
        const rows = pEvents
          .map((ev) => {
            const evDate = formatArchivalDate(ev.edtf_date) || 'Undated';
            const evPlace = ev.place_id ? (placesById.get(ev.place_id)?.name ?? '') : '';
            return `<tr><td>${escapeXml(evDate)}</td><td>${escapeXml(ev.title)}</td><td>${escapeXml(evPlace)}</td></tr>`;
          })
          .join('');
        parts.push(
          '  <table class="chronology">',
          '    <thead><tr><th>Date</th><th>Event</th><th>Place</th></tr></thead>',
          `    <tbody>${rows}</tbody>`,
          '  </table>'
        );
      }

      parts.push('</section>');
      if (i < sortedPeople.length - 1) {
        parts.push('<p class="fleuron">✦ ✦ ✦</p>');
      }
      sections.push(parts.join('\n'));
    }

    const chId = `ch-branch-${String(branchIdx).padStart(2, '0')}`;
    const chHref = `${chId}.xhtml`;
    chapters.push({
      id: chId,
      href: chHref,
      title: chapterTitle,
      xhtml: wrapXhtml(chapterTitle, sections.join('\n')),
    });
  }

  // Historical Places Gazetteer chapter
  if (redacted.places.length > 0) {
    const sortedPlaces = [...redacted.places].sort((a, b) => a.name.localeCompare(b.name));
    const placeRows = sortedPlaces
      .map((pl) => {
        const detail = pl.full_name && pl.full_name !== pl.name ? ` (${escapeXml(pl.full_name)})` : '';
        return `<li><strong>${escapeXml(pl.name)}</strong>${detail}${pl.summary ? ` — ${renderInlineMarkdownToXhtml(pl.summary)}` : ''}</li>`;
      })
      .join('\n');
    chapters.push({
      id: 'ch-places',
      href: 'places.xhtml',
      title: 'Historical Places Gazetteer',
      xhtml: wrapXhtml(
        'Historical Places Gazetteer',
        `<h2>Historical Places Gazetteer</h2>\n<ul>${placeRows}</ul>`
      ),
    });
  }

  // Sources & Citations chapter
  if (redacted.sources.length > 0) {
    const sortedSources: readonly BookSource[] = [...redacted.sources].sort((a, b) =>
      a.citation.localeCompare(b.citation)
    );
    const sourceItems = sortedSources
      .map((src) => {
        const formatted = formatEvidenceExplainedSource(src, false).text || src.citation;
        return `<li>${escapeXml(formatted)}</li>`;
      })
      .join('\n');
    chapters.push({
      id: 'ch-sources',
      href: 'sources.xhtml',
      title: 'Sources & Citations',
      xhtml: wrapXhtml(
        'Sources &amp; Citations',
        `<h2>Sources &amp; Citations</h2>\n<ol class="sources-list">${sourceItems}</ol>`
      ),
    });
  }

  // EPUB 3.0 nav.xhtml
  const navItems = chapters
    .map((ch) => `      <li><a href="${escapeXml(ch.href)}">${escapeXml(ch.title)}</a></li>`)
    .join('\n');
  const navXhtml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">',
    '<head>',
    '  <meta charset="UTF-8"/>',
    `  <title>${escapeXml(title)} — Contents</title>`,
    '  <link rel="stylesheet" type="text/css" href="style.css"/>',
    '</head>',
    '<body>',
    '  <nav epub:type="toc" id="toc">',
    '    <h1>Table of Contents</h1>',
    '    <ol>',
    navItems,
    '    </ol>',
    '  </nav>',
    '</body>',
    '</html>',
    '',
  ].join('\n');

  // Kindle / EPUB 2 compatible toc.ncx
  const ncxPoints = chapters
    .map(
      (ch, idx) =>
        `    <navPoint id="navPoint-${idx + 1}" playOrder="${idx + 1}"><navLabel><text>${escapeXml(ch.title)}</text></navLabel><content src="${escapeXml(ch.href)}"/></navPoint>`
    )
    .join('\n');
  const tocNcx = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">',
    '  <head>',
    `    <meta name="dtb:uid" content="${escapeXml(bookUuid)}"/>`,
    '    <meta name="dtb:depth" content="1"/>',
    '    <meta name="dtb:totalPageCount" content="0"/>',
    '    <meta name="dtb:maxPageNumber" content="0"/>',
    '  </head>',
    `  <docTitle><text>${escapeXml(title)}</text></docTitle>`,
    '  <navMap>',
    ncxPoints,
    '  </navMap>',
    '</ncx>',
    '',
  ].join('\n');

  // OEBPS/content.opf
  const manifestLines = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '    <item id="css" href="style.css" media-type="text/css"/>',
    ...chapters.map(
      (ch) =>
        `    <item id="${escapeXml(ch.id)}" href="${escapeXml(ch.href)}" media-type="application/xhtml+xml"/>`
    ),
    ...embeddedImages.map(
      (img) =>
        `    <item id="${escapeXml(img.id)}" href="${escapeXml(img.href)}" media-type="${escapeXml(img.mime)}"/>`
    ),
  ];
  const spineLines = chapters.map((ch) => `    <itemref idref="${escapeXml(ch.id)}"/>`);

  const contentOpf = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="en">',
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    <dc:identifier id="book-id">${escapeXml(bookUuid)}</dc:identifier>`,
    `    <dc:title>${escapeXml(title)}</dc:title>`,
    '    <dc:language>en</dc:language>',
    `    <dc:creator>${escapeXml(params.siteConfig.site.title)}</dc:creator>`,
    `    <meta property="dcterms:modified">${escapeXml(modifiedUtc)}</meta>`,
    '  </metadata>',
    '  <manifest>',
    ...manifestLines,
    '  </manifest>',
    '  <spine toc="ncx">',
    ...spineLines,
    '  </spine>',
    '</package>',
    '',
  ].join('\n');

  const containerXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
    '  <rootfiles>',
    '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>',
    '  </rootfiles>',
    '</container>',
    '',
  ].join('\n');

  const zipEntries: ZipInputEntry[] = [
    { name: 'mimetype', data: UTF8_ENCODER.encode('application/epub+zip'), storeOnly: true },
    { name: 'META-INF/container.xml', data: UTF8_ENCODER.encode(containerXml) },
    { name: 'OEBPS/content.opf', data: UTF8_ENCODER.encode(contentOpf) },
    { name: 'OEBPS/nav.xhtml', data: UTF8_ENCODER.encode(navXhtml) },
    { name: 'OEBPS/toc.ncx', data: UTF8_ENCODER.encode(tocNcx) },
    { name: 'OEBPS/style.css', data: UTF8_ENCODER.encode(EPUB_STYLESHEET) },
    ...chapters.map((ch) => ({ name: `OEBPS/${ch.href}`, data: UTF8_ENCODER.encode(ch.xhtml) })),
    ...embeddedImages.map((img) => ({ name: `OEBPS/${img.href}`, data: img.bytes, storeOnly: true })),
  ];

  const bytes = await buildEpubZip(zipEntries);
  const fileName = `${slugId(title)}-kindle.epub`;

  return {
    bytes,
    report: compiled.report,
    fileName,
    chapterCount: chapters.length,
    embeddedImages: embeddedImages.length,
  };
}

import type { BookIntermediateRepresentation } from '@kinloom/core';

export interface CompiledIrEpub {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly chapterCount: number;
  readonly contentHash: string;
}

interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly storeOnly?: boolean;
}

const UTF8_ENCODER = new TextEncoder();

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = (CRC32_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function slugify(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'kinloom-book'
  );
}

function buildStoredZip(entries: readonly ZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + data.byteLength;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.byteLength;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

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

function wrapXhtml(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${body}
</body>
</html>`;
}

/**
 * Emits a valid EPUB 3.0 archive directly from the canonical Book IR
 * (the exact same IR that feeds Typst Portrait & Landscape PDFs).
 */
export function emitEpubFromBookIr(ir: BookIntermediateRepresentation): CompiledIrEpub {
  const chapters: {
    readonly id: string;
    readonly href: string;
    readonly title: string;
    readonly xhtml: string;
  }[] = [];

  chapters.push({
    id: 'ch-title',
    href: 'title.xhtml',
    title: 'Title & Colophon',
    xhtml: wrapXhtml(
      ir.title,
      `<section class="title-page">
  <p class="kicker">${escapeXml(ir.familyName)}</p>
  <h1>${escapeXml(ir.title)}</h1>
  <p class="subtitle">${escapeXml(ir.subtitle)}</p>
  ${ir.dedication ? `<p class="dedication">${escapeXml(ir.dedication)}</p>` : ''}
  <aside class="colophon">
    <p>${escapeXml(ir.privacyNotice)}</p>
    <p>${ir.stats.includedPeople} individuals · ${ir.stats.includedEvents} events · ${ir.stats.includedSources} cited sources · Hash ${escapeXml(ir.contentHash.slice(0, 20))}</p>
  </aside>
</section>`
    ),
  });

  let chapterCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      chapterCounter += 1;
      const bodyParts: string[] = [`<h1>${escapeXml(chapter.title)}</h1>`];
      for (const person of chapter.people) {
        bodyParts.push(`<article class="dossier" id="person-${escapeXml(slugify(person.id))}">`);
        bodyParts.push(`  <h2>${escapeXml(person.displayName)}</h2>`);
        bodyParts.push(`  <p class="lifespan">${escapeXml(person.lifespan)}</p>`);
        for (const para of person.biographyParagraphs) {
          bodyParts.push(`  <p>${escapeXml(para)}</p>`);
        }
        if (person.events.length > 0) {
          bodyParts.push('  <table><thead><tr><th>Date</th><th>Event</th><th>Place</th></tr></thead><tbody>');
          for (const ev of person.events) {
            bodyParts.push(
              `    <tr><td>${escapeXml(ev.dateLabel)}</td><td>${escapeXml(ev.description ? `${ev.kind}: ${ev.description}` : ev.kind)}</td><td>${escapeXml(ev.placeName ?? '')}</td></tr>`
            );
          }
          bodyParts.push('  </tbody></table>');
        }
        bodyParts.push('</article>');
      }
      const id = `ch-${String(chapterCounter).padStart(3, '0')}`;
      chapters.push({
        id,
        href: `${id}.xhtml`,
        title: chapter.title,
        xhtml: wrapXhtml(chapter.title, bodyParts.join('\n')),
      });
    }
  }

  if (ir.gazetteer.length > 0) {
    const items = ir.gazetteer
      .map(
        (p) =>
          `<li><strong>${escapeXml(p.name)}</strong>${p.summary ? ` — ${escapeXml(p.summary)}` : ''}</li>`
      )
      .join('\n');
    chapters.push({
      id: 'ch-gazetteer',
      href: 'gazetteer.xhtml',
      title: 'Historical Places Gazetteer',
      xhtml: wrapXhtml(
        'Historical Places Gazetteer',
        `<h1>Historical Places Gazetteer</h1><ul>${items}</ul>`
      ),
    });
  }

  if (ir.endnotes.length > 0) {
    const items = ir.endnotes
      .map(
        (n) =>
          `<li><strong>${n.index}.</strong> ${escapeXml([n.title, n.author, n.date].filter(Boolean).join('. '))}</li>`
      )
      .join('\n');
    chapters.push({
      id: 'ch-endnotes',
      href: 'endnotes.xhtml',
      title: 'Archive Source Directory',
      xhtml: wrapXhtml('Archive Source Directory', `<h1>Archive Source Directory</h1><ol>${items}</ol>`),
    });
  }

  const navItems = chapters
    .map((ch) => `      <li><a href="${ch.href}">${escapeXml(ch.title)}</a></li>`)
    .join('\n');
  const navXhtml = wrapXhtml(
    'Contents',
    `<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><h1>Contents</h1><ol>\n${navItems}\n</ol></nav>`
  );

  const manifestItems = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="css" href="styles.css" media-type="text/css"/>',
    ...chapters.map((ch) => `    <item id="${ch.id}" href="${ch.href}" media-type="application/xhtml+xml"/>`),
  ].join('\n');
  const spineItems = chapters.map((ch) => `    <itemref idref="${ch.id}"/>`).join('\n');

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:kinloom:${escapeXml(ir.contentHash)}</dc:identifier>
    <dc:title>${escapeXml(ir.title)}</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>${escapeXml(ir.familyName)}</dc:creator>
    <meta property="dcterms:modified">${escapeXml(ir.generatedAt.replace(/\.\d+Z$/, 'Z'))}</meta>
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine>
${spineItems}
  </spine>
</package>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const css = `body{font-family:Georgia,serif;line-height:1.55;color:#1e1c1a;margin:1em;}
h1{color:#1b2a41;border-bottom:1px solid #8c381e;padding-bottom:0.25em;}
h2{color:#1b2a41;margin-top:1.4em;}
.lifespan{color:#8c381e;font-style:italic;margin-top:-0.4em;}
.colophon{background:#f7f3e9;padding:0.8em;border:1px solid #c8bfa8;font-size:0.9em;}
table{width:100%;border-collapse:collapse;margin:0.8em 0;font-size:0.9em;}
th,td{border-bottom:1px solid #c8bfa8;padding:0.3em 0.4em;text-align:left;}`;

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: UTF8_ENCODER.encode('application/epub+zip'), storeOnly: true },
    { name: 'META-INF/container.xml', data: UTF8_ENCODER.encode(containerXml) },
    { name: 'OEBPS/content.opf', data: UTF8_ENCODER.encode(opf) },
    { name: 'OEBPS/nav.xhtml', data: UTF8_ENCODER.encode(navXhtml) },
    { name: 'OEBPS/styles.css', data: UTF8_ENCODER.encode(css) },
    ...chapters.map((ch) => ({
      name: `OEBPS/${ch.href}`,
      data: UTF8_ENCODER.encode(ch.xhtml),
    })),
  ];

  return {
    bytes: buildStoredZip(entries),
    filename: `${slugify(ir.familyName)}-archival-book.epub`,
    chapterCount: chapters.length,
    contentHash: ir.contentHash,
  };
}

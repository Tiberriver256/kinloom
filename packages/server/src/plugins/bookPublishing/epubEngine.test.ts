import fs from 'node:fs';
import path from 'node:path';
import {
  compileArchive,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { compileArchivalBookEpub } from './epubEngine.js';

function loadDemoArchive() {
  const dataDir = path.resolve(import.meta.dirname, '../../../../../examples/demo/data');
  const read = (f: string) => fs.readFileSync(path.join(dataDir, f), 'utf8');
  const siteConfig = parseKinloomConfigYaml(read('kinloom.config.yaml'));
  const { bundle } = compileArchive({
    people: parsePeopleYaml(read('people.yaml')),
    events: parseEventsYaml(read('events.yaml')),
    places: parsePlacesYaml(read('places.yaml')),
    sources: parseSourcesYaml(read('sources.yaml')),
    kinship: parseKinshipYaml(read('kinship.yaml')),
    media: parseMediaYaml(read('media.yaml')),
    narratives: parseNarrativesYaml(read('narratives.yaml')),
    siteConfig,
    mode: 'private',
    version: '0.1.0-test',
    generatedAt: '2026-12-07T00:00:00.000Z',
    referenceYear: 2026,
  });
  return { bundle, siteConfig };
}

describe('compileArchivalBookEpub (Workers-compatible Kindle EPUB 3.0)', () => {
  it('builds a valid OCF EPUB 3.0 archive with uncompressed mimetype first and redacted living people', async () => {
    const { bundle, siteConfig } = loadDemoArchive();
    // Inject a tiny 1x1 PNG data URI on the first deceased person to verify image embedding
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const bundleWithImg = {
      ...bundle,
      people: bundle.people.map((p, idx) =>
        idx === 0 && !p.is_living ? { ...p, portrait_url: tinyPng } : p
      ),
    };

    const result = await compileArchivalBookEpub({
      bundle: bundleWithImg,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        generatedAtIso: '2026-12-07T00:00:00.000Z',
        referenceYear: 2026,
      },
    });

    expect(result.bytes.byteLength).toBeGreaterThan(2000);
    expect(result.fileName.endsWith('.epub')).toBe(true);
    expect(result.chapterCount).toBeGreaterThanOrEqual(3);
    expect(result.embeddedImages).toBeGreaterThanOrEqual(1);
    expect(result.report.counts.includedPeople).toBeGreaterThan(0);

    // Verify PKZIP magic + uncompressed mimetype entry first per EPUB 3.0 OCF spec
    expect(result.bytes[0]).toBe(0x50); // 'P'
    expect(result.bytes[1]).toBe(0x4b); // 'K'
    expect(result.bytes[2]).toBe(0x03);
    expect(result.bytes[3]).toBe(0x04);
    const compressionMethod = (result.bytes[8] ?? 0) | ((result.bytes[9] ?? 0) << 8);
    expect(compressionMethod).toBe(0); // STORED
    const headerAscii = new TextDecoder().decode(result.bytes.slice(30, 58));
    expect(headerAscii).toBe('mimetypeapplication/epub+zip');

    // Verify key OCF/OPF/NCX/NAV filenames appear in central directory
    const fullLatin1 = new TextDecoder('latin1').decode(result.bytes);
    expect(fullLatin1).toContain('META-INF/container.xml');
    expect(fullLatin1).toContain('OEBPS/content.opf');
    expect(fullLatin1).toContain('OEBPS/nav.xhtml');
    expect(fullLatin1).toContain('OEBPS/toc.ncx');
    expect(fullLatin1).toContain('OEBPS/title.xhtml');
    expect(fullLatin1).toContain('OEBPS/images/img-0001.png');
  });
});

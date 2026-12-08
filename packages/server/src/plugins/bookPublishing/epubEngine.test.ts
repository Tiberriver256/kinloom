import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import {
  type ArchiveBundle,
  compileArchive,
  parseEventsYaml,
  parseKinloomConfig,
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

function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf8');
  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset + 30 <= bytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 8 ? new Uint8Array(inflateRawSync(raw)) : raw);
    offset = dataStart + compressedSize;
  }
  return entries;
}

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

  it('embeds jpg, webp, and gif portraits with deduplication and renders rich markdown narratives, vitals, places, and branch sorting', async () => {
    const tinyGif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const tinyWebp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    const tinyJpg =
      'data:image/jpg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const badDataUri = 'data:image/png;base64,%%%not-valid-base64%%%';

    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Demo Chronicle',
        familyName: 'Jones',
        gedcomSourceName: 'DEMO_SYNTHETIC',
      },
      branches: [
        { id: 'alpha_branch', label: 'Alpha Line', surnames: ['Jones'], lineageGroups: ['alpha_branch'] },
      ],
    });

    const { bundle } = compileArchive({
      people: [
        {
          id: 'p_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'alpha_branch',
          birth_edtf: '1850-03-14',
          death_edtf: '1922-11-02',
          portrait_url: tinyJpg,
        },
        {
          id: 'p_alex',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'alpha_branch',
          birth_edtf: '1850-07-01',
          death_edtf: '1918',
          portrait_url: tinyJpg,
        },
        {
          id: 'p_zhang',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Wei',
          surname: 'Zhang',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'west_coast',
          birth_edtf: 'unknown',
          death_edtf: '',
          portrait_url: badDataUri,
        },
        {
          id: 'p_morgan',
          slug: 'morgan-reid',
          full_name: 'Morgan Reid',
          given_name: 'Morgan',
          surname: 'Reid',
          alt_names: [],
          sex: 'X',
          is_living: false,
          lineage_group: 'west_coast',
          birth_edtf: '',
          death_edtf: '',
          portrait_url: tinyWebp,
        },
        {
          id: 'p_unassigned',
          slug: 'pat-unassigned',
          full_name: 'Pat Unassigned',
          given_name: 'Pat',
          surname: 'Unassigned',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: '',
          birth_edtf: '1835',
          death_edtf: '1899',
          portrait_url: 'https://archive.example.com/not-inline.jpg',
        },
      ],
      events: [
        {
          id: 'ev_birth_morgan',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'birth',
          title: 'Birth of Morgan Reid',
          summary: '',
          edtf_date: '1861-04-09',
          place_id: 'pl_springfield',
          participants: [
            { person_id: 'p_morgan', role: 'principal' },
            { person_id: 'p_morgan', role: 'witness' },
          ],
          sources: [],
        },
        {
          id: 'ev_death_morgan',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'death',
          title: 'Death of Morgan Reid',
          summary: '',
          edtf_date: '1930-01-12',
          place_id: 'pl_missing_place',
          participants: [{ person_id: 'p_morgan', role: 'principal' }],
          sources: [],
        },
        {
          id: 'ev_undated_sidney',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'residence',
          title: 'Homestead Residency',
          summary: '',
          edtf_date: '',
          place_id: 'pl_springfield',
          participants: [{ person_id: 'p_sidney', role: 'principal' }],
          sources: [],
        },
      ],
      places: [
        {
          id: 'pl_springfield',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Sangamon County, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.78,
          lng: -89.65,
          summary: 'Town near **Sangamon** river.',
        },
        {
          id: 'pl_harbor',
          slug: 'harbor',
          name: 'Harbor',
          full_name: 'Harbor',
          place_type: 'town',
          parent_id: null,
          lat: 41.88,
          lng: -87.63,
        },
      ],
      sources: [
        {
          id: 'src_county',
          citation: 'County Register, Book 4, p. 12',
          source_type: 'original',
        },
      ],
      kinship: [],
      media: [
        {
          id: 'med_zhang_portrait',
          file: tinyGif,
          kind: 'portrait',
          person_id: 'p_zhang',
          caption: 'Zhang Wei portrait',
        },
      ],
      narratives: [
        {
          id: 'nar_sidney',
          slug: 'sidney-bio',
          title: 'Life of Sidney Jones',
          subject_person_id: 'p_sidney',
          person_ids: ['p_sidney', 'p_alex'],
          place_ids: ['pl_springfield'],
          event_ids: ['ev_undated_sidney'],
          source_ids: ['src_county'],
          body_md: [
            '## Early Years\r',
            'Met [[person:p_alex|Alex Garcia]] in [[place:pl_springfield]] with **bold** and *italic* notes.[^src_county]\r',
            'Second line in same paragraph.\r',
            '\r',
            '- Worked at the mill\r',
            '* Kept daily ledgers\r',
            '\r',
            '> Quoted family letter\r',
            '>   \r',
            'Closing line after quote.',
          ].join('\n'),
        },
        {
          id: 'nar_general',
          slug: 'general-note',
          title: 'General Archive Note',
          person_ids: [],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Archive-level note not tied to one subject person.',
        },
      ],
      siteConfig,
      mode: 'private',
      version: '0.1.0-test',
      generatedAt: '2026-12-07T00:00:00.000Z',
      referenceYear: 2026,
    });

    const result = await compileArchivalBookEpub({
      bundle,
      siteConfig,
      options: {
        title: 'Synthetic Family Chronicle',
        dedication: 'For future readers',
      },
    });

    // 3 unique embedded images: tinyJpg (deduped across Sidney & Alex), tinyWebp (Morgan), tinyGif (Zhang fallback media)
    expect(result.embeddedImages).toBe(3);
    const entries = readZipEntries(result.bytes);
    const decoder = new TextDecoder('utf8');

    const titleXhtml = decoder.decode(entries.get('OEBPS/title.xhtml'));
    expect(titleXhtml).toContain('For future readers');

    const opf = decoder.decode(entries.get('OEBPS/content.opf'));
    expect(opf).toContain('media-type="image/jpeg"');
    expect(opf).toContain('media-type="image/webp"');
    expect(opf).toContain('media-type="image/gif"');

    // Equal-sized branches sorted alphabetically: alpha_branch -> Alpha Line Branch, west_coast -> west coast Branch, plus family fallback
    const ch1 = decoder.decode(entries.get('OEBPS/ch-branch-01.xhtml'));
    expect(ch1).toContain('<h2>Alpha Line Branch</h2>');
    // Same birth year (1850) sorted by full_name: Alex Garcia before Sidney Jones
    expect(ch1.indexOf('Alex Garcia')).toBeLessThan(ch1.indexOf('Sidney Jones'));
    expect(ch1).toContain('<h4 class="bio-subhead">Early Years</h4>');
    expect(ch1).toContain('<strong>bold</strong>');
    expect(ch1).toContain('<em>italic</em>');
    expect(ch1).toContain('Alex Garcia');
    expect(ch1).not.toContain('[^src_county]');
    expect(ch1).toContain('<ul><li>Worked at the mill</li><li>Kept daily ledgers</li></ul>');
    expect(ch1).toContain('<blockquote><p>Quoted family letter</p></blockquote>');
    expect(ch1).toContain('<td>Undated</td><td>Homestead Residency</td><td>Springfield</td>');

    const ch2 = decoder.decode(entries.get('OEBPS/ch-branch-02.xhtml'));
    expect(ch2).toContain('<h2>west coast Branch</h2>');
    expect(ch2).toContain('<dt>Born:</dt><dd>9 April 1861 — Springfield</dd>');
    expect(ch2).toContain('<dt>Died:</dt><dd>12 January 1930</dd>');

    const placesXhtml = decoder.decode(entries.get('OEBPS/places.xhtml'));
    expect(placesXhtml).toContain('<strong>Springfield</strong> (Springfield, Sangamon County, Illinois)');
    expect(placesXhtml).toContain('<strong>Sangamon</strong>');
    expect(placesXhtml).toContain('<li><strong>Harbor</strong></li>');

    const sourcesXhtml = decoder.decode(entries.get('OEBPS/sources.xhtml'));
    expect(sourcesXhtml).toContain('County Register');
  });

  it('supports single-branch filtering, empty places/sources, punctuation-only title slug fallback, and STORED-only ZIP when CompressionStream is absent', async () => {
    const { bundle, siteConfig } = loadDemoArchive();
    const minimalBundle: ArchiveBundle = {
      ...bundle,
      places: [],
      sources: [],
    };

    const originalCompressionStream = globalThis.CompressionStream;
    try {
      // Simulate a minimal JS runtime lacking CompressionStream to verify uncompressed ZIP fallback
      Object.defineProperty(globalThis, 'CompressionStream', {
        value: undefined,
        configurable: true,
        writable: true,
      });

      const filtered = await compileArchivalBookEpub({
        bundle: minimalBundle,
        siteConfig,
        options: {
          title: '!!!',
          subtitle: '',
          branchId: 'ancestor',
        },
      });

      expect(filtered.fileName).toBe('item-kindle.epub');
      // Only Title & Colophon + single Family Biographies chapter (no Places or Sources)
      expect(filtered.chapterCount).toBe(2);
      const entries = readZipEntries(filtered.bytes);
      const decoder = new TextDecoder('utf8');
      const ch1 = decoder.decode(entries.get('OEBPS/ch-branch-01.xhtml'));
      expect(ch1).toContain('<h2>Family Biographies</h2>');
      expect(entries.has('OEBPS/places.xhtml')).toBe(false);
      expect(entries.has('OEBPS/sources.xhtml')).toBe(false);

      // Default options call (no options object passed) still succeeds with public privacy defaults
      const withDefaults = await compileArchivalBookEpub({
        bundle: minimalBundle,
        siteConfig,
      });
      expect(withDefaults.report.edition).toBe('public');
      expect(withDefaults.chapterCount).toBeGreaterThanOrEqual(2);
    } finally {
      Object.defineProperty(globalThis, 'CompressionStream', {
        value: originalCompressionStream,
        configurable: true,
        writable: true,
      });
    }

    // Also verify throwing CompressionStream, malformed base64 data URI (with atob), Buffer base64 fallback (no atob),
    // and non-numeric generatedAtIso fallback
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const fallbackBundle: ArchiveBundle = {
      ...minimalBundle,
      people: minimalBundle.people.map((p, idx) =>
        idx === 0 && !p.is_living
          ? { ...p, portrait_url: tinyPng }
          : idx === 1 && !p.is_living
            ? { ...p, portrait_url: 'data:image/png;base64,a' }
            : p
      ),
    };
    const originalAtob = globalThis.atob;
    try {
      Object.defineProperty(globalThis, 'CompressionStream', {
        value: class ThrowingCompressionStream {
          constructor() {
            throw new Error('deflate unsupported');
          }
        },
        configurable: true,
        writable: true,
      });
      const resWithAtob = await compileArchivalBookEpub({
        bundle: fallbackBundle,
        siteConfig,
        options: { generatedAtIso: 'not-a-date' },
      });
      expect(resWithAtob.embeddedImages).toBe(1);
      expect(resWithAtob.bytes[0]).toBe(0x50);

      Object.defineProperty(globalThis, 'atob', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const resWithBuffer = await compileArchivalBookEpub({
        bundle: {
          ...minimalBundle,
          people: minimalBundle.people.map((p, idx) =>
            idx === 0 && !p.is_living ? { ...p, portrait_url: tinyPng } : p
          ),
        },
        siteConfig,
      });
      expect(resWithBuffer.embeddedImages).toBe(1);
    } finally {
      Object.defineProperty(globalThis, 'CompressionStream', {
        value: originalCompressionStream,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'atob', {
        value: originalAtob,
        configurable: true,
        writable: true,
      });
    }
  });
});

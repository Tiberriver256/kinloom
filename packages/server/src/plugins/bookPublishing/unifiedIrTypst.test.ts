import type { ArchiveBundle, KinloomSiteConfig, MediaItem, Person } from '@kinloom/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileBookIr } from './bookIrCompiler.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import {
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  escapeTypst,
  escapeTypstString,
} from './typstEmitter.js';

function makeSiteConfig(title = 'Alder Family Archive'): KinloomSiteConfig {
  return {
    site: {
      title,
      subtitle: 'Archival Family Chronicle',
      description: 'Test archive',
      base_url: 'https://archive.example.com',
      mode: 'public',
    },
    branches: [
      { id: 'main', label: 'Main Lineage' },
      { id: 'collateral', label: 'Collateral Line' },
    ],
  } as unknown as KinloomSiteConfig;
}

function makePerson(
  id: string,
  fullName: string,
  birthYear: number,
  deathYear: number,
  lineage = 'main'
): Person {
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: fullName.split(' ')[0] ?? fullName,
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    birth_edtf: `${birthYear}-03-14`,
    death_edtf: `${deathYear}-11-02`,
    is_living: false,
    lineage_group: lineage,
    primary_place_id: null,
  } as unknown as Person;
}

function makeArchiveBundle(params: {
  readonly peopleCount: number;
  readonly bioParagraphsPerPerson?: number;
  readonly charsPerParagraph?: number;
  readonly includeLivingCount?: number;
  readonly eventsPerPerson?: number;
  readonly media?: readonly MediaItem[];
}): ArchiveBundle {
  const people: Person[] = [];
  const narratives: NonNullable<ArchiveBundle['narratives']> = [];
  const events: ArchiveBundle['events'] = [];
  const sources: ArchiveBundle['sources'] = [
    {
      id: 'src-census-1880',
      citation: '1880 United States Federal Census, Ottawa County, Michigan',
      author: 'U.S. Census Bureau',
      source_type: 'census',
    } as unknown as ArchiveBundle['sources'][number],
  ];
  const places: ArchiveBundle['places'] = [
    {
      id: 'pl-hudsonville',
      name: 'Hudsonville, Ottawa County, Michigan',
      lat: 42.8709,
      lng: -85.865,
      summary: 'Agricultural settlement in western Michigan.',
    } as unknown as ArchiveBundle['places'][number],
  ];

  const bioParas = params.bioParagraphsPerPerson ?? 2;
  const paraChars = params.charsPerParagraph ?? 140;
  const evCount = params.eventsPerPerson ?? 2;

  for (let i = 0; i < params.peopleCount; i += 1) {
    const id = `p-${String(i + 1).padStart(4, '0')}`;
    const birth = 1750 + (i % 180);
    const death = birth + 62;
    const lineage = i % 3 === 0 ? 'collateral' : 'main';
    people.push(makePerson(id, `Ancestor ${i + 1} Alder`, birth, death, lineage));

    if (bioParas > 0) {
      const paragraphs: string[] = [];
      for (let p = 0; p < bioParas; p += 1) {
        const marker = `BIO_MARKER_${id}_P${p + 1}`;
        const filler = 'Historical family record and community chronicle. '.repeat(
          Math.max(1, Math.ceil(paraChars / 48))
        );
        paragraphs.push(`${marker} ${filler.slice(0, paraChars)}`);
      }
      narratives.push({
        id: `nar-${id}`,
        slug: `nar-${id}`,
        subject_person_id: id,
        person_ids: [id],
        event_ids: [],
        place_ids: [],
        media_ids: [],
        source_ids: [],
        tags: [],
        title: `Life of Ancestor ${i + 1}`,
        body_md: paragraphs.join('\n\n'),
      } as unknown as NonNullable<ArchiveBundle['narratives']>[number]);
    }

    for (let e = 0; e < evCount; e += 1) {
      events.push({
        id: `ev-${id}-${e}`,
        participants: [{ person_id: id, role: 'subject' }],
        scope: 'personal',
        event_kind: 'point_event',
        category: e === 0 ? 'birth' : 'residence',
        title: e === 0 ? 'Birth' : `Census Residence ${e}`,
        edtf_date: `${birth + e * 20}`,
        place_id: 'pl-hudsonville',
        sources: [{ source_id: 'src-census-1880', confidence: 'high' }],
      } as unknown as ArchiveBundle['events'][number]);
    }
  }

  for (let l = 0; l < (params.includeLivingCount ?? 0); l += 1) {
    people.push({
      id: `living-${l + 1}`,
      slug: `living-${l + 1}`,
      full_name: `Secret Living Relative ${l + 1}`,
      given_name: 'Secret',
      surname: 'Relative',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1998-05-01',
      is_living: true,
      lineage_group: 'main',
      primary_place_id: null,
    } as unknown as Person);
  }

  return {
    schemaVersion: 1,
    generatedAt: '2026-12-09T12:00:00Z',
    people,
    events,
    places,
    sources,
    media: params.media ?? [],
    narratives,
    kinship: [],
    residence_spans: [],
  } as unknown as ArchiveBundle;
}

describe('Unified Single-IR -> Typst + EPUB Book Publishing Engine', () => {
  it('handles empty (0 people) and single-person (1 person) families cleanly without crashing', async () => {
    const emptyIr = await compileBookIr({
      bundle: makeArchiveBundle({ peopleCount: 0 }),
      siteConfig: makeSiteConfig(),
      options: { generatedAtIso: '2026-12-09T12:00:00Z' },
    });
    expect(emptyIr.volumes.length).toBe(1);
    expect(emptyIr.stats.includedPeople).toBe(0);
    const firstEmptyVol = emptyIr.volumes[0];
    expect(firstEmptyVol).toBeDefined();
    if (!firstEmptyVol) return;
    const emptyTypst = emitTypstVolumeFromIr(emptyIr, firstEmptyVol, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(emptyTypst).toContain('#set page(');
    const emptyEpub = emitEpubFromBookIr(emptyIr);
    expect(emptyEpub.bytes.byteLength).toBeGreaterThan(200);

    const singleIr = await compileBookIr({
      bundle: makeArchiveBundle({ peopleCount: 1, bioParagraphsPerPerson: 3 }),
      siteConfig: makeSiteConfig(),
      options: { generatedAtIso: '2026-12-09T12:00:00Z' },
    });
    expect(singleIr.stats.includedPeople).toBe(1);
    expect(singleIr.volumes.length).toBe(1);
    const firstSingleVol = singleIr.volumes[0];
    expect(firstSingleVol).toBeDefined();
    if (!firstSingleVol) return;
    const typst = emitTypstVolumeFromIr(singleIr, firstSingleVol, {
      trimPreset: 'us-letter-landscape',
    });
    expect(typst).toContain('Ancestor 1 Alder');
    expect(typst).toContain('BIO\\_MARKER\\_p-0001\\_P3');
  });

  it('auto-splits very large families (450+ people) into multiple volumes with 100% person conservation', async () => {
    const bundle = makeArchiveBundle({
      peopleCount: 450,
      bioParagraphsPerPerson: 4,
      charsPerParagraph: 260,
      eventsPerPerson: 3,
    });
    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig(),
      options: {
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 180,
        maxPagesPerVolume: 240,
      },
    });

    expect(ir.volumes.length).toBeGreaterThan(1);
    const totalAcrossVolumes = ir.volumes.reduce((acc, v) => acc + v.personCount, 0);
    expect(totalAcrossVolumes).toBe(450);

    for (const vol of ir.volumes) {
      const typst = emitTypstVolumeFromIr(ir, vol, { trimPreset: 'quarto-8.5x11' });
      expect(typst).toContain('Volume ');
      const cover = emitTypstCoverFromIr(ir, vol, {
        trimPreset: 'quarto-8.5x11',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        actualPageCount: vol.estimatedPages,
      });
      expect(cover).toContain('#grid(');
    }
  });

  it('handles arbitrarily huge single biographies (60,000+ chars) with zero truncation and zero unbreakable-block clipping', async () => {
    const bundle = makeArchiveBundle({
      peopleCount: 3,
      bioParagraphsPerPerson: 120,
      charsPerParagraph: 520,
      eventsPerPerson: 10,
    });
    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig(),
      options: { generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    const allDossiers = ir.volumes.flatMap((v) => v.chapters.flatMap((c) => c.people));
    expect(allDossiers.length).toBe(3);
    for (const dossier of allDossiers) {
      expect(dossier.biographyParagraphs.length).toBe(120);
      expect(dossier.biographyParagraphs[119]).toContain('_P120');
    }

    const fullTypst = ir.volumes
      .map((v) => emitTypstVolumeFromIr(ir, v, { trimPreset: 'quarto-8.5x11' }))
      .join('\n');
    expect(fullTypst).toContain('BIO\\_MARKER\\_p-0001\\_P1');
    expect(fullTypst).toContain('BIO\\_MARKER\\_p-0001\\_P120');
    const codeOnly = fullTypst
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(codeOnly).not.toContain('breakable: false');

    const epub = emitEpubFromBookIr(ir);
    const epubText = new TextDecoder().decode(epub.bytes);
    expect(epubText).toContain('BIO_MARKER_p-0001_P1');
    expect(epubText).toContain('BIO_MARKER_p-0001_P120');
  });

  it('enforces mandatory living-person privacy redaction across Book IR, Typst, and EPUB', async () => {
    const bundle = makeArchiveBundle({
      peopleCount: 5,
      includeLivingCount: 3,
    });
    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig(),
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    expect(ir.stats.includedPeople).toBe(5);
    expect(ir.stats.excludedLivingPeople).toBe(3);

    const firstVol = ir.volumes[0];
    expect(firstVol).toBeDefined();
    if (!firstVol) return;
    const typst = emitTypstVolumeFromIr(ir, firstVol, { trimPreset: 'quarto-8.5x11' });
    expect(typst).not.toContain('Secret Living Relative');

    const epubText = new TextDecoder().decode(emitEpubFromBookIr(ir).bytes);
    expect(epubText).not.toContain('Secret Living Relative');
  });

  it('embeds dossier portraits and multi-person archival photo plates when resolveMediaPath is provided', async () => {
    const media: MediaItem[] = [
      {
        id: 'med-portrait-1',
        kind: 'portrait',
        person_id: 'p-0001',
        file: '/media/portrait-lincoln.jpg',
        caption: 'Alexander Gardner portrait, November 1863',
        date_edtf: '1863-11-08',
      } as unknown as MediaItem,
      {
        id: 'med-shared-monument',
        kind: 'headstone',
        person_ids: ['p-0001', 'p-0002'],
        file: '/media/oak-ridge-tomb.jpg',
        caption: 'Lincoln Tomb at Oak Ridge Cemetery, Springfield',
        date_edtf: '1882',
      } as unknown as MediaItem,
      {
        id: 'med-oral-audio',
        kind: 'audio_oral_history',
        person_id: 'p-0001',
        file: '/media/reading.mp3',
        caption: 'Spoken reading',
      } as unknown as MediaItem,
    ];
    const bundle = makeArchiveBundle({ peopleCount: 2, media });
    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig('Lincoln & Todd Historical Archive'),
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    const firstVol = ir.volumes[0];
    expect(firstVol).toBeDefined();
    if (!firstVol) return;
    expect(firstVol.photoPlates.map((p) => p.id)).toEqual(['med-shared-monument']);

    const withoutResolver = emitTypstVolumeFromIr(ir, firstVol, {
      trimPreset: 'quarto-8.5x11',
    });
    // Vector SVG timelines, crests, and maps render via `bytes("<svg...")` even without a raster media resolver,
    // while raster file paths are omitted cleanly.
    expect(withoutResolver).toContain('#image(bytes("<svg');
    expect(withoutResolver).not.toContain('/media/portrait-lincoln.jpg');
    expect(withoutResolver).not.toContain('/media/oak-ridge-tomb.jpg');

    const withResolver = emitTypstVolumeFromIr(ir, firstVol, {
      trimPreset: 'quarto-8.5x11',
      resolveMediaPath: (file) => (file.endsWith('.jpg') ? file : null),
    });
    expect(withResolver).toContain('#kin-tight-art("/media/portrait-lincoln.jpg"');
    expect(withResolver).toContain('[Selected Archival Plates & Historic Sites]');
    expect(withResolver).toContain('#kin-tight-art("/media/oak-ridge-tomb.jpg"');
    expect(withResolver).toContain('Lincoln Tomb at Oak Ridge Cemetery, Springfield');
  });

  it('safely escapes hostile Typst syntax characters in archival text and document string metadata', () => {
    const escaped = escapeTypst(
      'Price: $50 #import @preview <tag> *bold* _it_ `code` [arr] ~tilde~ // url https://example.com = eq — dash'
    );
    expect(escaped).toContain('\\$50');
    expect(escaped).toContain('\\#import');
    expect(escaped).toContain('\\@preview');
    expect(escaped).toContain('\\<tag\\>');
    expect(escaped).toContain('\\/\\/');
    expect(escaped).toContain('\\= eq');

    expect(escapeTypstString(null)).toBe('');
    expect(escapeTypstString('Archive "Heritage" #1\\Vol\nLine2')).toBe(
      'Archive \\"Heritage\\" #1\\\\Vol Line2'
    );
  });

  it('satisfies scale, conservation, privacy, and determinism invariants across arbitrary family shapes (property-based)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          peopleCount: fc.integer({ min: 0, max: 65 }),
          bioParagraphsPerPerson: fc.integer({ min: 0, max: 6 }),
          charsPerParagraph: fc.integer({ min: 40, max: 320 }),
          includeLivingCount: fc.integer({ min: 0, max: 8 }),
          trimPreset: fc.constantFrom<'quarto-8.5x11' | 'us-letter-landscape'>(
            'quarto-8.5x11',
            'us-letter-landscape'
          ),
        }),
        async ({
          peopleCount,
          bioParagraphsPerPerson,
          charsPerParagraph,
          includeLivingCount,
          trimPreset,
        }) => {
          const bundle = makeArchiveBundle({
            peopleCount,
            bioParagraphsPerPerson,
            charsPerParagraph,
            includeLivingCount,
            eventsPerPerson: 1,
          });
          const siteConfig = makeSiteConfig();
          const ir1 = await compileBookIr({
            bundle,
            siteConfig,
            options: {
              edition: 'public',
              generatedAtIso: '2026-12-09T12:00:00Z',
              targetPagesPerVolume: 60,
              maxPagesPerVolume: 90,
            },
          });
          const ir2 = await compileBookIr({
            bundle,
            siteConfig,
            options: {
              edition: 'public',
              generatedAtIso: '2026-12-09T12:00:00Z',
              targetPagesPerVolume: 60,
              maxPagesPerVolume: 90,
            },
          });

          // Determinism invariant
          expect(ir1.contentHash).toBe(ir2.contentHash);
          // Person conservation invariant
          const sumAcrossVolumes = ir1.volumes.reduce((acc, v) => acc + v.personCount, 0);
          expect(sumAcrossVolumes).toBe(peopleCount);
          expect(ir1.stats.includedPeople).toBe(peopleCount);
          expect(ir1.stats.excludedLivingPeople).toBe(includeLivingCount);

          // Typst emission invariant: valid page header, no breakable: false, no living leakage
          for (const vol of ir1.volumes) {
            const typst = emitTypstVolumeFromIr(ir1, vol, { trimPreset });
            expect(typst).toContain('#set page(');
            const codeOnly = typst
              .split('\n')
              .filter((line) => !line.trim().startsWith('//'))
              .join('\n');
            expect(codeOnly).not.toContain('breakable: false');
            expect(typst).not.toContain('Secret Living Relative');
          }

          // EPUB emission invariant: valid ZIP header & zero living leakage
          const epub = emitEpubFromBookIr(ir1);
          expect(epub.bytes[0]).toBe(0x50); // 'P'
          expect(epub.bytes[1]).toBe(0x4b); // 'K'
          expect(new TextDecoder().decode(epub.bytes)).not.toContain('Secret Living Relative');
        }
      ),
      { numRuns: 20 }
    );
  });
});

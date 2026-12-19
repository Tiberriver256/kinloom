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

  it('sorts EDTF prefix/qualified dates numerically in lineageSections and fallback chapters', async () => {
    const edtfSpecs = [
      { id: 'p-1710', name: 'Riley Alder', birthEdtf: '1710?' },
      { id: 'p-missing', name: 'Casey Alder', birthEdtf: '' },
      { id: 'p-1617', name: 'Morgan Alder', birthEdtf: '..1617-12-26' },
      { id: 'p-1700', name: 'Taylor Alder', birthEdtf: '/1700' },
      { id: 'p-1695', name: 'Jordan Alder', birthEdtf: '/1695' },
      { id: 'p-1525', name: 'Sidney Alder', birthEdtf: '1525~' },
      { id: 'p-1648', name: 'Alex Alder', birthEdtf: '1648' },
      { id: 'p-1617-early', name: 'Quinn Alder', birthEdtf: '1617-01-05' },
    ];
    const people: Person[] = edtfSpecs.map(
      (spec) =>
        ({
          id: spec.id,
          slug: spec.id,
          full_name: spec.name,
          given_name: spec.name.split(' ')[0] ?? spec.name,
          surname: 'Alder',
          alt_names: [],
          sex: 'U',
          birth_edtf: spec.birthEdtf,
          death_edtf: '',
          birth_year: null,
          death_year: null,
          is_living: false,
          lineage_group: 'main',
          branch: 'main',
          primary_place_id: null,
        }) as unknown as Person
    );
    const bundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-09T12:00:00Z',
      people,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
      residence_spans: [],
    } as unknown as ArchiveBundle;

    const siteConfigWithSections = {
      ...makeSiteConfig(),
      lineageSections: [
        {
          id: 'sec-main',
          title: 'Main Lineage',
          branchId: 'main',
          lineageGroups: ['main'],
        },
      ],
    } as unknown as KinloomSiteConfig;

    const ir = await compileBookIr({
      bundle,
      siteConfig: siteConfigWithSections,
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    const orderedIds = ir.volumes.flatMap((v) => v.chapters.flatMap((c) => c.people.map((p) => p.id)));
    expect(orderedIds).toEqual([
      'p-1525',
      'p-1617-early',
      'p-1617',
      'p-1648',
      'p-1695',
      'p-1700',
      'p-1710',
      'p-missing',
    ]);
  });

  it('keeps adjacent married spouses together across Part 1 / Part 2 and volume boundaries when feasible', async () => {
    const people: Person[] = [];
    const narratives: NonNullable<ArchiveBundle['narratives']> = [];
    const longParagraph = 'Historical parish register and probate inventory record. '.repeat(35).trim();

    for (let i = 0; i < 8; i += 1) {
      const id = `p-sp-${i + 1}`;
      const birthYear = 1780 + i * 2;
      people.push(makePerson(id, `Member ${i + 1} Alder`, birthYear, birthYear + 65, 'main'));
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
        title: `Life of Member ${i + 1}`,
        body_md: [longParagraph, longParagraph, longParagraph, longParagraph].join('\n\n'),
      } as unknown as NonNullable<ArchiveBundle['narratives']>[number]);
    }

    const baseBundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-09T12:00:00Z',
      people,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives,
      kinship: [],
      residence_spans: [],
    } as unknown as ArchiveBundle;

    const siteConfig = {
      ...makeSiteConfig(),
      lineageSections: [{ id: 'sec-main', title: 'Main Lineage', lineageGroups: ['main'] }],
    } as unknown as KinloomSiteConfig;

    // First discover the exact natural split index without spouse edges so the test targets a real boundary.
    const uncoupledIr = await compileBookIr({
      bundle: baseBundle,
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 34,
        maxPagesPerVolume: 44,
      },
    });
    expect(uncoupledIr.volumes.length).toBeGreaterThanOrEqual(2);
    const vol1People = uncoupledIr.volumes[0]!.chapters.flatMap((c) => c.people);
    const vol2People = uncoupledIr.volumes[1]!.chapters.flatMap((c) => c.people);
    const leftId = vol1People[vol1People.length - 1]!.id;
    const rightId = vol2People[0]!.id;

    // Now mark the two boundary-straddling people as married spouses.
    const coupledBundle: ArchiveBundle = {
      ...baseBundle,
      kinship: [{ from: leftId, to: rightId, relation: 'spouse' }],
    } as unknown as ArchiveBundle;

    const coupledIr = await compileBookIr({
      bundle: coupledBundle,
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 34,
        maxPagesPerVolume: 44,
      },
    });

    const findVolumeFor = (personId: string): number =>
      coupledIr.volumes.findIndex((v) => v.chapters.some((c) => c.people.some((p) => p.id === personId)));

    expect(coupledIr.volumes.length).toBeGreaterThanOrEqual(2);
    expect(findVolumeFor(leftId)).toBe(findVolumeFor(rightId));
    expect(coupledIr.volumes.reduce((sum, v) => sum + v.personCount, 0)).toBe(people.length);

    // Also verify the hard maxContentLines overflow path (tight ceiling where keeping both exceeds max,
    // so the earlier spouse moves forward into the next volume alongside their partner) and fallback chapters.
    const tightCoupledIr = await compileBookIr({
      bundle: coupledBundle,
      siteConfig: makeSiteConfig(),
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 30,
        maxPagesPerVolume: 32,
      },
    });
    const findTightVol = (personId: string): number =>
      tightCoupledIr.volumes.findIndex((v) =>
        v.chapters.some((c) => c.people.some((p) => p.id === personId))
      );
    expect(tightCoupledIr.volumes.length).toBeGreaterThanOrEqual(2);
    expect(findTightVol(leftId)).toBe(findTightVol(rightId));
    expect(tightCoupledIr.volumes.reduce((sum, v) => sum + v.personCount, 0)).toBe(people.length);
  });

  it('infers missing birth dates via kinship/events and sorts dossier children and siblings numerically', async () => {
    const parent = {
      ...makePerson('p-par', 'Sidney Alder', 1620, 1688, 'main'),
      birth_edtf: '1620~',
      birth_year: null,
    } as unknown as Person;
    const undatedSpouse = {
      ...makePerson('p-sp', 'Morgan Alder', 0, 0, 'main'),
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    } as unknown as Person;
    const childLatePrefix = {
      ...makePerson('p-c-late', 'Jordan Alder', 0, 0, 'main'),
      birth_edtf: '..1652-09-14',
      death_edtf: '1715',
      birth_year: null,
    } as unknown as Person;
    const childEarlyApprox = {
      ...makePerson('p-c-early', 'Alex Alder', 0, 0, 'main'),
      birth_edtf: '1645~',
      death_edtf: '1710',
      birth_year: null,
    } as unknown as Person;
    const childSlash = {
      ...makePerson('p-c-mid', 'Taylor Alder', 0, 0, 'main'),
      birth_edtf: '/1649',
      death_edtf: '1712',
      birth_year: null,
    } as unknown as Person;
    const fromBaptism = {
      ...makePerson('p-bap', 'Quinn Alder', 0, 0, 'main'),
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    } as unknown as Person;

    const bundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-09T12:00:00Z',
      people: [childLatePrefix, undatedSpouse, childSlash, fromBaptism, childEarlyApprox, parent],
      events: [
        {
          id: 'ev-bap',
          participants: [{ person_id: 'p-bap', role: 'subject' }],
          scope: 'personal',
          event_kind: 'point_event',
          category: 'birth',
          title: 'Baptism',
          edtf_date: '1635-04-12',
          place_id: null,
          sources: [],
        },
      ],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [
        { from: 'p-par', to: 'p-sp', relation: 'spouse' },
        { from: 'p-par', to: 'p-c-late', relation: 'parent' },
        { from: 'p-par', to: 'p-c-early', relation: 'parent' },
        { from: 'p-par', to: 'p-c-mid', relation: 'parent' },
      ],
      residence_spans: [],
    } as unknown as ArchiveBundle;

    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig(),
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    const dossiers = ir.volumes.flatMap((v) => v.chapters.flatMap((c) => c.people));
    expect(dossiers.map((d) => d.id)).toEqual(['p-par', 'p-sp', 'p-bap', 'p-c-early', 'p-c-mid', 'p-c-late']);
    const parentDossier = dossiers.find((d) => d.id === 'p-par');
    expect(parentDossier?.kinship?.children.map((c) => c.personId)).toEqual([
      'p-c-early',
      'p-c-mid',
      'p-c-late',
    ]);
    const midChildDossier = dossiers.find((d) => d.id === 'p-c-mid');
    expect(midChildDossier?.kinship?.siblings?.map((s) => s.personId)).toEqual(['p-c-early', 'p-c-late']);
  });

  it('respects maxContentLines when two adjacent giant biographies cannot share a volume', async () => {
    const giantPara = 'Comprehensive archival biography and documentary proof transcript. '
      .repeat(260)
      .trim();
    const giantA = makePerson('p-giant-a', 'Sidney Alder', 1800, 1870, 'main');
    const giantB = makePerson('p-giant-b', 'Morgan Alder', 1802, 1872, 'main');
    const bundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-09T12:00:00Z',
      people: [giantA, giantB],
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [
        {
          id: 'nar-ga',
          slug: 'nar-ga',
          subject_person_id: 'p-giant-a',
          person_ids: ['p-giant-a'],
          event_ids: [],
          place_ids: [],
          media_ids: [],
          source_ids: [],
          tags: [],
          title: 'Giant A',
          body_md: [giantPara, giantPara, giantPara, giantPara].join('\n\n'),
        },
        {
          id: 'nar-gb',
          slug: 'nar-gb',
          subject_person_id: 'p-giant-b',
          person_ids: ['p-giant-b'],
          event_ids: [],
          place_ids: [],
          media_ids: [],
          source_ids: [],
          tags: [],
          title: 'Giant B',
          body_md: [giantPara, giantPara, giantPara, giantPara].join('\n\n'),
        },
      ],
      kinship: [{ from: 'p-giant-a', to: 'p-giant-b', relation: 'spouse' }],
      residence_spans: [],
    } as unknown as ArchiveBundle;

    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig(),
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 20,
        maxPagesPerVolume: 22,
      },
    });
    expect(ir.volumes.length).toBe(2);
    expect(ir.volumes[0]?.personCount).toBe(1);
    expect(ir.volumes[1]?.personCount).toBe(1);
  });

  it('keeps an adjacent spouse in the current volume when doing so stays within maxContentLines and closer to target', async () => {
    const mediumPara = 'Archival probate and parish record evidence for the household. '.repeat(45).trim();
    const people: Person[] = [];
    const narratives: NonNullable<ArchiveBundle['narratives']> = [];

    for (let i = 0; i < 6; i += 1) {
      const id = `p-keep-${i + 1}`;
      const birthYear = 1750 + i * 2;
      people.push(makePerson(id, `KeepMember ${i + 1} Alder`, birthYear, birthYear + 60, 'main'));
      // Make member 4 long (crosses targetContentLines) and spouse member 5 very short (stays well under maxContentLines).
      const paraCount = i === 3 ? 6 : i === 4 ? 0 : 4;
      if (paraCount > 0) {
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
          title: `Life of KeepMember ${i + 1}`,
          body_md: Array.from({ length: paraCount }, () => mediumPara).join('\n\n'),
        } as unknown as NonNullable<ArchiveBundle['narratives']>[number]);
      }
    }

    const baseBundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-09T12:00:00Z',
      people,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives,
      kinship: [],
      residence_spans: [],
    } as unknown as ArchiveBundle;

    const siteConfig = {
      ...makeSiteConfig(),
      lineageSections: [{ id: 'sec-main', title: 'Main Lineage', lineageGroups: ['main'] }],
    } as unknown as KinloomSiteConfig;

    const uncoupled = await compileBookIr({
      bundle: baseBundle,
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 34,
        maxPagesPerVolume: 50,
      },
    });
    expect(uncoupled.volumes.length).toBeGreaterThanOrEqual(2);
    const v1 = uncoupled.volumes[0]!.chapters.flatMap((c) => c.people);
    const v2 = uncoupled.volumes[1]!.chapters.flatMap((c) => c.people);
    const leftId = v1[v1.length - 1]!.id;
    const rightId = v2[0]!.id;

    // Pair the last person of Volume 1 with their short-bio spouse at the start of Volume 2,
    // AND pair leftId with the person before them so moving leftId forward is blocked too.
    const prevLeftId = v1.length >= 2 ? v1[v1.length - 2]!.id : undefined;
    const coupled = await compileBookIr({
      bundle: {
        ...baseBundle,
        kinship: [
          { from: leftId, to: rightId, relation: 'spouse' },
          ...(prevLeftId ? [{ from: prevLeftId, to: leftId, relation: 'spouse' as const }] : []),
        ],
      } as unknown as ArchiveBundle,
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
        targetPagesPerVolume: 34,
        maxPagesPerVolume: 50,
      },
    });

    const v1CoupledIds = coupled.volumes[0]!.chapters.flatMap((c) => c.people.map((p) => p.id));
    expect(v1CoupledIds).toContain(leftId);
    expect(v1CoupledIds).toContain(rightId);
  });

  it('resolves digitalArchive with canonicalUrl precedence, archiveUrl fallback, privacy stripping, and omission when absent', async () => {
    const bundle = makeArchiveBundle({ peopleCount: 2, bioParagraphsPerPerson: 1 });
    const baseCfg = makeSiteConfig();

    // 1. Omitted when neither canonicalUrl nor archiveUrl is valid (including javascript:, data:, control chars, credentials)
    for (const invalidUrl of [
      'ftp://invalid.example.com',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https://archivist:secret@archive.example.com/kinloom/',
      'https://user@archive.example.com/',
      'https://archive.example.com/\r\nX-Injected: 1',
      'https://archive.example.com/\tbad',
      'https://archive.example.com/\u0000null',
    ]) {
      const irInvalid = await compileBookIr({
        bundle,
        siteConfig: baseCfg,
        options: {
          edition: 'public',
          archiveUrl: invalidUrl,
          generatedAtIso: '2026-12-09T12:00:00Z',
        },
      });
      expect(irInvalid.digitalArchive).toBeUndefined();
    }

    // 2. Falls back to options.archiveUrl when canonicalUrl is invalid/credentialed, and strips query strings, fragments, and trailing slashes
    const irFallback = await compileBookIr({
      bundle,
      siteConfig: {
        ...baseCfg,
        site: {
          ...baseCfg.site,
          canonicalUrl: 'https://user:pass@rejected.example.com/secret',
        },
      } as unknown as KinloomSiteConfig,
      options: {
        edition: 'public',
        archiveUrl: 'https://archive.example.com/kinloom/?token=abc#top',
        generatedAtIso: '2026-12-09T12:00:00Z',
      },
    });
    expect(irFallback.digitalArchive).toEqual({
      url: 'https://archive.example.com/kinloom',
      displayUrl: 'archive.example.com/kinloom',
      accessScope: 'public',
    });

    // 3. Prefers siteConfig.site.canonicalUrl over options.archiveUrl
    const cfgWithCanonical = {
      ...baseCfg,
      site: {
        ...baseCfg.site,
        canonicalUrl: 'https://canonical.example.org/family/?ref=print#colophon',
      },
    } as unknown as KinloomSiteConfig;
    const irCanonical = await compileBookIr({
      bundle,
      siteConfig: cfgWithCanonical,
      options: {
        edition: 'public',
        archiveUrl: 'https://fallback.example.com',
        generatedAtIso: '2026-12-09T12:00:00Z',
      },
    });
    expect(irCanonical.digitalArchive).toEqual({
      url: 'https://canonical.example.org/family',
      displayUrl: 'canonical.example.org/family',
      accessScope: 'public',
    });

    // 4. Private edition truncates to bare origin with no query, fragment, or deep paths
    const irPrivate = await compileBookIr({
      bundle,
      siteConfig: {
        ...baseCfg,
        site: {
          ...baseCfg.site,
          canonicalUrl: 'https://private.example.org/people/p-living-1?auth=secret#bio',
        },
      } as unknown as KinloomSiteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-12-09T12:00:00Z',
      },
    });
    expect(irPrivate.digitalArchive).toEqual({
      url: 'https://private.example.org',
      displayUrl: 'private.example.org',
      accessScope: 'private-origin',
    });

    // 5. Oversized public subpath falls back to bare origin so QR encoding never throws RangeError
    const irOversizedPath = await compileBookIr({
      bundle,
      siteConfig: {
        ...baseCfg,
        site: {
          ...baseCfg.site,
          canonicalUrl: `https://archive.example.com/${'segment-'.repeat(100)}`,
        },
      } as unknown as KinloomSiteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-12-09T12:00:00Z',
      },
    });
    expect(irOversizedPath.digitalArchive).toEqual({
      url: 'https://archive.example.com',
      displayUrl: 'archive.example.com',
      accessScope: 'public',
    });
  });

  it('emits clickable archive links and SVG QR codes in Typst PDF/cover and EPUB 3.0, and omits them when unset', async () => {
    const bundle = makeArchiveBundle({ peopleCount: 2, bioParagraphsPerPerson: 1 });
    const baseCfg = makeSiteConfig();

    const irPublic = await compileBookIr({
      bundle,
      siteConfig: {
        ...baseCfg,
        site: {
          ...baseCfg.site,
          canonicalUrl: 'https://archive.example.com/alder',
        },
      } as unknown as KinloomSiteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    const typPublic = emitTypstVolumeFromIr(irPublic, irPublic.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(typPublic).toContain(
      '#metadata((kind: "page-section", section: "copyright")) <kinloom-layout-probe>'
    );
    expect(typPublic).toContain(
      '#link("https://archive.example.com/alder")[#text(fill: navy)[archive.example.com\\/alder]]'
    );
    expect(typPublic).toContain('#link("https://archive.example.com/alder")[archive.example.com\\/alder]');
    expect(typPublic).toContain('ONLINE ARCHIVE');
    expect(typPublic).toContain('shape-rendering=\\"crispEdges\\"');

    const coverPublic = emitTypstCoverFromIr(irPublic, irPublic.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
      actualPageCount: 48,
    });
    expect(coverPublic).toContain('#link("https://archive.example.com/alder")[archive.example.com\\/alder]');
    expect(coverPublic).toContain('ONLINE ARCHIVE');
    expect(coverPublic).toContain('shape-rendering=\\"crispEdges\\"');
    // POD 2.22in / 2.38in barcode safe zone remains intact on the bottom block
    expect(coverPublic).toContain('block(width: 100% - 2.38in)');

    const epubPublic = emitEpubFromBookIr(irPublic);
    const epubText = new TextDecoder().decode(epubPublic.bytes);
    expect(epubText).toContain('<a href="https://archive.example.com/alder">archive.example.com/alder</a>');
    expect(epubText).toContain('Visit online for archive updates');

    // Private edition emits bare origin + sign-in required note
    const irPrivate = await compileBookIr({
      bundle,
      siteConfig: {
        ...baseCfg,
        site: {
          ...baseCfg.site,
          canonicalUrl: 'https://private.example.org/deep/path?token=xyz',
        },
      } as unknown as KinloomSiteConfig,
      options: { edition: 'private', includeLiving: true, generatedAtIso: '2026-12-09T12:00:00Z' },
    });
    const typPrivate = emitTypstVolumeFromIr(irPrivate, irPrivate.volumes[0]!, {
      trimPreset: 'small-9x7-landscape',
    });
    expect(typPrivate).toContain('#link("https://private.example.org")');
    expect(typPrivate).not.toContain('/deep/path');
    expect(typPrivate).not.toContain('token=xyz');
    expect(typPrivate).toContain('sign-in required');
    const coverPrivate = emitTypstCoverFromIr(irPrivate, irPrivate.volumes[0]!, {
      trimPreset: 'trade-6x9',
      actualPageCount: 48,
    });
    expect(coverPrivate).toContain('#link("https://private.example.org")[private.example.org]');
    expect(coverPrivate).toContain('Sign-in required for private family access.');
    expect(coverPrivate).toContain('block(width: 100% - 2.22in)');

    const epubPrivate = emitEpubFromBookIr(irPrivate);
    const epubPrivateText = new TextDecoder().decode(epubPrivate.bytes);
    expect(epubPrivateText).toContain(
      '<a href="https://private.example.org">private.example.org</a> — Sign-in required for private family archive access.'
    );

    // Without digitalArchive, neither Typst nor EPUB emits ONLINE ARCHIVE or QR blocks
    const irNone = await compileBookIr({
      bundle,
      siteConfig: baseCfg,
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });
    const typNone = emitTypstVolumeFromIr(irNone, irNone.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(typNone).not.toContain('ONLINE ARCHIVE');
    expect(typNone).not.toContain('shape-rendering=\\"crispEdges\\"');
    const coverNone = emitTypstCoverFromIr(irNone, irNone.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
      actualPageCount: 48,
    });
    expect(coverNone).not.toContain('ONLINE ARCHIVE');
    const epubNone = emitEpubFromBookIr(irNone);
    const epubNoneText = new TextDecoder().decode(epubNone.bytes);
    expect(epubNoneText).not.toContain('class="archive-link"');
  });

  it('strips trailing (Living Redacted) edition suffix in linear time without regex backtracking', async () => {
    const bundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-09T12:00:00Z',
      people: [makePerson('p-suffix', 'Sidney Alder', 1840, 1912, 'main')],
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
      residence_spans: [],
    } as unknown as ArchiveBundle;

    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSiteConfig(),
      options: { edition: 'public', generatedAtIso: '2026-12-09T12:00:00Z' },
    });

    const typWithSuffix = emitTypstVolumeFromIr(
      { ...ir, editionLabel: 'Public Archival Edition   (living redacted)  ' },
      ir.volumes[0]!,
      { trimPreset: 'quarto-8.5x11' }
    );
    expect(typWithSuffix).toContain('*Edition:* Public Archival Edition\\');
    expect(typWithSuffix).not.toContain('(living redacted)');

    const t0 = performance.now();
    const typWhitespace = emitTypstVolumeFromIr(
      { ...ir, editionLabel: `${' '.repeat(50_000)}Custom Edition` },
      ir.volumes[0]!,
      { trimPreset: 'quarto-8.5x11' }
    );
    const elapsedMs = performance.now() - t0;
    expect(typWhitespace).toContain('Custom Edition');
    expect(elapsedMs).toBeLessThan(1000);
  });
});

import type { BookIrChapter, BookIrPersonDossier, MediaItem } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  attachFigCalloutToHtml,
  countDossierUniqueImages,
  DEFAULT_MAX_IMAGES_PER_VOLUME,
  parseHtmlInlineRuns,
  resolveBookDigitalArchive,
  selectFrontispieceFromMediaPool,
} from './irHelpers.js';
import { assembleBookIrVolumesAndResult, partitionChaptersIntoVolumes } from './volumePartitioner.js';

function makeStubDossier(
  id: string,
  displayName: string,
  estimatedLines: number,
  spouseIds: readonly string[] = []
): BookIrPersonDossier {
  return {
    id,
    dossierNumber: 0,
    generationNumber: 1,
    generationRoman: 'I',
    displayName,
    sortName: displayName,
    indexName: displayName,
    lifespan: '1850–1920',
    birthYear: 1850,
    deathYear: 1920,
    parentNames: [],
    spouseNames: [],
    childNames: [],
    kinship: {
      parents: [],
      spouses: spouseIds.map((spId) => ({
        personId: spId,
        displayName: `Spouse ${spId}`,
        inScope: true,
      })),
      children: [],
    },
    biographyParagraphs: ['Synthetic biographical paragraph.'],
    events: [],
    media: [],
    citationIndices: [],
    estimatedLines,
  };
}

describe('irCompiler extracted stage modules', () => {
  it('resolveBookDigitalArchive enforces privacy origin truncation and rejects unsafe URLs', () => {
    expect(
      resolveBookDigitalArchive({
        canonicalUrl: 'https://archive.example.com/family/jones?token=secret#frag',
        edition: 'public',
      })
    ).toEqual({
      url: 'https://archive.example.com/family/jones',
      displayUrl: 'archive.example.com/family/jones',
      accessScope: 'public',
    });

    expect(
      resolveBookDigitalArchive({
        canonicalUrl: 'https://archive.example.com/private/living-member',
        edition: 'private',
      })
    ).toEqual({
      url: 'https://archive.example.com',
      displayUrl: 'archive.example.com',
      accessScope: 'private-origin',
    });

    expect(
      resolveBookDigitalArchive({
        canonicalUrl: 'https://user:pass@archive.example.com/path',
        archiveUrl: 'https://fallback.example.org/records',
        edition: 'public',
      })
    ).toEqual({
      url: 'https://fallback.example.org/records',
      displayUrl: 'fallback.example.org/records',
      accessScope: 'public',
    });

    expect(
      resolveBookDigitalArchive({
        canonicalUrl: 'javascript:alert(1)',
        archiveUrl: 'https://archive.example.com/\u0007bad',
        edition: 'public',
      })
    ).toBeUndefined();
  });

  it('selectFrontispieceFromMediaPool prioritizes unannotated images and computes maxWidthIn from dimensions', () => {
    const pool: MediaItem[] = [
      {
        id: 'med-audio',
        file: '/media/interview.mp3',
        kind: 'portrait',
        caption: 'Audio clip',
      },
      {
        id: 'med-portrait',
        file: '/media/alex-garcia.jpg',
        kind: 'portrait',
        caption: 'Alex Garcia studio portrait, captioned "1904"',
        date_edtf: '1904',
        provenance: 'Garcia Family Archive',
        person_ids: ['p-alex'],
      },
    ];

    const fp = selectFrontispieceFromMediaPool({
      pool,
      title: 'Garcia Family History',
      scopedPersonIds: new Set(['p-alex']),
      imageDimensionsByFile: {
        '/media/alex-garcia.jpg': { widthPx: 640, heightPx: 800 },
      },
    });

    expect(fp).toBeDefined();
    expect(fp?.mediaId).toBe('med-portrait');
    expect(fp?.linkedPersonId).toBe('p-alex');
    expect(fp?.cropBottomLabel).toBe(true);
    expect(fp?.maxWidthIn).toBe(3);
  });

  it('attachFigCalloutToHtml and parseHtmlInlineRuns preserve citations, emphasis, and merged figure callouts', () => {
    const baseHtml =
      '<p><strong>Alex Garcia</strong> migrated west.<sup class="cite-ref">2, 4</sup> <em>Confirmed</em>.</p>';
    const withFig1 = attachFigCalloutToHtml(baseHtml, 1, [2]);
    expect(withFig1).toContain('(See Fig.\u00A01.)');

    const runs = parseHtmlInlineRuns(withFig1);
    expect(runs).toEqual([
      { kind: 'text', text: 'Alex Garcia', bold: true },
      { kind: 'text', text: ' migrated west.' },
      { kind: 'cite', citationIndices: [2, 4] },
      { kind: 'text', text: ' ' },
      { kind: 'fig-callout', text: '(See Fig.\u00A01.)', figNums: [1] },
      { kind: 'text', text: ' ' },
      { kind: 'text', text: 'Confirmed', italic: true },
      { kind: 'text', text: '.' },
    ]);
  });

  it('partitionChaptersIntoVolumes splits oversized chapters, keeps adjacent spouses together, and renumbers dossiers per volume', () => {
    const p1 = makeStubDossier('p-1', 'Sidney Jones', 500);
    const p2 = makeStubDossier('p-2', 'Alex Garcia', 450, ['p-3']);
    const p3 = makeStubDossier('p-3', 'Zhang Wei', 450, ['p-2']);
    const p4 = makeStubDossier('p-4', 'Morgan Patel', 500);

    const chapters: BookIrChapter[] = [
      {
        id: 'ch-1',
        number: 1,
        romanNumeral: 'I',
        title: 'Founding Generation',
        subtitle: 'Synthetic test chapter',
        yearSpan: '1850–1920',
        people: [p1, p2, p3, p4],
      },
    ];

    const volumes = partitionChaptersIntoVolumes({
      chapters,
      photoPlates: [],
      galleryPlates: [],
      baseTitle: 'Synthetic Family Chronicle',
      targetPagesPerVolume: 40,
      maxPagesPerVolume: 50,
      spousePairs: new Set(['p-2::p-3', 'p-3::p-2']),
      buildVolumeVisuals: () => ({
        timelineSvgByTrim: {},
        pedigreePlatesByTrim: {},
        migrationAtlasByTrim: {},
        indexEntries: [],
      }),
    });

    expect(volumes.length).toBeGreaterThan(1);
    const allIds = volumes.flatMap((v) => v.chapters.flatMap((c) => c.people.map((p) => p.id)));
    expect(allIds).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);

    // Verify p-2 and p-3 (adjacent spouses) landed in the same volume
    const volOfP2 = volumes.findIndex((v) => v.chapters.some((c) => c.people.some((p) => p.id === 'p-2')));
    const volOfP3 = volumes.findIndex((v) => v.chapters.some((c) => c.people.some((p) => p.id === 'p-3')));
    expect(volOfP2).toBe(volOfP3);

    // Verify each volume renumbers dossiers sequentially starting at 1
    for (const vol of volumes) {
      const nums = vol.chapters.flatMap((c) => c.people.map((p) => p.dossierNumber));
      expect(nums).toEqual(nums.map((_, idx) => idx + 1));
    }
  });

  it('countDossierUniqueImages deduplicates image refs and assembleBookIrVolumesAndResult enforces NGSQ image cap and back-matter reservation', () => {
    const sample = {
      ...makeStubDossier('p-1', 'Sidney Jones', 120),
      portraitFile: '/media/portrait.jpg',
      inlineExhibits: [
        {
          figNum: 1,
          mediaId: 'm-1',
          file: '/media/portrait.jpg',
          placement: 'opener-main' as const,
          layout: 'landscape-card' as const,
          aspectRatio: 1.33,
          footnoteNums: [],
          provenanceLine: '',
          caption: '',
        },
        {
          figNum: 2,
          mediaId: 'm-2',
          file: '/media/exhibit.jpg',
          placement: 'continuation' as const,
          layout: 'landscape-card' as const,
          aspectRatio: 1.33,
          footnoteNums: [],
          provenanceLine: '',
          caption: '',
        },
      ],
      personExhibitionPlates: [
        {
          plateNumber: 1,
          mediaId: 'm-3',
          file: '/media/plate.jpg',
          title: 'Plate 1',
          context: '',
          metaLine: '',
          rightsLine: '',
        },
      ],
    };
    expect(countDossierUniqueImages(sample)).toBe(3);

    // Create 4 dossiers whose unique image counts exceed DEFAULT_MAX_IMAGES_PER_VOLUME (450) when combined
    const makeImageHeavyDossier = (id: string, name: string, count: number): BookIrPersonDossier => ({
      ...makeStubDossier(id, name, 100),
      personExhibitionPlates: Array.from({ length: count }, (_, idx) => ({
        plateNumber: idx + 1,
        mediaId: `m-${id}-${idx}`,
        file: `/media/${id}-${idx}.jpg`,
        title: `Plate ${idx + 1}`,
        context: '',
        metaLine: '',
        rightsLine: '',
      })),
    });

    const d1 = makeImageHeavyDossier('p-1', 'Sidney Jones', 200);
    const d2 = makeImageHeavyDossier('p-2', 'Alex Garcia', 200);
    const d3 = makeImageHeavyDossier('p-3', 'Zhang Wei', 200);
    const chapters: BookIrChapter[] = [
      {
        id: 'ch-1',
        number: 1,
        romanNumeral: 'I',
        title: 'Modern Generation',
        subtitle: 'Synthetic photo-heavy NGSQ test',
        sectionKind: 'descendant',
        yearSpan: '1900–2000',
        people: [d1, d2, d3],
      },
    ];
    const emptyVisuals = {
      timelineSvgByTrim: {},
      pedigreePlatesByTrim: {},
      migrationAtlasByTrim: {},
      indexEntries: [],
    };
    const fakeCtx = {
      siteConfig: {
        site: { title: 'Synthetic Archive', familyName: 'Garcia' },
        book: { volumes: { targetPagesPortrait: 320, maxPagesPortrait: 400 } },
      },
      opts: {},
      edition: 'public',
      digitalArchive: undefined,
      generatedAt: '2026-12-24T00:00:00Z',
      editionYear: 2026,
      compiledDateLabel: 'December 24, 2026',
      prepared: {
        redacted: true,
        familyName: 'Garcia',
        title: 'Synthetic Archive',
        subtitle: 'NGSQ test',
        scopedPeople: [],
        livingScopedPeople: [],
        scopedPersonIds: new Set<string>(),
        personById: new Map(),
        scopedEvents: [],
        scopedMedia: [],
      },
      contentHash: 'hash',
      totalGenerations: 1,
      parentsOf: new Map(),
      spousesOf: new Map(),
      spousePairs: new Set<string>(),
      childrenOf: new Map(),
      sequencingStrategy: 'ngsq-modern-v2',
      numberingSystem: 'ngsq-v2',
      ngsqResult: {
        strategy: 'ngsq-modern-v2',
        numberingSystem: 'ngsq-v2',
        edition: 'public',
        editionYear: 2026,
        isContinuation: false,
        nextVolumeNumberStart: 1,
        focalAnchor: null,
        sections: [],
        listedMembers: [],
        registerByPersonId: new Map(),
        statusByPersonId: new Map(),
        listedUnderByPersonId: new Map(),
        generationByPersonId: new Map(),
        spousePairs: new Set<string>(),
        highestSpouseSuffixByPersonId: new Map(),
        sequences: {},
        aliases: {},
        renumberedCount: 0,
      },
      gazetteerPlaces: [],
      frontispiece: undefined,
      selectVolumeFrontispiece: () => undefined,
      allPhotoPlatesBackwardCompat: [],
    } as unknown as Parameters<typeof assembleBookIrVolumesAndResult>[0];

    const backMatter = {
      galleryPlates: [],
      endnotes: [],
      validSourceCount: 0,
      spanEarliest: 1900,
      latestYear: 2000,
      livingLedger: undefined,
      buildVisualsForScope: () => emptyVisuals,
      fullScopeVisuals: emptyVisuals,
      overview: undefined,
      preface: undefined,
      gazetteer: [],
    } as unknown as Parameters<typeof assembleBookIrVolumesAndResult>[3];

    const ir = assembleBookIrVolumesAndResult(fakeCtx, chapters, new Map(), backMatter);
    expect(DEFAULT_MAX_IMAGES_PER_VOLUME).toBe(450);
    expect(ir.volumes.length).toBe(2);
    for (const vol of ir.volumes) {
      const volImages = vol.chapters
        .flatMap((c) => c.people)
        .reduce((sum, p) => sum + countDossierUniqueImages(p), 0);
      expect(volImages).toBeLessThanOrEqual(DEFAULT_MAX_IMAGES_PER_VOLUME);
    }
  });
});

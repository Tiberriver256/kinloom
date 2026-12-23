import type { BookIrChapter, BookIrPersonDossier, MediaItem } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  attachFigCalloutToHtml,
  parseHtmlInlineRuns,
  resolveBookDigitalArchive,
  selectFrontispieceFromMediaPool,
} from './irHelpers.js';
import { partitionChaptersIntoVolumes } from './volumePartitioner.js';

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
});

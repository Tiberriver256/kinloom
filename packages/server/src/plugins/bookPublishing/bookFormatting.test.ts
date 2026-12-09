import type { Person, SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  estimateWrappedLines,
  measureGazetteerGridHeightPt,
  packPhotoPlateChunks,
  paginateGazetteerByRowHeight,
  splitArchivalPlateCaption,
} from './bookBackMatter.js';
import {
  buildPersonIndexName,
  compressPageRanges,
  formatArchivalDate,
  formatCompactNoteRefs,
  formatConfidenceBadge,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatLongProseDate,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  isRenderableImageUri,
  renderMarkdownBlocksWithProofs,
  splitPlateTitleAndContext,
  typographize,
} from './bookFormatting.js';
import { computeInteriorGeometry } from './geometry.js';
import { BOOK_TRIM_PRESET_IDS, type BookTrimPresetId } from './types.js';

describe('bookFormatting pure typography and citation helpers', () => {
  it('handles typographize across URIs, DMS coordinates, dimensions, and slash-joined compounds', () => {
    expect(typographize('')).toBe('');
    expect(
      typographize(
        "Visit https://archive.example.com/1850-1860 and 42° 52' 14\" N or 42° 52' N, plus 8' × 10' and 4\" x 5\" in Grand Rapids/Hudsonville (1850/1860)."
      )
    ).toContain('https://archive.example.com/1850-1860');
    expect(typographize('Short a/b stays intact while Springfield/Jacksonville wraps')).toContain(
      'Springfield/\u200BJacksonville'
    );
  });

  it('formats EDTF ranges, bounds, approximations, uncertainties, and long prose dates', () => {
    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate('1850/1860')).toBe('1850–1860');
    expect(formatArchivalDate('../1850')).toBe('Before 1850');
    expect(formatArchivalDate('1850/..')).toBe('After 1850');
    expect(formatArchivalDate('1850-03~')).toBe('c.\u00A0March 1850');
    expect(formatArchivalDate('1850-03?')).toBe('March 1850 (uncertain)');
    expect(formatArchivalDate('1850-03-14?')).toBe('14 March 1850 (uncertain)');
    expect(formatArchivalDate('1850?')).toBe('1850?');
    expect(formatArchivalDate('Spring 1850')).toBe('Spring 1850');

    expect(formatLongProseDate('2026-04-05T12:00:00Z')).toBe('April 5, 2026');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');
    expect(formatLongProseDate('2026-99-01')).toBe('2026-99-01');
  });

  it('splits verbose plate captions across colon, sentence, comma, space, and hard-cut fallbacks', () => {
    expect(splitPlateTitleAndContext('Short Title', 40)).toEqual({ title: 'Short Title', context: '' });
    expect(
      splitPlateTitleAndContext(
        'Homestead Portrait of Sidney Jones: Taken in front of the farmhouse in Ottawa County',
        45
      )
    ).toEqual({
      title: 'Homestead Portrait of Sidney Jones',
      context: 'Taken in front of the farmhouse in Ottawa County',
    });
    expect(
      splitPlateTitleAndContext(
        'First sentence about Sidney Jones (with balanced parens). Second sentence gives archival context.',
        65
      )
    ).toEqual({
      title: 'First sentence about Sidney Jones (with balanced parens)',
      context: 'Second sentence gives archival context.',
    });
    expect(
      splitPlateTitleAndContext(
        'Portrait of Sidney Jones (open paren without close. Still inside paren) and trailing details here',
        55
      ).title.length
    ).toBeLessThanOrEqual(55);
    expect(
      splitPlateTitleAndContext(
        'Portrait of Sidney Jones, taken in Ottawa County during the autumn harvest season',
        40
      )
    ).toEqual({
      title: 'Portrait of Sidney Jones',
      context: 'taken in Ottawa County during the autumn harvest season',
    });
    expect(
      splitPlateTitleAndContext('A very long unpunctuated caption describing a historical homestead barn', 30)
        .context.length
    ).toBeGreaterThan(0);
    expect(
      splitPlateTitleAndContext('SupercalifragilisticexpialidociousArchiveTokenWithoutSpaces', 20)
    ).toEqual({
      title: 'Supercalifragilistic',
      context: 'expialidociousArchiveTokenWithoutSpaces',
    });
  });

  it('deduplicates plate metadata and compresses page ranges', () => {
    expect(
      formatUniquePlateMeta(
        'Alexander Gardner portrait of Sidney Jones in the 1860s',
        '1863-05-01',
        'Alexander Gardner, Library of Congress'
      )
    ).toBe('Library of Congress');
    expect(
      formatUniquePlateMeta(
        'Grave marker at Riverside Cemetery',
        '1920',
        'Find a Grave Memorial 12345, Riverside Cemetery, Michigan'
      )
    ).toBe('1920 · Find a Grave Memorial 12345');
    expect(formatUniquePlateMeta('Library of Congress collection print', null, 'Library of Congress')).toBe(
      ''
    );

    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 51, 52, 53, 54], new Set([51]), true)).toContain('51–54');
  });

  it('formats inline proof captions and renders markdown blocks with proof refs', () => {
    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('1900 U.S. Federal Census, ED 59-33, pp. 12-14')).toContain('ED 59-33');
    // Sentence boundary trim
    const sentenceTrimmed = formatInlineProofCaption(
      'First complete archival sentence describing the 1900 federal census sheet in Ottawa County. Second very long trailing sentence that pushes the caption well past the configured character cap.',
      110
    );
    expect(sentenceTrimmed.endsWith('.')).toBe(true);
    // Semicolon boundary trim
    const semiTrimmed = formatInlineProofCaption(
      'Single long clause describing the 1900 census sheet in Ottawa County without periods; second clause pushes well beyond the cap for inline exhibits',
      100
    );
    expect(semiTrimmed.endsWith('.')).toBe(true);
    // Comma/space truncation with ellipsis
    const ellipsisTrimmed = formatInlineProofCaption(
      'Single very long archival caption with no sentence periods or semicolons, describing the federal census household schedule, enumerator district details, and repository microfilm roll number in full',
      100
    );
    expect(ellipsisTrimmed.endsWith('…')).toBe(true);

    expect(renderMarkdownBlocksWithProofs('')).toEqual([]);
    const blocks = renderMarkdownBlocksWithProofs(
      '# Ignored Title\n\n## Section\n\n> Quoted letter[^src_1|med_1][^src_2]\n\nBody with **bold** and *italic* text[^src_3].',
      {
        stripLeadingH1: true,
        dropCapFirst: true,
        resolveFootnote: (id) => (id === 'src_1' ? 1 : id === 'src_2' ? 2 : null),
      }
    );
    expect(blocks.some((b) => b.kind === 'heading')).toBe(true);
    expect(blocks.some((b) => b.kind === 'blockquote' && b.html.includes('1,2'))).toBe(true);
    expect(blocks.flatMap((b) => b.proofRefs).map((r) => r.sourceId)).toEqual(['src_1', 'src_2', 'src_3']);
  });

  it('formats Evidence Explained citations, draft checks, index names, badges, URIs, note refs, and wrapped lines', () => {
    const baseSrc: SourceRecord = {
      id: 'src_1',
      source_type: 'original',
      citation: 'County History of Ottawa (Grand Rapids: Herald Press, 1898), NARA microfilm',
      author: 'Sidney Jones',
      publisher: 'Herald Press',
      repository: 'National Archives',
    };
    const plain = formatEvidenceExplainedSource(baseSrc, false);
    expect(plain.text).toContain('Sidney Jones');
    expect(plain.text).not.toContain('National Archives');

    const html = formatEvidenceExplainedSource(
      {
        id: 'src_2',
        source_type: 'derivative',
        citation: 'Sidney Jones, Family Chronicle (Boston: Beacon Press, 1901), Library of Virginia',
        repository: 'Library of Virginia',
      },
      true
    );
    expect(html.html).toContain('<em>');

    expect(
      isDraftPlaceholderSource({
        id: 'src_draft',
        source_type: 'derivative',
        citation: 'Pending primary verification stub',
      })
    ).toBe(true);
    expect(isDraftPlaceholderSource(baseSrc)).toBe(false);

    const p = {
      id: 'p_1',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
    } as Person;
    expect(buildPersonIndexName(p, '1850–1920', true)).toBe('Jones, Sidney (1850–1920)');
    expect(buildPersonIndexName(p, 'Dates unknown', true)).toBe('Jones, Sidney');
    expect(buildPersonIndexName({ ...p, surname: '' }, '1850–1920', false)).toBe('Sidney Jones');

    expect(formatConfidenceBadge(undefined).tier).toBe('confirmed');
    expect(formatConfidenceBadge('inferred').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');

    expect(isRenderableImageUri('')).toBe(false);
    expect(isRenderableImageUri('data:image/png;base64,abc')).toBe(true);
    expect(isRenderableImageUri('https://archive.example.com/p.jpg')).toBe(true);
    expect(isRenderableImageUri('http://archive.example.com/p.jpg')).toBe(true);
    expect(isRenderableImageUri('/media/p.jpg')).toBe(true);
    expect(isRenderableImageUri('portrait.png')).toBe(true);
    expect(isRenderableImageUri('not-an-image')).toBe(false);

    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([1, 3, 4, 5, 9])).toBe('1,3–5,9');

    expect(estimateWrappedLines('', 20)).toBe(0);
    expect(estimateWrappedLines('short words here', 20)).toBe(1);
    expect(
      estimateWrappedLines('https://archive.example.com/very/long/unbroken/identifier/123456', 15)
    ).toBeGreaterThan(2);
    expect(
      estimateWrappedLines('prefix https://archive.example.com/very/long/unbroken/identifier/123456', 15)
    ).toBeGreaterThan(3);
  });

  it('covers bookBackMatter plate caption splitting, multi-trim plate packing, and gazetteer row DP', () => {
    expect(splitArchivalPlateCaption('', '')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('', 'Fallback Plate Title')).toEqual({
      title: 'Fallback Plate Title',
      context: '',
    });
    expect(
      splitArchivalPlateCaption(
        'Homestead Portrait of Sidney Jones; taken near Springfield in Ottawa County during the autumn harvest season of 1898'
      ).title
    ).toBe('Homestead Portrait of Sidney Jones');
    expect(
      splitArchivalPlateCaption(
        'SupercalifragilisticexpialidociousArchiveTokenWithoutAnySpacesOrPunctuationWhatsoeverInThisCaptionString'
      ).title.length
    ).toBe(88);

    const makeGeom = (trimPreset: BookTrimPresetId) =>
      computeInteriorGeometry({
        trimPreset,
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        interiorPageCount: 200,
      });
    const geometries = BOOK_TRIM_PRESET_IDS.map((preset) => makeGeom(preset));
    for (const geom of geometries) {
      expect(packPhotoPlateChunks([], geom)).toEqual([]);
      const packed = packPhotoPlateChunks(
        [
          { caption: 'Plain Portrait Without Metadata' },
          {
            caption:
              'Detailed Homestead Portrait of Sidney Jones: Taken in front of the farmhouse in Ottawa County, Michigan with family members gathered on the porch',
            date_edtf: '1898',
            provenance: 'Ottawa County Historical Society',
          },
        ],
        geom,
        { firstPageIsSectionOpener: true }
      );
      expect(packed.length).toBeGreaterThan(0);
    }

    expect(measureGazetteerGridHeightPt([], 2)).toBe(0);
    const landscapeGeom = geometries[0]!;
    expect(paginateGazetteerByRowHeight([], landscapeGeom)).toEqual([]);
    const places = Array.from({ length: 25 }, (_, idx) => ({
      id: `pl_${idx + 1}`,
      name: `Township ${idx + 1}`,
      full_name: `Township ${idx + 1}, Ottawa County, Michigan`,
      place_type: 'town' as const,
      summary: 'Historic farming settlement documented in the 1900 federal census and county land patents.',
      lat: 42.8 + idx * 0.01,
      lng: -85.8 - idx * 0.01,
    }));
    const pagesWithFn = paginateGazetteerByRowHeight(places, landscapeGeom, {
      hasThumbnail: (pl) => pl.id === 'pl_1',
    });
    expect(pagesWithFn.length).toBeGreaterThanOrEqual(2);
    const pagesWithSet = paginateGazetteerByRowHeight(places, geometries[1]!, {
      hasThumbnail: new Set(['pl_1', 'pl_2']),
    });
    expect(pagesWithSet.length).toBeGreaterThanOrEqual(2);
  });
});

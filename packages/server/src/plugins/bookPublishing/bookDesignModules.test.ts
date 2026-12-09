import type { KinloomSiteConfig, MediaItem, Person, Place, SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  bindNonBreakingJoins,
  buildPersonIndexName,
  cleanArchivalProvenance,
  cleanPersonDisplayName,
  cleanPlateTitle,
  compressPageRanges,
  formatArchivalDate,
  formatBindingProse,
  formatConfidenceBadge,
  formatCoordinates,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatLongProseDate,
  formatPaperStockProse,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  isRenderableImageUri,
  pluralize,
  renderMarkdownBlocksWithProofs,
  renderMarkdownParagraphsHtml,
  splitPlateTitleAndContext,
  stripMarkdownLinksAndImages,
  stripMarkdownToPlain,
  toRomanLower,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import {
  renderAhnentafelPedigreeChartSvg,
  renderBookMigrationAtlasSvg,
  renderBookPedigreeSpreadSvgs,
  renderBookTimelineSvg,
} from './bookPlates.js';
import { buildBookInteriorCss, renderBookCoverHtml } from './bookStyles.js';
import { compileArchivalBook } from './compiler.js';
import { computeCoverDimensionsOffline, computeInteriorGeometry } from './geometry.js';
import {
  createDeterministicPdfRenderer,
  encodePdfLiteralString,
  stampPdfPrepressBoxes,
} from './pdfEngine.js';
import type { RedactedBookArchive } from './privacyGate.js';

function makeSiteConfig(): KinloomSiteConfig {
  return {
    site: {
      title: 'The Lincoln & Hanks Family Archive',
      familyName: 'Lincoln & Hanks Family',
      subtitle: 'Ten generations of documented American lineage',
      accentColor: '#1B2A4A',
    },
    privacy: { stripLivingPortraits: true, stripLivingResidenceSpans: true },
    branches: [
      {
        id: 'lincoln-line',
        label: 'Lincoln Line',
        lineageGroups: ['Direct Ancestors'],
        surnames: ['Lincoln'],
      },
    ],
    lineageSections: [
      {
        id: 'direct',
        title: 'Direct Ancestors (1622–1865)',
        subtitle: 'Primary Lincoln & Hanks lineage',
        lineageGroups: ['Direct Ancestors', 'National Era'],
      },
    ],
    migrationEras: [
      { id: 'colonial', label: 'Colonial', startYear: 1600, endYear: 1759, color: '#1B2A4A' },
      { id: 'appalachian', label: 'Appalachian', startYear: 1760, endYear: 1814, color: '#8C4A32' },
      { id: 'frontier', label: 'Frontier', startYear: 1815, endYear: 1859, color: '#3E5C4E' },
      { id: 'national', label: 'National', startYear: 1860, endYear: 2025, color: '#9A7434' },
    ],
  } as unknown as KinloomSiteConfig;
}

function makeRichArchive(): RedactedBookArchive {
  const people: Person[] = [
    {
      id: 'p-sam',
      slug: 'samuel-lincoln',
      full_name: 'Samuel Lincoln',
      given_name: 'Samuel',
      surname: 'Lincoln',
      sex: 'M',
      living: false,
      alt_names: [],
      birth_edtf: '1622-08-24',
      death_edtf: '1690-05-26',
      branch: 'Lincoln Line',
      lineage_group: 'Direct Ancestors',
      portrait_url: 'data:image/png;base64,iVBORw0KGgo=',
    },
    {
      id: 'p-martha',
      slug: 'martha-lyford',
      full_name: 'Martha Lyford',
      given_name: 'Martha',
      surname: 'Lyford',
      sex: 'F',
      living: false,
      alt_names: [],
      birth_edtf: '1625~',
      death_edtf: '1693-04-10',
      branch: 'Lincoln Line',
      lineage_group: 'Direct Ancestors',
    },
    {
      id: 'p-col',
      slug: 'col-robert-todd',
      full_name: 'Col. Robert Todd Jr.',
      given_name: 'Col. Robert',
      surname: 'Todd',
      sex: 'M',
      living: false,
      alt_names: [],
      birth_edtf: '1750-01',
      death_edtf: '1814?',
      branch: 'Allied Todd',
      lineage_group: 'Collateral Kin',
    },
    {
      id: 'p-nancy',
      slug: 'nancy-hanks',
      full_name: 'Nancy Hanks',
      given_name: 'Nancy',
      surname: 'Hanks',
      sex: 'F',
      living: false,
      alt_names: [],
      birth_edtf: '1784-02-05',
      death_edtf: '1818-10-05',
      branch: 'Hanks Line',
      lineage_group: 'Direct Ancestors',
    },
    {
      id: 'p-thomas',
      slug: 'thomas-lincoln',
      full_name: 'Thomas Lincoln',
      given_name: 'Thomas',
      surname: 'Lincoln',
      sex: 'M',
      living: false,
      alt_names: [],
      birth_edtf: '1778-01-06',
      death_edtf: '1851-01-17',
      branch: 'Lincoln Line',
      lineage_group: 'Direct Ancestors',
    },
    {
      id: 'p-abe-1',
      slug: 'abraham-lincoln-1688',
      full_name: 'Abraham Lincoln (1688)',
      given_name: 'Abraham',
      surname: 'Lincoln',
      sex: 'M',
      living: false,
      alt_names: [],
      birth_edtf: '1688-01-13',
      death_edtf: '1745-04-29',
      branch: 'Lincoln Line',
      lineage_group: 'Direct Ancestors',
    },
    {
      id: 'p-abe-2',
      slug: 'abraham-lincoln-1809',
      full_name: 'Abraham Lincoln',
      given_name: 'Abraham',
      surname: 'Lincoln',
      sex: 'M',
      living: false,
      alt_names: [],
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      branch: 'Lincoln Line',
      lineage_group: 'Direct Ancestors',
    },
    {
      id: 'p-mary',
      slug: 'mary-ann-todd',
      full_name: 'Mary Ann Todd',
      given_name: 'Mary Ann',
      surname: 'Todd',
      sex: 'F',
      living: false,
      alt_names: [],
      birth_edtf: '1818-12-13',
      death_edtf: '1882-07-16',
      branch: 'Allied Todd',
      lineage_group: 'National Era',
    },
    {
      id: 'p-tad',
      slug: 'thomas-tad-lincoln',
      full_name: 'Thomas Tad Lincoln',
      given_name: 'Thomas Tad',
      surname: 'Lincoln',
      sex: 'M',
      living: false,
      alt_names: [],
      birth_edtf: '1853-04-04',
      death_edtf: '1871-07-15',
      branch: 'Lincoln Line',
      lineage_group: 'National Era',
    },
    {
      id: 'p-single-name',
      slug: 'unknown-cousin',
      full_name: 'Unknown',
      given_name: 'Unknown',
      surname: '',
      sex: 'U',
      living: false,
      alt_names: [],
      death_edtf: '1900',
      branch: 'Modern',
      lineage_group: 'Extended',
    },
  ] as unknown as Person[];

  const places: Place[] = [
    {
      id: 'pl-hingham-uk',
      name: 'Hingham (Norfolk)',
      full_name: 'Hingham, Norfolk, England',
      place_type: 'town',
      lat: 52.58,
      lng: 0.99,
      summary: 'East Anglian market town.',
    },
    {
      id: 'pl-longford',
      name: 'County Longford',
      full_name: 'County Longford, Ireland',
      place_type: 'county',
      lat: 53.73,
      lng: -7.79,
      summary: 'Irish midlands county.',
    },
    {
      id: 'pl-hingham-ma',
      name: 'Hingham',
      full_name: 'Hingham, Plymouth County, Massachusetts, USA',
      place_type: 'town',
      lat: 42.24,
      lng: -70.89,
      summary: 'Massachusetts Bay settlement.',
    },
    {
      id: 'pl-scituate-ma',
      name: 'Scituate',
      full_name: 'Scituate, Plymouth County, Massachusetts, USA',
      place_type: 'town',
      lat: 42.2,
      lng: -70.73,
      summary: 'Neighboring coastal town.',
    },
    {
      id: 'pl-cambridge-ma',
      name: 'Cambridge',
      full_name: 'Cambridge, Middlesex County, Massachusetts, USA',
      place_type: 'town',
      lat: 42.37,
      lng: -71.11,
      summary: 'Seat of Harvard College.',
    },
    {
      id: 'pl-hardin-ky',
      name: 'Hardin County',
      full_name: 'Hardin County, Kentucky, USA',
      place_type: 'county',
      lat: 37.69,
      lng: -85.86,
      summary: 'Central Kentucky county.',
    },
    {
      id: 'pl-hodgenville-ky',
      name: 'Hodgenville',
      full_name: 'Hodgenville, LaRue County, Kentucky, USA',
      place_type: 'town',
      lat: 37.57,
      lng: -85.74,
      summary: 'Birthplace of Abraham Lincoln.',
    },
    {
      id: 'pl-dc',
      name: 'Washington, D.C.',
      full_name: 'Washington, District of Columbia, USA',
      place_type: 'city',
      lat: 38.9,
      lng: -77.04,
      summary: 'Federal capital.',
    },
  ] as unknown as Place[];

  const sources: SourceRecord[] = [
    {
      id: 'src-1',
      citation:
        'History of the Town of Hingham, Massachusetts (1893); Library of Virginia, Library of Virginia.',
      author: 'George Lincoln',
      publisher: 'Town of Hingham',
      repository: 'Library of Virginia',
    },
    {
      id: 'src-2',
      citation:
        '1860 U.S. Federal Census, Springfield, Illinois, National Archives and Records Administration.',
      repository: 'National Archives (NARA)',
    },
    {
      id: 'src-draft',
      citation: 'Compiled demo tree placeholder — pending primary verification',
      repository: 'Local Research Queue',
    },
  ] as unknown as SourceRecord[];

  const media: MediaItem[] = [
    {
      id: 'med-1',
      file: 'data:image/png;base64,iVBORw0KGgo=',
      caption: 'Abraham Lincoln seated with Tad, photographed by Alexander Gardner, 1865 (LCCN 2009630691)',
      date_edtf: '1865-02-05',
      provenance: 'Alexander Gardner, Library of Congress Prints and Photographs Division, LCCN 2009630691',
      kind: 'family_photo',
      person_id: 'p-abe-2',
    },
    {
      id: 'med-2',
      file: 'data:image/png;base64,iVBORw0KGgo=',
      caption: 'Historic stone homestead in Hingham',
      date_edtf: '1733',
      provenance: 'Library of Congress (Public Domain — PD-US) via Wikimedia Commons',
      kind: 'milestone',
      event_id: 'ev-2',
      person_id: 'p-sam',
    },
    {
      id: 'med-3',
      file: 'data:image/png;base64,iVBORw0KGgo=',
      caption: 'Willie and Tad Lincoln portrait by Mathew Brady, c. 1861 (LCCN 2008680398)',
      date_edtf: '1861~',
      provenance: 'Mathew Brady Studio, Library of Congress, LCCN 2008680398',
      kind: 'milestone',
      person_id: 'p-abe-2',
    },
  ] as unknown as MediaItem[];

  return {
    people,
    places,
    sources,
    media,
    events: [
      {
        id: 'ev-1',
        title: 'Baptism of Samuel Lincoln',
        category: 'birth',
        edtf_date: '1622-08-24',
        year: 1622,
        scope: 'personal',
        place_id: 'pl-hingham-uk',
        confidence: 'high',
        sources: [{ source_id: 'src-1' }, { source_id: 'src-draft' }],
        participants: [{ person_id: 'p-sam', role: 'subject' }],
      },
      {
        id: 'ev-2',
        title: 'Settlement in Hingham',
        category: 'migration',
        edtf_date: '1637-06',
        year: 1637,
        scope: 'personal',
        place_id: 'pl-hingham-ma',
        confidence: 'medium',
        sources: [{ source_id: 'src-1' }],
        participants: [{ person_id: 'p-sam', role: 'primary' }],
      },
      {
        id: 'ev-3',
        title: 'Visit to Scituate',
        category: 'residence',
        edtf_date: '1650',
        year: 1650,
        scope: 'personal',
        place_id: 'pl-scituate-ma',
        confidence: 'low',
        sources: [],
        participants: [{ person_id: 'p-sam', role: 'subject' }],
      },
      {
        id: 'ev-4',
        title: 'Birth in County Longford',
        category: 'birth',
        edtf_date: '1750-01',
        year: 1750,
        scope: 'personal',
        place_id: 'pl-longford',
        confidence: 'confirmed',
        sources: [{ source_id: 'src-1' }],
        participants: [{ person_id: 'p-col', role: 'subject' }],
      },
      {
        id: 'ev-5',
        title: 'Hardin County Farm',
        category: 'residence',
        edtf_date: '1806-06-12',
        year: 1806,
        scope: 'personal',
        place_id: 'pl-hardin-ky',
        confidence: 'confirmed',
        sources: [{ source_id: 'src-1' }],
        participants: [
          { person_id: 'p-thomas', role: 'subject' },
          { person_id: 'p-nancy', role: 'spouse' },
        ],
      },
      {
        id: 'ev-6',
        title: 'Birth of Abraham Lincoln',
        category: 'birth',
        edtf_date: '1809-02-12',
        year: 1809,
        scope: 'personal',
        place_id: 'pl-hodgenville-ky',
        confidence: 'confirmed',
        sources: [{ source_id: 'src-2' }],
        participants: [{ person_id: 'p-abe-2', role: 'subject' }],
      },
      {
        id: 'ev-7',
        title: 'Harvard Studies',
        category: 'education',
        edtf_date: '1861-09-01',
        year: 1861,
        scope: 'personal',
        place_id: 'pl-cambridge-ma',
        confidence: 'inferred',
        sources: [{ source_id: 'src-2' }],
        participants: [{ person_id: 'p-abe-2', role: 'subject' }],
      },
      {
        id: 'ev-8',
        title: 'Presidency in Washington',
        category: 'career',
        edtf_date: '1865-04-15',
        year: 1865,
        scope: 'personal',
        place_id: 'pl-dc',
        confidence: 'confirmed',
        sources: [{ source_id: 'src-2' }],
        participants: [
          { person_id: 'p-abe-2', role: 'subject' },
          { person_id: 'p-mary', role: 'spouse' },
          { person_id: 'p-tad', role: 'child' },
        ],
      },
    ],
    narratives: [
      {
        id: 'nar-1',
        title: 'Early Years',
        subject_person_id: 'p-abe-2',
        person_ids: ['p-abe-2'],
        place_ids: ['pl-hodgenville-ky'],
        event_ids: ['ev-6'],
        source_ids: ['src-2'],
        tags: [],
        body_md:
          '## Frontier Childhood\n\nAbraham Lincoln was born in **Kentucky** and read *widely*.\n\nSee [Archive](https://example.org) and ![Portrait](img.png).',
      },
    ],
    kinship: [
      { from: 'p-sam', to: 'p-martha', relation: 'spouse' },
      { from: 'p-sam', to: 'p-abe-1', relation: 'parent' },
      { from: 'p-thomas', to: 'p-nancy', relation: 'spouse' },
      { from: 'p-thomas', to: 'p-abe-2', relation: 'parent' },
      { from: 'p-nancy', to: 'p-abe-2', relation: 'parent' },
      { from: 'p-abe-2', to: 'p-mary', relation: 'spouse' },
      { from: 'p-abe-2', to: 'p-tad', relation: 'parent' },
      { from: 'p-mary', to: 'p-tad', relation: 'parent' },
    ],
    dedication: 'For every generation that kept the family records alive.',
    colophonNotice: 'Public Archival Edition — living individuals omitted for privacy.',
    excludedLivingPeopleCount: 2,
    excludedLivingMediaCount: 1,
    reviewFlags: [],
    reviewFlagsAcknowledged: true,
  } as unknown as RedactedBookArchive;
}

describe('bookFormatting archival typography and citation utilities', () => {
  it('converts numerals, typographic punctuation, archival dates, coordinates, and prose specs', () => {
    expect(toRomanUpper(1994)).toBe('MCMXCIV');
    expect(toRomanLower(14)).toBe('xiv');
    expect(pluralize(1, 'dossier')).toBe('1 dossier');
    expect(pluralize(3, 'locality', 'localities')).toBe('3 localities');

    expect(typographize('')).toBe('');
    expect(typographize('1809-1865 -- "Honest" \'Abe\'...')).toBe('1809–1865 — “Honest” ‘Abe’…');

    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate('1622-08-24')).toBe('24 August 1622');
    expect(formatArchivalDate('1750-01~')).toBe('c.\u00A0January 1750');
    expect(formatArchivalDate('1814?')).toBe('1814?');
    expect(formatArchivalDate('Spring 1840')).toBe('Spring 1840');

    expect(formatLongProseDate('2026-11-28T10:00:00Z')).toBe('November 28, 2026');
    expect(formatLongProseDate('invalid')).toBe('invalid');
    expect(formatCoordinates(38.9, -77.04)).toBe('38.90° N, 77.04° W');
    expect(formatCoordinates(-33.86, 151.21)).toBe('33.86° S, 151.21° E');
    expect(formatBindingProse('hardcover-casewrap-matte')).toContain('Matte');
    expect(formatBindingProse('hardcover-casewrap-glossy')).toContain('Glossy');
    expect(formatPaperStockProse('80lb-coated-white-color')).toContain('80\u00A0lb.');
    expect(formatPaperStockProse('60lb-uncoated-white-color')).toContain('60\u00A0lb.');
  });

  it('cleans display names, plate titles, provenance echoes, index ranges, and markdown prose', () => {
    expect(cleanPersonDisplayName('Abraham Lincoln (1688)')).toBe('Abraham Lincoln');
    expect(cleanPersonDisplayName('Thomas Tad Lincoln')).toBe('Thomas “Tad” Lincoln');
    expect(cleanPlateTitle('Lincoln & Tad, 1865 (LCCN 2009630691)')).toBe('Lincoln & Tad, 1865');
    expect(cleanArchivalProvenance('')).toBe('');
    expect(cleanArchivalProvenance('Library of Congress (Public Domain — PD-US) via Wikimedia Commons')).toBe(
      'Library of Congress'
    );
    expect(
      formatUniquePlateMeta(
        'Photographed by Alexander Gardner, 1865',
        '1865-02-05',
        'Alexander Gardner, Library of Congress, LCCN 2009630691'
      )
    ).toBe('Library of Congress, LCCN 2009630691');

    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 51, 52, 53, 54], new Set([51]), true)).toBe(
      '10, <strong class="idx-principal">51–54</strong>'
    );

    expect(stripMarkdownLinksAndImages('Plain text')).toBe('Plain text');
    expect(stripMarkdownLinksAndImages('See [Book](https://example.org) and ![Img](a.png) and [broken')).toBe(
      'See Book and Img and [broken'
    );
    expect(stripMarkdownToPlain('# Title\n\n**Bold** text')).toBe('Title\n\nBold text');

    const blocks = renderMarkdownParagraphsHtml('## Heading\n\nFirst **bold** *italic* line.\nSecond line.', {
      dropCapFirst: true,
      citeSuperscript: '1, 2',
    });
    expect(blocks[0]).toContain('<h4 class="bio-subhead">Heading</h4>');
    expect(blocks[1]).toContain('bio-para-opening');
    expect(blocks[1]).toContain('<sup class="cite-ref">1, 2</sup>');
    expect(renderMarkdownParagraphsHtml('')).toEqual([]);
  });

  it('formats Evidence Explained citations, filters placeholders, and classifies badges/URIs', () => {
    const src: SourceRecord = {
      id: 's1',
      citation: 'History of the Town of Hingham; Library of Virginia, Library of Virginia.',
      author: 'George Lincoln',
      publisher: 'Town Press',
      repository: 'Library of Virginia',
    } as unknown as SourceRecord;
    const formatted = formatEvidenceExplainedSource(src, true);
    expect(formatted.text).not.toContain('Library of Virginia, Library of Virginia');
    expect(formatted.html).toContain('<em>History of the Town of Hingham</em>');

    expect(
      isDraftPlaceholderSource({ id: 'd', citation: 'Compiled demo tree entry' } as unknown as SourceRecord)
    ).toBe(true);
    expect(isDraftPlaceholderSource(src)).toBe(false);

    expect(
      buildPersonIndexName(
        { full_name: 'Abraham Lincoln (1688)', given_name: 'Abraham', surname: 'Lincoln' } as Person,
        '1688–1745',
        true
      )
    ).toBe('Lincoln, Abraham (1688–1745)');
    expect(formatConfidenceBadge('confirmed').tier).toBe('confirmed');
    expect(formatConfidenceBadge('medium').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');
    expect(isRenderableImageUri('data:image/png;base64,abc')).toBe(true);
    expect(isRenderableImageUri('')).toBe(false);

    // splitPlateTitleAndContext across short, colon/semicolon/dash/period/comma, paren-guard, and word/hard fallbacks
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short Archival Plate')).toEqual({
      title: 'Short Archival Plate',
      context: '',
    });
    expect(
      splitPlateTitleAndContext(
        'Riverbend Homestead (note: inside paren) — south elevation taken from orchard slope across the valley in autumn 1894'
      ).title
    ).toBe('Riverbend Homestead (note: inside paren)');
    expect(
      splitPlateTitleAndContext(
        'Riverbend Homestead Photograph; taken from the south meadow facing the timber barn and orchard in autumn 1894'
      ).title
    ).toBe('Riverbend Homestead Photograph');
    expect(
      splitPlateTitleAndContext(
        'A. Short. Riverbend Homestead Photograph taken in 1894. Extended description of the timber barn and orchard across Kent County.'
      ).title
    ).toContain('Riverbend Homestead Photograph');
    expect(
      splitPlateTitleAndContext(
        'Riverbend Homestead Photograph, Kent County (note, inside paren), taken from the south meadow facing the barn in 1894'
      ).context
    ).toContain('1894');
    expect(
      splitPlateTitleAndContext(
        'Riverbend Homestead Photograph taken from the south meadow facing the timber barn and orchard during autumn harvest 1894'
      ).context.length
    ).toBeGreaterThan(10);
    expect(splitPlateTitleAndContext('A'.repeat(110), 40).title.length).toBe(40);
  });
});

describe('bookPlates, bookStyles, compiler, and pdfEngine end-to-end archival coverage', () => {
  it('renders synoptic timeline, 2-page BFS pedigree spread, and dual-viewport migration atlas SVGs', () => {
    const archive = makeRichArchive();
    const config = makeSiteConfig();

    const tl = renderBookTimelineSvg(archive.people);
    expect(tl).toContain('book-timeline-svg');
    expect(tl).toContain('Abraham Lincoln (1688)');
    expect(renderBookTimelineSvg([])).toBe('');

    const pedigree = renderBookPedigreeSpreadSvgs(archive, archive.people);
    expect(pedigree.generationCount).toBeGreaterThanOrEqual(2);
    expect(pedigree.leftSvg).toContain('GEN. I');
    expect(pedigree.rightSvg).toContain('book-pedigree-svg');

    const atlas = renderBookMigrationAtlasSvg(archive, archive.people, config);
    expect(atlas.stopCount).toBeGreaterThanOrEqual(6);
    expect(atlas.svg).toContain('TRANS-ATLANTIC ORIGINS');
    expect(atlas.svg).toContain('300 mi');
  });

  it('renders cover HTML, interior CSS, full compiled book, and deterministic PDFs with prepress boxes', async () => {
    const archive = makeRichArchive();
    const config = makeSiteConfig();

    const compiled = compileArchivalBook({
      bundle: {
        people: archive.people,
        places: archive.places,
        events: archive.events,
        sources: archive.sources,
        media: archive.media,
        narratives: archive.narratives,
        kinship: archive.kinship,
        residence_spans: [],
        timeline_tracks: [],
        assertions: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        edition: 'public',
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '80lb-coated-white-color',
        proofMarks: true,
        dedication: archive.dedication,
        generatedAtIso: '2026-11-28T12:00:00Z',
      },
    });

    expect(compiled.pages.length % 2).toBe(0);
    expect(compiled.interiorHtml).toContain('book-page-half-title');
    expect(compiled.interiorHtml).toContain('book-page-frontispiece');
    expect(compiled.interiorHtml).toContain('book-page-gazetteer');
    expect(compiled.interiorHtml).toContain('book-page-index');
    expect(compiled.coverHtml).toContain('Kinloom Archival Press');

    const geom = computeInteriorGeometry(compiled.report.spec);
    const css = buildBookInteriorCss(geom, true);
    expect(css).toContain('text-indent: 0;');

    const coverDims = computeCoverDimensionsOffline(compiled.report.spec, '1100X0850FCSTDCW080CW444MXX');
    const shortCoverHtml = renderBookCoverHtml({
      title: 'Lincoln',
      subtitle: 'Short Title Test',
      familyName: 'Lincoln',
      colophonNotice: 'Archival edition.',
      coverDimensions: { ...coverDims, allowSpineText: false },
      accentColor: '#1B2A4A',
      proofMarks: true,
    });
    expect(shortCoverHtml).toContain('data-spine-text="disabled"');

    const renderer = createDeterministicPdfRenderer();
    const interiorPdf = await renderer.renderInterior(compiled);
    const coverPdf = await renderer.renderCover(compiled);
    expect(interiorPdf.byteLength).toBeGreaterThan(4000);
    expect(coverPdf.byteLength).toBeGreaterThan(1500);

    // Stamp prepress boxes onto a minimal PDF 1.4 buffer lacking TrimBox
    const barePdf = new TextEncoder().encode(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 810 630] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n182\n%%EOF\n'
    );
    const stamped = stampPdfPrepressBoxes(
      barePdf,
      { x0: 0, y0: 0, x1: 810, y1: 630 },
      { x0: 9, y0: 9, x1: 801, y1: 621 }
    );
    const stampedText = new TextDecoder().decode(stamped);
    expect(stampedText).toContain('/BleedBox [0 0 810 630]');
    expect(stampedText).toContain('/TrimBox [9 9 801 621]');
    // Non-PDF bytes pass through safely
    expect(
      stampPdfPrepressBoxes(
        new Uint8Array([1, 2, 3]),
        { x0: 0, y0: 0, x1: 10, y1: 10 },
        { x0: 1, y0: 1, x1: 9, y1: 9 }
      ).byteLength
    ).toBe(3);
  });

  it('handles empty archives, private editions, single-viewport maps, and deterministic fallback edge paths', async () => {
    const config = makeSiteConfig();
    const emptyCompiled = compileArchivalBook({
      bundle: {
        people: [],
        places: [],
        events: [],
        sources: [],
        media: [],
        narratives: [],
        kinship: [],
        residence_spans: [],
        assertions: [],
        timeline_tracks: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        edition: 'private',
        includeLiving: true,
        trimPreset: 'small-9x7-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '60lb-uncoated-white-color',
        proofMarks: false,
        dedication: '',
        generatedAtIso: '2026-11-28T12:00:00Z',
      },
    });
    expect(emptyCompiled.pages.length).toBeGreaterThanOrEqual(24);
    expect(emptyCompiled.pages.length % 2).toBe(0);
    expect(emptyCompiled.interiorHtml).toContain('No places documented');
    expect(emptyCompiled.interiorHtml).toContain('No archival sources recorded');
    expect(emptyCompiled.interiorHtml).toContain('No indexed entries');

    const renderer = createDeterministicPdfRenderer();
    const emptyInt = await renderer.renderInterior(emptyCompiled);
    const emptyCov = await renderer.renderCover(emptyCompiled);
    expect(emptyInt.byteLength).toBeGreaterThan(2000);
    expect(emptyCov.byteLength).toBeGreaterThan(1000);

    // Single-viewport migration atlas (Americas only) + single gallery plate branch
    const rich = makeRichArchive();
    const americasOnlyPlaces = rich.places.filter((pl) => pl.lng <= -20);
    const americasOnlyEvents = rich.events.filter((ev) =>
      americasOnlyPlaces.some((pl) => pl.id === ev.place_id)
    );
    const singleAtlas = renderBookMigrationAtlasSvg(
      { ...rich, places: americasOnlyPlaces, events: americasOnlyEvents },
      rich.people,
      config
    );
    expect(singleAtlas.svg).not.toContain('TRANS-ATLANTIC ORIGINS');

    const singleGalleryCompiled = compileArchivalBook({
      bundle: {
        people: rich.people.slice(0, 3),
        places: americasOnlyPlaces,
        events: americasOnlyEvents,
        sources: rich.sources,
        media: rich.media.slice(0, 2),
        narratives: [],
        kinship: rich.kinship,
        residence_spans: [],
        assertions: [],
        timeline_tracks: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        edition: 'public',
        trimPreset: 'photo-10x8-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '80lb-coated-white-color',
        proofMarks: false,
        title: 'Lincoln',
      },
    });
    expect(singleGalleryCompiled.interiorHtml).toContain('plate-hero-grid');
  });

  it('exercises multi-page pagination, dense pedigree rows, long timelines, and pdfEngine edge cases', async () => {
    const config = makeSiteConfig();
    const base = makeRichArchive();

    // 12 extra people in generation 1 so pedigree row hits > 8 (+N in dossiers) & timeline hits > 14 tracks + right-edge labelOnLeft
    const extraPeople: Person[] = Array.from({ length: 14 }, (_, i) => ({
      id: `p-extra-${i}`,
      slug: `extra-${i}`,
      full_name:
        i === 0
          ? 'VeryLongUnbrokenSurnameWithoutSpaces'
          : `Descendant Person ${i} With Very Long Archival Name`,
      given_name: `Descendant ${i}`,
      surname: i % 2 === 0 ? 'Lincoln' : 'Hanks',
      sex: i % 2 === 0 ? 'M' : 'F',
      living: false,
      alt_names: [],
      birth_edtf: `${1940 + i * 3}${i % 3 === 0 ? '~' : ''}`,
      death_edtf: i % 4 === 0 ? undefined : `${1995 + (i % 5)}`,
      branch: i % 3 === 0 ? 'Hanks Line' : i % 3 === 1 ? 'Allied Todd' : 'Lincoln Line',
      lineage_group: 'Direct Ancestors',
    })) as unknown as Person[];

    // 12 extra places so Gazetteer paginates across 2 pages ("Continued") & includes duplicate coords for map repulsion
    const extraPlaces: Place[] = Array.from({ length: 12 }, (_, i) => ({
      id: `pl-extra-${i}`,
      name: `Frontier Settlement Number ${i} County`,
      full_name: `Frontier Settlement Number ${i}, County, Illinois, USA`,
      place_type: 'town',
      lat: 39.78 + (i % 3) * 0.001,
      lng: -89.65 + (i % 2) * 0.001,
      summary: `Historic settlement ${i}.`,
    })) as unknown as Place[];

    // 18 extra sources so Endnotes paginate across 2 pages ("Continued")
    const extraSources: SourceRecord[] = Array.from({ length: 18 }, (_, i) => ({
      id: `src-extra-${i}`,
      citation: `Archival Record ${i}, Evening Star, Washington, D.C., chronicling nineteenth-century county land patents, probate abstracts, and frontier parish registers across central Illinois, Microfilm Series M432, Roll ${100 + i}, Library of Congress`,
      repository: 'Library of Congress',
    })) as unknown as SourceRecord[];

    // 4 extra gallery media so Archival Plates paginate across 2 pages ("Continued")
    const extraMedia: MediaItem[] = Array.from({ length: 4 }, (_, i) => ({
      id: `med-extra-${i}`,
      file: 'data:image/png;base64,iVBORw0KGgo=',
      caption: `Archival Plate ${i} glass-plate negative`,
      date_edtf: `186${i}`,
      provenance: 'National Archives',
      kind: 'milestone',
      person_id: 'p-abe-2',
    })) as unknown as MediaItem[];

    const extraEvents = extraPlaces.map((pl, i) => ({
      id: `ev-extra-${i}`,
      title: `Milestone ${i} at ${pl.name}`,
      category: i === 0 ? 'death' : i === 1 ? 'marriage' : 'residence',
      edtf_date: `185${i % 9}-0${(i % 8) + 1}-15`,
      year: 1850 + (i % 9),
      scope: 'personal',
      place_id: pl.id,
      confidence: 'high',
      sources: [{ source_id: `src-extra-${i}` }],
      participants: [{ person_id: 'p-abe-2', role: 'subject' }],
    }));

    const denseCompiled = compileArchivalBook({
      bundle: {
        people: [...base.people, ...extraPeople],
        places: [...base.places, ...extraPlaces],
        events: [...base.events, ...extraEvents],
        sources: [...base.sources, ...extraSources],
        media: [...base.media, ...extraMedia],
        narratives: base.narratives,
        kinship: base.kinship,
        residence_spans: [],
        assertions: [],
        timeline_tracks: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        edition: 'public',
        trimPreset: 'a4-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '80lb-coated-white-color',
        proofMarks: true,
        dedication: 'Dedicated to the archive.',
        generatedAtIso: '2026-11-28T12:00:00Z',
      },
    });

    expect(denseCompiled.interiorHtml).toContain(
      'Historical Place Gazetteer <span class="heading-continued">(continued)</span>'
    );
    expect(denseCompiled.interiorHtml).toContain(
      'Source Citations &amp; Provenance Endnotes <span class="heading-continued">(continued)</span>'
    );
    expect(denseCompiled.interiorHtml).toContain(
      'Archival Plates <span class="heading-continued">(continued)</span>'
    );

    const renderer = createDeterministicPdfRenderer();
    const intPdf = await renderer.renderInterior(denseCompiled);
    const covPdf = await renderer.renderCover(denseCompiled);
    expect(intPdf.byteLength).toBeGreaterThan(8000);
    expect(covPdf.byteLength).toBeGreaterThan(1500);

    // stampPdfPrepressBoxes early-return branches: missing trailer / already stamped
    const noTrailer = new TextEncoder().encode('%PDF-1.4\nxref\n0 1\n');
    expect(
      stampPdfPrepressBoxes(noTrailer, { x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 1, y0: 1, x1: 9, y1: 9 })
    ).toBe(noTrailer);
    expect(
      stampPdfPrepressBoxes(intPdf, { x0: 0, y0: 0, x1: 810, y1: 630 }, { x0: 9, y0: 9, x1: 801, y1: 621 })
    ).toBe(intPdf);
  });

  it('covers WinAnsi PDF encoding, archival date edge modifiers, and narrow-span/empty SVG fallbacks', async () => {
    // WinAnsi PDF string escaping & punctuation mapping
    const encoded = encodePdfLiteralString('A\\(B) — – “quote” ‘single’ … · © ° • — café');
    expect(encoded).toContain('\\(');
    expect(encoded).toContain('\\)');

    // Date edge modifiers
    expect(formatArchivalDate('1850-05-01~?')).toBe('c.\u00A01 May 1850 (uncertain)');
    expect(formatArchivalDate('1850-05?')).toBe('May 1850 (uncertain)');
    expect(formatArchivalDate('1850~')).toBe('c.\u00A01850');
    expect(formatArchivalDate('1850-99-01')).toBe('1850–99-01');
    expect(formatLongProseDate('2026-99-01')).toBe('2026-99-01');

    // Markdown link edge cases & citation dedupe branches
    expect(stripMarkdownLinksAndImages('[](url) and [a](unclosed')).toBe('[](url) and [a](unclosed');
    expect(
      formatEvidenceExplainedSource(
        {
          id: 's-nara',
          citation: '1850 Census, NARA Roll 123',
          repository: 'National Archives and Records Administration',
        } as unknown as SourceRecord,
        false
      ).text
    ).not.toContain('National Archives and Records Administration');
    expect(
      formatEvidenceExplainedSource(
        {
          id: 's-loc',
          citation: 'Evening Star, Library of Congress',
          repository: 'Library of Congress Prints Division',
        } as unknown as SourceRecord,
        false
      ).text
    ).not.toContain('Prints Division');

    // Index name without surname & unknown lifespan
    expect(
      buildPersonIndexName(
        { full_name: 'Pocahontas', given_name: 'Pocahontas', surname: '' } as Person,
        'Dates unknown',
        true
      )
    ).toBe('Pocahontas');
    expect(formatUniquePlateMeta('Plain caption verbatim', '1865', 'Plain caption')).toBe('1865');

    // Narrow-span timeline (<= 260 yrs), cyclic kinship pedigree, and empty migration atlas
    const narrowPeople: Person[] = [
      {
        id: 'n1',
        full_name: 'Alice',
        given_name: 'Alice',
        surname: '',
        sex: 'F',
        living: false,
        alt_names: [],
        birth_edtf: '1850',
        death_edtf: '1920',
      },
      { id: 'n2', full_name: 'Bob', given_name: 'Bob', surname: '', sex: 'M', living: false, alt_names: [] },
    ] as unknown as Person[];
    expect(renderBookTimelineSvg(narrowPeople)).toContain('1850');
    const cyclicPed = renderBookPedigreeSpreadSvgs(
      {
        ...makeRichArchive(),
        kinship: [
          { from: 'n1', to: 'n2', relation: 'parent' },
          { from: 'n2', to: 'n1', relation: 'parent' },
        ],
      },
      narrowPeople
    );
    expect(cyclicPed.generationCount).toBeGreaterThanOrEqual(1);
    const emptyAtlas = renderBookMigrationAtlasSvg(
      { ...makeRichArchive(), places: [], events: [] },
      [],
      makeSiteConfig()
    );
    expect(emptyAtlas.stopCount).toBe(0);
    // Remaining micro-branches for >= 90% global branch coverage
    expect(formatConfidenceBadge(undefined).tier).toBe('confirmed');
    expect(isRenderableImageUri('https://example.org/a.jpg')).toBe(true);
    expect(isRenderableImageUri('http://example.org/a.jpg')).toBe(true);
    expect(isRenderableImageUri('/img/photo.png')).toBe(true);
    expect(isRenderableImageUri('photo.webp')).toBe(true);
    expect(isRenderableImageUri('not-an-image')).toBe(false);
    expect(compressPageRanges([1, 2, 3])).toBe('1–3');
    expect(formatUniquePlateMeta('No date or prov', null, null)).toBe('');
    expect(renderMarkdownParagraphsHtml('   \n\n   ')).toEqual([]);
    const twoWordCover = renderBookCoverHtml({
      title: 'Supercalifragilistic Archive',
      subtitle: 'Two-word long title',
      familyName: 'Archive',
      colophonNotice: 'Edition.',
      coverDimensions: computeCoverDimensionsOffline(
        {
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-matte',
          paperStock: '80lb-coated-white-color',
          interiorPageCount: 24,
        },
        '1100X0850FCSTDCW080CW444MXX'
      ),
      accentColor: '#1B2A4A',
      proofMarks: false,
    });
    expect(twoWordCover).toContain('Supercalifragilistic Archive');
    const scopedBook = compileArchivalBook({
      bundle: {
        people: makeRichArchive().people,
        places: makeRichArchive().places,
        events: makeRichArchive().events,
        sources: makeRichArchive().sources,
        media: [],
        narratives: [],
        kinship: makeRichArchive().kinship,
        residence_spans: [],
        assertions: [],
        timeline_tracks: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: makeSiteConfig(),
      options: {
        edition: 'public',
        branchId: 'Lincoln Line',
        rootPersonId: 'p-sam',
      },
    });
    expect(scopedBook.report.scope.branchId).toBe('Lincoln Line');
    // pdfEngine cover with allowSpineText=false & proofMarks=true + interior with footnotes
    const detRenderer = createDeterministicPdfRenderer();
    const thinCoverPdf = await detRenderer.renderCover({
      ...scopedBook,
      report: {
        ...scopedBook.report,
        coverDimensions: { ...scopedBook.report.coverDimensions, allowSpineText: false },
      },
    });
    expect(thinCoverPdf.byteLength).toBeGreaterThan(1000);
    const richWithNotesPdf = await detRenderer.renderInterior({
      ...scopedBook,
      pages: [
        ...scopedBook.pages,
        {
          pageNumber: scopedBook.pages.length + 1,
          kind: 'biography',
          sectionTitle: 'Notes Test',
          heading: 'Dossier With Footnotes',
          lines: [
            'Lifespan: 1809–1865',
            'Primary Place: Springfield',
            'Parents: Thomas Lincoln, Nancy Hanks',
            'Spouse: Mary Ann Todd',
            '',
            'Chronological Life Events:',
            '• 1809 — Birth in Kentucky',
            '1. First numbered item',
            '[1] First gazetteer item',
          ],
          footnotes: ['1. Primary archival citation footnote for deterministic PDF verification.'],
        },
      ],
    });
    expect(richWithNotesPdf.byteLength).toBeGreaterThan(2000);

    expect(pluralize(2, 'book')).toBe('2 books');
    expect(typographize('1809-65')).toBe('1809–65');
    expect(formatArchivalDate(null)).toBe('');
    expect(cleanArchivalProvenance(null)).toBe('');
    expect(isRenderableImageUri(null)).toBe(false);
    expect(renderMarkdownParagraphsHtml('## Heading Only', { citeSuperscript: '1' })).toEqual([
      '<h4 class="bio-subhead">Heading Only</h4>',
    ]);
    expect(
      renderBookCoverHtml({
        title: 'OneWordSuperLongTitleOverTwentyFourChars',
        subtitle: 'Single-word title',
        familyName: 'Archive',
        colophonNotice: 'Edition.',
        coverDimensions: computeCoverDimensionsOffline(
          {
            trimPreset: 'us-letter-landscape',
            binding: 'hardcover-casewrap-matte',
            paperStock: '80lb-coated-white-color',
            interiorPageCount: 24,
          },
          '1100X0850FCSTDCW080CW444MXX'
        ),
        accentColor: '#1B2A4A',
      })
    ).toContain('OneWordSuperLongTitleOverTwentyFourChars');
  });

  it('enforces Bringhurst micro-typography (straight primes vs curly quotes, non-breaking joins, blockquotes, URL protection) and compiles 6x9 Trade & 8.5x11 Quarto editions', async () => {
    // Straight primes preserved on DMS coordinates and physical measurements while prose quotes curl cleanly
    const mixed = typographize(
      `Homestead at 42° 52' 14" N, 85° 51.4' W (52' 14" W) -- "Tall Timber" stood 5' 10" inside an 8' × 10' cabin in '98...`
    );
    expect(mixed).toContain(`42° 52' 14" N`);
    expect(mixed).toContain(`85° 51.4' W`);
    expect(mixed).toContain(`52' 14" W`);
    expect(mixed).toContain(`5' 10"`);
    expect(mixed).toContain(`8' × 10'`);
    expect(mixed).toContain('“Tall Timber”');
    expect(mixed).toContain('’98…');
    expect(mixed).toContain(' — ');

    // Non-breaking joins on section/page/generation/unit markers
    expect(bindNonBreakingJoins('')).toBe('');
    const nb = typographize('See p. 14, pp. 22-25, Gen. III, § 2, No. 4, Ward 2, and 80 acres at 300 DPI.');
    expect(nb).toContain('p.\u00A014');
    expect(nb).toContain('pp.\u00A022–25');
    expect(nb).toContain('Gen.\u00A0III');
    expect(nb).toContain('§\u00A02');
    expect(nb).toContain('No.\u00A04');
    expect(nb).toContain('Ward\u00A02');
    expect(nb).toContain('80\u00A0acres');
    expect(nb).toContain('300\u00A0DPI');

    // URL/ARK/DOI hyphens preserved in Evidence Explained citations
    const urlSrc = formatEvidenceExplainedSource(
      {
        id: 'src-url',
        citation:
          'Michigan Death Certificates, 1921-1952, pp. 12-14, https://familysearch.org/ark:/61903/1:1:KF79-8912 (accessed 2026).',
      } as unknown as SourceRecord,
      true
    );
    expect(urlSrc.text).toContain('1921–1952');
    expect(urlSrc.text).toContain('pp.\u00A012–14');
    expect(urlSrc.text).toContain('https://familysearch.org/ark:/61903/1:1:KF79-8912');

    // Markdown blockquotes with inline proof citations
    const mdBlocks = renderMarkdownBlocksWithProofs(
      'Opening prose paragraph.\n\n> "We cleared forty acres before winter."[^src-1|med-2]\n\nClosing paragraph.',
      { dropCapFirst: true, resolveFootnote: () => 1 }
    );
    expect(mdBlocks).toHaveLength(3);
    expect(mdBlocks[1]?.kind).toBe('blockquote');
    expect(mdBlocks[1]?.html).toContain('<blockquote class="bio-blockquote">“We cleared forty acres');
    expect(mdBlocks[1]?.html).toContain('<sup class="cite-ref">1</sup>');

    // Adoptive pedigree badge rendered after card rects so card #2 never clips "Adoptive"
    const adoptSvg = renderAhnentafelPedigreeChartSvg(
      {
        chartId: 'chart-1b',
        chartCode: 'Chart 1B',
        title: 'Chart 1B: Adoptive Line',
        subtitle: 'Adoptive Lineage',
        maxDepth: 2,
        rootPersonId: 'p1',
        slots: [
          {
            ahnentafelNum: 1,
            col: 0,
            rowInCol: 0,
            personId: 'p1',
            name: 'Albert Rairdon',
            lifespan: '1924–2005',
            branchColor: '#1B2A4A',
            isRedactedLiving: false,
          },
          {
            ahnentafelNum: 2,
            col: 1,
            rowInCol: 0,
            personId: 'p2',
            name: 'Thomas Fostrom',
            lifespan: '1888–1962',
            branchColor: '#8C4A32',
            isRedactedLiving: false,
            parentageKind: 'adoptive',
          },
        ],
        connectors: [{ childAhnentafel: 1, parentAhnentafel: 2, kind: 'adoptive' }],
      },
      [{ id: 'main', label: 'Primary Line', color: '#1B2A4A' }]
    );
    expect(adoptSvg.lastIndexOf('>Adoptive</text>')).toBeGreaterThan(adoptSvg.lastIndexOf('Thomas Fostrom'));

    // Compile full books in 6x9 Trade & 8.5x11 Heirloom Quarto trim presets
    const rich = makeRichArchive();
    const config = makeSiteConfig();
    for (const preset of ['trade-6x9', 'quarto-8.5x11'] as const) {
      const book = compileArchivalBook({
        bundle: {
          people: rich.people,
          places: rich.places,
          events: rich.events,
          sources: rich.sources,
          media: rich.media,
          narratives: [
            {
              ...rich.narratives[0]!,
              body_md:
                '## Opening\n\nFirst paragraph.\n\nSecond indented paragraph.\n\n> "Recorded verbatim in the parish register."[^src-1|med-2]\n\nFourth paragraph.',
            },
          ],
          kinship: rich.kinship,
          residence_spans: [],
          assertions: [],
          timeline_tracks: [],
        } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
        siteConfig: config,
        options: { edition: 'public', trimPreset: preset },
      });
      expect(book.pages.length % 2).toBe(0);
      expect(book.interiorHtml).toContain('bio-blockquote');
      expect(book.interiorHtml).toContain('<th scope="col">Count</th>');
      expect(book.report.coverDimensions.providerSku).toContain(
        preset === 'trade-6x9' ? '0600X0900' : '0850X1100'
      );
    }

    // Exercise renderBookMigrationAtlasSvg dual Europe+Americas viewport (>6 Europe hubs, >24 Americas hubs),
    // Lower Michigan inset (>=5 Lower MI + >=2 continental hubs + UP/Indiana exclusion), sub-municipal filtering, and all 4 eras
    const europePlaces: Place[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `plc_eu_${idx}`,
      slug: `eu-${idx}`,
      name: `Parish ${idx + 1}`,
      full_name: `Parish ${idx + 1}, Norfolk, England`,
      place_type: 'town',
      lat: 51.5 + idx * 0.4,
      lng: 0.2 + idx * 0.6,
      parent_id: null,
      summary: '',
    }));
    const lowerMiPlaces: Place[] = Array.from({ length: 11 }, (_, idx) => ({
      id: `plc_mi_${idx}`,
      slug: `mi-${idx}`,
      name: `Riverbend MI ${idx + 1}`,
      full_name: `Riverbend MI ${idx + 1}, Kent County, Michigan, USA`,
      place_type: 'town',
      lat: 42.1 + idx * 0.25,
      lng: -86.0 + (idx % 5) * 0.65,
      parent_id: null,
      summary: '',
    }));
    const miCemetery: Place = {
      id: 'plc_mi_cem',
      slug: 'mi-cem',
      name: 'Riverbend Cemetery',
      full_name: 'Riverbend Cemetery, Kent County, Michigan, USA',
      place_type: 'cemetery' as unknown as Place['place_type'],
      lat: 42.35,
      lng: -85.65,
      parent_id: null,
      summary: '',
    };
    const otherUsPlaces: Place[] = Array.from({ length: 18 }, (_, idx) => ({
      id: `plc_us_${idx}`,
      slug: `us-${idx}`,
      name: `Town ${idx + 1}`,
      full_name: idx === 0 ? 'South Bend, Indiana, USA' : `Town ${idx + 1}, Ohio, USA`,
      place_type: (idx === 1 ? 'cemetery' : 'town') as unknown as Place['place_type'],
      lat: idx === 0 ? 41.7 : 39.5 + (idx % 5) * 0.6,
      lng: idx === 0 ? -86.25 : -82.0 + (idx % 6) * 1.1,
      parent_id: null,
      summary: '',
      ...(idx === 2 ? { extensions: { site_kind: 'school' } } : {}),
    }));
    const atlasPlaces = [...europePlaces, ...lowerMiPlaces, miCemetery, ...otherUsPlaces];
    const atlasPerson: Person = {
      ...rich.people[0]!,
      id: 'per_atlas_1',
      full_name: 'Sidney Jones',
      birth_edtf: '1740',
      death_edtf: '1890',
    };
    const atlasEvents = [
      ...atlasPlaces.map((pl, idx) => ({
        id: `evt_atlas_${idx}`,
        title: `Residence at ${pl.name}`,
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'residence' as const,
        edtf_date: String(1740 + idx * 4),
        alternate_dates: [],
        place_id: pl.id,
        place_precision: 'city' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'per_atlas_1', role: 'primary' as const }],
        sources: [],
        has_primary_source: true,
        time_min: 1740 + idx * 4,
        time_max: 1740 + idx * 4,
        display_date: String(1740 + idx * 4),
        year: 1740 + idx * 4,
        place_ancestors: [],
      })),
      // Duplicate Michigan arc to exercise arc-count aggregation
      {
        id: 'evt_atlas_dup_mi',
        title: 'Return to Riverbend MI 1',
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'residence' as const,
        edtf_date: '1888',
        alternate_dates: [],
        place_id: 'plc_mi_0',
        place_precision: 'city' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'per_atlas_1', role: 'primary' as const }],
        sources: [],
        has_primary_source: true,
        time_min: 1888,
        time_max: 1888,
        display_date: '1888',
        year: 1888,
        place_ancestors: [],
      },
    ];
    for (const trimPreset of ['quarto-8.5x11', 'small-9x7-landscape', 'trade-6x9'] as const) {
      const atlas = renderBookMigrationAtlasSvg(
        {
          ...rich,
          people: [atlasPerson],
          places: atlasPlaces,
          events: atlasEvents,
          edition: 'public',
        },
        [atlasPerson],
        config,
        { trimPreset }
      );
      expect(atlas.svg).toContain('<svg');
      expect(atlas.stopCount).toBeGreaterThanOrEqual(24);
    }

    // Exercise shortInitials (empty, single-word) and splitMedallionName (single long word, over-long 2-line wrap)
    const edgePedPeople: Person[] = [
      { ...rich.people[0]!, id: 'ep_1', full_name: '   ', given_name: '', surname: '' },
      { ...rich.people[0]!, id: 'ep_2', full_name: 'BartholomewMontgomeryRiverbend' },
      {
        ...rich.people[0]!,
        id: 'ep_3',
        full_name: 'AlexandrineBartholomewa MontgomeryRiverbendTownship',
      },
    ];
    const edgeSpread = renderBookPedigreeSpreadSvgs(
      { ...rich, people: edgePedPeople, kinship: [] },
      edgePedPeople
    );
    expect(edgeSpread.leftSvg).toContain('<svg');

    // Exercise deterministic PDF renderer index dotted-leader path and long chapter-opener overflow lines
    const detPdf = createDeterministicPdfRenderer();
    const compiledForPdf = compileArchivalBook({
      bundle: {
        ...rich,
        residence_spans: [],
        assertions: [],
        timeline_tracks: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: { edition: 'public', trimPreset: 'trade-6x9' },
    });
    const augmentedDoc = {
      ...compiledForPdf,
      pages: [
        ...compiledForPdf.pages,
        {
          pageNumber: compiledForPdf.pages.length + 1,
          kind: 'index' as const,
          sectionTitle: 'Index',
          heading: 'Index of Names & Places',
          subtitle: 'Alphabetical',
          lines: [
            'Jones, Sidney (1840–1912)   12, 18',
            'Garcia, Alex (1868–1940)   14',
            'Plain unindexed note line',
          ],
          footnotes: ['1. Archival index cross-reference note.'],
          htmlContent: '',
        },
        {
          pageNumber: compiledForPdf.pages.length + 2,
          kind: 'toc' as const,
          sectionTitle: 'Contents',
          heading: 'Table of Contents',
          subtitle: 'Chronological Directory',
          lines: Array.from({ length: 45 }, (_, idx) => `Chapter ${idx + 1}: Riverbend Era   ${idx * 8 + 5}`),
          footnotes: [],
          htmlContent: '',
        },
      ],
    };
    const renderedIdxPdf = await detPdf.renderInterior(augmentedDoc);
    expect(renderedIdxPdf.byteLength).toBeGreaterThan(200);
  });

  it('covers splitPlateTitleAndContext, formatUniquePlateMeta, formatEvidenceExplainedSource, and inline footnote edge cases', () => {
    // Short / undefined captions return immediately
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Brief archival portrait')).toEqual({
      title: 'Brief archival portrait',
      context: '',
    });

    // Colon separator split (including unbalanced parens skipped before a later valid separator)
    const colonSplit = splitPlateTitleAndContext(
      'Portrait of Samuel Lincoln (circa 1650): original silver-gelatin copy preserved in the Hingham municipal archive.',
      60
    );
    expect(colonSplit.title).toBe('Portrait of Samuel Lincoln (circa 1650)');
    expect(colonSplit.context).toContain('original silver-gelatin copy');

    // Unbalanced parens before first separator forces advancing to next separator
    const unbalancedColon = splitPlateTitleAndContext(
      'Archival plate (note: preliminary draft): full caption describing the homestead on Cedar Creek in 1884.',
      55
    );
    expect(unbalancedColon.title).toBe('Archival plate (note: preliminary draft)');
    expect(unbalancedColon.context).toContain('full caption');

    // Em-dash and semicolon splits
    const dashSplit = splitPlateTitleAndContext(
      'Homestead on Cedar Creek — photographed by Alexander Gardner during the autumn survey of 1864.',
      40
    );
    expect(dashSplit.title).toBe('Homestead on Cedar Creek');
    expect(dashSplit.context).toContain('photographed by');

    const semiSplit = splitPlateTitleAndContext(
      'County courthouse ledger page; transcribed from microfilm reel four in the state historical society.',
      45
    );
    expect(semiSplit.title).toBe('County courthouse ledger page');
    expect(semiSplit.context).toContain('transcribed from');

    // Sentence split skipping abbreviation ("St.") and unbalanced parens
    const sentenceSplit = splitPlateTitleAndContext(
      'Survey of St. Clair Parish registers. Detailed marginalia recorded by the county clerk in 1872.',
      50
    );
    expect(sentenceSplit.title).toBe('Survey of St. Clair Parish registers');
    expect(sentenceSplit.context).toContain('Detailed marginalia');

    // Sentence split where first match is too short (< minTitleChars) and second is past maxTitleChars
    const sentenceFallthrough = splitPlateTitleAndContext(
      'Short. A very long middle sentence without punctuation until well past the title limit, trailing context here.',
      40
    );
    expect(sentenceFallthrough.title.length).toBeLessThanOrEqual(40);
    expect(sentenceFallthrough.context.length).toBeGreaterThan(0);

    // Comma split (searching backwards from maxTitleChars, skipping unbalanced paren comma)
    const commaSplit = splitPlateTitleAndContext(
      'Homestead barn near Springfield, Sangamon County, Illinois, photographed after the spring thaw of 1889.',
      55
    );
    expect(commaSplit.title).toBe('Homestead barn near Springfield, Sangamon County');
    expect(commaSplit.context).toContain('Illinois');

    // Word-boundary fallback and no-space hard-cut fallback
    const wordFallback = splitPlateTitleAndContext(
      'Unpunctuated archival caption spanning many words without any clause separators anywhere in the line',
      35
    );
    expect(wordFallback.title.length).toBeLessThanOrEqual(35);
    expect(wordFallback.context.length).toBeGreaterThan(0);

    const noSpaceFallback = splitPlateTitleAndContext('A'.repeat(40), 20);
    expect(noSpaceFallback).toEqual({ title: 'A'.repeat(20), context: 'A'.repeat(20) });

    // formatUniquePlateMeta: Find a Grave studio echo trimmed when studio is in caption, kept otherwise
    expect(
      formatUniquePlateMeta(
        'Gravestone at Cedar Ridge Cemetery, 1892',
        '1892',
        'Find a Grave Memorial 12345, Cedar Ridge Studio, Springfield'
      )
    ).toBe('Find a Grave Memorial 12345');
    expect(
      formatUniquePlateMeta(
        'Portrait of Elder Alder',
        '1892',
        'Find a Grave Memorial 12345, Cedar Studio, Springfield'
      )
    ).toContain('Cedar Studio');

    // formatInlineProofCaption edge cases: empty, sentence inside parens, semicolon fallback, comma/space/hard truncation
    expect(formatInlineProofCaption('   ', 120)).toBe('');

    const parenSentence = formatInlineProofCaption(
      '1880 U.S. Census (enumeration district note. continued inside parens) Sangamon County; reel 4, sheet 12, line 9, National Archives Washington DC record group 29.',
      110
    );
    expect(parenSentence.endsWith('.')).toBe(true);

    const longUnpunctuated = formatInlineProofCaption(
      'County probate docket volume twelve entry forty-nine recording estate appraisal and distribution among surviving heirs of the Cedar Valley homestead tract',
      90
    );
    expect(longUnpunctuated.endsWith('…')).toBe(true);

    const hardTrunc = formatInlineProofCaption('X'.repeat(160), 80);
    expect(hardTrunc.endsWith('…')).toBe(true);

    // renderMarkdownBlocksWithProofs: footnote with |mediaId and empty sourceId
    const blocks = renderMarkdownBlocksWithProofs('Documented in parish register.[^src-1|med-1][^|med-2]', {
      resolveFootnote: (id) => (id === 'src-1' ? 3 : null),
    });
    expect(blocks.length).toBeGreaterThan(0);
    expect(
      blocks[0]?.proofRefs.some((r) => r.sourceId === 'src-1' && r.mediaId === 'med-1' && r.footnoteNum === 3)
    ).toBe(true);
  });

  it('renders tri-viewport migration atlas with Lower Michigan and Trans-Atlantic insets across portrait and compact landscape trims', () => {
    const miTowns: Array<[string, string, number, number, string]> = [
      ['pl-mi-1', 'Detroit, Michigan', 42.33, -83.05, '1835'],
      ['pl-mi-2', 'Ann Arbor, Michigan', 42.28, -83.74, '1842'],
      ['pl-mi-3', 'Lansing, Michigan', 42.73, -84.56, '1850'],
      ['pl-mi-4', 'Grand Rapids, Michigan', 42.96, -85.67, '1858'],
      ['pl-mi-5', 'Kalamazoo, Michigan', 42.29, -85.59, '1864'],
      ['pl-mi-6', 'Saginaw, Michigan', 43.42, -83.95, '1870'],
      ['pl-mi-7', 'Flint, Michigan', 43.01, -83.69, '1875'],
      ['pl-mi-8', 'Jackson, Michigan', 42.25, -84.4, '1880'],
      ['pl-mi-9', 'Bay City, Michigan', 43.59, -83.89, '1884'],
      ['pl-mi-10', 'Traverse City, Michigan', 44.76, -85.62, '1890'],
    ];
    const naTowns: Array<[string, string, number, number, string]> = [
      ['pl-na-1', 'Boston, Massachusetts', 42.36, -71.06, '1740'],
      ['pl-na-2', 'Albany, New York', 42.65, -73.76, '1795'],
      ['pl-na-3', 'Chicago, Illinois', 41.88, -87.63, '1895'],
    ];
    const euTowns: Array<[string, string, number, number, string]> = [
      ['pl-eu-1', 'Norwich, England', 52.63, 1.3, '1690'],
      ['pl-eu-2', 'Dublin, Ireland', 53.35, -6.26, '1710'],
      ['pl-eu-3', 'Rotterdam, Netherlands', 51.92, 4.48, '1720'],
      ['pl-eu-4', 'Bremen, Germany', 53.08, 8.8, '1725'],
      ['pl-eu-5', 'Glasgow, Scotland', 55.86, -4.25, '1730'],
      ['pl-eu-6', 'Antwerp, Belgium', 51.22, 4.4, '1732'],
      ['pl-eu-7', 'Hamburg, Germany', 53.55, 9.99, '1735'],
    ];

    const places = [
      ...[...miTowns, ...naTowns, ...euTowns].map(([id, name, lat, lng]) => ({
        id,
        slug: id,
        name,
        full_name: name,
        place_type: 'town' as const,
        parent_id: null,
        lat,
        lng,
      })),
      {
        id: 'pl-sub-cem',
        slug: 'pl-sub-cem',
        name: 'Oak Hill Cemetery, Detroit',
        full_name: 'Oak Hill Cemetery, Detroit, Michigan',
        place_type: 'cemetery',
        parent_id: null,
        lat: 42.34,
        lng: -83.04,
      },
      {
        id: 'pl-sub-ext',
        slug: 'pl-sub-ext',
        name: 'District Four Schoolhouse',
        full_name: 'District Four Schoolhouse, Lansing, Michigan',
        place_type: 'town',
        parent_id: null,
        lat: 42.74,
        lng: -84.55,
        extensions: { site_kind: 'school' },
      },
    ] as unknown as Place[];

    const traveler = {
      id: 'per-atlas-1',
      slug: 'per-atlas-1',
      full_name: 'Alder Pioneer',
      given_name: 'Alder',
      surname: 'Pioneer',
      alt_names: [],
      sex: 'M',
      is_living: false,
      birth_edtf: '1690',
      death_edtf: '1898',
      portrait_url: null,
      branch: 'alder',
      lineage_group: 'ancestor',
      summary: 'Synthetic atlas traveler.',
      event_count: 20,
      sources: [],
      primary_place_id: null,
    } as unknown as Person;

    const events = [...euTowns, ...naTowns, ...miTowns].map(([placeId, name, , , year], idx) => ({
      id: `evt-atlas-${idx + 1}`,
      slug: `evt-atlas-${idx + 1}`,
      title: `Resided in ${name}`,
      category: 'residence',
      edtf_date: year,
      year: Number(year),
      scope: 'personal' as const,
      place_id: placeId,
      participants: [{ person_id: traveler.id, role: 'principal' }],
      sources: [],
    }));
    events.push(
      {
        id: 'evt-atlas-cem',
        slug: 'evt-atlas-cem',
        title: 'Buried at Oak Hill Cemetery',
        category: 'burial',
        edtf_date: '1898',
        year: 1898,
        scope: 'personal' as const,
        place_id: 'pl-sub-cem',
        participants: [{ person_id: traveler.id, role: 'principal' }],
        sources: [],
      },
      {
        id: 'evt-atlas-school',
        slug: 'evt-atlas-school',
        title: 'Taught at District Four Schoolhouse',
        category: 'occupation',
        edtf_date: '1852',
        year: 1852,
        scope: 'personal' as const,
        place_id: 'pl-sub-ext',
        participants: [{ person_id: traveler.id, role: 'principal' }],
        sources: [],
      }
    );

    const archive: RedactedBookArchive = {
      ...makeRichArchive(),
      edition: 'public',
      people: [traveler],
      events: events as unknown as RedactedBookArchive['events'],
      places,
      kinship: [],
      sources: [],
      media: [],
      narratives: [],
      excludedLivingPeopleCount: 0,
    };

    const cfg = makeSiteConfig();
    for (const preset of ['trade-6x9', 'quarto-8.5x11', 'small-9x7-landscape'] as const) {
      const res = renderBookMigrationAtlasSvg(archive, [traveler], cfg, { trimPreset: preset });
      expect(res.svg).toContain('LOWER MICHIGAN DETAIL');
      expect(res.svg).toContain('TRANS-ATLANTIC ORIGINS');
      expect(res.stopCount).toBeGreaterThanOrEqual(15);
    }
  });

  it('covers compileArchivalBook ancestralContext variants, long lead paragraph splitting, and portrait-card proof exhibits', () => {
    const baseArchive = makeRichArchive();
    const config = makeSiteConfig();
    const portraitPng = new Uint8Array(24);
    portraitPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(portraitPng.buffer);
    dv.setUint32(16, 200); // width
    dv.setUint32(20, 320); // height -> portrait aspect ratio 0.625 -> portrait-card
    const portraitDataUri = `data:image/png;base64,${Buffer.from(portraitPng).toString('base64')}`;

    const longLead = [
      'Archival parish ledgers (recorded in Norfolk. Still inside parens) establish the family settlement in Cedar Valley.',
      'Additional notes [indexed in roll four. Still inside brackets] corroborate the 1637 crossing.',
      'The **first homestead deed. Still inside bold** and *county tax roll. Still inside italic* confirm multi-generational tenure.',
      'Across the ensuing decades, town proprietors surveyed meadow lots, recorded estate inventories, and attested probate bonds in the county court.',
      'Subsequent town meeting minutes preserve road petitions, school committee rosters, and church pew assignments across three generations of residents.',
      'Evidence from the land registry links the original grant directly to the nineteenth-century township boundaries documented in the state atlas.[^src-1|med-portrait][^src-2|med-portrait]',
    ].join(' ');

    const bundleWithPortrait = {
      meta: {
        build_mode: 'public' as const,
        generated_at: '2026-12-09T00:00:00Z',
        counts: {
          people: baseArchive.people.length,
          living_redacted: 0,
          events: baseArchive.events.length,
          residence_spans: 0,
          places: baseArchive.places.length,
          sources: baseArchive.sources.length,
        },
      },
      people: baseArchive.people,
      events: baseArchive.events,
      residence_spans: [],
      places: baseArchive.places,
      place_ancestors: {},
      kinship: baseArchive.kinship,
      sources: [
        ...baseArchive.sources,
        {
          id: 'src-2',
          title: 'Norfolk County Land Registry Folio 19',
          citation: 'Norfolk County Land Registry, Vol. 2, fol. 19–22 (1638).',
          repository: 'County Archives',
          confidence: 'high' as const,
        },
      ],
      media: [
        ...baseArchive.media,
        {
          id: 'med-portrait',
          file: portraitDataUri,
          caption: 'Original 1638 Norfolk Land Registry Folio documenting the Cedar Valley grant',
          date_edtf: '1638',
          provenance: 'County Archives, Folio 19-22, leaves 4-6',
          kind: 'document_scan',
          person_id: baseArchive.people[0]?.id,
          source_id: 'src-1',
        } as unknown as MediaItem,
      ],
      narratives: [
        {
          id: 'nar-long-lead',
          slug: 'nar-long-lead',
          subject_person_id: baseArchive.people[0]?.id ?? 'p-sam',
          title: 'Early Settlement',
          body_md: longLead,
          kind: 'biography' as const,
          person_ids: [baseArchive.people[0]?.id ?? 'p-sam'],
          place_ids: [],
          event_ids: [],
          source_ids: ['src-1', 'src-2'],
        },
      ],
    };

    // Exercise bundle.ancestralContext { fullPeople, fullKinship } on trade-6x9
    const compiledTrade = compileArchivalBook({
      bundle: {
        ...bundleWithPortrait,
        ancestralContext: {
          fullPeople: baseArchive.people,
          fullKinship: baseArchive.kinship,
        },
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: { trimPreset: 'trade-6x9', edition: 'public' },
    });
    expect(compiledTrade.interiorHtml).toContain('Norfolk Land Registry');

    type CompileOpts = NonNullable<Parameters<typeof compileArchivalBook>[0]['options']>;

    // Exercise opts.ancestralContext { people, kinship } on quarto-8.5x11
    const compiledQuarto = compileArchivalBook({
      bundle: bundleWithPortrait as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        trimPreset: 'quarto-8.5x11',
        edition: 'public',
        ancestralContext: {
          people: baseArchive.people,
          kinship: baseArchive.kinship,
        },
      } as CompileOpts,
    });
    expect(compiledQuarto.pages.length).toBeGreaterThan(0);

    // Exercise opts.ancestralContext { fullPeople, fullKinship } and opts.fullArchivePeople / fullArchiveKinship
    const compiledOptsFull = compileArchivalBook({
      bundle: bundleWithPortrait as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        trimPreset: 'quarto-8.5x11',
        edition: 'public',
        ancestralContext: {
          fullPeople: baseArchive.people,
          fullKinship: baseArchive.kinship,
        },
      } as CompileOpts,
    });
    expect(compiledOptsFull.pages.length).toBeGreaterThan(0);

    const compiledOptsLegacy = compileArchivalBook({
      bundle: bundleWithPortrait as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: config,
      options: {
        trimPreset: 'quarto-8.5x11',
        edition: 'public',
        fullArchivePeople: baseArchive.people,
        fullArchiveKinship: baseArchive.kinship,
      } as CompileOpts,
    });
    expect(compiledOptsLegacy.pages.length).toBeGreaterThan(0);
  });

  it('enforces origin and archive path allowlist in isRenderableImageUri and compileArchivalBook when mediaBaseUrl is set', () => {
    const origin = 'https://archive.example';

    // Offline (no mediaBaseUrl) still blocks protocol-relative, control chars, credentials, and unsafe schemes
    expect(isRenderableImageUri('//evil.example/a.png')).toBe(false);
    expect(isRenderableImageUri('/\\evil.example/a.png')).toBe(false);
    expect(isRenderableImageUri('javascript:alert(1).png')).toBe(false);
    expect(isRenderableImageUri('file:///etc/passwd.png')).toBe(false);
    expect(isRenderableImageUri('data:text/html,<svg></svg>')).toBe(false);
    expect(isRenderableImageUri('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"></svg>')).toBe(
      false
    );
    expect(isRenderableImageUri('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(false);
    expect(isRenderableImageUri('data:image/png,raw-non-base64')).toBe(false);
    expect(isRenderableImageUri('https://user:pass@archive.example/media/a.png')).toBe(false);
    expect(isRenderableImageUri('http://[::1')).toBe(false);
    expect(isRenderableImageUri('/media/bad\n.png')).toBe(false);

    // Server-side (mediaBaseUrl supplied) allows only safe raster base64 data URIs and same-origin archive media paths
    expect(isRenderableImageUri('data:image/png;base64,abc', origin)).toBe(true);
    expect(isRenderableImageUri('DATA:IMAGE/jpeg;base64,abc', origin)).toBe(true);
    expect(isRenderableImageUri('data:image/jpg;base64,abc', origin)).toBe(true);
    expect(isRenderableImageUri('data:image/webp;base64,abc', origin)).toBe(true);
    expect(isRenderableImageUri('data:image/gif;base64,abc', origin)).toBe(true);
    expect(
      isRenderableImageUri('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"></svg>', origin)
    ).toBe(false);
    expect(isRenderableImageUri('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', origin)).toBe(false);
    expect(isRenderableImageUri('data:image/png,raw-non-base64', origin)).toBe(false);
    expect(
      isRenderableImageUri(
        'https://archive.example/api/plugins/book-publishing/media/tok.sig/media/a.png',
        origin
      )
    ).toBe(true);
    expect(isRenderableImageUri('https://archive.example/media/a.png', origin)).toBe(true);
    expect(isRenderableImageUri('https://archive.example/sources/scan.png', origin)).toBe(true);

    // Rejects cross-origin, scheme mismatch, uppercase external, credentials, disallowed path, traversal, relative, and invalid base
    expect(isRenderableImageUri('http://canary.invalid/book-ssrf-probe.png', origin)).toBe(false);
    expect(isRenderableImageUri('HTTP://canary.invalid/book-ssrf-probe.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://other.example/media/a.png', origin)).toBe(false);
    expect(isRenderableImageUri('http://archive.example/media/a.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://archive.example@evil.example/media/a.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://user:pass@archive.example/media/a.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://archive.example/api/admin/export.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://archive.example/media/../secret.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://archive.example/media/%2e%2e/secret.png', origin)).toBe(false);
    expect(isRenderableImageUri('https://archive.example/media/%E0%A4%A.png', origin)).toBe(false);
    expect(isRenderableImageUri('/media/a.png', origin)).toBe(false);
    expect(isRenderableImageUri('portrait.png', origin)).toBe(false);
    expect(isRenderableImageUri('http://[::1', origin)).toBe(false);
    expect(isRenderableImageUri('https://archive.example/media/a.png', 'not-a-valid-url')).toBe(false);
    expect(isRenderableImageUri('https://archive.example/media/a.png', 'javascript:alert(1)')).toBe(false);

    // compileArchivalBook with mediaBaseUrl strips external URLs from media.file and person.portrait_url
    const rich = makeRichArchive();
    const compiled = compileArchivalBook({
      bundle: {
        ...rich,
        people: rich.people.map((p, idx) =>
          idx === 0 ? { ...p, portrait_url: 'http://canary.invalid/portrait-ssrf.png' } : p
        ),
        media: [
          ...rich.media,
          {
            id: 'med_ext_ssrf',
            kind: 'portrait',
            person_id: rich.people[0]!.id,
            file: 'https://canary.invalid/media-ssrf.png',
            caption: 'External SSRF canary',
          },
        ],
        residence_spans: [],
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig: makeSiteConfig(),
      options: {
        edition: 'public',
        mediaBaseUrl: origin,
      },
    });
    expect(compiled.interiorHtml).not.toContain('canary.invalid');
    expect(compiled.coverHtml).not.toContain('canary.invalid');
  });

  it('splits plate titles and contexts across clause separators, balanced parens, space fallbacks, and hard slices', () => {
    // Undefined / short captions return empty context
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short Archival Plate', 92)).toEqual({
      title: 'Short Archival Plate',
      context: '',
    });

    // Colon separator (skips unbalanced parens before splitting on balanced colon)
    const colonSplit = splitPlateTitleAndContext(
      '1880 Census Record (District 4: Note): Household of Sidney Alder in Kent County, Michigan',
      50
    );
    expect(colonSplit.title).toContain('1880 Census Record');
    expect(colonSplit.context).toContain('Household of Sidney Alder');

    // Em-dash and en-dash separators
    const emDashSplit = splitPlateTitleAndContext(
      'Township Plat Map of Kent County — Surveyed for the County Land Office in Autumn 1876',
      45
    );
    expect(emDashSplit.title).toBe('Township Plat Map of Kent County');
    expect(emDashSplit.context).toContain('Surveyed for the County Land Office');

    const enDashSplit = splitPlateTitleAndContext(
      'County Probate Ledger Folio Fourteen – Recorded Estate Inventory of Sidney Alder',
      45
    );
    expect(enDashSplit.title).toBe('County Probate Ledger Folio Fourteen');
    expect(enDashSplit.context).toContain('Recorded Estate Inventory');

    // Semicolon separator
    const semiSplit = splitPlateTitleAndContext(
      'Federal Agricultural Schedule of 1870; enumerating forty improved acres in Kent County',
      45
    );
    expect(semiSplit.title).toBe('Federal Agricultural Schedule of 1870');
    expect(semiSplit.context).toContain('enumerating forty improved acres');

    // Sentence separator (skips match < minTitleChars, skips unbalanced parens, breaks at > maxTitleChars)
    const sentenceSplit = splitPlateTitleAndContext(
      'Short. Parish Marriage Register of Sidney Alder. Additional provenance notes recorded in the county archive.',
      55
    );
    expect(sentenceSplit.title).toContain('Parish Marriage Register of Sidney Alder');
    expect(sentenceSplit.context).toContain('Additional provenance notes');

    // Sentence separator with unbalanced parens skipped -> falls through to comma split
    const parenSentenceToComma = splitPlateTitleAndContext(
      'County Register (Entry One. Unclosed Clause), Recorded in Kent County, Michigan, United States of America',
      60
    );
    expect(parenSentenceToComma.context.length).toBeGreaterThan(0);

    // Comma separator (skips unbalanced parens, finds valid comma)
    const commaSplit = splitPlateTitleAndContext(
      'Homestead Patent Deed of Sidney Alder, Kent County Township Eight Range Eleven West Michigan',
      48
    );
    expect(commaSplit.title).toBe('Homestead Patent Deed of Sidney Alder');
    expect(commaSplit.context).toContain('Kent County Township Eight');

    // Space fallback with trailing punctuation stripped
    const spaceFallback = splitPlateTitleAndContext(
      'ArchivalSurveyMapOfTownshipEightRangeElevenWest- AdditionalSurveyNotesWithoutClausePunctuation',
      49
    );
    expect(spaceFallback.title).toBe('ArchivalSurveyMapOfTownshipEightRangeElevenWest');
    expect(spaceFallback.context).toContain('AdditionalSurveyNotesWithoutClausePunctuation');

    // Hard slice fallback when there are no spaces before maxTitleChars
    const hardSlice = splitPlateTitleAndContext(
      'UnbrokenArchivalIdentifierTokenWithoutAnySpacesOrPunctuationAtAll1234567890',
      30
    );
    expect(hardSlice.title.length).toBe(30);
    expect(hardSlice.context.length).toBeGreaterThan(0);
  });

  it('formats inline proof captions across empty, sentence, semicolon, short-ceiling, comma, space, and hard-cut paths', () => {
    // Empty / boilerplate-only caption
    expect(formatInlineProofCaption('Stitched header from two scans.')).toBe('');

    // Sentence boundary inside parentheses is skipped; later balanced sentence boundary >= 55 is chosen
    const parenSentence = formatInlineProofCaption(
      '1880 Federal Census (Sheet 4. Note on original margin) of Kent County, Michigan for Sidney Alder. Secondary provenance note extending well past the maximum character limit for inline print captions.',
      115
    );
    expect(parenSentence).toMatch(/Sidney Alder\.$/);

    // Semicolon fallback when no sentence boundary >= 55 exists
    const semiFallback = formatInlineProofCaption(
      '1880 Federal Census of Kent County Michigan enumerating Sidney Alder and household; additional margin notes without sentence breaks continuing far past the caption limit',
      110
    );
    expect(semiFallback).toMatch(/household\.$/);

    // Cleaned length <= max(maxChars, 130) returns full caption without ellipsis
    const shortCeiling = formatInlineProofCaption(
      'Kent County Michigan land patent deed for Sidney Alder recorded in Liber Fourteen Folio Two Hundred Ten',
      60
    );
    expect(shortCeiling.endsWith('.')).toBe(true);
    expect(shortCeiling.endsWith('…')).toBe(false);

    // Comma truncation path (>= 55% of limit)
    const commaCut = formatInlineProofCaption(
      'Kent County Michigan land patent deed for Sidney Alder recorded in Liber Fourteen Folio Two Hundred Ten, signed by the county clerk and attested by two witnesses in grand rapids',
      140
    );
    expect(commaCut.endsWith('…')).toBe(true);

    // Space truncation path (no comma in last 45%)
    const spaceCut = formatInlineProofCaption(
      'Kent County Michigan land patent deed for Sidney Alder recorded in Liber Fourteen Folio Two Hundred Ten signed by the county clerk and attested by two witnesses in Michigan',
      140
    );
    expect(spaceCut.endsWith('…')).toBe(true);

    // Hard truncation path (no spaces at all)
    const hardCut = formatInlineProofCaption('A'.repeat(180), 140);
    expect(hardCut.endsWith('…')).toBe(true);
    expect(hardCut.length).toBe(140);
  });

  it('renders Migration Atlas SVG across portrait, trade, compact-landscape, and dense/non-dense Michigan + European insets', () => {
    const miTowns: Array<{ id: string; name: string; lat: number; lng: number }> = [
      { id: 'pl_mi_1', name: 'Grand Rapids, Michigan', lat: 42.96, lng: -85.66 },
      { id: 'pl_mi_2', name: 'Holland, Michigan', lat: 42.79, lng: -86.11 },
      { id: 'pl_mi_3', name: 'Zeeland, Michigan', lat: 42.81, lng: -86.02 },
      { id: 'pl_mi_4', name: 'Hudsonville, Michigan', lat: 42.87, lng: -85.86 },
      { id: 'pl_mi_5', name: 'Muskegon, Michigan', lat: 43.23, lng: -86.25 },
      { id: 'pl_mi_6', name: 'Kalamazoo, Michigan', lat: 42.29, lng: -85.59 },
      { id: 'pl_mi_7', name: 'Lansing, Michigan', lat: 42.73, lng: -84.55 },
      { id: 'pl_mi_8', name: 'Detroit, Michigan', lat: 42.33, lng: -83.05 },
      { id: 'pl_mi_9', name: 'Saginaw, Michigan', lat: 43.42, lng: -83.95 },
      { id: 'pl_mi_10', name: 'Traverse City, Michigan', lat: 44.76, lng: -85.62 },
      { id: 'pl_mi_11', name: 'Ann Arbor, Michigan', lat: 42.28, lng: -83.74 },
    ];
    const otherUs: Array<{ id: string; name: string; lat: number; lng: number }> = [
      { id: 'pl_us_ny', name: 'New York, New York', lat: 40.71, lng: -74.01 },
      { id: 'pl_us_il', name: 'Chicago, Illinois', lat: 41.88, lng: -87.63 },
      { id: 'pl_us_co', name: 'Denver, Colorado', lat: 39.74, lng: -104.99 },
    ];
    const euro: Array<{ id: string; name: string; lat: number; lng: number }> = [
      { id: 'pl_eu_1', name: 'Amsterdam, Netherlands', lat: 52.37, lng: 4.9 },
      { id: 'pl_eu_2', name: 'Bremen, Germany', lat: 53.08, lng: 8.8 },
    ];

    const makePlace = (
      p: { id: string; name: string; lat: number; lng: number },
      extra?: Partial<Place>
    ): Place =>
      ({
        id: p.id,
        slug: p.id,
        name: p.name.split(',')[0]!,
        full_name: p.name,
        place_type: 'city',
        lat: p.lat,
        lng: p.lng,
        ...extra,
      }) as Place;

    const buildArchive = (miCount: number, includeEuro: boolean): RedactedBookArchive => {
      const places: Place[] = [
        ...miTowns.slice(0, miCount).map((p) => makePlace(p)),
        ...otherUs.map((p) => makePlace(p)),
        ...(includeEuro ? euro.map((p) => makePlace(p)) : []),
        makePlace(
          { id: 'pl_cem', name: 'Oak Hill Cemetery, Michigan', lat: 42.95, lng: -85.65 },
          { place_type: 'cemetery' as unknown as Place['place_type'] }
        ),
        makePlace(
          { id: 'pl_ext', name: 'First Parish, Michigan', lat: 42.97, lng: -85.67 },
          { extensions: { site_kind: 'church' } }
        ),
      ];
      const people: Person[] = [
        {
          id: 'p_mig_1',
          slug: 'sidney-alder',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1840',
          death_edtf: '1918',
          birth_year: 1840,
          death_year: 1918,
          portrait_url: null,
        } as unknown as Person,
        {
          id: 'p_mig_2',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1845',
          death_edtf: '1922',
          birth_year: 1845,
          death_year: 1922,
          portrait_url: null,
        } as unknown as Person,
      ];
      const chain = [
        ...(includeEuro ? euro : []),
        ...otherUs,
        ...miTowns.slice(0, miCount),
        { id: 'pl_cem', name: 'Oak Hill Cemetery, Michigan', lat: 42.95, lng: -85.65 },
        { id: 'pl_ext', name: 'First Parish, Michigan', lat: 42.97, lng: -85.67 },
      ];
      const events = chain.flatMap((pl, idx) => [
        {
          id: `ev_m1_${idx}`,
          category: 'residence',
          title: `Stay at ${pl.name}`,
          edtf_date: String(1845 + idx * 3),
          year: 1845 + idx * 3,
          scope: 'personal',
          confidence: 'high',
          place_id: pl.id,
          participants: [{ person_id: 'p_mig_1', role: 'primary' }],
        },
        // Second person repeats intra-Michigan legs to cover existing arc count increment
        ...(idx >= (includeEuro ? 2 : 0) + otherUs.length
          ? [
              {
                id: `ev_m2_${idx}`,
                category: 'residence',
                title: `Clara at ${pl.name}`,
                edtf_date: String(1848 + idx * 3),
                year: 1848 + idx * 3,
                scope: 'personal',
                confidence: 'high',
                place_id: pl.id,
                participants: [{ person_id: 'p_mig_2', role: 'primary' }],
              },
            ]
          : []),
      ]);
      return {
        edition: 'public',
        people,
        places,
        events,
        sources: [],
        media: [],
        narratives: [],
        kinship: [],
        excludedLivingPeopleCount: 0,
        excludedLivingMediaCount: 0,
        reviewFlags: [],
      } as unknown as RedactedBookArchive;
    };

    const siteConfig = {
      site: { title: 'Alder Chronicle', familyName: 'Alder' },
      branches: [{ id: 'alder', label: 'Alder', surnames: ['Alder'], lineageGroups: ['direct'] }],
      lineageSections: [],
    } as unknown as KinloomSiteConfig;

    // Dense Michigan (11 hubs) + Europe across all 4 trim profiles
    const denseArchive = buildArchive(11, true);
    for (const trimPreset of [
      'trade-6x9',
      'small-9x7-landscape',
      'quarto-8.5x11',
      'us-letter-landscape',
    ] as const) {
      const res = renderBookMigrationAtlasSvg(denseArchive, denseArchive.people, siteConfig, { trimPreset });
      expect(res.svg).toContain('<svg');
      expect(res.svg).toContain('LOWER MICHIGAN');
    }

    // Non-dense Michigan (6 hubs) without Europe across portrait and landscape
    const nonDenseNoEuro = buildArchive(6, false);
    for (const trimPreset of ['trade-6x9', 'small-9x7-landscape', 'us-letter-landscape'] as const) {
      const res = renderBookMigrationAtlasSvg(nonDenseNoEuro, nonDenseNoEuro.people, siteConfig, {
        trimPreset,
      });
      expect(res.svg).toContain('<svg');
      expect(res.svg).toContain('LOWER MICHIGAN');
    }
  });
});

import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrCitationRef,
  type BookIrEventItem,
  type BookIrGazetteerEntry,
  type BookIrIndexTarget,
  type BookIrInlineExhibit,
  type BookIrKinLink,
  type BookIrLivingRelativeEntry,
  type BookIrNarrativeBlock,
  type BookIrPersonDossier,
  type BookIrVolume,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  analyzeRenderedPdfLayout,
  type BboxWord,
  computeBalancedContinuationBreaks,
  computeContinuationTailAdjustments,
  computeTightenedOpenerBudgetScales,
  extractSpilledOpenerColumns,
  extractSpilledOpenerPersonIds,
  formatLayoutScorecardMarkdown,
  parsePdftotextBboxLayout,
  parseTypstLayoutProbes,
} from './layoutLinter.js';
import {
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  escapeTypst,
  escapeTypstString,
  parseTypstPageMapEntries,
  resolvePedigreeSvgTokens,
  resolveTrimLayout,
  splitParagraphBlockForBudget,
} from './typstEmitter.js';

const ALWAYS_RESOLVE_MEDIA = (file: string): string => file;

function makeKin(
  overrides: Partial<BookIrKinLink> & { personId: string; displayName: string }
): BookIrKinLink {
  return {
    inScope: true,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<BookIrEventItem> & { id: string }): BookIrEventItem {
  return {
    kind: 'residence',
    dateLabel: '1880',
    sortYear: 1880,
    citationIndices: [1],
    confidenceTier: 'confirmed',
    confidenceLabel: 'Confirmed',
    ...overrides,
  };
}

function makeDossier(
  overrides: Partial<BookIrPersonDossier> & { id: string; displayName: string }
): BookIrPersonDossier {
  return {
    sortName: overrides.displayName,
    lifespan: '1840–1910',
    birthYear: 1840,
    deathYear: 1910,
    parentNames: [],
    spouseNames: [],
    childNames: [],
    biographyParagraphs: [],
    events: [],
    media: [],
    citationIndices: [],
    estimatedLines: 12,
    ...overrides,
  };
}

function makeVolume(overrides: Partial<BookIrVolume> = {}): BookIrVolume {
  return {
    volumeNumber: 1,
    totalVolumes: 1,
    volumeTitle: 'Jones Family Chronicle',
    yearSpan: '1820–1920',
    personRangeLabel: 'Nos. 1–4',
    chapters: [],
    photoPlates: [],
    estimatedPages: 120,
    personCount: 4,
    ...overrides,
  };
}

function makeIr(overrides: Partial<BookIntermediateRepresentation> = {}): BookIntermediateRepresentation {
  const defaultVolume = overrides.volumes?.[0] ?? makeVolume();
  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash: 'deadbeef1234',
    title: 'Jones Family Chronicle',
    subtitle: 'Archival Lineage and Documentary Evidence',
    familyName: 'Jones',
    edition: 'public',
    generatedAt: '2026-12-20T00:00:00.000Z',
    privacyNotice: 'Public Archival Edition. Living individuals are omitted from this public record.',
    stats: {
      includedPeople: 4,
      excludedLivingPeople: 1,
      includedEvents: 6,
      includedPlaces: 2,
      includedSources: 2,
      includedMedia: 3,
      excludedLivingMedia: 0,
    },
    volumes: [defaultVolume],
    gazetteer: [],
    endnotes: [],
    ...overrides,
  };
}

function makeWord(xMin: number, yMin: number, xMax: number, yMax: number, text: string): BboxWord {
  return { xMin, yMin, xMax, yMax, text };
}

function makeBboxLineXml(
  xMin: number,
  yMin: number,
  xMax: number,
  yMax: number,
  words: readonly BboxWord[]
): string {
  const wordXml = words
    .map(
      (w) =>
        `<word xMin="${w.xMin.toFixed(2)}" yMin="${w.yMin.toFixed(2)}" xMax="${w.xMax.toFixed(2)}" yMax="${w.yMax.toFixed(2)}">${w.text}</word>`
    )
    .join('');
  return `<line xMin="${xMin.toFixed(2)}" yMin="${yMin.toFixed(2)}" xMax="${xMax.toFixed(2)}" yMax="${yMax.toFixed(2)}">${wordXml}</line>`;
}

function makeSimpleLineXml(xMin: number, yMin: number, xMax: number, yMax: number, text: string): string {
  const tokens = text.split(/\s+/).filter(Boolean);
  const step = tokens.length > 0 ? (xMax - xMin) / tokens.length : 0;
  const words = tokens.map((tok, idx) =>
    makeWord(xMin + idx * step, yMin, xMin + (idx + 1) * step - 1, yMax, tok)
  );
  return makeBboxLineXml(xMin, yMin, xMax, yMax, words);
}

function makePageXml(widthPt: number, heightPt: number, lines: readonly string[]): string {
  return `<page width="${widthPt.toFixed(2)}" height="${heightPt.toFixed(2)}">${lines.join('')}</page>`;
}

function wrapBboxDoc(pages: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><doc>${pages.join('')}</doc>`;
}

function makeProbe(
  kind: string,
  physPage: number,
  xPt: number,
  yPt: number,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    physPage,
    bodyPage: physPage,
    xPt,
    yPt,
    val: { kind, ...extra },
  };
}

function makeRichLongParagraph(seed: string, sentenceCount = 16): BookIrNarrativeBlock {
  const sentences: string[] = [];
  for (let i = 0; i < sentenceCount; i += 1) {
    sentences.push(
      `${seed} sentence number ${i + 1} records Sidney Jones residing near Springfield with Dr. Taylor Brown and Alex Garcia during the autumn term.`
    );
  }
  const plainText = sentences.join(' ');
  return {
    kind: 'paragraph',
    plainText,
    runs: [{ kind: 'text', text: plainText }],
    dropCap: true,
  };
}

describe('typstEmitter helper branches', () => {
  it('parses typst page maps with Roman/Arabic chart folios and first-seen person pages', () => {
    expect(parseTypstPageMapEntries('not-an-array')).toEqual({ chartFolios: {}, personPages: {} });

    const parsed = parseTypstPageMapEntries([
      null,
      42,
      { val: { kind: 'chart', code: 'C-0' }, bodyPage: 0, numbering: 'i' },
      { val: { kind: 'chart', code: 'C-1' }, bodyPage: 7, numbering: 'i' },
      { val: { kind: 'chart', code: 'C-2' }, bodyPage: 12, numbering: '1' },
      { val: { kind: 'person', id: 'per-sidney' }, bodyPage: 5 },
      { val: { kind: 'person', id: 'per-sidney' }, bodyPage: 9 },
      { val: { kind: 'other', id: 'ignored' }, bodyPage: 3 },
    ]);

    expect(parsed.chartFolios).toEqual({ 'C-1': 'vii', 'C-2': '12' });
    expect(parsed.personPages).toEqual({ 'per-sidney': 5 });
  });

  it('resolves pedigree SVG tokens across ranges, single folios, unresolved stubs, and empty parens', () => {
    const svg = [
      'A ({{CHART_PG:C1}}–{{CHART_PG:C2}})',
      'B ({{CHART_PG:C1}}–{{CHART_PG:C1}})',
      'C ({{CHART_PG:C3}}–{{CHART_PG:C3}})',
      'D ({{CHART_PG:C1}})',
      'E ({{CHART_PG:C3}})',
      'F ({{CHART_PG:MISSING}})',
      'G ({{CHART_PG:UNCLOSED',
    ].join(' ');

    const out = resolvePedigreeSvgTokens(svg, { C1: 'vi', C2: 'viii', C3: 'ix' }, { 'per-alex': 14 }, 'ix');
    expect(out).toContain('A (pp.\u00A0vi–viii)');
    expect(out).toContain('B (p.\u00A0vi)');
    expect(out).toContain('C ');
    expect(out).not.toContain('C (p.\u00A0ix)');
    expect(out).toContain('D (p.\u00A0vi)');
    expect(out).not.toContain('()');
    expect(out).toContain('{{CHART_PG:UNCLOSED');

    const personAndMalformed = [
      'P ({{PG:per-alex}})',
      'Q ({{PG:absent}})',
      'R {{OTHER}}',
      'S {{CHART_PG:X}',
      'T {{PG:Y}',
      'U ({{PG:per-unclosed',
    ].join(' ');
    const out2 = resolvePedigreeSvgTokens(personAndMalformed, {}, { 'per-alex': 14 });
    expect(out2).toContain('P (p.\u00A014)');
    expect(out2).toContain('Q R {{OTHER}}');
    expect(out2).toContain('S {{CHART_PG:X}');
    expect(out2).toContain('T {{PG:Y}');
    expect(out2).toContain('U ({{PG:per-unclosed');

    const unclosedRange = 'Range ({{CHART_PG:C1}}–{{CHART_PG:C2';
    expect(resolvePedigreeSvgTokens(unclosedRange, { C1: 'iv' })).toBe('Range (p.\u00A0iv–{{CHART_PG:C2');
  });

  it('escapes Typst markup and string literals across special characters and guards', () => {
    expect(escapeTypst(null)).toBe('');
    expect(escapeTypstString(undefined)).toBe('');
    expect(escapeTypst('A™ B® \\/#$@<>*_`[]~= 1844. Vol. 2 12-A 1840–1850 — note')).toContain('1844\\.');
    expect(escapeTypst('+ item\n- other')).toBe('\\+ item\n\\- other');
    expect(escapeTypst('RG 15')).toBe('RG\u00A015');
    expect(escapeTypstString('Line "one"\r\nLine\\two™®')).toBe('Line \\"one\\"  Line\\\\two');
  });

  it('splits oversized paragraphs safely while respecting abbreviations, citations, and fallbacks', () => {
    const heading: BookIrNarrativeBlock = {
      kind: 'heading',
      plainText: 'Early Years',
      runs: [{ kind: 'text', text: 'Early Years' }],
    };
    expect(splitParagraphBlockForBudget(heading, 200)).toBeNull();
    expect(splitParagraphBlockForBudget(makeRichLongParagraph('Short', 1), 80)).toBeNull();
    expect(splitParagraphBlockForBudget(makeRichLongParagraph('Short', 1), 500)).toBeNull();

    const emptyRuns: BookIrNarrativeBlock = {
      kind: 'paragraph',
      plainText: 'x'.repeat(200),
      runs: [],
    };
    expect(splitParagraphBlockForBudget(emptyRuns, 150)).toBeNull();

    // Sentence boundary immediately before cite run glues cite to headRuns
    const citedPara: BookIrNarrativeBlock = {
      kind: 'paragraph',
      plainText:
        'Sidney Jones arrived in Springfield alongside Dr. Taylor Brown during the autumn of 1852. He bought farmland along the Sangamon River.',
      runs: [
        {
          kind: 'text',
          text: 'Sidney Jones arrived in Springfield alongside Dr. Taylor Brown during the autumn of 1852.',
        },
        { kind: 'cite', citationIndices: [1, 2] },
        {
          kind: 'text',
          text: ' He bought farmland along the Sangamon River and later worked with Alex Garcia on town surveys.',
        },
      ],
    };
    const splitCited = splitParagraphBlockForBudget(citedPara, 140);
    expect(splitCited).not.toBeNull();
    expect(splitCited?.[0].runs.some((r) => r.kind === 'cite')).toBe(true);
    expect(splitCited?.[1].runs[0]?.kind).toBe('text');
    expect(splitCited?.[1].plainText).toContain('He bought farmland');

    // Word-boundary fallback when there are no sentence breaks
    const runOn: BookIrNarrativeBlock = {
      kind: 'paragraph',
      plainText: 'word '.repeat(50).trim(),
      runs: [{ kind: 'text', text: 'word '.repeat(50).trim() }],
    };
    const splitWord = splitParagraphBlockForBudget(runOn, 130);
    expect(splitWord).not.toBeNull();
    expect(splitWord?.[0].plainText.length).toBeGreaterThanOrEqual(40);
    expect(splitWord?.[1].plainText.length).toBeGreaterThanOrEqual(40);
  });

  it('resolves volume display titles across single, continuation, prefixed, and dashed titles', () => {
    const baseIr = makeIr({ title: 'Jones Family Chronicle', editionYear: '2026' });

    const single = emitTypstCoverFromIr(
      baseIr,
      makeVolume({ volumeNumber: 1, totalVolumes: 1, volumeTitle: 'Jones Family Chronicle' }),
      { trimPreset: 'trade-6x9', actualPageCount: 30 }
    );
    expect(single).not.toContain('Volume I of I');

    const contVol = emitTypstCoverFromIr(
      baseIr,
      makeVolume({
        volumeNumber: 2,
        totalVolumes: 2,
        isContinuationVolume: true,
        volumeTitle: 'Jones Family Chronicle',
      }),
      { trimPreset: 'a4-landscape', actualPageCount: 220 }
    );
    expect(contVol).toContain('Volume II (2026 Continuation)');
    expect(contVol).toContain('rotate(90deg');

    const prefixed = emitTypstCoverFromIr(
      makeIr({ title: 'Jones Archive' }),
      makeVolume({
        volumeNumber: 2,
        totalVolumes: 3,
        volumeTitle: 'Volume II of III — Prairie Branches',
      }),
      { trimPreset: 'us-letter-landscape', actualPageCount: 160 }
    );
    expect(prefixed).toContain('Volume II of III · Prairie Branches');

    const dashed = emitTypstCoverFromIr(
      makeIr({ title: 'Alt Base' }),
      makeVolume({
        volumeNumber: 2,
        totalVolumes: 3,
        volumeTitle: 'Jones Heritage — Volume II (1880–1940)',
      }),
      { trimPreset: 'quarto-8.5x11', actualPageCount: 140 }
    );
    expect(dashed).toContain('Volume II (1880–1940)');

    const noSep = emitTypstCoverFromIr(
      makeIr({
        title: 'Alt Base',
        digitalArchive: {
          url: 'https://archive.example.com',
          displayUrl: 'archive.example.com',
          accessScope: 'private-origin',
        },
      }),
      makeVolume({
        volumeNumber: 1,
        totalVolumes: 2,
        volumeTitle: 'Standalone Jones Monograph Without Separator',
      }),
      { trimPreset: 'small-9x7-landscape', actualPageCount: 180 }
    );
    expect(noSep).toContain('Volume I of II');
    expect(noSep).toContain('Sign-in required for private family access');
  });
});

describe('emitTypstVolumeFromIr high-density branch coverage', () => {
  it('emits rich front matter, quick finder, preface, overview, pedigree, and cover QR options', () => {
    const p1 = makeDossier({
      id: 'per-sidney',
      registerNumber: '1',
      displayName: 'Sidney Jones',
      generationRoman: 'I',
    });
    const p2 = makeDossier({
      id: 'per-alex',
      registerNumber: '2',
      displayName: 'Alex Garcia',
      generationRoman: 'II',
    });
    const vol1 = makeVolume({
      volumeNumber: 1,
      totalVolumes: 2,
      volumeTitle: 'Jones Family Chronicle — Volume I',
      chapters: [
        {
          id: 'ch-1',
          number: 1,
          romanNumeral: 'I',
          title: 'Founders of Springfield (1840–1880)',
          subtitle: 'Early settlements and civic records',
          people: [p1],
        },
      ],
      frontispiece: {
        mediaId: 'med-fp',
        file: '/media/fp.jpg',
        caption: 'Sidney Jones portrait.',
        metaParts: ['c. 1875', 'Springfield'],
        linkedPersonId: 'per-alex',
        maxWidthIn: 3.1,
        cropInsets: { top: 0.02, right: 0.01, bottom: 0.03, left: 0.01 },
      },
      quickFinder: {
        heading: 'Modern Family Quick Finder',
        subtitle: 'Navigate immediate relatives',
        focalCoupleLabel: 'Sidney Jones & Taylor Brown',
        focalPersonId: 'per-sidney',
        groups: [
          {
            heading: 'Core Relatives',
            entries: [
              {
                personId: 'per-sidney',
                displayName: 'Sidney Jones',
                relationLabel: 'Focal',
                lifespan: '1840–1910',
                registerNumber: '1',
                volumeNumber: 1,
              },
              {
                personId: 'per-alex',
                displayName: 'Alex Garcia',
                relationLabel: 'Child',
                registerNumber: '2',
                volumeNumber: 2,
              },
              {
                personId: 'per-morgan',
                displayName: 'Morgan Lee',
                relationLabel: 'Spouse',
                registerNumber: 'under 1',
                volumeNumber: 1,
              },
              {
                personId: 'per-zhang',
                displayName: 'Zhang Wei',
                relationLabel: 'Cousin',
                registerNumber: '3',
                volumeNumber: 1,
              },
            ],
          },
          {
            heading: 'Short Group',
            entries: [
              {
                personId: 'per-taylor',
                displayName: 'Taylor Brown',
                relationLabel: 'Sibling',
                registerNumber: '4',
                volumeNumber: 1,
              },
            ],
          },
        ],
      },
      timelineSvgByTrim: {
        'us-letter-landscape': '<svg viewBox="0 0 100 20"><rect width="100" height="20"/></svg>',
      },
      pedigreePlatesByTrim: {
        'us-letter-landscape': [
          {
            plateId: 'ped-1',
            heading: 'Ancestor Pedigree Chart I',
            subtitle: 'Generations I–IV',
            chartCodes: ['C1'],
            svg: '<svg><text>{{CHART_PG:C2}} {{PG:per-sidney}}</text></svg>',
          },
          {
            plateId: 'ped-2',
            heading: 'Ancestor Pedigree Chart II',
            subtitle: 'Generations IV–VII',
            chartCodes: ['C2'],
            svg: '<svg><text>{{CHART_PG:C1}}</text></svg>',
          },
        ],
      },
      photoPlates: [
        {
          id: 'pl-1',
          file: '/media/plate1.jpg',
          title: 'Historic Mill',
          caption: 'Evening Star clipping',
          dateLabel: '1888',
          provenance: 'Public domain',
          personIds: ['per-sidney'],
        },
      ],
    });
    const vol2 = makeVolume({
      volumeNumber: 2,
      totalVolumes: 2,
      volumeTitle: 'Jones Family Chronicle — Volume II',
      chapters: [
        {
          id: 'ch-2',
          number: 2,
          romanNumeral: 'II',
          title: 'Next Generation',
          people: [p2],
        },
      ],
    });

    const ir = makeIr({
      dedication: 'For future stewards of the Jones Family Archive.',
      editionLabel: 'Private Family Edition (living redacted)',
      digitalArchive: {
        url: 'https://archive.example.com',
        displayUrl: 'archive.example.com',
        accessScope: 'private-origin',
      },
      preface: {
        heading: 'Archival Preface',
        subtitle: 'Methodology and scope',
        openingParagraph: 'This volume preserves documentary records of the Jones family.',
        privacyParagraph: 'Living individuals follow strict privacy filtering.',
        conventionsBody: 'Dates use c. 1880 and are linked to numbered back-of-book endnotes.',
        gpsBody: 'Evidence follows the Genealogical Proof Standard.',
        inventoryRows: [{ category: 'People', count: 2 }],
        confidenceTiers: [
          { tier: 'confirmed', label: 'Confirmed', description: 'Supported by direct records.' },
          { tier: 'inferred', label: 'Inferred', description: 'Supported by indirect records.' },
          { tier: 'possible', label: 'Possible', description: 'Tentative link.' },
        ],
      },
      overview: {
        heading: 'Family Overview',
        subtitle: 'Overview subtitle',
        timelineSvgByTrim: { 'us-letter-landscape': '<svg viewBox="0 0 100 20"/>' },
        milestonesByTrim: {
          'us-letter-landscape': [
            { id: 'm1', year: '1840', body: 'Birth of Sidney Jones', placeLabel: 'Springfield' },
            { id: 'm2', year: '1880', body: 'Census enumeration' },
          ],
        },
      },
      volumes: [vol1, vol2],
      endnotes: [
        {
          index: 1,
          sourceId: 'src-1',
          title: '1880 Census',
          formattedText: '1880 U.S. Census, Springfield.',
          formattedHtml: '1880 <em>U.S. Census</em>, Springfield.',
        },
      ],
    });

    const typst = emitTypstVolumeFromIr(ir, vol1, {
      trimPreset: 'us-letter-landscape',
      resolveMediaPath: ALWAYS_RESOLVE_MEDIA,
      resolvedChartFolios: { C1: 'viii', C2: 'ix' },
      resolvedPersonPages: { 'per-sidney': 2 },
      padLedgerPages: 2,
      imageDimensionsByFile: { '/media/fp.jpg': { widthPx: 800, heightPx: 1000 } },
    });

    expect(typst).toContain('see Vol.\u00A0II,\u00A02');
    expect(typst).toContain('sign-in required for private family archive access');
    expect(typst).toContain('For future stewards');
    expect(typst).toContain('Numbered endnotes for all volumes appear in the Endnotes section');
    expect(typst).toContain('Modern Family Quick Finder');
    expect(typst).toContain('ENDNOTES REFERENCE');
    expect(typst).toContain('#emph[Evening Star]');
    expect(typst).toContain('Family Notes & Provenance Ledger');
    expect(typst).not.toContain('(living redacted)');
  });

  it('covers dossier kinship ledgers, two-hop groups, exhibits, fig callouts, stubs, and plates across trims', () => {
    const richExhibitRail: BookIrInlineExhibit = {
      figNum: 1,
      mediaId: 'ex-1',
      file: '/media/ex1.jpg',
      placement: 'rail',
      layout: 'portrait-card',
      aspectRatio: 0.72,
      footnoteNums: [1],
      provenanceLine: 'Archive scan 1875',
      caption: 'Homestead deed',
      needsNegativeCrop: true,
    };
    const richExhibitMain: BookIrInlineExhibit = {
      figNum: 2,
      mediaId: 'ex-2',
      file: '/media/ex2.jpg',
      placement: 'opener-main',
      afterBlockIndex: 0,
      layout: 'portrait-card',
      aspectRatio: 0.65,
      footnoteNums: [1, 2],
      provenanceLine: 'Springfield register',
      caption: 'Tax ledger entry',
      cropInsets: { top: 0.01, right: 0.02, bottom: 0.01, left: 0.02 },
    };
    const richExhibitCont: BookIrInlineExhibit = {
      figNum: 3,
      mediaId: 'ex-3',
      file: '/media/ex3.jpg',
      placement: 'continuation',
      afterBlockIndex: 2,
      layout: 'landscape-card',
      aspectRatio: 1.45,
      footnoteNums: [99],
      provenanceLine: 'Newspaper archive',
      caption: 'Evening Star notice',
    };
    const unmappedExhibitCallout: BookIrNarrativeBlock = {
      kind: 'paragraph',
      plainText: 'Family records note the move (See Figs. 1–3, 99.) and subsequent civic service.',
      runs: [
        { kind: 'text', text: 'Family records note the move ' },
        { kind: 'fig-callout', text: '(See Figs. 1–3, 99.)' },
        { kind: 'text', text: ' and ' },
        { kind: 'text', text: 'subsequent', bold: true, italic: true },
        { kind: 'text', text: ' civic service ' },
        { kind: 'text', text: 'Illinois State Journal', italic: true },
        { kind: 'cite', citationIndices: [1, 2, 3, 5] },
        { kind: 'text', text: ' ' },
        { kind: 'fig-callout', text: '(see Fig. 77)' },
        { kind: 'text', text: '.' },
      ],
      dropCap: true,
      mentionedPlaceIds: ['pl-springfield'],
      mentionedPersonIds: ['per-alex'],
    };

    const fullDossier = makeDossier({
      id: 'per-sidney',
      registerNumber: '1',
      preProgenitorSuperscript: 'A',
      displayName: 'Sidney Jones',
      narrativeLeadTitle: 'Surveyor Years (c. 1850–1880)',
      continuationCitation: 'Continued from Vol. I, no. 1',
      errataNotes: ['Birth year corrected from 1841 to 1840'],
      portraitFile: '/media/sidney.jpg',
      portraitCaption: 'Sidney Jones portrait',
      portraitProvenance: 'Studio plate',
      portraitMaxWidthIn: 1.1,
      portraitCropInsets: { top: 0.01, right: 0.01, bottom: 0.01, left: 0.01 },
      vitalBirthLabel: 'BAPTIZED',
      vitalDeathLabel: 'BURIED',
      vitalBirthLine: '14 March 1840 · Springfield, Illinois',
      vitalDeathLine: '2 November 1910',
      vitalPlaceIds: ['pl-springfield'],
      lineageContext: {
        kickerLabel: 'LINEAGE NOTE',
        summaryText: 'Direct ancestor of Alex Garcia.',
        summarySegments: [
          { text: 'Direct ancestor of ', bold: false },
          { text: 'Alex Garcia', bold: true, personRefId: 'per-alex', personInScope: true },
          { text: '; noted in ', italic: true },
          { text: 'Zhang Wei', personRefId: 'per-zhang', personInScope: true },
          { text: ' line.' },
        ],
        anchorPersonId: 'per-alex',
        descentTrail: [
          { personId: 'per-alex', shortName: 'Alex' },
          { personId: 'per-zhang', shortName: 'Zhang' },
        ],
        twoHopRelatives: {
          label: 'Grandparents (2-Hop)',
          links: [makeKin({ personId: 'per-gp1', displayName: 'Morgan Lee', lifespan: '1790–1860' })],
        },
      },
      kinship: {
        parents: [
          makeKin({ personId: 'per-p1', displayName: 'Taylor Brown', isLiving: false }),
          makeKin({ personId: 'per-p2', displayName: 'Jordan Taylor', isAdoptive: true, isLiving: true }),
        ],
        spouses: [
          makeKin({ personId: 'per-sp1', displayName: 'Alex Garcia', marriageDateLabel: '1865' }),
          makeKin({ personId: 'per-sp2', displayName: 'Morgan Lee', marriageDateLabel: '1882' }),
        ],
        children: Array.from({ length: 16 }, (_, idx) =>
          makeKin({
            personId: `per-ch-${idx}`,
            displayName: `Child${idx} Jones`,
            numeral: `${idx + 1}.`,
            coParentLabel: idx < 2 ? 'with Alex Garcia' : 'with Morgan Lee',
            inScope: idx < 4,
          })
        ),
        siblings: [
          makeKin({ personId: 'per-s1', displayName: 'Pat Jones', lifespan: '1838–1900' }),
          makeKin({ personId: 'per-s2', displayName: 'Sam Jones', lifespan: '1842–1905' }),
          makeKin({ personId: 'per-s3', displayName: 'Robin Jones', lifespan: '1844–1910' }),
          makeKin({ personId: 'per-s4', displayName: 'Casey Smith', lifespan: '1846–1912' }),
        ],
      },
      narrativeBlocks: [
        unmappedExhibitCallout,
        {
          kind: 'heading',
          plainText: 'Later Years (c. 1880–1910)',
          runs: [{ kind: 'text', text: 'Later Years (c. 1880–1910)' }],
        },
        {
          kind: 'paragraph',
          plainText: 'A short introduction to the letter.',
          runs: [{ kind: 'text', text: 'A short introduction to the letter.' }],
        },
        {
          kind: 'blockquote',
          plainText: 'We crossed the river in May and raised the timber barn.',
          runs: [
            { kind: 'text', text: 'We crossed the river in May and raised the timber barn.' },
            { kind: 'cite', citationIndices: [1] },
          ],
        },
        makeRichLongParagraph('Continuation', 18),
        makeRichLongParagraph('Second long section', 18),
        makeRichLongParagraph('Final sentence check', 14),
      ],
      inlineExhibits: [richExhibitRail, richExhibitMain, richExhibitCont],
      events: Array.from({ length: 7 }, (_, i) =>
        makeEvent({
          id: `ev-${i}`,
          kind: 'residence',
          dateLabel: `${1850 + i * 5}`,
          description: `Enumerated in township district ${i + 1}`,
          placeName: 'Springfield, Illinois',
          placeIds: ['pl-springfield'],
          participantPersonIds: ['per-alex'],
          confidenceTier: i === 1 ? 'inferred' : i === 2 ? 'possible' : 'confirmed',
          confidenceLabel: i === 1 ? 'Inferred' : i === 2 ? 'Possible' : 'Confirmed',
          citationIndices: [1],
        })
      ),
      personExhibitionPlates: [
        {
          plateNumber: 1,
          mediaId: 'pp-1',
          file: '/media/pp1.jpg',
          title: 'Illinois State Journal Clipping',
          context: 'Town council minutes',
          metaLine: '1884',
          rightsLine: 'Public domain',
          mentionedPersonIds: ['per-alex'],
          mentionedPlaceIds: ['pl-springfield'],
        },
        {
          plateNumber: 2,
          mediaId: 'pp-2',
          file: '/media/pp2.jpg',
          title: 'Springfield Courthouse',
          context: 'Deed office',
          metaLine: '',
          rightsLine: 'Public domain',
        },
        {
          plateNumber: 3,
          mediaId: 'pp-3',
          file: '/media/pp3.jpg',
          title: 'Bridge Crossing',
          context: '',
          metaLine: '1892',
          rightsLine: 'Public domain',
        },
      ],
    });

    const stubDossier = makeDossier({
      id: 'per-alex',
      registerNumber: '2',
      displayName: 'Alex Garcia',
      parentNames: ['Sidney Jones'],
      spouseNames: ['Morgan Lee'],
      childNames: ['Taylor Brown', 'Zhang Wei'],
      events: [],
      stubContext: {
        leadSegments: [
          { text: 'Recorded in ' },
          { text: 'Springfield', bold: true, italic: true },
          { text: '', middot: true },
          { text: 'child of Sidney Jones', personRefId: 'per-sidney', personInScope: true },
        ],
        rows: [
          {
            label: 'Census',
            segments: [{ text: '1880 Household #12' }],
            placeIds: ['pl-springfield'],
          },
        ],
        citedSources: [
          {
            citationNum: 1,
            formattedText:
              '1880 Census, Springfield https://archive.example.com/very/long/path/with/segments/abcdef1234567890abcdef1234567890',
            formattedHtml:
              '1880 <em>Census</em>, Springfield &amp; County https://archive.example.com/very/long/path/with/segments/abcdef1234567890abcdef1234567890',
          },
          {
            citationNum: null,
            formattedText: 'Unnumbered family bible note',
            formattedHtml: 'Unnumbered family bible note',
          },
        ],
        archivalScans: ['Deed book folio 12'],
        scanPlaceIds: ['pl-springfield'],
        scanPersonIds: ['per-sidney'],
      },
    });

    const livingSingle = makeDossier({
      id: 'per-liv-1',
      registerNumber: '3',
      entryKind: 'living_minimal',
      displayName: 'Morgan Lee',
      lifespan: 'b. 1985',
      generationRoman: 'IV',
      continuationCitation: 'Private living unit',
      kinship: {
        parents: [],
        spouses: [
          makeKin({
            personId: 'per-liv-sp',
            displayName: 'Taylor Brown',
            registerNumber: '3a',
            lifespan: 'b. 1986',
          }),
        ],
        children: [
          makeKin({
            personId: 'per-liv-ch',
            displayName: 'Jordan Lee',
            registerNumber: '4',
            lifespan: 'b. 2012',
          }),
        ],
      },
    });

    const vol1 = makeVolume({
      volumeNumber: 1,
      totalVolumes: 2,
      chapters: [
        {
          id: 'ch-1',
          number: 1,
          romanNumeral: 'I',
          title: 'Main Line',
          people: [fullDossier, stubDossier, livingSingle],
          errataEntries: [
            {
              personId: 'per-sidney',
              displayName: 'Sidney Jones',
              registerNumber: '1',
              priorVolumeNumber: 1,
              priorEditionYear: 2024,
              changes: ['Updated baptismal date', 'Added deed citation'],
            },
          ],
        },
      ],
    });
    const vol2 = makeVolume({
      volumeNumber: 2,
      totalVolumes: 2,
      chapters: [
        {
          id: 'ch-2',
          number: 2,
          romanNumeral: 'II',
          title: 'Second Volume',
          people: [makeDossier({ id: 'per-zhang', registerNumber: '5', displayName: 'Zhang Wei' })],
        },
      ],
    });

    const ir = makeIr({
      volumes: [vol1, vol2],
      endnotes: [
        { index: 1, sourceId: 's1', title: 'Census', formattedText: '1880 Census.' },
        { index: 2, sourceId: 's2', title: 'Deed', formattedText: '1875 Deed.' },
      ],
    });

    const quartoTypst = emitTypstVolumeFromIr(ir, vol1, {
      trimPreset: 'quarto-8.5x11',
      resolveMediaPath: ALWAYS_RESOLVE_MEDIA,
      contColBreakIndexByPersonId: { 'per-sidney': 2 },
      promotedFullWidthExhibitFigNumsByPersonId: { 'per-sidney': [3] },
      openerRailBudgetScaleByPersonId: { 'per-sidney': 0.78 },
    });
    expect(quartoTypst).toContain('Pre-Progenitor Gen. A');
    expect(quartoTypst).toContain('Biological Parents');
    expect(quartoTypst).toContain('Adoptive Parents');
    expect(quartoTypst).toContain('Grandparents (2-Hop)');
    expect(quartoTypst).toContain('with Alex Garcia');
    expect(quartoTypst).toContain('with Morgan Lee');
    expect(quartoTypst).toContain('Additions & Corrections');
    expect(quartoTypst).toContain('#colbreak()');
    expect(quartoTypst).toContain('variant: "full-width"');
    expect(quartoTypst).toContain('ARCHIVAL SCAN');
    expect(quartoTypst).toContain('LIVING FAMILY HOUSEHOLDS');

    const tradeTypst = emitTypstVolumeFromIr(ir, vol1, {
      trimPreset: 'trade-6x9',
      resolveMediaPath: ALWAYS_RESOLVE_MEDIA,
      contBalancedTailStartIndexByPersonId: { 'per-sidney': 1 },
    });
    expect(tradeTypst).toContain('FIG.');
    expect(tradeTypst).toContain('Archival Plates');

    const splitSentenceTypst = emitTypstVolumeFromIr(ir, vol1, {
      trimPreset: 'us-letter-landscape',
      resolveMediaPath: ALWAYS_RESOLVE_MEDIA,
      contSplitLastParagraphByPersonId: { 'per-sidney': 0.62 },
    });
    expect(splitSentenceTypst).toContain('#columns(2, gutter: 0.32in)');

    // Single long sentence without internal period forces word-token `#kin-split-justified-para`
    const runOnSingle =
      'Sidney Jones travelled steadily across the wide central prairie alongside Alex Garcia and Taylor Brown ' +
      'carrying heavy brass surveying chains wooden stakes parchment field notebooks and leather satchels ' +
      'while documenting section corners creeks limestone outcrops fence lines and township boundaries across every season';
    const splitWordDossier = makeDossier({
      id: 'per-wordsplit',
      registerNumber: '9',
      displayName: 'Taylor Brown',
      narrativeBlocks: [
        makeRichLongParagraph('Opener', 16),
        {
          kind: 'paragraph',
          plainText: runOnSingle,
          runs: [{ kind: 'text', text: runOnSingle }],
        },
      ],
    });
    const wordSplitVol = makeVolume({
      chapters: [{ id: 'ch-w', number: 1, title: 'Word Split', people: [splitWordDossier] }],
    });
    const wordSplitTypst = emitTypstVolumeFromIr(makeIr({ volumes: [wordSplitVol] }), wordSplitVol, {
      trimPreset: 'us-letter-landscape',
      contSplitLastParagraphByPersonId: { 'per-wordsplit': 0.65 },
    });
    expect(wordSplitTypst).toContain('#kin-split-justified-para(');
  });

  it('covers back-matter-only volume, dense roster, gazetteer, atlas, 1000+ endnotes, private living ledger, and index', () => {
    const manyPeople: BookIrPersonDossier[] = Array.from({ length: 123 }, (_, i) =>
      makeDossier({
        id: `per-m-${i}`,
        registerNumber: `${i + 1}`,
        displayName: `Member${i} Jones`,
        lifespan: i === 0 ? 'Dates unknown' : `18${10 + (i % 70)}–18${60 + (i % 35)}`,
        kinship:
          i === 0
            ? {
                parents: [makeKin({ personId: 'per-ad', displayName: 'Taylor Brown', isAdoptive: true })],
                spouses: [],
                children: [],
                siblings: [makeKin({ personId: 'per-sb1', displayName: 'Pat Jones' })],
              }
            : undefined,
        lineageContext:
          i === 0
            ? {
                kickerLabel: 'NOTE',
                summaryText: 'Plain summary without segments.',
                twoHopRelatives: {
                  label: 'Parents-in-law (2-Hop)',
                  links: [makeKin({ personId: 'per-pil', displayName: 'Morgan Lee' })],
                },
              }
            : undefined,
      })
    );

    const gazetteer: BookIrGazetteerEntry[] = Array.from({ length: 26 }, (_, i) => ({
      id: `pl-${i}`,
      name: `Town ${i}`,
      fullName: `Town ${i}, Sangamon County, Illinois`,
      placeTypeLabel: 'Township',
      coordinatesLabel: i % 2 === 0 ? '39.80° N, 89.64° W' : undefined,
      latitude: i % 2 === 1 ? 39.8 : undefined,
      longitude: i % 2 === 1 ? -89.64 : undefined,
      thumbnailFile: i < 2 ? `/media/pl${i}.jpg` : undefined,
      thumbnailCaption: i < 2 ? `View of Town ${i}` : undefined,
      summary: `Settlement history ${i}.`,
      linkedPeopleCount: 2,
      linkedPersonIds: ['per-m-0'],
    }));

    const endnotes: BookIrCitationRef[] = Array.from({ length: 26 }, (_, i) => ({
      index: i === 25 ? 1005 : i + 1,
      sourceId: `src-${i}`,
      title: `Source ${i}`,
      formattedText: `Archival source ${i}.`,
    }));

    const livingLedger: BookIrLivingRelativeEntry[] = Array.from({ length: 25 }, (_, i) => ({
      id: `liv-${i}`,
      displayName: `Living${i} Jones`,
      givenName: `Living${i}`,
      surname: 'Jones',
      birthYear: 1980 + (i % 20),
      generationRoman: 'V',
      parents: [makeKin({ personId: 'per-m-0', displayName: 'Member0 Jones' })],
      spouses: [makeKin({ personId: `liv-sp-${i}`, displayName: 'Alex Garcia', isLiving: true })],
      children: [makeKin({ personId: `liv-ch-${i}`, displayName: 'Taylor Brown', isLiving: true })],
      siblings: [],
    }));

    const indexEntries: BookIrIndexTarget[] = [
      {
        term: 'Jones, Member0',
        category: 'person',
        letter: 'J',
        sortKey: 'jones member0',
        principalPersonId: 'per-m-0',
        principalPersonIds: ['per-m-1'],
        livingLedgerPersonId: 'liv-0',
        mentioningPersonIds: ['per-m-2'],
      },
      {
        term: 'Town 0',
        category: 'place',
        letter: 'T',
        sortKey: 'town 0',
        principalPlaceId: 'pl-0',
        mentioningPersonIds: ['per-m-0', 'per-m-1'],
      },
    ];

    const bigVol = makeVolume({
      volumeNumber: 1,
      totalVolumes: 1,
      chapters: [{ id: 'ch-dense', number: 1, title: 'Dense Roster', people: manyPeople }],
      livingLedger,
      indexEntries,
      migrationAtlasByTrim: {
        'us-letter-landscape': {
          heading: 'Migration Atlas',
          subtitle: 'Mapped stops',
          stopCount: 1,
          geolocatedPlaceCount: 1,
          segmentCount: 1,
          svg: '<svg viewBox="0 0 100 100"/>',
          stopNumberByPlaceId: { 'pl-0': 1 },
          stopColorByPlaceId: { 'pl-0': '#1B2A4A' },
        },
      },
    });

    const ir = makeIr({
      edition: 'private',
      digitalArchive: {
        url: 'https://archive.example.com',
        displayUrl: 'archive.example.com',
        accessScope: 'public',
      },
      volumes: [bigVol],
      gazetteer,
      endnotes,
    });

    const out = emitTypstVolumeFromIr(ir, bigVol, {
      trimPreset: 'us-letter-landscape',
      resolveMediaPath: ALWAYS_RESOLVE_MEDIA,
    });

    expect(out).toContain('columns(3, gutter: 11pt)');
    expect(out).toContain('Adoptive Parent');
    expect(out).toContain('Parents-in-law (2-Hop)');
    expect(out).toContain('39.80°, -89.64°');
    expect(out).toContain('Migration Atlas');
    expect(out).toContain('box(width: 24pt)');
    expect(out).toContain('Living Family Connections');
    expect(out).toContain('INDEX OF PERSONAL NAMES');
    expect(out).toContain('INDEX OF HISTORIC PLACES');
    expect(out).toContain('ONLINE ARCHIVE');

    // Back-matter-only volume with zero chapters and non-final endnotes reference without index
    const emptyChVol = makeVolume({
      volumeNumber: 1,
      totalVolumes: 2,
      chapters: [],
      indexEntries: [],
      photoPlates: [
        {
          id: 'solo-plate',
          file: '/media/solo.jpg',
          title: 'Solo Plate',
          personIds: [],
        },
      ],
    });
    const bmOnly = emitTypstVolumeFromIr(
      makeIr({ volumes: [emptyChVol, makeVolume({ volumeNumber: 2, totalVolumes: 2 })], endnotes }),
      emptyChVol,
      { trimPreset: 'small-9x7-landscape', resolveMediaPath: ALWAYS_RESOLVE_MEDIA }
    );
    expect(bmOnly).toContain('sec-endnotes-ref');
    expect(bmOnly).toContain('Published in Volume II');
  });
});

describe('layoutLinter parser and self-healing branches', () => {
  it('decodes XML entities and ignores malformed Typst probes', () => {
    const xml = wrapBboxDoc([
      makePageXml(792, 612, [
        makeBboxLineXml(72, 72, 200, 84, [
          makeWord(72, 72, 120, 84, 'A&amp;B&lt;C&gt;&quot;D&quot;&apos;E&#39;F&#x2014;G&#8211;H'),
          makeWord(130, 72, 140, 84, ''),
        ]),
        '<line xMin="bad" yMin="90" xMax="120" yMax="100"></line>',
      ]),
    ]);
    const pages = parsePdftotextBboxLayout(xml);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.lines).toHaveLength(1);
    expect(pages[0]?.lines[0]?.text).toBe('A&B<C>"D"\'E\'F—G–H');

    expect(parseTypstLayoutProbes('invalid')).toEqual([]);
    const probes = parseTypstLayoutProbes([
      null,
      { physPage: 1 },
      { physPage: 0, val: { kind: 'dossier-opener-start' } },
      { physPage: 2, val: { kind: 'unknown-kind' } },
      {
        physPage: 3,
        xPt: 80,
        yPt: 100,
        val: {
          kind: 'cont-item',
          id: 'p1',
          idx: 2,
          sticky: true,
          isFloat: false,
          cols: 2,
          figNum: 1,
          variant: 'continuation',
        },
      },
    ]);
    expect(probes).toHaveLength(1);
    expect(probes[0]?.sticky).toBe(true);
    expect(probes[0]?.isFloat).toBe(false);
    expect(probes[0]?.cols).toBe(2);
  });

  it('splits spilled opener columns and steps tightened budget scales down to 0.65 clamp', () => {
    const probes = [
      makeProbe('dossier-opener-start', 5, 72, 72, { id: 'rail-only', name: 'Sidney Jones' }),
      makeProbe('dossier-opener-rail-end', 6, 72, 120, { id: 'rail-only' }),
      makeProbe('dossier-opener-main-end', 5, 300, 400, { id: 'rail-only' }),
      makeProbe('dossier-opener-start', 7, 72, 72, { id: 'main-only', name: 'Alex Garcia' }),
      makeProbe('dossier-opener-rail-end', 7, 72, 300, { id: 'main-only' }),
      makeProbe('dossier-opener-main-end', 8, 300, 120, { id: 'main-only' }),
      makeProbe('dossier-opener-start', 9, 72, 72, { id: 'clean', name: 'Zhang Wei' }),
      makeProbe('dossier-opener-rail-end', 9, 72, 300, { id: 'clean' }),
      makeProbe('dossier-opener-main-end', 9, 300, 400, { id: 'clean' }),
    ];

    expect(extractSpilledOpenerColumns(probes)).toEqual({
      railSpilledIds: ['rail-only'],
      mainSpilledIds: ['main-only'],
    });
    expect(extractSpilledOpenerPersonIds(probes)).toEqual(['rail-only', 'main-only']);

    const step1 = computeTightenedOpenerBudgetScales(['p1']);
    expect(step1['p1']).toBe(0.84);
    const step2 = computeTightenedOpenerBudgetScales(['p1'], step1);
    expect(step2['p1']).toBe(0.72);
    const step3 = computeTightenedOpenerBudgetScales(['p1'], step2);
    expect(step3['p1']).toBe(0.65);
    const step4 = computeTightenedOpenerBudgetScales(['p1'], { p1: 0.66 });
    expect(step4['p1']).toBe(0.65);
  });

  it('computes continuation tail adjustments for promotion, colbreak, balanced tail, and paragraph split', () => {
    // Narrow portrait (1-col) returns empty adjustments immediately
    expect(computeContinuationTailAdjustments([], 'trade-6x9')).toEqual({
      contColBreakIndexByPersonId: {},
      promotedFullWidthExhibitFigNumsByPersonId: {},
      contBalancedTailStartIndexByPersonId: {},
      contSplitLastParagraphByPersonId: {},
    });

    const layout = resolveTrimLayout('us-letter-landscape', 120);
    const topY = layout.topMarginIn * 72;

    const probes = [
      // Case 1: Lone trailing exhibit stranded in Col 1 above empty Col 2 -> promote
      makeProbe('dossier-opener-start', 1, 72, topY, { id: 'p-promo', name: 'Sidney Jones' }),
      makeProbe('dossier-cont-prose-start', 2, 72, topY, { id: 'p-promo', cols: 2 }),
      makeProbe('cont-item', 2, 72, topY + 10, { id: 'p-promo', idx: 0, isFloat: true }),
      makeProbe('exhibit', 2, 72, topY + 12, { figNum: 2, variant: 'continuation' }),
      makeProbe('cont-prose-tail-end', 2, 72, topY + 210, { id: 'p-promo' }),

      // Case 2: Multi-item final page with imbalanced Col 1 -> static #colbreak()
      makeProbe('dossier-opener-start', 3, 72, topY, { id: 'p-break', name: 'Alex Garcia' }),
      makeProbe('dossier-cont-prose-start', 4, 72, topY, { id: 'p-break', cols: 2 }),
      makeProbe('cont-item', 4, 72, topY + 10, { id: 'p-break', idx: 0, sticky: false, isFloat: false }),
      makeProbe('cont-item', 5, 72, topY + 10, { id: 'p-break', idx: 1, sticky: false, isFloat: false }),
      makeProbe('cont-item', 5, 72, topY + 150, { id: 'p-break', idx: 2, sticky: false, isFloat: false }),
      makeProbe('cont-prose-tail-end', 5, 72, topY + 290, { id: 'p-break' }),

      // Case 3: Single-item continuation starting near top of finalPage -> balanced tail box
      makeProbe('dossier-opener-start', 6, 72, topY, { id: 'p-bal', name: 'Zhang Wei' }),
      makeProbe('dossier-cont-prose-start', 7, 72, topY, { id: 'p-bal', cols: 2 }),
      makeProbe('cont-item', 8, 72, topY + 8, { id: 'p-bal', idx: 0, sticky: false, isFloat: false }),
      makeProbe('cont-prose-tail-end', 8, 72, topY + 180, { id: 'p-bal' }),

      // Case 4: Single-item paragraph spilling from finalPage - 1 onto finalPage -> split fraction
      makeProbe('dossier-opener-start', 9, 72, topY, { id: 'p-split', name: 'Morgan Lee' }),
      makeProbe('dossier-cont-prose-start', 10, 72, topY, { id: 'p-split', cols: 2 }),
      makeProbe('cont-item', 10, 460, topY + 200, { id: 'p-split', idx: 0, sticky: false, isFloat: false }),
      makeProbe('cont-prose-tail-end', 11, 72, topY + 160, { id: 'p-split' }),
      makeProbe('exhibit', 10, 460, topY + 240, { figNum: 4, variant: 'continuation' }),

      // Case 5: Exhibit already in Col 2 on finalPage -> skipped
      makeProbe('dossier-opener-start', 12, 72, topY, { id: 'p-skip', name: 'Taylor Brown' }),
      makeProbe('dossier-cont-prose-start', 13, 72, topY, { id: 'p-skip', cols: 2 }),
      makeProbe('cont-item', 13, 72, topY + 10, { id: 'p-skip', idx: 0, isFloat: true }),
      makeProbe('exhibit', 13, 460, topY + 10, { figNum: 5, variant: 'continuation' }),
      makeProbe('cont-prose-tail-end', 13, 72, topY + 200, { id: 'p-skip' }),
    ];

    const adj = computeContinuationTailAdjustments(probes, 'us-letter-landscape', 120);
    expect(adj.promotedFullWidthExhibitFigNumsByPersonId['p-promo']).toEqual([2]);
    expect(adj.contColBreakIndexByPersonId['p-break']).toBe(2);
    expect(adj.contBalancedTailStartIndexByPersonId['p-bal']).toBe(0);
    expect(adj.contSplitLastParagraphByPersonId['p-split']).toBeGreaterThan(0.15);
    expect(adj.contSplitLastParagraphByPersonId['p-split']).toBeLessThanOrEqual(0.96);
    expect(adj.contColBreakIndexByPersonId['p-skip']).toBeUndefined();

    expect(computeBalancedContinuationBreaks(probes, 'us-letter-landscape', 120)).toEqual({
      'p-break': 2,
    });
  });
});

describe('analyzeRenderedPdfLayout lint rule branches', () => {
  it('flags title issues, opener spill, underfill waste, gutter/margin bleed, overlaps, and orphan headings', () => {
    const layout = resolveTrimLayout('us-letter-landscape', 100);
    const wPt = layout.pageWidthIn * 72;
    const hPt = layout.pageHeightIn * 72;
    const topY = layout.topMarginIn * 72;
    const botY = hPt - layout.bottomMarginIn * 72;
    const oddLeft = layout.innerMarginIn * 72;
    const oddRight = wPt - layout.outerMarginIn * 72;
    const evenLeft = layout.outerMarginIn * 72;
    const evenRight = wPt - layout.innerMarginIn * 72;
    const midEvenX = (evenLeft + evenRight) / 2;

    // p.1: Front matter title leading punctuation + line collision
    const p1 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(180, 140, 500, 170, '— Jones Family Chronicle'),
      makeSimpleLineXml(180, 162, 500, 190, 'Colliding Second Line'),
    ]);

    // p.2: Opener (spilled to p.3) + margin bleed + header/footer overlap + rail crossing
    const p2 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(evenLeft, topY - 18, evenRight, topY - 6, 'Running Header'),
      makeSimpleLineXml(evenLeft - 20, topY - 8, evenLeft + 40, topY + 6, 'BleedHeader'),
      makeSimpleLineXml(evenLeft + 100, topY + 80, evenLeft + 320, topY + 94, 'CrossRailWord'),
      makeSimpleLineXml(evenLeft + 260, topY + 120, evenLeft + 420, topY + 132, 'LineA'),
      makeSimpleLineXml(evenLeft + 260, topY + 122, evenLeft + 420, topY + 134, 'LineB'),
      makeSimpleLineXml(evenLeft, botY + 10, evenRight, botY + 22, 'Footer'),
      makeSimpleLineXml(evenLeft + 260, botY - 8, evenLeft + 400, botY + 14, 'FootOverlap'),
    ]);

    // p.3: Dossier opener (clean) with huge vertical void (> 35%) while p.4 has >= 8 prose lines
    const p3 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(
        oddLeft + 220,
        topY + 10,
        oddRight,
        topY + 22,
        'Sidney Jones opener paragraph line one.'
      ),
      makeSimpleLineXml(
        oddLeft + 220,
        topY + 26,
        oddRight,
        topY + 38,
        'Sidney Jones opener paragraph line two.'
      ),
      makeSimpleLineXml(
        oddLeft + 220,
        topY + 42,
        oddRight,
        topY + 54,
        'Sidney Jones opener paragraph line three.'
      ),
      makeSimpleLineXml(
        oddLeft + 220,
        topY + 58,
        oddRight,
        topY + 70,
        'Sidney Jones opener paragraph line four.'
      ),
    ]);

    // p.4: Intermediate 2-col continuation: sparse + gutter bleed + orphaned col-1 heading + hyphen ladder + loose justified line + col 2 widow
    const p4Lines: string[] = [
      makeSimpleLineXml(evenLeft, topY + 8, evenRight, topY + 20, 'Sidney Jones (continued)'),
    ];
    // 4 consecutive hyphenated line ends in Col 1 + gutter bleed word
    for (let i = 0; i < 4; i += 1) {
      const y = topY + 28 + i * 14;
      p4Lines.push(
        makeBboxLineXml(evenLeft, y, midEvenX - 2, y + 11, [
          makeWord(evenLeft, y, evenLeft + 80, y + 11, 'historical'),
          makeWord(evenLeft + 84, y, evenLeft + 150, y + 11, 'record'),
          makeWord(midEvenX - 45, y, midEvenX - 2, y + 11, 'consti-'),
        ])
      );
    }
    // Loose justified line (36pt internal gap)
    const ly = topY + 90;
    p4Lines.push(
      makeBboxLineXml(evenLeft, ly, midEvenX - 12, ly + 11, [
        makeWord(evenLeft, ly, evenLeft + 60, ly + 11, 'alpha'),
        makeWord(evenLeft + 63, ly, evenLeft + 120, ly + 11, 'beta'),
        makeWord(evenLeft + 156, ly, midEvenX - 12, ly + 11, 'rivergap'),
      ])
    );
    // Stranded heading in Col 1 with zero following body lines while Col 2 has prose
    p4Lines.push(makeSimpleLineXml(evenLeft, topY + 130, midEvenX - 40, topY + 140, 'EARLY YEARS'));
    // Col 2 lone widow top line + sparse total fill
    for (let i = 0; i < 4; i += 1) {
      const y = topY + 28 + i * 14;
      const right = i === 0 ? midEvenX + 100 : evenRight - 10;
      const left = i === 1 ? midEvenX + 30 : midEvenX + 14;
      p4Lines.push(makeSimpleLineXml(left, y, right, y + 11, `Col2 prose line ${i + 1} content`));
    }
    const p4 = makePageXml(wPt, hPt, p4Lines);

    // p.5: Empty "(continued)" page
    const p5 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(oddLeft, topY - 16, oddRight, topY - 4, 'Sidney Jones (continued)'),
    ]);

    // p.6: Final continuation page with stranded bottom heading & jargon & broken cross-refs
    const p6 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(
        evenLeft,
        topY + 20,
        midEvenX - 14,
        topY + 32,
        'Source ark:/12345/item fileId byte-identical PID'
      ),
      makeSimpleLineXml(evenLeft, topY + 40, midEvenX - 14, topY + 52, 'Broken · , see p. . () / . []'),
      makeSimpleLineXml(evenLeft, topY + 60, midEvenX - 14, topY + 72, 'Dangling trailing /'),
      makeSimpleLineXml(evenLeft, botY - 18, midEvenX - 14, botY - 6, 'BOTTOM HEAD'),
    ]);

    const probes = [
      makeProbe('dossier-opener-start', 2, evenLeft, topY, {
        id: 'p-spill',
        name: 'Alex Garcia',
        register: '1',
      }),
      makeProbe('dossier-opener-rail-end', 3, evenLeft, topY + 50, { id: 'p-spill' }),
      makeProbe('dossier-opener-main-end', 2, evenLeft + 260, topY + 200, { id: 'p-spill' }),
      makeProbe('dossier-opener-start', 3, oddLeft, topY, {
        id: 'p-sidney',
        name: 'Sidney Jones',
        register: '1',
      }),
      makeProbe('dossier-opener-rail-end', 3, oddLeft, topY + 200, { id: 'p-sidney' }),
      makeProbe('dossier-opener-main-end', 3, oddLeft + 220, topY + 70, { id: 'p-sidney' }),
      makeProbe('dossier-cont-prose-start', 4, evenLeft, topY, { id: 'p-sidney', cols: 2 }),
      makeProbe('subheading', 4, evenLeft, topY + 130, { text: 'EARLY YEARS' }),
      makeProbe('dossier-cont-prose-end', 6, evenLeft, botY - 6, { id: 'p-sidney' }),
      makeProbe('subheading', 6, evenLeft, botY - 18, { text: 'BOTTOM HEAD' }),
      makeProbe('dossier-end', 6, evenLeft, botY - 6, { id: 'p-sidney' }),
      // Tier-1 living unit leak
      makeProbe('living-unit', 6, evenLeft, topY + 100, { id: 'liv-1', name: 'Morgan Lee', register: '2' }),
    ];

    const expectedVol = makeVolume({
      quickFinder: {
        heading: 'QF',
        subtitle: 'Sub',
        focalCoupleLabel: 'Sidney',
        focalPersonId: 'p-sidney',
        groups: [],
      },
      livingLedger: [
        {
          id: 'liv-1',
          displayName: 'Morgan Lee',
          givenName: 'Morgan',
          surname: 'Lee',
          birthYear: 1990,
          parents: [],
          spouses: [],
          children: [],
          siblings: [],
        },
      ],
      chapters: [
        {
          id: 'ch-1',
          number: 1,
          title: 'Main',
          people: [
            makeDossier({
              id: 'p-sidney',
              registerNumber: '1',
              displayName: 'Sidney Jones',
              biographyParagraphs: [
                'Missing paragraph one that never appears inside the compiled rendered pages.',
              ],
            }),
            makeDossier({
              id: 'liv-leak',
              registerNumber: '1',
              entryKind: 'living_minimal',
              displayName: 'Taylor Brown',
            }),
          ],
        },
      ],
    });

    const scorecard = analyzeRenderedPdfLayout({
      bboxLayoutXml: wrapBboxDoc([p1, p2, p3, p4, p5, p6]),
      layoutProbes: probes,
      trimPreset: 'us-letter-landscape',
      expectedEdition: 'public',
      expectedVolume: expectedVol,
    });

    const codes = new Set(scorecard.violations.map((v) => v.code));
    expect(scorecard.passed).toBe(false);
    expect(codes.has('TITLE_LEADING_PUNCTUATION')).toBe(true);
    expect(codes.has('TITLE_LINE_COLLISION')).toBe(true);
    expect(codes.has('OPENER_SPILL')).toBe(true);
    expect(codes.has('MARGIN_BLEED')).toBe(true);
    expect(codes.has('BBOX_OVERLAP')).toBe(true);
    expect(codes.has('GUTTER_BLEED')).toBe(true);
    expect(codes.has('ORPHANED_COLUMN_HEADING')).toBe(true);
    expect(codes.has('STRANDED_HEADING')).toBe(true);
    expect(codes.has('HYPHEN_LADDER')).toBe(true);
    expect(codes.has('LOOSE_JUSTIFIED_LINE')).toBe(true);
    expect(codes.has('COLUMN_WIDOW_LINE')).toBe(true);
    expect(codes.has('SPARSE_INTERMEDIATE_PAGE')).toBe(true);
    expect(codes.has('EMPTY_CONTINUED_PAGE')).toBe(true);
    expect(codes.has('CAPTION_RAW_JARGON')).toBe(true);
    expect(codes.has('BROKEN_CROSS_REF_PUNCTUATION')).toBe(true);
    expect(codes.has('TIER1_LIVING_LEAK')).toBe(true);
    expect(codes.has('DUPLICATE_REGISTER_NUMBER')).toBe(true);
    expect(codes.has('QUICK_FINDER_MISSING')).toBe(true);
    expect(codes.has('RUNNING_HEADER_REGISTER_MISSING')).toBe(true);
    expect(codes.has('TEXT_CONSERVATION_MISSING')).toBe(true);

    const md = formatLayoutScorecardMarkdown(scorecard, 'Synthetic Lint Report');
    expect(md).toContain('### Synthetic Lint Report');
    expect(md).toContain('Rule Evaluation Coverage');
    expect(md).toContain('Violations (first 20)');
  });

  it('flags figure order, table orphan rows, quick finder orphan, index order, back-matter imbalance, plates parens, and text duplication', () => {
    const layout = resolveTrimLayout('us-letter-landscape', 100);
    const wPt = layout.pageWidthIn * 72;
    const hPt = layout.pageHeightIn * 72;
    const topY = layout.topMarginIn * 72;
    const botY = hPt - layout.bottomMarginIn * 72;
    const oddLeft = layout.innerMarginIn * 72;
    const oddRight = wPt - layout.outerMarginIn * 72;
    const evenLeft = layout.outerMarginIn * 72;
    const evenRight = wPt - layout.innerMarginIn * 72;
    const midOddX = (oddLeft + oddRight) / 2;

    // p.1-2: Quick finder with 1 lone orphan row on p.2
    const p1 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(oddLeft, topY + 10, oddRight, topY + 22, 'Sidney Jones Vol. I · 1'),
    ]);
    const p2 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(evenLeft, topY + 10, evenRight, topY + 22, 'Alex Garcia Vol. I · 2'),
      makeSimpleLineXml(evenLeft, topY + 40, evenRight, topY + 52, 'HOW TO READ NGSQ REGISTER NUMBERS'),
    ]);

    // p.3: Dossier opener with duplicate paragraph anchor and figure order violation (Fig. 2 before Fig. 1, missing Fig. 3)
    const dupSentence =
      'Sidney Jones worked carefully along the Sangamon River valley documenting early land patents.';
    const p3 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(oddLeft + 220, topY + 10, oddRight, topY + 22, 'FIG. 2 Second caption first'),
      makeSimpleLineXml(oddLeft + 220, topY + 28, oddRight, topY + 40, 'FIG. 1 First caption second'),
      makeSimpleLineXml(oddLeft + 220, topY + 46, oddRight, topY + 58, 'Compare records (See Figs. 1–3.)'),
      makeSimpleLineXml(oddLeft + 220, topY + 64, oddRight, topY + 76, dupSentence),
      makeSimpleLineXml(oddLeft + 220, topY + 82, oddRight, topY + 94, dupSentence),
    ]);

    // p.4: Multi-page events start with 1 lone orphan row
    const p4 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(evenLeft, topY + 10, evenRight, topY + 22, 'CHRONOLOGICAL LIFE EVENTS'),
      makeBboxLineXml(evenLeft, topY + 30, evenRight, topY + 42, [
        makeWord(evenLeft, topY + 30, evenLeft + 40, topY + 42, '1880'),
        makeWord(evenRight - 60, topY + 30, evenRight, topY + 42, 'CONFIRMED'),
      ]),
    ]);

    // p.5: Multi-page events end missing repeated header and only 1 lone row
    const p5 = makePageXml(wPt, hPt, [
      makeBboxLineXml(oddLeft, topY + 30, oddRight, topY + 42, [
        makeWord(oddLeft, topY + 30, oddLeft + 40, topY + 42, '1890'),
        makeWord(oddRight - 60, topY + 30, oddRight, topY + 42, 'CONFIRMED'),
      ]),
    ]);

    // p.6: Exhibition plate page with unbalanced parenthesis
    const p6 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(evenLeft, topY + 10, evenLeft + 220, topY + 22, 'PLATE 1'),
      makeSimpleLineXml(evenLeft, topY + 26, evenLeft + 220, topY + 38, 'Historic Mill (c. 1880'),
    ]);

    // p.7: Index final page with empty Col 2 + out-of-order letter group
    const p7 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(oddLeft, topY + 10, midOddX - 20, topY + 22, 'INDEX OF PERSONAL NAMES'),
      makeSimpleLineXml(oddLeft, topY + 30, midOddX - 20, topY + 42, 'M'),
      makeSimpleLineXml(oddLeft, topY + 46, midOddX - 20, topY + 58, 'Miller, Alex, 3'),
      makeSimpleLineXml(oddLeft, topY + 62, midOddX - 20, topY + 74, 'B'),
      makeSimpleLineXml(oddLeft, topY + 78, midOddX - 20, topY + 90, 'Brown, Taylor, 4'),
      makeSimpleLineXml(oddLeft, topY + 94, midOddX - 20, topY + 106, 'INDEX OF HISTORIC PLACES'),
      makeSimpleLineXml(oddLeft, topY + 110, midOddX - 20, topY + 122, 'S'),
      makeSimpleLineXml(oddLeft, topY + 126, midOddX - 20, topY + 138, 'Springfield, 3'),
    ]);

    // p.8-9: Consecutive living units each on isolated near-blank pages
    const p8 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(evenLeft, topY + 10, evenLeft + 180, topY + 22, 'Living One'),
    ]);
    const p9 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(oddLeft, topY + 10, oddLeft + 180, topY + 22, 'Living Two'),
    ]);

    // p.10: Intermediate gazetteer with empty Col 2
    const p10 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(evenLeft, topY + 10, evenLeft + 180, topY + 22, 'Town A'),
      makeSimpleLineXml(evenLeft, topY + 26, evenLeft + 180, topY + 38, 'Town B'),
      makeSimpleLineXml(evenLeft, topY + 42, evenLeft + 180, topY + 54, 'Town C'),
      makeSimpleLineXml(evenLeft, topY + 58, evenLeft + 180, topY + 70, 'Town D'),
    ]);
    const p11 = makePageXml(wPt, hPt, [
      makeSimpleLineXml(oddLeft, topY + 10, oddLeft + 180, topY + 22, 'Town E'),
    ]);

    const probes = [
      makeProbe('page-section', 1, oddLeft, topY, { section: 'quick-finder', id: 'sec-quick-finder' }),
      makeProbe('page-section', 2, evenLeft, botY - 20, {
        section: 'quick-finder-end',
        id: 'sec-quick-finder-end',
      }),
      makeProbe('dossier-opener-start', 3, oddLeft, topY, { id: 'p-1', name: 'Sidney Jones', register: '1' }),
      makeProbe('dossier-opener-rail-end', 3, oddLeft, topY + 100, { id: 'p-1' }),
      makeProbe('dossier-opener-main-end', 3, oddLeft + 220, topY + 100, { id: 'p-1' }),
      makeProbe('dossier-events-start', 4, evenLeft, topY, { id: 'p-1' }),
      makeProbe('dossier-events-end', 5, oddLeft, topY + 45, { id: 'p-1' }),
      makeProbe('dossier-end', 5, oddLeft, topY + 45, { id: 'p-1' }),
      makeProbe('page-section', 6, evenLeft, topY, { section: 'plates', id: 'sec-plates' }),
      makeProbe('page-section', 7, oddLeft, topY, { section: 'index', cols: 2 }),
      makeProbe('living-unit', 8, evenLeft, topY + 10, { id: 'liv-a', name: 'Living One' }),
      makeProbe('living-unit', 9, oddLeft, topY + 10, { id: 'liv-b', name: 'Living Two' }),
      makeProbe('page-section', 10, evenLeft, topY, {
        section: 'gazetteer',
        cols: 2,
        pageIdx: 0,
        totalPages: 2,
      }),
      makeProbe('page-section', 11, oddLeft, topY, {
        section: 'gazetteer',
        cols: 2,
        pageIdx: 1,
        totalPages: 2,
      }),
    ];

    const expectedVol = makeVolume({
      chapters: [
        {
          id: 'ch-1',
          number: 1,
          title: 'Main',
          people: [
            makeDossier({
              id: 'p-1',
              registerNumber: '1',
              displayName: 'Sidney Jones',
              narrativeBlocks: [
                {
                  kind: 'paragraph',
                  plainText: dupSentence,
                  runs: [{ kind: 'text', text: dupSentence }],
                },
              ],
            }),
            makeDossier({ id: 'liv-a', entryKind: 'living_minimal', displayName: 'Living One' }),
            makeDossier({ id: 'liv-b', entryKind: 'living_minimal', displayName: 'Living Two' }),
          ],
        },
      ],
    });

    const scorecard = analyzeRenderedPdfLayout({
      bboxLayoutXml: wrapBboxDoc([p1, p2, p3, p4, p5, p6, p7, p8, p9, p10, p11]),
      layoutProbes: probes,
      trimPreset: 'us-letter-landscape',
      expectedVolume: expectedVol,
    });

    const codes = new Set(scorecard.violations.map((v) => v.code));
    expect(codes.has('FIGURE_ORDER_VIOLATION')).toBe(true);
    expect(codes.has('TABLE_ORPHAN_ROW')).toBe(true);
    expect(codes.has('BROKEN_CROSS_REF_PUNCTUATION')).toBe(true);
    expect(codes.has('INDEX_ORDER_VIOLATION')).toBe(true);
    expect(codes.has('COLUMN_IMBALANCE')).toBe(true);
    expect(codes.has('LIVING_UNIT_BLANK_PAGE')).toBe(true);
    expect(codes.has('TEXT_CONSERVATION_DUPLICATE')).toBe(true);
    expect(scorecard.tableOrphanRows).toBeGreaterThanOrEqual(4);
    expect(scorecard.figureOrderViolations).toBeGreaterThanOrEqual(2);
  });

  it('produces a clean passing scorecard markdown with n/a intermediate metrics when zero intermediate pages exist', () => {
    const layout = resolveTrimLayout('trade-6x9', 40);
    const wPt = layout.pageWidthIn * 72;
    const hPt = layout.pageHeightIn * 72;
    const topY = layout.topMarginIn * 72;
    const left = layout.innerMarginIn * 72;
    const xml = wrapBboxDoc([
      makePageXml(wPt, hPt, [
        makeSimpleLineXml(left, topY - 14, left + 60, topY - 4, '1'),
        makeSimpleLineXml(left + 120, topY + 10, left + 260, topY + 22, 'Clean dossier prose line.'),
      ]),
    ]);
    const scorecard = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: [
        makeProbe('dossier-opener-start', 1, left, topY, {
          id: 'p-clean',
          name: 'Sidney Jones',
          register: '1',
        }),
        makeProbe('dossier-opener-rail-end', 1, left, topY + 20, { id: 'p-clean' }),
        makeProbe('dossier-opener-main-end', 1, left + 120, topY + 22, { id: 'p-clean' }),
        makeProbe('dossier-end', 1, left, topY + 22, { id: 'p-clean' }),
      ],
      trimPreset: 'trade-6x9',
    });

    expect(scorecard.passed).toBe(true);
    expect(scorecard.minIntermediateFillRatio).toBeNull();
    const md = formatLayoutScorecardMarkdown(scorecard);
    expect(md).toContain('| Status | PASS |');
    expect(md).toContain('n/a / n/a / n/a');
  });

  it('covers computeContinuationTailAdjustments across narrow-portrait skip, lone-exhibit promotion, single-item balance/split, and multi-item colbreak', async () => {
    const { computeContinuationTailAdjustments } = await import('./layoutLinter.js');

    // 1. Narrow portrait (1-col continuation) returns empty adjustments immediately
    const narrow = computeContinuationTailAdjustments([], 'trade-6x9', 80);
    expect(narrow.contColBreakIndexByPersonId).toEqual({});

    const layout = resolveTrimLayout('us-letter-landscape', 120);
    const topY = layout.topMarginIn * 72;
    const leftX = layout.innerMarginIn * 72;
    const rightX = layout.pageWidthIn * 72 * 0.52;

    // 2. Case 1: Sole trailing exhibit in Col 1 with empty Col 2 -> promoted to 'full-width'
    const case1Probes = [
      makeProbe('dossier-opener-start', 1, leftX, topY, { id: 'p-ex', name: 'Exhibit Person' }),
      makeProbe('dossier-cont-prose-start', 2, leftX, topY, { id: 'p-ex', cols: 2 }),
      makeProbe('cont-item', 2, leftX, topY + 20, { id: 'p-ex', idx: 0, isFloat: true }),
      makeProbe('exhibit', 2, leftX, topY + 20, { figNum: 7, variant: 'column' }),
      makeProbe('cont-prose-tail-end', 2, leftX, topY + 200, { id: 'p-ex' }),
      makeProbe('dossier-cont-prose-end', 2, leftX, topY + 200, { id: 'p-ex' }),
      makeProbe('dossier-end', 2, leftX, topY + 220, { id: 'p-ex' }),
    ];
    const adj1 = computeContinuationTailAdjustments(case1Probes, 'us-letter-landscape', 120);
    expect(adj1.promotedFullWidthExhibitFigNumsByPersonId['p-ex']).toEqual([7]);

    // 3. Case 2a: Single-item continuation starting at top of finalPage -> contBalancedTailStartIndexByPersonId
    const case2aProbes = [
      makeProbe('dossier-opener-start', 1, leftX, topY, { id: 'p-bal', name: 'Balance Person' }),
      makeProbe('dossier-cont-prose-start', 2, leftX, topY, { id: 'p-bal', cols: 2 }),
      makeProbe('cont-item', 3, leftX, topY + 10, { id: 'p-bal', idx: 0 }),
      makeProbe('cont-prose-tail-end', 3, leftX, topY + 180, { id: 'p-bal' }),
      makeProbe('dossier-cont-prose-end', 3, leftX, topY + 180, { id: 'p-bal' }),
      makeProbe('dossier-end', 3, leftX, topY + 190, { id: 'p-bal' }),
    ];
    const adj2a = computeContinuationTailAdjustments(case2aProbes, 'us-letter-landscape', 120);
    expect(adj2a.contBalancedTailStartIndexByPersonId['p-bal']).toBe(0);

    // 4. Case 2b: Single prior-page paragraph spilling onto finalPage with prev-page blocking exhibit -> contSplitLastParagraphByPersonId
    const case2bProbes = [
      makeProbe('dossier-opener-start', 1, leftX, topY, { id: 'p-split', name: 'Split Person' }),
      makeProbe('dossier-cont-prose-start', 2, leftX, topY, { id: 'p-split', cols: 2 }),
      makeProbe('cont-item', 2, leftX, topY + 100, { id: 'p-split', idx: 0 }),
      makeProbe('exhibit', 2, rightX, topY + 120, { figNum: 3, variant: 'column' }),
      makeProbe('cont-prose-tail-end', 3, leftX, topY + 160, { id: 'p-split' }),
      makeProbe('dossier-cont-prose-end', 3, leftX, topY + 160, { id: 'p-split' }),
      makeProbe('dossier-end', 3, leftX, topY + 180, { id: 'p-split' }),
    ];
    const adj2b = computeContinuationTailAdjustments(case2bProbes, 'us-letter-landscape', 120);
    expect(adj2b.contSplitLastParagraphByPersonId['p-split']).toBeGreaterThan(0.15);

    // 5. Case 3: Multi-item imbalanced final page with sticky heading + float lookback + valid #colbreak() candidate, plus excludePersonIds
    const case3Probes = [
      makeProbe('dossier-opener-start', 1, leftX, topY, { id: 'p-brk', name: 'Break Person' }),
      makeProbe('dossier-cont-prose-start', 2, leftX, topY, { id: 'p-brk', cols: 2 }),
      makeProbe('dossier-cont-prose-start', 2, leftX, topY + 5, { id: 'p-brk', cols: 2 }),
      makeProbe('cont-item', 3, leftX, topY + 5, { id: 'p-brk', idx: 0 }),
      makeProbe('cont-item', 3, leftX, topY + 120, { id: 'p-brk', idx: 1, sticky: true }),
      makeProbe('cont-item', 3, leftX, topY + 135, { id: 'p-brk', idx: 2, isFloat: true }),
      makeProbe('cont-item', 3, leftX, topY + 150, { id: 'p-brk', idx: 3 }),
      makeProbe('cont-item', 3, leftX, topY + 210, { id: 'p-brk', idx: 4 }),
      makeProbe('cont-prose-tail-end', 3, leftX, topY + 340, { id: 'p-brk' }),
      makeProbe('dossier-cont-prose-end', 3, leftX, topY + 340, { id: 'p-brk' }),
      makeProbe('dossier-events-start', 3, leftX, topY + 350, { id: 'p-brk' }),
      makeProbe('dossier-events-end', 3, leftX, topY + 390, { id: 'p-brk' }),
      makeProbe('dossier-stub-start', 3, leftX, topY + 392, { id: 'p-brk' }),
      makeProbe('dossier-stub-end', 3, leftX, topY + 398, { id: 'p-brk' }),
      makeProbe('dossier-end', 3, leftX, topY + 400, { id: 'p-brk' }),
      // Extra excluded person and unknown-id probe
      makeProbe('dossier-opener-start', 4, leftX, topY, { id: 'p-excl', name: 'Excluded' }),
      makeProbe('dossier-end', 4, leftX, topY + 40, { id: 'p-unknown' }),
    ];
    const adj3 = computeContinuationTailAdjustments(
      case3Probes,
      'us-letter-landscape',
      120,
      new Set(['p-excl'])
    );
    expect(adj3.contColBreakIndexByPersonId['p-brk']).toBe(4);
    expect(adj3.contColBreakIndexByPersonId['p-excl']).toBeUndefined();
  });

  it('covers typstEmitter drop-cap mixed inline runs, italic citation kerning, and circa subheadings', () => {
    const vol = makeVolume({
      chapters: [
        {
          id: 'ch-1',
          number: 1,
          title: 'Early Generations',
          people: [
            makeDossier({
              id: 'p-dc',
              registerNumber: '1',
              displayName: 'Sidney Jones',
              narrativeBlocks: [
                {
                  kind: 'heading',
                  plainText: 'Early Years c. 1850 (1848–1862)',
                  runs: [{ kind: 'text', text: 'Early Years c. 1850 (1848–1862)' }],
                },
                {
                  kind: 'paragraph',
                  dropCap: true,
                  mentionedPlaceIds: ['plc-1'],
                  plainText:
                    'Sidney Jones settled in Cedar County alongside his family and recorded deeds in Vol. 2 (Fig. 1).',
                  runs: [
                    { kind: 'text', text: 'Sidney Jones settled in ' },
                    { kind: 'text', text: 'Cedar County', italic: true },
                    { kind: 'cite', citationIndices: [1] },
                    { kind: 'text', text: ', recorded ' },
                    { kind: 'text', text: 'homestead deeds', bold: true },
                    { kind: 'text', text: ' in Vol. 2 — RG 15 12-A 1850–1860 ' },
                    { kind: 'fig-callout', text: '(See Fig. 1)', figNums: [1] },
                    { kind: 'text', text: ' and preserved parish letters.' },
                  ],
                },
                {
                  kind: 'paragraph',
                  plainText: 'Follow-up paragraph with italic cite.',
                  runs: [
                    { kind: 'text', text: 'Archival ledger', italic: true },
                    { kind: 'cite', citationIndices: [2] },
                    { kind: 'text', text: ' confirms the transfer.' },
                  ],
                },
              ],
            }),
          ],
        },
      ],
    });
    const ir = makeIr({
      title: 'Alder Chronicle',
      volumes: [vol],
    });
    const out = emitTypstVolumeFromIr(ir, vol, {
      trimPreset: 'quarto-8.5x11',
      resolveMediaPath: ALWAYS_RESOLVE_MEDIA,
    });
    expect(out).toContain('#kin-dropcap("S"');
    expect(out).toContain('#h(0.05em)');
    expect(out).toContain('#emph[c.]');
  });
});

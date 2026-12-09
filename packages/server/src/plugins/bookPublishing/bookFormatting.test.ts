import { compileArchive, type Person, parseKinloomConfig, type SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  bindNonBreakingJoins,
  buildPersonIndexName,
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  cleanPersonDisplayName,
  cleanPlateTitle,
  compressPageRanges,
  formatArchivalDate,
  formatBindingProse,
  formatCompactNoteRefs,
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
  restoreNordicPlaceDiacritics,
  splitPlateTitleAndContext,
  stripMarkdownLinksAndImages,
  stripMarkdownToPlain,
  toRomanLower,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import { formatBranchLegendLabel } from './bookPlates.js';
import { compileArchivalBook } from './compiler.js';

describe('bookFormatting pure typography and archival formatting helpers', () => {
  it('handles Roman numerals, pluralize, coordinates, binding, and paper stock prose', () => {
    expect(toRomanUpper(1994)).toBe('MCMXCIV');
    expect(toRomanLower(4)).toBe('iv');
    expect(pluralize(1, 'folio')).toBe('1 folio');
    expect(pluralize(3, 'folio')).toBe('3 folios');
    expect(pluralize(2, 'entry', 'entries')).toBe('2 entries');
    expect(formatCoordinates(42.5, -85.25)).toBe('42.50° N, 85.25° W');
    expect(formatCoordinates(-33.86, 151.2)).toBe('33.86° S, 151.20° E');
    expect(formatBindingProse('hardcover-casewrap-matte')).toContain('Matte');
    expect(formatBindingProse('hardcover-casewrap-glossy')).toContain('Glossy');
    expect(formatPaperStockProse('80lb-coated-white-color')).toContain('80');
    expect(formatPaperStockProse('60lb-uncoated-white-color')).toContain('60');
  });

  it('binds non-breaking joins and releases chained or overly long NBSP runs', () => {
    expect(bindNonBreakingJoins('')).toBe('');
    expect(bindNonBreakingJoins('p. 14 and 80 acres')).toBe('p.\u00A014 and 80\u00A0acres');
    expect(bindNonBreakingJoins('word—\u00A0next')).toBe('word— next');
    expect(bindNonBreakingJoins('42°\u00A052\'\u00A014"\u00A0N')).toBe('42°\u00A052\' 14"\u00A0N');
    expect(bindNonBreakingJoins('superlongprefixtoken\u00A012345')).toBe('superlongprefixtoken 12345');
  });

  it('typographizes quotes, dashes, primes, coordinates, URIs, and slash compounds', () => {
    expect(typographize('')).toBe('');
    expect(typographize("42° 52' 14\" N and 85° 51.4' W")).toContain('42° 52\' 14" N');
    expect(typographize('52\' 14" N and 5\' 10" and 8\' × 10\' and 4" × 5"')).toContain("8' × 10'");
    expect(typographize("See https://archive.example.com/1880-1890?a=b for '98 notes...")).toContain(
      'https://archive.example.com/1880-1890?a=b'
    );
    expect(typographize('1880/1890 and GrandRapids/Hudsonville')).toContain('GrandRapids/\u200BHudsonville');
  });

  it('formats archival EDTF dates and long prose dates across edge cases', () => {
    expect(formatArchivalDate(null)).toBe('');
    expect(formatArchivalDate('   ')).toBe('');
    expect(formatArchivalDate('1880-05-12/1892-07')).toBe('12 May 1880–July 1892');
    expect(formatArchivalDate('../1850-03-04?')).toBe('Before 4 March 1850 (uncertain)');
    expect(formatArchivalDate('1850-03~/..')).toBe('After March 1850');
    expect(formatArchivalDate('1850~?')).toBe('c.\u00A01850?');
    expect(formatArchivalDate('1850-13-40')).toBe('1850–13-40');
    expect(formatArchivalDate('undated note')).toBe('undated note');

    expect(formatLongProseDate('2026-04-09T12:00:00Z')).toBe('April 9, 2026');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');
    expect(formatLongProseDate('2026-13-01')).toBe('2026-13-01');
  });

  it('cleans provenance, captions, Nordic diacritics, and long archival tokens', () => {
    expect(cleanArchivalProvenance('')).toBe('');
    expect(
      cleanArchivalProvenance(
        'County Clerk (Public Domain — PD-US) via Wikimedia Commons; Source: https://archive.example.com/x; (src_123); image scan_01.jpg; *italic* -> Box 4; verylongunbreakablearchivalidentifierstring1234567890'
      )
    ).toContain('\u200B');
    expect(
      cleanArchivalCaptionText("Portrait ('Sidney') (LCCN 12345); all subjects confirmed deceased.")
    ).toBe('Portrait (“Sidney”)');
    expect(restoreNordicPlaceDiacritics('Alvsborgs lan, Orebro lan, Terjarv')).toBe(
      'Älvsborgs län, Örebro län, Terjärv'
    );
    expect(cleanPersonDisplayName('Sidney Jones (1850)')).toBe('Sidney Jones');
    expect(cleanPlateTitle('Deed scan (LCCN 999)')).toBe('Deed scan');
  });

  it('splits verbose plate titles and context across sentence, comma, colon, word, and hard-cut boundaries', () => {
    expect(splitPlateTitleAndContext('Short title', 50)).toEqual({ title: 'Short title', context: '' });
    expect(
      splitPlateTitleAndContext(
        'Homestead Deed of Sidney Jones: Recorded at Springfield County Courthouse in 1884 with full survey',
        45
      )
    ).toEqual({
      title: 'Homestead Deed of Sidney Jones',
      context: 'Recorded at Springfield County Courthouse in 1884 with full survey',
    });
    expect(
      splitPlateTitleAndContext(
        'Homestead Deed of Sidney Jones. Recorded at Springfield County Courthouse in 1884 with full survey',
        45
      )
    ).toEqual({
      title: 'Homestead Deed of Sidney Jones',
      context: 'Recorded at Springfield County Courthouse in 1884 with full survey',
    });
    expect(
      splitPlateTitleAndContext(
        'Homestead Deed of Sidney Jones (Springfield, Illinois), recorded at the courthouse in 1884 with survey',
        65
      )
    ).toEqual({
      title: 'Homestead Deed of Sidney Jones (Springfield, Illinois)',
      context: 'recorded at the courthouse in 1884 with survey',
    });
    const wordSplit = splitPlateTitleAndContext(
      'Homestead Deed of Sidney Jones recorded at Springfield County Courthouse in 1884 without punctuation',
      45
    );
    expect(wordSplit.title.length).toBeLessThanOrEqual(45);
    expect(wordSplit.context.length).toBeGreaterThan(0);

    const hardCut = splitPlateTitleAndContext('A'.repeat(60), 20);
    expect(hardCut.title).toBe('A'.repeat(20));
    expect(hardCut.context).toBe('A'.repeat(40));
  });

  it('deduplicates plate metadata and compresses page ranges', () => {
    expect(
      formatUniquePlateMeta(
        'Studio portrait by Gardner in 1865',
        '1865',
        'Gardner Studio, Find a Grave Memorial 12345, Gardner Studio, Springfield'
      )
    ).toBe('Find a Grave Memorial 12345');
    expect(
      formatUniquePlateMeta('Springfield County Courthouse exterior', '1880', 'Springfield County Courthouse')
    ).toBe('1880');

    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 51, 52, 53, 55], new Set([51]), true)).toBe(
      '10, <strong class="idx-principal">51–53</strong>, 55'
    );
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([5, 2, 3, 4, 9])).toBe('2–5,9');
  });

  it('strips Markdown links/images including malformed brackets and formats inline proof captions', () => {
    expect(stripMarkdownLinksAndImages('plain text')).toBe('plain text');
    expect(stripMarkdownLinksAndImages('See [label](https://archive.example.com) and ![alt](img.png)')).toBe(
      'See label and alt'
    );
    expect(stripMarkdownLinksAndImages('Broken [unclosed bracket')).toBe('Broken [unclosed bracket');
    expect(stripMarkdownLinksAndImages('Broken [label](unclosed paren')).toBe(
      'Broken [label](unclosed paren'
    );
    expect(stripMarkdownLinksAndImages('Empty [](https://archive.example.com) kept')).toBe(
      'Empty [](https://archive.example.com) kept'
    );
    expect(stripMarkdownToPlain('# Heading\n> Quote with **bold** and [^src_1]')).toBe(
      'Heading\nQuote with bold and'
    );

    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('1880 U.S. Census, ED 59-33, p. 12-14.')).toContain('ED 59-33');
    const longSentence =
      'First complete sentence describing the 1880 household census enumeration in Springfield County (confirmed with neighbors). Second sentence adds additional archival provenance notes that exceed the limit.';
    expect(formatInlineProofCaption(longSentence, 125)).toBe(
      'First complete sentence describing the 1880 household census enumeration in Springfield County (confirmed with neighbors).'
    );
    const longSemi =
      'Single long archival census transcription clause covering Springfield County Ward 4 household enumeration; secondary clause continues beyond the character limit';
    expect(formatInlineProofCaption(longSemi, 110)).toBe(
      'Single long archival census transcription clause covering Springfield County Ward\u00A04 household enumeration.'
    );
    const longComma =
      'Single continuous archival description without periods or semicolons, continuing with additional place details, family names, and record metadata beyond the threshold';
    expect(formatInlineProofCaption(longComma, 95)).toMatch(/…$/);
    const shortOverMax =
      'Moderately long single clause without sentence break that is still under 130 chars total';
    expect(formatInlineProofCaption(shortOverMax, 70)).toMatch(/\.$/);
  });

  it('renders Markdown headings, blockquotes, inline proofs, fallback superscripts, and Evidence Explained sources', () => {
    expect(renderMarkdownBlocksWithProofs('   ')).toEqual([]);
    const md = [
      '# Leading H1',
      '',
      '## Early Life ca. 1850',
      '',
      '> Quoted testimony from court ledger (`per_1`, folio 4) [^src_q|med_q]',
      '',
      'Opening paragraph with **bold** and *italic* text.',
    ].join('\n');

    const blocks = renderMarkdownBlocksWithProofs(md, {
      stripLeadingH1: true,
      dropCapFirst: true,
      citeSuperscript: '1',
      resolveFootnote: (id) => (id === 'src_q' ? 2 : null),
    });
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'blockquote', 'paragraph']);
    expect(blocks[1]?.proofRefs).toEqual([{ sourceId: 'src_q', mediaId: 'med_q', footnoteNum: 2 }]);
    expect(blocks[2]?.html).toContain('bio-para-opening');

    const htmlParagraphs = renderMarkdownParagraphsHtml('Plain paragraph without inline cites.', {
      citeSuperscript: '4',
    });
    expect(htmlParagraphs[0]).toContain('<sup class="cite-ref">4</sup>');

    const src: SourceRecord = {
      id: 'src_1',
      source_type: 'census',
      citation:
        '1880 U.S. Federal Census, Record Group 64, Shepherdsville, KY: County Press, pp. 10-12, FamilySearch.',
      author: 'Bureau of the Census',
      publisher: 'County Press',
      repository: 'National Archives (NARA)',
    };
    const plain = formatEvidenceExplainedSource(src, false);
    expect(plain.text).toContain('Record Group 29');
    expect(plain.text).toContain('Shepherdsville, Kentucky:');
    const html = formatEvidenceExplainedSource(src, true);
    expect(html.html).toContain('<em>FamilySearch</em>');

    expect(
      isDraftPlaceholderSource({
        id: 'src_draft',
        source_type: 'other',
        citation: 'Compiled demo tree pending primary verification',
      })
    ).toBe(true);
    expect(isDraftPlaceholderSource(src)).toBe(false);

    const person = {
      id: 'p_1',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
    } as Person;
    expect(buildPersonIndexName(person, '1850–1920', true)).toBe('Jones, Sidney (1850–1920)');
    expect(buildPersonIndexName(person, 'Dates unknown', true)).toBe('Jones, Sidney');
    expect(formatConfidenceBadge('confirmed').tier).toBe('confirmed');
    expect(formatConfidenceBadge('medium').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');
    expect(isRenderableImageUri('')).toBe(false);
    expect(isRenderableImageUri('data:image/png;base64,abc')).toBe(true);
    expect(isRenderableImageUri('photo.webp')).toBe(true);
  });

  it('formats branch legend labels and compiles private/proofMarks/bw and empty book editions', () => {
    expect(formatBranchLegendLabel('Jones Line (1750–1980)')).toBe('Jones Line');
    expect(formatBranchLegendLabel('Jones Line (unclosed')).toBe('Jones Line');
    expect(formatBranchLegendLabel('Very Long Historical Lineage Branch Name', 20)).toMatch(/…$/);
    expect(formatBranchLegendLabel('Supercalifragilisticexpialidocious', 16)).toMatch(/…$/);

    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Synthetic Family Archive',
        familyName: 'Jones',
        gedcomSourceName: 'BOOK_COMPILER_BRANCH_TEST',
      },
      branches: [
        {
          id: 'jones_line',
          label: 'Jones Line (1780–2020)',
          surnames: ['Jones'],
          lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
          supportsDirectMode: true,
        },
      ],
    });

    const emptyBundle = compileArchive({
      siteConfig,
      mode: 'public',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    }).bundle;
    const emptyCompiled = compileArchivalBook({
      bundle: emptyBundle,
      siteConfig,
      options: {
        trimPreset: 'quarto-8.5x11',
        edition: 'public',
        paperStock: '60lb-uncoated-white-color',
        binding: 'hardcover-casewrap-matte',
        proofMarks: true,
      },
    });
    expect(emptyCompiled.interiorHtml).toContain('Synthetic Family Archive');
    expect(emptyCompiled.coverHtml).toContain('Synthetic Family Archive');

    const richBundle = compileArchive({
      siteConfig,
      mode: 'private',
      people: [
        {
          id: 'per_gp',
          slug: 'arthur-jones',
          full_name: 'Arthur Jones',
          given_name: 'Arthur',
          surname: 'Jones',
          alt_names: ['Art Jones'],
          sex: 'M',
          is_living: false,
          branch: 'jones_line',
          lineage_group: 'ancestor',
          birth_edtf: '1820-04-10',
          death_edtf: '1892-11-05',
          portrait_url: null,
        },
        {
          id: 'per_gm',
          slug: 'clara-jones',
          full_name: 'Clara Jones',
          given_name: 'Clara',
          surname: 'Jones',
          alt_names: [],
          sex: 'F',
          is_living: false,
          branch: 'jones_line',
          lineage_group: 'ancestor',
          birth_edtf: '1824',
          death_edtf: '1898',
          portrait_url: null,
        },
        {
          id: 'per_p',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: false,
          branch: 'jones_line',
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1855-06-12',
          death_edtf: '1930-09-20',
          portrait_url: null,
        },
        {
          id: 'per_living',
          slug: 'alex-jones',
          full_name: 'Alex Jones',
          given_name: 'Alex',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: true,
          branch: 'jones_line',
          lineage_group: 'descendant',
          birth_edtf: '1992-03-14',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      places: [
        {
          id: 'pl_got',
          slug: 'gothenburg',
          name: 'Gothenburg',
          full_name: 'Gothenburg, Västra Götaland, Sweden',
          place_type: 'town',
          parent_id: null,
          lat: 57.71,
          lng: 11.97,
        },
        {
          id: 'pl_bos',
          slug: 'boston',
          name: 'Boston',
          full_name: 'Boston, Massachusetts',
          place_type: 'town',
          parent_id: null,
          lat: 42.36,
          lng: -71.06,
        },
        {
          id: 'pl_spr',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.78,
          lng: -89.65,
        },
        {
          id: 'pl_addr',
          slug: 'oak-st',
          name: '215 Oak Street',
          full_name: '215 Oak Street, Springfield, Illinois',
          place_type: 'homestead',
          parent_id: 'pl_spr',
          lat: 39.79,
          lng: -89.64,
        },
        {
          id: 'pl_state',
          slug: 'illinois',
          name: 'Illinois',
          full_name: 'Illinois, United States',
          place_type: 'state',
          parent_id: null,
          lat: 40.0,
          lng: -89.0,
        },
      ],
      events: [
        {
          id: 'evt_eu',
          title: 'Baptized in Gothenburg',
          summary: 'Early parish record in Gothenburg',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1750-05-01',
          place_id: 'pl_got',
          participants: [{ person_id: 'per_gp', role: 'primary' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
        {
          id: 'evt_b',
          title: 'Arrived in Boston',
          summary: 'Arrival of Arthur Jones in Boston',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1820-04-10',
          place_id: 'pl_bos',
          participants: [{ person_id: 'per_gp', role: 'primary' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
        {
          id: 'evt_m',
          title: 'Moved to Springfield',
          summary: 'Family settled in Springfield, Illinois',
          scope: 'personal',
          event_kind: 'residence_anchor',
          edtf_date: '1855',
          place_id: 'pl_spr',
          participants: [
            { person_id: 'per_gp', role: 'primary' },
            { person_id: 'per_gm', role: 'primary' },
            { person_id: 'per_p', role: 'primary' },
          ],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
        {
          id: 'evt_addr',
          title: 'Resided at 215 Oak Street',
          summary: 'Family residence on Oak Street',
          scope: 'personal',
          event_kind: 'residence_anchor',
          edtf_date: '1880',
          place_id: 'pl_addr',
          participants: [{ person_id: 'per_p', role: 'primary' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ],
      sources: [
        {
          id: 'src_1',
          source_type: 'census',
          citation: '1860 U.S. Federal Census, Sangamon County, Illinois, Springfield, p. 42.',
          repository: 'National Archives',
        },
      ],
      narratives: [
        {
          id: 'nar_1',
          slug: 'arthur-jones-bio',
          title: 'Arthur Jones',
          summary: 'Biography of Arthur Jones',
          subject_person_id: 'per_gp',
          person_ids: ['per_gp'],
          place_ids: ['pl_spr'],
          event_ids: ['evt_b'],
          source_ids: ['src_1'],
          body_md:
            '## Early Years\n\n> Remembered for his careful ledger keeping.\n\nArthur moved west in 1855. [^src_1]',
        },
      ],
      media: [
        {
          id: 'med_1',
          kind: 'document_scan',
          caption: '1860 U.S. Federal Census sheet for Springfield household',
          file: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          person_ids: ['per_gp', 'per_p'],
          source_id: 'src_1',
        },
      ],
      kinship: [
        { from: 'per_gp', to: 'per_gm', relation: 'spouse' },
        { from: 'per_gp', to: 'per_p', relation: 'parent' },
        { from: 'per_gm', to: 'per_p', relation: 'parent' },
        { from: 'per_p', to: 'per_living', relation: 'parent' },
      ],
    }).bundle;

    const privateBook = compileArchivalBook({
      bundle: richBundle,
      siteConfig,
      options: {
        trimPreset: 'trade-6x9',
        edition: 'private',
        includeLiving: true,
        allowLivingPortraits: true,
        paperStock: '60lb-uncoated-white-color',
        binding: 'hardcover-casewrap-matte',
        proofMarks: true,
        dedication: 'For future generations of the Jones family.',
        subtitle: 'Private Family Edition',
      },
    });
    expect(privateBook.interiorHtml).toContain('Alex Jones');
    expect(privateBook.interiorHtml).toContain('For future generations');
    expect(privateBook.coverHtml).toContain('Private Family Edition');
  });
});

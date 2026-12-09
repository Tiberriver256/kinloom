import type { Person, SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  bindNonBreakingJoins,
  buildPersonIndexName,
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  cleanPersonDisplayName,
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

describe('bookFormatting pure helpers', () => {
  it('covers Roman numerals, pluralization, non-breaking joins, and typographize branches', () => {
    expect(toRomanUpper(1994)).toBe('MCMXCIV');
    expect(toRomanLower(42)).toBe('xlii');
    expect(pluralize(1, 'person', 'people')).toBe('1 person');
    expect(pluralize(3, 'person', 'people')).toBe('3 people');
    expect(pluralize(2, 'record')).toBe('2 records');

    expect(bindNonBreakingJoins('')).toBe('');
    // Releases chained NBSPs and long >18-char bound runs
    expect(bindNonBreakingJoins('42°\u00A052\u00A014\u00A0N and SuperLongIdentifier\u00A0Tail')).toContain(
      ' '
    );
    expect(bindNonBreakingJoins('p. 14, c. 1850, § 2, 80 acres')).toContain('p.\u00A014');

    expect(typographize('')).toBe('');
    // Protects URIs, ARKs, DOIs, DMS coordinates (with & without seconds), measurements, and dimension pairs
    const geo = typographize(
      "See https://example.com/1850-1860 and ark:/61903/1:1:ABCD-1234 at 42° 52' 14\" N, 85° 51.4' W, 52' 14\" N, 5' 10\", 8' × 10', 4\" × 5\" and Grand Rapids/Hudsonville or 1850/1860"
    );
    expect(geo).toContain('https://example.com/1850-1860');
    expect(geo).toContain('ark:/61903/1:1:ABCD-1234');
    expect(geo).toContain('42° 52\' 14" N');
    expect(geo).toContain("85° 51.4' W");
    expect(geo).toContain("8' × 10'");
    expect(geo).toContain('4" × 5"');
    expect(geo).toContain('Rapids/\u200BHudsonville');
  });

  it('covers archival dates, coordinates, binding/paper prose, provenance, and Nordic diacritics', () => {
    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate(null)).toBe('');
    expect(formatArchivalDate('1850-03-14/1860-07')).toBe('14 March 1850–July 1860');
    expect(formatArchivalDate('../1850-03-14?')).toBe('Before 14 March 1850 (uncertain)');
    expect(formatArchivalDate('1850-03?/..')).toBe('After March 1850 (uncertain)');
    expect(formatArchivalDate('~1850?')).toBe('c.\u00A01850?');
    expect(formatArchivalDate('1850-99-99')).toContain('1850');
    expect(formatArchivalDate('spring 1850')).toBe('spring 1850');

    expect(formatLongProseDate('2026-04-05T12:00:00Z')).toBe('April 5, 2026');
    expect(formatLongProseDate('2026-99-01')).toBe('2026-99-01');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');

    expect(formatCoordinates(42.96, -85.66)).toBe('42.96° N, 85.66° W');
    expect(formatCoordinates(-33.86, 151.21)).toBe('33.86° S, 151.21° E');

    expect(formatBindingProse('hardcover-casewrap-matte')).toContain('Matte');
    expect(formatBindingProse('hardcover-casewrap-glossy')).toContain('Glossy');
    expect(formatPaperStockProse('80lb-coated-white-color')).toContain('80');
    expect(formatPaperStockProse('60lb-uncoated-white-color')).toContain('60');

    expect(cleanPersonDisplayName('Thomas Tad Lincoln (1853)')).toContain('Tad');
    expect(cleanArchivalProvenance('')).toBe('');
    expect(
      cleanArchivalProvenance(
        'County Archives (src_123) via Wikimedia Commons superlongunbreakablearchivalidentifierstring1234567890'
      )
    ).toContain('\u200B');
    expect(cleanArchivalCaptionText("Portrait ('Cabinet Card') (LCCN 12345).")).toContain('Cabinet Card');
    expect(restoreNordicPlaceDiacritics('Alvsborgs lan, Orebro lan, Terjarv')).toBe(
      'Älvsborgs län, Örebro län, Terjärv'
    );
  });

  it('covers splitPlateTitleAndContext and formatUniquePlateMeta branches', () => {
    expect(splitPlateTitleAndContext(undefined, 92)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short caption', 92)).toEqual({ title: 'Short caption', context: '' });

    // Colon separator split
    const colonSplit = splitPlateTitleAndContext(
      'Homestead Patent Record: Issued at the Land Office in Springfield to Abraham Lincoln in 1854.',
      40
    );
    expect(colonSplit.title).toBe('Homestead Patent Record');
    expect(colonSplit.context).toContain('Issued');

    // Sentence split skipping unbalanced parens and abbreviations
    const sentenceSplit = splitPlateTitleAndContext(
      'Portrait of Dr. Samuel Lincoln (taken in Boston. Mass. circa 1855) standing by the porch. Additional notes follow here.',
      95
    );
    expect(sentenceSplit.title).toContain('standing by the porch');
    expect(sentenceSplit.context).toContain('Additional notes');

    // Comma split fallback
    const commaSplit = splitPlateTitleAndContext(
      'Archival land survey plat of the western creek valley, drawn in ink on linen cloth for county filing records',
      60
    );
    expect(commaSplit.title).toBe('Archival land survey plat of the western creek valley');
    expect(commaSplit.context).toContain('drawn in ink');

    // Word-boundary fallback (no clause punctuation)
    const spaceSplit = splitPlateTitleAndContext(
      'Archival photographic portrait showing the entire homestead family standing together outdoors in autumn light',
      50
    );
    expect(spaceSplit.title.length).toBeLessThanOrEqual(50);
    expect(spaceSplit.context.length).toBeGreaterThan(0);

    // Hard-slice fallback (no spaces at all)
    const hardSplit = splitPlateTitleAndContext('A'.repeat(120), 40);
    expect(hardSplit.title).toHaveLength(40);
    expect(hardSplit.context).toHaveLength(80);

    // formatUniquePlateMeta: strips duplicate photographer credit, Find a Grave studio echo, and duplicate prefix
    expect(
      formatUniquePlateMeta(
        'Portrait by Alexander Gardner, 1860s',
        '1863-11-08',
        'Alexander Gardner, Library of Congress Prints Division'
      )
    ).toBe('Library of Congress Prints Division');
    expect(
      formatUniquePlateMeta(
        'Headstone at Oakwood Cemetery',
        '1890',
        'Find a Grave Memorial 12345, Oakwood Cemetery, Springfield'
      )
    ).toBe('1890 · Find a Grave Memorial 12345');
    expect(
      formatUniquePlateMeta(
        'Library of Congress Prints and Photographs Division',
        null,
        'Library of Congress Prints and Photographs Division'
      )
    ).toBe('');
  });

  it('covers compressPageRanges, stripMarkdownLinksAndImages, formatInlineProofCaption, and renderMarkdownBlocksWithProofs', () => {
    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 51, 52, 53, 54], new Set([51]), true)).toBe(
      '10, <strong class="idx-principal">51–54</strong>'
    );

    expect(stripMarkdownLinksAndImages('plain text')).toBe('plain text');
    expect(stripMarkdownLinksAndImages('unclosed [bracket')).toBe('unclosed [bracket');
    expect(stripMarkdownLinksAndImages('unclosed [link](https://example.com')).toBe(
      'unclosed [link](https://example.com'
    );
    expect(stripMarkdownLinksAndImages('![alt](img.png) and [label](url) and [](url) and [bare]')).toBe(
      'alt and label and [](url) and [bare]'
    );
    expect(stripMarkdownToPlain('# Heading\n> Quote with *emphasis* [^src_1]')).toContain('Heading');

    // formatInlineProofCaption branches
    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('Short proof caption.')).toBe('Short proof caption.');
    // Sentence boundary (skipping open paren)
    const sentCap = formatInlineProofCaption(
      '1880 U.S. Federal Census entry for the Gillman household (ED 59-33, p. 12. sheet A) in Kent County. Second sentence describes neighbors and additional census enumeration details that exceed the maximum character budget for print captions.',
      130
    );
    expect(sentCap.endsWith('.')).toBe(true);
    // Semicolon fallback
    const semiCap = formatInlineProofCaption(
      '1880 U.S. Federal Census enumeration for the Gillman household in Kent County, Michigan; additional unpunctuated continuation words that run well past the limit without a period anywhere inside the string',
      110
    );
    expect(semiCap.endsWith('.')).toBe(true);
    // Comma/space/ellipsis truncation
    const truncCap = formatInlineProofCaption(
      'Archival county deed book entry recording the transfer of eighty acres of timberland in western Michigan, signed by both parties before witnesses and recorded in the register of deeds office',
      140
    );
    expect(truncCap.endsWith('…')).toBe(true);

    // renderMarkdownBlocksWithProofs & renderMarkdownParagraphsHtml
    expect(renderMarkdownBlocksWithProofs('   ')).toEqual([]);
    const htmlBlocks = renderMarkdownParagraphsHtml(
      '# Ignored Title\n\n## Early Life ca. 1850\n\n> Quoted letter (`src_1`, p. 2) with **bold** and *italic* [^src_1|med_1]\n\nSecond paragraph without inline ref.\n\n',
      {
        stripLeadingH1: true,
        dropCapFirst: true,
        resolveFootnote: (id) => (id === 'src_1' ? 1 : null),
      }
    );
    expect(htmlBlocks[0]).toContain('<h4 class="bio-subhead">');
    expect(htmlBlocks[1]).toContain('<blockquote class="bio-blockquote">');
    expect(htmlBlocks[1]).toContain('<sup class="cite-ref">1</sup>');
    expect(htmlBlocks[2]).toContain('bio-para-opening');

    // Fallback citeSuperscript when no inline footnotes exist
    const fallbackBlocks = renderMarkdownBlocksWithProofs('Plain paragraph.', {
      citeSuperscript: '4',
    });
    expect(fallbackBlocks[0]?.html).toContain('<sup class="cite-ref">4</sup></p>');
  });

  it('covers formatEvidenceExplainedSource, draft placeholder check, index name, confidence, image URI, and compact note refs', () => {
    const censusSrc: SourceRecord = {
      id: 'src_c',
      citation:
        '1880 U.S. Federal Census, Record Group 64, Shepherdsville, KY: Library of Virginia, Library of Virginia.',
      author: 'National Archives',
      publisher: 'Library of Congress',
      source_type: 'census',
      repository: 'Library of Virginia',
      url: null,
      has_primary_source: true,
    };
    const plain = formatEvidenceExplainedSource(censusSrc, false);
    expect(plain.text).toContain('Record Group 29');
    expect(plain.text).toContain('Kentucky:');

    const bookSrc: SourceRecord = {
      id: 'src_b',
      citation:
        'Jane Historian, Annals of the Western Frontier (Boston: Archival Press, 1892), New York Times.',
      author: null,
      publisher: null,
      source_type: 'book',
      repository: 'National Archives (NARA)',
      url: null,
      has_primary_source: true,
    };
    const asHtml = formatEvidenceExplainedSource(bookSrc, true);
    expect(asHtml.html).toContain('<em>New York Times</em>');
    expect(asHtml.html).toContain('<em>Annals of the Western Frontier</em>');

    expect(
      isDraftPlaceholderSource({
        ...bookSrc,
        citation: 'Pending primary verification from local research queue',
      })
    ).toBe(true);
    expect(isDraftPlaceholderSource(bookSrc)).toBe(false);

    const pWithSurname = { full_name: 'John Smith', given_name: 'John', surname: 'Smith' } as Person;
    const pNoSurname = { full_name: 'Mononym', given_name: 'Mononym', surname: '' } as Person;
    expect(buildPersonIndexName(pWithSurname, '1800–1870', true)).toBe('Smith, John (1800–1870)');
    expect(buildPersonIndexName(pNoSurname, 'Dates unknown', true)).toBe('Mononym');

    expect(formatConfidenceBadge('confirmed').tier).toBe('confirmed');
    expect(formatConfidenceBadge('medium').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');
    expect(formatConfidenceBadge(undefined).tier).toBe('confirmed');

    expect(isRenderableImageUri(null)).toBe(false);
    expect(isRenderableImageUri('data:image/png;base64,abc')).toBe(true);
    expect(isRenderableImageUri('http://example.com/a')).toBe(true);
    expect(isRenderableImageUri('https://example.com/a')).toBe(true);
    expect(isRenderableImageUri('/media/a.jpg')).toBe(true);
    expect(isRenderableImageUri('photo.webp')).toBe(true);
    expect(isRenderableImageUri('doc.pdf')).toBe(false);

    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([74, 93, 104, 105, 107, 108, 109])).toBe('74,93,104–105,107–109');
  });
});

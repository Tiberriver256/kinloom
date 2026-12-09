import type { Person, SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  bindNonBreakingJoins,
  buildPersonIndexName,
  cleanPlateTitle,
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
  renderMarkdownParagraphsHtml,
  splitPlateTitleAndContext,
  typographize,
} from './bookFormatting.js';

describe('bookFormatting branch coverage', () => {
  it('covers typographize DMS primes, dimension pairs, slash-wrapping, and protected URIs', () => {
    expect(typographize('')).toBe('');
    // DMS with seconds and without seconds
    expect(typographize(`42° 52' 14" N and 85° 51.4' W`)).toContain(`42° 52' 14" N`);
    expect(typographize(`85° 51.4' W`)).toContain(`85° 51.4' W`);
    // Dimension pairs with single quotes and double quotes
    expect(typographize(`8' × 10' and 4" by 5"`)).toContain(`8' × 10'`);
    expect(typographize(`4" by 5"`)).toContain(`4" by 5"`);
    // Slash compounds: short (<12), numeric-only, protected URI, and long compound
    expect(
      typographize('a/b 1860/1865 https://archive.example.com/1860-1865 GrandRapids/Hudsonville')
    ).toContain('GrandRapids/\u200BHudsonville');
    expect(typographize('https://archive.example.com/1860-1865')).toBe(
      'https://archive.example.com/1860-1865'
    );
    // bindNonBreakingJoins releasing nbsp when compound exceeds 18 chars or chains
    expect(bindNonBreakingJoins('')).toBe('');
    expect(bindNonBreakingJoins('42°\u00A052\'\u00A014"\u00A0N')).toBe('42°\u00A052\' 14"\u00A0N');
    expect(bindNonBreakingJoins('SuperLongArchivalPrefix\u00A0123456')).toBe(
      'SuperLongArchivalPrefix 123456'
    );
  });

  it('covers formatArchivalDate ranges, bounds, approximations, uncertainties, and fallbacks', () => {
    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate('1860/1865')).toBe('1860–1865');
    expect(formatArchivalDate('1860/')).toBe('1860/');
    expect(formatArchivalDate('../1860-05-12')).toBe('Before 12 May 1860');
    expect(formatArchivalDate('1860-05-12/..')).toBe('After 12 May 1860');
    expect(formatArchivalDate('1860-05-12~?')).toBe('c.\u00A012 May 1860 (uncertain)');
    expect(formatArchivalDate('1860-05?')).toBe('May 1860 (uncertain)');
    expect(formatArchivalDate('1860?')).toBe('1860?');
    expect(formatArchivalDate('1860-13-45')).toBe('1860–13-45');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');
    expect(formatLongProseDate('1860-99-01')).toBe('1860-99-01');
  });

  it('covers splitPlateTitleAndContext across sentence, comma, colon/em-dash, unbalanced parens, word-wrap, and hard-slice', () => {
    expect(splitPlateTitleAndContext(undefined, 92)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short plate (LCCN 12345)', 92)).toEqual({
      title: 'Short plate',
      context: '',
    });

    // Colon separator with unbalanced parens skipped, then valid colon split
    const colonCap =
      'Portrait of Sidney Jones (taken in Springfield: Illinois) — Seated studio photograph from the county archive collection.';
    const colonSplit = splitPlateTitleAndContext(colonCap, 70);
    expect(colonSplit.title).toContain('Portrait of Sidney Jones');
    expect(colonSplit.context.length).toBeGreaterThan(0);

    // Sentence split ('. ') skipping early abbreviation and honoring maxTitleChars
    const sentenceCap =
      'St. Clair County Court House. Built in 1854 and photographed during the autumn county fair with local residents gathered outside.';
    const sentenceSplit = splitPlateTitleAndContext(sentenceCap, 40);
    expect(sentenceSplit.title).toBe('St. Clair County Court House');
    expect(sentenceSplit.context).toContain('Built in 1854');

    // Sentence split where first match is before minTitleChars and second is beyond maxTitleChars
    const earlyAndLateSentence =
      'A. Very long single clause without punctuation until far beyond the allowed maximum title width. Trailing sentence here.';
    const earlyLateRes = splitPlateTitleAndContext(earlyAndLateSentence, 50);
    expect(earlyLateRes.title.length).toBeLessThanOrEqual(50);
    expect(earlyLateRes.context.length).toBeGreaterThan(0);

    // Comma split skipping unbalanced parens
    const commaCap =
      'Family Homestead in Sangamon County, Illinois (original barn, south pasture) along the creek road near Springfield';
    const commaSplit = splitPlateTitleAndContext(commaCap, 55);
    expect(commaSplit.title).toBe('Family Homestead in Sangamon County');
    expect(commaSplit.context).toContain('Illinois');

    // Space fallback and hard-slice fallback when there are no spaces
    const noPunctuation =
      'Continuous unpunctuated archival description of the courthouse ledger folio preserved in Springfield Illinois';
    const spaceRes = splitPlateTitleAndContext(noPunctuation, 40);
    expect(spaceRes.title.length).toBeLessThanOrEqual(40);
    expect(spaceRes.context.length).toBeGreaterThan(0);

    const noSpaces = 'A'.repeat(120);
    const hardRes = splitPlateTitleAndContext(noSpaces, 40);
    expect(hardRes.title).toBe('A'.repeat(40));
    expect(hardRes.context).toBe('A'.repeat(80));

    expect(cleanPlateTitle('Caption (LCCN 20012345)')).toBe('Caption');
  });

  it('covers formatUniquePlateMeta Find a Grave trimming and provenance deduplication', () => {
    const fgMatch = formatUniquePlateMeta(
      'Portrait by Brady in 1860s',
      '1863',
      'Find a Grave Memorial 12345, Brady Studio, Washington, DC'
    );
    expect(fgMatch).toBe('Find a Grave Memorial 12345');

    const fgNoMatch = formatUniquePlateMeta(
      'Courthouse exterior in Springfield',
      '1863',
      'Find a Grave Memorial 12345, Gardner Studio, Washington, DC'
    );
    expect(fgNoMatch).toContain('Gardner Studio');

    const duplicateProv = formatUniquePlateMeta(
      'Courtesy of Library of Congress Prints Division',
      undefined,
      'Library of Congress Prints Division'
    );
    expect(duplicateProv).toBe('');
  });

  it('covers compressPageRanges and formatCompactNoteRefs edge cases', () => {
    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 11, 12, 15], new Set([10]), true)).toBe(
      '<strong class="idx-principal">10–12</strong>, 15'
    );
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([5])).toBe('5');
    expect(formatCompactNoteRefs([1, 2, 3, 7, 9, 10])).toBe('1–3,7,9–10');
  });

  it('covers formatInlineProofCaption truncation across empty, sentence, semicolon, comma, space, and hard cut', () => {
    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('   ')).toBe('');

    // Long unbreakable token inside caption triggers softWrapLongArchivalTokens chunking
    const longToken = `Record ${'abcdefghij1234567890abcdefghij'.repeat(2)} preserved`;
    expect(formatInlineProofCaption(longToken, 340)).toContain('\u200B');

    // Sentence boundary truncation skipping sentence inside parens and beyond maxChars
    const sentenceLong =
      'First complete archival sentence describing the 1860 census household (see Note 1. continued here). Second sentence describing the farmstead in Sangamon County. Third very long trailing sentence that pushes the overall length well past the maximum character limit.';
    const sentOut = formatInlineProofCaption(sentenceLong, 170);
    expect(sentOut.endsWith('.')).toBe(true);
    expect(sentOut.length).toBeLessThanOrEqual(175);

    // Semicolon fallback when no sentence boundary >= 55
    const semiLong =
      'Single extended archival ledger entry recording eighty acres in Sangamon County; transferred to Sidney Jones in autumn of 1858 and recorded in Deed Book Four without further annotations';
    const semiOut = formatInlineProofCaption(semiLong, 120);
    expect(semiOut).toContain('Sangamon County.');

    // Short-enough bypass (cleaned.length <= Math.max(maxChars, 130))
    const shortBypass = 'A'.repeat(110);
    expect(formatInlineProofCaption(shortBypass, 80)).toContain('.');

    // Comma fallback
    const commaLong = `${'Word '.repeat(18)}, ${'more archival detail '.repeat(10)}`;
    expect(formatInlineProofCaption(commaLong, 140).endsWith('…')).toBe(true);

    // Space fallback and hard-limit fallback (no spaces)
    const spaceLong = 'word '.repeat(50);
    expect(formatInlineProofCaption(spaceLong, 140).endsWith('…')).toBe(true);

    const solidLong = 'X'.repeat(220);
    expect(formatInlineProofCaption(solidLong, 140).endsWith('…')).toBe(true);
  });

  it('covers renderMarkdownBlocksWithProofs inline footnotes, stripLeadingH1, blockquotes, and empty blocks', () => {
    expect(renderMarkdownBlocksWithProofs('   ')).toEqual([]);

    const md = [
      '# Leading Title',
      '',
      '## Early Years (ca. 1850)',
      '',
      '> Quoted entry[^src_1|med_1][^src_2|]',
      '',
      '`per_hidden_only`',
      '',
      'Paragraph with **bold**, *italic*, and unresolved[^src_missing] plus resolved[^src_1].',
    ].join('\n');

    const blocks = renderMarkdownBlocksWithProofs(md, {
      stripLeadingH1: true,
      dropCapFirst: true,
      citeSuperscript: '99',
      resolveFootnote: (id) => (id === 'src_1' ? 4 : null),
    });

    expect(blocks.some((b) => b.kind === 'heading')).toBe(true);
    expect(blocks.some((b) => b.kind === 'blockquote')).toBe(true);
    expect(blocks.some((b) => b.kind === 'paragraph' && b.html.includes('bio-para-opening'))).toBe(true);

    // Fallback citeSuperscript when no inline footnotes resolve
    const htmls = renderMarkdownParagraphsHtml('Plain paragraph[^src_none]', {
      citeSuperscript: '12',
      resolveFootnote: () => null,
    });
    expect(htmls[0]).toContain('<sup class="cite-ref">12</sup>');
  });

  it('covers formatEvidenceExplainedSource deduplication and HTML italicization plus helper predicates', () => {
    const src: SourceRecord = {
      id: 'src_test',
      citation: '1860 U.S. Census, Record Group 64, NARA, Library of Congress, Library of Virginia',
      source_type: 'census',
      author: 'Alex Garcia',
      publisher: 'National Archives and Records Administration',
      repository: 'Library of Virginia',
    };
    const formatted = formatEvidenceExplainedSource(src, true);
    expect(formatted.text).toContain('Record Group 29');
    expect(formatted.text).toContain('Alex Garcia');
    expect(formatted.text).not.toContain('National Archives and Records Administration');

    const locSrc: SourceRecord = {
      id: 'src_loc',
      citation:
        'Alex Garcia, History of Sangamon County (Springfield: State Press, 1881), Library of Congress',
      source_type: 'book',
      repository: 'Library of Congress Prints',
    };
    const locHtml = formatEvidenceExplainedSource(locSrc, true);
    expect(locHtml.html).toContain('<em>History of Sangamon County</em>');

    expect(
      isDraftPlaceholderSource({
        id: 'src_draft',
        citation: 'Pending primary verification',
        source_type: 'other',
      })
    ).toBe(true);

    const person: Person = {
      id: 'p_1',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'X',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1850',
      death_edtf: '1920',
      birth_year: 1850,
      death_year: 1920,
      event_count: 0,
      primary_place_id: null,
      portrait_url: null,
    };
    expect(buildPersonIndexName(person, '1850–1920', true)).toBe('Jones, Sidney (1850–1920)');
    expect(buildPersonIndexName({ ...person, surname: '' }, 'Dates unknown', true)).toBe('Sidney Jones');

    expect(formatConfidenceBadge('confirmed').tier).toBe('confirmed');
    expect(formatConfidenceBadge('inferred').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');

    expect(isRenderableImageUri(null)).toBe(false);
    expect(isRenderableImageUri('data:image/png;base64,abc')).toBe(true);
    expect(isRenderableImageUri('photo.webp')).toBe(true);
  });
});

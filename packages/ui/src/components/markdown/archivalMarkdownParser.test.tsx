// @vitest-environment jsdom
import type { Person, Place, Pronunciation } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ArchivalMarkdown } from '../ArchivalMarkdown.js';
import {
  buildEntityRenderContext,
  createInlineMarkdownTokenRegex,
  extractArchivalMarkdownPlainText,
  formatNarrativeDateSpan,
  isSafeLinkHref,
  parseMarkdownBlocks,
} from './archivalMarkdownParser.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderMarkdown(node: React.ReactElement): { container: HTMLElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(<MemoryRouter>{node}</MemoryRouter>);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('archivalMarkdownParser lookbehind-free Safari compatibility', () => {
  it('parses underscore italics and ignores word-internal underscores identically without regex lookbehind', () => {
    expect(createInlineMarkdownTokenRegex().source).not.toMatch(/\(\?<[=!]/);

    expect(extractArchivalMarkdownPlainText('_lead_ and (_paren_) and _tail_')).toBe(
      'lead and (paren) and tail'
    );
    expect(extractArchivalMarkdownPlainText('foo_bar_baz and foo_bar_ baz')).toBe(
      'foo_bar_baz and foo_bar_ baz'
    );
    expect(extractArchivalMarkdownPlainText('foo_bar_ _italic_ and **bold**_emph_')).toBe(
      'foo_bar_ italic and boldemph'
    );
    expect(extractArchivalMarkdownPlainText('foo_bar**bold** _baz_ and a_b *star* d_')).toBe(
      'foo_barbold baz and a_b star d_'
    );

    const { container, unmount } = renderMarkdown(
      <ArchivalMarkdown markdown="_lead_ foo_bar_baz foo_bar_ _baz_ **bold**_emph_ (_paren_) _a_ _b_" />
    );
    try {
      const emTexts = [...container.querySelectorAll('em')].map((el) => el.textContent);
      expect(emTexts).toEqual(['lead', 'baz', 'emph', 'paren', 'a', 'b']);
      expect(container.textContent).toBe('lead foo_bar_baz foo_bar_ baz boldemph (paren) a b');
    } finally {
      unmount();
    }
  });

  it('auto-links entities at boundaries, adjacent punctuation, consecutive mentions, and Unicode words without lookbehind', () => {
    const person: Person = {
      id: 'p_jan',
      slug: 'jan',
      full_name: 'Jan',
      given_name: 'Jan',
      surname: '',
      alt_names: [],
      sex: 'M',
      lineage_group: 'paternal',
      birth_edtf: '1850',
      death_edtf: '1920',
      birth_year: 1850,
      death_year: 1920,
      is_living: false,
      portrait_url: null,
      thumb_url: null,
      media_count: 0,
      event_count: 0,
      primary_place_id: null,
    };
    const place: Place = {
      id: 'pl_goettingen',
      slug: 'goettingen',
      name: 'Göttingen',
      full_name: 'Göttingen, Hanover',
      place_type: 'town',
      parent_id: null,
      lat: 51.53,
      lng: 9.93,
      summary: '',
    };
    const peopleById = new Map<string, Person>([[person.id, person]]);
    const placesById = new Map<string, Place>([[place.id, place]]);

    const ctx = buildEntityRenderContext({
      peopleById,
      placesById,
      linkedPersonIds: ['p_jan'],
      linkedPlaceIds: ['pl_goettingen'],
      hasPronunciation: () => false,
    });
    expect(ctx?.autoRegex).not.toBeNull();
    expect(ctx?.autoRegex?.source).not.toMatch(/\(\?<[=!]/);

    const md = 'Trojan foo_Jan ÉJan Göttingeners. Jan Jan visited (Göttingen) and Göttingen.';
    const { container, unmount } = renderMarkdown(
      <ArchivalMarkdown
        markdown={md}
        peopleById={peopleById}
        placesById={placesById}
        linkedPersonIds={['p_jan']}
        linkedPlaceIds={['pl_goettingen']}
      />
    );
    try {
      expect(container.textContent).toBe(md);
      const links = [...container.querySelectorAll('a')].map((el) => el.textContent);
      expect(links).toEqual(['Jan', 'Göttingen']);
    } finally {
      unmount();
    }

    const nestedMd = '**Jan** visited *Göttingen* and **bold _italic_ Jan** in Göttingen.';
    const first = renderMarkdown(
      <ArchivalMarkdown
        markdown={nestedMd}
        peopleById={peopleById}
        placesById={placesById}
        linkedPersonIds={['p_jan']}
        linkedPlaceIds={['pl_goettingen']}
      />
    );
    const second = renderMarkdown(
      <ArchivalMarkdown
        markdown={nestedMd}
        peopleById={peopleById}
        placesById={placesById}
        linkedPersonIds={['p_jan']}
        linkedPlaceIds={['pl_goettingen']}
      />
    );
    try {
      expect(first.container.innerHTML).toBe(second.container.innerHTML);
      expect([...first.container.querySelectorAll('a')].map((el) => el.textContent)).toEqual([
        'Jan',
        'Göttingen',
      ]);
      expect(ctx?.autoRegex?.lastIndex).toBe(0);
    } finally {
      first.unmount();
      second.unmount();
    }
  });
});

function makePlace(overrides: Partial<Place> & Pick<Place, 'id' | 'name' | 'full_name'>): Place {
  return {
    slug: overrides.id,
    place_type: 'town',
    parent_id: null,
    lat: 51.5,
    lng: 9.9,
    summary: '',
    ...overrides,
  };
}

function makePerson(overrides: Partial<Person> & Pick<Person, 'id' | 'full_name'>): Person {
  return {
    slug: overrides.id,
    given_name: overrides.full_name,
    surname: '',
    alt_names: [],
    sex: 'U',
    lineage_group: 'paternal',
    birth_edtf: '1880',
    death_edtf: '1950',
    birth_year: 1880,
    death_year: 1950,
    is_living: false,
    portrait_url: null,
    thumb_url: null,
    media_count: 0,
    event_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

describe('buildEntityRenderContext pronounced place memoization', () => {
  it('reuses memoized pronounced place IDs for the same placesById, pronunciations, and predicate', () => {
    const zeeland = makePlace({
      id: 'pl_zeeland',
      name: 'Zeeland',
      full_name: 'Zeeland, Michigan, United States',
    });
    const plain = makePlace({
      id: 'pl_plain',
      name: 'Plainville',
      full_name: 'Plainville, Ohio, United States',
    });
    const placesById = new Map<string, Place>([
      [zeeland.id, zeeland],
      [plain.id, plain],
    ]);
    const pronunciations: Readonly<Record<string, Pronunciation>> = {
      pl_zeeland: { phonetic: 'ZEE-lund' },
    };
    const hasPronunciation = vi.fn((entry: Pronunciation | null) => Boolean(entry?.phonetic));
    const iteratorSpy = vi.spyOn(placesById, Symbol.iterator);

    const first = buildEntityRenderContext({
      placesById,
      pronunciations,
      hasPronunciation,
    });
    expect(iteratorSpy).toHaveBeenCalledTimes(1);
    expect(hasPronunciation).toHaveBeenCalledTimes(2);
    expect(first?.autoTargetsByText.has('Zeeland')).toBe(true);
    expect(first?.autoTargetsByText.has('Plainville')).toBe(false);

    const second = buildEntityRenderContext({
      placesById,
      pronunciations,
      hasPronunciation,
    });
    expect(iteratorSpy).toHaveBeenCalledTimes(1);
    expect(hasPronunciation).toHaveBeenCalledTimes(2);
    expect(second?.autoTargetsByText.has('Zeeland')).toBe(true);
    expect(second?.autoTargetsByText.has('Plainville')).toBe(false);

    // A new predicate reuses resolved entries without re-scanning placesById.
    const matchAll = vi.fn((_entry: Pronunciation | null) => true);
    const third = buildEntityRenderContext({
      placesById,
      pronunciations,
      hasPronunciation: matchAll,
    });
    expect(iteratorSpy).toHaveBeenCalledTimes(1);
    expect(matchAll).toHaveBeenCalledTimes(1);
    expect(third?.autoTargetsByText.has('Plainville')).toBe(true);

    // A non-null-only predicate filters the cached resolved entries without re-scanning placesById.
    const onlyIpa = vi.fn((entry: Pronunciation | null) => Boolean(entry?.ipa));
    const fourth = buildEntityRenderContext({
      placesById,
      pronunciations,
      hasPronunciation: onlyIpa,
    });
    expect(iteratorSpy).toHaveBeenCalledTimes(1);
    expect(onlyIpa).toHaveBeenCalledTimes(2);
    expect(fourth?.autoTargetsByText.has('Zeeland')).toBe(false);
    expect(fourth?.autoRegex).toBeNull();
  });

  it('keeps independent cache entries across distinct placesById, pronunciations, and mutated size', () => {
    const placeA = makePlace({
      id: 'pl_a',
      name: 'Alpha',
      full_name: 'Alpha, Ontario',
    });
    const placeB = makePlace({
      id: 'pl_b',
      name: 'Beta',
      full_name: 'Beta, Quebec',
    });
    const placeWithOwn = makePlace({
      id: 'pl_own',
      name: 'Gamma',
      full_name: 'Gamma, Vermont',
      pronunciation: { phonetic: 'GAM-uh' },
    });
    const hasPhonetic = (entry: Pronunciation | null): boolean => Boolean(entry?.phonetic);

    const mapOne = new Map<string, Place>([
      [placeA.id, placeA],
      [placeWithOwn.id, placeWithOwn],
    ]);
    const mapTwo = new Map<string, Place>([
      [placeA.id, placeA],
      [placeB.id, placeB],
    ]);
    const lexOne: Readonly<Record<string, Pronunciation>> = { pl_a: { phonetic: 'AL-fuh' } };
    const lexTwo: Readonly<Record<string, Pronunciation>> = { pl_b: { phonetic: 'BAY-tuh' } };

    // undefined pronunciations uses the sentinel key and still picks up own pronunciation.
    const undefCtx = buildEntityRenderContext({
      placesById: mapOne,
      pronunciations: undefined,
      hasPronunciation: hasPhonetic,
    });
    expect(undefCtx?.autoTargetsByText.has('Alpha')).toBe(false);
    expect(undefCtx?.autoTargetsByText.has('Gamma')).toBe(true);

    // Populated lexicon is isolated from undefined.
    const popCtx = buildEntityRenderContext({
      placesById: mapOne,
      pronunciations: lexOne,
      hasPronunciation: hasPhonetic,
    });
    expect(popCtx?.autoTargetsByText.has('Alpha')).toBe(true);
    expect(popCtx?.autoTargetsByText.has('Gamma')).toBe(true);

    // Empty object is isolated from populated lexicon.
    const emptyCtx = buildEntityRenderContext({
      placesById: mapOne,
      pronunciations: {},
      hasPronunciation: hasPhonetic,
    });
    expect(emptyCtx?.autoTargetsByText.has('Alpha')).toBe(false);
    expect(emptyCtx?.autoTargetsByText.has('Gamma')).toBe(true);

    // Distinct placesById map is independent.
    const mapTwoCtx = buildEntityRenderContext({
      placesById: mapTwo,
      pronunciations: lexTwo,
      hasPronunciation: hasPhonetic,
    });
    expect(mapTwoCtx?.autoTargetsByText.has('Alpha')).toBe(false);
    expect(mapTwoCtx?.autoTargetsByText.has('Beta')).toBe(true);

    // Mutating placesById.size invalidates the cached entry for that map.
    mapTwo.set(placeWithOwn.id, placeWithOwn);
    const grownCtx = buildEntityRenderContext({
      placesById: mapTwo,
      pronunciations: lexTwo,
      hasPronunciation: hasPhonetic,
    });
    expect(grownCtx?.autoTargetsByText.has('Beta')).toBe(true);
    expect(grownCtx?.autoTargetsByText.has('Gamma')).toBe(true);
  });

  it('handles missing maps, living redaction, subject exclusion, duplicate text, and short names', () => {
    expect(buildEntityRenderContext({ hasPronunciation: () => false })).toBeUndefined();

    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Jones' });
    const subject = makePerson({ id: 'p_self', full_name: 'Zhang Wei' });
    const living = makePerson({ id: 'p_living', full_name: 'Alex Garcia', is_living: true });
    const redacted = makePerson({ id: 'p_redacted', full_name: 'Living' });
    const duplicate = makePerson({ id: 'p_dup', full_name: 'Sidney Jones' });
    const oneChar = makePerson({ id: 'p_x', full_name: 'X' });
    const peopleById = new Map<string, Person>([
      [sidney.id, sidney],
      [subject.id, subject],
      [living.id, living],
      [redacted.id, redacted],
      [duplicate.id, duplicate],
      [oneChar.id, oneChar],
    ]);
    const placesById = new Map<string, Place>([
      ['pl_one', makePlace({ id: 'pl_one', name: 'A', full_name: 'Alpha Town' })],
    ]);

    const ctx = buildEntityRenderContext({
      peopleById,
      placesById,
      linkedPersonIds: ['p_sidney', 'p_self', 'p_living', 'p_redacted', 'p_dup', 'p_x', 'p_missing'],
      linkedPlaceIds: ['pl_one', 'pl_missing'],
      subjectPersonId: 'p_self',
      baseUrl: 'https://archive.example.com',
      hasPronunciation: () => false,
    });

    expect([...(ctx?.autoTargetsByText.keys() ?? [])]).toEqual(['Sidney Jones', 'Alpha Town']);
    expect(ctx?.autoTargetsByText.get('Sidney Jones')?.key).toBe('person:p_sidney');
    expect(ctx?.baseUrl).toBe('https://archive.example.com');
  });
});

describe('archivalMarkdownParser helpers', () => {
  it('validates safe link hrefs', () => {
    expect(isSafeLinkHref('https://archive.example.com/record')).toBe(true);
    expect(isSafeLinkHref(' http://archive.example.com ')).toBe(true);
    expect(isSafeLinkHref('/person/sidney-jones')).toBe(true);
    expect(isSafeLinkHref('//evil.example.com')).toBe(false);
    expect(isSafeLinkHref('javascript:alert(1)')).toBe(false);
  });

  it('parses headings, blockquotes, unordered/ordered lists, media strips, and paragraphs', () => {
    const md = [
      '',
      '## Major Heading',
      '### Minor Heading',
      '',
      '> Line one',
      '> Line two',
      'Paragraph after quote',
      'continues here.',
      '- Bullet one',
      '* Bullet two',
      '1. Step one',
      '2. Step two',
      '[[media:m_1]]',
      'Final line',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md.replaceAll('\n', '\r\n'));
    expect(blocks.slice(0, 6)).toEqual([
      { kind: 'heading', level: 3, text: 'Major Heading' },
      { kind: 'heading', level: 4, text: 'Minor Heading' },
      { kind: 'blockquote', text: 'Line one Line two' },
      { kind: 'paragraph', text: 'Paragraph after quote continues here.' },
      { kind: 'list', ordered: false, items: ['Bullet one', 'Bullet two'] },
      { kind: 'list', ordered: true, items: ['Step one', 'Step two'] },
    ]);
    expect(blocks[6]).toEqual({ kind: 'media_strip', strip: { mediaId: 'm_1', raw: '[[media:m_1]]' } });
    expect(blocks.at(-1)).toEqual({ kind: 'paragraph', text: 'Final line' });
  });

  it('formats EDTF narrative date spans', () => {
    expect(formatNarrativeDateSpan()).toBeNull();
    expect(formatNarrativeDateSpan('   ')).toBeNull();
    expect(formatNarrativeDateSpan('~1892-04-07')).toBe('c. Apr 7, 1892');
    expect(formatNarrativeDateSpan('1892-04-99')).toBe('1892-04-99');
    expect(formatNarrativeDateSpan('1892-04')).toBe('Apr 1892');
    expect(formatNarrativeDateSpan('1892-99')).toBe('1892-99');
    expect(formatNarrativeDateSpan('1892/1940')).toBe('1892–1940');
    expect(formatNarrativeDateSpan('~1892-01/1940-05')).toBe('c. Jan 1892 — May 1940');
    expect(formatNarrativeDateSpan('/')).toBe('? — ?');
  });

  it('extracts plain text across inline tokens, entities, lists, and media strips', () => {
    const peopleById = new Map<string, Person>([
      ['p_dec', makePerson({ id: 'p_dec', full_name: 'Sidney Jones' })],
      ['p_liv', makePerson({ id: 'p_liv', full_name: 'Alex Garcia', is_living: true })],
    ]);
    const placesById = new Map<string, Place>([
      ['pl_1', makePlace({ id: 'pl_1', name: 'Harbor', full_name: 'Harbor, Maine' })],
    ]);

    const md = [
      '## **Bold** __Strong__ `code` [^src_1]',
      '- [[person:p_dec]] met [[person:p_dec|Sid]] and [[person:p_liv|Secret]] and [[person:p_miss]] and [[person:p_miss|Unknown]]',
      '- [[place:pl_1]] and [[place:pl_1|The Harbor]] and [[place:p_miss]] and [[place:p_miss|Somewhere]]',
      '- [Read more](https://archive.example.com) *star* _under_ tail',
      '[[media:m_1]]',
    ].join('\n');

    expect(extractArchivalMarkdownPlainText(md, { peopleById, placesById })).toBe(
      [
        'Bold Strong code ',
        'Sidney Jones met Sid and Living and p_miss and Unknown',
        'Harbor and The Harbor and p_miss and Somewhere',
        'Read more star under tail',
      ].join('\n')
    );
  });
});

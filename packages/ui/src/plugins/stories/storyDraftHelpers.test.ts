import type { DocumentaryStory, MapStory, ScrollStory } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  applyStoryEditorDraft,
  clearStoredStoryDraft,
  formatStoryMediaAlt,
  formatStoryUnitCount,
  hasStoredStoryDraft,
  isStoryDraftDirty,
  loadStoredStoryDraft,
  resolveHalfOpenWordIndex,
  saveStoredStoryDraft,
  splitStoryProseParagraphs,
  storyToEditorDraft,
  validateStoryEditorDraft,
  validateStoryEditorDraftFields,
} from './storyDraftHelpers.js';

function makeDocumentaryStory(): DocumentaryStory {
  return {
    schemaVersion: 1,
    id: 'story_doc_1',
    slug: 'jones-mill-story',
    format: 'documentary',
    aspectRatio: '16:9',
    title: 'The Jones Mill',
    summary: 'How Sidney Jones built a river mill.',
    personId: 'per_sidney',
    citations: [],
    beats: [
      {
        id: 'beat-1',
        title: 'Arrival',
        startMs: 0,
        narration: 'Sidney Jones arrived in 1898.',
        caption: 'Riverbank lot',
        durationMs: 12000,
        citationIds: [],
      },
      {
        id: 'beat-2',
        title: 'Opening Day',
        startMs: 12000,
        narration: 'The mill opened in spring.',
        caption: 'Timber frame',
        durationMs: 10000,
        citationIds: [],
      },
    ],
  };
}

function makeScrollStory(): ScrollStory {
  return {
    schemaVersion: 1,
    id: 'story_scroll_1',
    slug: 'zhang-letters',
    format: 'scroll',
    title: 'Letters of Zhang Wei',
    summary: 'Selected correspondence from 1924.',
    personId: 'per_zhang',
    citations: [],
    beats: [
      {
        id: 'sc-1',
        key: 'sc-1',
        title: 'Harbor Crossing',
        body: 'Zhang Wei wrote from the dock.',
        caption: 'Postcard front',
        pullQuote: 'The wind held steady all week.',
        citationIds: [],
      },
      {
        id: 'sc-2',
        key: 'sc-2',
        title: 'First Winter',
        body: 'Snow arrived early in November.',
        caption: 'Ledger page',
        citationIds: [],
      },
    ],
  };
}

function makeMapStory(): MapStory {
  return {
    schemaVersion: 1,
    id: 'story_map_1',
    slug: 'garcia-migration',
    format: 'map',
    title: 'Garcia Migration Trail',
    summary: 'Key stops across three counties.',
    personId: 'per_garcia',
    citations: [],
    beats: [
      {
        id: 'stop-1',
        title: 'Starting Farm',
        date: '1912',
        year: 1912,
        placeLabel: 'Grand Rapids, Michigan',
        coordinates: { lat: 42.96, lng: -85.67 },
        narrative: 'Alex Garcia departed in 1912.',
        caption: 'Plat map',
        citationIds: [],
      },
    ],
  };
}

describe('storyDraftHelpers', () => {
  it('resolves half-open word timestamps, formats alt text, and splits prose paragraphs', () => {
    expect(resolveHalfOpenWordIndex(undefined, 100)).toBe(-1);
    expect(resolveHalfOpenWordIndex([], 100)).toBe(-1);

    const words = [
      { word: 'Zero', startMs: 0, endMs: 0 },
      { word: 'Sidney', startMs: 100, endMs: 300 },
      { word: 'Jones', startMs: 300, endMs: 500 },
    ];
    expect(resolveHalfOpenWordIndex(words, 0)).toBe(0);
    expect(resolveHalfOpenWordIndex(words, 50)).toBe(-1);
    expect(resolveHalfOpenWordIndex(words, 100)).toBe(1);
    expect(resolveHalfOpenWordIndex(words, 299)).toBe(1);
    expect(resolveHalfOpenWordIndex(words, 300)).toBe(2);
    expect(resolveHalfOpenWordIndex(words, 500)).toBe(-1);

    expect(formatStoryMediaAlt('   ')).toBe('');
    expect(formatStoryMediaAlt('This is a photo of')).toBe('This is a photo of');
    expect(formatStoryMediaAlt('An image of the timber mill')).toBe('The timber mill');
    expect(formatStoryMediaAlt('GRAND RAPIDS BRIDGE')).toBe('Grand rapids bridge');
    expect(formatStoryMediaAlt('Photo of Riverbank lot.', 'Riverbank lot')).toBe('');
    expect(formatStoryMediaAlt('Riverbank lot at dawn', 'Mill ledger')).toBe('Riverbank lot at dawn');

    expect(splitStoryProseParagraphs('   ')).toEqual([]);
    expect(splitStoryProseParagraphs('Single line')).toEqual(['Single line']);
    expect(splitStoryProseParagraphs('First paragraph.\n\n  Second paragraph.  \n\n\nThird.')).toEqual([
      'First paragraph.',
      'Second paragraph.',
      'Third.',
    ]);
  });

  it('converts documentary, scroll, and map stories to drafts, detects dirtiness, validates, and applies edits', () => {
    const doc = makeDocumentaryStory();
    const docDraft = storyToEditorDraft(doc);
    expect(docDraft.beats[0]?.prose).toBe('Sidney Jones arrived in 1898.');
    expect(isStoryDraftDirty(docDraft, docDraft)).toBe(false);
    expect(isStoryDraftDirty({ ...docDraft, title: 'Changed' }, docDraft)).toBe(true);
    expect(isStoryDraftDirty({ ...docDraft, beats: docDraft.beats.slice(0, 1) }, docDraft)).toBe(true);
    expect(
      isStoryDraftDirty(
        {
          ...docDraft,
          beats: [{ ...docDraft.beats[0]!, caption: 'Updated caption' }, docDraft.beats[1]!],
        },
        docDraft
      )
    ).toBe(true);

    expect(validateStoryEditorDraft({ ...docDraft, title: 'A' })).toBe(
      'Enter a story title of at least 2 characters.'
    );
    expect(validateStoryEditorDraft({ ...docDraft, summary: ' ' })).toBe(
      'Enter a short editorial summary for the story.'
    );
    expect(
      validateStoryEditorDraft({
        ...docDraft,
        beats: [{ ...docDraft.beats[0]!, title: '   ' }],
      })
    ).toBe('Enter a heading for chapter 1.');
    expect(
      validateStoryEditorDraft({
        ...docDraft,
        beats: [{ ...docDraft.beats[0]!, prose: '   ' }],
      })
    ).toBe('Enter narrative prose for chapter 1.');
    expect(validateStoryEditorDraft(docDraft)).toBeNull();
    expect(
      validateStoryEditorDraftFields(
        {
          ...docDraft,
          beats: [{ ...docDraft.beats[0]!, title: '', prose: '' }],
        },
        'map'
      )
    ).toEqual({
      'beat.0.title': 'Enter a heading for stop 1.',
      'beat.0.prose': 'Enter narrative prose for stop 1.',
    });
    expect(formatStoryUnitCount('map', 1)).toBe('1\u00A0stop');
    expect(formatStoryUnitCount('map', 3)).toBe('3\u00A0stops');
    expect(formatStoryUnitCount('scroll', 1)).toBe('1\u00A0chapter');
    expect(formatStoryUnitCount('scroll', 2)).toBe('2\u00A0chapters');
    expect(formatStoryUnitCount('documentary', 1)).toBe('1\u00A0beat');
    expect(formatStoryUnitCount('documentary', 4)).toBe('4\u00A0beats');
    expect(
      validateStoryEditorDraftFields({
        title: 'A',
        summary: ' ',
        beats: [
          { ...docDraft.beats[0]!, title: '', prose: '   ' },
          { ...docDraft.beats[1]!, title: 'Valid', prose: '' },
        ],
      })
    ).toEqual({
      title: 'Enter a story title of at least 2 characters.',
      summary: 'Enter a short editorial summary for the story.',
      'beat.0.title': 'Enter a heading for chapter 1.',
      'beat.0.prose': 'Enter narrative prose for chapter 1.',
      'beat.1.prose': 'Enter narrative prose for chapter 2.',
    });

    // Documentary apply preserves unedited beats when draft omits a beat ID
    const updatedDoc = applyStoryEditorDraft(doc, {
      title: '  Updated Mill  ',
      summary: '  Updated summary  ',
      beats: [
        { id: 'beat-1', title: ' New Arrival ', prose: ' New prose ', caption: ' New cap ', pullQuote: '' },
      ],
    }) as DocumentaryStory;
    expect(updatedDoc.title).toBe('Updated Mill');
    expect(updatedDoc.beats[0]?.narration).toBe('New prose');
    expect(updatedDoc.beats[1]?.title).toBe('Opening Day');

    // Scroll story apply removes cleared pullQuote and adds non-empty pullQuote
    const scroll = makeScrollStory();
    const scrollDraft = storyToEditorDraft(scroll);
    expect(scrollDraft.beats[0]?.pullQuote).toBe('The wind held steady all week.');
    expect(scrollDraft.beats[1]?.pullQuote).toBe('');
    const updatedScroll = applyStoryEditorDraft(scroll, {
      title: scrollDraft.title,
      summary: scrollDraft.summary,
      beats: [
        { ...scrollDraft.beats[0]!, pullQuote: '   ' },
        { ...scrollDraft.beats[1]!, pullQuote: 'First frost came early.' },
      ],
    }) as ScrollStory;
    expect('pullQuote' in updatedScroll.beats[0]!).toBe(false);
    expect(updatedScroll.beats[1]?.pullQuote).toBe('First frost came early.');
    // Omitting beat from scroll draft preserves original beat
    const partialScroll = applyStoryEditorDraft(scroll, {
      title: scrollDraft.title,
      summary: scrollDraft.summary,
      beats: [],
    }) as ScrollStory;
    expect(partialScroll.beats[0]?.pullQuote).toBe('The wind held steady all week.');

    // Map story apply updates edited stops and preserves unedited stops
    const mapStory = makeMapStory();
    const mapDraft = storyToEditorDraft(mapStory);
    expect(mapDraft.beats[0]?.prose).toBe('Alex Garcia departed in 1912.');
    const updatedMap = applyStoryEditorDraft(mapStory, {
      title: 'Garcia Trail',
      summary: 'Three stops.',
      beats: [{ ...mapDraft.beats[0]!, prose: 'Departed in autumn 1912.' }],
    }) as MapStory;
    expect(updatedMap.beats[0]?.narrative).toBe('Departed in autumn 1912.');
    const untouchedMap = applyStoryEditorDraft(mapStory, {
      title: 'Garcia Trail',
      summary: 'Three stops.',
      beats: [],
    }) as MapStory;
    expect(untouchedMap.beats[0]?.narrative).toBe('Alex Garcia departed in 1912.');
  });

  it('handles sessionStorage persistence in SSR (no window), valid payloads, malformed payloads, and quota errors', () => {
    const sample = storyToEditorDraft(makeMapStory());

    // Node environment without window
    expect(loadStoredStoryDraft('garcia-migration')).toBeNull();
    expect(hasStoredStoryDraft('garcia-migration')).toBe(false);
    saveStoredStoryDraft('garcia-migration', sample);
    clearStoredStoryDraft('garcia-migration');

    // Stubbed window.sessionStorage
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });

    expect(loadStoredStoryDraft('garcia-migration')).toBeNull();
    saveStoredStoryDraft('garcia-migration', sample);
    expect(hasStoredStoryDraft('garcia-migration')).toBe(true);
    expect(loadStoredStoryDraft('garcia-migration')).toEqual(sample);

    // Malformed shape & invalid JSON return null safely
    store.set('kinloom:story-draft:bad-shape', JSON.stringify({ title: 'Only title' }));
    expect(loadStoredStoryDraft('bad-shape')).toBeNull();
    store.set('kinloom:story-draft:bad-json', '{not-json');
    expect(loadStoredStoryDraft('bad-json')).toBeNull();

    clearStoredStoryDraft('garcia-migration');
    expect(hasStoredStoryDraft('garcia-migration')).toBe(false);

    // Storage exceptions are swallowed safely
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('quota');
        },
        removeItem: () => {
          throw new Error('blocked');
        },
      },
    });
    expect(loadStoredStoryDraft('garcia-migration')).toBeNull();
    expect(() => saveStoredStoryDraft('garcia-migration', sample)).not.toThrow();
    expect(() => clearStoredStoryDraft('garcia-migration')).not.toThrow();
  });
});

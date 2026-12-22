import { describe, expect, it } from 'vitest';
import {
  extractInlineMediaStrips,
  parseInlineMediaStripLine,
  resolveInlineMediaStrip,
  stripInlineMediaStripDirectives,
  validateNarrativeInlineMediaStrips,
} from './inlineMediaStrip.js';
import { stripMarkdownToPlainText } from './podcast/extractEpisodes.js';
import type { MediaItem, Person } from './schemas/entities.js';
import { validateArchive } from './validateArchive.js';

const CENSUS_SCAN: MediaItem = {
  id: 'med_census_1850',
  kind: 'record_scan',
  file: '/media/census-1850.jpg',
  caption: '1850 Federal Census, Springfield, Illinois',
  person_ids: ['p_deceased'],
  callouts: [
    {
      id: 'lincoln-row',
      label: 'Zoom to household row',
      note: 'Lines 32 to 35 record the household.',
      bbox: [0.06, 0.745, 0.89, 0.09],
    },
  ],
};

const LIVING_PHOTO: MediaItem = {
  id: 'med_living_photo',
  kind: 'family_photo',
  file: '/media/living-photo.jpg',
  caption: 'Living descendant photo',
  person_ids: ['p_living'],
};

const PDF_DOC: MediaItem = {
  id: 'med_deed_pdf',
  kind: 'document_scan',
  file: '/media/deed.pdf',
  caption: 'Springfield Deed PDF',
  person_ids: ['p_deceased'],
};

const PEOPLE_BY_ID = new Map<string, Pick<Person, 'id' | 'is_living' | 'full_name'>>([
  ['p_deceased', { id: 'p_deceased', is_living: false, full_name: 'Sidney Jones' }],
  ['p_living', { id: 'p_living', is_living: true, full_name: 'Alex Garcia' }],
]);

describe('inlineMediaStrip parser, privacy-safe resolver, and archive validator', () => {
  it('parses bare, callout-targeted, bbox-targeted, and captioned standalone directives', () => {
    expect(parseInlineMediaStripLine('[[media:med_census_1850]]')).toEqual({
      mediaId: 'med_census_1850',
      raw: '[[media:med_census_1850]]',
    });

    expect(parseInlineMediaStripLine('  [[media:med_census_1850|Full census page]]  ')).toEqual({
      mediaId: 'med_census_1850',
      caption: 'Full census page',
      raw: '[[media:med_census_1850|Full census page]]',
    });

    expect(parseInlineMediaStripLine('[[media:med_census_1850#lincoln-row|Household lines 32–35]]')).toEqual({
      mediaId: 'med_census_1850',
      crop: { kind: 'callout', calloutId: 'lincoln-row' },
      caption: 'Household lines 32–35',
      raw: '[[media:med_census_1850#lincoln-row|Household lines 32–35]]',
    });

    expect(parseInlineMediaStripLine('[[media:med_census_1850@0.06, 0.745, 0.89, 0.09]]')).toEqual({
      mediaId: 'med_census_1850',
      crop: { kind: 'bbox', bbox: [0.06, 0.745, 0.89, 0.09] },
      raw: '[[media:med_census_1850@0.06, 0.745, 0.89, 0.09]]',
    });

    // Rejects invalid bbox bounds, wrong arity, empty values, or inline prose
    expect(parseInlineMediaStripLine('[[media:med_census_1850@0.8,0.8,0.5,0.5]]')).toBeNull();
    expect(parseInlineMediaStripLine('[[media:med_census_1850@0.1,0.2,0.3]]')).toBeNull();
    expect(parseInlineMediaStripLine('[[media:med_census_1850@0.1,,0.3,0.4]]')).toBeNull();
    expect(parseInlineMediaStripLine('See [[media:med_census_1850]] inline')).toBeNull();
    expect(parseInlineMediaStripLine('[[person:p_deceased]]')).toBeNull();
    expect(parseInlineMediaStripLine('[[media:med_census_1850|   ]]')).toEqual({
      mediaId: 'med_census_1850',
      raw: '[[media:med_census_1850|   ]]',
    });
  });

  it('extracts and strips directives while skipping fenced code blocks', () => {
    const md = [
      'First paragraph.',
      '',
      '[[media:med_census_1850#lincoln-row|Household excerpt]]',
      '',
      '```md',
      '[[media:med_inside_fence]]',
      '```',
      '',
      '[[media:med_census_1850@0.1,0.2,0.5,0.2]]',
      '',
      'Second paragraph.',
    ].join('\n');

    expect(extractInlineMediaStrips(md).map((s) => s.mediaId)).toEqual([
      'med_census_1850',
      'med_census_1850',
    ]);

    const stripped = stripInlineMediaStripDirectives(md);
    expect(stripped).not.toContain('med_census_1850');
    expect(stripped).toContain('[[media:med_inside_fence]]');
    expect(stripInlineMediaStripDirectives('Plain text without directives')).toBe(
      'Plain text without directives'
    );
    expect(stripMarkdownToPlainText(md)).toBe('First paragraph. Second paragraph.');
  });

  it('resolves callout, bbox, fallback caption, and enforces fail-closed living-person privacy', () => {
    const mediaById = new Map<string, MediaItem>([
      [CENSUS_SCAN.id, CENSUS_SCAN],
      [LIVING_PHOTO.id, LIVING_PHOTO],
      [PDF_DOC.id, PDF_DOC],
    ]);

    const byCallout = parseInlineMediaStripLine('[[media:med_census_1850#lincoln-row]]');
    expect(byCallout).not.toBeNull();
    const resolvedCallout = resolveInlineMediaStrip(byCallout!, { mediaById, peopleById: PEOPLE_BY_ID });
    expect(resolvedCallout).toMatchObject({
      media: CENSUS_SCAN,
      caption: 'Lines 32 to 35 record the household.',
      calloutIndex: 0,
      bbox: [0.06, 0.745, 0.89, 0.09],
    });

    const missingCallout = parseInlineMediaStripLine('[[media:med_census_1850#unknown]]');
    const resolvedFallback = resolveInlineMediaStrip(missingCallout!, {
      mediaItems: [CENSUS_SCAN],
      peopleById: PEOPLE_BY_ID,
    });
    expect(resolvedFallback).toMatchObject({
      media: CENSUS_SCAN,
      caption: CENSUS_SCAN.caption,
      calloutIndex: null,
      callout: null,
      bbox: null,
    });

    const matchingBbox = parseInlineMediaStripLine(
      '[[media:med_census_1850@0.06,0.745,0.89,0.09|Custom strip caption]]'
    );
    const resolvedBbox = resolveInlineMediaStrip(matchingBbox!, { mediaById });
    expect(resolvedBbox).toMatchObject({
      caption: 'Custom strip caption',
      calloutIndex: 0,
      bbox: [0.06, 0.745, 0.89, 0.09],
    });

    const customBbox = parseInlineMediaStripLine('[[media:med_census_1850@0.1,0.1,0.5,0.2]]');
    const resolvedCustom = resolveInlineMediaStrip(customBbox!, { mediaById });
    expect(resolvedCustom).toMatchObject({
      caption: CENSUS_SCAN.caption,
      calloutIndex: null,
      callout: null,
      bbox: [0.1, 0.1, 0.5, 0.2],
    });

    // Fail-closed privacy and non-image rejections
    const livingDirective = parseInlineMediaStripLine('[[media:med_living_photo|Living relative]]')!;
    expect(resolveInlineMediaStrip(livingDirective, { mediaById, peopleById: PEOPLE_BY_ID })).toBeNull();

    const pdfDirective = parseInlineMediaStripLine('[[media:med_deed_pdf]]')!;
    expect(resolveInlineMediaStrip(pdfDirective, { mediaById, peopleById: PEOPLE_BY_ID })).toBeNull();

    const unknownDirective = parseInlineMediaStripLine('[[media:med_missing]]')!;
    expect(resolveInlineMediaStrip(unknownDirective, { mediaById, peopleById: PEOPLE_BY_ID })).toBeNull();
  });

  it('validates narrative inline media strips directly and via validateArchive', () => {
    const mediaById = new Map([[CENSUS_SCAN.id, CENSUS_SCAN]]);
    const knownMediaIds = new Set([CENSUS_SCAN.id]);

    const errors = validateNarrativeInlineMediaStrips(
      [
        { id: 'nar_empty' },
        { id: 'nar_plain', body_md: 'No strips here.' },
        {
          id: 'nar_bad',
          body_md: [
            '```md',
            '[[media:med_ignored_in_fence]]',
            '```',
            '[[media:med_census_1850#lincoln-row]]',
            '[[media:med_census_1850#missing-callout]]',
            '[[media:med_census_1850#missing-callout]]',
            '[[media:med_unknown]]',
            '[[media:med_unknown]]',
            '[[media:med_census_1850@0.9,0.9,0.5,0.5]]',
            '[[media:med_census_1850@0.9,0.9,0.5,0.5]]',
          ].join('\n'),
        },
      ],
      knownMediaIds,
      mediaById
    );

    expect(errors).toEqual([
      "Narrative 'nar_bad' references unknown callout 'missing-callout' on media 'med_census_1850'.",
      "Narrative 'nar_bad' embeds unknown inline media_id 'med_unknown'.",
      "Narrative 'nar_bad' contains malformed inline media strip '[[media:med_census_1850@0.9,0.9,0.5,0.5]]'.",
    ]);

    const validation = validateArchive({
      people: [{ id: 'p_deceased' }],
      media: [CENSUS_SCAN],
      narratives: [
        {
          id: 'nar_archive_bad',
          person_ids: ['p_deceased'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Paragraph.\n\n[[media:med_missing_from_archive]]',
        },
      ],
    });
    expect(validation.ok).toBe(false);
    expect(validation.errors).toContain(
      "Narrative 'nar_archive_bad' embeds unknown inline media_id 'med_missing_from_archive'."
    );
  });
});

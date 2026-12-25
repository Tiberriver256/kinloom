import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import type { MediaItem, Narrative, RawEvent, RawPerson } from '../schemas/entities.js';
import type { RevisionBatchMeta, RevisionRecord } from '../schemas/revisions.js';
import { compileWeeklyDigest } from './compileWeeklyDigest.js';

const REFERENCE_YEAR = 2026;
const WINDOW_START = '2026-12-13T00:00:00.000Z';
const WINDOW_END = '2026-12-20T23:59:59.000Z';
const IN_WINDOW_TIME = '2026-12-17T15:00:00.000Z';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'The Jones Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'JONES_FAMILY_ARCHIVE',
  },
  defaultBranchId: 'jones_main',
  branches: [
    {
      id: 'jones_main',
      label: 'Jones Main',
      surnames: ['Jones'],
      lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
    },
  ],
  privacy: {
    livingCutoffYears: 101,
    referenceYear: REFERENCE_YEAR,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
  },
});

function makePerson(overrides: Partial<RawPerson> & { id: string; full_name: string }): RawPerson {
  const parts = overrides.full_name.split(' ');
  return {
    slug: overrides.id.replaceAll('_', '-'),
    given_name: parts[0] ?? 'Unknown',
    surname: parts.slice(1).join(' '),
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1880',
    death_edtf: '1950',
    portrait_url: null,
    ...overrides,
  };
}

function makeRevision(overrides: Partial<RevisionRecord> & { revision_id: number }): RevisionRecord {
  return {
    batch_id: null,
    entity_type: 'media',
    entity_id: 'm_1',
    parent_revision_id: null,
    action: 'create',
    reverted_revision_id: null,
    author_id: 'user_clara',
    author_name: 'Margaret Jones',
    author_type: 'human',
    summary: 'Added historical photograph',
    has_primary_source: true,
    change_kind: 'addition',
    include_in_digest: true,
    before_json: null,
    after_json: null,
    created_at: IN_WINDOW_TIME,
    review: null,
    ...overrides,
  };
}

function makeBatchMeta(
  overrides: Partial<RevisionBatchMeta> & { batch_id: string; title: string }
): RevisionBatchMeta {
  return {
    batch_group_id: null,
    change_kind: 'addition',
    notes: null,
    include_in_digest: true,
    revision_count: 1,
    author_id: 'user_clara',
    author_name: 'Margaret Jones',
    author_type: 'human',
    reverted_at: null,
    updated_at: null,
    updated_by: null,
    created_at: IN_WINDOW_TIME,
    ...overrides,
  };
}

describe('compileWeeklyDigest previewMedia attachment', () => {
  it('attaches previewMedia to deceased media (preferring thumb_file over file) and deceased ancestor portraits (preferring thumb_url over portrait_url)', () => {
    const arthur = makePerson({
      id: 'p_arthur',
      slug: 'arthur-jones',
      full_name: 'Arthur Jones',
      portrait_url: '/media/arthur-full.jpg',
      thumb_url: '/media/arthur-thumb.jpg',
    });
    const claraMae = makePerson({
      id: 'p_clara_mae',
      slug: 'clara-mae-jones',
      full_name: 'Clara Mae Jones',
      portrait_url: '/media/clara-mae-portrait.png',
    });
    const mediaWithThumb: MediaItem = {
      id: 'm_homestead',
      kind: 'family_photo',
      person_id: arthur.id,
      file: '/media/homestead-1924-full.jpg',
      thumb_file: '/media/homestead-1924-thumb.jpg',
      caption: '1924 Homestead front porch gathering',
      mime_type: 'image/jpeg',
    };
    const mediaFileOnly: MediaItem = {
      id: 'm_letter',
      kind: 'document_scan',
      person_id: arthur.id,
      file: '/media/winter-letter-1932.webp',
      caption: '1932 handwritten letter scan',
      mime_type: 'image/webp',
    };
    const narrative: Narrative = {
      id: 'n_train',
      slug: 'winter-train-journey',
      subject_person_id: claraMae.id,
      title: 'Grandfather Winter Train Journey',
      body_md: 'A three-page letter from December 1932.',
      person_ids: [claraMae.id],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };

    const publicBundle = compileArchive({
      mode: 'public',
      siteConfig: SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      generatedAt: WINDOW_END,
      people: [arthur, claraMae],
      events: [],
      places: [],
      kinship: [],
      sources: [],
      media: [mediaWithThumb, mediaFileOnly],
      narratives: [narrative],
    }).bundle;

    const batches = new Map<string, RevisionBatchMeta>([
      [
        'b_media_thumb',
        makeBatchMeta({ batch_id: 'b_media_thumb', title: 'Added 1924 Homestead Photograph' }),
      ],
      ['b_media_file', makeBatchMeta({ batch_id: 'b_media_file', title: 'Added 1932 Letter Scan' })],
      [
        'b_person_thumb',
        makeBatchMeta({ batch_id: 'b_person_thumb', title: 'Updated Portrait for Arthur Jones' }),
      ],
      [
        'b_story_portrait',
        makeBatchMeta({
          batch_id: 'b_story_portrait',
          title: 'Grandfather Winter Train Journey',
          change_kind: 'story',
        }),
      ],
    ]);

    const revisions: RevisionRecord[] = [
      makeRevision({
        revision_id: 1,
        batch_id: 'b_media_thumb',
        entity_type: 'media',
        entity_id: mediaWithThumb.id,
        after_json: mediaWithThumb as unknown as Record<string, unknown>,
      }),
      makeRevision({
        revision_id: 2,
        batch_id: 'b_media_file',
        entity_type: 'media',
        entity_id: mediaFileOnly.id,
        after_json: mediaFileOnly as unknown as Record<string, unknown>,
      }),
      makeRevision({
        revision_id: 3,
        batch_id: 'b_person_thumb',
        entity_type: 'person',
        entity_id: arthur.id,
        action: 'update',
        after_json: arthur as unknown as Record<string, unknown>,
      }),
      makeRevision({
        revision_id: 4,
        batch_id: 'b_story_portrait',
        entity_type: 'narrative',
        entity_id: narrative.id,
        change_kind: 'story',
        after_json: narrative as unknown as Record<string, unknown>,
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [arthur, claraMae],
      rawMedia: [mediaWithThumb, mediaFileOnly],
      rawNarratives: [narrative],
      siteConfig: SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: batches,
    });

    const allBullets = digest.sections.flatMap((s) => s.bullets);
    const byId = new Map(allBullets.map((b) => [b.id, b]));

    expect(byId.get('b_media_thumb')?.previewMedia).toEqual({
      mediaId: 'm_homestead',
      path: '/media/homestead-1924-thumb.jpg',
      alt: '1924 Homestead front porch gathering',
      targetPath: '/person/arthur-jones',
    });

    expect(byId.get('b_media_file')?.previewMedia).toEqual({
      mediaId: 'm_letter',
      path: '/media/winter-letter-1932.webp',
      alt: '1932 handwritten letter scan',
      targetPath: '/person/arthur-jones',
    });

    expect(byId.get('b_person_thumb')?.previewMedia).toEqual({
      mediaId: 'person:p_arthur',
      path: '/media/arthur-thumb.jpg',
      alt: 'Portrait of Arthur Jones',
      targetPath: '/person/arthur-jones',
    });

    expect(byId.get('b_story_portrait')?.previewMedia).toEqual({
      mediaId: 'person:p_clara_mae',
      path: '/media/clara-mae-portrait.png',
      alt: 'Portrait of Clara Mae Jones',
      targetPath: '/person/clara-mae-jones',
    });
  });

  it('excludes previewMedia for living-person media, shared living paths, non-image files, and living-event media', () => {
    const arthur = makePerson({
      id: 'p_arthur',
      slug: 'arthur-jones',
      full_name: 'Arthur Jones',
      portrait_url: '/media/shared-living-blob.jpg',
    });
    const livingRelative = makePerson({
      id: 'p_living',
      slug: 'jordan-jones',
      full_name: 'Jordan Jones',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
      portrait_url: '/media/shared-living-blob.jpg',
    });
    const pdfOnlyMedia: MediaItem = {
      id: 'm_pdf',
      kind: 'document_scan',
      person_id: arthur.id,
      file: '/media/census-1930.pdf',
      caption: '1930 Federal Census PDF',
      mime_type: 'application/pdf',
    };
    const svgMedia: MediaItem = {
      id: 'm_svg',
      kind: 'document_scan',
      person_id: arthur.id,
      file: '/media/diagram.svg',
      caption: 'Vector diagram',
      mime_type: 'image/svg+xml',
    };
    const livingMedia: MediaItem = {
      id: 'm_living',
      kind: 'family_photo',
      person_ids: [arthur.id, livingRelative.id],
      file: '/media/family-reunion-2024.jpg',
      thumb_file: '/media/family-reunion-2024-thumb.jpg',
      caption: 'Family reunion photograph',
      mime_type: 'image/jpeg',
    };
    const livingEvent: RawEvent = {
      id: 'e_living',
      title: 'Recent gathering',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '2024',
      place_id: null,
      summary: 'Recent family gathering.',
      participants: [{ person_id: livingRelative.id, role: 'participant' }],
      sources: [],
    };
    const livingEventMedia: MediaItem = {
      id: 'm_living_event',
      kind: 'family_photo',
      event_id: livingEvent.id,
      file: '/media/reunion-event.jpg',
      caption: 'Event snapshot',
      mime_type: 'image/jpeg',
    };

    const publicBundle = compileArchive({
      mode: 'public',
      siteConfig: SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      generatedAt: WINDOW_END,
      people: [arthur, livingRelative],
      events: [livingEvent],
      places: [],
      kinship: [],
      sources: [],
      media: [pdfOnlyMedia, svgMedia, livingMedia, livingEventMedia],
      narratives: [],
    }).bundle;

    const batches = new Map<string, RevisionBatchMeta>([
      ['b_pdf', makeBatchMeta({ batch_id: 'b_pdf', title: 'Added 1930 Census PDF' })],
      ['b_svg', makeBatchMeta({ batch_id: 'b_svg', title: 'Added Diagram' })],
      ['b_shared_portrait', makeBatchMeta({ batch_id: 'b_shared_portrait', title: 'Updated Arthur Jones' })],
      ['b_living_media', makeBatchMeta({ batch_id: 'b_living_media', title: 'Added Reunion Photo' })],
      [
        'b_living_event_media',
        makeBatchMeta({ batch_id: 'b_living_event_media', title: 'Added Event Photo' }),
      ],
    ]);

    const revisions: RevisionRecord[] = [
      makeRevision({ revision_id: 1, batch_id: 'b_pdf', entity_type: 'media', entity_id: pdfOnlyMedia.id }),
      makeRevision({ revision_id: 2, batch_id: 'b_svg', entity_type: 'media', entity_id: svgMedia.id }),
      makeRevision({
        revision_id: 3,
        batch_id: 'b_shared_portrait',
        entity_type: 'person',
        entity_id: arthur.id,
      }),
      makeRevision({
        revision_id: 4,
        batch_id: 'b_living_media',
        entity_type: 'media',
        entity_id: livingMedia.id,
      }),
      makeRevision({
        revision_id: 5,
        batch_id: 'b_living_event_media',
        entity_type: 'media',
        entity_id: livingEventMedia.id,
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [arthur, livingRelative],
      rawEvents: [livingEvent],
      rawMedia: [pdfOnlyMedia, svgMedia, livingMedia, livingEventMedia],
      siteConfig: SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: batches,
    });

    const allBullets = digest.sections.flatMap((s) => s.bullets);
    const byId = new Map(allBullets.map((b) => [b.id, b]));

    // Living media bullets are completely withheld by the privacy wall
    expect(byId.has('b_living_media')).toBe(false);
    expect(byId.has('b_living_event_media')).toBe(false);
    expect(digest.excluded_summary.privacy).toBe(2);

    // Non-image media and shared-living-path portraits remain safe text-only bullets with no previewMedia
    expect(byId.get('b_pdf')?.previewMedia).toBeUndefined();
    expect(byId.get('b_svg')?.previewMedia).toBeUndefined();
    expect(byId.get('b_shared_portrait')?.previewMedia).toBeUndefined();
  });
});

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import type {
  ArchiveBundle,
  KinshipEdge,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from '../schemas/entities.js';
import type { RevisionBatchMeta, RevisionRecord } from '../schemas/revisions.js';
import {
  buildLivingTextGuard,
  type CompiledWeeklyDigest,
  compileWeeklyDigest,
  DIGEST_SECTION_KINDS,
  type DigestSectionKind,
  formatDigestDateRange,
  MAX_BULLETS_PER_SECTION,
  MAX_LINKED_RECORDS_PER_BULLET,
  MAX_TOTAL_BULLETS,
  normalizeTextForLivingGuard,
} from './compileWeeklyDigest.js';

const HEGEL_SETTINGS = {
  testCases: 60,
  database: hegel.Database.disabled,
  derandomize: true,
} as const;

const REFERENCE_YEAR = 2026;
const WINDOW_START = '2026-11-28T00:00:00.000Z';
const WINDOW_END = '2026-12-05T23:59:59.000Z';
const IN_WINDOW_TIME = '2026-12-02T14:00:00.000Z';

const BASE_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Valley Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_VALLEY_ARCHIVE',
  },
  defaultBranchId: 'alder_main',
  branches: [
    {
      id: 'alder_main',
      label: 'Alder Main',
      surnames: ['Alder'],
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
  const given = overrides.given_name ?? parts[0] ?? 'Unknown';
  const surname = overrides.surname ?? parts.slice(1).join(' ');
  return {
    slug: overrides.id.replaceAll('_', '-'),
    given_name: given,
    surname,
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: null,
    ...overrides,
  };
}

function makePlace(id: string, name: string): Place {
  return {
    id,
    slug: id.replaceAll('_', '-'),
    name,
    full_name: `${name}, Michigan, USA`,
    place_type: 'town',
    parent_id: null,
    lat: 42.87,
    lng: -85.86,
  };
}

function makeSource(id: string, citation: string): SourceRecord {
  return {
    id,
    citation,
    source_type: 'census',
  };
}

function makeNarrative(overrides: Partial<Narrative> & { id: string; title: string }): Narrative {
  return {
    slug: overrides.id.replaceAll('_', '-'),
    body_md: 'Historical archive narrative.',
    person_ids: [],
    place_ids: [],
    event_ids: [],
    source_ids: [],
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> & { id: string; file: string; caption: string }): MediaItem {
  return {
    kind: 'family_photo',
    ...overrides,
  };
}

function makeEvent(overrides: Partial<RawEvent> & { id: string; title: string }): RawEvent {
  return {
    scope: 'personal',
    event_kind: 'point_event',
    edtf_date: '1880',
    place_id: null,
    summary: 'Historical event record.',
    participants: [],
    sources: [],
    ...overrides,
  };
}

function makeRevision(overrides: Partial<RevisionRecord> & { revision_id: number }): RevisionRecord {
  return {
    batch_id: null,
    entity_type: 'person',
    entity_id: 'p_sidney',
    parent_revision_id: null,
    action: 'update',
    reverted_revision_id: null,
    author_id: 'user_morgan',
    author_name: 'Morgan',
    author_type: 'human',
    summary: 'Updated archival record details',
    has_primary_source: true,
    change_kind: null,
    include_in_digest: null,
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
    change_kind: 'research',
    notes: null,
    include_in_digest: true,
    revision_count: 1,
    author_id: 'user_morgan',
    author_name: 'Morgan',
    author_type: 'human',
    reverted_at: null,
    updated_at: null,
    updated_by: null,
    created_at: IN_WINDOW_TIME,
    ...overrides,
  };
}

function compilePublicTestBundle(params: {
  people: readonly RawPerson[];
  events?: readonly RawEvent[];
  places?: readonly Place[];
  sources?: readonly SourceRecord[];
  media?: readonly MediaItem[];
  narratives?: readonly Narrative[];
  kinship?: readonly KinshipEdge[];
}): ArchiveBundle {
  return compileArchive({
    mode: 'public',
    siteConfig: BASE_SITE_CONFIG,
    referenceYear: REFERENCE_YEAR,
    generatedAt: '2026-12-05T00:00:00.000Z',
    people: [...params.people],
    events: [...(params.events ?? [])],
    places: [...(params.places ?? [])],
    kinship: [...(params.kinship ?? [])],
    sources: [...(params.sources ?? [])],
    media: [...(params.media ?? [])],
    narratives: [...(params.narratives ?? [])],
  }).bundle;
}

function collectAllRenderedStrings(digest: CompiledWeeklyDigest): string {
  const parts: string[] = [digest.subject, digest.dateRange];
  for (const section of digest.sections) {
    parts.push(section.heading);
    if (section.overflowLabel) {
      parts.push(section.overflowLabel);
    }
    if (section.overflowPath) {
      parts.push(section.overflowPath);
    }
    for (const bullet of section.bullets) {
      parts.push(bullet.title, bullet.attribution);
      if (bullet.notes) {
        parts.push(bullet.notes);
      }
      for (const link of bullet.linkedRecords) {
        parts.push(link.label, link.path, link.entityId);
      }
    }
  }
  for (const held of digest.held_unreviewed_batches) {
    parts.push(held.title, held.author_name, held.review_path);
  }
  for (const excl of digest.excluded_items) {
    parts.push(excl.id, excl.reason);
  }
  for (const warn of digest.duplicate_event_warnings) {
    parts.push(warn.personId, warn.personName, warn.firstTitle, warn.secondTitle);
  }
  return parts.join('\n');
}

const LIVING_GIVEN_POOL = ['Álex', 'Renée', 'Chloé', 'Nadia', 'Sören', 'Mateo'] as const;
const LIVING_SURNAME_POOL = ['Vance-Smith', 'O’Connor-Alder', 'Delgado', 'Kowalski'] as const;
const LIVING_ALT_POOL = ['Lexi-Rae', 'Nadi', 'Soren-Jr', 'Renee-May'] as const;

const LEAK_VECTOR_POOL = [
  'living_id',
  'living_slug',
  'living_full_name',
  'living_alt_name',
  'living_diacritic_stripped',
  'living_possessive_ascii',
  'living_possessive_curly',
  'living_hyphen_maiden',
  'living_mixed_event',
  'living_narrative',
  'living_media_direct',
  'living_media_caption',
  'living_media_title',
  'living_notes',
  'living_standalone_summary',
  'living_homonymous_full',
  'living_homonymous_bare_given',
  'living_kinship_edge',
  'living_media_r2_key',
] as const;

describe('compileWeeklyDigest — fail-closed living-person zero-leak invariant (60-case Hegel suite)', () => {
  it('never leaks living IDs, slugs, full_name, alt_names, diacritics, possessives, hyphenated maiden names, homonyms, mixed events, media captions/titles, notes/summaries, or R2 keys', () => {
    hegel.test((tc) => {
      const livingGiven = tc.draw(gs.sampledFrom([...LIVING_GIVEN_POOL]));
      const livingSurname = tc.draw(gs.sampledFrom([...LIVING_SURNAME_POOL]));
      const livingAlt = tc.draw(gs.sampledFrom([...LIVING_ALT_POOL]));
      const leakVector = tc.draw(gs.sampledFrom([...LEAK_VECTOR_POOL]));
      const injectIntoSubject = tc.draw(gs.booleans());
      const useBirthYearCutoff = tc.draw(gs.booleans());
      const sectionKind = tc.draw(gs.sampledFrom([...DIGEST_SECTION_KINDS]));

      const livingId = 'p_living_secret_99';
      const livingSlug = 'living-secret-relative';
      const livingFullName = `${livingGiven} ${livingSurname}`;
      const foldedGiven = normalizeTextForLivingGuard(livingGiven);
      const foldedFull = normalizeTextForLivingGuard(livingFullName);
      const foldedAlt = normalizeTextForLivingGuard(livingAlt);

      const livingPerson = makePerson({
        id: livingId,
        slug: livingSlug,
        full_name: livingFullName,
        given_name: livingGiven,
        surname: livingSurname,
        alt_names: [livingAlt],
        is_living: !useBirthYearCutoff,
        birth_edtf: useBirthYearCutoff ? '1994' : '1988',
        death_edtf: '',
      });

      const deceasedSidney = makePerson({
        id: 'p_sidney_1850',
        slug: 'sidney-alder',
        full_name: 'Sidney Alder',
        given_name: 'Sidney',
        surname: 'Alder',
        is_living: false,
        birth_edtf: '1850',
        death_edtf: '1922',
      });

      const homonymousExactAncestor = makePerson({
        id: 'p_homonym_exact_1840',
        slug: 'homonym-exact-ancestor',
        full_name: livingFullName,
        given_name: livingGiven,
        surname: livingSurname,
        is_living: false,
        birth_edtf: '1840',
        death_edtf: '1905',
      });

      const homonymousGivenAncestor = makePerson({
        id: 'p_homonym_given_1845',
        slug: 'homonym-given-ancestor',
        full_name: `${livingGiven} Henderson`,
        given_name: livingGiven,
        surname: 'Henderson',
        is_living: false,
        birth_edtf: '1845',
        death_edtf: '1910',
      });

      const mixedEvent = makeEvent({
        id: 'ev_mixed_1999',
        title: 'Family reunion gathering',
        edtf_date: '1999',
        participants: [
          { person_id: deceasedSidney.id, role: 'attendee' },
          { person_id: livingId, role: 'attendee' },
        ],
      });

      const livingNarrative = makeNarrative({
        id: 'nar_living_1',
        title: 'Modern family memoir',
        subject_person_id: livingId,
        person_ids: [deceasedSidney.id, livingId],
      });

      const livingMediaFile = 'r2/uploads/2026/secret-living-photo.jpg';
      const livingMedia = makeMedia({
        id: 'med_living_1',
        file: livingMediaFile,
        caption: 'Summer porch snapshot',
        person_id: livingId,
      });

      const deceasedMediaFile = 'r2/uploads/1895/sidney-farmstead.jpg';
      const captionLeakyMedia = makeMedia({
        id: 'med_caption_leak',
        file: deceasedMediaFile,
        caption:
          leakVector === 'living_media_caption'
            ? `Farmstead photo donated by ${livingGiven}’s family`
            : 'Historic 1895 farmstead portrait',
        person_id: deceasedSidney.id,
      });

      const rawPeople = [livingPerson, deceasedSidney, homonymousExactAncestor, homonymousGivenAncestor];
      const rawEvents = [mixedEvent];
      const rawNarratives = [livingNarrative];
      const rawMedia = [livingMedia, captionLeakyMedia];

      const publicBundle = compilePublicTestBundle({
        people: rawPeople,
        events: rawEvents,
        narratives: rawNarratives,
        media: rawMedia,
      });

      const revisions: RevisionRecord[] = [];
      const batchesById = new Map<string, RevisionBatchMeta>();

      revisions.push(
        makeRevision({
          revision_id: 1,
          batch_id: 'b_clean_sidney',
          entity_type: 'person',
          entity_id: deceasedSidney.id,
          action: 'update',
          summary: 'Verified 1880 census record for Sidney Alder',
        })
      );
      batchesById.set(
        'b_clean_sidney',
        makeBatchMeta({
          batch_id: 'b_clean_sidney',
          change_kind: 'research',
          title: 'Verified 1880 census record for Sidney Alder',
        })
      );

      const leakyBatchId = 'b_leaky_vector';
      const addLeakyBatch = (
        title: string,
        revOverrides: Partial<RevisionRecord>,
        notes: string | null = null
      ) => {
        revisions.push(
          makeRevision({
            revision_id: 2,
            batch_id: leakyBatchId,
            entity_type: 'person',
            entity_id: deceasedSidney.id,
            action: 'update',
            summary: title,
            ...revOverrides,
          })
        );
        batchesById.set(
          leakyBatchId,
          makeBatchMeta({
            batch_id: leakyBatchId,
            change_kind: sectionKind,
            title,
            notes,
          })
        );
      };

      switch (leakVector) {
        case 'living_id':
          addLeakyBatch(`Linked record ${livingId} to archive`, {});
          break;
        case 'living_slug':
          addLeakyBatch(`Updated profile /person/${livingSlug}`, {});
          break;
        case 'living_full_name':
          addLeakyBatch(`Added research notes for ${livingFullName}`, {});
          break;
        case 'living_alt_name':
          addLeakyBatch(`Found family letter mentioning ${livingAlt}`, {});
          break;
        case 'living_diacritic_stripped':
          addLeakyBatch(`Updated biography mentioning ${foldedGiven}`, {});
          break;
        case 'living_possessive_ascii':
          addLeakyBatch(`Transcribed ${foldedGiven}'s family Bible entry`, {});
          break;
        case 'living_possessive_curly':
          addLeakyBatch(`Transcribed ${livingGiven}’s family Bible entry`, {});
          break;
        case 'living_hyphen_maiden':
          addLeakyBatch(`Added records for ${livingFullName.replaceAll('-', ' ')}`, {});
          break;
        case 'living_mixed_event':
          addLeakyBatch('Added reunion event', {
            entity_type: 'event',
            entity_id: mixedEvent.id,
            action: 'create',
            after_json: {
              id: mixedEvent.id,
              title: mixedEvent.title,
              participants: mixedEvent.participants,
            },
          });
          break;
        case 'living_narrative':
          addLeakyBatch('Published family memoir', {
            entity_type: 'narrative',
            entity_id: livingNarrative.id,
            action: 'create',
            after_json: {
              id: livingNarrative.id,
              title: livingNarrative.title,
              subject_person_id: livingId,
              person_ids: [deceasedSidney.id, livingId],
            },
          });
          break;
        case 'living_media_direct':
          addLeakyBatch('Uploaded summer porch photo', {
            entity_type: 'media',
            entity_id: livingMedia.id,
            action: 'create',
            after_json: {
              id: livingMedia.id,
              file: livingMediaFile,
              caption: 'Summer porch snapshot',
              person_id: livingId,
            },
          });
          break;
        case 'living_media_caption':
          addLeakyBatch('Uploaded historic farmstead scan', {
            entity_type: 'media',
            entity_id: captionLeakyMedia.id,
            action: 'create',
            after_json: {
              id: captionLeakyMedia.id,
              file: deceasedMediaFile,
              caption: captionLeakyMedia.caption,
              person_id: deceasedSidney.id,
            },
          });
          break;
        case 'living_media_title':
          addLeakyBatch('Uploaded historic farmstead scan', {
            entity_type: 'media',
            entity_id: captionLeakyMedia.id,
            action: 'create',
            after_json: {
              id: captionLeakyMedia.id,
              file: deceasedMediaFile,
              caption: 'Clean caption',
              title: `Photo from ${livingGiven}'s attic`,
              person_id: deceasedSidney.id,
            },
          });
          break;
        case 'living_notes':
          addLeakyBatch('Verified 1880 census entry', {}, `Confirmed with ${livingGiven}'s scrapbook`);
          break;
        case 'living_standalone_summary':
          revisions.push(
            makeRevision({
              revision_id: 2,
              batch_id: null,
              entity_type: 'person',
              entity_id: deceasedSidney.id,
              action: 'update',
              change_kind: 'fix',
              summary: `Corrected date per ${livingGiven}’s notes`,
            })
          );
          break;
        case 'living_homonymous_full':
          addLeakyBatch(`Updated 1880 census for ${livingFullName}`, {
            entity_type: 'person',
            entity_id: homonymousExactAncestor.id,
          });
          break;
        case 'living_homonymous_bare_given':
          addLeakyBatch(`Updated birth record for ${livingGiven}`, {
            entity_type: 'person',
            entity_id: homonymousGivenAncestor.id,
          });
          break;
        case 'living_kinship_edge':
          addLeakyBatch('Linked parent relationship', {
            entity_type: 'kinship_edge',
            entity_id: `kin_${deceasedSidney.id}_${livingId}`,
            action: 'create',
            after_json: { from: deceasedSidney.id, to: livingId, relation: 'parent' },
          });
          break;
        case 'living_media_r2_key':
          addLeakyBatch(`Uploaded scan ${deceasedMediaFile}`, {
            entity_type: 'media',
            entity_id: captionLeakyMedia.id,
            action: 'create',
            after_json: {
              id: captionLeakyMedia.id,
              file: deceasedMediaFile,
              caption: 'Clean farmstead portrait',
              person_id: deceasedSidney.id,
            },
          });
          break;
      }

      const customSubject = injectIntoSubject ? `Weekly Updates from ${livingGiven}'s Archive` : undefined;

      const digest = compileWeeklyDigest({
        publicBundle,
        rawPeople,
        rawEvents,
        rawNarratives,
        rawMedia,
        siteConfig: BASE_SITE_CONFIG,
        referenceYear: REFERENCE_YEAR,
        windowStart: WINDOW_START,
        windowEnd: WINDOW_END,
        revisions,
        batchesById,
        customSubject,
      });

      const rendered = collectAllRenderedStrings(digest);
      const renderedFolded = normalizeTextForLivingGuard(rendered);

      expect(rendered).not.toContain(livingId);
      expect(rendered).not.toContain(livingSlug);
      expect(rendered).not.toContain(livingMediaFile);
      expect(rendered).not.toContain(deceasedMediaFile);
      expect(renderedFolded).not.toContain(foldedFull);
      expect(renderedFolded).not.toContain(foldedAlt);
      expect(renderedFolded).not.toContain(foldedGiven);

      expect(digest.excluded_summary.privacy).toBeGreaterThanOrEqual(1);
      expect(digest.excluded_items.some((e) => e.reason === 'withheld_privacy')).toBe(true);

      expect(digest.totalSubstantiveItems).toBe(1);
      expect(digest.isEmpty).toBe(false);

      if (injectIntoSubject) {
        expect(digest.subjectFallbackUsed).toBe(true);
        expect(digest.subject).toBe(`Weekly Archive Updates — ${digest.dateRange}`);
      } else {
        expect(digest.subjectFallbackUsed).toBe(false);
      }
    }, HEGEL_SETTINGS);
  });

  it('enforces volume budgets (<= 5/section, <= 15 total, <= 3 linked records) and create-then-delete cancellation across generated workloads', () => {
    hegel.test((tc) => {
      const countsBySection: Record<DigestSectionKind, number> = {
        addition: tc.draw(gs.integers({ minValue: 0, maxValue: 9 })),
        story: tc.draw(gs.integers({ minValue: 0, maxValue: 9 })),
        research: tc.draw(gs.integers({ minValue: 0, maxValue: 9 })),
        fix: tc.draw(gs.integers({ minValue: 0, maxValue: 9 })),
      };
      const createDeleteCount = tc.draw(gs.integers({ minValue: 0, maxValue: 4 }));

      const people: RawPerson[] = [];
      for (let i = 0; i < 6; i += 1) {
        people.push(
          makePerson({
            id: `p_anc_${i}`,
            slug: `ancestor-${i}`,
            full_name: `Ancestor Person ${i}`,
            given_name: `Ancestor${i}`,
            surname: 'Alder',
            birth_edtf: `${1820 + i}`,
            death_edtf: `${1890 + i}`,
          })
        );
      }
      const places = [makePlace('pl_hudson', 'Hudsonville')];
      const sources = [makeSource('src_1880', '1880 US Federal Census')];
      const narratives = [
        makeNarrative({
          id: 'nar_farm',
          title: 'The Alder Farmstead',
          subject_person_id: 'p_anc_0',
          person_ids: ['p_anc_0'],
        }),
      ];

      const publicBundle = compilePublicTestBundle({
        people,
        places,
        sources,
        narratives,
      });

      const revisions: RevisionRecord[] = [];
      const batchesById = new Map<string, RevisionBatchMeta>();
      let revId = 1;
      let expectedSubstantive = 0;

      for (const kind of DIGEST_SECTION_KINDS) {
        const count = countsBySection[kind];
        for (let i = 0; i < count; i += 1) {
          const batchId = `b_${kind}_${i}`;
          const isHuman = i % 2 === 0;
          const touchedCount = (i % 5) + 1;
          const revTime = `2026-12-0${(i % 5) + 1}T10:00:00.000Z`;
          for (let pIdx = 0; pIdx < touchedCount; pIdx += 1) {
            revisions.push(
              makeRevision({
                revision_id: revId++,
                batch_id: batchId,
                entity_type: 'person',
                entity_id: `p_anc_${pIdx}`,
                action: 'update',
                author_type: isHuman ? 'human' : 'agent',
                author_name: isHuman ? 'Morgan' : 'research-bot',
                created_at: revTime,
                review: isHuman
                  ? null
                  : {
                      target_kind: 'batch',
                      target_id: batchId,
                      reviewer_id: 'admin_1',
                      reviewer_name: 'Clara',
                      note: null,
                      reviewed_at: revTime,
                    },
              })
            );
          }
          batchesById.set(
            batchId,
            makeBatchMeta({
              batch_id: batchId,
              change_kind: kind,
              title: `Verified ${kind} batch number ${i}`,
              author_type: isHuman ? 'human' : 'agent',
              author_name: isHuman ? 'Morgan' : 'research-bot',
              created_at: revTime,
              revision_count: touchedCount,
            })
          );
          expectedSubstantive += 1;
        }
      }

      for (let d = 0; d < createDeleteCount; d += 1) {
        const tempId = `p_temp_deleted_${d}`;
        const batchId = `b_temp_${d}`;
        revisions.push(
          makeRevision({
            revision_id: revId++,
            batch_id: batchId,
            entity_type: 'person',
            entity_id: tempId,
            action: 'create',
            summary: 'Added temporary duplicate person',
          }),
          makeRevision({
            revision_id: revId++,
            batch_id: batchId,
            entity_type: 'person',
            entity_id: tempId,
            action: 'delete',
            summary: 'Deleted temporary duplicate person',
          })
        );
        batchesById.set(
          batchId,
          makeBatchMeta({
            batch_id: batchId,
            change_kind: 'addition',
            title: `Temporary entity ${d}`,
            revision_count: 2,
          })
        );
      }

      const digest = compileWeeklyDigest({
        publicBundle,
        rawPeople: people,
        siteConfig: BASE_SITE_CONFIG,
        referenceYear: REFERENCE_YEAR,
        windowStart: WINDOW_START,
        windowEnd: WINDOW_END,
        revisions,
        batchesById,
      });

      expect(digest.totalSubstantiveItems).toBe(expectedSubstantive);
      expect(digest.isEmpty).toBe(expectedSubstantive === 0);
      expect(digest.totalVisibleBullets).toBeLessThanOrEqual(MAX_TOTAL_BULLETS);
      expect(digest.excluded_summary.create_delete_cancelled).toBe(createDeleteCount * 2);

      let sumVisible = 0;
      let sumTotal = 0;
      for (const section of digest.sections) {
        expect(section.bullets.length).toBeLessThanOrEqual(MAX_BULLETS_PER_SECTION);
        expect(section.overflowCount).toBe(section.totalCount - section.bullets.length);
        if (section.overflowCount > 0) {
          expect(section.overflowLabel).toContain(`+${section.overflowCount} more`);
          expect(section.overflowPath).toContain(`change_kind=${section.kind}`);
        } else {
          expect(section.overflowLabel).toBeNull();
          expect(section.overflowPath).toBeNull();
        }
        for (const bullet of section.bullets) {
          expect(bullet.linkedRecords.length).toBeLessThanOrEqual(MAX_LINKED_RECORDS_PER_BULLET);
          if (bullet.distinctPeopleCount > MAX_LINKED_RECORDS_PER_BULLET) {
            expect(bullet.extraLinkedRecordCount).toBe(
              bullet.distinctPeopleCount - MAX_LINKED_RECORDS_PER_BULLET
            );
          }
        }
        sumVisible += section.bullets.length;
        sumTotal += section.totalCount;
      }
      expect(sumVisible).toBe(digest.totalVisibleBullets);
      expect(sumTotal).toBe(expectedSubstantive);
    }, HEGEL_SETTINGS);
  });
});

describe('compileWeeklyDigest — aggregation, review gates, coalescing & warnings', () => {
  it('rejects non-public ArchiveBundle to enforce the fail-closed privacy wall', () => {
    const deceased = makePerson({ id: 'p_1', full_name: 'Sidney Alder' });
    const privateBundle = compileArchive({
      mode: 'private',
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      generatedAt: '2026-12-05T00:00:00.000Z',
      people: [deceased],
      events: [],
      places: [],
      kinship: [],
      sources: [],
    }).bundle;

    expect(() =>
      compileWeeklyDigest({
        publicBundle: privateBundle,
        rawPeople: [deceased],
        siteConfig: BASE_SITE_CONFIG,
        referenceYear: REFERENCE_YEAR,
        windowStart: WINDOW_START,
        windowEnd: WINDOW_END,
        revisions: [],
        batchesById: {},
      })
    ).toThrow(/requires a 'public'-mode ArchiveBundle/);
  });

  it('disambiguates deceased ancestor with same given_name when full name is used, but fails closed on bare given_name', () => {
    const livingAlex = makePerson({
      id: 'p_living_alex',
      slug: 'alex-alder',
      full_name: 'Alex Alder',
      given_name: 'Alex',
      surname: 'Alder',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
    });
    const deceasedAlexHenderson = makePerson({
      id: 'p_alex_henderson',
      slug: 'alex-henderson',
      full_name: 'Alex Henderson',
      given_name: 'Alex',
      surname: 'Henderson',
      is_living: false,
      birth_edtf: '1848',
      death_edtf: '1918',
    });

    const guard = buildLivingTextGuard({
      rawPeople: [livingAlex, deceasedAlexHenderson],
      privacy: BASE_SITE_CONFIG.privacy,
      referenceYear: REFERENCE_YEAR,
    });

    const touched = new Set([deceasedAlexHenderson.id]);
    expect(
      guard.matches('Updated 1880 census for Alex Henderson', { touchedDeceasedPersonIds: touched })
    ).toBe(false);
    expect(guard.matches('Updated 1880 census for Alex', { touchedDeceasedPersonIds: touched })).toBe(true);
    expect(guard.matches('Updated 1880 census for Alex Henderson')).toBe(true);
  });

  it('enforces hard exclusions, steward review gate, chunked batch_group_id deduplication, and manual_force override', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const clara = makePerson({ id: 'p_clara', full_name: 'Clara Alder' });
    const publicBundle = compilePublicTestBundle({ people: [sidney, clara] });

    const revisions: RevisionRecord[] = [
      makeRevision({
        revision_id: 1,
        batch_id: 'b_seed',
        entity_id: sidney.id,
        author_type: 'system_seed',
      }),
      makeRevision({
        revision_id: 2,
        batch_id: 'b_chore',
        entity_id: sidney.id,
      }),
      makeRevision({
        revision_id: 3,
        batch_id: 'b_reverted_target',
        entity_id: sidney.id,
      }),
      makeRevision({
        revision_id: 4,
        batch_id: 'b_revert_op',
        entity_id: sidney.id,
        action: 'revert',
        reverted_revision_id: 3,
      }),
      makeRevision({
        revision_id: 5,
        batch_id: 'b_prev_sent',
        entity_id: sidney.id,
      }),
      makeRevision({
        revision_id: 6,
        batch_id: 'b_chunk_1',
        entity_id: sidney.id,
        author_type: 'agent',
        author_name: 'bot',
        review: {
          target_kind: 'batch',
          target_id: 'b_chunk_1',
          reviewer_id: 'u_steward',
          reviewer_name: 'Elena',
          note: null,
          reviewed_at: '2026-12-03T10:00:00.000Z',
        },
      }),
      makeRevision({
        revision_id: 7,
        batch_id: 'b_chunk_2',
        entity_id: clara.id,
        author_type: 'agent',
        author_name: 'bot',
        review: null,
      }),
      makeRevision({
        revision_id: 8,
        batch_id: 'b_delayed_approval',
        entity_id: clara.id,
        author_type: 'agent',
        author_name: 'bot',
        created_at: '2026-11-20T09:00:00.000Z',
        review: {
          target_kind: 'batch',
          target_id: 'b_delayed_approval',
          reviewer_id: 'u_steward',
          reviewer_name: 'Elena',
          note: null,
          reviewed_at: '2026-12-03T12:00:00.000Z',
        },
      }),
    ];

    const batchesById: Record<string, RevisionBatchMeta> = {
      b_seed: makeBatchMeta({
        batch_id: 'b_seed',
        change_kind: 'addition',
        title: 'Seed archive',
        author_type: 'system_seed',
      }),
      b_chore: makeBatchMeta({
        batch_id: 'b_chore',
        change_kind: 'chore',
        title: 'Tidy citations',
        include_in_digest: false,
      }),
      b_reverted_target: makeBatchMeta({
        batch_id: 'b_reverted_target',
        change_kind: 'fix',
        title: 'Mistaken date fix',
        reverted_at: '2026-12-02T15:00:00.000Z',
      }),
      b_prev_sent: makeBatchMeta({
        batch_id: 'b_prev_sent',
        change_kind: 'research',
        title: 'Previously mailed census discovery',
      }),
      b_chunk_1: makeBatchMeta({
        batch_id: 'b_chunk_1',
        batch_group_id: 'grp_sync_1',
        change_kind: 'addition',
        title: 'Imported 1880 Michigan branch',
        author_type: 'agent',
        author_name: 'bot',
      }),
      b_chunk_2: makeBatchMeta({
        batch_id: 'b_chunk_2',
        batch_group_id: 'grp_sync_1',
        change_kind: 'addition',
        title: 'Imported 1880 Michigan branch',
        author_type: 'agent',
        author_name: 'bot',
      }),
      b_delayed_approval: makeBatchMeta({
        batch_id: 'b_delayed_approval',
        change_kind: 'research',
        title: 'Verified Clara Alder marriage license',
        author_type: 'agent',
        author_name: 'bot',
        created_at: '2026-11-20T09:00:00.000Z',
      }),
    };

    const scheduled = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney, clara],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById,
      previouslyIncludedBatchIds: ['b_prev_sent'],
      triggerKind: 'scheduled',
      agentBatchPolicy: 'require_review',
    });

    expect(scheduled.excluded_summary.system_seed).toBeGreaterThanOrEqual(1);
    expect(scheduled.excluded_summary.chore).toBe(1);
    expect(scheduled.excluded_summary.reverted).toBeGreaterThanOrEqual(2);
    expect(scheduled.excluded_summary.previously_included).toBe(1);
    expect(scheduled.excluded_summary.unreviewed_agent).toBe(1);
    expect(scheduled.held_unreviewed_batches).toHaveLength(1);
    expect(scheduled.held_unreviewed_batches[0]?.review_path).toBe('/changes?author=agent&unreviewed=1');

    const researchSection = scheduled.sections.find((s) => s.kind === 'research');
    expect(researchSection?.bullets).toHaveLength(1);
    expect(researchSection?.bullets[0]?.attribution).toBe('Archive Research Assistant (reviewed by Elena)');

    const forced = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney, clara],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById,
      previouslyIncludedBatchIds: ['b_prev_sent'],
      triggerKind: 'manual_force',
      agentBatchPolicy: 'include_all',
    });

    expect(forced.held_unreviewed_batches).toHaveLength(0);
    const additionSection = forced.sections.find((s) => s.kind === 'addition');
    expect(additionSection?.bullets).toHaveLength(1);
    expect(additionSection?.bullets[0]?.batchIds).toEqual(['b_chunk_1', 'b_chunk_2']);
    expect(additionSection?.bullets[0]?.attribution).toBe('Archive Research Assistant');
    expect(additionSection?.bullets[0]?.distinctPeopleCount).toBe(2);
    expect(forced.includedBatchIds).toContain('b_prev_sent');
  });

  it('coalesces standalone web edits by (primary_person_id, author_id, change_kind) and surfaces privacy-safe duplicate event warnings', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const ev1 = makeEvent({
      id: 'ev_census_1',
      title: '1880 US Federal Census',
      category: 'census',
      edtf_date: '1880',
      participants: [{ person_id: sidney.id, role: 'subject' }],
    });
    const ev2 = makeEvent({
      id: 'ev_census_2',
      title: '1880 Census Enumeration',
      category: 'census',
      edtf_date: '1880',
      participants: [{ person_id: sidney.id, role: 'subject' }],
    });
    const publicBundle = compilePublicTestBundle({
      people: [sidney],
      events: [ev1, ev2],
    });

    const revisions: RevisionRecord[] = [
      makeRevision({
        revision_id: 10,
        batch_id: null,
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'update',
        change_kind: 'fix',
        author_id: 'u_morgan',
        author_name: 'Morgan',
        before_json: { birth_edtf: '1851', death_edtf: '1920' },
        after_json: { birth_edtf: '1850', death_edtf: '1920' },
      }),
      makeRevision({
        revision_id: 11,
        batch_id: null,
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'update',
        change_kind: 'fix',
        author_id: 'u_morgan',
        author_name: 'Morgan',
        before_json: { surname: 'Alder', lineage_group: 'extended', primary_place_id: null },
        after_json: { surname: 'Alder', lineage_group: 'ancestor', primary_place_id: 'pl_1' },
      }),
      makeRevision({
        revision_id: 12,
        batch_id: 'b_dup_events',
        entity_type: 'event',
        entity_id: ev1.id,
        action: 'create',
        after_json: { ...ev1 },
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney],
      rawEvents: [ev1, ev2],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: {
        b_dup_events: makeBatchMeta({
          batch_id: 'b_dup_events',
          change_kind: 'research',
          title: 'Added 1880 census event for Sidney Alder',
        }),
      },
    });

    const fixSection = digest.sections.find((s) => s.kind === 'fix');
    expect(fixSection?.bullets).toHaveLength(1);
    expect(fixSection?.bullets[0]?.title).toContain('Updated Sidney Alder');
    expect(fixSection?.bullets[0]?.title).toContain('2 edits');
    expect(fixSection?.bullets[0]?.attribution).toBe('Morgan');

    expect(digest.duplicate_event_warnings).toHaveLength(1);
    expect(digest.duplicate_event_warnings[0]?.personId).toBe(sidney.id);
    expect(digest.duplicate_event_warnings[0]?.year).toBe(1880);
  });

  it('suppresses empty weeks and formats cross-year and same-day date ranges cleanly', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const publicBundle = compilePublicTestBundle({ people: [sidney] });

    const empty = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions: [],
      batchesById: {},
    });

    expect(empty.isEmpty).toBe(true);
    expect(empty.totalSubstantiveItems).toBe(0);
    expect(empty.totalVisibleBullets).toBe(0);
    expect(empty.dateRange).toBe('Nov 28 – Dec 5, 2026');
    expect(formatDigestDateRange('2026-12-28T00:00:00Z', '2027-01-03T23:59:59Z')).toBe(
      'Dec 28, 2026 – Jan 3, 2027'
    );
    expect(formatDigestDateRange('2026-12-05T00:00:00Z', '2026-12-05T23:59:59Z')).toBe('Dec 5, 2026');
  });

  it('orders linked records by person > narrative > place > source with +N more, cancels kinship create-delete, and withholds leaky held agent batches', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const clara = makePerson({ id: 'p_clara', full_name: 'Clara Alder' });
    const living = makePerson({
      id: 'p_living_nadia',
      slug: 'nadia-alder',
      full_name: 'Nadia Alder',
      given_name: 'Nadia',
      surname: 'Alder',
      is_living: true,
      birth_edtf: '1995',
      death_edtf: '',
    });
    const place = makePlace('pl_hudson', 'Hudsonville');
    const source = makeSource('src_1880', '1880 US Federal Census');
    const narrative = makeNarrative({
      id: 'nar_homestead',
      title: 'The Alder Homestead',
      subject_person_id: sidney.id,
      person_ids: [sidney.id, clara.id],
    });
    const media = makeMedia({
      id: 'med_1890',
      file: 'r2/1890/homestead.jpg',
      thumb_file: 'r2/1890/homestead-thumb.jpg',
      caption: 'Homestead porch in 1890',
      person_id: sidney.id,
    });
    const publicBundle = compilePublicTestBundle({
      people: [sidney, clara, living],
      places: [place],
      sources: [source],
      narratives: [narrative],
      media: [media],
    });

    const revisions: RevisionRecord[] = [
      // Multi-entity batch touching source, place, narrative, media, kinship_edge (all non-living)
      makeRevision({
        revision_id: 1,
        batch_id: 'b_rich',
        entity_type: 'source',
        entity_id: source.id,
        action: 'create',
      }),
      makeRevision({
        revision_id: 2,
        batch_id: 'b_rich',
        entity_type: 'place',
        entity_id: place.id,
        action: 'create',
      }),
      makeRevision({
        revision_id: 3,
        batch_id: 'b_rich',
        entity_type: 'narrative',
        entity_id: narrative.id,
        action: 'create',
        after_json: { subject_person_id: sidney.id, person_ids: [clara.id] },
      }),
      makeRevision({
        revision_id: 4,
        batch_id: 'b_rich',
        entity_type: 'media',
        entity_id: media.id,
        action: 'create',
        after_json: { person_id: sidney.id, caption: 'Homestead porch in 1890', file: media.file },
      }),
      makeRevision({
        revision_id: 5,
        batch_id: 'b_rich',
        entity_type: 'kinship_edge',
        entity_id: 'kin_sidney_clara',
        action: 'create',
        after_json: { from: sidney.id, to: clara.id, relation: 'spouse' },
      }),
      // Kinship create-then-delete in same window -> cancelled
      makeRevision({
        revision_id: 6,
        batch_id: 'b_kin_cancel',
        entity_type: 'kinship_edge',
        entity_id: 'kin_temp_1',
        action: 'create',
        after_json: { from: sidney.id, to: clara.id, relation: 'parent' },
      }),
      makeRevision({
        revision_id: 7,
        batch_id: 'b_kin_cancel',
        entity_type: 'kinship_edge',
        entity_id: 'kin_temp_1',
        action: 'delete',
        before_json: { from: sidney.id, to: clara.id, relation: 'parent' },
      }),
      // Unreviewed agent batch whose title mentions living person -> withheld for privacy (NOT placed in held_unreviewed_batches!)
      makeRevision({
        revision_id: 8,
        batch_id: 'b_leaky_held',
        entity_type: 'person',
        entity_id: sidney.id,
        author_type: 'agent',
        author_name: 'bot',
        review: null,
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney, clara, living],
      rawNarratives: [narrative],
      rawMedia: [media],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: {
        b_rich: makeBatchMeta({
          batch_id: 'b_rich',
          change_kind: 'story',
          title: 'Published the Alder Homestead story and sources',
        }),
        b_kin_cancel: makeBatchMeta({
          batch_id: 'b_kin_cancel',
          change_kind: 'research',
          title: 'Temporary kinship link',
        }),
        b_leaky_held: makeBatchMeta({
          batch_id: 'b_leaky_held',
          change_kind: 'research',
          title: 'Draft research referencing Nadia',
          author_type: 'agent',
          author_name: 'bot',
        }),
      },
    });

    const storySection = digest.sections.find((s) => s.kind === 'story');
    expect(storySection?.bullets).toHaveLength(1);
    const bullet = storySection?.bullets[0];
    // 5 total links (Clara, Sidney, Homestead narrative, Hudsonville place, 1880 Census source) -> top 3 + 2 more
    expect(bullet?.linkedRecords.map((r) => r.entityType)).toEqual(['person', 'person', 'narrative']);
    expect(bullet?.extraLinkedRecordCount).toBe(2);
    expect(digest.excluded_summary.create_delete_cancelled).toBe(2);
    expect(digest.held_unreviewed_batches).toHaveLength(0);
    expect(digest.excluded_summary.privacy).toBe(1);
  });

  it('handles standalone overrides, exclusions, primary-person resolution, field-count phrasing, and legacy/individually-reviewed batches', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const clara = makePerson({ id: 'p_clara', full_name: 'Clara Alder' });
    const place = makePlace('pl_hudson', 'Hudsonville');
    const narrative = makeNarrative({
      id: 'nar_clara',
      title: 'Clara Alder Memoir',
      person_ids: [clara.id],
    });
    const media = makeMedia({
      id: 'med_clara',
      file: 'r2/1895/clara.jpg',
      caption: 'Clara portrait 1895',
      person_id: clara.id,
    });
    const ev = makeEvent({
      id: 'ev_clara_1895',
      title: 'Clara graduation',
      edtf_date: '1895',
      participants: [{ person_id: clara.id, role: 'subject' }],
    });
    const publicBundle = compilePublicTestBundle({
      people: [sidney, clara],
      places: [place],
      narratives: [narrative],
      media: [media],
      events: [ev],
    });

    const revisions: RevisionRecord[] = [
      // Standalone chore -> excluded
      makeRevision({ revision_id: 1, batch_id: null, entity_id: sidney.id, change_kind: 'chore' }),
      // Standalone unreviewed agent -> excluded
      makeRevision({
        revision_id: 2,
        batch_id: null,
        entity_id: sidney.id,
        change_kind: 'fix',
        author_type: 'agent',
        review: null,
      }),
      // Standalone outside window -> excluded
      makeRevision({
        revision_id: 3,
        batch_id: null,
        entity_id: sidney.id,
        change_kind: 'fix',
        created_at: '2026-11-01T00:00:00.000Z',
      }),
      // Standalone 2 edits on event + media for Clara (0 diff fields -> "(2 edits)")
      makeRevision({
        revision_id: 4,
        batch_id: null,
        entity_type: 'event',
        entity_id: ev.id,
        action: 'create',
        change_kind: 'research',
        author_id: 'u_editor',
        author_name: '   ',
        after_json: { participants: [{ person_id: clara.id, role: 'subject' }] },
      }),
      makeRevision({
        revision_id: 5,
        batch_id: null,
        entity_type: 'media',
        entity_id: media.id,
        action: 'create',
        change_kind: 'research',
        author_id: 'u_editor',
        author_name: '   ',
        after_json: { person_id: clara.id, caption: 'Clara portrait 1895' },
      }),
      // Standalone 2 edits on narrative + person with 1 diff field -> 1-field phrasing
      makeRevision({
        revision_id: 6,
        batch_id: null,
        entity_type: 'narrative',
        entity_id: narrative.id,
        action: 'update',
        change_kind: 'story',
        author_id: 'u_story',
        author_name: 'Jamie',
        before_json: { title: 'Old', person_ids: [clara.id] },
        after_json: { title: 'Clara Alder Memoir', person_ids: [clara.id] },
      }),
      makeRevision({
        revision_id: 7,
        batch_id: null,
        entity_type: 'narrative',
        entity_id: narrative.id,
        action: 'update',
        change_kind: 'story',
        author_id: 'u_story',
        author_name: 'Jamie',
        before_json: { title: 'Clara Alder Memoir', person_ids: [clara.id] },
        after_json: { title: 'Clara Alder Memoir', person_ids: [clara.id] },
      }),
      // Standalone place with companion override rev_8
      makeRevision({
        revision_id: 8,
        batch_id: null,
        entity_type: 'place',
        entity_id: place.id,
        action: 'create',
        author_id: 'u_place',
        author_name: 'Sam',
      }),
      // Standalone 2 edits with 3+ diff fields -> "X, Y, and N other details"
      makeRevision({
        revision_id: 9,
        batch_id: null,
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'update',
        change_kind: 'fix',
        author_id: 'u_fix',
        author_name: 'Taylor',
        before_json: { birth_edtf: '1851', death_edtf: '1921', surname: 'Old', given_name: 'Sid' },
        after_json: { birth_edtf: '1850', death_edtf: '1920', surname: 'Alder', given_name: 'Sidney' },
      }),
      makeRevision({
        revision_id: 10,
        batch_id: null,
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'update',
        change_kind: 'fix',
        author_id: 'u_fix',
        author_name: 'Taylor',
        before_json: { lineage_group: 'extended' },
        after_json: { lineage_group: 'ancestor' },
      }),
      // Legacy pre-0011 agent batch (no batchesById entry, individually reviewed revisions)
      makeRevision({
        revision_id: 11,
        batch_id: 'b_legacy_agent',
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'create',
        author_type: 'agent',
        author_name: 'bot',
        summary: 'Legacy imported ancestor Sidney Alder',
        review: {
          target_kind: 'revision',
          target_id: '11',
          reviewer_id: 'u_admin',
          reviewer_name: 'Elena',
          note: null,
          reviewed_at: '2026-12-03T10:00:00.000Z',
        },
      }),
      // Outside-window human batch
      makeRevision({
        revision_id: 12,
        batch_id: 'b_old_window',
        entity_type: 'person',
        entity_id: sidney.id,
        created_at: '2026-11-01T00:00:00.000Z',
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney, clara],
      rawEvents: [ev],
      rawNarratives: [narrative],
      rawMedia: [media],
      siteConfig: { ...BASE_SITE_CONFIG, site: { ...BASE_SITE_CONFIG.site, title: '   ' } },
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: {
        rev_8: makeBatchMeta({
          batch_id: 'rev_8',
          change_kind: 'addition',
          title: 'Added Hudsonville town page',
        }),
        b_old_window: makeBatchMeta({
          batch_id: 'b_old_window',
          change_kind: 'fix',
          title: 'Old fix outside window',
          created_at: '2026-11-01T00:00:00.000Z',
        }),
      },
    });

    expect(digest.excluded_summary.chore).toBe(1);
    expect(digest.excluded_summary.unreviewed_agent).toBe(1);
    expect(digest.excluded_summary.outside_window).toBe(2);
    expect(digest.subject).toBe(`Weekly Archive Updates — ${digest.dateRange}`);

    const researchBullet = digest.sections.find((s) => s.kind === 'research')?.bullets[0];
    expect(researchBullet?.title).toContain('Updated Clara Alder (2 edits)');
    expect(researchBullet?.attribution).toBe('Family Member');

    const fixBullet = digest.sections.find((s) => s.kind === 'fix')?.bullets[0];
    expect(fixBullet?.title).toContain('other details — 2 edits');

    const additionBullets = digest.sections.find((s) => s.kind === 'addition')?.bullets ?? [];
    expect(additionBullets.some((b) => b.title === 'Added Hudsonville town page')).toBe(true);
    expect(
      additionBullets.some((b) => b.attribution === 'Archive Research Assistant (reviewed by Elena)')
    ).toBe(true);

    expect(formatDigestDateRange('not-a-date', 'also-bad')).toBe('not-a-date – also-bad');
    expect(formatDigestDateRange('2026-99-01T00:00:00Z', '2026-12-05T00:00:00Z')).toBe(
      '2026-99-01 – 2026-12-05'
    );
  });

  it('withholds direct living-person edits, raw kinship_edge IDs in titles, and handles empty guard text & createdAt ordering', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const living = makePerson({
      id: 'p_living_pat',
      slug: 'pat-alder',
      full_name: 'Pat Alder',
      given_name: 'Pat',
      surname: 'Alder',
      is_living: true,
      birth_edtf: '1990',
      death_edtf: '',
    });
    const publicBundle = compilePublicTestBundle({ people: [sidney, living] });
    const guard = buildLivingTextGuard({
      rawPeople: [sidney, living],
      privacy: BASE_SITE_CONFIG.privacy,
      referenceYear: REFERENCE_YEAR,
    });
    expect(guard.matches('')).toBe(false);
    expect(guard.matches('   ')).toBe(false);

    const revisions: RevisionRecord[] = [
      // Direct edit to living person -> withheld
      makeRevision({
        revision_id: 1,
        batch_id: 'b_direct_living',
        entity_type: 'person',
        entity_id: living.id,
        action: 'update',
      }),
      // Kinship edge whose raw ID appears in title -> withheld
      makeRevision({
        revision_id: 2,
        batch_id: 'b_kin_raw_id',
        entity_type: 'kinship_edge',
        entity_id: 'kin_raw_999',
        action: 'create',
        after_json: { from: sidney.id, to: sidney.id, relation: 'spouse' },
      }),
      // Two clean batches with same distinctPeopleCount & authorType, different createdAt
      makeRevision({
        revision_id: 3,
        batch_id: 'b_older',
        entity_type: 'person',
        entity_id: sidney.id,
        created_at: '2026-12-01T10:00:00.000Z',
      }),
      makeRevision({
        revision_id: 4,
        batch_id: 'b_newer',
        entity_type: 'person',
        entity_id: sidney.id,
        created_at: '2026-12-04T10:00:00.000Z',
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney, living],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: {
        b_direct_living: makeBatchMeta({
          batch_id: 'b_direct_living',
          change_kind: 'fix',
          title: 'Updated profile details',
        }),
        b_kin_raw_id: makeBatchMeta({
          batch_id: 'b_kin_raw_id',
          change_kind: 'research',
          title: 'Linked kin_raw_999 edge',
        }),
        b_older: makeBatchMeta({
          batch_id: 'b_older',
          change_kind: 'research',
          title: 'Earlier 1870 census record',
          created_at: '2026-12-01T10:00:00.000Z',
        }),
        b_newer: makeBatchMeta({
          batch_id: 'b_newer',
          change_kind: 'research',
          title: 'Later 1880 census record',
          created_at: '2026-12-04T10:00:00.000Z',
        }),
      },
      livingGuard: guard,
    });

    expect(digest.excluded_summary.privacy).toBe(2);
    const researchBullets = digest.sections.find((s) => s.kind === 'research')?.bullets ?? [];
    expect(researchBullets.map((b) => b.id)).toEqual(['b_newer', 'b_older']);
  });

  it('handles placeholder Living records, short <3-char given names, event-linked media privacy, standalone 2-field phrasing, and reviewed standalone agent edits', () => {
    const sidney = makePerson({ id: 'p_sidney', full_name: 'Sidney Alder' });
    const shortGivenLiving = makePerson({
      id: 'p_al',
      slug: 'al-li',
      full_name: 'Al Li',
      given_name: 'Al',
      surname: 'Li',
      alt_names: ['Living', ''],
      is_living: true,
      birth_edtf: '1999',
      death_edtf: '',
    });
    const redactedLiving = makePerson({
      id: 'p_redacted',
      slug: '',
      full_name: 'Living',
      given_name: 'Living',
      surname: '',
      is_living: true,
      birth_edtf: '',
      death_edtf: '',
    });
    const livingEv = makeEvent({
      id: 'ev_al_grad',
      title: 'Graduation',
      edtf_date: '2021',
      participants: [{ person_id: shortGivenLiving.id, role: 'subject' }],
    });
    const eventLinkedMedia = makeMedia({
      id: 'med_ev_linked',
      file: 'r2/2021/grad.jpg',
      caption: 'Ceremony program',
      event_id: livingEv.id,
    });
    const publicBundle = compilePublicTestBundle({
      people: [sidney, shortGivenLiving, redactedLiving],
      events: [livingEv],
      media: [eventLinkedMedia],
    });

    const guard = buildLivingTextGuard({
      rawPeople: [sidney, shortGivenLiving, redactedLiving],
      privacy: BASE_SITE_CONFIG.privacy,
      referenceYear: REFERENCE_YEAR,
    });
    // Placeholder "Living" and <3-char given name "Al" do NOT cause false positives on normal English words
    expect(guard.matches('Living conditions in 1880 Al-based ledger')).toBe(false);
    expect(guard.matches('Notes about Al Li')).toBe(true);
    expect(guard.matches('Record p_al updated')).toBe(true);
    expect(guard.matches('Profile al li updated')).toBe(true);

    const revisions: RevisionRecord[] = [
      // Media linked to an event with a living participant -> withheld via validateMediaForPrivacy
      makeRevision({
        revision_id: 1,
        batch_id: 'b_ev_media',
        entity_type: 'media',
        entity_id: eventLinkedMedia.id,
        action: 'create',
        after_json: {
          person_id: null,
          person_ids: ['p_sidney'],
          event_id: livingEv.id,
          caption: 'Ceremony program',
          file: eventLinkedMedia.file,
        },
      }),
      // Standalone 2-field coalesced update by reviewed agent
      makeRevision({
        revision_id: 2,
        batch_id: null,
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'update',
        change_kind: 'fix',
        author_id: 'bot_1',
        author_name: 'bot',
        author_type: 'agent',
        before_json: { birth_edtf: '1851', death_edtf: '1921' },
        after_json: { birth_edtf: '1850', death_edtf: '1920' },
        review: {
          target_kind: 'revision',
          target_id: '2',
          reviewer_id: 'u_admin',
          reviewer_name: 'Elena',
          note: null,
          reviewed_at: '2026-12-03T10:00:00.000Z',
        },
      }),
      makeRevision({
        revision_id: 3,
        batch_id: null,
        entity_type: 'person',
        entity_id: sidney.id,
        action: 'update',
        change_kind: 'fix',
        author_id: 'bot_1',
        author_name: 'bot',
        author_type: 'agent',
        before_json: { death_edtf: '1920' },
        after_json: { death_edtf: '1920' },
        review: {
          target_kind: 'revision',
          target_id: '3',
          reviewer_id: 'u_admin',
          reviewer_name: 'Elena',
          note: null,
          reviewed_at: '2026-12-04T10:00:00.000Z',
        },
      }),
    ];

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [sidney, shortGivenLiving, redactedLiving],
      rawEvents: [livingEv],
      rawMedia: [eventLinkedMedia],
      siteConfig: BASE_SITE_CONFIG,
      referenceYear: REFERENCE_YEAR,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      revisions,
      batchesById: {
        b_ev_media: makeBatchMeta({
          batch_id: 'b_ev_media',
          change_kind: 'addition',
          title: 'Added ceremony program scan',
        }),
      },
      livingGuard: guard,
    });

    expect(digest.excluded_summary.privacy).toBe(1);
    const fixBullet = digest.sections.find((s) => s.kind === 'fix')?.bullets[0];
    expect(fixBullet?.title).toBe('Updated Sidney Alder (birth date and death date — 2 edits)');
    expect(fixBullet?.attribution).toBe('Archive Research Assistant (reviewed by Elena)');
  });
});

import { describe, expect, it } from 'vitest';
import {
  applyPrivacyFilter,
  compileArchiveDual,
  filterMediaForPrivacy,
  getPersonResearchFrontierStatus,
  getPersonResearchLedger,
  KinloomSiteConfigSchema,
  PersonResearchLedgerSchema,
  parsePeopleYaml,
  RawPersonSchema,
  ResearchLedgerEntrySchema,
  redactSingleEvent,
  redactSingleNarrative,
  redactSinglePerson,
  stringifyYaml,
  stripLivingResearchExtensions,
  tryValidateArchiveBundle,
} from '../index.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  MediaItem,
  Narrative,
  Person,
  RawPerson,
} from '../schemas/entities.js';

function makeRawPerson(overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id: 'per_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1855',
    death_edtf: '1922',
    portrait_url: null,
    ...overrides,
  };
}

function makeCompiledPerson(overrides: Partial<Person> = {}): Person {
  return {
    ...makeRawPerson(overrides),
    birth_year: 1855,
    death_year: 1922,
    event_count: 2,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

describe('GPS negative-evidence research ledger schema and fast-path parity', () => {
  it('validates backward-compatible person records with and without research_ledger', () => {
    const entry = ResearchLedgerEntrySchema.parse({
      repository: 'FamilySearch Michigan Vital Records',
      query: 'Sidney Jones 1850-1865',
      date_checked: '2026-03-14',
      notes: 'No matching birth register found in Ottawa County.',
    });
    expect(entry.repository).toBe('FamilySearch Michigan Vital Records');

    const ledger = PersonResearchLedgerSchema.parse({
      status: 'offline_needed',
      exhausted_searches: [entry],
      negative_archives: ['Ottawa County Courthouse 1871 fire'],
      ruled_out: ['Sidney Jones (b. 1852, Kent County) — different parents'],
      spelling_variants: ['Sydney Jones', 'Sidney Joans'],
    });
    expect(ledger.status).toBe('offline_needed');

    const parsedPerson = RawPersonSchema.parse(
      makeRawPerson({
        extensions: {
          research_ledger: ledger,
          custom_flag: true,
        },
      })
    );
    expect(parsedPerson.extensions?.research_ledger).toEqual(ledger);
    expect(parsedPerson.extensions?.['custom_flag']).toBe(true);

    // YAML fast path falls back to Zod and validates research_ledger identically
    const validYaml = stringifyYaml([parsedPerson]);
    expect(parsePeopleYaml(validYaml)).toEqual([parsedPerson]);

    const invalidLedgerYaml = stringifyYaml([
      makeRawPerson({
        extensions: {
          research_ledger: {
            status: 'invalid_status',
          },
        } as unknown as RawPerson['extensions'],
      }),
    ]);
    expect(() => parsePeopleYaml(invalidLedgerYaml)).toThrow();

    // Bundle fast validator validates valid research_ledger inline and rejects invalid shapes
    const bundleWithLedger: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00.000Z',
        counts: {
          people: 1,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [
        makeCompiledPerson({
          extensions: {
            research_ledger: ledger,
          },
        }),
      ],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };
    expect(tryValidateArchiveBundle(bundleWithLedger)).toEqual(bundleWithLedger);

    const invalidBundleWithLedger: ArchiveBundle = {
      ...bundleWithLedger,
      people: [
        makeCompiledPerson({
          extensions: {
            research_ledger: {
              status: 'invalid_status',
            },
          } as unknown as RawPerson['extensions'],
        }),
      ],
    };
    expect(tryValidateArchiveBundle(invalidBundleWithLedger)).toBeNull();
  });
});

describe('living-person fail-closed redaction for research_ledger and research_notes', () => {
  it('strips research_ledger and research_notes for living people in public mode while keeping deceased ledgers', () => {
    const livingWithLedgerOnly = makeCompiledPerson({
      id: 'per_living_1',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      is_living: true,
      birth_edtf: '1988-04-12',
      death_edtf: '',
      birth_year: 1988,
      death_year: null,
      extensions: {
        research_ledger: {
          status: 'offline_needed',
          exhausted_searches: [{ repository: 'Private family box' }],
        },
        research_notes: 'Sensitive living relative note',
      },
    });
    const livingWithMixedExtensions = makeCompiledPerson({
      id: 'per_living_2',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      given_name: 'Zhang',
      surname: 'Wei',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
      birth_year: 1992,
      death_year: null,
      extensions: {
        research_ledger: { status: 'exhausted_online' },
        research_notes: 'Do not publish',
        featuredStoryId: 'story_01',
      },
    });
    const deceasedWithLedger = makeCompiledPerson({
      id: 'per_dec',
      extensions: {
        research_ledger: {
          status: 'exhausted_online',
          negative_archives: ['1890 US Federal Census (destroyed)'],
        },
      },
    });

    const filtered = applyPrivacyFilter(
      [livingWithLedgerOnly, livingWithMixedExtensions, deceasedWithLedger],
      [],
      [],
      'public',
      { referenceYear: 2026 }
    );

    const outLiving1 = filtered.people[0]!;
    expect(outLiving1.full_name).toBe('Living');
    expect(outLiving1.extensions).toBeUndefined();

    const outLiving2 = filtered.people[1]!;
    expect(outLiving2.full_name).toBe('Living');
    expect(outLiving2.extensions).toEqual({ featuredStoryId: 'story_01' });
    expect(outLiving2.extensions?.['research_ledger']).toBeUndefined();
    expect(outLiving2.extensions?.['research_notes']).toBeUndefined();

    const outDeceased = filtered.people[2]!;
    expect(outDeceased.extensions?.research_ledger).toEqual({
      status: 'exhausted_online',
      negative_archives: ['1890 US Federal Census (destroyed)'],
    });

    // Private mode preserves living ledger for authenticated family stewards
    const privatePerson = redactSinglePerson(livingWithLedgerOnly, 'private', { referenceYear: 2026 });
    expect(privatePerson.extensions?.research_ledger?.status).toBe('offline_needed');

    // Direct helper handles undefined cleanly
    expect(stripLivingResearchExtensions(undefined)).toBeUndefined();
  });

  it('strips research_ledger and research_notes on mixed living events and narratives in public mode', () => {
    const livingIds = new Set(['per_living_1']);
    const eventWithOnlyPrivateExt: ArchiveEvent = {
      id: 'evt_1',
      title: 'Family reunion',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '2010',
      display_date: '2010',
      year: 2010,
      time_min: 14610,
      time_max: 14974,
      place_id: null,
      summary: 'Notes',
      participants: [
        { person_id: 'per_living_1', role: 'attendee' },
        { person_id: 'per_dec', role: 'attendee' },
      ],
      sources: [],
      extensions: {
        research_ledger: { status: 'unresearched' },
        research_notes: 'Private note',
      },
    };
    const eventWithMixedExt: ArchiveEvent = {
      ...eventWithOnlyPrivateExt,
      id: 'evt_2',
      extensions: {
        research_ledger: { status: 'unresearched' },
        archiveTag: 'reunion',
      },
    };

    const redactedEv1 = redactSingleEvent(eventWithOnlyPrivateExt, livingIds, null, 'public');
    expect(redactedEv1?.extensions).toBeUndefined();
    const redactedEv2 = redactSingleEvent(eventWithMixedExt, livingIds, null, 'public');
    expect(redactedEv2?.extensions).toEqual({ archiveTag: 'reunion' });

    const narrativeOnlyPrivateExt: Narrative = {
      id: 'nar_1',
      slug: 'shared-story',
      title: 'Shared story',
      body_md: 'Content',
      person_ids: ['per_living_1', 'per_dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      extensions: {
        research_ledger: { status: 'exhausted_online' },
        research_notes: 'Private draft note',
      },
    };
    const narrativeMixedExt: Narrative = {
      ...narrativeOnlyPrivateExt,
      id: 'nar_2',
      extensions: {
        research_notes: 'Private draft note',
        layout: 'wide',
      },
    };

    const redactedNar1 = redactSingleNarrative(narrativeOnlyPrivateExt, livingIds, null, 'public');
    expect(redactedNar1.extensions).toBeUndefined();
    const redactedNar2 = redactSingleNarrative(narrativeMixedExt, livingIds, null, 'public');
    expect(redactedNar2.extensions).toEqual({ layout: 'wide' });

    const richNarrative: Narrative = {
      ...narrativeMixedExt,
      id: 'nar_3',
      date_edtf: '2010',
      updated_at: '2026-01-01T00:00:00.000Z',
      has_primary_source: true,
      living_redacted: false,
    };
    const clonedPrivateNar = redactSingleNarrative(richNarrative, livingIds, null, 'private');
    expect(clonedPrivateNar).toEqual(richNarrative);
    expect(clonedPrivateNar).not.toBe(richNarrative);

    const decPerson = makeCompiledPerson({ id: 'per_dec', full_name: 'Sidney Jones', slug: 'sidney-jones' });
    const mediaItem: MediaItem = {
      id: 'med_1',
      kind: 'family_photo',
      file: 'media/family.jpg',
      caption: 'Family photo',
      person_id: 'per_dec',
      person_ids: ['per_dec'],
      callouts: [{ label: 'Sidney', bbox: [0.1, 0.1, 0.2, 0.2] }],
      extensions: { archiveBox: 4 },
    };
    const filteredMedia = filterMediaForPrivacy(
      [mediaItem],
      new Map([[decPerson.id, decPerson]]),
      undefined,
      { cloneInputs: true }
    );
    expect(filteredMedia).toHaveLength(1);
    expect(filteredMedia[0]).not.toBe(mediaItem);
    expect(filteredMedia[0]?.callouts?.[0]?.bbox).toEqual([0.1, 0.1, 0.2, 0.2]);
    expect(filteredMedia[0]?.extensions).toEqual({ archiveBox: 4 });
  });

  it('guarantees zero living research_ledger leakage through compileArchiveDual', () => {
    const { privateResult, publicResult } = compileArchiveDual({
      people: [
        makeRawPerson({
          id: 'per_living',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          is_living: true,
          birth_edtf: '1990',
          death_edtf: '',
          extensions: {
            research_ledger: {
              status: 'offline_needed',
              negative_archives: ['Private home filing cabinet'],
            },
          },
        }),
        makeRawPerson({
          id: 'per_dec',
          extensions: {
            research_ledger: { status: 'exhausted_online' },
          },
        }),
      ],
      events: [],
      places: [],
      kinship: [],
      sources: [],
      siteConfig: KinloomSiteConfigSchema.parse({
        site: {
          title: 'Synthetic Family Archive',
          familyName: 'Jones',
          gedcomSourceName: 'SYNTHETIC_ARCHIVE',
        },
        focalPersonId: 'per_dec',
        privacy: {
          livingCutoffYears: 101,
          referenceYear: 2026,
        },
      }),
      generatedAt: '2026-01-01T00:00:00.000Z',
    });

    const pubLiving = publicResult.bundle.people.find((p) => p.id === 'per_living')!;
    expect(pubLiving.extensions).toBeUndefined();
    const pubDeceased = publicResult.bundle.people.find((p) => p.id === 'per_dec')!;
    expect(pubDeceased.extensions?.research_ledger?.status).toBe('exhausted_online');
    const privLiving = privateResult.bundle.people.find((p) => p.id === 'per_living')!;
    expect(privLiving.extensions?.research_ledger?.status).toBe('offline_needed');
  });
});

describe('getPersonResearchLedger and getPersonResearchFrontierStatus', () => {
  it('returns documented and null ledger fail-closed for living people even on raw records', () => {
    const living = makeCompiledPerson({
      is_living: true,
      birth_edtf: '1990',
      death_edtf: '',
      has_primary_source: false,
      event_count: 0,
      extensions: {
        research_ledger: { status: 'offline_needed' },
      },
    });
    expect(getPersonResearchLedger(living)).toBeNull();
    expect(getPersonResearchFrontierStatus(living)).toBe('documented');
  });

  it('resolves explicit ledger statuses, inferred exhausted_online, and fallback documentation heuristics', () => {
    expect(
      getPersonResearchFrontierStatus(
        makeCompiledPerson({
          extensions: { research_ledger: { status: 'offline_needed' } },
        })
      )
    ).toBe('offline_needed');

    expect(
      getPersonResearchFrontierStatus(
        makeCompiledPerson({
          extensions: { research_ledger: { status: 'exhausted_online' } },
        })
      )
    ).toBe('exhausted_online');

    expect(
      getPersonResearchFrontierStatus(
        makeCompiledPerson({
          extensions: { research_ledger: { status: 'unresearched' } },
        })
      )
    ).toBe('unresearched');

    expect(
      getPersonResearchFrontierStatus(
        makeCompiledPerson({
          extensions: {
            research_ledger: {
              exhausted_searches: [{ repository: 'Ancestry.com' }],
            },
          },
        })
      )
    ).toBe('exhausted_online');

    expect(
      getPersonResearchFrontierStatus(
        makeCompiledPerson({
          extensions: {
            research_ledger: {
              negative_archives: ['Parish register lost in flood'],
            },
          },
        })
      )
    ).toBe('exhausted_online');

    // Empty or malformed ledger falls through to person evidence fields
    expect(
      getPersonResearchLedger(
        makeCompiledPerson({
          extensions: { research_ledger: 'malformed' as unknown as Record<string, unknown> },
        })
      )
    ).toBeNull();
    expect(
      getPersonResearchFrontierStatus(
        makeCompiledPerson({
          has_primary_source: true,
          extensions: { research_ledger: { spelling_variants: ['Jonez'] } },
        })
      )
    ).toBe('documented');

    expect(
      getPersonResearchFrontierStatus(makeCompiledPerson({ has_primary_source: false, event_count: 3 }))
    ).toBe('unresearched');

    expect(
      getPersonResearchFrontierStatus(makeCompiledPerson({ has_primary_source: undefined, event_count: 2 }))
    ).toBe('documented');

    expect(
      getPersonResearchFrontierStatus(makeCompiledPerson({ has_primary_source: undefined, event_count: 0 }))
    ).toBe('unresearched');

    // RawPerson without event_count falls back to birth/death EDTF presence
    expect(
      getPersonResearchFrontierStatus(
        makeRawPerson({ has_primary_source: undefined, birth_edtf: '1850', death_edtf: '' })
      )
    ).toBe('documented');
    expect(
      getPersonResearchFrontierStatus(
        makeRawPerson({ has_primary_source: undefined, birth_edtf: '', death_edtf: '' })
      )
    ).toBe('unresearched');
  });
});

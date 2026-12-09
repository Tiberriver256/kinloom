import { describe, expect, it } from 'vitest';
import {
  compileArchive,
  compileArchiveDual,
  compileLivingNamePattern,
  type Narrative,
  NarrativeKindSchema,
  NarrativeSchema,
  parseKinloomConfig,
  parseNarrativesYaml,
  partitionPersonNarratives,
  patchCompiledBundle,
  type RawPerson,
  redactSingleNarrative,
  serializeNarrativesYaml,
  validateArchive,
} from '../index.js';

const TEST_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Test Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_TEST',
  },
});

const TEST_PEOPLE: RawPerson[] = [
  {
    id: 'per_alice',
    slug: 'alice-alder',
    full_name: 'Alice Alder',
    given_name: 'Alice',
    surname: 'Alder',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1840',
    death_edtf: '1910',
    portrait_url: null,
  },
  {
    id: 'per_bob',
    slug: 'bob-alder',
    full_name: 'Bob Alder',
    given_name: 'Bob',
    surname: 'Alder',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1865',
    death_edtf: '1935',
    portrait_url: null,
  },
  {
    id: 'per_living_descendant',
    slug: 'casey-alder',
    full_name: 'Casey Alder',
    given_name: 'Casey',
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    is_living: true,
    lineage_group: 'descendant',
    birth_edtf: '1992-04-11',
    death_edtf: '',
    portrait_url: null,
  },
];

describe('Narrative schema, validation, privacy redaction, and person partitioning', () => {
  it('parses kind and subject_person_id and round-trips through YAML deterministically', () => {
    expect(NarrativeKindSchema.options).toEqual(['biography', 'family_story', 'research_note', 'memoir']);

    const parsed = NarrativeSchema.parse({
      id: 'nar_alice_life',
      slug: 'alice-life',
      kind: 'biography',
      subject_person_id: 'per_alice',
      title: 'Alice Alder Biography',
      summary: 'Life of Alice Alder.',
      date_edtf: '1840/1910',
      person_ids: ['per_alice', 'per_bob'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      body_md: 'Alice lived in Riverdale.',
    });

    expect(parsed.kind).toBe('biography');
    expect(parsed.subject_person_id).toBe('per_alice');

    const yaml = serializeNarrativesYaml([parsed]);
    expect(parseNarrativesYaml(yaml)).toEqual([parsed]);
  });

  it('partitions personal biographies and shared family stories without relying on ID prefixes', () => {
    const narratives: Narrative[] = [
      {
        id: 'nar_explicit_bio_without_prefix',
        slug: 'alice-biography',
        kind: 'biography',
        subject_person_id: 'per_alice',
        title: 'Alice Alder: Full Life',
        body_md: 'Alice raised Bob in Riverdale.',
        person_ids: ['per_alice', 'per_bob'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_legacy_single_person',
        slug: 'bob-notes',
        title: 'Bob Early Notes',
        body_md: 'Single-person legacy narrative.',
        person_ids: ['per_bob'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_riverdale_lineage',
        slug: 'riverdale-lineage',
        kind: 'family_story',
        title: 'The Riverdale Homestead',
        body_md: 'Shared essay covering Alice and Bob.',
        person_ids: ['per_alice', 'per_bob'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_bio_missing_subject',
        slug: 'unassigned-bio',
        kind: 'biography',
        title: 'Unassigned Biography',
        body_md: 'Marked biography without subject_person_id.',
        person_ids: ['per_alice', 'per_bob'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
    ];

    const aliceGroups = partitionPersonNarratives(narratives, 'per_alice');
    expect(aliceGroups.biographies.map((n) => n.id)).toEqual(['nar_explicit_bio_without_prefix']);
    expect(aliceGroups.familyStories.map((n) => n.id)).toEqual(['nar_riverdale_lineage']);

    const bobGroups = partitionPersonNarratives(narratives, 'per_bob');
    expect(bobGroups.biographies.map((n) => n.id)).toEqual(['nar_legacy_single_person']);
    expect(bobGroups.familyStories.map((n) => n.id)).toEqual(['nar_riverdale_lineage']);
  });

  it('validates subject_person_id referential integrity in validateArchive and flags unknown subjects in compileArchive', () => {
    const badNarrative: Narrative = {
      id: 'nar_broken_subject',
      slug: 'broken-subject',
      kind: 'biography',
      subject_person_id: 'per_missing',
      title: 'Missing Subject Bio',
      body_md: 'References a missing subject.',
      person_ids: ['per_alice'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };

    const validation = validateArchive({
      people: TEST_PEOPLE,
      narratives: [badNarrative],
    });
    expect(validation.ok).toBe(false);
    expect(validation.errors).toEqual([
      "Narrative 'nar_broken_subject' references missing subject_person_id 'per_missing'.",
    ]);

    const compiled = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'private',
      people: TEST_PEOPLE,
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [badNarrative],
    });
    expect(compiled.reviewFlags).toContain(
      "[nar_broken_subject] references unknown subject_person_id 'per_missing'."
    );
  });

  it('strips living subject_person_id and living person_ids in public mode across compileArchive and patchCompiledBundle', () => {
    const livingNarrative: Narrative = {
      id: 'nar_living_ref',
      slug: 'living-ref',
      kind: 'biography',
      subject_person_id: 'per_living_descendant',
      title: 'Story of Casey Alder',
      summary: 'Notes about Casey Alder.',
      body_md: 'Casey Alder visited Alice Alder.',
      person_ids: ['per_living_descendant', 'per_alice'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };

    const compiledPublic = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: TEST_PEOPLE,
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [livingNarrative],
    });

    expect(compiledPublic.bundle.narratives?.[0]?.subject_person_id).toBeUndefined();
    expect(compiledPublic.bundle.narratives?.[0]?.person_ids).toEqual(['per_alice']);
    expect(compiledPublic.bundle.narratives?.[0]?.title).toBe('Story of Living');
    expect(compiledPublic.bundle.narratives?.[0]?.body_md).toBe('Living visited Alice Alder.');

    const basePublic = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: TEST_PEOPLE,
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [],
    }).bundle;

    const patchedPublic = patchCompiledBundle(
      basePublic,
      [
        {
          revision_id: 2,
          entity_type: 'narrative',
          entity_id: 'nar_living_ref',
          action: 'create',
          after_json: livingNarrative,
        },
      ],
      TEST_CONFIG,
      'public'
    );

    expect(patchedPublic.narratives?.[0]?.subject_person_id).toBeUndefined();
    expect(patchedPublic.narratives?.[0]?.person_ids).toEqual(['per_alice']);
  });

  it('scrubs unlinked living person names in title, summary, and body_md in redactSingleNarrative and compileArchive public mode', () => {
    const livingPerson: RawPerson = {
      id: 'p_liv',
      slug: 'alice-example',
      full_name: 'Alice Example',
      given_name: 'Alice',
      surname: 'Example',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1990-05-12',
      death_edtf: '',
      portrait_url: null,
    };
    const deceasedPerson: RawPerson = {
      id: 'p_dec',
      slug: 'arthur-example',
      full_name: 'Arthur Example',
      given_name: 'Arthur',
      surname: 'Example',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1850',
      death_edtf: '1920',
      portrait_url: null,
    };
    const unlinkedNarrative: Narrative = {
      id: 'n_unlinked',
      slug: 'arthur-homestead-story',
      kind: 'biography',
      subject_person_id: 'p_dec',
      title: 'Arthur Example Homestead (shared by Alice Example)',
      summary: 'Family recollection recorded by Alice Example about Arthur Example.',
      body_md: 'Arthur Example built the barn; Alice Example preserved the ledger.',
      person_ids: ['p_dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };

    const livingPattern = compileLivingNamePattern(['Alice Example']);
    const livingIds = new Set(['p_liv']);

    const redactedPublic = redactSingleNarrative(unlinkedNarrative, livingIds, livingPattern, 'public');
    expect(redactedPublic.subject_person_id).toBe('p_dec');
    expect(redactedPublic.person_ids).toEqual(['p_dec']);
    expect(redactedPublic.title).toBe('Arthur Example Homestead (shared by Living)');
    expect(redactedPublic.summary).toBe('Family recollection recorded by Living about Arthur Example.');
    expect(redactedPublic.body_md).toBe('Arthur Example built the barn; Living preserved the ledger.');

    const redactedPrivate = redactSingleNarrative(unlinkedNarrative, livingIds, livingPattern, 'private');
    expect(redactedPrivate.title).toContain('Alice Example');
    expect(redactedPrivate.summary).toContain('Alice Example');
    expect(redactedPrivate.body_md).toContain('Alice Example');

    const baseInput = {
      siteConfig: TEST_CONFIG,
      people: [deceasedPerson, livingPerson],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [unlinkedNarrative],
      referenceYear: 2026,
    };

    const compiledPublic = compileArchive({ ...baseInput, mode: 'public' });
    const pubNar = compiledPublic.bundle.narratives?.find((n) => n.id === 'n_unlinked');
    expect(pubNar?.subject_person_id).toBe('p_dec');
    expect(pubNar?.person_ids).toEqual(['p_dec']);
    expect(pubNar?.title).toBe('Arthur Example Homestead (shared by Living)');
    expect(pubNar?.summary).toBe('Family recollection recorded by Living about Arthur Example.');
    expect(pubNar?.body_md).toBe('Arthur Example built the barn; Living preserved the ledger.');

    const compiledPrivate = compileArchive({ ...baseInput, mode: 'private' });
    const privNar = compiledPrivate.bundle.narratives?.find((n) => n.id === 'n_unlinked');
    expect(privNar?.title).toContain('Alice Example');
    expect(privNar?.summary).toContain('Alice Example');
    expect(privNar?.body_md).toContain('Alice Example');

    const dual = compileArchiveDual(baseInput);
    expect(dual.publicResult.bundle.narratives).toEqual(compiledPublic.bundle.narratives);
    expect(dual.privateResult.bundle.narratives).toEqual(compiledPrivate.bundle.narratives);
  });

  it('scrubs unlinked living person names in patchCompiledBundle on narrative create/update and when a person becomes living', () => {
    const deceasedPerson: RawPerson = {
      id: 'p_dec',
      slug: 'arthur-example',
      full_name: 'Arthur Example',
      given_name: 'Arthur',
      surname: 'Example',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1850',
      death_edtf: '1920',
      portrait_url: null,
    };
    const initiallyDeceasedRelative: RawPerson = {
      id: 'p_target',
      slug: 'alice-example',
      full_name: 'Alice Example',
      given_name: 'Alice',
      surname: 'Example',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'descendant',
      birth_edtf: '1910',
      death_edtf: '1980',
      portrait_url: null,
    };
    const existingUnlinkedNarrative: Narrative = {
      id: 'n_existing_unlinked',
      slug: 'existing-unlinked',
      kind: 'family_story',
      subject_person_id: 'p_dec',
      title: 'Letters saved by Alice Example',
      summary: 'Alice Example donated the family letters.',
      body_md: 'Arthur Example wrote these letters; Alice Example transcribed them.',
      person_ids: ['p_dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };

    const basePublic = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedPerson, initiallyDeceasedRelative],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [existingUnlinkedNarrative],
      referenceYear: 2026,
    }).bundle;

    // 1. When a person transitions from deceased -> living, existing unlinked narratives are re-scrubbed.
    const nowLivingRelative: RawPerson = {
      ...initiallyDeceasedRelative,
      is_living: true,
      birth_edtf: '1990-05-12',
      death_edtf: '',
    };
    const reconciledPublic = patchCompiledBundle(
      basePublic,
      [
        {
          revision_id: 2,
          entity_type: 'person',
          entity_id: nowLivingRelative.id,
          action: 'update',
          after_json: nowLivingRelative,
        },
      ],
      TEST_CONFIG,
      'public',
      { referenceYear: 2026 }
    );
    const scrubbedExisting = reconciledPublic.narratives?.find((n) => n.id === 'n_existing_unlinked');
    expect(scrubbedExisting?.title).toBe('Letters saved by Living');
    expect(scrubbedExisting?.summary).toBe('Living donated the family letters.');
    expect(scrubbedExisting?.body_md).toBe('Arthur Example wrote these letters; Living transcribed them.');
    expect(scrubbedExisting?.subject_person_id).toBe('p_dec');
    expect(scrubbedExisting?.person_ids).toEqual(['p_dec']);

    // 2. Creating and updating an unlinked narrative in public mode scrubs living names when living names are present.
    const privateBaseWithLiving = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'private',
      people: [deceasedPerson, nowLivingRelative],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [],
      referenceYear: 2026,
    }).bundle;

    const createdUnlinkedNarrative: Narrative = {
      id: 'n_created_unlinked',
      slug: 'created-unlinked',
      kind: 'research_note',
      subject_person_id: 'p_dec',
      title: 'Notes from Alice Example',
      summary: 'Alice Example reviewed the census.',
      body_md: 'Alice Example confirmed Arthur Example lived here.',
      person_ids: ['p_dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const afterCreate = patchCompiledBundle(
      privateBaseWithLiving,
      [
        {
          revision_id: 3,
          entity_type: 'narrative',
          entity_id: createdUnlinkedNarrative.id,
          action: 'create',
          after_json: createdUnlinkedNarrative,
        },
      ],
      TEST_CONFIG,
      'public',
      { referenceYear: 2026 }
    );
    const createdOut = afterCreate.narratives?.find((n) => n.id === 'n_created_unlinked');
    expect(createdOut?.title).toBe('Notes from Living');
    expect(createdOut?.summary).toBe('Living reviewed the census.');
    expect(createdOut?.body_md).toBe('Living confirmed Arthur Example lived here.');

    const updatedUnlinkedNarrative: Narrative = {
      ...createdUnlinkedNarrative,
      title: 'Revised notes from Alice Example',
      summary: 'Updated summary by Alice Example.',
      body_md: 'Alice Example added a second footnote.',
    };
    const afterUpdate = patchCompiledBundle(
      afterCreate,
      [
        {
          revision_id: 4,
          entity_type: 'narrative',
          entity_id: updatedUnlinkedNarrative.id,
          action: 'update',
          after_json: updatedUnlinkedNarrative,
        },
      ],
      TEST_CONFIG,
      'public',
      { referenceYear: 2026 }
    );
    const updatedOut = afterUpdate.narratives?.find((n) => n.id === 'n_created_unlinked');
    expect(updatedOut?.title).toBe('Revised notes from Living');
    expect(updatedOut?.summary).toBe('Updated summary by Living.');
    expect(updatedOut?.body_md).toBe('Living added a second footnote.');

    // 3. Private mode preserves living names when reconciling a newly living person.
    const basePrivate = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'private',
      people: [deceasedPerson, initiallyDeceasedRelative],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [existingUnlinkedNarrative],
      referenceYear: 2026,
    }).bundle;
    const reconciledPrivate = patchCompiledBundle(
      basePrivate,
      [
        {
          revision_id: 2,
          entity_type: 'person',
          entity_id: nowLivingRelative.id,
          action: 'update',
          after_json: nowLivingRelative,
        },
      ],
      TEST_CONFIG,
      'private',
      { referenceYear: 2026 }
    );
    const privExisting = reconciledPrivate.narratives?.find((n) => n.id === 'n_existing_unlinked');
    expect(privExisting?.title).toContain('Alice Example');
    expect(privExisting?.summary).toContain('Alice Example');
    expect(privExisting?.body_md).toContain('Alice Example');
  });
});

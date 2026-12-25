import { describe, expect, it } from 'vitest';
import {
  collectLivingNames,
  compileArchive,
  compileArchiveDual,
  compileLivingNamePattern,
  filterNarrativesForPrivacy,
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

    // 2. Creating and updating an unlinked narrative on a real public-mode cached bundle
    // scrubs pre-existing living names when authoritative livingNames from raw storage are supplied.
    const publicBaseWithLiving = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedPerson, nowLivingRelative],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [],
      referenceYear: 2026,
    }).bundle;
    expect(publicBaseWithLiving.people.find((p) => p.id === nowLivingRelative.id)?.full_name).toBe('Living');
    expect(publicBaseWithLiving.people.find((p) => p.id === nowLivingRelative.id)?.alt_names).toEqual([]);
    const authoritativeLivingNames = collectLivingNames([deceasedPerson, nowLivingRelative]);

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
      publicBaseWithLiving,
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
      { referenceYear: 2026, livingNames: authoritativeLivingNames }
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
      { referenceYear: 2026, livingNames: authoritativeLivingNames }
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

  it('spares deceased namesakes in unlinked public narratives while scrubbing non-colliding living names', () => {
    const deceasedAncestor: RawPerson = {
      id: 'p_dec',
      slug: 'sidney-jones-1840',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1840',
      death_edtf: '1912',
      portrait_url: null,
    };
    const livingNamesake: RawPerson = {
      id: 'p_liv_namesake',
      slug: 'sidney-jones-1995',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1995',
      death_edtf: '',
      portrait_url: null,
    };
    const livingOther: RawPerson = {
      id: 'p_liv_other',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1990',
      death_edtf: '',
      portrait_url: null,
    };
    const ancestorBio: Narrative = {
      id: 'n_ancestor_bio',
      slug: 'sidney-jones-biography',
      kind: 'biography',
      subject_person_id: 'p_dec',
      title: 'Biography of Sidney Jones (shared by Alex Garcia)',
      summary: 'Life of Sidney Jones (1840-1912), transcribed by Alex Garcia.',
      body_md: 'Sidney Jones built the mill in 1872. Alex Garcia found the deed.',
      person_ids: ['p_dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const livingLinkedNarrative: Narrative = {
      id: 'n_living_linked',
      slug: 'living-sidney-note',
      kind: 'research_note',
      subject_person_id: 'p_liv_namesake',
      title: 'Interview with Sidney Jones',
      summary: 'Sidney Jones shared memories.',
      body_md: 'Sidney Jones spoke with Alex Garcia.',
      person_ids: ['p_liv_namesake', 'p_dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };

    const compiledPublic = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedAncestor, livingNamesake, livingOther],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [ancestorBio, livingLinkedNarrative],
      referenceYear: 2026,
    });

    const pubBio = compiledPublic.bundle.narratives?.find((n) => n.id === 'n_ancestor_bio');
    expect(pubBio?.title).toBe('Biography of Sidney Jones (shared by Living)');
    expect(pubBio?.summary).toBe('Life of Sidney Jones (1840-1912), transcribed by Living.');
    expect(pubBio?.body_md).toBe('Sidney Jones built the mill in 1872. Living found the deed.');

    const pubLinked = compiledPublic.bundle.narratives?.find((n) => n.id === 'n_living_linked');
    expect(pubLinked?.subject_person_id).toBeUndefined();
    expect(pubLinked?.person_ids).toEqual(['p_dec']);
    expect(pubLinked?.title).toBe('Interview with Living');
    expect(pubLinked?.summary).toBe('Living shared memories.');
    expect(pubLinked?.body_md).toBe('Living spoke with Living.');

    // Incremental patch on a real public-mode bundle with authoritative livingNames preserves
    // the deceased namesake in newly created unlinked narratives while scrubbing non-colliding names.
    const rawPeople = [deceasedAncestor, livingNamesake, livingOther];
    const patchedCreate = patchCompiledBundle(
      compiledPublic.bundle,
      [
        {
          revision_id: 2,
          entity_type: 'narrative',
          entity_id: 'n_new_unlinked',
          action: 'create',
          after_json: {
            id: 'n_new_unlinked',
            slug: 'mill-deed-note',
            kind: 'research_note',
            subject_person_id: 'p_dec',
            title: 'Mill deed of Sidney Jones (found by Alex Garcia)',
            summary: 'Alex Garcia located the 1872 deed of Sidney Jones.',
            body_md: 'Sidney Jones signed the deed; Alex Garcia scanned it.',
            person_ids: ['p_dec'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
      TEST_CONFIG,
      'public',
      { referenceYear: 2026, livingNames: collectLivingNames(rawPeople) }
    );
    const patchedNew = patchedCreate.narratives?.find((n) => n.id === 'n_new_unlinked');
    expect(patchedNew?.title).toBe('Mill deed of Sidney Jones (found by Living)');
    expect(patchedNew?.summary).toBe('Living located the 1872 deed of Sidney Jones.');
    expect(patchedNew?.body_md).toBe('Sidney Jones signed the deed; Living scanned it.');

    // Transitioning a descendant namesake from deceased -> living must not clobber the deceased ancestor's bio.
    const baseBeforeTransition = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [
        deceasedAncestor,
        { ...livingNamesake, is_living: false, birth_edtf: '1900', death_edtf: '1970' },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [
        {
          id: 'n_pure_bio',
          slug: 'pure-bio',
          kind: 'biography',
          subject_person_id: 'p_dec',
          title: 'Biography of Sidney Jones',
          summary: 'Life of Sidney Jones (1840-1912).',
          body_md: 'Sidney Jones built the mill in 1872.',
          person_ids: ['p_dec'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        },
      ],
      referenceYear: 2026,
    }).bundle;
    const afterTransition = patchCompiledBundle(
      baseBeforeTransition,
      [
        {
          revision_id: 3,
          entity_type: 'person',
          entity_id: livingNamesake.id,
          action: 'update',
          after_json: livingNamesake,
        },
      ],
      TEST_CONFIG,
      'public',
      { referenceYear: 2026 }
    );
    const transitionedBio = afterTransition.narratives?.find((n) => n.id === 'n_pure_bio');
    expect(transitionedBio?.title).toBe('Biography of Sidney Jones');
    expect(transitionedBio?.summary).toBe('Life of Sidney Jones (1840-1912).');
    expect(transitionedBio?.body_md).toBe('Sidney Jones built the mill in 1872.');
  });

  it('omits living-only narratives in public mode across filterNarrativesForPrivacy, compileArchive, and patchCompiledBundle while retaining mixed and unlinked narratives', () => {
    const deceasedA: RawPerson = {
      id: 'p_dec_a',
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
    const deceasedB: RawPerson = {
      id: 'p_dec_b',
      slug: 'clara-example',
      full_name: 'Clara Example',
      given_name: 'Clara',
      surname: 'Example',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1880',
      death_edtf: '1950',
      portrait_url: null,
    };
    const livingOne: RawPerson = {
      id: 'p_liv_1',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1992',
      death_edtf: '',
      portrait_url: null,
    };

    const livingSubjectOnly: Narrative = {
      id: 'n_living_subject',
      slug: 'living-subject-bio',
      kind: 'biography',
      subject_person_id: 'p_liv_1',
      title: 'Alex Garcia Biography',
      summary: 'Private biography of Alex Garcia.',
      body_md: 'Alex Garcia lives in Portland.',
      person_ids: ['p_liv_1'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };
    const livingPersonIdsOnly: Narrative = {
      id: 'n_living_pids',
      slug: 'living-pids-note',
      kind: 'research_note',
      title: 'Note on Alex Garcia',
      summary: 'Private note.',
      body_md: 'Alex Garcia shared photos.',
      person_ids: ['p_liv_1'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };
    const mixedNarrative: Narrative = {
      id: 'n_mixed',
      slug: 'mixed-story',
      kind: 'family_story',
      subject_person_id: 'p_liv_1',
      title: 'Alex Garcia remembers Arthur Example',
      summary: 'Alex Garcia recalls Arthur Example.',
      body_md: 'Alex Garcia spoke about Arthur Example.',
      person_ids: ['p_liv_1', 'p_dec_a'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };
    const unlinkedNarrative: Narrative = {
      id: 'n_unlinked',
      slug: 'unlinked-story',
      kind: 'family_story',
      title: 'Homestead story shared by Alex Garcia',
      summary: 'Recollection from Alex Garcia.',
      body_md: 'Alex Garcia found the old homestead map.',
      person_ids: [],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };

    const allNarratives = [livingSubjectOnly, livingPersonIdsOnly, mixedNarrative, unlinkedNarrative];
    const livingIds = new Set(['p_liv_1']);
    const livingPattern = compileLivingNamePattern(['Alex Garcia']);

    // 1. Direct filterNarrativesForPrivacy check
    const filteredPublic = filterNarrativesForPrivacy(allNarratives, livingIds, livingPattern, 'public');
    expect(filteredPublic.map((n) => n.id)).toEqual(['n_mixed', 'n_unlinked']);
    expect(filteredPublic[0]?.subject_person_id).toBeUndefined();
    expect(filteredPublic[0]?.person_ids).toEqual(['p_dec_a']);
    expect(filteredPublic[0]?.title).toBe('Living remembers Arthur Example');
    expect(filteredPublic[1]?.title).toBe('Homestead story shared by Living');

    const filteredPrivate = filterNarrativesForPrivacy(allNarratives, livingIds, livingPattern, 'private');
    expect(filteredPrivate.map((n) => n.id)).toEqual([
      'n_living_subject',
      'n_living_pids',
      'n_mixed',
      'n_unlinked',
    ]);

    // 2. Full compileArchive check (public vs private)
    const compiledPublic = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedA, deceasedB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: allNarratives,
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;
    expect(compiledPublic.narratives?.map((n) => n.id)).toEqual(['n_mixed', 'n_unlinked']);
    expect(compiledPublic.meta.counts.narratives).toBe(compiledPublic.narratives?.length);
    expect(compiledPublic.meta.uncited_entity_keys).not.toContain('narrative:n_living_subject');
    expect(compiledPublic.meta.uncited_entity_keys).not.toContain('narrative:n_living_pids');
    expect(compiledPublic.meta.uncited_entity_keys).toContain('narrative:n_mixed');
    expect(compiledPublic.meta.uncited_entity_keys).toContain('narrative:n_unlinked');

    const compiledPrivate = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'private',
      people: [deceasedA, deceasedB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: allNarratives,
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;
    expect(compiledPrivate.narratives?.map((n) => n.id)).toEqual([
      'n_living_subject',
      'n_living_pids',
      'n_mixed',
      'n_unlinked',
    ]);
    expect(compiledPrivate.meta.counts.narratives).toBe(allNarratives.length);

    // 3. Incremental patchCompiledBundle: create living-only narrative is omitted in public mode
    const basePublic = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedA, deceasedB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [mixedNarrative, unlinkedNarrative],
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;

    const afterCreateLivingOnly = patchCompiledBundle(
      basePublic,
      [
        {
          revision_id: 2,
          entity_type: 'narrative',
          entity_id: livingSubjectOnly.id,
          action: 'create',
          after_json: livingSubjectOnly,
          has_primary_source: false,
        },
        {
          revision_id: 3,
          entity_type: 'narrative',
          entity_id: livingPersonIdsOnly.id,
          action: 'create',
          after_json: livingPersonIdsOnly,
          has_primary_source: false,
        },
      ],
      TEST_CONFIG,
      'public',
      {
        referenceYear: 2026,
        generatedAt: '2026-01-01T00:00:00.000Z',
        livingNames: collectLivingNames([deceasedA, deceasedB, livingOne]),
      }
    );
    expect(afterCreateLivingOnly.narratives).toEqual(compiledPublic.narratives);
    expect(afterCreateLivingOnly.meta.counts.narratives).toBe(compiledPublic.meta.counts.narratives);
    expect(afterCreateLivingOnly.meta.uncited_entity_keys).toEqual(compiledPublic.meta.uncited_entity_keys);

    // 4. Incremental patchCompiledBundle: updating an existing public narrative to become living-only removes it
    const updatedMixedToLivingOnly: Narrative = {
      ...mixedNarrative,
      person_ids: ['p_liv_1'],
    };
    const afterUpdateToLivingOnly = patchCompiledBundle(
      basePublic,
      [
        {
          revision_id: 4,
          entity_type: 'narrative',
          entity_id: mixedNarrative.id,
          action: 'update',
          after_json: updatedMixedToLivingOnly,
          has_primary_source: false,
        },
      ],
      TEST_CONFIG,
      'public',
      {
        referenceYear: 2026,
        generatedAt: '2026-01-01T00:00:00.000Z',
        livingNames: collectLivingNames([deceasedA, deceasedB, livingOne]),
      }
    );
    const expectedAfterUpdate = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedA, deceasedB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [updatedMixedToLivingOnly, unlinkedNarrative],
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;
    expect(afterUpdateToLivingOnly.narratives).toEqual(expectedAfterUpdate.narratives);
    expect(afterUpdateToLivingOnly.meta.counts.narratives).toBe(expectedAfterUpdate.meta.counts.narratives);
    expect(afterUpdateToLivingOnly.meta.uncited_entity_keys).not.toContain('narrative:n_mixed');
    expect(afterUpdateToLivingOnly.meta.uncited_entity_keys).toEqual(
      expectedAfterUpdate.meta.uncited_entity_keys
    );

    // 5. Incremental patchCompiledBundle: person transitions from deceased -> living omits newly living-only narratives
    const decBOnlyNarrative: Narrative = {
      id: 'n_dec_b_only',
      slug: 'clara-bio',
      kind: 'biography',
      subject_person_id: 'p_dec_b',
      title: 'Biography of Clara Example',
      summary: 'Life of Clara Example.',
      body_md: 'Clara Example lived near the river.',
      person_ids: ['p_dec_b'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };
    const mixedWithLivingAndDecB: Narrative = {
      id: 'n_living_and_dec_b',
      slug: 'alex-and-clara',
      kind: 'family_story',
      title: 'Alex Garcia and Clara Example',
      summary: 'Shared memories.',
      body_md: 'Alex Garcia visited Clara Example.',
      person_ids: ['p_liv_1', 'p_dec_b'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };
    const mixedWithBothDeceased: Narrative = {
      id: 'n_dec_a_and_b',
      slug: 'arthur-and-clara',
      kind: 'family_story',
      subject_person_id: 'p_dec_b',
      title: 'Arthur Example and Clara Example',
      summary: 'Clara Example met Arthur Example.',
      body_md: 'Clara Example wrote to Arthur Example.',
      person_ids: ['p_dec_a', 'p_dec_b'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      has_primary_source: false,
    };

    const preTransitionNarratives = [
      decBOnlyNarrative,
      mixedWithLivingAndDecB,
      mixedWithBothDeceased,
      unlinkedNarrative,
    ];
    const baseBeforePersonTransition = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedA, deceasedB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: preTransitionNarratives,
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;
    expect(baseBeforePersonTransition.meta.counts.narratives).toBe(preTransitionNarratives.length);

    const nowLivingB: RawPerson = {
      ...deceasedB,
      is_living: true,
      birth_edtf: '1994',
      death_edtf: '',
    };
    const afterPersonBecomesLiving = patchCompiledBundle(
      baseBeforePersonTransition,
      [
        {
          revision_id: 5,
          entity_type: 'person',
          entity_id: deceasedB.id,
          action: 'update',
          after_json: nowLivingB,
        },
      ],
      TEST_CONFIG,
      'public',
      {
        referenceYear: 2026,
        generatedAt: '2026-01-01T00:00:00.000Z',
        livingNames: collectLivingNames([deceasedA, nowLivingB, livingOne]),
      }
    );
    const expectedAfterPersonBecomesLiving = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'public',
      people: [deceasedA, nowLivingB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: preTransitionNarratives,
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;

    expect(afterPersonBecomesLiving.narratives?.map((n) => n.id)).toEqual(['n_dec_a_and_b', 'n_unlinked']);
    expect(afterPersonBecomesLiving.narratives).toEqual(expectedAfterPersonBecomesLiving.narratives);
    expect(afterPersonBecomesLiving.meta.counts.narratives).toBe(
      expectedAfterPersonBecomesLiving.meta.counts.narratives
    );
    expect(afterPersonBecomesLiving.meta.counts.narratives).toBe(afterPersonBecomesLiving.narratives?.length);
    expect(afterPersonBecomesLiving.meta.uncited_entity_keys).not.toContain('narrative:n_dec_b_only');
    expect(afterPersonBecomesLiving.meta.uncited_entity_keys).not.toContain('narrative:n_living_and_dec_b');
    expect(afterPersonBecomesLiving.meta.uncited_entity_keys).toEqual(
      expectedAfterPersonBecomesLiving.meta.uncited_entity_keys
    );

    // 6. Private mode retains living-only narratives across patch mutations and person transitions
    const basePrivate = compileArchive({
      siteConfig: TEST_CONFIG,
      mode: 'private',
      people: [deceasedA, deceasedB, livingOne],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [decBOnlyNarrative],
      referenceYear: 2026,
      generatedAt: '2026-01-01T00:00:00.000Z',
    }).bundle;
    const patchedPrivate = patchCompiledBundle(
      basePrivate,
      [
        {
          revision_id: 6,
          entity_type: 'narrative',
          entity_id: livingSubjectOnly.id,
          action: 'create',
          after_json: livingSubjectOnly,
          has_primary_source: false,
        },
        {
          revision_id: 7,
          entity_type: 'person',
          entity_id: deceasedB.id,
          action: 'update',
          after_json: nowLivingB,
        },
      ],
      TEST_CONFIG,
      'private',
      { referenceYear: 2026, generatedAt: '2026-01-01T00:00:00.000Z' }
    );
    expect(patchedPrivate.narratives?.map((n) => n.id)).toEqual(['n_dec_b_only', 'n_living_subject']);
    expect(patchedPrivate.meta.counts.narratives).toBe(patchedPrivate.narratives?.length);
  });
});

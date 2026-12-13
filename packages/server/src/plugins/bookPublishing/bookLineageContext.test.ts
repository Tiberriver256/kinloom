import { BOOK_IR_SCHEMA_VERSION, BOOK_TYPST_ENGINE_VERSION } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { buildSyntheticArchetypeFixture } from '../../testing/syntheticArchetypeFixture.js';
import { buildAhnentafelPedigreeCharts } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import { buildDossierLineageContext, resolveFocalAnchorCouple } from './bookLineageContext.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import { runBookPrivacyGate } from './privacyGate.js';
import { emitTypstVolumeFromIr } from './typstEmitter.js';

const GENERATED_AT_ISO = '2026-12-13T00:00:00.000Z';

describe('Tier 2 Private-Book Minimal Living Members, Focal Anchor Resolver, and Prototype v2 Contracts', () => {
  it('enforces Tier 2 minimal living fields strictly at runBookPrivacyGate in private mode while keeping public mode 100% redacted', () => {
    const { siteConfig, bundle, livingNames, livingSecretStrings } = buildSyntheticArchetypeFixture();

    const pub = runBookPrivacyGate({
      bundle,
      siteConfig,
      edition: 'public',
      referenceYear: 2026,
    });
    expect(pub.people.some((p) => p.is_living)).toBe(false);
    expect(pub.excludedLivingPeopleCount).toBe(livingNames.length);
    const pubJson = JSON.stringify(pub);
    for (const ln of livingNames) {
      expect(pubJson).not.toContain(ln);
    }

    const priv = runBookPrivacyGate({
      bundle,
      siteConfig,
      edition: 'private',
      includeLiving: true,
      allowLivingPortraits: false,
      referenceYear: 2026,
    });
    expect(priv.excludedLivingPeopleCount).toBe(0);
    const hannah = priv.people.find((p) => p.id === 'p_hannah_living');
    expect(hannah).toEqual({
      id: 'p_hannah_living',
      slug: 'hannah-alder',
      full_name: 'Hannah Alder',
      given_name: 'Hannah',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'direct',
      branch: 'alder_main',
      birth_edtf: '1948',
      death_edtf: '',
      birth_year: 1948,
      death_year: null,
      portrait_url: null,
      thumb_url: null,
      primary_place_id: null,
      event_count: 0,
      media_count: 0,
    });

    expect(priv.events.some((e) => e.id === 'ev_arthur_living_marriage' || e.id === 'ev_hannah_res')).toBe(
      false
    );
    expect(priv.narratives.some((n) => n.id === 'nar_living_hannah_secret')).toBe(false);
    expect(
      priv.media.some((m) => m.id === 'med_hannah_living_portrait' || m.id === 'med_living_marriage_scan')
    ).toBe(false);
    expect(priv.residenceSpans.some((s) => s.person_id === 'p_hannah_living')).toBe(false);

    const privJson = JSON.stringify(priv);
    for (const secret of livingSecretStrings) {
      expect(privJson).not.toContain(secret);
    }
  });

  it('compiles Public vs Private Book IR, Typst, and EPUB with zero living dossiers, accurate Prototype v2 lineageContext, 2-hop links, and livingLedger', async () => {
    const { siteConfig, bundle, livingNames, livingSecretStrings } = buildSyntheticArchetypeFixture();

    const publicIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear: 2026,
      },
    });
    expect(publicIr.schemaVersion).toBe(BOOK_IR_SCHEMA_VERSION);
    expect(publicIr.engineVersion).toBe(BOOK_TYPST_ENGINE_VERSION);
    expect(publicIr.stats.includedLivingPeople).toBe(0);
    expect(publicIr.stats.excludedLivingPeople).toBe(livingNames.length);
    expect(publicIr.livingLedger).toBeUndefined();
    expect(publicIr.volumes[0]?.livingLedger).toBeUndefined();

    const pubTypst = emitTypstVolumeFromIr(publicIr, publicIr.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
    });
    const pubEpub = emitEpubFromBookIr(publicIr);
    const pubEpubText = new TextDecoder().decode(pubEpub.bytes);

    const pubDossiers = publicIr.volumes.flatMap((v) => v.chapters.flatMap((c) => c.people));
    for (const ln of livingNames) {
      expect(JSON.stringify(pubDossiers)).not.toContain(ln);
      expect(pubTypst).not.toContain(ln);
      expect(pubEpubText).not.toContain(ln);
    }
    expect(pubTypst).not.toContain('Living Family Connections');
    expect(pubEpubText).not.toContain('Living Family Connections');
    const pubClara = pubDossiers.find((d) => d.id === 'p_clara_alder_dec');
    expect(pubClara?.lineageContext?.summaryText).not.toMatch(/living|Robert Alder|Susan Vance/i);

    const privateIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        allowLivingPortraits: false,
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear: 2026,
      },
    });

    expect(privateIr.edition).toBe('private');
    expect(privateIr.stats.excludedLivingPeople).toBe(0);
    expect(privateIr.stats.includedLivingPeople).toBe(livingNames.length);
    expect(privateIr.preface?.privacyParagraph).toContain('minimal kinship entries');
    expect(
      privateIr.preface?.inventoryRows.some(
        (r) => r.category === 'Living Family Connections' && r.count === livingNames.length
      )
    ).toBe(true);

    const privDossiers = privateIr.volumes.flatMap((v) => v.chapters.flatMap((c) => c.people));
    expect(privDossiers.length).toBe(publicIr.stats.includedPeople);
    expect(privDossiers.some((d) => d.id === 'p_hannah_living' || d.id === 'p_robert_living')).toBe(false);

    expect(privateIr.livingLedger?.length).toBe(livingNames.length);
    expect(privateIr.volumes[privateIr.volumes.length - 1]?.livingLedger?.length).toBe(livingNames.length);
    const hannahLedger = privateIr.livingLedger?.find((e) => e.id === 'p_hannah_living');
    expect(hannahLedger).toMatchObject({
      id: 'p_hannah_living',
      displayName: 'Hannah Alder',
      birthYear: 1948,
    });
    expect(hannahLedger?.parents.map((p) => p.displayName)).toEqual(['Thomas Alder', 'Margaret Oakwood']);
    expect(hannahLedger?.spouses.map((s) => s.displayName)).toEqual(['Arthur Mercer']);
    expect(hannahLedger?.spouses[0]?.marriageDateLabel).toBeUndefined();

    // Archetype A
    const arthur = privDossiers.find((d) => d.id === 'p_arthur_mercer');
    expect(arthur?.lineageContext?.kickerLabel).toMatch(/^ALLIED FAMILY · GEN /);
    expect(arthur?.lineageContext?.summaryText).toContain('Hannah Alder (b. 1948)');
    expect(arthur?.lineageContext?.summaryText).toContain('Thomas Alder');
    expect(arthur?.lineageContext?.twoHopRelatives?.label).toBe('Parents-in-law (2-Hop)');
    expect(arthur?.lineageContext?.twoHopRelatives?.links.map((l) => l.displayName)).toEqual([
      'Thomas Alder',
      'Margaret Oakwood',
    ]);
    const hannahSpouseLink = arthur?.kinship?.spouses.find((s) => s.personId === 'p_hannah_living');
    expect(hannahSpouseLink).toMatchObject({
      displayName: 'Hannah Alder',
      lifespan: 'b. 1948',
      isLiving: true,
      inScope: false,
      marriageDateLabel: undefined,
    });

    // Archetype B
    const thomas = privDossiers.find((d) => d.id === 'p_thomas');
    expect(thomas?.lineageContext?.kickerLabel).toMatch(/^DIRECT LINE · GEN .+ · FOCAL ANCHOR$/);
    expect(thomas?.kinship?.children.length).toBe(11);
    expect(thomas?.kinship?.children.filter((c) => c.isLiving).length).toBe(10);
    expect(thomas?.kinship?.children.find((c) => c.personId === 'p_daniel_dec')?.inScope).toBe(true);
    expect(thomas?.kinship?.children.find((c) => c.personId === 'p_hannah_living')?.inScope).toBe(false);

    // Archetype C
    const clara = privDossiers.find((d) => d.id === 'p_clara_alder_dec');
    expect(clara?.lineageContext?.kickerLabel).toMatch(/^DIRECT DESCENDANT · GEN /);
    expect(clara?.lineageContext?.summaryText).toContain('Granddaughter');
    expect(clara?.lineageContext?.summaryText).toContain('Robert Alder (b. 1949)');
    expect(clara?.lineageContext?.twoHopRelatives?.label).toBe('Grandparents (2-Hop)');
    expect(clara?.lineageContext?.twoHopRelatives?.links.map((l) => l.displayName)).toEqual([
      'Thomas Alder',
      'Margaret Oakwood',
    ]);

    // Archetype D
    const nathaniel = privDossiers.find((d) => d.id === 'p_nathaniel');
    expect(nathaniel?.lineageContext?.kickerLabel).toMatch(/^DIRECT LINE · GEN /);
    expect(nathaniel?.lineageContext?.anchorPersonId).toBe('p_thomas');
    expect(nathaniel?.lineageContext?.summaryText).toContain('4th great-grandfather');
    expect((nathaniel?.lineageContext?.descentTrail?.length ?? 0) >= 3).toBe(true);
    expect(nathaniel?.vitalBirthLabel).toBe('BAPTIZED');
    expect(nathaniel?.vitalDeathLabel).toBe('BURIED');

    const privTypst = emitTypstVolumeFromIr(privateIr, privateIr.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
    });
    const privEpub = emitEpubFromBookIr(privateIr);
    const privEpubText = new TextDecoder().decode(privEpub.bytes);

    expect(privTypst).toContain('#kin-connection-callout(');
    expect(privTypst).toContain('#rail-label("Kinship Ledger"');
    expect(privTypst).toContain('#kin-subhead("Parents-in-law (2-Hop)"');
    expect(privTypst).toContain('#kin-subhead("Grandparents (2-Hop)"');
    expect(privTypst).toContain('#kin-row([Hannah Alder], span: "b. 1948"');
    expect(privTypst).toContain('Living Family Connections');
    expect(privTypst).toContain('<living-p_hannah_living>');
    expect(privTypst).not.toMatch(/Descent:[^\n]*[→←]/);

    expect(privEpubText).toContain('class="lineage-callout"');
    expect(privEpubText).toContain('Parents-in-law (2-Hop)');
    expect(privEpubText).toContain('Grandparents (2-Hop)');
    expect(privEpubText).toContain('living-connections.xhtml');
    expect(privEpubText).toContain('Living Family Connections');

    const privAllText = `${JSON.stringify(privateIr)}\n${privTypst}\n${privEpubText}`;
    for (const secret of livingSecretStrings) {
      expect(privAllText).not.toContain(secret);
    }
  });

  it('keeps private pedigree chart slots for living parents strictly minimal (name + b. YYYY, zero places)', () => {
    const { siteConfig, bundle } = buildSyntheticArchetypeFixture();
    const priv = runBookPrivacyGate({
      bundle,
      siteConfig,
      edition: 'private',
      includeLiving: true,
      referenceYear: 2026,
    });
    const pedSet = buildAhnentafelPedigreeCharts({
      fullPeople: priv.people,
      fullKinship: priv.kinship,
      scopedPeople: priv.people.filter((p) => !p.is_living),
      scopedKinship: priv.kinship,
      redactedLivingIds: new Set(),
      places: priv.places,
      events: priv.events,
      siteConfig,
      rootPersonId: 'p_clara_alder_dec',
      maxCharts: 2,
    });
    const chart1 = pedSet.charts[0];
    expect(chart1).toBeDefined();
    const robertSlot = chart1?.slots.find((s) => s.personId === 'p_robert_living');
    expect(robertSlot).toMatchObject({
      name: 'Robert Alder',
      lifespan: 'b. 1949',
      vitalPlaces: undefined,
      isLiving: true,
      isRedactedLiving: false,
    });
  });

  it('resolves focal anchors across explicit focalPersonId, rootPersonId, fallback without pivots, and empty inputs', () => {
    const { siteConfig, bundle } = buildSyntheticArchetypeFixture();
    const deceased = bundle.people.filter((p) => !p.is_living);
    const byId = new Map(deceased.map((p) => [p.id, p]));
    const parentsOf = new Map<string, typeof deceased>();
    const childrenOf = new Map<string, typeof deceased>();
    const spousesOf = new Map<string, typeof deceased>();
    for (const edge of bundle.kinship) {
      const f = byId.get(edge.from);
      const t = byId.get(edge.to);
      if (!f || !t) continue;
      if (edge.relation === 'parent') {
        parentsOf.set(t.id, [...(parentsOf.get(t.id) ?? []), f]);
        childrenOf.set(f.id, [...(childrenOf.get(f.id) ?? []), t]);
      } else if (edge.relation === 'spouse') {
        spousesOf.set(f.id, [...(spousesOf.get(f.id) ?? []), t]);
        spousesOf.set(t.id, [...(spousesOf.get(t.id) ?? []), f]);
      }
    }

    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [],
        parentsOf,
        childrenOf,
        spousesOf,
        siteConfig,
      })
    ).toBeNull();

    const withExplicitFocal = resolveFocalAnchorCouple({
      deceasedPeople: deceased,
      parentsOf,
      childrenOf,
      spousesOf,
      siteConfig: { ...siteConfig, focalPersonId: 'p_samuel' },
    });
    expect(withExplicitFocal?.primary.id).toBe('p_samuel');
    expect(withExplicitFocal?.spouse?.id).toBe('p_clara_harlow');

    const withRoot = resolveFocalAnchorCouple({
      deceasedPeople: deceased,
      parentsOf,
      childrenOf,
      spousesOf,
      siteConfig: { ...siteConfig, focalPersonId: 'p_samuel' },
      rootPersonId: 'p_nathaniel',
    });
    expect(withRoot?.primary.id).toBe('p_nathaniel');

    const noPivotPeople = deceased.map((p) => ({ ...p, lineage_group: 'direct' }));
    const fallbackAnchor = resolveFocalAnchorCouple({
      deceasedPeople: noPivotPeople,
      parentsOf,
      childrenOf,
      spousesOf,
      siteConfig,
    });
    expect(fallbackAnchor?.primary.id).toBe('p_daniel_dec');

    expect(
      buildDossierLineageContext({
        person: deceased[0]!,
        genRoman: 'I',
        familyName: 'Alder',
        hasPortrait: false,
        includeLiving: false,
        anchor: null,
        dossierPersonIds: new Set(byId.keys()),
        parentsOf,
        childrenOf,
        spousesOf,
        toKinLink: (r) => ({ personId: r.id, displayName: r.full_name, inScope: true }),
      })
    ).toBeUndefined();

    const anchorCouple = { primary: byId.get('p_thomas')!, spouse: byId.get('p_margaret')! };
    const margaretCtx = buildDossierLineageContext({
      person: byId.get('p_margaret')!,
      genRoman: 'VIII',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: anchorCouple,
      dossierPersonIds: new Set(byId.keys()),
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: (r) => ({ personId: r.id, displayName: r.full_name, inScope: true }),
    });
    expect(margaretCtx?.kickerLabel).toBe('DIRECT LINE · GEN VIII · FOCAL ANCHOR');
    expect(margaretCtx?.anchorPersonId).toBe('p_thomas');

    const edwardCtx = buildDossierLineageContext({
      person: byId.get('p_edward_alder')!,
      genRoman: 'VIII',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: anchorCouple,
      dossierPersonIds: new Set(byId.keys()),
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: (r) => ({ personId: r.id, displayName: r.full_name, inScope: true }),
    });
    expect(edwardCtx?.kickerLabel).toBe('COLLATERAL LINE · GEN VIII');
    expect(edwardCtx?.summaryText).toContain('Brother of focal anchor Thomas Alder');
  });

  it('covers privacyGate edge branches (privateModeShowsBirthYear: false, ancestralContext, living-only places, media/narrative filters, review flags)', () => {
    const { siteConfig, bundle } = buildSyntheticArchetypeFixture();

    // 1. privateModeShowsBirthYear: false hides living birth years and strips optional branch when absent
    const extraBundle = {
      ...bundle,
      ancestralContext: {
        people: [
          {
            ...bundle.people.find((p) => p.id === 'p_hannah_living')!,
            id: 'p_anc_living',
            full_name: 'Casey Ancestral',
            given_name: 'Casey',
            surname: 'Ancestral',
            branch: undefined,
            birth_year: null,
            birth_edtf: '1988-03-04',
          },
        ],
      },
      people: [
        ...bundle.people,
        {
          ...bundle.people.find((p) => p.id === 'p_hannah_living')!,
          id: 'p_living_nobran',
          full_name: 'Morgan Alder',
          given_name: 'Morgan',
          surname: 'Alder',
          branch: undefined,
          birth_year: null,
          birth_edtf: '1990-02-01',
        },
      ],
      media: [
        ...(bundle.media ?? []),
        {
          ...(bundle.media ?? [])[0]!,
          id: 'med_living_group_tag',
          kind: 'family_photo' as const,
          person_id: undefined,
          person_ids: ['p_thomas', 'p_hannah_living'],
          event_id: undefined,
          file: '/media/group-living.png',
          caption: 'Group snapshot with Hannah Alder',
        },
      ],
      narratives: [
        ...(bundle.narratives ?? []),
        {
          ...(bundle.narratives ?? [])[0]!,
          id: 'nar_living_no_subject',
          slug: 'living-no-subject',
          kind: 'biography' as const,
          title: 'Living Group Note',
          summary: 'Note for Hannah Alder',
          body_md: 'Private group note about Hannah Alder.',
          subject_person_id: undefined,
          person_ids: ['p_hannah_living'],
          place_ids: ['pl_living_secret'],
          event_ids: [],
          source_ids: [],
        },
        {
          ...(bundle.narratives ?? [])[0]!,
          id: 'nar_deceased_place_ref',
          slug: 'deceased-place-ref',
          kind: 'biography' as const,
          title: 'Ipswich Parish History',
          summary: 'Summary mentioning Hannah Alder',
          body_md: 'Deceased parish notes mentioning Hannah Alder.',
          subject_person_id: 'p_thomas',
          person_ids: ['p_thomas'],
          place_ids: ['pl_ipswich'],
          event_ids: [],
          source_ids: [],
        },
      ],
      residence_spans: [
        ...bundle.residence_spans,
        {
          id: 'rs_hannah_only',
          person_id: 'p_hannah_living',
          place_id: 'pl_living_secret',
          time_min: 2010,
          time_max: 2025,
          start_year: 2010,
          end_year: 2025,
          confidence_tier: 'Confirmed' as const,
          from_event_id: 'ev_hannah_res',
          to_event_id: 'ev_hannah_res',
        },
      ],
    };

    const privNoYear = runBookPrivacyGate({
      bundle: extraBundle,
      siteConfig: {
        ...siteConfig,
        privacy: {
          ...siteConfig.privacy,
          privateModeShowsBirthYear: false,
        },
      },
      edition: 'private',
      includeLiving: true,
      referenceYear: 2026,
    });
    const morgan = privNoYear.people.find((p) => p.id === 'p_living_nobran');
    expect(morgan?.birth_year).toBeNull();
    expect(morgan?.birth_edtf).toBe('');
    expect('branch' in (morgan ?? {})).toBe(false);
    expect(privNoYear.media.some((m) => m.id === 'med_living_group_tag')).toBe(false);
    expect(privNoYear.narratives.some((n) => n.id === 'nar_living_no_subject')).toBe(false);
    expect(privNoYear.places.some((pl) => pl.id === 'pl_living_secret')).toBe(false);
    expect(privNoYear.places.some((pl) => pl.id === 'pl_ipswich')).toBe(true);

    // 2. Public mode with unacknowledged living-mention review flag throws BOOK_PRIVACY_REVIEW_REQUIRED
    const flaggedBundle = {
      ...bundle,
      events: [
        ...bundle.events,
        {
          ...bundle.events[0]!,
          id: 'ev_flagged_mention',
          type: 'residence' as const,
          title: 'Family reunion with Hannah Alder',
          summary: 'Visited Hannah Alder in Boston.',
          edtf_date: '1980',
          place_id: 'pl_ipswich',
          participants: [{ person_id: 'p_thomas', role: 'subject' }],
          sources: [],
        },
      ],
    };
    const pubAck = runBookPrivacyGate({
      bundle: flaggedBundle,
      siteConfig,
      edition: 'public',
      acknowledgeReviewFlags: true,
      referenceYear: 2026,
    });
    expect(pubAck.reviewFlagsAcknowledged).toBe(true);
    expect(pubAck.reviewFlags.length).toBeGreaterThan(0);
    expect(pubAck.narratives.some((n) => n.id === 'nar_living_hannah_secret')).toBe(false);
    expect(pubAck.places.some((pl) => pl.id === 'pl_living_secret')).toBe(false);
    const { reviewFlags: _rf, ...pubAckContent } = pubAck;
    expect(JSON.stringify(pubAckContent)).not.toContain('Hannah Alder');
    expect(JSON.stringify(pubAckContent)).not.toContain('PRIVATE_LIVING_ESSAY_BODY');
  });

  it('covers deep ancestor ordinals, descent sampling, living/deceased bridges, 2-hop portrait-less paths, and branch/spouse tie-breakers', () => {
    const { siteConfig, bundle } = buildSyntheticArchetypeFixture();
    const basePerson = bundle.people.find((p) => p.id === 'p_thomas')!;
    const mk = (
      id: string,
      fullName: string,
      sex: 'M' | 'F' | 'U',
      overrides?: Partial<typeof basePerson>
    ) => ({
      ...basePerson,
      id,
      slug: id,
      full_name: fullName,
      given_name: fullName.split(' ')[0] ?? fullName,
      surname: fullName.split(' ').slice(1).join(' ') || 'Alder',
      sex,
      is_living: false,
      lineage_group: 'direct',
      branch: 'other',
      birth_year: 1700,
      birth_edtf: '1700',
      ...overrides,
    });

    // Build a 25-generation chain to hit ordinals (1st..10th, 11th..13th, 21st, 22nd, 23rd, 24th) and descentTrail > 4 sampling
    const chain = Array.from({ length: 26 }, (_, i) =>
      mk(`p_gen_${i}`, `Ancestor${i} Alder`, i % 3 === 0 ? 'M' : i % 3 === 1 ? 'F' : 'U', {
        birth_year: 1950 - i * 25,
        birth_edtf: String(1950 - i * 25),
      })
    );
    const parentsOf = new Map<string, (typeof basePerson)[]>();
    const childrenOf = new Map<string, (typeof basePerson)[]>();
    const spousesOf = new Map<string, (typeof basePerson)[]>();
    for (let i = 0; i < chain.length - 1; i += 1) {
      parentsOf.set(chain[i]!.id, [chain[i + 1]!]);
      childrenOf.set(chain[i + 1]!.id, [chain[i]!]);
    }

    // Add spouses on anchor p_gen_0 to exercise spouse tie-breakers (pivot, shared children, ancestor count, name)
    const spPivot = mk('p_sp_pivot', 'Beta Spouse', 'F', { lineage_group: 'pivot' });
    const spShared = mk('p_sp_shared', 'Alpha Spouse', 'F', { lineage_group: 'direct' });
    const spOther = mk('p_sp_other', 'Gamma Spouse', 'F', { lineage_group: 'direct' });
    const spTie = mk('p_sp_tie', 'Delta Spouse', 'F', { lineage_group: 'direct' });
    const childShared = mk('p_child_shared', 'Riley Alder', 'U', { birth_year: 1975, birth_edtf: '1975' });
    const childOnlyPrimary = mk('p_child_primary', 'Jordan Alder', 'M', {
      birth_year: 1977,
      birth_edtf: '1977',
    });
    const livingMid = mk('p_living_mid', 'Pat Alder', 'U', {
      is_living: true,
      birth_year: null,
      birth_edtf: '',
    });
    const grandOfLiving = mk('p_grand_living', 'Sam Alder', 'U', { birth_year: 2002, birth_edtf: '2002' });
    const greatGrandOfLiving = mk('p_gg_living', 'Taylor Alder', 'F', {
      birth_year: 2015,
      birth_edtf: '2015',
    });
    const livingMid2 = mk('p_living_mid2', 'Quinn Alder', 'M', {
      is_living: true,
      birth_year: 1995,
      birth_edtf: '1995',
    });
    const marriedInDeceased = mk('p_married_dec', 'Ellis Harlow', 'M');
    const marriedInLivingBridge = mk('p_married_living_noyear', 'Drew Mercer', 'U');
    const collateralSpouse = mk('p_coll_spouse', 'Avery Rowan', 'F');
    const collateralSib = mk('p_coll_sib', 'Jamie Alder', 'U');
    const outOfScopeParent = mk('p_oos_parent', 'Hidden Parent', 'M');
    const grandViaOos = mk('p_grand_oos', 'Casey Oos', 'F');
    const isolatedExtended = mk('p_isolated', 'Rowan Extended', 'U');

    spousesOf.set('p_gen_0', [spTie, spOther, spShared, spPivot]);
    childrenOf.set('p_gen_0', [childShared, childOnlyPrimary, livingMid]);
    childrenOf.set('p_sp_shared', [childShared]);
    childrenOf.set('p_living_mid', [grandOfLiving, livingMid2]);
    childrenOf.set('p_living_mid2', [greatGrandOfLiving]);
    parentsOf.set('p_living_mid', [chain[0]!]);
    parentsOf.set('p_living_mid2', [livingMid]);
    parentsOf.set('p_grand_living', [livingMid]);
    parentsOf.set('p_gg_living', [livingMid2]);
    parentsOf.set('p_child_shared', [chain[0]!, spShared]);
    parentsOf.set('p_child_primary', [chain[0]!]);
    parentsOf.set('p_coll_sib', [chain[1]!]);
    parentsOf.set('p_oos_parent', [chain[2]!]);
    parentsOf.set('p_grand_oos', [outOfScopeParent]);

    spousesOf.set('p_married_dec', [childOnlyPrimary]);
    spousesOf.set('p_child_primary', [marriedInDeceased]);
    spousesOf.set('p_married_living_noyear', [livingMid]);
    spousesOf.set('p_living_mid', [marriedInLivingBridge]);
    spousesOf.set('p_coll_spouse', [collateralSib]);
    spousesOf.set('p_coll_sib', [collateralSpouse]);

    const allDeceased = [
      ...chain,
      spPivot,
      spShared,
      spOther,
      spTie,
      childShared,
      childOnlyPrimary,
      grandOfLiving,
      greatGrandOfLiving,
      marriedInDeceased,
      marriedInLivingBridge,
      collateralSpouse,
      collateralSib,
      grandViaOos,
      isolatedExtended,
    ];
    const dossierIds = new Set(allDeceased.map((p) => p.id));
    const toLink = (r: typeof basePerson) => ({
      personId: r.id,
      displayName: r.full_name,
      inScope: dossierIds.has(r.id),
      ...(r.is_living ? { isLiving: true } : {}),
    });

    // Exercise resolveFocalAnchorCouple with branch lineageGroups and surnames matching
    const cfgWithBranchMeta = {
      ...siteConfig,
      defaultBranchId: 'custom_branch',
      branches: [
        {
          id: 'custom_branch',
          label: 'Custom',
          lineageGroups: ['special_group'],
          surnames: ['CustomSur'],
          supportsDirectMode: true,
        },
      ],
    };
    const pGroupHit = mk('p_group_hit', 'Lee Other', 'M', { lineage_group: 'special_group' });
    const pSurHit = mk('p_sur_hit', 'Lee CustomSur', 'M', { surname: 'CustomSur' });
    const pMiss = mk('p_miss', 'Lee None', 'M', { surname: 'None' });
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [pMiss, pSurHit],
        parentsOf,
        childrenOf,
        spousesOf,
        siteConfig: cfgWithBranchMeta,
      })?.primary.id
    ).toBe('p_sur_hit');
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [pMiss, pGroupHit],
        parentsOf,
        childrenOf,
        spousesOf,
        siteConfig: cfgWithBranchMeta,
      })?.primary.id
    ).toBe('p_group_hit');
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [spPivot, spShared, spOther, spTie, chain[0]!],
        parentsOf,
        childrenOf,
        spousesOf,
        siteConfig: { ...siteConfig, defaultBranchId: undefined },
        rootPersonId: 'p_gen_0',
      })?.spouse?.id
    ).toBe('p_sp_pivot');
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [spShared, spOther, spTie, chain[0]!],
        parentsOf,
        childrenOf,
        spousesOf,
        siteConfig,
        rootPersonId: 'p_gen_0',
      })?.spouse?.id
    ).toBe('p_sp_shared');

    const singleAnchor = { primary: chain[0]! };
    // Check ordinals: depth 13 -> 11th, depth 23 -> 21st, depth 24 -> 22nd, depth 25 -> 23rd, depth 26 -> 24th
    for (const [idx, expected] of [
      [1, 'Mother'],
      [2, 'Grandparent'],
      [3, 'Great-grandfather'],
      [13, '11th great-grandmother'],
      [23, '21st great-grandparent'],
      [24, '22nd great-grandfather'],
      [25, '23rd great-grandmother'],
    ] as const) {
      const ctx = buildDossierLineageContext({
        person: chain[idx]!,
        genRoman: 'I',
        familyName: 'Alder',
        hasPortrait: false,
        includeLiving: true,
        anchor: singleAnchor,
        dossierPersonIds: dossierIds,
        parentsOf,
        childrenOf,
        spousesOf,
        toKinLink: toLink,
      });
      expect(ctx?.summaryText).toContain(expected);
      if (idx >= 13) {
        expect(ctx?.descentTrail?.length).toBe(3);
      }
    }

    // Descendant depth 2 via living child with no birth year + depth 3 via living parent
    const grandCtx = buildDossierLineageContext({
      person: grandOfLiving,
      genRoman: 'X',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: true,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(grandCtx?.summaryText).toContain(
      'Grandchild of focal anchor Ancestor0 Alder, through living child Pat Alder.'
    );

    const ggCtx = buildDossierLineageContext({
      person: greatGrandOfLiving,
      genRoman: 'XI',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: true,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ggCtx?.summaryText).toContain('Great-granddaughter');
    expect(ggCtx?.summaryText).toContain('through living parent Quinn Alder (b. 1995)');

    // Married-in deceased spouse (portrait-less -> Parents-in-law 2-Hop even though spouse is deceased!)
    const marriedDecCtx = buildDossierLineageContext({
      person: marriedInDeceased,
      genRoman: 'IX',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(marriedDecCtx?.kickerLabel).toBe('ALLIED FAMILY · GEN IX');
    expect(marriedDecCtx?.twoHopRelatives?.label).toBe('Parents-in-law (2-Hop)');

    // Married-in living spouse without birth year in private mode, skipped in public mode
    const marriedLivingPriv = buildDossierLineageContext({
      person: marriedInLivingBridge,
      genRoman: 'IX',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: true,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(marriedLivingPriv?.summaryText).toContain('Married Pat Alder, child of focal anchor');

    // Out-of-scope non-living parent -> Grandparents (2-Hop) when portrait-less
    const oosGrandCtx = buildDossierLineageContext({
      person: grandViaOos,
      genRoman: 'IX',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(oosGrandCtx?.twoHopRelatives?.label).toBe('Grandparents (2-Hop)');

    // Collateral spouse (tier 7) & extended fallback (tier 8)
    const collSpCtx = buildDossierLineageContext({
      person: collateralSpouse,
      genRoman: 'VIII',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(collSpCtx?.kickerLabel).toBe('ALLIED FAMILY · GEN VIII');
    expect(collSpCtx?.summaryText).toContain('spouse of Jamie Alder');

    const isoCtx = buildDossierLineageContext({
      person: isolatedExtended,
      genRoman: 'VIII',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: dossierIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(isoCtx?.kickerLabel).toBe('EXTENDED LINE · GEN VIII');

    // Living-only pedigree fallback & birthYear-less living slot
    const livingOnlyPed = buildAhnentafelPedigreeCharts({
      fullPeople: [livingMid],
      fullKinship: [],
      scopedPeople: [livingMid],
      scopedKinship: [],
      redactedLivingIds: new Set(),
      places: [],
      events: [],
      siteConfig,
      maxCharts: 1,
    });
    expect(livingOnlyPed.charts[0]?.slots[0]).toMatchObject({
      name: 'Pat Alder',
      lifespan: '',
      isLiving: true,
    });

    // Additional edge cases: 24th ordinal (depth 26), diamond DAG deduplication, branch match via lineage_group / missing branchCfg,
    // depth-4 descendant, non-living depth-2 descendant, out-of-scope depth-3 ancestor, living spouse skipped in public mode, and portrait-bearing married-in
    const p26 = mk('p_gen_26', 'Ancestor26 Alder', 'M', { birth_year: 1250, birth_edtf: '1250' });
    parentsOf.set(chain[25]!.id, [p26]);
    childrenOf.set(p26.id, [chain[25]!]);
    // Diamond parent/child edge so BFS visited-node dedup runs
    const diamondPar = mk('p_diamond_par', 'Diamond Parent', 'F');
    parentsOf.set(chain[0]!.id, [chain[1]!, diamondPar]);
    parentsOf.set(diamondPar.id, [chain[2]!]);
    childrenOf.set(chain[2]!.id, [chain[1]!, diamondPar]);
    childrenOf.set(diamondPar.id, [chain[0]!]);

    const gg2 = mk('p_gg2_desc', 'Fourth Gen', 'M', { birth_year: 2020, birth_edtf: '2020' });
    childrenOf.set(greatGrandOfLiving.id, [gg2]);
    parentsOf.set(gg2.id, [greatGrandOfLiving]);
    const nonLivingGrand = mk('p_nl_grand', 'NonLiving Grand', 'F', { birth_year: 1998, birth_edtf: '1998' });
    childrenOf.set(childOnlyPrimary.id, [nonLivingGrand]);
    parentsOf.set(nonLivingGrand.id, [childOnlyPrimary]);

    const extIds = new Set([...dossierIds, p26.id, diamondPar.id, gg2.id, nonLivingGrand.id]);
    const ctx26 = buildDossierLineageContext({
      person: p26,
      genRoman: 'I',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: true,
      anchor: singleAnchor,
      dossierPersonIds: extIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctx26?.summaryText).toContain('24th great-grandfather');

    const ctx4Desc = buildDossierLineageContext({
      person: gg2,
      genRoman: 'XII',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: true,
      anchor: singleAnchor,
      dossierPersonIds: extIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctx4Desc?.summaryText).toContain('2nd great-grandson');

    const ctxNlGrand = buildDossierLineageContext({
      person: nonLivingGrand,
      genRoman: 'X',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: true,
      anchor: singleAnchor,
      dossierPersonIds: extIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctxNlGrand?.summaryText).not.toContain('through living');

    // Ancestor depth 3 with intermediate nodes excluded from dossierPersonIds -> no descentTrail
    const ctxOosTrail = buildDossierLineageContext({
      person: chain[3]!,
      genRoman: 'I',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: new Set([chain[0]!.id, chain[3]!.id]),
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctxOosTrail?.descentTrail).toBeUndefined();

    // Living spouse skipped when includeLiving=false, and portrait-bearing married-in deceased spouse has no 2-hop
    const ctxLivingSpPub = buildDossierLineageContext({
      person: marriedInLivingBridge,
      genRoman: 'IX',
      familyName: 'Alder',
      hasPortrait: true,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: extIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctxLivingSpPub?.kickerLabel).toBe('EXTENDED LINE · GEN IX');

    const ctxPortraitMarried = buildDossierLineageContext({
      person: marriedInDeceased,
      genRoman: 'IX',
      familyName: 'Alder',
      hasPortrait: true,
      includeLiving: false,
      anchor: singleAnchor,
      dossierPersonIds: extIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctxPortraitMarried?.twoHopRelatives).toBeUndefined();

    // Primary anchor & collateral with 2-hop relatives attached
    const ctxAnchorWithTwoHop = buildDossierLineageContext({
      person: marriedInDeceased,
      genRoman: 'IX',
      familyName: 'Alder',
      hasPortrait: false,
      includeLiving: false,
      anchor: { primary: marriedInDeceased },
      dossierPersonIds: extIds,
      parentsOf,
      childrenOf,
      spousesOf,
      toKinLink: toLink,
    });
    expect(ctxAnchorWithTwoHop?.twoHopRelatives?.label).toBe('Parents-in-law (2-Hop)');

    // resolveFocalAnchorCouple: lineage_group matches defaultBranchId, missing branchCfg, and tie-break by anc.count & id
    const pLgHit = mk('p_lg_hit', 'Same Name', 'M', { lineage_group: 'exact_id' });
    const pTieA = mk('p_tie_a', 'Same Name', 'M', { lineage_group: 'other' });
    const pTieB = mk('p_tie_b', 'Same Name', 'M', { lineage_group: 'other' });
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [pTieA, pLgHit],
        parentsOf: new Map(),
        childrenOf: new Map(),
        spousesOf: new Map(),
        siteConfig: { ...siteConfig, defaultBranchId: 'exact_id', branches: [] },
      })?.primary.id
    ).toBe('p_lg_hit');
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [pTieB, pTieA],
        parentsOf: new Map(),
        childrenOf: new Map(),
        spousesOf: new Map(),
        siteConfig: { ...siteConfig, defaultBranchId: 'missing_branch', branches: [] },
      })?.primary.id
    ).toBe('p_tie_a');
    // Spouse tie-break by ancestor count and identical name -> id
    const spAncMore = mk('p_sp_anc1', 'Identical Spouse', 'F');
    const spAncLess = mk('p_sp_anc2', 'Identical Spouse', 'F');
    const spParent = mk('p_sp_par', 'Spouse Parent', 'M');
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [pTieA, spAncMore, spAncLess, spParent],
        parentsOf: new Map([[spAncMore.id, [spParent]]]),
        childrenOf: new Map(),
        spousesOf: new Map([[pTieA.id, [spAncLess, spAncMore]]]),
        siteConfig,
        rootPersonId: pTieA.id,
      })?.spouse?.id
    ).toBe(spAncMore.id);
    expect(
      resolveFocalAnchorCouple({
        deceasedPeople: [pTieA, spAncMore, spAncLess],
        parentsOf: new Map(),
        childrenOf: new Map(),
        spousesOf: new Map([[pTieA.id, [spAncLess, spAncMore]]]),
        siteConfig,
        rootPersonId: pTieA.id,
      })?.spouse?.id
    ).toBe(spAncMore.id);
  });

  it('covers Typst trim geometry presets (trade-6x9, royal-6.14x9.21, letter-8.5x11) and EPUB callout/ledger variants', async () => {
    const { siteConfig, bundle } = buildSyntheticArchetypeFixture();
    const privateIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        allowLivingPortraits: false,
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear: 2026,
      },
    });
    const vol = privateIr.volumes[0]!;
    for (const trimPreset of ['trade-6x9', 'small-9x7-landscape', 'us-letter-landscape'] as const) {
      const typ = emitTypstVolumeFromIr(privateIr, vol, { trimPreset });
      expect(typ).toContain('#kin-connection-callout(');
      expect(typ).toContain('Living Family Connections');
    }

    // Exercise EPUB & Typst fallback paths (plain summaryText, italic segment, out-of-scope descent step,
    // living entries with >24 items / 2 spouses / 1 child / 0 rels / null birthYear, splitVitalDateAndPlace, fallback kinship)
    const firstChapter = vol.chapters[0]!;
    const firstPerson = firstChapter.people[0]!;
    const extraLivingLedger = [
      {
        id: 'p_liv_multi',
        displayName: 'Sky Alder',
        givenName: 'Sky',
        surname: 'Alder',
        birthYear: null,
        parents: [],
        spouses: [
          { personId: 'p_sp1', displayName: 'Spouse One', inScope: false, isLiving: true },
          { personId: 'p_sp2', displayName: 'Spouse Two', inScope: false, isLiving: true },
        ],
        children: [{ personId: 'p_ch1', displayName: 'Only Child', inScope: false, isLiving: true }],
        siblings: [],
      },
      {
        id: 'p_liv_norels',
        displayName: 'Sage Alder',
        givenName: 'Sage',
        surname: 'Alder',
        birthYear: null,
        parents: [],
        spouses: [],
        children: [],
        siblings: [],
      },
      ...Array.from({ length: 24 }, (_, idx) => ({
        id: `p_liv_pad_${idx}`,
        displayName: `Living Member${idx} Alder`,
        givenName: `Living${idx}`,
        surname: 'Alder',
        birthYear: 1960 + idx,
        generationNumber: 9,
        generationRoman: 'IX',
        parents: [],
        spouses: [],
        children: [],
        siblings: [],
      })),
    ];
    const patchedVol = {
      ...vol,
      livingLedger: extraLivingLedger,
      chapters: [
        {
          ...firstChapter,
          people: [
            {
              ...firstPerson,
              birthDateLabel: undefined,
              birthPlace: undefined,
              vitalBirthLine: '1850 · Ipswich, MA',
              deathDateLabel: undefined,
              deathPlace: undefined,
              vitalDeathLine: '1920',
              lineageContext: {
                kickerLabel: 'DIRECT LINE · GEN I',
                summaryText: 'Plain fallback summary.',
                summarySegments: [{ text: 'Italic note', italic: true }],
                descentTrail: [{ personId: 'p_nonexistent', shortName: 'Missing' }],
              },
            },
            ...firstChapter.people.slice(1).map((p, idx) =>
              idx === 0
                ? {
                    ...p,
                    birthDateLabel: undefined,
                    birthPlace: undefined,
                    vitalBirthLine: undefined,
                    deathDateLabel: undefined,
                    deathPlace: undefined,
                    vitalDeathLine: undefined,
                    primaryPlaceLabel: 'Decorah, Winneshiek County, Iowa',
                    kinship: undefined,
                    parentNames: ['Only Parent'],
                    spouseNames: ['Spouse Alpha', 'Spouse Beta'],
                    childNames: ['Only Child'],
                    lineageContext: {
                      kickerLabel: 'EXTENDED LINE · GEN II',
                      summaryText: 'Summary without segments.',
                    },
                  }
                : p
            ),
          ],
        },
        ...vol.chapters.slice(1),
      ],
    };
    const patchedIr = {
      ...privateIr,
      livingLedger: extraLivingLedger,
      volumes: [patchedVol],
    };
    const epub = emitEpubFromBookIr(patchedIr);
    const epubText = new TextDecoder().decode(epub.bytes);
    expect(epubText).toContain('<em>Italic note</em>');
    expect(epubText).toContain('Summary without segments.');
    expect(epubText).toContain('<em>Spouses:</em>');
    expect(epubText).toContain('<em>Child:</em>');

    const patchedTypst = emitTypstVolumeFromIr(patchedIr, patchedVol, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(patchedTypst).toContain('#emph[Italic note]');
    expect(patchedTypst).toContain('Summary without segments.');
    expect(patchedTypst).toContain('#kin-subhead("Spouses")');
    expect(patchedTypst).toContain('#columns(2, gutter: 0.28in)');
  });
});

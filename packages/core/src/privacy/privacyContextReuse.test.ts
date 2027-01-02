import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KinloomSiteConfig } from '../schemas/config.js';
import type {
  ArchiveEvent,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from '../schemas/entities.js';

const resolveEffectiveLivingSpy = vi.fn();
const compileLivingNamePatternSpy = vi.fn();
const compileLivingNameRegexSpy = vi.fn();
const compileLivingNameMatcherSpy = vi.fn();
const mayMatchPatternSpy = vi.fn();

let compileArchive: typeof import('../compileArchive.js')['compileArchive'];
let compileArchiveDual: typeof import('../compileArchive.js')['compileArchiveDual'];
let applyPrivacyFilter: typeof import('../privacy.js')['applyPrivacyFilter'];
let buildCompiledPrivacyContext: typeof import('../privacy.js')['buildCompiledPrivacyContext'];
let collectLivingNameHitsWithMatcher: typeof import('../privacy.js')['collectLivingNameHitsWithMatcher'];
let compileLivingNameMatcherReal: typeof import('../privacy.js')['compileLivingNameMatcher'];
let parseKinloomConfig: typeof import('../schemas/index.js')['parseKinloomConfig'];

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('./policy.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./policy.js')>();
    resolveEffectiveLivingSpy.mockImplementation(actual.resolveEffectiveLiving);
    compileLivingNamePatternSpy.mockImplementation(actual.compileLivingNamePattern);
    return {
      ...actual,
      resolveEffectiveLiving: resolveEffectiveLivingSpy,
      compileLivingNamePattern: compileLivingNamePatternSpy,
    };
  });
  vi.doMock('./livingNameMatcher.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./livingNameMatcher.js')>();
    compileLivingNameRegexSpy.mockImplementation(actual.compileLivingNameRegex);
    compileLivingNameMatcherSpy.mockImplementation(actual.compileLivingNameMatcher);
    compileLivingNameMatcherReal = actual.compileLivingNameMatcher;
    return {
      ...actual,
      compileLivingNameRegex: compileLivingNameRegexSpy,
      compileLivingNameMatcher: compileLivingNameMatcherSpy,
    };
  });
  vi.doMock('./prefilter.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./prefilter.js')>();
    mayMatchPatternSpy.mockImplementation(actual.mayMatchPattern);
    return {
      ...actual,
      mayMatchPattern: mayMatchPatternSpy,
    };
  });

  const compileMod = await import('../compileArchive.js');
  const privacyMod = await import('../privacy.js');
  const schemasMod = await import('../schemas/index.js');
  compileArchive = compileMod.compileArchive;
  compileArchiveDual = compileMod.compileArchiveDual;
  applyPrivacyFilter = privacyMod.applyPrivacyFilter;
  buildCompiledPrivacyContext = privacyMod.buildCompiledPrivacyContext;
  collectLivingNameHitsWithMatcher = privacyMod.collectLivingNameHitsWithMatcher;
  parseKinloomConfig = schemasMod.parseKinloomConfig;
});

afterAll(() => {
  vi.doUnmock('./policy.js');
  vi.doUnmock('./livingNameMatcher.js');
  vi.doUnmock('./prefilter.js');
  vi.resetModules();
});

afterEach(() => {
  resolveEffectiveLivingSpy.mockClear();
  compileLivingNamePatternSpy.mockClear();
  compileLivingNameRegexSpy.mockClear();
  compileLivingNameMatcherSpy.mockClear();
  mayMatchPatternSpy.mockClear();
});

function makeSiteConfig(referenceYear = 2026): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Synthetic Privacy Reuse Test Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Line', surnames: ['Alder'] }],
    privacy: {
      livingCutoffYears: 101,
      referenceYear,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
    },
  });
}

function makeFixture(): {
  people: RawPerson[];
  events: RawEvent[];
  places: Place[];
  sources: SourceRecord[];
  media: MediaItem[];
  narratives: Narrative[];
} {
  const people: RawPerson[] = [
    {
      id: 'per_dec_founder',
      slug: 'arthur-henry-alder',
      full_name: 'Arthur Henry Alder',
      given_name: 'Arthur Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'direct_ancestor',
      birth_edtf: '1845-03-10',
      death_edtf: '1918-11-04',
      portrait_url: null,
    },
    {
      id: 'per_dec_clara',
      slug: 'clara-mercer',
      full_name: 'Clara Mercer',
      given_name: 'Clara',
      surname: 'Mercer',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'direct_ancestor',
      birth_edtf: '1852-06-12',
      death_edtf: '1926-09-01',
      portrait_url: null,
    },
    {
      // Living namesake of deceased founder + short alt name (<5 chars)
      id: 'per_liv_namesake',
      slug: 'arthur-henry-alder-jr',
      full_name: 'Arthur Henry Alder',
      given_name: 'Arthur Henry',
      surname: 'Alder',
      alt_names: ['Art'],
      sex: 'M',
      is_living: true,
      lineage_group: 'collateral',
      birth_edtf: '1992-07-19',
      death_edtf: '',
      portrait_url: null,
    },
    {
      // Living person with ASCII middle name (triggers derived First Surname: "Jordan Alder")
      id: 'per_liv_ascii',
      slug: 'jordan-taylor-alder',
      full_name: 'Jordan Taylor Alder',
      given_name: 'Jordan Taylor',
      surname: 'Alder',
      alt_names: ['Jordy Alder'],
      sex: 'M',
      is_living: false, // Undated death + 1995 birth => effectively living at 2026
      lineage_group: 'collateral',
      birth_edtf: '1995-02-14',
      death_edtf: '',
      portrait_url: null,
    },
    {
      // Living person with non-ASCII diacritics
      id: 'per_liv_unicode',
      slug: 'asa-linnea-ostrom',
      full_name: 'Åsa Linnea Öström',
      given_name: 'Åsa Linnea',
      surname: 'Öström',
      alt_names: ['Väinö Äyräpää'],
      sex: 'F',
      is_living: true,
      lineage_group: 'collateral',
      birth_edtf: '1990-05-14',
      death_edtf: '',
      portrait_url: null,
    },
  ];

  const places: Place[] = [
    {
      id: 'plc_haven',
      slug: 'haven-town',
      name: 'Haven Town',
      full_name: 'Haven Town, Ohio, USA',
      place_type: 'town',
      parent_id: null,
      lat: 40.1,
      lng: -82.7,
      summary: 'Settled by Arthur Henry Alder and later visited by Jordan Taylor Alder.',
    },
  ];

  const sources: SourceRecord[] = [
    {
      id: 'src_census_1880',
      citation: '1880 Federal Census noting Jordan Taylor Alder family line',
      source_type: 'census',
    },
  ];

  const events: RawEvent[] = [
    {
      id: 'evt_clean_1',
      title: 'Homestead deed recorded in Haven Town',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'property',
      edtf_date: '1878-05-01',
      place_id: 'plc_haven',
      summary: 'Clara Mercer acquired forty acres along the river.',
      participants: [{ person_id: 'per_dec_clara', role: 'principal' }],
      sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
    },
    {
      id: 'evt_mentions_living',
      title: 'Estate note referencing Jordan Taylor Alder and Åsa Linnea Öström',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'probate',
      edtf_date: '1918-12-01',
      place_id: 'plc_haven',
      summary: 'Also references deceased namesake Arthur Henry Alder and Väinö Äyräpää.',
      participants: [{ person_id: 'per_dec_founder', role: 'principal' }],
      sources: [
        {
          source_id: 'src_census_1880',
          confidence: 'high',
          citation_detail: 'Note copied by Jordan Alder',
        },
      ],
    },
    {
      id: 'evt_mixed',
      title: 'Reunion with Arthur Henry Alder and Clara Mercer',
      scope: 'family',
      event_kind: 'point_event',
      category: 'milestone',
      edtf_date: '2000-06-01',
      place_id: 'plc_haven',
      summary: 'Shared gathering with Jordan Taylor Alder.',
      participants: [
        { person_id: 'per_dec_clara', role: 'attendee' },
        { person_id: 'per_liv_ascii', role: 'attendee' },
      ],
      sources: [],
    },
  ];

  const media: MediaItem[] = [
    {
      id: 'med_1',
      kind: 'document_scan',
      person_id: 'per_dec_clara',
      person_ids: ['per_dec_clara'],
      file: 'media/doc.jpg',
      caption: 'Deed copied by Jordan Taylor Alder for Arthur Henry Alder',
      provenance: 'Gift of Åsa Linnea Öström',
      mime_type: 'image/jpeg',
    },
  ];

  const narratives: Narrative[] = [
    {
      id: 'nar_1',
      slug: 'alder-homestead',
      kind: 'biography',
      subject_person_id: 'per_dec_founder',
      title: 'Arthur Henry Alder and Jordan Taylor Alder',
      summary: 'Mentions Åsa Linnea Öström and Arthur Henry Alder.',
      body_md: 'Arthur Henry Alder settled in 1878. Modern note by Jordan Taylor Alder.',
      person_ids: ['per_dec_founder'],
      place_ids: ['plc_haven'],
      event_ids: ['evt_clean_1'],
      source_ids: ['src_census_1880'],
    },
  ];

  return { people, events, places, sources, media, narratives };
}

describe('shared privacy context reuse and coalesced prefiltering', () => {
  it('runs resolveEffectiveLiving once per person and compiles each distinct living-name pattern at most once in public compileArchive', () => {
    const fixture = makeFixture();
    const siteConfig = makeSiteConfig(2026);

    const res = compileArchive({
      ...fixture,
      kinship: [],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00.000Z',
    });

    // Stage 1 resolves effective living status once per person; buildCompiledPrivacyContext and applyPrivacyFilter reuse it.
    expect(resolveEffectiveLivingSpy).toHaveBeenCalledTimes(fixture.people.length);
    // Distinct patterns: livingPattern, unlinkedEventTextPattern (excludes deceased namesake), reviewPattern (excludes <5 char 'Art').
    expect(compileLivingNamePatternSpy).toHaveBeenCalledTimes(3);
    // Pure-ASCII sources are scrubbed via the zero-regex prefilter, so sourceLivingPattern is lazy until accessed.
    expect(compileLivingNameRegexSpy).toHaveBeenCalledTimes(0);
    // LivingNameMatcher is lazy and not compiled unless requested.
    expect(compileLivingNameMatcherSpy).toHaveBeenCalledTimes(0);

    expect(res.privacyContext).toBeDefined();
    const srcPat1 = res.privacyContext?.sourceLivingPattern;
    const srcPat2 = res.privacyContext?.sourceLivingPattern;
    expect(srcPat1).toBe(srcPat2);
    expect(compileLivingNameRegexSpy).toHaveBeenCalledTimes(1);

    const matcher1 = res.privacyContext?.getLivingNameMatcher();
    const matcher2 = res.privacyContext?.getLivingNameMatcher();
    expect(matcher1).toBe(matcher2);
    expect(compileLivingNameMatcherSpy).toHaveBeenCalledTimes(1);

    // When there are no deceased namesakes and no short (<5 char) living names, only 1 living-name pattern is compiled.
    resolveEffectiveLivingSpy.mockClear();
    compileLivingNamePatternSpy.mockClear();
    compileLivingNameRegexSpy.mockClear();

    const simplePeople = fixture.people.filter((p) => p.id !== 'per_liv_namesake');
    const simpleRes = compileArchive({
      ...fixture,
      people: simplePeople,
      kinship: [],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00.000Z',
    });
    expect(resolveEffectiveLivingSpy).toHaveBeenCalledTimes(simplePeople.length);
    expect(compileLivingNamePatternSpy).toHaveBeenCalledTimes(1);
    expect(compileLivingNameRegexSpy).toHaveBeenCalledTimes(0);
    expect(simpleRes.privacyContext?.sourceLivingPattern).not.toBeNull();
    expect(compileLivingNameRegexSpy).toHaveBeenCalledTimes(1);
  });

  it('runs resolveEffectiveLiving once per person across both private and public bundles in compileArchiveDual', () => {
    const fixture = makeFixture();
    const siteConfig = makeSiteConfig(2026);

    const { privateResult, publicResult } = compileArchiveDual({
      ...fixture,
      kinship: [],
      siteConfig,
      generatedAt: '2026-06-01T00:00:00.000Z',
    });

    expect(resolveEffectiveLivingSpy).toHaveBeenCalledTimes(fixture.people.length);
    expect(privateResult.privacyContext).toBeUndefined();
    expect(publicResult.privacyContext).toBeDefined();
    expect(publicResult.privacyContext?.livingIds).toEqual(
      new Set(['per_liv_namesake', 'per_liv_ascii', 'per_liv_unicode'])
    );
  });

  it('executes a single coalesced mayMatchPattern call per non-matching deceased-only event instead of four', () => {
    const people: RawPerson[] = [
      {
        id: 'per_dec',
        slug: 'clara-mercer',
        full_name: 'Clara Mercer',
        given_name: 'Clara',
        surname: 'Mercer',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct_ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        portrait_url: null,
      },
      {
        id: 'per_liv',
        slug: 'jordan-alder',
        full_name: 'Jordan Alder',
        given_name: 'Jordan',
        surname: 'Alder',
        alt_names: ['Jord'],
        sex: 'M',
        is_living: true,
        lineage_group: 'collateral',
        birth_edtf: '1995',
        death_edtf: '',
        portrait_url: null,
      },
    ];

    const deceasedEvents: ArchiveEvent[] = Array.from({ length: 5 }, (_, idx) => ({
      id: `evt_dec_${idx}`,
      title: `County tax assessment #${idx + 1}`,
      scope: 'personal',
      event_kind: 'point_event',
      category: 'property',
      edtf_date: `${1880 + idx}-05-01`,
      place_id: null,
      summary: `Clara Mercer paid annual county dues for parcel ${idx + 1}.`,
      participants: [{ person_id: 'per_dec', role: 'principal' }],
      sources: [],
      time_min: 1880 + idx,
      time_max: 1880 + idx,
      display_date: `${1880 + idx}`,
      year: 1880 + idx,
      place_ancestors: [],
    }));

    const ctx = buildCompiledPrivacyContext(people, 'public', { referenceYear: 2026 });
    mayMatchPatternSpy.mockClear();

    const filtered = applyPrivacyFilter(people, deceasedEvents, [], 'public', {
      referenceYear: 2026,
      privacyContext: ctx,
    });

    expect(filtered.reviewFlags).toEqual([]);
    expect(filtered.events).toHaveLength(5);
    // Exactly 1 coalesced prefilter check per deceased-only event (instead of 4).
    expect(mayMatchPatternSpy).toHaveBeenCalledTimes(5);
  });

  it('produces identical redacted outputs, reviewFlags, and LivingNameHit results across ASCII, non-ASCII, deceased namesake, and derived First Surname cases', () => {
    const fixture = makeFixture();
    const archiveEvents: ArchiveEvent[] = fixture.events.map((ev) => ({
      ...ev,
      time_min: 1900,
      time_max: 1900,
      display_date: ev.edtf_date,
      year: 1900,
      place_ancestors: [],
    }));

    const ctx = buildCompiledPrivacyContext(fixture.people, 'public', { referenceYear: 2026 });
    const withCtx = applyPrivacyFilter(fixture.people, archiveEvents, [], 'public', {
      referenceYear: 2026,
      sources: fixture.sources,
      privacyContext: ctx,
    });
    const standalone = applyPrivacyFilter(fixture.people, archiveEvents, [], 'public', {
      referenceYear: 2026,
      sources: fixture.sources,
    });

    expect(withCtx).toEqual(standalone);

    // Verify deceased namesake is preserved in unlinked event text while ASCII & Unicode living names are scrubbed.
    const mentionEvt = withCtx.events.find((e) => e.id === 'evt_mentions_living');
    expect(mentionEvt?.title).toBe('Estate note referencing Living and Living');
    expect(mentionEvt?.summary).toBe('Also references deceased namesake Arthur Henry Alder and Living.');
    expect(mentionEvt?.sources[0]?.citation_detail).toBe('Note copied by Living');
    // Review flags still catch all >=5-char living names including the namesake and Unicode names.
    expect(withCtx.reviewFlags).toEqual([
      "[evt_mentions_living] 'Estate note referencing Jordan Taylor Alder and Åsa Linnea Öström' mentions living person 'Jordan Taylor Alder' in event title.",
      "[evt_mentions_living] 'Estate note referencing Jordan Taylor Alder and Åsa Linnea Öström' mentions living person 'Åsa Linnea Öström' in event title.",
      "[evt_mentions_living] 'Estate note referencing Jordan Taylor Alder and Åsa Linnea Öström' mentions living person 'Arthur Henry Alder' in summary prose.",
      "[evt_mentions_living] 'Estate note referencing Jordan Taylor Alder and Åsa Linnea Öström' mentions living person 'Väinö Äyräpää' in summary prose.",
    ]);

    // Verify CompiledLivingNameMatcher parity including derived First Surname and maxYear bounds.
    const ctxMatcher = ctx.getLivingNameMatcher();
    const standaloneMatcher = compileLivingNameMatcherReal(
      fixture.people.filter((p) => ctx.livingIds.has(p.id)),
      fixture.people.filter((p) => !ctx.livingIds.has(p.id))
    );
    const scanTargets = [
      { location: 'historical', text: 'Jordan Alder in 1880 and Åsa Öström in 1880.', maxYear: 1880 },
      { location: 'modern', text: 'Jordan Alder and Åsa Öström and Arthur Alder in 2010.', maxYear: 2010 },
      { location: 'exact', text: 'Väinö Äyräpää and Jordan Taylor Alder.', maxYear: 1850 },
    ];
    expect(collectLivingNameHitsWithMatcher(ctxMatcher, scanTargets)).toEqual(
      collectLivingNameHitsWithMatcher(standaloneMatcher, scanTargets)
    );
    expect(collectLivingNameHitsWithMatcher(ctxMatcher, scanTargets)).toEqual([
      { location: 'modern', match: 'Jordan Alder' },
      { location: 'modern', match: 'Åsa Öström' },
      { location: 'exact', match: 'Väinö Äyräpää' },
      { location: 'exact', match: 'Jordan Taylor Alder' },
    ]);
  });

  it('does not cache privacy patterns globally across different referenceYear inputs', () => {
    const fixture = makeFixture();
    const res2026 = compileArchive({
      ...fixture,
      kinship: [],
      siteConfig: makeSiteConfig(2026),
      mode: 'public',
      referenceYear: 2026,
      generatedAt: '2026-06-01T00:00:00.000Z',
    });
    const res2150 = compileArchive({
      ...fixture,
      kinship: [],
      siteConfig: makeSiteConfig(2150),
      mode: 'public',
      referenceYear: 2150,
      generatedAt: '2150-06-01T00:00:00.000Z',
    });

    // At 2026, per_liv_ascii (born 1995, is_living: false) is effectively living; at 2150 (>101 years old) it is deceased.
    expect(res2026.privacyContext?.livingIds.has('per_liv_ascii')).toBe(true);
    expect(res2150.privacyContext?.livingIds.has('per_liv_ascii')).toBe(false);
    expect(res2026.privacyContext?.livingPattern).not.toBe(res2150.privacyContext?.livingPattern);
  });

  it('fails closed when a private CompiledPrivacyContext is passed to public applyPrivacyFilter', () => {
    const fixture = makeFixture();
    const archiveEvents: ArchiveEvent[] = fixture.events.map((ev) => ({
      ...ev,
      time_min: 1900,
      time_max: 1900,
      display_date: ev.edtf_date,
      year: 1900,
      place_ancestors: [],
    }));
    const privateCtx = buildCompiledPrivacyContext(fixture.people, 'private', { referenceYear: 2026 });

    expect(privateCtx.mode).toBe('private');
    expect(privateCtx.livingPattern).toBeNull();
    expect(() =>
      applyPrivacyFilter(fixture.people, archiveEvents, [], 'public', {
        referenceYear: 2026,
        privacyContext: privateCtx,
      })
    ).toThrow(RangeError);
  });

  it('fails closed when referenceYear or livingCutoffYears differs from the CompiledPrivacyContext', () => {
    const fixture = makeFixture();
    const ctx2026 = buildCompiledPrivacyContext(fixture.people, 'public', {
      referenceYear: 2026,
      privacy: { livingCutoffYears: 101 },
    });

    expect(ctx2026.referenceYear).toBe(2026);
    expect(ctx2026.livingCutoffYears).toBe(101);

    expect(() =>
      applyPrivacyFilter(fixture.people, [], [], 'public', {
        referenceYear: 2150,
        privacyContext: ctx2026,
      })
    ).toThrow(RangeError);

    expect(() =>
      applyPrivacyFilter(fixture.people, [], [], 'public', {
        referenceYear: 2026,
        privacy: { livingCutoffYears: 80 },
        privacyContext: ctx2026,
      })
    ).toThrow(RangeError);
  });

  it('preserves explicit is_living overrides with historical death_edtf, mixed couples, and defensive alt_names clones', () => {
    const couplePeople: RawPerson[] = [
      {
        id: 'per_dec_spouse',
        slug: 'clara-mercer',
        full_name: 'Clara Mercer',
        given_name: 'Clara',
        surname: 'Mercer',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct_ancestor',
        birth_edtf: '1930-04-01',
        death_edtf: '2010-08-12',
        portrait_url: null,
      },
      {
        id: 'per_override_living',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: ['Sid Jones'],
        sex: 'M',
        is_living: true,
        lineage_group: 'collateral',
        birth_edtf: '1920-01-01',
        death_edtf: '1999-05-05',
        portrait_url: null,
      },
    ];
    const mixedCoupleEvent: ArchiveEvent = {
      id: 'evt_couple_wedding',
      title: 'Marriage of Clara Mercer and Sidney Jones',
      scope: 'family',
      event_kind: 'point_event',
      category: 'marriage',
      edtf_date: '1955-06-15',
      place_id: 'plc_haven',
      summary: 'Clara Mercer married Sid Jones in Haven Town.',
      participants: [
        { person_id: 'per_dec_spouse', role: 'spouse' },
        { person_id: 'per_override_living', role: 'spouse' },
      ],
      sources: [],
      time_min: 1955,
      time_max: 1955,
      display_date: '1955-06-15',
      year: 1955,
      place_ancestors: [],
    };

    const ctx = buildCompiledPrivacyContext(couplePeople, 'public', { referenceYear: 2026 });
    expect(ctx.livingIds.has('per_override_living')).toBe(true);
    expect(ctx.livingIds.has('per_dec_spouse')).toBe(false);

    // Mutate input alt_names after context construction to verify defensive cloning.
    couplePeople[1]?.alt_names.push('Mutated Alias');
    expect(ctx.effectiveLivingPeople[0]?.alt_names).toEqual(['Sid Jones']);

    const withCtx = applyPrivacyFilter(couplePeople, [mixedCoupleEvent], [], 'public', {
      referenceYear: 2026,
      privacyContext: ctx,
    });
    const standalone = applyPrivacyFilter(couplePeople, [mixedCoupleEvent], [], 'public', {
      referenceYear: 2026,
    });

    expect(withCtx.people.find((p) => p.id === 'per_override_living')?.full_name).toBe('Living');
    expect(withCtx.events[0]?.title).toBe('Marriage of Clara Mercer and Living');
    expect(withCtx.events[0]?.summary).toBe(
      'Shared family milestone (details redacted for living participants).'
    );
    expect(withCtx.events[0]?.place_id).toBeNull();
    expect(withCtx).toEqual(standalone);
  });
});

describe('privateModeShowsBirthDate privacy option', () => {
  it('preserves full birth_edtf in private mode when privateModeShowsBirthDate is true while public mode still redacts it', () => {
    const livingPerson = {
      id: 'p_living_exact',
      slug: 'living-exact',
      full_name: 'Jordan Alder',
      given_name: 'Jordan',
      surname: 'Alder',
      alt_names: [],
      sex: 'M' as const,
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1988-04-12',
      death_edtf: '',
      portrait_url: '/media/jordan.jpg',
    };
    const priv = applyPrivacyFilter([livingPerson], [], [], 'private', {
      privacy: {
        privateModeShowsBirthYear: true,
        privateModeShowsBirthDate: true,
        stripLivingPortraits: false,
        livingCutoffYears: 101,
        referenceYear: 2026,
      },
      referenceYear: 2026,
    });
    expect(priv.people[0]?.birth_edtf).toBe('1988-04-12');
    expect(priv.people[0]?.portrait_url).toBe('/media/jordan.jpg');

    const pub = applyPrivacyFilter([livingPerson], [], [], 'public', {
      privacy: {
        privateModeShowsBirthYear: true,
        privateModeShowsBirthDate: true,
        stripLivingPortraits: false,
        livingCutoffYears: 101,
        referenceYear: 2026,
      },
      referenceYear: 2026,
    });
    expect(pub.people[0]?.full_name).toBe('Living');
    expect(pub.people[0]?.birth_edtf).toBe('');
    expect(pub.people[0]?.portrait_url).toBeNull();
  });

  it('matches Unicode /iu ASCII foldings (long s U+017F, Kelvin sign U+212A) without false negatives', () => {
    const people: RawPerson[] = [
      {
        id: 'per_dec_fold',
        slug: 'clara-mercer',
        full_name: 'Clara Mercer',
        given_name: 'Clara',
        surname: 'Mercer',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct_ancestor',
        birth_edtf: '1840',
        death_edtf: '1910',
        portrait_url: null,
      },
      {
        id: 'per_liv_fold',
        slug: 'sam-kate-alder',
        full_name: 'Sam Kate Alder',
        given_name: 'Sam Kate',
        surname: 'Alder',
        alt_names: ['Kate Alder'],
        sex: 'F',
        is_living: true,
        lineage_group: 'collateral',
        birth_edtf: '1998',
        death_edtf: '',
        portrait_url: null,
      },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_fold_1',
        title: 'Parish ledger',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1875',
        place_id: null,
        summary: 'Historical note.',
        participants: [{ person_id: 'per_dec_fold', role: 'principal' }],
        sources: [
          {
            source_id: 'src_1',
            confidence: 'high',
            citation_detail: 'Transcribed by \u017fam Kate Alder and \u212aate Alder',
          },
        ],
        time_min: 1875,
        time_max: 1875,
        display_date: '1875',
        year: 1875,
        place_ancestors: [],
      },
    ];
    const filtered = applyPrivacyFilter(people, events, [], 'public', { referenceYear: 2026 });
    expect(filtered.events[0]?.sources[0]?.citation_detail).toBe('Transcribed by Living and Living');
  });
});

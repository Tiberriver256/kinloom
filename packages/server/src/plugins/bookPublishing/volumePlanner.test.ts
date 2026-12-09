import type {
  ArchiveBundle,
  ArchiveEvent,
  KinloomSiteConfig,
  MediaItem,
  Narrative,
  Person,
  Place,
  SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { BOOK_TRIM_PRESETS } from './geometry.js';
import { BOOK_TRIM_PRESET_IDS } from './types.js';
import {
  buildChronologicalChapters,
  buildChronologicalSortYears,
  DEFAULT_UNPROBED_IMAGE_BYTES,
  doesPersonMatchLineageSection,
  estimateRenderableImageBytes,
  filterBundleForBookVolume,
  isLandscapeTrimPreset,
  LANDSCAPE_MAX_VOLUME_PAGES,
  LANDSCAPE_TARGET_VOLUME_PAGES,
  MAX_VOLUME_MEDIA_BYTES,
  PORTRAIT_MAX_VOLUME_PAGES,
  PORTRAIT_TARGET_VOLUME_PAGES,
  planArchivalBookVolumes,
  resolveVolumePageBudget,
} from './volumePlanner.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeTestPerson(idx: number, overrides: Partial<Person> = {}): Person {
  const birthYear = 1750 + idx * 8;
  return {
    id: `per_${idx}`,
    slug: `person-${idx}`,
    gedcom_xref: `@I${idx}@`,
    full_name: `Ancestor ${idx} Gillman`,
    given_name: `Ancestor ${idx}`,
    surname: 'Gillman',
    alt_names: [],
    sex: idx % 2 === 0 ? 'M' : 'F',
    is_living: false,
    lineage_group: 'gillman_main',
    branch: 'gillman',
    birth_edtf: `${birthYear}`,
    death_edtf: `${birthYear + 65}`,
    portrait_url: null,
    extensions: {},
    has_primary_source: true,
    birth_year: birthYear,
    death_year: birthYear + 65,
    event_count: 10,
    media_count: 4,
    primary_place_id: `plc_${idx % 5}`,
    ...overrides,
  };
}

function makeLargeBundle(personCount: number): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
} {
  const people: Person[] = Array.from({ length: personCount }, (_, i) => makeTestPerson(i + 1));
  const sources: SourceRecord[] = Array.from({ length: personCount * 6 }, (_, i) => ({
    id: `src_${i + 1}`,
    citation: `County Archives, Archival Record ${i + 1}, Liber ${(i % 12) + 1}, Folio ${i + 10}.`,
    author: 'County Clerk',
    publisher: null,
    source_type: 'census',
    repository: 'County Archives',
    url: null,
    has_primary_source: true,
  }));
  const places: Place[] = Array.from({ length: 5 }, (_, i) => ({
    id: `plc_${i}`,
    slug: `town-${i}-michigan`,
    name: `Town ${i}`,
    full_name: `Town ${i}, Michigan, United States`,
    place_type: 'town',
    lat: 42.9 + i * 0.1,
    lng: -85.6 - i * 0.1,
    parent_id: null,
    summary: `Historic settlement ${i} in western Michigan.`,
  }));
  const events: ArchiveEvent[] = people.map((p, idx) => ({
    id: `evt_${idx + 1}`,
    title: `Life record of ${p.full_name}`,
    scope: 'personal',
    event_kind: 'point_event',
    category: 'life_milestone',
    edtf_date: `${p.birth_year ?? 1800}`,
    alternate_dates: [],
    place_id: p.primary_place_id ?? `plc_${idx % 5}`,
    place_precision: 'city',
    summary: `Documented vital record for ${p.full_name}.`,
    severity_rank: 1,
    participants: [{ person_id: p.id, role: 'primary' }],
    sources: Array.from({ length: 6 }, (_, j) => ({
      source_id: `src_${idx * 6 + j + 1}`,
      confidence: 'high',
      citation_detail: `p. ${j + 1}`,
    })),
    has_primary_source: true,
    time_min: p.birth_year ?? 1800,
    time_max: p.birth_year ?? 1800,
    display_date: `${p.birth_year ?? 1800}`,
    year: p.birth_year ?? 1800,
    place_ancestors: [],
  }));
  const narratives: Narrative[] = people.map((p, idx) => ({
    id: `nar_${idx + 1}`,
    slug: `bio-${idx + 1}`,
    kind: 'biography',
    subject_person_id: p.id,
    title: `Biography of ${p.full_name}`,
    summary: `Summary for ${p.full_name}`,
    body_md: `Detailed archival biography for ${p.full_name}. `.repeat(180),
    date_edtf: `${p.birth_year ?? 1800}`,
    person_ids: [p.id],
    place_ids: [p.primary_place_id ?? `plc_${idx % 5}`],
    event_ids: [`evt_${idx + 1}`],
    source_ids: [`src_${idx * 6 + 1}`],
    updated_at: '2026-01-01T00:00:00Z',
    has_primary_source: true,
    extensions: {},
  }));

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        places: places.length,
        events: events.length,
        residence_spans: 0,
        sources: sources.length,
        media: 0,
        narratives: narratives.length,
      },
    },
    people,
    places,
    place_ancestors: {},
    residence_spans: [],
    events,
    sources,
    media: [],
    kinship: [],
    narratives,
  };

  const siteConfig: KinloomSiteConfig = {
    schemaVersion: 1,
    site: {
      title: 'Gillman Family Archive',
      familyName: 'Gillman',
      gedcomSourceName: 'GILLMAN_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    branches: [
      {
        id: 'gillman',
        label: 'Gillman Line',
        surnames: ['Gillman'],
        lineageGroups: ['gillman_main'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [
      {
        id: 'gillman_main',
        title: 'Gillman Line & Descendants',
        lineageGroups: ['gillman_main'],
        branchId: 'gillman',
      },
    ],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: {
      centerLat: 42.9,
      centerLng: -85.6,
      zoom: 7,
      minSpanDeg: 1.2,
    },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };

  return { bundle, siteConfig };
}

describe('planArchivalBookVolumes & chronological oldest-to-youngest splitting', () => {
  it('returns a single-volume plan for compact archives under the page cap', () => {
    const { bundle, siteConfig } = makeLargeBundle(8);
    const plan = planArchivalBookVolumes({ bundle, siteConfig });

    expect(plan.isMultiVolume).toBe(false);
    expect(plan.totalVolumes).toBe(1);
    expect(plan.totalPeopleCount).toBe(8);
    expect(plan.volumes).toHaveLength(1);
    expect(plan.volumes[0]?.title).toBe('Complete Edition');
    expect(plan.volumes[0]?.personIds).toHaveLength(8);
  });

  it('uses distinct page budgets for Portrait (360/420p) vs Landscape (280/330p) trims', () => {
    const portraitBudget = resolveVolumePageBudget({ trimPreset: 'quarto-8.5x11' });
    const landscapeBudget = resolveVolumePageBudget({ trimPreset: 'us-letter-landscape' });

    expect(portraitBudget.maxVolumePages).toBe(PORTRAIT_MAX_VOLUME_PAGES);
    expect(landscapeBudget.maxVolumePages).toBe(LANDSCAPE_MAX_VOLUME_PAGES);

    const { bundle, siteConfig } = makeLargeBundle(95);
    const portraitPlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { trimPreset: 'quarto-8.5x11' },
    });
    const landscapePlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { trimPreset: 'us-letter-landscape' },
    });

    expect(portraitPlan.isMultiVolume).toBe(true);
    expect(landscapePlan.totalVolumes).toBeGreaterThanOrEqual(portraitPlan.totalVolumes);
    const allPlannedIds = portraitPlan.volumes.flatMap((v) => v.personIds);
    expect(allPlannedIds).toHaveLength(95);
    expect(new Set(allPlannedIds).size).toBe(95);
  });

  it('partitions all 6 BOOK_TRIM_PRESET_IDS by physical aspect ratio into Landscape (280/330p) vs Portrait (360/420p) budgets', () => {
    let landscapeCount = 0;
    let portraitCount = 0;

    for (const id of BOOK_TRIM_PRESET_IDS) {
      const spec = BOOK_TRIM_PRESETS[id];
      const expectedLandscape = spec.trimWidthIn > spec.trimHeightIn;
      expect(isLandscapeTrimPreset(id)).toBe(expectedLandscape);

      const budget = resolveVolumePageBudget({ trimPreset: id });
      if (expectedLandscape) {
        landscapeCount += 1;
        expect(budget).toEqual({
          targetVolumePages: LANDSCAPE_TARGET_VOLUME_PAGES,
          maxVolumePages: LANDSCAPE_MAX_VOLUME_PAGES,
        });
        expect(budget.targetVolumePages).toBe(280);
        expect(budget.maxVolumePages).toBe(330);
      } else {
        portraitCount += 1;
        expect(budget).toEqual({
          targetVolumePages: PORTRAIT_TARGET_VOLUME_PAGES,
          maxVolumePages: PORTRAIT_MAX_VOLUME_PAGES,
        });
        expect(budget.targetVolumePages).toBe(360);
        expect(budget.maxVolumePages).toBe(420);
      }
    }

    expect(landscapeCount).toBe(4);
    expect(portraitCount).toBe(2);
  });

  it('enforces trim-area monotonicity, lossless chronological partitioning, and hard even page caps across all 6 trims', () => {
    const { bundle, siteConfig } = makeLargeBundle(95);
    const birthYearById = new Map(bundle.people.map((p) => [p.id, p.birth_year ?? 0]));
    const plansByTrim = Object.fromEntries(
      BOOK_TRIM_PRESET_IDS.map((trimPreset) => [
        trimPreset,
        planArchivalBookVolumes({
          bundle,
          siteConfig,
          options: { trimPreset },
        }),
      ])
    ) as Record<(typeof BOOK_TRIM_PRESET_IDS)[number], ReturnType<typeof planArchivalBookVolumes>>;

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const plan = plansByTrim[trimPreset];
      expect(plan.isMultiVolume).toBe(true);
      expect(plan.volumes.length).toBe(plan.totalVolumes);
      expect(
        plan.volumes.every(
          (v) =>
            v.estimatedPages <= plan.maxVolumePages && v.estimatedPages % 2 === 0 && v.estimatedPages >= 24
        )
      ).toBe(true);

      const partitionedIds = plan.volumes.flatMap((v) => v.personIds);
      expect(partitionedIds).toHaveLength(bundle.people.length);
      expect(new Set(partitionedIds).size).toBe(bundle.people.length);
      for (let i = 1; i < partitionedIds.length; i += 1) {
        const prevYear = birthYearById.get(partitionedIds[i - 1] ?? '') ?? 0;
        const curYear = birthYearById.get(partitionedIds[i] ?? '') ?? 0;
        expect(curYear).toBeGreaterThanOrEqual(prevYear);
      }
    }

    const trade6x9 = plansByTrim['trade-6x9'];
    const quarto = plansByTrim['quarto-8.5x11'];
    const small9x7 = plansByTrim['small-9x7-landscape'];
    const letterLandscape = plansByTrim['us-letter-landscape'];

    expect(trade6x9.totalEstimatedPages).toBeGreaterThan(quarto.totalEstimatedPages * 1.45);
    expect(trade6x9.totalVolumes).toBeGreaterThan(quarto.totalVolumes);
    expect(small9x7.totalEstimatedPages).toBeGreaterThan(letterLandscape.totalEstimatedPages * 1.35);
    expect(small9x7.totalVolumes).toBeGreaterThan(letterLandscape.totalVolumes);
  });

  it('retains singular person_id portraits, plural person_ids photos, event_id place photos, and inline [^src_id|med_id] proof citations matching volume counts', () => {
    const { bundle: baseBundle, siteConfig } = makeLargeBundle(72);

    const extraSources: SourceRecord[] = [
      {
        id: 'src_singular_portrait',
        citation: 'Gillman Family Daguerreotype Case Collection, Item 1 (c. 1842).',
        author: null,
        publisher: null,
        source_type: 'photograph',
        repository: 'Gillman Family Collection',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_plural_family',
        citation: 'Gillman Homestead Porch Album, Plate 4 (1858).',
        author: null,
        publisher: null,
        source_type: 'photograph',
        repository: 'Gillman Family Collection',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_event_place_photo',
        citation: 'Michigan Pioneer Photographic Survey, Town 1 Millpond View (1865).',
        author: null,
        publisher: null,
        source_type: 'photograph',
        repository: 'State Archives of Michigan',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_inline_pipe_deed',
        citation: 'Kent County Register of Deeds, Warranty Deed Liber A, Folio 42 (1794).',
        author: 'Register of Deeds',
        publisher: null,
        source_type: 'land_deed',
        repository: 'Kent County Registry',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_inline_plain_note',
        citation: 'Township Assessment Roll, Entry 19, Original Manuscript Tax List (1796).',
        author: 'Township Assessor',
        publisher: null,
        source_type: 'tax_roll',
        repository: 'County Archives',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_tail_portrait',
        citation: 'Twentieth-Century Portrait Studio Negatives, Frame 72 (1998).',
        author: null,
        publisher: null,
        source_type: 'photograph',
        repository: 'Gillman Family Collection',
        url: null,
        has_primary_source: true,
      },
    ];

    const media: MediaItem[] = [
      {
        id: 'med_singular_portrait',
        kind: 'portrait',
        person_id: 'per_1',
        source_id: 'src_singular_portrait',
        file: TINY_PNG_DATA_URI,
        caption: 'Daguerreotype portrait of Ancestor 1 Gillman',
      },
      {
        id: 'med_plural_family',
        kind: 'family_photo',
        person_ids: ['per_1', 'per_2'],
        source_id: 'src_plural_family',
        file: TINY_PNG_DATA_URI,
        caption: 'Ancestor 1 and Ancestor 2 Gillman family group',
      },
      {
        id: 'med_event_place',
        kind: 'milestone',
        event_id: 'evt_1',
        source_id: 'src_event_place_photo',
        file: TINY_PNG_DATA_URI,
        caption: 'Historic gristmill site in Town 1, Michigan',
      },
      {
        id: 'med_inline_pipe_scan',
        kind: 'record_scan',
        source_id: 'src_inline_pipe_deed',
        file: TINY_PNG_DATA_URI,
        caption: 'Liber A Folio 42 manuscript warranty deed facsimile',
      },
      {
        id: 'med_tail_portrait',
        kind: 'portrait',
        person_id: 'per_72',
        source_id: 'src_tail_portrait',
        file: TINY_PNG_DATA_URI,
        caption: 'Studio portrait of Ancestor 72 Gillman',
      },
    ];

    const updatedNarratives = (baseBundle.narratives ?? []).map((nar) =>
      nar.id === 'nar_1'
        ? {
            ...nar,
            body_md: `${nar.body_md}\n\nConveyed eighty acres by warranty deed recorded in Liber A, Folio 42.[^src_inline_pipe_deed|med_inline_pipe_scan] Confirmed on the township assessment ledger two years later.[^src_inline_plain_note]`,
          }
        : nar
    );

    const enrichedBundle: ArchiveBundle = {
      ...baseBundle,
      sources: [...baseBundle.sources, ...extraSources],
      media,
      narratives: updatedNarratives,
      meta: {
        ...baseBundle.meta,
        counts: {
          ...baseBundle.meta.counts,
          sources: baseBundle.sources.length + extraSources.length,
          media: media.length,
        },
      },
    };

    const plan = planArchivalBookVolumes({
      bundle: enrichedBundle,
      siteConfig,
      options: { trimPreset: 'us-letter-landscape' },
    });
    expect(plan.isMultiVolume).toBe(true);
    expect(plan.volumes.length).toBeGreaterThanOrEqual(2);

    const vol1 = plan.volumes[0]!;
    expect(vol1.personIds).toContain('per_1');
    expect(vol1.personIds).toContain('per_2');
    expect(vol1.personIds).not.toContain('per_72');

    const vol1Slice = filterBundleForBookVolume(enrichedBundle, vol1.personIds);
    const vol1MediaIds = (vol1Slice.media ?? []).map((m) => m.id);
    const vol1SourceIds = vol1Slice.sources.map((s) => s.id);

    expect(vol1MediaIds).toContain('med_singular_portrait');
    expect(vol1MediaIds).toContain('med_plural_family');
    expect(vol1MediaIds).toContain('med_event_place');
    expect(vol1MediaIds).toContain('med_inline_pipe_scan');
    expect(vol1MediaIds).not.toContain('med_tail_portrait');

    expect(vol1SourceIds).toContain('src_singular_portrait');
    expect(vol1SourceIds).toContain('src_plural_family');
    expect(vol1SourceIds).toContain('src_event_place_photo');
    expect(vol1SourceIds).toContain('src_inline_pipe_deed');
    expect(vol1SourceIds).toContain('src_inline_plain_note');
    expect(vol1SourceIds).not.toContain('src_tail_portrait');

    for (const vol of plan.volumes) {
      const sliced = filterBundleForBookVolume(enrichedBundle, vol.personIds);
      expect(sliced.sources.length).toBe(vol.citedSourcesCount);
      expect((sliced.media ?? []).length).toBe(vol.mediaCount);
    }
  });

  it('orders multi-volume sets strictly from oldest to youngest regardless of config section order and keeps undated spouses with their spouse era', () => {
    const sections: KinloomSiteConfig['lineageSections'] = [
      {
        id: 'descendants',
        title: 'Stout Descendants (MO -> TX -> CA)',
        branchId: 'stout_fuller',
        lineageGroups: ['pivot_ancestor', 'descendant'],
      },
      {
        id: 'ancestor',
        title: 'Colonial Ancestors (England -> NJ -> WV)',
        branchId: 'stout_fuller',
        lineageGroups: ['ancestor'],
      },
    ];

    const john1584 = makeTestPerson(1, {
      id: 'per_john_1584',
      full_name: 'John Stout',
      branch: 'stout_fuller',
      lineage_group: 'ancestor',
      birth_edtf: '1584',
      birth_year: 1584,
    });
    const undated1584Wife = makeTestPerson(2, {
      id: 'per_elizabeth_bee',
      full_name: 'Elizabeth Bee',
      branch: 'stout_fuller',
      lineage_group: 'descendant_spouse',
      birth_edtf: '',
      birth_year: null,
    });
    const richard1615 = makeTestPerson(3, {
      id: 'per_richard_1615',
      full_name: 'Richard Stout',
      branch: 'stout_fuller',
      lineage_group: 'ancestor',
      birth_edtf: '1615',
      birth_year: 1615,
    });
    const johnCalhoun1856 = makeTestPerson(4, {
      id: 'per_jcs_1856',
      full_name: 'John Calhoun Stout',
      branch: 'stout_fuller',
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1856',
      birth_year: 1856,
    });
    const claiborne1895 = makeTestPerson(5, {
      id: 'per_cps_1895',
      full_name: 'Claiborne Philip Stout',
      branch: 'stout_fuller',
      lineage_group: 'descendant',
      birth_edtf: '1895',
      birth_year: 1895,
    });

    expect(doesPersonMatchLineageSection(john1584, sections[0]!, sections)).toBe(false);
    expect(doesPersonMatchLineageSection(john1584, sections[1]!, sections)).toBe(true);

    const { bundle, siteConfig: baseConfig } = makeLargeBundle(5);
    // Deliberately put modern descendants FIRST in bundle.people to prove oldest-to-youngest sorting
    const stoutBundle: ArchiveBundle = {
      ...bundle,
      people: [claiborne1895, johnCalhoun1856, undated1584Wife, richard1615, john1584],
      kinship: [{ from: 'per_john_1584', to: 'per_elizabeth_bee', relation: 'spouse' }],
    };
    const stoutConfig: KinloomSiteConfig = {
      ...baseConfig,
      site: {
        ...baseConfig.site,
        title: 'Stout Family Archive',
        familyName: 'Stout',
      },
      branches: [
        {
          id: 'stout_fuller',
          label: 'Stout Line',
          surnames: ['Stout'],
          lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
          supportsDirectMode: true,
        },
      ],
      lineageSections: sections,
    };

    const plan = planArchivalBookVolumes({
      bundle: stoutBundle,
      siteConfig: stoutConfig,
      targetVolumePages: 20,
      maxVolumePages: 22,
    });

    expect(plan.volumes.length).toBeGreaterThanOrEqual(2);
    // Volume I must begin with 1584 John Stout and his undated 16th-century wife Elizabeth Bee (NOT 1856/1895 descendants!)
    expect(plan.volumes[0]?.personIds).toContain('per_john_1584');
    expect(plan.volumes[0]?.personIds).toContain('per_elizabeth_bee');
    expect(plan.volumes[plan.volumes.length - 1]?.personIds).toContain('per_cps_1895');

    const chapters = buildChronologicalChapters(stoutBundle.people, stoutBundle.kinship, stoutBundle.events);
    expect(chapters[0]?.people[0]?.id).toBe('per_john_1584');
    expect(chapters[chapters.length - 1]?.people.at(-1)?.id).toBe('per_cps_1895');
  });

  it('scopes events, narratives, sources, and places strictly to the selected volume people', () => {
    const { bundle } = makeLargeBundle(12);
    const slice = filterBundleForBookVolume(bundle, ['per_1', 'per_2']);

    expect(slice.people.map((p) => p.id)).toEqual(['per_1', 'per_2']);
    expect(slice.events.map((e) => e.id)).toEqual(['evt_1', 'evt_2']);
    expect((slice.narratives ?? []).map((n) => n.id)).toEqual(['nar_1', 'nar_2']);
    expect(slice.sources).toHaveLength(12);
    expect(slice.places.length).toBeLessThanOrEqual(2);
  });

  it('excludes living bridge parents from public volume rosters while preserving full cross-volume ancestralContext kinship', () => {
    const { bundle: baseBundle, siteConfig } = makeLargeBundle(76);
    const historicalPeople = baseBundle.people.map((person, idx) => {
      const birthYear = 1750 + idx * 2;
      const deathYear = birthYear + 65;
      return {
        ...person,
        birth_edtf: `${birthYear}`,
        birth_year: birthYear,
        death_edtf: `${deathYear}`,
        death_year: deathYear,
      };
    });
    const livingBridgeParent = makeTestPerson(901, {
      id: 'per_living_bridge_parent',
      slug: 'living-bridge-parent',
      full_name: 'Victor ConfidentialBridge',
      given_name: 'Victor',
      surname: 'ConfidentialBridge',
      is_living: true,
      birth_edtf: '1950-05-19',
      birth_year: 1950,
      death_edtf: '',
      death_year: null,
    });
    const modernDeceasedChild = makeTestPerson(902, {
      id: 'per_modern_deceased_child',
      slug: 'modern-deceased-child',
      full_name: 'Lucas ModernDescendant',
      given_name: 'Lucas',
      surname: 'ModernDescendant',
      is_living: false,
      birth_edtf: '1978-04-10',
      birth_year: 1978,
      death_edtf: '2021-11-03',
      death_year: 2021,
    });

    const bridgeKinship = [
      { from: 'per_1', to: 'per_2', relation: 'spouse' as const },
      { from: 'per_1', to: 'per_living_bridge_parent', relation: 'parent' as const },
      { from: 'per_2', to: 'per_living_bridge_parent', relation: 'parent' as const },
      { from: 'per_living_bridge_parent', to: 'per_modern_deceased_child', relation: 'parent' as const },
    ];

    const multiGenBundle: ArchiveBundle = {
      ...baseBundle,
      people: [...historicalPeople, livingBridgeParent, modernDeceasedChild],
      kinship: bridgeKinship,
      meta: {
        ...baseBundle.meta,
        counts: {
          ...baseBundle.meta.counts,
          people: historicalPeople.length + 2,
          living_redacted: 1,
        },
      },
    };

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const publicPlan = planArchivalBookVolumes({
        bundle: multiGenBundle,
        siteConfig,
        options: { trimPreset, edition: 'public' },
      });
      expect(publicPlan.isMultiVolume).toBe(true);

      const allPublicPlannedIds = publicPlan.volumes.flatMap((v) => v.personIds);
      expect(allPublicPlannedIds).not.toContain('per_living_bridge_parent');
      expect(publicPlan.volumes[0]?.personIds).toContain('per_1');
      expect(publicPlan.volumes[0]?.personIds).toContain('per_2');

      const finalVol = publicPlan.volumes[publicPlan.volumes.length - 1]!;
      expect(finalVol.volumeNumber).toBeGreaterThanOrEqual(2);
      expect(finalVol.personIds).toContain('per_modern_deceased_child');
      expect(finalVol.personIds).not.toContain('per_1');

      const finalSlice = filterBundleForBookVolume(multiGenBundle, finalVol.personIds);
      expect(finalSlice.people.some((p) => p.id === 'per_living_bridge_parent')).toBe(false);
      expect(finalSlice.ancestralContext?.people.length).toBe(multiGenBundle.people.length);
      expect(finalSlice.ancestralContext?.kinship).toEqual(bridgeKinship);

      // Re-slicing an already volume-scoped bundle preserves the full root ancestralContext losslessly
      const resliced = filterBundleForBookVolume(finalSlice, ['per_modern_deceased_child']);
      expect(resliced.ancestralContext).toEqual(finalSlice.ancestralContext);
    }
  });

  it('covers lineage matching, chronological sort fallback tiers, chapter merging, and volume planner edge cases', () => {
    const sections: KinloomSiteConfig['lineageSections'] = [
      { id: 'sec-north', title: 'North', branchId: 'north', lineageGroups: ['paternal'] },
      { id: 'sec-south', title: 'South', branchId: 'south', lineageGroups: ['paternal'] },
      { id: 'sec-branch-only', title: 'West', branchId: 'west', lineageGroups: [] },
    ];
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'paternal', branch: 'north' }, sections[0]!, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'paternal', branch: 'south' }, sections[0]!, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'maternal', branch: 'north' }, sections[0]!, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'other', branch: 'west' }, sections[2]!, sections)
    ).toBe(true);

    // Chronological sort year fallbacks: direct birth_edtf, spouse, parent+28, child-28, earliest event, death-55, undated 9999
    const pDirect = makeTestPerson(1, {
      id: 'per_direct',
      birth_year: null,
      birth_edtf: '1800-02-01',
      death_year: 1870,
      death_edtf: '1870',
    });
    const pSpouse = makeTestPerson(2, {
      id: 'per_spouse',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const pChild = makeTestPerson(3, {
      id: 'per_child',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const pParentFromChild = makeTestPerson(4, {
      id: 'per_parent_from_child',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const pKnownChild = makeTestPerson(5, {
      id: 'per_known_child',
      birth_year: 1860,
      birth_edtf: '1860',
    });
    const pEventOnly = makeTestPerson(6, {
      id: 'per_event_only',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const pDeathOnly = makeTestPerson(7, {
      id: 'per_death_only',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '1905-06-15',
    });
    const pUndated = makeTestPerson(8, {
      id: 'per_undated',
      birth_year: null,
      birth_edtf: 'unknown',
      death_year: null,
      death_edtf: '',
    });
    const sortYears = buildChronologicalSortYears(
      [pDirect, pSpouse, pChild, pParentFromChild, pKnownChild, pEventOnly, pDeathOnly, pUndated],
      [
        { from: 'per_direct', to: 'per_spouse', relation: 'spouse' },
        { from: 'per_direct', to: 'per_child', relation: 'parent' },
        { from: 'per_parent_from_child', to: 'per_known_child', relation: 'parent' },
      ],
      [
        {
          id: 'evt_dated',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'residence',
          title: 'Residence',
          summary: 'Lived in county.',
          edtf_date: '1845-01-01',
          display_date: '1845',
          year: null,
          place_id: null,
          time_min: null,
          time_max: null,
          participants: [{ person_id: 'per_event_only', role: 'principal' }],
          sources: [],
        },
        {
          id: 'evt_undated',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'custom',
          title: 'Undated',
          summary: 'Undated note.',
          edtf_date: '',
          display_date: '',
          year: null,
          place_id: null,
          time_min: null,
          time_max: null,
          participants: [{ person_id: 'per_undated', role: 'principal' }],
          sources: [],
        },
      ]
    );
    expect(sortYears.get('per_direct')).toBe(1800);
    expect(sortYears.get('per_spouse')).toBe(1800);
    expect(sortYears.get('per_child')).toBe(1828);
    expect(sortYears.get('per_parent_from_child')).toBe(1832);
    expect(sortYears.get('per_event_only')).toBe(1845);
    expect(sortYears.get('per_death_only')).toBe(1850);
    expect(sortYears.get('per_undated')).toBe(9999);

    // Chapter bucketing: empty, tiny head/tail merging, undated cohort
    expect(buildChronologicalChapters([], [], [])).toEqual([]);
    const chapterPeople: Person[] = [
      makeTestPerson(10, { id: 'per_c1', birth_year: 1790, birth_edtf: '1790' }),
      makeTestPerson(11, { id: 'per_c2', birth_year: 1820, birth_edtf: '1820' }),
      makeTestPerson(12, { id: 'per_c3', birth_year: 1830, birth_edtf: '1830' }),
      makeTestPerson(13, { id: 'per_c4', birth_year: 1840, birth_edtf: '1840' }),
      makeTestPerson(14, { id: 'per_c5', birth_year: 1910, birth_edtf: '1910' }),
      makeTestPerson(15, { id: 'per_c6', birth_year: 1920, birth_edtf: '1920' }),
      makeTestPerson(16, { id: 'per_c7', birth_year: 1930, birth_edtf: '1930' }),
      makeTestPerson(17, {
        id: 'per_u1',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      makeTestPerson(18, {
        id: 'per_u2',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      makeTestPerson(19, {
        id: 'per_u3',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
    ];
    const chapters = buildChronologicalChapters(chapterPeople, [], []);
    expect(chapters.some((c) => c.title.includes('Additional Documented Relatives'))).toBe(true);

    // Volume planner: empty bundle, branchId filter, and heavy/light asymmetric smoothing with spouse straddling
    const { bundle: emptyBase, siteConfig } = makeLargeBundle(4);
    const emptyPlan = planArchivalBookVolumes({
      bundle: { ...emptyBase, people: [], events: [], narratives: [], sources: [], media: [] },
      siteConfig,
    });
    expect(emptyPlan.totalVolumes).toBe(1);
    expect(emptyPlan.totalPeopleCount).toBe(0);

    const branchFilteredPlan = planArchivalBookVolumes({
      bundle: emptyBase,
      siteConfig,
      options: {
        branchId: emptyBase.people[0]?.branch ?? emptyBase.people[0]?.lineage_group,
        edition: 'private',
        includeLiving: true,
      },
    });
    expect(branchFilteredPlan.totalPeopleCount).toBeGreaterThan(0);

    const { bundle: asymBase, siteConfig: asymConfig } = makeLargeBundle(90);
    const asymNarratives = (asymBase.narratives ?? []).map((n, i) => ({
      ...n,
      body_md:
        i < 25
          ? `## Long Chapter ${i}\n\n${'Detailed archival biography prose with inline citations [@src_1]. '.repeat(120)}`
          : '',
    }));
    const asymKinship = [
      ...asymBase.kinship,
      ...Array.from({ length: 44 }, (_, idx) => ({
        from: `per_${idx * 2 + 1}`,
        to: `per_${idx * 2 + 2}`,
        relation: 'spouse' as const,
      })),
    ];
    const asymPlan = planArchivalBookVolumes({
      bundle: { ...asymBase, narratives: asymNarratives, kinship: asymKinship },
      siteConfig: asymConfig,
      options: { trimPreset: BOOK_TRIM_PRESET_IDS[0]!, edition: 'public' },
    });
    expect(asymPlan.totalVolumes).toBeGreaterThanOrEqual(2);
  });

  it('splits photo-heavy archives exceeding MAX_VOLUME_MEDIA_BYTES into balanced Worker-safe volumes even when total pages fit under PORTRAIT_MAX_VOLUME_PAGES', () => {
    expect(estimateRenderableImageBytes(null)).toBe(0);
    expect(estimateRenderableImageBytes('media/audio.mp3')).toBe(0);
    expect(estimateRenderableImageBytes(TINY_PNG_DATA_URI)).toBeLessThan(200);
    expect(estimateRenderableImageBytes('/media/unprobed-portrait.jpg')).toBe(DEFAULT_UNPROBED_IMAGE_BYTES);
    expect(
      estimateRenderableImageBytes('/media/probed-scan.png', { 'media/probed-scan.png': 4_200_000 })
    ).toBe(4_200_000);
    expect(
      estimateRenderableImageBytes('media/probed-direct.jpg', { 'media/probed-direct.jpg': 3_100_000 })
    ).toBe(3_100_000);

    // Simulate a 62-person archive (~330 pages total <= 420 Portrait cap) where 19th/20th-century descendants
    // carry 38 high-resolution R2 scans totaling ~125.4 MiB (mirroring the Gillman production Worker profile).
    const { bundle: baseBundle, siteConfig } = makeLargeBundle(62);
    const mediaBytesByFile: Record<string, number> = {};
    const photoMedia: MediaItem[] = [];
    for (let i = 0; i < 38; i += 1) {
      const personIdx = 25 + (i % 37);
      const fileKey = `media/highres-scan-${i + 1}.jpg`;
      mediaBytesByFile[`/${fileKey}`] = 3_300_000;
      photoMedia.push({
        id: `med_hi_${i + 1}`,
        kind: i % 3 === 0 ? 'record_scan' : 'family_photo',
        person_id: `per_${personIdx}`,
        source_id: `src_${personIdx}`,
        file: `/${fileKey}`,
        caption: `High-resolution archival plate ${i + 1}`,
      });
    }

    const photoHeavyBundle: ArchiveBundle = {
      ...baseBundle,
      media: photoMedia,
    };

    const portraitPlan = planArchivalBookVolumes({
      bundle: photoHeavyBundle,
      siteConfig,
      mediaBytesByFile,
      options: { trimPreset: 'quarto-8.5x11' },
    });

    expect(portraitPlan.isMultiVolume).toBe(true);
    expect(portraitPlan.totalVolumes).toBeGreaterThanOrEqual(3);
    expect(portraitPlan.volumes.flatMap((v) => v.personIds)).toHaveLength(62);

    for (const vol of portraitPlan.volumes) {
      expect(vol.estimatedPages).toBeLessThanOrEqual(PORTRAIT_MAX_VOLUME_PAGES);
      expect(vol.estimatedPages % 2).toBe(0);
      const sliced = filterBundleForBookVolume(photoHeavyBundle, vol.personIds);
      const sliceFiles = new Set((sliced.media ?? []).map((m) => m.file));
      let sliceMediaBytes = 0;
      for (const f of sliceFiles) {
        sliceMediaBytes += estimateRenderableImageBytes(f, mediaBytesByFile);
      }
      expect(sliceMediaBytes).toBeLessThanOrEqual(MAX_VOLUME_MEDIA_BYTES);
    }
  });
});

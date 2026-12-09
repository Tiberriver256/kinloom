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
  sortPeopleOldestToYoungest,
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

  it('covers doesPersonMatchLineageSection, buildChronologicalSortYears inference tiers, and sortPeopleOldestToYoungest tie-breakers', () => {
    const sections: KinloomSiteConfig['lineageSections'] = [
      { id: 'sec-a', title: 'Branch A', subtitle: '', branchId: 'branch-a', lineageGroups: ['Shared'] },
      { id: 'sec-b', title: 'Branch B', subtitle: '', branchId: 'branch-b', lineageGroups: ['Shared'] },
      { id: 'sec-branch-only', title: 'Branch C', subtitle: '', branchId: 'branch-c', lineageGroups: [] },
    ];
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'Other', branch: 'branch-a' }, sections[0]!, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'Shared', branch: 'branch-b' }, sections[0]!, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'Shared', branch: 'branch-a' }, sections[0]!, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: '', branch: 'branch-c' }, sections[2]!, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: '', branch: 'branch-a' }, sections[2]!, sections)
    ).toBe(false);

    // Inference tiers: direct birth_year, direct birth_edtf, spouse, parent+28, child-28, event year, death-55, undated 9999
    const pDirect = makeTestPerson(1, {
      id: 'p_direct',
      full_name: 'Alpha Alder',
      birth_year: 1800,
      birth_edtf: '1800-03-01',
    });
    const pEdtf = makeTestPerson(2, {
      id: 'p_edtf',
      full_name: 'Beta Alder',
      birth_year: null,
      birth_edtf: 'circa 1800',
    });
    const pSpouse = makeTestPerson(3, {
      id: 'p_spouse',
      full_name: 'Gamma Alder',
      birth_year: null,
      birth_edtf: '',
    });
    const pChildOfDirect = makeTestPerson(4, {
      id: 'p_child',
      full_name: 'Delta Alder',
      birth_year: null,
      birth_edtf: '',
    });
    const pParentOfYoung = makeTestPerson(5, {
      id: 'p_parent',
      full_name: 'Epsilon Alder',
      birth_year: null,
      birth_edtf: '',
    });
    const pYoung = makeTestPerson(6, {
      id: 'p_young',
      full_name: 'Zeta Alder',
      birth_year: 1860,
      birth_edtf: '1860',
    });
    const pEventOnly = makeTestPerson(7, {
      id: 'p_event',
      full_name: 'Eta Alder',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const pDeathYear = makeTestPerson(8, {
      id: 'p_death_num',
      full_name: 'Theta Alder',
      birth_year: null,
      birth_edtf: '',
      death_year: 1900,
      death_edtf: '',
    });
    const pDeathEdtf = makeTestPerson(9, {
      id: 'p_death_edtf',
      full_name: 'Iota Alder',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '1910-05',
    });
    const pUndated1 = makeTestPerson(10, {
      id: 'p_undated_b',
      full_name: 'Kappa Alder',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const pUndated2 = makeTestPerson(11, {
      id: 'p_undated_a',
      full_name: 'Kappa Alder',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });

    const kinship: ArchiveBundle['kinship'] = [
      { from: 'p_direct', to: 'p_spouse', relation: 'spouse' },
      { from: 'p_direct', to: 'p_child', relation: 'parent' },
      { from: 'p_parent', to: 'p_young', relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_undated',
        slug: 'evt-undated',
        title: 'Undated note',
        event_type: 'other',
        edtf_date: 'unknown',
        year: null,
        participants: [{ person_id: 'p_event', role: 'subject' }],
      } as unknown as ArchiveEvent,
      {
        id: 'evt_dated',
        slug: 'evt-dated',
        title: 'Residence 1842',
        event_type: 'residence',
        edtf_date: '1842-07',
        year: null,
        participants: [{ person_id: 'p_event', role: 'subject' }],
      } as unknown as ArchiveEvent,
    ];

    const years = buildChronologicalSortYears(
      [
        pDirect,
        pEdtf,
        pSpouse,
        pChildOfDirect,
        pParentOfYoung,
        pYoung,
        pEventOnly,
        pDeathYear,
        pDeathEdtf,
        pUndated1,
        pUndated2,
      ],
      kinship,
      events
    );
    expect(years.get('p_direct')).toBe(1800);
    expect(years.get('p_edtf')).toBe(1800);
    expect(years.get('p_spouse')).toBe(1800);
    expect(years.get('p_child')).toBe(1828);
    expect(years.get('p_parent')).toBe(1832);
    expect(years.get('p_event')).toBe(1842);
    expect(years.get('p_death_num')).toBe(1845);
    expect(years.get('p_death_edtf')).toBe(1855);
    expect(years.get('p_undated_b')).toBe(9999);

    const { sorted } = sortPeopleOldestToYoungest(
      [pUndated1, pUndated2, pSpouse, pEdtf, pDirect],
      kinship,
      events
    );
    expect(sorted.map((p) => p.id)).toEqual(['p_direct', 'p_spouse', 'p_edtf', 'p_undated_a', 'p_undated_b']);
  });

  it('covers buildChronologicalChapters across all century ordinals, tiny edge-bucket merges, undated buckets, branchId filtering, and skewed multi-volume smoothing/spouse-nudging', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    // Undated-only single bucket -> Documented Family Chronicle
    const undatedOnly = [
      makeTestPerson(1, {
        id: 'u1',
        full_name: 'Solo Alder',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
    ];
    const singleUndated = buildChronologicalChapters(undatedOnly, [], []);
    expect(singleUndated).toHaveLength(1);
    expect(singleUndated[0]?.title).toBe('Documented Family Chronicle');

    // Multi-century archive covering 15th..22nd centuries + undated bucket (>=3 each) + tiny head/tail merges
    const centuryPeople: Person[] = [];
    let pid = 100;
    // Tiny head bucket (1 person in 1300s) -> merges into 1400s
    centuryPeople.push(
      makeTestPerson(pid++, { birth_year: 1350, birth_edtf: '1350', death_year: 1410, death_edtf: '1410' })
    );
    for (const startYear of [1450, 1550, 1650, 1750, 1850, 1950, 2005, 2105]) {
      for (let j = 0; j < 3; j += 1) {
        const y = startYear + j * 5;
        centuryPeople.push(
          makeTestPerson(pid++, {
            birth_year: y,
            birth_edtf: `${y}`,
            death_year: y + 50,
            death_edtf: `${y + 50}`,
          })
        );
      }
    }
    // Undated bucket with 3 people (stays as own 'Additional Documented Relatives' bucket)
    for (let j = 0; j < 3; j += 1) {
      centuryPeople.push(
        makeTestPerson(pid++, {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        })
      );
    }
    const chapters = buildChronologicalChapters(centuryPeople, [], []);
    expect(chapters.some((c) => c.title.includes('Sixteenth-Century Origins'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Seventeenth-Century Generations'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Eighteenth-Century Generations'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Nineteenth-Century Generations'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Twentieth-Century Generations'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Twenty-First-Century Generations'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('22th-Century Generations'))).toBe(true);
    expect(chapters.some((c) => c.title === 'Additional Documented Relatives')).toBe(true);

    // Tiny tail bucket (< 3 undated) merges into preceding century
    const withTinyTail = [
      makeTestPerson(201, { birth_year: 1710, birth_edtf: '1710' }),
      makeTestPerson(202, { birth_year: 1720, birth_edtf: '1720' }),
      makeTestPerson(203, { birth_year: 1730, birth_edtf: '1730' }),
      makeTestPerson(204, { birth_year: null, birth_edtf: '', death_year: null, death_edtf: '' }),
    ];
    const mergedTail = buildChronologicalChapters(withTinyTail, [], []);
    expect(mergedTail).toHaveLength(1);

    // Rich bundle exercising branchId filter, object source refs, place_ancestors, narrative inline refs,
    // renderable vs non-renderable media, portrait cameo vs exhibition, skewed volume smoothing & spouse nudging
    const { bundle: baseBundle, siteConfig } = makeLargeBundle(80);
    const heavyProse = `## Early Years\n\n${'Documented archival biography prose for testing multi-volume smoothing. '.repeat(260)}[^src_1|med_extra_1]`;
    const skewedPeople = baseBundle.people.map((p, idx) => ({
      ...p,
      branch: idx % 2 === 0 ? 'Gillman' : 'Mercer',
      primary_place_id: 'pl_1',
    }));
    const skewedKinship: ArchiveBundle['kinship'] = [];
    for (let i = 0; i < skewedPeople.length - 1; i += 2) {
      skewedKinship.push({
        from: skewedPeople[i]!.id,
        to: skewedPeople[i + 1]!.id,
        relation: 'spouse',
      });
    }
    const extraEvents: ArchiveEvent[] = [
      {
        id: 'evt_rich_1',
        slug: 'evt-rich-1',
        title: 'Land Grant',
        event_type: 'other',
        edtf_date: '1810',
        year: 1810,
        place_id: 'pl_1',
        place_ancestors: ['pl_1'],
        sources: ['src_1', { source_id: 'src_2' }, { id: 'src_3' }],
        participants: [{ person_id: skewedPeople[0]!.id, role: 'subject' }],
      } as unknown as ArchiveEvent,
    ];
    const extraNarratives: Narrative[] = [
      {
        id: 'nar_heavy_0',
        slug: 'nar-heavy-0',
        title: 'Heavy Biography',
        subject_person_id: skewedPeople[0]!.id,
        person_ids: [skewedPeople[0]!.id, skewedPeople[1]!.id],
        place_ids: ['pl_1'],
        source_ids: ['src_1'],
        body_md: heavyProse,
      } as unknown as Narrative,
      {
        id: 'nar_empty_1',
        slug: 'nar-empty-1',
        title: 'Empty Note',
        subject_person_id: skewedPeople[2]!.id,
        person_ids: [skewedPeople[2]!.id],
        source_ids: [],
        body_md: '',
      } as unknown as Narrative,
    ];
    const extraMedia: MediaItem[] = [
      {
        id: 'med_extra_1',
        title: 'Proof Scan',
        kind: 'record_scan',
        file: TINY_PNG_DATA_URI,
        source_id: 'src_1',
        event_id: 'evt_rich_1',
        person_ids: [skewedPeople[0]!.id],
      } as unknown as MediaItem,
      {
        id: 'med_extra_2',
        title: 'Primary Portrait',
        kind: 'portrait',
        file: TINY_PNG_DATA_URI,
        person_id: skewedPeople[0]!.id,
      } as unknown as MediaItem,
      {
        id: 'med_extra_3',
        title: 'Second Portrait Exhibition',
        kind: 'portrait',
        file: TINY_PNG_DATA_URI,
        person_id: skewedPeople[0]!.id,
      } as unknown as MediaItem,
      {
        id: 'med_non_renderable',
        title: 'Audio Clip',
        kind: 'audio',
        file: '/media/clip.mp3',
        person_id: skewedPeople[0]!.id,
      } as unknown as MediaItem,
    ];

    const richBundle: ArchiveBundle = {
      ...baseBundle,
      people: skewedPeople,
      kinship: skewedKinship,
      events: [...baseBundle.events, ...extraEvents],
      narratives: [...(baseBundle.narratives ?? []), ...extraNarratives],
      media: [...(baseBundle.media ?? []), ...extraMedia],
    };

    const branchPlan = planArchivalBookVolumes({
      bundle: richBundle,
      siteConfig,
      options: { trimPreset: 'quarto-8.5x11', edition: 'public', branchId: 'gillman' },
    });
    expect(branchPlan.volumes.reduce((sum, v) => sum + v.peopleCount, 0)).toBe(40);

    const landscapePreset = BOOK_TRIM_PRESET_IDS.find((id) => isLandscapeTrimPreset(id))!;
    const skewedPlan = planArchivalBookVolumes({
      bundle: richBundle,
      siteConfig,
      options: { trimPreset: landscapePreset, edition: 'public' },
    });
    expect(skewedPlan.isMultiVolume).toBe(true);
    expect(skewedPlan.volumes.length).toBeGreaterThanOrEqual(2);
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

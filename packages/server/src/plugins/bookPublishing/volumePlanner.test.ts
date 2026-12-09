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

  it('matches lineage sections across shared branch groups, branch-only fallback, and missing groups', () => {
    const sections: KinloomSiteConfig['lineageSections'] = [
      { id: 'sec_a', title: 'Alpha Branch', branchId: 'branch_a', lineageGroups: ['shared_grp'] },
      { id: 'sec_b', title: 'Beta Branch', branchId: 'branch_b', lineageGroups: ['shared_grp'] },
      { id: 'sec_branch_only', title: 'Gamma Branch', branchId: 'branch_gamma', lineageGroups: [] },
    ];

    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'shared_grp', branch: 'branch_a' },
        sections[0]!,
        sections
      )
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'shared_grp', branch: 'branch_b' },
        sections[0]!,
        sections
      )
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: '', branch: 'branch_gamma' }, sections[2]!, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: '', branch: 'branch_other' }, sections[2]!, sections)
    ).toBe(false);
    expect(isLandscapeTrimPreset(undefined)).toBe(false);
  });

  it('infers chronological sort years from parent, child, event EDTF, death year, and fallback order', () => {
    const parentKnown = makeTestPerson(1, {
      id: 'per_parent',
      full_name: 'Sidney Jones Sr.',
      birth_year: 1760,
      birth_edtf: '1760-03-01',
    });
    const childFromParent = makeTestPerson(2, {
      id: 'per_child_inferred',
      full_name: 'Sidney Jones Jr.',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const childKnown = makeTestPerson(3, {
      id: 'per_child_known',
      full_name: 'Alex Garcia',
      birth_year: null,
      birth_edtf: '1840-06-15',
    });
    const parentFromChild = makeTestPerson(4, {
      id: 'per_parent_inferred',
      full_name: 'Zhang Wei',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const fromEvent = makeTestPerson(5, {
      id: 'per_from_event',
      full_name: 'Morgan Lee',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const fromDeathYear = makeTestPerson(6, {
      id: 'per_from_death_num',
      full_name: 'Taylor Brooks',
      birth_year: null,
      birth_edtf: '',
      death_year: 1875,
      death_edtf: '1875',
    });
    const fromDeathEdtf = makeTestPerson(7, {
      id: 'per_from_death_edtf',
      full_name: 'Jordan Brooks',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '1880-09-12',
    });
    const completelyUndatedA = makeTestPerson(8, {
      id: 'per_undated_b',
      full_name: 'Casey Reed',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const completelyUndatedB = makeTestPerson(9, {
      id: 'per_undated_a',
      full_name: 'Casey Reed',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const sameYearEarlierEdtf = makeTestPerson(10, {
      id: 'per_tie_1',
      full_name: 'Avery Quinn',
      birth_year: 1820,
      birth_edtf: '1820-01-05',
    });
    const sameYearLaterEdtf = makeTestPerson(11, {
      id: 'per_tie_2',
      full_name: 'Avery Quinn',
      birth_year: 1820,
      birth_edtf: '1820-11-12',
    });

    const kinship = [
      { from: 'per_parent', to: 'per_child_inferred', relation: 'parent' as const },
      { from: 'per_parent_inferred', to: 'per_child_known', relation: 'parent' as const },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_undated',
        title: 'Undated note',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: 'not-a-year',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'per_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: null,
        time_max: null,
        display_date: '',
        year: null,
        place_ancestors: [],
      },
      {
        id: 'evt_dated_edtf',
        title: 'Land patent',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1815-04-02',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'per_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 1815,
        time_max: 1815,
        display_date: '1815',
        year: null,
        place_ancestors: [],
      },
    ];

    const people = [
      completelyUndatedA,
      completelyUndatedB,
      sameYearLaterEdtf,
      sameYearEarlierEdtf,
      fromDeathEdtf,
      fromDeathYear,
      fromEvent,
      parentFromChild,
      childKnown,
      childFromParent,
      parentKnown,
    ];
    const sortYears = buildChronologicalSortYears(people, kinship, events);
    expect(sortYears.get('per_parent')).toBe(1760);
    expect(sortYears.get('per_child_inferred')).toBe(1788);
    expect(sortYears.get('per_parent_inferred')).toBe(1812);
    expect(sortYears.get('per_from_event')).toBe(1815);
    expect(sortYears.get('per_from_death_num')).toBe(1820);
    expect(sortYears.get('per_from_death_edtf')).toBe(1825);
    expect(sortYears.get('per_undated_a')).toBe(9999);

    const { sorted } = sortPeopleOldestToYoungest(people, kinship, events);
    expect(sorted[0]?.id).toBe('per_parent');
    expect(sorted.indexOf(sameYearEarlierEdtf)).toBeLessThan(sorted.indexOf(sameYearLaterEdtf));
    expect(sorted.indexOf(completelyUndatedB)).toBeLessThan(sorted.indexOf(completelyUndatedA));
  });

  it('builds chronological chapters across centuries 14th-21st, undated buckets, and edge merges', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    // All undated single bucket -> Documented Family Chronicle
    const undatedOnly = [
      makeTestPerson(1, {
        id: 'u1',
        full_name: 'Sidney Jones',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
    ];
    const undatedCh = buildChronologicalChapters(undatedOnly, [], []);
    expect(undatedCh).toHaveLength(1);
    expect(undatedCh[0]?.title).toBe('Documented Family Chronicle');
    expect(undatedCh[0]?.subtitle).toBe('Chronological biographical dossiers and archival records');

    // Distinct centuries (3+ per bucket so none merge) plus an undated bucket of 3
    const centuryStarts = [1350, 1450, 1550, 1650, 1750, 1850, 1950, 2010];
    const multiCenturyPeople: Person[] = [];
    let counter = 1;
    for (const yr of centuryStarts) {
      for (let k = 0; k < 3; k++) {
        multiCenturyPeople.push(
          makeTestPerson(counter++, {
            id: `p_${yr}_${k}`,
            full_name: `Synthetic Person ${yr}-${k}`,
            birth_year: yr + k,
            birth_edtf: `${yr + k}`,
          })
        );
      }
    }
    for (let k = 0; k < 3; k++) {
      multiCenturyPeople.push(
        makeTestPerson(counter++, {
          id: `p_undated_${k}`,
          full_name: `Undated Relative ${k}`,
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        })
      );
    }

    const chapters = buildChronologicalChapters(multiCenturyPeople, [], []);
    const titles = chapters.map((c) => c.title);
    expect(titles.some((t) => t.startsWith('14th-Century Generations'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Fifteenth-Century Origins'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Sixteenth-Century Origins'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Seventeenth-Century Generations'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Eighteenth-Century Generations'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Nineteenth-Century Generations'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Twentieth-Century Generations'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Twenty-First-Century Generations'))).toBe(true);
    expect(titles).toContain('Additional Documented Relatives');
    expect(chapters.at(-1)?.id).toContain('era-undated');

    // Tiny head (<3) and tiny tail (<3) merge into adjacent century buckets
    const mergedPeople = [
      makeTestPerson(1, { id: 'head_1', birth_year: 1690, birth_edtf: '1690' }),
      makeTestPerson(2, { id: 'mid_1', birth_year: 1720, birth_edtf: '1720' }),
      makeTestPerson(3, { id: 'mid_2', birth_year: 1730, birth_edtf: '1730' }),
      makeTestPerson(4, { id: 'mid_3', birth_year: 1740, birth_edtf: '1740' }),
      makeTestPerson(5, { id: 'late_1', birth_year: 1810, birth_edtf: '1810' }),
      makeTestPerson(6, { id: 'late_2', birth_year: 1820, birth_edtf: '1820' }),
      makeTestPerson(7, { id: 'late_3', birth_year: 1830, birth_edtf: '1830' }),
      makeTestPerson(8, { id: 'tail_1', birth_year: 1910, birth_edtf: '1910' }),
    ];
    const mergedCh = buildChronologicalChapters(mergedPeople, [], []);
    expect(mergedCh).toHaveLength(2);
    expect(mergedCh[0]?.people.map((p) => p.id)).toEqual(['head_1', 'mid_1', 'mid_2', 'mid_3']);
    expect(mergedCh[1]?.people.map((p) => p.id)).toEqual(['late_1', 'late_2', 'late_3', 'tail_1']);
  });

  it('handles empty eligible rosters, branch filtering, private living inclusion, smoothing both directions, and spouse-pair nudging', () => {
    const { bundle: baseBundle, siteConfig } = makeLargeBundle(24);

    // Branch filter with zero matches returns empty plan
    const emptyPlan = planArchivalBookVolumes({
      bundle: baseBundle,
      siteConfig,
      options: { branchId: 'nonexistent-branch' },
    });
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    // Branch filter + living person excluded in public edition, included in private + includeLiving
    const mixedPeople = baseBundle.people.map((p, idx) =>
      idx === 0
        ? { ...p, branch: 'target_branch', lineage_group: 'grp_x', is_living: true }
        : idx < 4
          ? { ...p, branch: 'other', lineage_group: 'target_branch', is_living: false }
          : { ...p, branch: 'other', lineage_group: 'other_grp', is_living: false }
    );
    const mixedBundle: ArchiveBundle = { ...baseBundle, people: mixedPeople };
    const pubFiltered = planArchivalBookVolumes({
      bundle: mixedBundle,
      siteConfig,
      options: { branchId: 'target_branch', edition: 'public' },
    });
    expect(pubFiltered.totalPeopleCount).toBe(3);

    const privFiltered = planArchivalBookVolumes({
      bundle: mixedBundle,
      siteConfig,
      options: { branchId: 'target_branch', edition: 'private', includeLiving: true },
    });
    expect(privFiltered.totalPeopleCount).toBe(4);

    // Construct heavily asymmetric weights + spouse pairs straddling boundaries + rich exhibition media (>20 items)
    // + prose-free high-event people + object/string source refs + place_ancestors
    const heavyMedia: MediaItem[] = [];
    for (let i = 0; i < 24; i++) {
      heavyMedia.push({
        id: `med_ex_${i}`,
        kind: i % 5 === 0 ? 'portrait' : i % 5 === 1 ? 'headstone' : 'family_photo',
        person_id: `per_${(i % 12) + 1}`,
        source_id: `src_${i + 1}`,
        file: i === 23 ? 'document.pdf' : TINY_PNG_DATA_URI,
        caption: `Archival item ${i}`,
      });
    }
    const richNarratives = (baseBundle.narratives ?? []).map((n, idx) =>
      idx === 0
        ? {
            ...n,
            body_md: `## Early Years\n\n### Later Settlement\n\n${'Detailed archival prose for Sidney Jones. '.repeat(900)}`,
            source_ids: ['src_1', { id: 'src_2' } as unknown as string],
          }
        : idx >= 18
          ? { ...n, body_md: '' }
          : n
    );
    const richEvents = baseBundle.events.map((ev, idx) => ({
      ...ev,
      place_ancestors: idx === 0 ? ['plc_1'] : [],
      sources: idx === 0 ? (['src_1', { id: 'src_2' }] as unknown as ArchiveEvent['sources']) : ev.sources,
    }));
    const heavyPeople = baseBundle.people.map((p, idx) => ({
      ...p,
      event_count: idx >= 18 ? 14 : 4,
    }));
    const spouseKinship = Array.from({ length: 11 }, (_, idx) => ({
      from: `per_${idx * 2 + 1}`,
      to: `per_${idx * 2 + 2}`,
      relation: 'spouse' as const,
    }));

    const heavyBundle: ArchiveBundle = {
      ...baseBundle,
      people: heavyPeople,
      events: richEvents,
      narratives: richNarratives,
      media: heavyMedia,
      kinship: spouseKinship,
    };

    const tightPlan = planArchivalBookVolumes({
      bundle: heavyBundle,
      siteConfig,
      targetVolumePages: 34,
      maxVolumePages: 42,
    });
    expect(tightPlan.isMultiVolume).toBe(true);
    expect(tightPlan.volumes.length).toBeGreaterThanOrEqual(2);
    expect(tightPlan.volumes.flatMap((v) => v.personIds)).toHaveLength(24);

    // Shared multi-person sources on one side create a weight vs deduped-page skew that triggers
    // monotonic boundary smoothing (both left-shift and right-shift) and spouse-pair move-left nudging
    const sharedSources: SourceRecord[] = Array.from({ length: 180 }, (_, i) => ({
      id: `src_shared_${i}`,
      citation: `Riverbend County General Survey Volume ${i + 1}, lengthy archival citation record describing multiple township residents and property bounds across the valley.`,
      author: 'County Surveyor',
      publisher: 'Riverbend Press',
      source_type: 'census',
      repository: 'State Archives',
      url: null,
      has_primary_source: true,
    }));
    const sharedSourceRefs = sharedSources.map((s) => ({
      source_id: s.id,
      confidence: 'high' as const,
      citation_detail: 'p. 1',
    }));

    const skewedEvents = baseBundle.events.map((ev, idx) => ({
      ...ev,
      place_ancestors: ['plc_1', 'plc_2'],
      sources: idx < 10 ? sharedSourceRefs : ev.sources,
    }));
    const skewedBundle: ArchiveBundle = {
      ...baseBundle,
      sources: [...baseBundle.sources, ...sharedSources],
      events: skewedEvents,
      kinship: spouseKinship,
    };
    const smoothedLeftToRight = planArchivalBookVolumes({
      bundle: skewedBundle,
      siteConfig,
      targetVolumePages: 75,
      maxVolumePages: 110,
    });
    expect(smoothedLeftToRight.isMultiVolume).toBe(true);
    expect(smoothedLeftToRight.volumes.flatMap((v) => v.personIds)).toHaveLength(24);

    const reverseSkewedEvents = baseBundle.events.map((ev, idx) => ({
      ...ev,
      place_ancestors: ['plc_1'],
      sources: idx >= 14 ? sharedSourceRefs : ev.sources,
    }));
    const reverseSkewedBundle: ArchiveBundle = {
      ...baseBundle,
      sources: [...baseBundle.sources, ...sharedSources],
      events: reverseSkewedEvents,
      kinship: spouseKinship,
    };
    const smoothedRightToLeft = planArchivalBookVolumes({
      bundle: reverseSkewedBundle,
      siteConfig,
      targetVolumePages: 75,
      maxVolumePages: 110,
    });
    expect(smoothedRightToLeft.isMultiVolume).toBe(true);
    expect(smoothedRightToLeft.volumes.flatMap((v) => v.personIds)).toHaveLength(24);

    const slicedAncestors = filterBundleForBookVolume(skewedBundle, ['per_1']);
    expect(slicedAncestors.places.map((p) => p.id)).toContain('plc_1');
  });

  it('estimates prose-free event overflow, exhibition vs proof media tiers, undated single-person subtitles, and volume-count escalation', () => {
    const { bundle: soloBase, siteConfig } = makeLargeBundle(1);

    // 1. Undated single-person bundle hits single-name subtitle fallback without year span and prose-free event overflow
    const soloUndated = makeTestPerson(1, {
      id: 'per_solo',
      full_name: 'Sidney Jones',
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
      event_count: 10,
    });
    const soloBundle: ArchiveBundle = {
      ...soloBase,
      people: [soloUndated],
      narratives: [],
      events: Array.from({ length: 10 }, (_, idx) => ({
        id: `evt_solo_${idx}`,
        title: `Archive Record ${idx + 1}`,
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'other' as const,
        edtf_date: '',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'per_solo', role: 'primary' as const }],
        sources: [],
        has_primary_source: true,
        time_min: null,
        time_max: null,
        display_date: '',
        year: null,
        place_ancestors: [],
      })),
    };
    const soloPlan = planArchivalBookVolumes({ bundle: soloBundle, siteConfig });
    expect(soloPlan.isMultiVolume).toBe(false);
    expect(soloPlan.volumes[0]?.subtitle).toBe('Sidney Jones');

    // 2. Exhibition vs proof media tiers: mid-tier (8..19 exhibition items) and high-tier (20+ exhibition items)
    const { bundle: base20 } = makeLargeBundle(20);
    const makeMediaTierBundle = (exhibitionCount: number): ArchiveBundle => {
      const exhibitionMedia: MediaItem[] = Array.from({ length: exhibitionCount }, (_, idx) => ({
        id: `med_exh_${idx}`,
        kind: 'family_photo',
        person_id: base20.people[idx % base20.people.length]!.id,
        person_ids: [base20.people[(idx + 1) % base20.people.length]!.id],
        file: TINY_PNG_DATA_URI,
        caption: `Homestead photo ${idx + 1}`,
        mime_type: 'image/png',
      }));
      const proofMedia: MediaItem[] = Array.from({ length: 6 }, (_, idx) => ({
        id: `med_proof_${idx}`,
        kind: 'record_scan',
        person_id: base20.people[idx]!.id,
        event_id: base20.events[idx]?.id ?? null,
        source_id: base20.sources[idx % base20.sources.length]?.id ?? null,
        file: TINY_PNG_DATA_URI,
        caption: `Deed scan ${idx + 1}`,
        mime_type: 'image/png',
      }));
      const inlineNar = {
        id: 'nar_inline_metrics',
        slug: 'inline-metrics',
        kind: 'biography' as const,
        title: 'Inline Metrics',
        subject_person_id: base20.people[0]!.id,
        person_ids: [base20.people[0]!.id, base20.people[1]!.id],
        place_ids: [base20.places[0]!.id],
        event_ids: [],
        source_ids: [base20.sources[0]!.id],
        body_md: `Archival note citing deed.[^${base20.sources[0]!.id}|med_proof_0]`,
      };
      return {
        ...base20,
        narratives: [inlineNar],
        media: [...exhibitionMedia, ...proofMedia],
      };
    };

    const midTierPlan = planArchivalBookVolumes({
      bundle: makeMediaTierBundle(12),
      siteConfig,
      targetVolumePages: 600,
      maxVolumePages: 700,
    });
    expect(midTierPlan.isMultiVolume).toBe(false);
    expect(midTierPlan.volumes[0]?.mediaCount).toBe(18);

    const highTierPlan = planArchivalBookVolumes({
      bundle: makeMediaTierBundle(24),
      siteConfig,
      targetVolumePages: 50,
      maxVolumePages: 58,
    });
    expect(highTierPlan.isMultiVolume).toBe(true);
    expect(highTierPlan.totalVolumes).toBeGreaterThanOrEqual(3);
  });
});

describe('volumePlanner edge cases and branch coverage', () => {
  it('matches lineage sections across shared lineageGroups on different branches and branch-only fallback sections', () => {
    const sections: KinloomSiteConfig['lineageSections'] = [
      {
        id: 'sec_alpha',
        title: 'Alpha Ancestors',
        lineageGroups: ['ancestor'],
        branchId: 'alpha',
      },
      {
        id: 'sec_beta',
        title: 'Beta Ancestors',
        lineageGroups: ['ancestor'],
        branchId: 'beta',
      },
      {
        id: 'sec_gamma_branch_only',
        title: 'Gamma Branch Only',
        lineageGroups: [],
        branchId: 'gamma',
      },
    ];

    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'ancestor', branch: 'alpha' },
        sections[0] as KinloomSiteConfig['lineageSections'][number],
        sections
      )
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'ancestor', branch: 'beta' },
        sections[0] as KinloomSiteConfig['lineageSections'][number],
        sections
      )
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'other', branch: 'gamma' },
        sections[2] as KinloomSiteConfig['lineageSections'][number],
        sections
      )
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'other', branch: 'alpha' },
        sections[2] as KinloomSiteConfig['lineageSections'][number],
        sections
      )
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: '', branch: undefined },
        sections[0] as KinloomSiteConfig['lineageSections'][number],
        sections
      )
    ).toBe(false);
  });

  it('infers chronological sort years from birth_edtf, parents, children, earliest event, death_year, death_edtf, and undated fallback, and covers all century titles and chapter merges', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    const people: Person[] = [
      // 14th century (default branch in centuryOrdinalTitle) + 15th, 16th, 17th, 18th, 19th, 20th, 21st
      makeTestPerson(1, { id: 'p_1350a', full_name: 'Aldous One', birth_year: null, birth_edtf: 'c. 1350' }),
      makeTestPerson(2, { id: 'p_1350b', full_name: 'Aldous Two', birth_year: 1360, birth_edtf: '1360' }),
      makeTestPerson(3, { id: 'p_1350c', full_name: 'Aldous Three', birth_year: 1370, birth_edtf: '1370' }),
      makeTestPerson(4, { id: 'p_1450a', full_name: 'Bram One', birth_year: 1450, birth_edtf: '1450' }),
      makeTestPerson(5, { id: 'p_1450b', full_name: 'Bram Two', birth_year: 1460, birth_edtf: '1460' }),
      makeTestPerson(6, { id: 'p_1450c', full_name: 'Bram Three', birth_year: 1470, birth_edtf: '1470' }),
      makeTestPerson(7, { id: 'p_1550a', full_name: 'Clara One', birth_year: 1550, birth_edtf: '1550' }),
      makeTestPerson(8, { id: 'p_1550b', full_name: 'Clara Two', birth_year: 1560, birth_edtf: '1560' }),
      makeTestPerson(9, { id: 'p_1550c', full_name: 'Clara Three', birth_year: 1570, birth_edtf: '1570' }),
      makeTestPerson(10, { id: 'p_1650a', full_name: 'Daniel One', birth_year: 1650, birth_edtf: '1650' }),
      makeTestPerson(11, { id: 'p_1650b', full_name: 'Daniel Two', birth_year: 1660, birth_edtf: '1660' }),
      makeTestPerson(12, { id: 'p_1650c', full_name: 'Daniel Three', birth_year: 1670, birth_edtf: '1670' }),
      makeTestPerson(13, { id: 'p_1750a', full_name: 'Eleanor One', birth_year: 1750, birth_edtf: '1750' }),
      makeTestPerson(14, { id: 'p_1750b', full_name: 'Eleanor Two', birth_year: 1760, birth_edtf: '1760' }),
      makeTestPerson(15, { id: 'p_1750c', full_name: 'Eleanor Three', birth_year: 1770, birth_edtf: '1770' }),
      makeTestPerson(16, { id: 'p_1850a', full_name: 'Felix One', birth_year: 1850, birth_edtf: '1850' }),
      makeTestPerson(17, { id: 'p_1850b', full_name: 'Felix Two', birth_year: 1850, birth_edtf: '1850-05' }),
      makeTestPerson(18, {
        id: 'p_1850c',
        full_name: 'Felix Three',
        birth_year: 1850,
        birth_edtf: '1850-05',
      }),
      makeTestPerson(19, { id: 'p_1950a', full_name: 'Grace One', birth_year: 1950, birth_edtf: '1950' }),
      makeTestPerson(20, { id: 'p_1950b', full_name: 'Grace Two', birth_year: 1960, birth_edtf: '1960' }),
      makeTestPerson(21, { id: 'p_1950c', full_name: 'Grace Three', birth_year: 1970, birth_edtf: '1970' }),
      makeTestPerson(22, { id: 'p_2005a', full_name: 'Hannah One', birth_year: 2005, birth_edtf: '2005' }),
      makeTestPerson(23, { id: 'p_2005b', full_name: 'Hannah Two', birth_year: 2010, birth_edtf: '2010' }),
      makeTestPerson(24, { id: 'p_2005c', full_name: 'Hannah Three', birth_year: 2015, birth_edtf: '2015' }),
      // Undated people testing each inference fallback:
      // 1. Inferred from parent (+28)
      makeTestPerson(25, {
        id: 'p_from_parent',
        full_name: 'Inferred Child',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      // 2. Inferred from child (-28)
      makeTestPerson(26, {
        id: 'p_from_child',
        full_name: 'Inferred Parent',
        birth_year: null,
        birth_edtf: 'unknown',
        death_year: null,
        death_edtf: '',
      }),
      // 3. Inferred from earliest event (edtf_date fallback and earlier-year replacement)
      makeTestPerson(27, {
        id: 'p_from_event',
        full_name: 'Inferred EventPerson',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      // 4. Inferred from death_year (-55)
      makeTestPerson(28, {
        id: 'p_from_death_yr',
        full_name: 'Inferred DeathYear',
        birth_year: null,
        birth_edtf: '',
        death_year: 1840,
        death_edtf: '',
      }),
      // 5. Inferred from death_edtf (-55)
      makeTestPerson(29, {
        id: 'p_from_death_edtf',
        full_name: 'Inferred DeathEdtf',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '1845-06-01',
      }),
      // 6. Three completely undated people to form an undated century 9900 bucket
      makeTestPerson(30, {
        id: 'p_undated_1',
        full_name: 'Undated Alpha',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      makeTestPerson(31, {
        id: 'p_undated_2',
        full_name: 'Undated Beta',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      makeTestPerson(32, {
        id: 'p_undated_3',
        full_name: 'Undated Gamma',
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
    ];

    const kinship: ArchiveBundle['kinship'] = [
      { from: 'p_1750a', to: 'p_from_parent', relation: 'parent' },
      { from: 'p_from_child', to: 'p_1750b', relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_no_year',
        title: 'Undated note',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: null,
        time_max: null,
        display_date: '',
        year: null,
        place_ancestors: [],
      },
      {
        id: 'evt_later',
        title: 'Later record',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1835',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: 1835,
        time_max: 1835,
        display_date: '1835',
        year: null,
        place_ancestors: [],
      },
      {
        id: 'evt_earlier',
        title: 'Earlier record',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1810',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: 1810,
        time_max: 1810,
        display_date: '1810',
        year: 1810,
        place_ancestors: [],
      },
    ];

    const chapters = buildChronologicalChapters(people, kinship, events);
    const titles = chapters.map((c) => c.title);
    expect(titles.some((t) => t.includes('14th-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Fifteenth-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Sixteenth-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Seventeenth-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Eighteenth-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Nineteenth-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Twentieth-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Twenty-First-Century'))).toBe(true);
    expect(titles.some((t) => t.includes('Additional Documented Relatives'))).toBe(true);

    // Single undated person chapter -> 'Documented Family Chronicle' and single-person subtitle
    const singleUndated = buildChronologicalChapters(
      [
        makeTestPerson(99, {
          id: 'p_solo',
          full_name: 'Solo Relative',
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
      ],
      [],
      []
    );
    expect(singleUndated).toHaveLength(1);
    expect(singleUndated[0]?.title).toBe('Documented Family Chronicle');
    expect(singleUndated[0]?.subtitle).toBe('Chronological biographical dossiers and archival records');

    // Tiny head (< 3) and tiny tail (< 3) bucket merging
    const mergedEdgeChapters = buildChronologicalChapters(
      [
        makeTestPerson(101, { id: 'h1', birth_year: 1690, birth_edtf: '1690' }),
        makeTestPerson(102, { id: 'm1', birth_year: 1720, birth_edtf: '1720' }),
        makeTestPerson(103, { id: 'm2', birth_year: 1730, birth_edtf: '1730' }),
        makeTestPerson(104, { id: 'm3', birth_year: 1740, birth_edtf: '1740' }),
        makeTestPerson(105, { id: 't1', birth_year: 1810, birth_edtf: '1810' }),
      ],
      [],
      []
    );
    expect(mergedEdgeChapters).toHaveLength(1);
    expect(mergedEdgeChapters[0]?.people).toHaveLength(5);
  });

  it('handles empty eligible rosters, branchId + private includeLiving filtering, rich media/exhibition tiers, boundary smoothing, and spouse-pair nudging', () => {
    const { bundle: baseBundle, siteConfig } = makeLargeBundle(24);

    // 1. Empty eligible roster when filtering to an unknown branchId
    const emptyPlan = planArchivalBookVolumes({
      bundle: baseBundle,
      siteConfig,
      options: { branchId: 'nonexistent_branch' },
    });
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    // 2. branchId matching lineage_group and private includeLiving
    const livingPerson = makeTestPerson(25, {
      id: 'per_living_priv',
      full_name: 'Sidney Jones',
      is_living: true,
      branch: 'other_branch',
      lineage_group: 'special_group',
      birth_year: 1990,
      birth_edtf: '1990',
      death_year: null,
      death_edtf: '',
    });
    const branchBundle: ArchiveBundle = {
      ...baseBundle,
      people: [...baseBundle.people, livingPerson],
    };
    const privateBranchPlan = planArchivalBookVolumes({
      bundle: branchBundle,
      siteConfig,
      options: { branchId: 'special_group', edition: 'private', includeLiving: true },
    });
    expect(privateBranchPlan.totalPeopleCount).toBe(1);
    expect(privateBranchPlan.volumes[0]?.personIds).toEqual(['per_living_priv']);

    const publicBranchPlan = planArchivalBookVolumes({
      bundle: branchBundle,
      siteConfig,
      options: { branchId: 'special_group', edition: 'public', includeLiving: false },
    });
    expect(publicBranchPlan.totalPeopleCount).toBe(0);

    // 3. Rich media classification (non-renderable URI, document_scan, headstone, multiple portraits, >= 20 exhibition plates),
    // markdown subheads, prose-free high-event overflow, place_ancestors, and spouse-pair nudging + smoothing in both directions
    const exhibitionMedia: MediaItem[] = [
      {
        id: 'med_unrenderable',
        kind: 'portrait',
        person_id: 'per_1',
        file: 'not-a-valid-image-uri',
        caption: 'Unrenderable item',
      },
      {
        id: 'med_doc_scan',
        kind: 'document_scan',
        person_id: 'per_1',
        file: TINY_PNG_DATA_URI,
        caption: 'Document scan',
      },
      {
        id: 'med_headstone',
        kind: 'headstone',
        person_id: 'per_1',
        file: TINY_PNG_DATA_URI,
        caption: 'Headstone',
      },
      {
        id: 'med_port_1',
        kind: 'portrait',
        person_id: 'per_1',
        file: TINY_PNG_DATA_URI,
        caption: 'Primary portrait',
      },
      {
        id: 'med_port_2',
        kind: 'portrait',
        person_id: 'per_1',
        file: TINY_PNG_DATA_URI,
        caption: 'Secondary portrait promoted to exhibition',
      },
      ...Array.from({ length: 22 }, (_, i) => ({
        id: `med_exh_${i}`,
        kind: 'family_photo' as const,
        person_id: `per_${(i % 12) + 1}`,
        file: TINY_PNG_DATA_URI,
        caption: `Exhibition plate ${i}`,
      })),
    ];

    // Skew prose heavily on the first half vs prose-free high-event people on the second half
    // to exercise smoothing in both left-heavy and right-heavy directions plus spouse-pair nudging
    const skewedNarratives: Narrative[] = (baseBundle.narratives ?? []).map((n, idx) => {
      if (idx < 6) {
        return {
          ...n,
          body_md: `## Early Years\n\n[See archive](https://archive.example.com) \`per_1\` ${n.body_md.repeat(5)}`,
        };
      }
      if (idx < 14) {
        return {
          ...n,
          body_md: '',
        };
      }
      return {
        ...n,
        body_md: `### Later Chapter\n\n${n.body_md.repeat(4)}`,
      };
    });
    const skewedEvents: ArchiveEvent[] = baseBundle.events.map((e, idx) => ({
      ...e,
      place_ancestors: idx === 0 ? ['plc_1'] : [],
    }));
    const spouseChain: ArchiveBundle['kinship'] = Array.from({ length: 12 }, (_, i) => ({
      from: `per_${i * 2 + 1}`,
      to: `per_${i * 2 + 2}`,
      relation: 'spouse' as const,
    }));

    const skewedBundle: ArchiveBundle = {
      ...baseBundle,
      events: skewedEvents,
      narratives: skewedNarratives,
      media: exhibitionMedia,
      kinship: spouseChain,
    };

    const multiVolSkewed = planArchivalBookVolumes({
      bundle: skewedBundle,
      siteConfig,
      targetVolumePages: 60,
      maxVolumePages: 90,
    });
    expect(multiVolSkewed.isMultiVolume).toBe(true);
    expect(multiVolSkewed.volumes.flatMap((v) => v.personIds)).toHaveLength(24);
    expect(multiVolSkewed.volumes.every((v) => v.estimatedPages <= 90)).toBe(true);

    // Filter bundle with place_ancestors verifies ancestor places are retained
    const slicedWithAnc = filterBundleForBookVolume(skewedBundle, ['per_1']);
    expect(slicedWithAnc.places.map((p) => p.id)).toContain('plc_1');
  });
});

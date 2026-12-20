import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  ArchiveBundle,
  ArchiveEvent,
  KinshipEdge,
  Person,
  Place,
  ResidenceSpan,
} from '../schemas/entities.js';
import {
  ARCHIVAL_WALL_PRINT_PRESETS,
  type ArchivalWallPrintPreset,
  getArchivalWallPrintPresetMeta,
  preparePrintArchive,
  renderArchivalWallPrint,
} from './index.js';
import {
  formatBranchTitle,
  formatLifespan,
  formatYearSpan,
  initials,
  romanNumeral,
  shortName,
  shortTitle,
} from './svgHelpers.js';

function makePerson(overrides: Partial<Person> & { id: string; full_name: string }): Person {
  const parts = overrides.full_name.split(' ');
  return {
    id: overrides.id,
    slug: overrides.slug ?? overrides.id,
    full_name: overrides.full_name,
    given_name: overrides.given_name ?? parts[0] ?? 'Person',
    surname: overrides.surname ?? parts[parts.length - 1] ?? 'Unknown',
    alt_names: overrides.alt_names ?? [],
    sex: overrides.sex ?? 'U',
    is_living: overrides.is_living ?? false,
    lineage_group: overrides.lineage_group ?? 'direct',
    branch: overrides.branch,
    birth_edtf: overrides.birth_edtf ?? (overrides.birth_year ? String(overrides.birth_year) : ''),
    death_edtf: overrides.death_edtf ?? (overrides.death_year ? String(overrides.death_year) : ''),
    portrait_url: overrides.portrait_url ?? null,
    thumb_url: overrides.thumb_url ?? null,
    birth_year: overrides.birth_year ?? null,
    death_year: overrides.death_year ?? null,
    event_count: overrides.event_count ?? 1,
    primary_place_id: overrides.primary_place_id ?? null,
  };
}

function makePlace(overrides: Partial<Place> & { id: string; name: string }): Place {
  return {
    id: overrides.id,
    slug: overrides.slug ?? overrides.id,
    name: overrides.name,
    full_name: overrides.full_name ?? overrides.name,
    place_type: overrides.place_type ?? 'town',
    parent_id: overrides.parent_id ?? null,
    lat: overrides.lat ?? 42.0,
    lng: overrides.lng ?? -83.0,
    photo_url: overrides.photo_url ?? null,
    photo_caption: overrides.photo_caption ?? null,
  };
}

function makeEvent(overrides: Partial<ArchiveEvent> & { id: string; title: string }): ArchiveEvent {
  return {
    id: overrides.id,
    title: overrides.title,
    scope: overrides.scope ?? 'family',
    event_kind: overrides.event_kind ?? 'point_event',
    category: overrides.category ?? null,
    edtf_date: overrides.edtf_date ?? (overrides.year ? String(overrides.year) : ''),
    place_id: overrides.place_id ?? null,
    summary: overrides.summary ?? '',
    severity_rank: overrides.severity_rank ?? null,
    participants: overrides.participants ?? [],
    sources: overrides.sources ?? [],
    display_date: overrides.display_date ?? (overrides.year ? String(overrides.year) : 'Undated'),
    year: overrides.year ?? null,
    time_min: overrides.time_min ?? null,
    time_max: overrides.time_max ?? null,
  };
}

function makeMultiGenBundle(): ArchiveBundle {
  const places: Place[] = [
    makePlace({
      id: 'pl_country_uk',
      name: 'United Kingdom',
      full_name: 'United Kingdom',
      place_type: 'country',
      lat: 52.6,
      lng: 1.2,
    }),
    makePlace({
      id: 'pl_norwich',
      name: 'Norwich',
      full_name: 'Norwich, United Kingdom',
      place_type: 'town',
      parent_id: 'pl_country_uk',
      lat: 52.63,
      lng: 1.29,
    }),
    makePlace({
      id: 'pl_country_us',
      name: 'United States',
      full_name: 'United States',
      place_type: 'country',
      lat: 39.5,
      lng: -84.0,
    }),
    makePlace({
      id: 'pl_state_ny',
      name: 'New York',
      full_name: 'New York, USA',
      place_type: 'state',
      parent_id: 'pl_country_us',
      lat: 42.9,
      lng: -75.5,
    }),
    makePlace({
      id: 'pl_county_albany',
      name: 'Albany County',
      full_name: 'Albany County, NY',
      place_type: 'county',
      parent_id: 'pl_state_ny',
      lat: 42.6,
      lng: -73.9,
    }),
    makePlace({
      id: 'pl_albany',
      name: 'Albany',
      full_name: 'Albany, New York',
      place_type: 'town',
      parent_id: 'pl_county_albany',
      lat: 42.65,
      lng: -73.75,
      photo_url: '/media/albany.jpg',
      photo_caption: 'Albany Riverfront (1785), Albany, New York — Historic Survey',
    }),
    makePlace({
      id: 'pl_state_oh',
      name: 'Ohio',
      full_name: 'Ohio, USA',
      place_type: 'state',
      parent_id: 'pl_country_us',
      lat: 40.3,
      lng: -82.8,
    }),
    makePlace({
      id: 'pl_cleveland',
      name: 'Cleveland',
      full_name: 'Cleveland, Ohio',
      place_type: 'town',
      parent_id: 'pl_state_oh',
      lat: 41.5,
      lng: -81.69,
      photo_url: 'media/cleveland.jpg',
    }),
    makePlace({
      id: 'pl_state_mi',
      name: 'Michigan',
      full_name: 'Michigan, USA',
      place_type: 'state',
      parent_id: 'pl_country_us',
      lat: 43.0,
      lng: -85.6,
    }),
    makePlace({
      id: 'pl_grand_rapids',
      name: 'Grand Rapids',
      full_name: 'Grand Rapids, Michigan',
      place_type: 'town',
      parent_id: 'pl_state_mi',
      lat: 42.96,
      lng: -85.66,
    }),
    makePlace({
      id: 'pl_dc',
      name: 'Washington, D.C.',
      full_name: 'Washington, D.C.',
      place_type: 'town',
      parent_id: 'pl_country_us',
      lat: 38.9,
      lng: -77.04,
    }),
  ];

  const people: Person[] = [
    makePerson({
      id: 'p_g1_a',
      full_name: 'Arthur Mercer',
      branch: 'mercer',
      birth_year: 1740,
      death_year: 1810,
      birth_edtf: '1740~',
      death_edtf: '1810?',
      primary_place_id: 'pl_norwich',
      portrait_url: '/media/arthur.jpg',
      event_count: 4,
    }),
    makePerson({
      id: 'p_g1_b',
      full_name: 'Clara Whitfield',
      branch: 'whitfield',
      birth_year: 1745,
      death_year: 1815,
      primary_place_id: 'pl_albany',
      event_count: 2,
    }),
    makePerson({
      id: 'p_g2_a',
      full_name: 'Benjamin Mercer',
      branch: 'mercer',
      birth_year: 1775,
      death_year: 1848,
      primary_place_id: 'pl_cleveland',
      portrait_url: 'https://example.org/ben.jpg',
      event_count: 14,
    }),
    makePerson({
      id: 'p_g2_b',
      full_name: 'Hannah Lindqvist',
      branch: 'lindqvist',
      birth_year: 1780,
      death_year: 1852,
      primary_place_id: 'pl_cleveland',
      portrait_url: 'data:image/png;base64,AA==',
      event_count: 9,
    }),
    makePerson({
      id: 'p_g2_sib',
      full_name: 'Samuel Mercer',
      branch: 'mercer',
      birth_year: 1778,
      death_year: 1840,
      primary_place_id: 'pl_albany',
      event_count: 2,
    }),
    makePerson({
      id: 'p_g2_c',
      full_name: 'Martha Mercer',
      branch: 'mercer',
      birth_year: 1782,
      death_year: 1782,
      primary_place_id: 'pl_albany',
      event_count: 1,
    }),
    makePerson({
      id: 'p_g3_a',
      full_name: 'Eleanor Mercer',
      branch: 'mercer',
      birth_year: 1812,
      death_year: 1888,
      primary_place_id: 'pl_grand_rapids',
      event_count: 4,
    }),
    makePerson({
      id: 'p_g3_b',
      full_name: 'Thomas Caldwell',
      branch: 'caldwell',
      birth_year: 1810,
      death_year: 1882,
      primary_place_id: 'pl_grand_rapids',
      event_count: 3,
    }),
    makePerson({
      id: 'p_g4_a',
      full_name: 'Frederick Mercer Caldwell',
      branch: 'caldwell',
      birth_year: 1844,
      death_year: 1918,
      primary_place_id: 'pl_grand_rapids',
      event_count: 3,
    }),
    makePerson({
      id: 'p_g4_single_parent',
      full_name: 'Clara Solo',
      branch: 'mercer',
      birth_year: 1846,
      death_year: 1912,
      primary_place_id: 'pl_dc',
      event_count: 1,
    }),
    makePerson({
      id: 'p_unconnected',
      full_name: 'Orson Isolated',
      branch: 'isolated',
      birth_year: 1820,
      death_year: 1890,
      primary_place_id: 'pl_cleveland',
      event_count: 1,
    }),
    makePerson({
      id: 'p_living_secret',
      full_name: 'Jordan SecretLiving',
      branch: 'mercer',
      is_living: true,
      birth_year: 1998,
      death_year: null,
      primary_place_id: 'pl_grand_rapids',
      portrait_url: 'media/secret-living.jpg',
      event_count: 2,
    }),
  ];

  const kinship: KinshipEdge[] = [
    { from: 'p_g1_a', to: 'p_g1_b', relation: 'spouse' },
    { from: 'p_g1_a', to: 'p_g2_a', relation: 'parent' },
    { from: 'p_g1_b', to: 'p_g2_a', relation: 'parent' },
    { from: 'p_g2_sib', to: 'p_g1_a', relation: 'child' },
    { from: 'p_g1_a', to: 'p_g2_c', relation: 'parent' },
    { from: 'p_g2_a', to: 'p_g2_b', relation: 'spouse' },
    { from: 'p_g2_a', to: 'p_g3_a', relation: 'parent' },
    { from: 'p_g2_b', to: 'p_g3_a', relation: 'parent' },
    { from: 'p_g3_a', to: 'p_g3_b', relation: 'spouse' },
    { from: 'p_g3_a', to: 'p_g4_a', relation: 'parent' },
    { from: 'p_g3_b', to: 'p_g4_a', relation: 'parent' },
    { from: 'p_g3_a', to: 'p_g4_single_parent', relation: 'parent' },
    { from: 'p_g4_a', to: 'p_living_secret', relation: 'parent' },
  ];

  const spans: ResidenceSpan[] = [
    {
      id: 'sp_1',
      person_id: 'p_g2_a',
      place_id: 'pl_albany',
      time_min: 1785,
      time_max: 1805,
      start_year: 1785,
      end_year: 1805,
      confidence_tier: 'Confirmed',
      from_event_id: 'e1',
      to_event_id: 'e2',
    },
    {
      id: 'sp_2',
      person_id: 'p_g2_a',
      place_id: 'pl_cleveland',
      time_min: 1805,
      time_max: 1848,
      start_year: 1805,
      end_year: 1848,
      confidence_tier: 'Confirmed',
      from_event_id: 'e2',
      to_event_id: 'e3',
    },
    {
      id: 'sp_2_dup',
      person_id: 'p_g2_a',
      place_id: 'pl_cleveland',
      time_min: 1805,
      time_max: 1848,
      start_year: 1805,
      end_year: 1848,
      confidence_tier: 'Confirmed',
      from_event_id: 'e2',
      to_event_id: 'e3',
    },
    {
      id: 'sp_3',
      person_id: 'p_g3_a',
      place_id: 'pl_cleveland',
      time_min: 1812,
      time_max: 1838,
      start_year: 1812,
      end_year: 1838,
      confidence_tier: 'Confirmed',
      from_event_id: 'e3',
      to_event_id: 'e4',
    },
    {
      id: 'sp_4',
      person_id: 'p_g3_a',
      place_id: 'pl_grand_rapids',
      time_min: 1838,
      time_max: 1888,
      start_year: 1838,
      end_year: 1888,
      confidence_tier: 'Confirmed',
      from_event_id: 'e4',
      to_event_id: 'e5',
    },
    {
      id: 'sp_living',
      person_id: 'p_living_secret',
      place_id: 'pl_grand_rapids',
      time_min: 1998,
      time_max: 2025,
      start_year: 1998,
      end_year: 2025,
      confidence_tier: 'Confirmed',
      from_event_id: 'e6',
      to_event_id: 'e6',
    },
  ];

  const events: ArchiveEvent[] = [
    makeEvent({
      id: 'e1',
      title: 'Settlement in the Hudson and Albany River Valley Colony',
      scope: 'family',
      category: 'migration',
      event_kind: 'residence_anchor',
      year: 1765,
      place_id: 'pl_albany',
      participants: [{ person_id: 'p_g1_a', role: 'principal' }],
    }),
    makeEvent({
      id: 'e2',
      title: 'Mercer–Lindqvist Union in Cleveland',
      scope: 'family',
      category: 'family_milestone',
      year: 1805,
      place_id: 'pl_cleveland',
      severity_rank: 4,
      participants: [
        { person_id: 'p_g2_a', role: 'principal' },
        { person_id: 'p_g2_b', role: 'principal' },
      ],
    }),
    makeEvent({
      id: 'e2_move',
      title: 'Benjamin Moves to Ohio',
      scope: 'family',
      category: 'migration',
      event_kind: 'residence_anchor',
      year: 1805,
      place_id: 'pl_cleveland',
      participants: [{ person_id: 'p_g2_a', role: 'principal' }],
    }),
    makeEvent({
      id: 'e3',
      title: 'Move West to Michigan Territory',
      scope: 'national',
      category: 'migration',
      year: 1838,
      place_id: 'pl_grand_rapids',
      severity_rank: 5,
      participants: [{ person_id: 'p_g3_a', role: 'principal' }],
    }),
    makeEvent({
      id: 'e_peak_2',
      title: 'National Civic Charter',
      scope: 'national',
      year: 1842,
      place_id: 'pl_dc',
      severity_rank: 5,
      participants: [{ person_id: 'p_g2_a', role: 'principal' }],
    }),
    makeEvent({
      id: 'e_macro',
      title: 'Regional Canal Opening',
      scope: 'global',
      year: 1825,
      place_id: 'pl_albany',
      participants: [],
    }),
    makeEvent({
      id: 'e4',
      title: 'Living Person Private Birthday',
      scope: 'personal',
      year: 1998,
      place_id: 'pl_grand_rapids',
      participants: [{ person_id: 'p_living_secret', role: 'principal' }],
    }),
  ];

  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 1,
        events: events.length,
        residence_spans: spans.length,
        places: places.length,
        sources: 0,
      },
    },
    people,
    events,
    residence_spans: spans,
    places,
    place_ancestors: {
      pl_norwich: ['pl_country_uk'],
      pl_cleveland: ['pl_state_oh', 'pl_country_us'],
      pl_grand_rapids: ['pl_state_mi', 'pl_country_us'],
      pl_dc: ['pl_country_us'],
    },
    kinship,
    sources: [],
  };
}

describe('Archival Wall Prints engine (@kinloom/core/prints)', () => {
  const ALL_PRESETS: readonly ArchivalWallPrintPreset[] = ARCHIVAL_WALL_PRINT_PRESETS.map((p) => p.id);

  it('renders valid, self-contained SVG across all 5 presets and strictly redacts living people', () => {
    const bundle = makeMultiGenBundle();

    // Default options call (no 2nd argument)
    const defaultResult = renderArchivalWallPrint(bundle);
    expect(defaultResult.preset).toBe('spacetime-tapestry');
    expect(defaultResult.svg).toContain('ORIGIN INSET');
    expect(defaultResult.svg).toContain('paperGrain');

    for (const preset of ALL_PRESETS) {
      const result = renderArchivalWallPrint(bundle, {
        preset,
        mediaBaseUrl: 'https://archive.example.org/kinloom/',
        portraitDataUris: { p_g1_b: 'data:image/jpeg;base64,BB==' },
        placePhotoDataUris: { pl_grand_rapids: 'data:image/jpeg;base64,CC==' },
      });

      expect(result.preset).toBe(preset);
      expect(result.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(result.svg.trim().endsWith('</svg>')).toBe(true);
      expect(result.svg).toContain('Kinloom');
      expect(result.svg).toContain('Arthur Mercer');
      expect(result.svg).toContain('Benjamin Mercer');

      // Privacy invariant: living person's name, id, portrait, and private event NEVER leak
      expect(result.svg).not.toContain('Jordan SecretLiving');
      expect(result.svg).not.toContain('p_living_secret');
      expect(result.svg).not.toContain('secret-living.jpg');
      expect(result.svg).not.toContain('Living Person Private Birthday');

      expect(result.stats.peopleCount).toBe(11);
      expect(result.stats.redactedCount).toBe(1);
      expect(result.stats.generationsCount).toBeGreaterThanOrEqual(4);
      expect(result.stats.placesCount).toBe(11);
      expect(result.stats.spansCount).toBe(5);
      expect(result.stats.portraitsCount).toBe(4);
    }

    // Verify subpath-safe mediaBaseUrl resolution for root-relative /media/... URLs
    const preparedSubpath = preparePrintArchive(bundle, { mediaBaseUrl: '/kinloom' });
    expect(preparedSubpath.byId.get('p_g1_a')?.portraitHref).toBe('/kinloom/media/arthur.jpg');
    expect(preparedSubpath.placeFrieze.some((f) => f.photoHref === '/kinloom/media/albany.jpg')).toBe(true);
    // Already prefixed URLs are not double-prefixed
    const preparedAlreadyPrefixed = preparePrintArchive(
      {
        ...bundle,
        people: bundle.people.map((p) =>
          p.id === 'p_g1_a' ? { ...p, portrait_url: '/kinloom/media/arthur.jpg' } : p
        ),
      },
      { mediaBaseUrl: '/kinloom' }
    );
    expect(preparedAlreadyPrefixed.byId.get('p_g1_a')?.portraitHref).toBe('/kinloom/media/arthur.jpg');
  });

  it('dynamically clusters >8 regions chronologically without an OTHER REGIONS catch-all and smooths brief excursions', () => {
    const base = makeMultiGenBundle();
    const extraPlaces: Place[] = [];
    const extraPeople: Person[] = [];
    const extraKinship: KinshipEdge[] = [];
    const extraSpans: ResidenceSpan[] = [];

    for (let i = 1; i <= 10; i += 1) {
      extraPlaces.push(
        makePlace({
          id: `pl_reg_${i}`,
          name: `Region ${i}`,
          full_name: `Region ${i}`,
          place_type: 'state',
          lat: 35 + i,
          lng: -90 + i,
        })
      );
      extraPeople.push(
        makePerson({
          id: `p_extra_${i}`,
          full_name: `Pat Extra${i}`,
          branch: `branch_${i}`,
          birth_year: 1750 + i * 10,
          death_year: 1810 + i * 10,
          primary_place_id: `pl_reg_${i}`,
        })
      );
      extraKinship.push({ from: 'p_g1_a', to: `p_extra_${i}`, relation: 'parent' });
    }
    // Brief 2-year distant schooling excursion spike on p_extra_8 (Band 8 -> Band 1 -> Band 8)
    extraSpans.push(
      {
        id: 'sp_exc_1',
        person_id: 'p_extra_8',
        place_id: 'pl_reg_8',
        time_min: 1830,
        time_max: 1850,
        start_year: 1830,
        end_year: 1850,
        confidence_tier: 'Confirmed',
        from_event_id: 'e1',
        to_event_id: 'e2',
      },
      {
        id: 'sp_exc_spike',
        person_id: 'p_extra_8',
        place_id: 'pl_norwich',
        time_min: 1850,
        time_max: 1852,
        start_year: 1850,
        end_year: 1852,
        confidence_tier: 'Confirmed',
        from_event_id: 'e2',
        to_event_id: 'e3',
      },
      {
        id: 'sp_exc_return',
        person_id: 'p_extra_8',
        place_id: 'pl_reg_8',
        time_min: 1852,
        time_max: 1890,
        start_year: 1852,
        end_year: 1890,
        confidence_tier: 'Confirmed',
        from_event_id: 'e3',
        to_event_id: 'e4',
      }
    );
    extraKinship.push({ from: 'p_extra_1', to: 'p_extra_2', relation: 'spouse' });

    const expanded: ArchiveBundle = {
      ...base,
      places: [...base.places, ...extraPlaces],
      people: [...base.people, ...extraPeople],
      kinship: [...base.kinship, ...extraKinship],
      residence_spans: [...base.residence_spans, ...extraSpans],
    };

    const prepared = preparePrintArchive(expanded, {
      branchLabels: { mercer: 'Mercer Direct' },
    });
    expect(prepared.placeBands.length).toBeLessThanOrEqual(8);
    expect(prepared.placeBands.some((b) => b.title === 'OTHER REGIONS')).toBe(false);
    expect(prepared.branches.length).toBeLessThanOrEqual(6);
    expect(prepared.branches.some((b) => b.key === 'allied')).toBe(true);
    // Brief 2-year distant spike is smoothed cleanly into a single segment
    expect(prepared.trajectories.get('p_extra_8')?.segments.length).toBe(1);

    const roll = renderArchivalWallPrint(expanded, { preset: 'canterbury-roll' });
    expect(roll.svg).toContain('Pat Extra1');
  });

  it('supports focalPersonId switching, poster size overrides, and portrait/event toggles', () => {
    const bundle = makeMultiGenBundle();

    const astrolabeDefault = renderArchivalWallPrint(bundle, {
      preset: 'celestial-astrolabe',
    });
    const astrolabeCustom = renderArchivalWallPrint(bundle, {
      preset: 'celestial-astrolabe',
      focalPersonId: 'p_g3_a',
      size: '48x30',
      includePortraits: false,
      includeEvents: false,
    });

    expect(astrolabeCustom.widthPx).toBe(4800);
    expect(astrolabeCustom.heightPx).toBe(3000);
    expect(astrolabeCustom.physicalSize).toBe('48x30');
    expect(astrolabeCustom.stats.portraitsCount).toBe(0);
    expect(astrolabeCustom.svg).not.toBe(astrolabeDefault.svg);
    expect(astrolabeCustom.svg).not.toContain('<image ');

    const spacetimeNoExtras = renderArchivalWallPrint(bundle, {
      preset: 'spacetime-tapestry',
      includePortraits: false,
      includeEvents: false,
    });
    expect(spacetimeNoExtras.svg).not.toContain('data-qa-label="event"');
    expect(spacetimeNoExtras.svg).not.toContain('ARCHIVAL PLACE GALLERY');
  });

  it('handles empty and living-only archives gracefully across all 5 presets', () => {
    const livingOnly: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: 1,
          living_redacted: 1,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [makePerson({ id: 'p_only_living', full_name: 'Hidden Living', is_living: true })],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    const completelyEmpty: ArchiveBundle = {
      ...livingOnly,
      meta: { ...livingOnly.meta, counts: { ...livingOnly.meta.counts, people: 0, living_redacted: 0 } },
      people: [],
    };

    for (const preset of ALL_PRESETS) {
      const res = renderArchivalWallPrint(livingOnly, { preset });
      expect(res.stats.peopleCount).toBe(0);
      expect(res.stats.redactedCount).toBe(1);
      expect(res.svg).toContain('excluded for archival privacy');
      expect(res.svg).not.toContain('Hidden Living');

      const emptyRes = renderArchivalWallPrint(completelyEmpty, { preset });
      expect(emptyRes.svg).toContain('Add documented ancestors');
    }
  });

  it('handles minimal single-person archive and svgHelper formatting edge cases including dignified titles', () => {
    const minimal: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: 1,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [makePerson({ id: 'p_solo', full_name: 'Solo Ancestor' })],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    for (const preset of ALL_PRESETS) {
      const res = renderArchivalWallPrint(minimal, { preset });
      expect(res.stats.peopleCount).toBe(1);
      expect(res.svg).toContain('Solo Ancestor');
    }

    expect(getArchivalWallPrintPresetMeta('spacetime-tapestry').plateNumber).toBe('V');
    expect(romanNumeral(0)).toBe('0');
    expect(romanNumeral(14)).toBe('XIV');
    expect(initials('')).toBe('?');
    expect(initials('Madonna')).toBe('MA');
    expect(initials('Col. Arthur Mercer')).toBe('AM');
    expect(shortName('John Jacob Jingleheimer Schmidt', 20)).toBe('John J. J. Schmidt');
    expect(shortName('John Jacob Jingleheimer Schmidt', 14)).toBe('John Schmidt');
    expect(shortName('Bartholomew Alexander Featherstonehaugh', 14)).toContain('…');
    expect(shortName('Alexandria Featherstonehaugh', 12)).toContain('…');
    // Archive titles must NEVER be abbreviated into initials like "The L. & T. F. Archive"
    expect(shortName('The Lincoln & Todd Family Archive', 28)).not.toContain('L.');
    expect(shortName('The Lincoln & Todd Family Archive', 28)).toContain('Lincoln');
    expect(shortTitle('Superlongunbrokenwordtitle', 12)).toContain('…');
    expect(formatLifespan(1850, 1850, false, false)).toBe('1850');
    expect(formatLifespan(1850, null, true, false)).toBe('c.\u00A01850–?');
    expect(formatLifespan(null, 1900, false, true)).toBe('?–c.\u00A01900');
    expect(formatLifespan(null, null, false, false)).toBe('Dates unrecorded');
    expect(formatYearSpan(1850, 1850)).toBe('1850');
    expect(formatYearSpan(1850, null)).toBe('From 1850');
    expect(formatYearSpan(null, 1900)).toBe('Until 1900');
    expect(formatYearSpan(null, null)).toBe('Undated Archive');
    expect(formatBranchTitle('')).toBe('Family Line');
    expect(formatBranchTitle('todd_edwards')).toBe('Todd Edwards');
  });

  it('handles dense 320-year multi-era archive with crowding, tie-breakers, and partial place/date metadata', () => {
    const places: Place[] = [
      makePlace({
        id: 'pl_zero',
        name: 'Zero Island',
        full_name: 'Zero Island',
        place_type: 'town',
        lat: 0,
        lng: 0,
      }),
      makePlace({
        id: 'pl_state_a',
        name: 'Massachusetts',
        full_name: 'Massachusetts, USA',
        place_type: 'state',
        lat: 42.3,
        lng: -71.0,
      }),
      makePlace({
        id: 'pl_orphan_parent',
        name: 'Lost Town',
        full_name: 'Lost Town',
        place_type: 'town',
        parent_id: 'pl_missing',
        lat: 41.0,
        lng: -72.0,
      }),
      makePlace({
        id: 'pl_boston',
        name: 'Boston',
        full_name: 'Boston, MA',
        place_type: 'town',
        parent_id: 'pl_state_a',
        lat: 42.36,
        lng: -71.05,
        photo_url: 'boston.jpg',
      }),
      makePlace({
        id: 'pl_state_b',
        name: 'Illinois',
        full_name: 'Illinois, USA',
        place_type: 'state',
        lat: 40.0,
        lng: -89.0,
      }),
      makePlace({
        id: 'pl_chicago',
        name: 'Chicago',
        full_name: 'Chicago, IL',
        place_type: 'town',
        parent_id: 'pl_state_b',
        lat: 41.88,
        lng: -87.63,
        photo_url: '   ',
      }),
    ];

    const people: Person[] = [
      makePerson({
        id: 'p_root',
        full_name: 'Elder Founder',
        branch: 'alpha',
        birth_year: 1640,
        death_year: 1710,
        primary_place_id: 'pl_boston',
        portrait_url: 'elder.jpg',
        event_count: 10,
      }),
      makePerson({
        id: 'p_root_sp',
        full_name: 'Mary Founder',
        branch: 'beta',
        birth_year: 1644,
        death_year: 1715,
        primary_place_id: 'pl_boston',
        portrait_url: '   ',
        event_count: 5,
      }),
      makePerson({
        id: 'p_g2_1',
        full_name: 'GenTwo One',
        branch: 'alpha',
        birth_year: 1670,
        death_year: 1740,
        primary_place_id: 'pl_boston',
        portrait_url: 'g2_1.jpg',
      }),
      makePerson({
        id: 'p_g2_2',
        full_name: 'GenTwo Two',
        branch: 'alpha',
        birth_year: 1672,
        death_year: 1742,
        primary_place_id: 'pl_boston',
        portrait_url: 'g2_2.jpg',
      }),
      makePerson({
        id: 'p_g2_3',
        full_name: 'GenTwo Three',
        branch: 'beta',
        birth_year: 1674,
        death_year: 1744,
        primary_place_id: 'pl_orphan_parent',
      }),
      makePerson({
        id: 'p_g2_4',
        full_name: 'GenTwo Four',
        branch: 'gamma',
        birth_year: 1676,
        death_year: 1746,
        primary_place_id: 'pl_zero',
      }),
      makePerson({
        id: 'p_g2_5',
        full_name: 'GenTwo Five',
        branch: 'alpha',
        birth_year: 1678,
        death_year: 1748,
        primary_place_id: 'pl_chicago',
      }),
      makePerson({
        id: 'p_g3_1',
        full_name: 'GenThree One',
        branch: 'alpha',
        birth_year: 1710,
        death_year: 1790,
        primary_place_id: 'pl_chicago',
        portrait_url: 'g3_1.jpg',
      }),
      makePerson({
        id: 'p_g3_2',
        full_name: 'GenThree Two',
        branch: 'alpha',
        birth_year: 1712,
        death_year: 1792,
        primary_place_id: 'pl_chicago',
        portrait_url: 'g3_2.jpg',
      }),
      makePerson({
        id: 'p_g3_3',
        full_name: 'GenThree Three',
        branch: 'beta',
        birth_year: 1714,
        death_year: 1794,
        primary_place_id: 'pl_chicago',
      }),
      makePerson({
        id: 'p_g3_4',
        full_name: 'GenThree Four',
        branch: 'beta',
        birth_year: 1716,
        death_year: 1796,
        primary_place_id: 'pl_chicago',
      }),
      makePerson({
        id: 'p_g3_5',
        full_name: 'GenThree Five',
        branch: 'gamma',
        birth_year: 1718,
        death_year: 1798,
        primary_place_id: 'pl_chicago',
      }),
      makePerson({
        id: 'p_g3_6',
        full_name: 'GenThree Six',
        branch: 'gamma',
        birth_year: 1720,
        death_year: 1800,
        primary_place_id: 'pl_chicago',
      }),
      makePerson({
        id: 'p_g4_modern',
        full_name: 'Modern Descendant',
        branch: 'alpha',
        birth_year: 1890,
        death_year: 1960,
        primary_place_id: 'pl_chicago',
      }),
      makePerson({
        id: 'p_nodates',
        full_name: 'Undated Relative',
        branch: 'alpha',
        birth_year: null,
        death_year: null,
        primary_place_id: 'pl_missing',
      }),
    ];

    const kinship: KinshipEdge[] = [
      { from: 'p_root', to: 'p_root_sp', relation: 'spouse' },
      { from: 'p_root', to: 'p_g2_1', relation: 'parent' },
      { from: 'p_root', to: 'p_g2_2', relation: 'parent' },
      { from: 'p_root', to: 'p_g2_3', relation: 'parent' },
      { from: 'p_root', to: 'p_g2_4', relation: 'parent' },
      { from: 'p_root', to: 'p_g2_5', relation: 'parent' },
      { from: 'p_g2_1', to: 'p_g3_1', relation: 'parent' },
      { from: 'p_g2_1', to: 'p_g3_2', relation: 'parent' },
      { from: 'p_g2_1', to: 'p_g3_3', relation: 'parent' },
      { from: 'p_g2_1', to: 'p_g3_4', relation: 'parent' },
      { from: 'p_g2_1', to: 'p_g3_5', relation: 'parent' },
      { from: 'p_g2_1', to: 'p_g3_6', relation: 'parent' },
      { from: 'p_g3_1', to: 'p_g4_modern', relation: 'parent' },
    ];

    const spans: ResidenceSpan[] = [
      {
        id: 'sp_null',
        person_id: 'p_g2_1',
        place_id: 'pl_boston',
        time_min: 1680,
        time_max: 1700,
        start_year: null,
        end_year: 1700,
        confidence_tier: 'Confirmed',
        from_event_id: 'e1',
        to_event_id: 'e2',
      },
      {
        id: 'sp_a',
        person_id: 'p_g2_1',
        place_id: 'pl_boston',
        time_min: 1680,
        time_max: 1700,
        start_year: 1680,
        end_year: 1700,
        confidence_tier: 'Confirmed',
        from_event_id: 'e1',
        to_event_id: 'e2',
      },
      {
        id: 'sp_b',
        person_id: 'p_g2_1',
        place_id: 'pl_chicago',
        time_min: 1700,
        time_max: 1740,
        start_year: 1700,
        end_year: 1740,
        confidence_tier: 'Confirmed',
        from_event_id: 'e2',
        to_event_id: 'e3',
      },
    ];

    const events: ArchiveEvent[] = [
      makeEvent({
        id: 'ev_undated',
        title: 'Undated Notice',
        year: null,
        place_id: 'pl_boston',
        participants: [{ person_id: 'p_g2_1', role: 'principal' }],
      }),
      makeEvent({
        id: 'ev_move_same',
        title: 'Move Same Year as Span',
        category: 'migration',
        year: 1700,
        place_id: 'pl_chicago',
        participants: [{ person_id: 'p_g2_1', role: 'principal' }],
      }),
      makeEvent({
        id: 'ev_before_birth',
        title: 'Early Family Charter Before Birth',
        scope: 'national',
        year: 1650,
        place_id: 'pl_boston',
        participants: [{ person_id: 'p_g2_1', role: 'principal' }],
      }),
      makeEvent({
        id: 'ev_long_note',
        title: 'Very Long Historical Milestone Event Title Spanning Many Words For Wrapping',
        scope: 'national',
        year: 1660,
        place_id: 'pl_boston',
        severity_rank: 5,
        participants: [{ person_id: 'p_root', role: 'principal' }],
      }),
      ...Array.from({ length: 14 }, (_, idx) =>
        makeEvent({
          id: `ev_dense_${idx}`,
          title: `Historical Turning Point ${idx + 1}`,
          scope: idx % 2 === 0 ? 'national' : 'family',
          year: 1680 + idx * 18,
          place_id: idx % 2 === 0 ? 'pl_boston' : 'pl_chicago',
          severity_rank: 3,
          participants: [{ person_id: 'p_g2_1', role: 'principal' }],
        })
      ),
    ];

    const denseBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: spans.length,
          places: places.length,
          sources: 0,
        },
      },
      people,
      events,
      residence_spans: spans,
      places,
      place_ancestors: { pl_boston: ['pl_state_a'], pl_chicago: ['pl_state_b'] },
      kinship,
      sources: [],
    };

    for (const preset of ALL_PRESETS) {
      const res = renderArchivalWallPrint(denseBundle, { preset });
      expect(res.svg).toContain('<svg');
      expect(res.svg).toContain('Elder Founder');
      expect(res.svg).toContain('Modern Descendant');
    }
  });
  it('selects Abraham Lincoln & Mary Ann Todd as focal union on the Lincoln demo archive with 8 clean bands', () => {
    const demoPath = path.resolve(process.cwd(), 'examples/demo/public/data/archive.json');
    const demoBundle = JSON.parse(fs.readFileSync(demoPath, 'utf8')) as ArchiveBundle;
    const prepared = preparePrintArchive(demoBundle, {
      archiveTitle: 'The Lincoln & Todd Family Archive',
    });
    expect(prepared.focalPerson?.fullName).toBe('Abraham Lincoln');
    expect(prepared.focalSpouse?.fullName).toBe('Mary Ann Todd');
    expect(prepared.placeBands.length).toBe(8);
    expect(prepared.placeBands.some((b) => b.title === 'OTHER REGIONS')).toBe(false);
    expect(prepared.placeFrieze.length).toBe(8);

    const rendered = renderArchivalWallPrint(demoBundle, {
      preset: 'spacetime-tapestry',
      archiveTitle: 'The Lincoln & Todd Family Archive',
    });
    expect(rendered.svg).toContain('THE LINCOLN &amp; TODD FAMILY ARCHIVE');
    expect(rendered.svg).toContain('ORIGIN INSET');
    expect(rendered.svg).toContain('Farm at Little Pigeon Creek');
    expect(rendered.svg).not.toContain('The L. &amp; T. F. Archive');
  });
  it('covers short-span archives, country-level spans, undated place photos, and duplicate marriage events', () => {
    const base = makeMultiGenBundle();
    const extraEvents: ArchiveEvent[] = [
      makeEvent({
        id: 'e_dup_marr',
        title: 'Duplicate Union Record',
        scope: 'family',
        category: 'family_milestone',
        year: 1805,
        place_id: null,
        participants: [
          { person_id: 'p_g2_b', role: 'principal' },
          { person_id: 'p_g2_a', role: 'principal' },
        ],
      }),
      makeEvent({
        id: 'e_noplace_noperson',
        title: 'Regional Charter',
        scope: 'national',
        year: 1854,
        place_id: null,
        severity_rank: 5,
        participants: [],
      }),
    ];
    const extraSpans: ResidenceSpan[] = [
      {
        id: 'sp_country_only',
        person_id: 'p_g2_a',
        place_id: 'pl_country_us',
        time_min: 1810,
        time_max: 1820,
        start_year: 1810,
        end_year: null,
        confidence_tier: 'Confirmed',
        from_event_id: 'e1',
        to_event_id: 'e2',
      },
    ];
    const extraPlaces: Place[] = [
      makePlace({
        id: 'pl_undated_photo',
        name: 'Old Mill',
        full_name: 'Old Mill',
        place_type: 'town',
        lat: 40.3,
        lng: -82.8,
        photo_url: '/media/mill.jpg',
        photo_caption:
          'A very long descriptive archival caption exceeding thirty-two characters without commas',
      }),
    ];
    const augBundle: ArchiveBundle = {
      ...base,
      places: [...base.places, ...extraPlaces],
      events: [...base.events, ...extraEvents],
      residence_spans: [...base.residence_spans, ...extraSpans],
    };
    const res = renderArchivalWallPrint(augBundle, { preset: 'spacetime-tapestry' });
    expect(res.svg).toContain('Old Mill');

    // Short 50-year archive (gridStep = 5, compact era bands)
    const shortBundle: ArchiveBundle = {
      ...base,
      people: [
        makePerson({
          id: 'p_s1',
          full_name: 'Short One',
          birth_year: 1900,
          death_year: 1945,
          primary_place_id: 'pl_albany',
          event_count: 5,
        }),
        makePerson({
          id: 'p_s2',
          full_name: 'Short Two',
          birth_year: 1902,
          death_year: 1950,
          primary_place_id: 'pl_cleveland',
          event_count: 4,
        }),
      ],
      kinship: [{ from: 'p_s1', to: 'p_s2', relation: 'spouse' }],
      residence_spans: [],
      events: [
        makeEvent({
          id: 'ev_s1',
          title: 'Founding',
          scope: 'national',
          year: 1915,
          place_id: 'pl_albany',
          severity_rank: 5,
          participants: [{ person_id: 'p_s1', role: 'principal' }],
        }),
        makeEvent({
          id: 'ev_s2',
          title: 'Milestone',
          scope: 'national',
          year: 1927,
          place_id: 'pl_cleveland',
          severity_rank: 5,
          participants: [{ person_id: 'p_s1', role: 'principal' }],
        }),
      ],
    };
    const shortRes = renderArchivalWallPrint(shortBundle, { preset: 'spacetime-tapestry' });
    expect(shortRes.svg).toContain('1905');
  });
});

describe('Plate I Canterbury Roll barycenter, multi-spouse, and marginalia invariants', () => {
  it('renders 3-spouse clusters, dense 13+ rows, wrapped scholarly marginalia, and single-word long names cleanly', () => {
    const places: Place[] = [
      makePlace({
        id: 'pl_long_name',
        name: 'Saint Bartholomew-upon-Thames Parish',
        full_name: 'Saint Bartholomew-upon-Thames Parish, England',
        place_type: 'town',
      }),
    ];

    const people: Person[] = [
      makePerson({
        id: 'p_g1_left',
        full_name: 'Edmund Aldridge',
        branch: 'aldridge',
        birth_year: 1700,
        death_year: 1770,
        portrait_url: 'edmund.jpg',
      }),
      makePerson({
        id: 'p_g1_right',
        full_name: 'Beatrice Holloway',
        branch: 'holloway',
        birth_year: 1704,
        death_year: 1775,
      }),
      // Gen 2: 3-person spouse cluster (hub married to 2 spouses) + 11 extra siblings = 14 people
      makePerson({
        id: 'p_hub',
        full_name: 'Nathaniel Aldridge',
        branch: 'aldridge',
        birth_year: 1735,
        death_year: 1808,
        portrait_url: 'nat.jpg',
        event_count: 10,
      }),
      makePerson({
        id: 'p_sp1',
        full_name: 'Margaret Holloway',
        branch: 'holloway',
        birth_year: 1738,
        death_year: 1775,
        portrait_url: 'marg.jpg',
      }),
      makePerson({
        id: 'p_sp2',
        full_name: 'Catherine Whitfield',
        branch: 'whitfield',
        birth_year: 1742,
        death_year: 1815,
      }),
      makePerson({
        id: 'p_mononym',
        full_name: 'Bartholomewandersonson',
        branch: 'aldridge',
        birth_year: 1740,
        death_year: 1805,
      }),
      ...Array.from({ length: 10 }, (_, idx) =>
        makePerson({
          id: `p_dense_${idx}`,
          full_name: `Sibling Number${idx + 1} Aldridge`,
          branch: idx % 2 === 0 ? 'aldridge' : 'holloway',
          birth_year: 1741 + idx,
          death_year: 1810 + idx,
          portrait_url: idx % 3 === 0 ? `sib${idx}.jpg` : null,
        })
      ),
      // Gen 3 child of focal hub + sp1
      makePerson({
        id: 'p_child',
        full_name: 'Jonathan Aldridge',
        branch: 'aldridge',
        birth_year: 1768,
        death_year: 1842,
      }),
      // Gen 3 child of sp2 alone (single-parent ribbon)
      makePerson({
        id: 'p_stepchild',
        full_name: 'Clara Whitfield',
        branch: 'whitfield',
        birth_year: 1770,
        death_year: 1845,
      }),
    ];

    const kinship: KinshipEdge[] = [
      { from: 'p_g1_left', to: 'p_hub', relation: 'parent' },
      { from: 'p_g1_right', to: 'p_sp1', relation: 'parent' },
      { from: 'p_hub', to: 'p_sp1', relation: 'spouse' },
      { from: 'p_hub', to: 'p_sp2', relation: 'spouse' },
      { from: 'p_g1_left', to: 'p_mononym', relation: 'parent' },
      ...Array.from({ length: 10 }, (_, idx) => ({
        from: 'p_g1_left',
        to: `p_dense_${idx}`,
        relation: 'parent' as const,
      })),
      { from: 'p_hub', to: 'p_child', relation: 'parent' },
      { from: 'p_sp1', to: 'p_child', relation: 'parent' },
      { from: 'p_sp2', to: 'p_stepchild', relation: 'parent' },
    ];

    const events: ArchiveEvent[] = [
      makeEvent({
        id: 'ev_long_summary',
        title: 'Founding Charter',
        summary:
          'Nathaniel Aldridge established the riverfront mill and stone granary along the valley creek, welcoming settlers from neighboring parishes and recording the family charter in full across five generations of local stewards.',
        scope: 'national',
        year: 1760,
        place_id: 'pl_long_name',
        severity_rank: 5,
        participants: [{ person_id: 'p_hub', role: 'principal' }],
      }),
      makeEvent({
        id: 'ev_no_place',
        title: 'Winter Crossing of the Ridge',
        summary:
          'The extended household crossed the ridge in November 1782. They settled permanently beside the spring before winter arrived and built a timber cabin.',
        scope: 'family',
        year: 1782,
        place_id: null,
        severity_rank: 4,
        participants: [{ person_id: 'p_hub', role: 'principal' }],
      }),
      makeEvent({
        id: 'ev_clean_sentence_overflow',
        title: 'Parish Grant',
        summary:
          'Jonathan Aldridge signed the parish deed in 1812 after decades of farming. He later endowed the schoolhouse on North Road. Additional remarks follow here to overflow five lines cleanly.',
        scope: 'family',
        year: 1812,
        place_id: 'pl_long_name',
        severity_rank: 4,
        participants: [{ person_id: 'p_child', role: 'principal' }],
      }),
    ];

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: 0,
          places: places.length,
          sources: 0,
        },
      },
      people,
      events,
      residence_spans: [],
      places,
      place_ancestors: {},
      kinship,
      sources: [],
    };

    const res = renderArchivalWallPrint(bundle, {
      preset: 'canterbury-roll',
      focalPersonId: 'p_hub',
    });

    expect(res.svg).toContain('Nathaniel Aldridge');
    expect(res.svg).toContain('Margaret');
    expect(res.svg).toContain('Holloway');
    expect(res.svg).toContain('Catherine');
    expect(res.svg).toContain('Whitfield');
    expect(res.svg).toContain('1782 · CHRONICLE');
    expect(res.svg).toContain('SAINT BARTHOLOMEW-U…');
    expect(res.svg).toContain('feTurbulence');
  });
});

describe('145-person 7-generation stress topology, typographic craft, and preparedArchive reuse', () => {
  it('renders all 5 plates cleanly on a 145-person multi-marriage hyphenated-name stress archive and reuses preparedArchive identically', () => {
    const places: Place[] = [
      makePlace({
        id: 'pl_nl',
        name: 'Netherlands',
        full_name: 'Netherlands',
        place_type: 'country',
        lat: 52.1,
        lng: 4.5,
      }),
      makePlace({
        id: 'pl_leiden',
        name: 'Leiden',
        full_name: 'Leiden, Netherlands',
        place_type: 'town',
        parent_id: 'pl_nl',
        lat: 52.16,
        lng: 4.49,
      }),
      makePlace({
        id: 'pl_mi',
        name: 'Michigan',
        full_name: 'Michigan, USA',
        place_type: 'state',
        lat: 43.0,
        lng: -85.6,
      }),
      makePlace({
        id: 'pl_hudsonville',
        name: 'Hudsonville',
        full_name: 'Hudsonville, Michigan',
        place_type: 'town',
        parent_id: 'pl_mi',
        lat: 42.87,
        lng: -85.86,
      }),
      makePlace({
        id: 'pl_holland',
        name: 'Holland',
        full_name: 'Holland, Michigan',
        place_type: 'town',
        parent_id: 'pl_mi',
        lat: 42.79,
        lng: -86.11,
      }),
    ];

    const genSizes = [8, 14, 24, 34, 32, 20, 13];
    const branches = ['alder', 'oakwood', 'vanderbilt', 'leeuwenhoek', 'aldridge', 'vermeer'];
    const people: Person[] = [];
    const kinship: KinshipEdge[] = [];
    const events: ArchiveEvent[] = [];
    const genBuckets: string[][] = [];

    let counter = 0;
    genSizes.forEach((count, gIdx) => {
      const bucket: string[] = [];
      const baseBirth = 1735 + gIdx * 32;
      for (let i = 0; i < count; i += 1) {
        counter += 1;
        const id = `p_stress_${counter}`;
        bucket.push(id);
        const isFocal = gIdx === 3 && i === 0;
        const isFocalSpouse = gIdx === 3 && i === 1;
        people.push(
          makePerson({
            id,
            full_name: isFocal
              ? 'Catherine Elizabeth van der Berg-Alder'
              : isFocalSpouse
                ? 'Hendrikus Johannes VanderBilt-Oakwood'
                : `Person${counter} Margaretha van der Berg-Alder`,
            branch: branches[(counter + gIdx) % branches.length],
            birth_year: baseBirth + (i % 11),
            death_year: baseBirth + 64 + (i % 9),
            birth_edtf: i % 5 === 0 ? `${baseBirth + (i % 11)}~` : String(baseBirth + (i % 11)),
            death_edtf: i % 6 === 0 ? `${baseBirth + 64 + (i % 9)}?` : String(baseBirth + 64 + (i % 9)),
            primary_place_id: gIdx < 2 ? 'pl_leiden' : i % 2 === 0 ? 'pl_holland' : 'pl_hudsonville',
            portrait_url: i % 4 === 0 ? `/media/p_${counter}.jpg` : null,
            event_count: isFocal ? 18 : 2,
          })
        );
      }
      for (let i = 0; i + 1 < bucket.length; i += 2) {
        kinship.push({
          from: bucket[i] as string,
          to: bucket[i + 1] as string,
          relation: 'spouse',
        });
      }
      // Cross-tier and multi-marriage stress edges
      if (bucket.length >= 5) {
        kinship.push({
          from: bucket[0] as string,
          to: bucket[4] as string,
          relation: 'spouse',
        });
      }
      if (gIdx > 0) {
        const prev = genBuckets[gIdx - 1] as string[];
        bucket.forEach((childId, cIdx) => {
          const pIdx = ((cIdx * 2) % Math.max(1, prev.length - 1)) & ~1;
          const p1 = prev[pIdx];
          const p2 = prev[pIdx + 1];
          if (p1) kinship.push({ from: p1, to: childId, relation: 'parent' });
          if (p2 && cIdx % 4 !== 3) kinship.push({ from: p2, to: childId, relation: 'parent' });
        });
      }
      events.push(
        makeEvent({
          id: `ev_stress_${gIdx}`,
          title: `Removal of the "Old Colony" Weaver's Guild (${baseBirth + 20}-${baseBirth + 24})`,
          summary: `In '${String(baseBirth + 20).slice(-2)}, Catherine's household settled "New Groningen" -- establishing weaver's looms across Ottawa County.`,
          scope: gIdx % 2 === 0 ? 'national' : 'family',
          category: 'migration',
          year: baseBirth + 20,
          place_id: gIdx < 2 ? 'pl_leiden' : 'pl_hudsonville',
          severity_rank: 5,
          participants: [{ person_id: bucket[0] as string, role: 'principal' }],
        })
      );
      genBuckets.push(bucket);
    });

    const stressBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: 0,
          places: places.length,
          sources: 0,
        },
      },
      people,
      events,
      residence_spans: [],
      places,
      place_ancestors: {
        pl_leiden: ['pl_nl'],
        pl_hudsonville: ['pl_mi'],
        pl_holland: ['pl_mi'],
      },
      kinship,
      sources: [],
    };

    const options = {
      focalPersonId: genBuckets[3]?.[0],
      archiveTitle: "The van der Berg-Alder & VanderBilt-Oakwood Family's Archive",
    };

    const prepared = preparePrintArchive(stressBundle, options);
    expect(prepared.stats.peopleCount).toBe(145);
    expect(prepared.title).toContain('Family’s Archive');

    for (const presetMeta of ARCHIVAL_WALL_PRINT_PRESETS) {
      const standalone = renderArchivalWallPrint(stressBundle, {
        ...options,
        preset: presetMeta.id,
      });
      const fromPrepared = renderArchivalWallPrint(stressBundle, {
        ...options,
        preset: presetMeta.id,
        preparedArchive: prepared,
      });

      expect(fromPrepared.svg).toBe(standalone.svg);
      expect(standalone.svg).toContain('font-variant-numeric="tabular-nums"');
      expect(standalone.svg).toContain('paint-order="stroke fill"');
      // Lifespan and year spans use true en-dash (U+2013), never double hyphens
      expect(standalone.svg).toContain('–');
      expect(standalone.svg).not.toContain('--');
    }

    // Spacetime Tapestry preserves straight coordinate primes (°, ') on graticules and straight " on scale inches,
    // while Canterbury Roll converts prose quotes/apostrophes into true bookplate curly quotes.
    const tapestry = renderArchivalWallPrint(stressBundle, {
      ...options,
      preset: 'spacetime-tapestry',
      preparedArchive: prepared,
    });
    expect(tapestry.svg).toMatch(/\d+°\d{2}(?:&#39;|')[NSWE]/);
    expect(tapestry.svg).toContain('Minard’s');

    const roll = renderArchivalWallPrint(stressBundle, {
      ...options,
      preset: 'canterbury-roll',
      preparedArchive: prepared,
    });
    expect(roll.svg).toContain('“New');
    expect(roll.svg).toContain('Groningen” —');
    expect(roll.svg).toContain('’55');
    expect(roll.svg).toContain('weaver’s');
  });

  it('wraps multi-word Priestley branch titles and adapts ultra-compact band headers cleanly', () => {
    const people: ArchiveBundle['people'] = [
      makePerson({
        id: 'p_amp_1',
        full_name: 'Hendrik Van der Berg & Alder',
        given_name: 'Hendrik',
        surname: 'Van der Berg & Alder',
        birth_edtf: '1810',
        death_edtf: '1882',
      }),
      makePerson({
        id: 'p_long_1',
        full_name: 'Cornelia Featherstonehaugh Smythe',
        given_name: 'Cornelia',
        surname: 'Featherstonehaugh Smythe',
        birth_edtf: '',
        death_edtf: '',
      }),
    ];
    for (let i = 0; i < 85; i += 1) {
      people.push(
        makePerson({
          id: `p_dense_${i}`,
          full_name: `Willem Bakker ${i + 1}`,
          given_name: `Willem ${i + 1}`,
          surname: 'Bakker',
          birth_edtf: '1820',
          death_edtf: '1890',
        })
      );
    }

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people,
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    const spacious = renderArchivalWallPrint(
      { ...bundle, people: bundle.people.slice(0, 2) },
      { preset: 'priestley-biography', size: '36x24' }
    );
    expect(spacious.svg).toContain('VAN DER BERG &amp;');
    expect(spacious.svg).toContain('ALDER');
    expect(spacious.svg).toContain('FEATHERSTONEHAUGH');

    const ultraCompact = renderArchivalWallPrint(bundle, {
      preset: 'priestley-biography',
      size: '36x24',
    });
    expect(ultraCompact.svg).toContain('1 Life');
  });
  it('singularizes every count label on a sparse 1-life, 1-place, 1-event, 1-span archive across all 5 plates', () => {
    const soloPlace = makePlace({
      id: 'pl_solo',
      name: 'Norwich',
      full_name: 'Norwich, United Kingdom',
      lat: 52.63,
      lng: 1.29,
    });
    const soloPerson = makePerson({
      id: 'p_solo',
      full_name: 'Arthur Mercer',
      branch: 'mercer',
      birth_year: 1810,
      death_year: 1882,
      primary_place_id: 'pl_solo',
      event_count: 1,
    });
    const soloEvent = makeEvent({
      id: 'ev_solo',
      title: 'Settled in Norwich',
      scope: 'family',
      category: 'migration',
      year: 1842,
      place_id: 'pl_solo',
      participants: [{ person_id: 'p_solo', role: 'principal' }],
    });
    const soloSpan: ResidenceSpan = {
      id: 'sp_solo',
      person_id: 'p_solo',
      place_id: 'pl_solo',
      time_min: 1810,
      time_max: 1882,
      start_year: 1810,
      end_year: 1882,
      confidence_tier: 'Confirmed',
      from_event_id: 'ev_solo',
      to_event_id: 'ev_solo',
    };
    const sparseBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-11-30T00:00:00Z',
        counts: {
          people: 1,
          living_redacted: 0,
          events: 1,
          residence_spans: 1,
          places: 1,
          sources: 0,
        },
      },
      people: [soloPerson],
      events: [soloEvent],
      residence_spans: [soloSpan],
      places: [soloPlace],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    const pluralAfterOneRe =
      /\b1\s+(?:[a-z]+\s+)?(generations|places|lives|events|branches|families|people|persons|sources|decades|centuries|years|rings|tracks|strands|migrations|landmarks|milestones|ancestors|descendants|lineages|records|photographs|portraits|spans|residences|arcs|cameos|views)\b/i;

    for (const { id: preset } of ARCHIVAL_WALL_PRINT_PRESETS) {
      const result = renderArchivalWallPrint(sparseBundle, {
        preset,
        archiveTitle: 'The Mercer Archive',
        includePortraits: true,
        includeEvents: true,
      });
      const textOnly = result.svg.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      expect(textOnly, `Un-singularized plural found in ${preset}`).not.toMatch(pluralAfterOneRe);
      if (preset === 'spacetime-tapestry') {
        expect(textOnly).toContain('1 archival place projected from real coordinates');
        expect(textOnly).toContain('DOCUMENTED LIFE');
        expect(textOnly).toContain('HISTORICAL PLACE');
        expect(textOnly).toContain('RESIDENCE SPAN');
        expect(textOnly).toContain('ARCHIVAL EVENT');
        expect(textOnly).toContain(
          'Generated from 1 documented life, 1 place, 1 residence span, 0 migrations, and 1 pinned milestone'
        );
      }
    }
  });

  it('renders a 1,000-person spacetime-tapestry archive deterministically with sub-quadratic latency', () => {
    const makeLargeBundle = (personCount: number): ArchiveBundle => {
      const branches = ['alder', 'mercer', 'bramwell', 'vance', 'hale', 'linden'];
      const givenNames = [
        'Arthur',
        'Clara',
        'Benjamin',
        'Eleanor',
        'Thomas',
        'Hannah',
        'Samuel',
        'Margaret',
        'Edward',
        'Lydia',
      ];
      const surnames = ['Alder', 'Mercer', 'Bramwell', 'Vance', 'Hale', 'Linden'];
      const places: Place[] = Array.from({ length: 6 }, (_, i) =>
        makePlace({
          id: `pl_large_${i}`,
          name: `Region ${i + 1}`,
          full_name: `Region ${i + 1}, Country`,
          place_type: 'state',
          lat: 38.0 + i * 1.5,
          lng: -86.0 + i * 2.2,
        })
      );

      const people: Person[] = [];
      const kinship: KinshipEdge[] = [];
      const spans: ResidenceSpan[] = [];
      for (let i = 0; i < personCount; i += 1) {
        const gen = i % 8;
        const birthYear = 1720 + gen * 25 + ((i * 7) % 20);
        const deathYear = birthYear + 50 + ((i * 11) % 30);
        const branchIdx = i % branches.length;
        const placeId = (places[i % places.length] as Place).id;
        const pid = `p_large_${String(i).padStart(4, '0')}`;
        const given = givenNames[i % givenNames.length] as string;
        const surname = surnames[branchIdx] as string;
        people.push(
          makePerson({
            id: pid,
            full_name: `${given} ${surname} ${i + 1}`,
            given_name: given,
            surname,
            lineage_group: i < 40 ? 'direct' : 'collateral',
            branch: branches[branchIdx],
            birth_year: birthYear,
            death_year: deathYear,
            primary_place_id: placeId,
            portrait_url: i % 15 === 0 ? `/media/${pid}.jpg` : null,
            event_count: (i % 5) + 1,
          })
        );
        if (i >= 2 && i % 2 === 0) {
          kinship.push({
            from: `p_large_${String(i - 2).padStart(4, '0')}`,
            to: pid,
            relation: 'parent',
          });
        }
        if (i >= 1 && i % 4 === 1) {
          kinship.push({
            from: `p_large_${String(i - 1).padStart(4, '0')}`,
            to: pid,
            relation: 'spouse',
          });
        }
        spans.push({
          id: `sp_large_${i}`,
          person_id: pid,
          place_id: placeId,
          time_min: birthYear,
          time_max: deathYear,
          start_year: birthYear,
          end_year: deathYear,
          confidence_tier: 'Confirmed',
          from_event_id: `ev_large_${i % 16}`,
          to_event_id: `ev_large_${i % 16}`,
        });
      }

      const events: ArchiveEvent[] = Array.from({ length: 16 }, (_, e) =>
        makeEvent({
          id: `ev_large_${e}`,
          title: `Archival Milestone ${e + 1}`,
          scope: 'family',
          category: 'family_milestone',
          year: 1740 + e * 12,
          place_id: (places[e % places.length] as Place).id,
          severity_rank: 4,
          participants: [{ person_id: (people[e % people.length] as Person).id, role: 'principal' }],
        })
      );

      return {
        meta: {
          build_mode: 'public',
          generated_at: '2026-01-01T00:00:00Z',
          counts: {
            people: people.length,
            living_redacted: 0,
            events: events.length,
            residence_spans: spans.length,
            places: places.length,
            sources: 0,
          },
        },
        people,
        events,
        residence_spans: spans,
        places,
        place_ancestors: {},
        kinship,
        sources: [],
      };
    };

    const largeBundle = makeLargeBundle(1000);
    const t0 = performance.now();
    const first = renderArchivalWallPrint(largeBundle, { preset: 'spacetime-tapestry' });
    const elapsedMs = performance.now() - t0;
    const second = renderArchivalWallPrint(largeBundle, { preset: 'spacetime-tapestry' });

    expect(first.stats.peopleCount).toBe(1000);
    expect(first.svg).toContain('data-qa-label="person"');
    expect(first.svg).toContain('data-qa-label="event"');
    expect(first.svg).toBe(second.svg);
    // Guards against returning to the ~21-39s quadratic overflow scan while leaving CI headroom
    expect(elapsedMs).toBeLessThan(2500);
  });
});

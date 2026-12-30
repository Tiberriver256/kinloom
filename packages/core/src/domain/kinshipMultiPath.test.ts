import { describe, expect, it } from 'vitest';
import type { ArchiveBundle, KinshipEdge, Person } from '../schemas/entities.js';
import {
  DEFAULT_MAX_KINSHIP_PATH_DEPTH,
  DEFAULT_MAX_KINSHIP_PATHS,
  findAllKinshipPaths,
  findKinshipPath,
  formatDisambiguatedKinshipPathSummary,
} from './kinshipFinder.js';
import { formatMultiKinshipPathsLabel } from './kinshipPresentation.js';

function makePerson(
  id: string,
  fullName: string,
  givenName: string,
  surname: string,
  overrides: Partial<Person> = {}
): Person {
  return {
    id,
    slug: id.replaceAll('_', '-'),
    full_name: fullName,
    given_name: givenName,
    surname,
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '',
    death_edtf: '',
    portrait_url: null,
    birth_year: null,
    death_year: null,
    event_count: 1,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeBundle(people: Person[], kinship: KinshipEdge[]): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00.000Z',
      counts: {
        people: people.length,
        living_redacted: people.filter((p) => p.is_living).length,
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
    kinship,
    sources: [],
  };
}

describe('findAllKinshipPaths', () => {
  it('returns multiple shortest-first vertex-simple paths across pedigree collapse while preserving findKinshipPath parity', () => {
    const people = [
      makePerson('per_gp', 'Sidney Jones', 'Sidney', 'Jones', { birth_year: 1840 }),
      makePerson('per_p1', 'Alex Jones', 'Alex', 'Jones', { birth_year: 1868 }),
      makePerson('per_p2', 'Morgan Jones', 'Morgan', 'Jones', { birth_year: 1871 }),
      makePerson('per_c1', 'Taylor Jones', 'Taylor', 'Jones', { birth_year: 1895 }),
      makePerson('per_c2', 'Jordan Jones', 'Jordan', 'Jones', { birth_year: 1897 }),
      makePerson('per_desc', 'Riley Jones', 'Riley', 'Jones', { birth_year: 1922 }),
    ];
    const kinship: KinshipEdge[] = [
      { from: 'per_gp', to: 'per_p1', relation: 'parent' },
      { from: 'per_gp', to: 'per_p2', relation: 'parent' },
      { from: 'per_p1', to: 'per_c1', relation: 'parent' },
      { from: 'per_p2', to: 'per_c2', relation: 'parent' },
      { from: 'per_c1', to: 'per_desc', relation: 'parent' },
      { from: 'per_c2', to: 'per_desc', relation: 'parent' },
      { from: 'per_c1', to: 'per_c2', relation: 'spouse' },
    ];
    const bundle = makeBundle(people, kinship);

    const single = findKinshipPath({
      fromId: 'per_desc',
      toId: 'per_gp',
      bundle,
      placesById: new Map(),
    });
    expect(single.connected).toBe(true);
    expect(single.steps).toHaveLength(3);
    expect(single.relationshipLabel).toBe('Great-Grandchild of');

    const bloodOnly = findAllKinshipPaths(bundle, 'per_desc', 'per_gp', {
      includeSpouseEdges: false,
    });
    expect(bloodOnly.connected).toBe(true);
    expect(bloodOnly.truncated).toBe(false);
    expect(bloodOnly.paths).toHaveLength(2);
    expect(bloodOnly.paths.map((p) => p.personIds)).toEqual([
      ['per_desc', 'per_c1', 'per_p1', 'per_gp'],
      ['per_desc', 'per_c2', 'per_p2', 'per_gp'],
    ]);
    expect(bloodOnly.paths.map((p) => p.relationshipLabel)).toEqual([
      'Great-Grandchild of',
      'Great-Grandchild of',
    ]);
    expect(bloodOnly.paths.map((p) => p.summary)).toEqual([
      'Riley → Taylor → Alex → Sidney',
      'Riley → Jordan → Morgan → Sidney',
    ]);
    expect(formatMultiKinshipPathsLabel(bloodOnly)).toBe('2 family paths');

    const withSpouse = findAllKinshipPaths(bundle, 'per_desc', 'per_gp');
    expect(withSpouse.paths.length).toBeGreaterThan(2);
    for (let i = 1; i < withSpouse.paths.length; i += 1) {
      expect(withSpouse.paths[i]!.steps.length).toBeGreaterThanOrEqual(withSpouse.paths[i - 1]!.steps.length);
    }
  });

  it('handles same-person, disconnected, unknown IDs, zero maxDepth, and maxPaths truncation', () => {
    const people = [
      makePerson('per_a', 'Zhang Wei', 'Zhang', 'Wei', { birth_year: 1900 }),
      makePerson('per_b', 'Alex Garcia', 'Alex', 'Garcia', { birth_year: 1925 }),
      makePerson('per_c', 'Morgan Lee', 'Morgan', 'Lee', { birth_year: 1928 }),
      makePerson('per_d', 'Taylor Brown', 'Taylor', 'Brown', { birth_year: 1950 }),
      makePerson('per_e', 'Casey Rivera', 'Casey', 'Rivera', { birth_year: 1952 }),
      makePerson('per_iso', 'Jordan Patel', 'Jordan', 'Patel', { birth_year: 1910 }),
    ];
    const kinship: KinshipEdge[] = [
      { from: 'per_a', to: 'per_b', relation: 'parent' },
      { from: 'per_a', to: 'per_c', relation: 'parent' },
      { from: 'per_b', to: 'per_d', relation: 'parent' },
      { from: 'per_c', to: 'per_d', relation: 'parent' },
      { from: 'per_b', to: 'per_e', relation: 'parent' },
      { from: 'per_e', to: 'per_d', relation: 'spouse' },
      { from: 'per_a', to: 'per_b', relation: 'parent' },
    ];
    const bundle = makeBundle(people, kinship);

    const same = findAllKinshipPaths(bundle, 'per_a', 'per_a');
    expect(same).toEqual({
      connected: true,
      fromId: 'per_a',
      toId: 'per_a',
      paths: [
        {
          steps: [],
          personIds: ['per_a'],
          relationshipLabel: 'Same person',
          summary: 'Zhang',
        },
      ],
      truncated: false,
    });
    expect(formatMultiKinshipPathsLabel(same)).toBe('1 family path');

    const unknown = findAllKinshipPaths(bundle, 'per_missing', 'per_a');
    expect(unknown.connected).toBe(false);
    expect(unknown.paths).toEqual([]);
    expect(formatMultiKinshipPathsLabel(unknown)).toBe('No documented path');

    const disconnected = findAllKinshipPaths(bundle, 'per_a', 'per_iso');
    expect(disconnected.connected).toBe(false);
    expect(disconnected.truncated).toBe(false);

    const zeroDepth = findAllKinshipPaths(bundle, 'per_a', 'per_d', { maxDepth: 0 });
    expect(zeroDepth.connected).toBe(false);

    const tooShallow = findAllKinshipPaths(bundle, 'per_a', 'per_d', { maxDepth: 1 });
    expect(tooShallow.connected).toBe(false);

    const capped = findAllKinshipPaths(bundle, 'per_a', 'per_d', { maxPaths: 1 });
    expect(capped.connected).toBe(true);
    expect(capped.paths).toHaveLength(1);
    expect(capped.truncated).toBe(true);
    expect(formatMultiKinshipPathsLabel(capped)).toBe('1+ family paths');

    expect(DEFAULT_MAX_KINSHIP_PATH_DEPTH).toBe(18);
    expect(DEFAULT_MAX_KINSHIP_PATHS).toBe(12);
  });

  it('deduplicates vertex-simple paths when parallel relation edges exist between the same pair', () => {
    const people = [
      makePerson('per_a', 'Alex Garcia', 'Alex', 'Garcia'),
      makePerson('per_b', 'Taylor Brown', 'Taylor', 'Brown'),
    ];
    const kinship: KinshipEdge[] = [
      { from: 'per_a', to: 'per_b', relation: 'parent' },
      { from: 'per_a', to: 'per_b', relation: 'spouse' },
    ];
    const bundle = makeBundle(people, kinship);

    const result = findAllKinshipPaths(bundle, 'per_a', 'per_b');
    expect(result.paths).toHaveLength(1);
    expect(result.paths[0]!.personIds).toEqual(['per_a', 'per_b']);
  });
});

describe('formatDisambiguatedKinshipPathSummary', () => {
  it('progressively disambiguates first name -> full name -> birth/death year and preserves living privacy', () => {
    const peopleById = new Map<string, Person>([
      ['per_1', makePerson('per_1', 'Sidney Jones', 'Sidney', 'Jones', { birth_year: 1850 })],
      ['per_2', makePerson('per_2', 'Sidney Smith', 'Sidney', 'Smith', { birth_year: 1875 })],
      ['per_3', makePerson('per_3', 'Sidney Jones', 'Sidney', 'Jones', { birth_year: 1882 })],
      [
        'per_4',
        makePerson('per_4', 'Sidney Jones', 'Sidney', 'Jones', { birth_year: null, death_year: 1941 }),
      ],
      [
        'per_5',
        makePerson('per_5', 'Sidney Jones', 'Sidney', 'Jones', { birth_year: null, death_year: null }),
      ],
      ['per_6', makePerson('per_6', 'Alex Garcia', 'Alex', 'Garcia', { birth_year: 1905 })],
      [
        'per_living_public',
        makePerson('per_living_public', 'Living', 'Living', '', {
          is_living: true,
          birth_year: null,
        }),
      ],
      [
        'per_living_private',
        makePerson('per_living_private', 'Sidney Jones', 'Sidney', 'Jones', {
          is_living: true,
          birth_year: 1995,
        }),
      ],
      ['per_no_given', makePerson('per_no_given', 'Morgan Lee', '', 'Lee')],
      ['per_blank_full', makePerson('per_blank_full', '', 'Riley', 'Kim')],
      ['per_empty', makePerson('per_empty', '', '', '')],
    ]);

    expect(formatDisambiguatedKinshipPathSummary([], peopleById)).toBe('');

    // Unique first names stay concise
    expect(formatDisambiguatedKinshipPathSummary(['per_1', 'per_6'], peopleById)).toBe('Sidney → Alex');

    // First-name collision upgrades to full name
    expect(formatDisambiguatedKinshipPathSummary(['per_1', 'per_2', 'per_6'], peopleById)).toBe(
      'Sidney Jones → Sidney Smith → Alex'
    );

    // Full-name collision upgrades to birth year, death year fallback, or plain full name
    expect(
      formatDisambiguatedKinshipPathSummary(['per_1', 'per_3', 'per_4', 'per_5', 'per_6'], peopleById)
    ).toBe('Sidney Jones (1850) → Sidney Jones (1882) → Sidney Jones (d. 1941) → Sidney Jones → Alex');

    // Living records never leak birth years in disambiguation
    expect(formatDisambiguatedKinshipPathSummary(['per_1', 'per_living_private'], peopleById)).toBe(
      'Sidney Jones (1850) → Sidney Jones'
    );
    expect(
      formatDisambiguatedKinshipPathSummary(['per_living_public', 'per_living_public'], peopleById)
    ).toBe('Living → Living');

    // Missing person IDs and partial name fields fall back gracefully
    expect(
      formatDisambiguatedKinshipPathSummary(
        ['per_no_given', 'per_blank_full', 'per_empty', 'per_unknown'],
        peopleById
      )
    ).toBe('Morgan → Riley → per_empty → per_unknown');

    // Colliding blank full_name falls back to given+surname
    const extraMap = new Map<string, Person>([
      ['p1', makePerson('p1', '', 'Riley', 'Kim', { birth_year: 1900 })],
      ['p2', makePerson('p2', '', 'Riley', 'Patel', { birth_year: 1920 })],
      ['p3', makePerson('p3', '', '', '', {})],
      ['p4', makePerson('p4', '', '', '', {})],
    ]);
    expect(formatDisambiguatedKinshipPathSummary(['p1', 'p2'], extraMap)).toBe('Riley Kim → Riley Patel');
    expect(formatDisambiguatedKinshipPathSummary(['p3', 'p4'], extraMap)).toBe('p3 → p4');
  });
});

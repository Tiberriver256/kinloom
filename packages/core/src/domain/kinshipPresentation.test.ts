import { describe, expect, it } from 'vitest';
import type { KinshipPathResult } from './kinshipFinder.js';
import {
  extractPersonMonogramInitials,
  formatKinshipHeadline,
  formatKinshipPresentation,
  partitionKinshipTopology,
} from './kinshipPresentation.js';

function makeResult(overrides: Partial<KinshipPathResult> = {}): KinshipPathResult {
  return {
    connected: true,
    steps: [{ fromId: 'per_sidney', toId: 'per_alex', relation: 'parent' }],
    personIds: ['per_sidney', 'per_alex'],
    relationshipLabel: 'parent of',
    overlapYears: null,
    sharedPlaces: [],
    ...overrides,
  };
}

describe('formatKinshipPresentation', () => {
  it('returns same_person copy when both endpoints match', () => {
    const presentation = formatKinshipPresentation({
      fromId: 'per_sidney',
      toId: 'per_sidney',
      personAName: 'Sidney Jones',
      personBName: 'Sidney Jones',
      result: makeResult({ connected: false, steps: [], relationshipLabel: '' }),
    });

    expect(presentation).toEqual({
      kind: 'same_person',
      headingPrefix: 'Same person selected: ',
      highlight: 'Sidney Jones',
      headingSuffix: '',
      subtitle: 'Choose two different people to trace a documented kinship path.',
      hopsValue: '0 steps',
      sharedPlacesEmptyText: 'No places recorded yet',
    });
  });

  it('returns unconnected copy when no documented kinship path exists', () => {
    const presentation = formatKinshipPresentation({
      fromId: 'per_sidney',
      toId: 'per_alex',
      personAName: 'Sidney Jones',
      personBName: 'Alex Garcia',
      result: makeResult({ connected: false, steps: [], relationshipLabel: '' }),
    });

    expect(presentation).toEqual({
      kind: 'unconnected',
      headingPrefix: 'No documented kinship path between ',
      highlight: 'Sidney Jones and Alex Garcia',
      headingSuffix: '',
      subtitle: 'No documented family link connects these two records in this archive.',
      hopsValue: 'No documented link',
      sharedPlacesEmptyText: 'No shared places recorded',
    });
  });

  it('formats labels ending in "of" case-insensitively with singular and plural step counts', () => {
    const oneStep = formatKinshipPresentation({
      fromId: 'per_sidney',
      toId: 'per_alex',
      personAName: 'Sidney Jones',
      personBName: 'Alex Garcia',
      result: makeResult({
        relationshipLabel: '  mother OF  ',
        steps: [{ fromId: 'per_sidney', toId: 'per_alex', relation: 'parent' }],
      }),
    });

    expect(oneStep).toEqual({
      kind: 'connected_of',
      headingPrefix: 'Sidney Jones is the ',
      highlight: 'mother OF',
      headingSuffix: ' Alex Garcia',
      subtitle: 'Traced through documented family links',
      hopsValue: '1 step',
      sharedPlacesEmptyText: 'No shared places recorded',
    });

    const twoSteps = formatKinshipPresentation({
      fromId: 'per_zhang',
      toId: 'per_morgan',
      personAName: 'Zhang Wei',
      personBName: 'Morgan Lee',
      result: makeResult({
        relationshipLabel: 'grandparent of',
        steps: [
          { fromId: 'per_zhang', toId: 'per_taylor', relation: 'parent' },
          { fromId: 'per_taylor', toId: 'per_morgan', relation: 'parent' },
        ],
      }),
    });

    expect(twoSteps.kind).toBe('connected_of');
    expect(twoSteps.hopsValue).toBe('2 steps');
    expect(twoSteps.headingSuffix).toBe(' Morgan Lee');
  });

  it('formats phrase labels that do not end in "of"', () => {
    const phrase = formatKinshipPresentation({
      fromId: 'per_sidney',
      toId: 'per_taylor',
      personAName: 'Sidney Jones',
      personBName: 'Taylor Brown',
      result: makeResult({
        relationshipLabel: '  first cousins  ',
        steps: [
          { fromId: 'per_sidney', toId: 'per_p1', relation: 'child' },
          { fromId: 'per_p1', toId: 'per_gp', relation: 'child' },
          { fromId: 'per_gp', toId: 'per_p2', relation: 'parent' },
          { fromId: 'per_p2', toId: 'per_taylor', relation: 'parent' },
        ],
      }),
    });

    expect(phrase).toEqual({
      kind: 'connected_phrase',
      headingPrefix: 'Sidney Jones and Taylor Brown: ',
      highlight: 'first cousins',
      headingSuffix: '',
      subtitle: 'Traced through documented family links',
      hopsValue: '4 steps',
      sharedPlacesEmptyText: 'No shared places recorded',
    });

    const zeroSteps = formatKinshipPresentation({
      fromId: 'per_sidney',
      toId: 'per_taylor',
      personAName: 'Sidney Jones',
      personBName: 'Taylor Brown',
      result: makeResult({ relationshipLabel: 'spouses', steps: [] }),
    });
    expect(zeroSteps.hopsValue).toBe('0 steps');
  });
});

describe('formatKinshipHeadline', () => {
  it('joins prefix, highlight, and suffix into a trimmed headline', () => {
    const presentation = formatKinshipPresentation({
      fromId: 'per_sidney',
      toId: 'per_alex',
      personAName: 'Sidney Jones',
      personBName: 'Alex Garcia',
      result: makeResult({ relationshipLabel: 'mother of' }),
    });
    expect(formatKinshipHeadline(presentation)).toBe('Sidney Jones is the mother of Alex Garcia');

    expect(
      formatKinshipHeadline({
        kind: 'connected_phrase',
        headingPrefix: '  Sidney Jones and Taylor Brown: ',
        highlight: 'spouses',
        headingSuffix: '  ',
        subtitle: '',
        hopsValue: '1 step',
        sharedPlacesEmptyText: '',
      })
    ).toBe('Sidney Jones and Taylor Brown: spouses');
  });
});

describe('extractPersonMonogramInitials', () => {
  it('returns "?" when no alphanumeric tokens remain after removing parentheses and punctuation', () => {
    expect(extractPersonMonogramInitials('')).toBe('?');
    expect(extractPersonMonogramInitials('   ')).toBe('?');
    expect(extractPersonMonogramInitials('(1842-1910)')).toBe('?');
    expect(extractPersonMonogramInitials('--- (unknown) !')).toBe('?');
  });

  it('returns a single uppercase initial for one-token names', () => {
    expect(extractPersonMonogramInitials('Sidney')).toBe('S');
    expect(extractPersonMonogramInitials('morgan (1905)')).toBe('M');
  });

  it('returns first and last uppercase initials ignoring parentheses, hyphens, and punctuation', () => {
    expect(extractPersonMonogramInitials('Alex Garcia')).toBe('AG');
    expect(extractPersonMonogramInitials('Zhang Wei (1920-1988)')).toBe('ZW');
    expect(extractPersonMonogramInitials('Sidney Taylor Jones')).toBe('SJ');
    expect(extractPersonMonogramInitials('Taylor-Brown')).toBe('TB');
    expect(extractPersonMonogramInitials('[Morgan] Lee!')).toBe('ML');
  });
});

describe('partitionKinshipTopology', () => {
  it('returns linear topology for paths with fewer than three people', () => {
    expect(partitionKinshipTopology([], [])).toEqual({
      topology: 'linear',
      ascending: [],
      apex: null,
      descending: [],
      orderedNodes: [],
    });

    const single = partitionKinshipTopology(['per_sidney'], []);
    expect(single.topology).toBe('linear');
    expect(single.orderedNodes).toEqual([
      { personId: 'per_sidney', index: 0, edgeFromPrev: null, role: 'endpoint' },
    ]);

    const pair = partitionKinshipTopology(
      ['per_sidney', 'per_alex'],
      [{ fromId: 'per_sidney', toId: 'per_alex', relation: 'spouse' }]
    );
    expect(pair).toEqual({
      topology: 'linear',
      ascending: [],
      apex: null,
      descending: [],
      orderedNodes: [
        { personId: 'per_sidney', index: 0, edgeFromPrev: null, role: 'endpoint' },
        { personId: 'per_alex', index: 1, edgeFromPrev: 'spouse', role: 'endpoint' },
      ],
    });
  });

  it('returns linear topology when step count does not match personIds length', () => {
    const mismatched = partitionKinshipTopology(
      ['per_sidney', 'per_alex', 'per_zhang', 'per_taylor'],
      [{ fromId: 'per_sidney', toId: 'per_alex', relation: 'child' }]
    );

    expect(mismatched).toEqual({
      topology: 'linear',
      ascending: [],
      apex: null,
      descending: [],
      orderedNodes: [
        { personId: 'per_sidney', index: 0, edgeFromPrev: null, role: 'endpoint' },
        { personId: 'per_alex', index: 1, edgeFromPrev: 'child', role: 'linear' },
        { personId: 'per_zhang', index: 2, edgeFromPrev: null, role: 'linear' },
        { personId: 'per_taylor', index: 3, edgeFromPrev: null, role: 'endpoint' },
      ],
    });
  });

  it('partitions a valid V-topology with ascending, apex, and descending roles', () => {
    const cousins = partitionKinshipTopology(
      ['per_sidney', 'per_alex', 'per_zhang', 'per_taylor', 'per_morgan'],
      [
        { fromId: 'per_sidney', toId: 'per_alex', relation: 'child' },
        { fromId: 'per_alex', toId: 'per_zhang', relation: 'child' },
        { fromId: 'per_zhang', toId: 'per_taylor', relation: 'parent' },
        { fromId: 'per_taylor', toId: 'per_morgan', relation: 'parent' },
      ]
    );

    expect(cousins).toEqual({
      topology: 'v',
      ascending: [
        { personId: 'per_sidney', index: 0, edgeFromPrev: null, role: 'endpoint' },
        { personId: 'per_alex', index: 1, edgeFromPrev: 'child', role: 'ascending' },
      ],
      apex: { personId: 'per_zhang', index: 2, edgeFromPrev: 'child', role: 'apex' },
      descending: [
        { personId: 'per_taylor', index: 3, edgeFromPrev: 'parent', role: 'descending' },
        { personId: 'per_morgan', index: 4, edgeFromPrev: 'parent', role: 'endpoint' },
      ],
      orderedNodes: [
        { personId: 'per_sidney', index: 0, edgeFromPrev: null, role: 'endpoint' },
        { personId: 'per_alex', index: 1, edgeFromPrev: 'child', role: 'ascending' },
        { personId: 'per_zhang', index: 2, edgeFromPrev: 'child', role: 'apex' },
        { personId: 'per_taylor', index: 3, edgeFromPrev: 'parent', role: 'descending' },
        { personId: 'per_morgan', index: 4, edgeFromPrev: 'parent', role: 'endpoint' },
      ],
    });
  });

  it('falls back to linear topology for non-V edge sequences', () => {
    // child -> parent -> child (ascends again after descending)
    const zigzag = partitionKinshipTopology(
      ['per_sidney', 'per_alex', 'per_zhang', 'per_taylor'],
      [
        { fromId: 'per_sidney', toId: 'per_alex', relation: 'child' },
        { fromId: 'per_alex', toId: 'per_zhang', relation: 'parent' },
        { fromId: 'per_zhang', toId: 'per_taylor', relation: 'child' },
      ]
    );
    expect(zigzag.topology).toBe('linear');
    expect(zigzag.apex).toBeNull();
    expect(zigzag.orderedNodes.map((n) => n.role)).toEqual(['endpoint', 'linear', 'linear', 'endpoint']);

    // starts with parent
    const startsDescending = partitionKinshipTopology(
      ['per_zhang', 'per_alex', 'per_sidney'],
      [
        { fromId: 'per_zhang', toId: 'per_alex', relation: 'parent' },
        { fromId: 'per_alex', toId: 'per_sidney', relation: 'parent' },
      ]
    );
    expect(startsDescending.topology).toBe('linear');

    // all child edges (no apex descent)
    const onlyAscending = partitionKinshipTopology(
      ['per_sidney', 'per_alex', 'per_zhang'],
      [
        { fromId: 'per_sidney', toId: 'per_alex', relation: 'child' },
        { fromId: 'per_alex', toId: 'per_zhang', relation: 'child' },
      ]
    );
    expect(onlyAscending.topology).toBe('linear');

    // includes a spouse edge
    const withSpouse = partitionKinshipTopology(
      ['per_sidney', 'per_alex', 'per_zhang', 'per_taylor'],
      [
        { fromId: 'per_sidney', toId: 'per_alex', relation: 'child' },
        { fromId: 'per_alex', toId: 'per_zhang', relation: 'spouse' },
        { fromId: 'per_zhang', toId: 'per_taylor', relation: 'parent' },
      ]
    );
    expect(withSpouse.topology).toBe('linear');
    expect(withSpouse.orderedNodes[2]?.edgeFromPrev).toBe('spouse');
  });
});

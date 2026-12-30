import { describe, expect, it } from 'vitest';
import { collectKinshipAddRemoveConflicts } from './detectors.js';
import type { ParsedPackage } from './types.js';

function makePackage(
  personId: string,
  overrides: Partial<Pick<ParsedPackage, 'kinshipAdds' | 'kinshipRemoves'>> = {}
): ParsedPackage {
  return {
    personId,
    packageDir: `/tmp/staged/${personId}`,
    media: [],
    sources: [],
    eventRows: [],
    stagedPeople: [],
    kinshipAdds: overrides.kinshipAdds ?? [],
    kinshipRemoves: overrides.kinshipRemoves ?? [],
  };
}

describe('collectKinshipAddRemoveConflicts', () => {
  it('returns empty array immediately when no package removes kinship edges', () => {
    const pkgs = [
      makePackage('per_a', {
        kinshipAdds: [{ from: 'per_1', to: 'per_2', relation: 'parent', family_xref: null }],
      }),
      makePackage('per_b'),
    ];
    expect(collectKinshipAddRemoveConflicts(pkgs)).toEqual([]);
  });

  it('ignores same-person add/remove pairs and mismatched family_xrefs while aggregating cross-package conflicts in sorted order', () => {
    const pkgs = [
      makePackage('per_z', {
        kinshipAdds: [
          { from: 'per_2', to: 'per_3', relation: 'spouse', family_xref: 'F10' },
          { from: 'per_1', to: 'per_2', relation: 'parent', family_xref: null },
          { from: 'per_9', to: 'per_8', relation: 'child', family_xref: 'F99' },
        ],
        kinshipRemoves: [{ from: 'per_2', to: 'per_3', relation: 'spouse', family_xref: 'F10' }],
      }),
      makePackage('per_a', {
        kinshipAdds: [{ from: 'per_2', to: 'per_3', relation: 'spouse', family_xref: 'F10' }],
        kinshipRemoves: [
          { from: 'per_1', to: 'per_2', relation: 'parent', family_xref: 'F1' },
          { from: 'per_9', to: 'per_8', relation: 'child', family_xref: 'F00' },
        ],
      }),
      makePackage('per_m', {
        kinshipRemoves: [
          { from: 'per_2', to: 'per_3', relation: 'spouse' },
          { from: 'per_2', to: 'per_3', relation: 'spouse', family_xref: 'F10' },
        ],
      }),
    ];

    expect(collectKinshipAddRemoveConflicts(pkgs)).toEqual([
      {
        from: 'per_1',
        to: 'per_2',
        relation: 'parent',
        addedBy: ['per_z'],
        removedBy: ['per_a'],
      },
      {
        from: 'per_2',
        to: 'per_3',
        relation: 'spouse',
        addedBy: ['per_a', 'per_z'],
        removedBy: ['per_m', 'per_z'],
      },
    ]);
  });
});

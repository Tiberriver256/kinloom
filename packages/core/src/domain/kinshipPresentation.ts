import type { KinshipPathResult, KinshipStep, MultiKinshipPathResult } from './kinshipFinder.js';

export {
  formatDisambiguatedKinshipPathSummary,
  type KinshipPathSummaryPerson,
} from './kinshipFinder.js';

export interface KinshipSummaryPresentation {
  readonly kind: 'same_person' | 'unconnected' | 'connected_of' | 'connected_phrase';
  readonly headingPrefix: string;
  readonly highlight: string;
  readonly headingSuffix: string;
  readonly subtitle: string;
  readonly hopsValue: string;
  readonly sharedPlacesEmptyText: string;
}

export type KinshipNodeRole = 'endpoint' | 'ascending' | 'apex' | 'descending' | 'linear';

export interface KinshipTopologyNode {
  readonly personId: string;
  readonly index: number;
  readonly edgeFromPrev: KinshipStep['relation'] | null;
  readonly role: KinshipNodeRole;
}

export type KinshipTopology =
  | {
      readonly topology: 'v';
      readonly ascending: readonly KinshipTopologyNode[];
      readonly apex: KinshipTopologyNode;
      readonly descending: readonly KinshipTopologyNode[];
      readonly orderedNodes: readonly KinshipTopologyNode[];
    }
  | {
      readonly topology: 'linear';
      readonly ascending: readonly [];
      readonly apex: null;
      readonly descending: readonly [];
      readonly orderedNodes: readonly KinshipTopologyNode[];
    };

/**
 * Formats grammatical, ubiquitous-language summary copy for Kinship Finder results.
 */
export function formatKinshipPresentation(params: {
  readonly fromId: string;
  readonly toId: string;
  readonly personAName: string;
  readonly personBName: string;
  readonly result: KinshipPathResult;
}): KinshipSummaryPresentation {
  const { fromId, toId, personAName, personBName, result } = params;

  if (fromId === toId) {
    return {
      kind: 'same_person',
      headingPrefix: 'Same person selected: ',
      highlight: personAName,
      headingSuffix: '',
      subtitle: 'Choose two different people to trace a documented kinship path.',
      hopsValue: '0 steps',
      sharedPlacesEmptyText: 'No places recorded yet',
    };
  }

  if (!result.connected) {
    return {
      kind: 'unconnected',
      headingPrefix: 'No documented kinship path between ',
      highlight: `${personAName} and ${personBName}`,
      headingSuffix: '',
      subtitle: 'No documented family link connects these two records in this archive.',
      hopsValue: 'No documented link',
      sharedPlacesEmptyText: 'No shared places recorded',
    };
  }

  const label = result.relationshipLabel.trim();
  const hopsValue = `${result.steps.length} step${result.steps.length === 1 ? '' : 's'}`;

  if (/\bof$/i.test(label)) {
    return {
      kind: 'connected_of',
      headingPrefix: `${personAName} is the `,
      highlight: label,
      headingSuffix: ` ${personBName}`,
      subtitle: 'Traced through documented family links',
      hopsValue,
      sharedPlacesEmptyText: 'No shared places recorded',
    };
  }

  return {
    kind: 'connected_phrase',
    headingPrefix: `${personAName} and ${personBName}: `,
    highlight: label,
    headingSuffix: '',
    subtitle: 'Traced through documented family links',
    hopsValue,
    sharedPlacesEmptyText: 'No shared places recorded',
  };
}

/**
 * Joins a {@link KinshipSummaryPresentation} into a single plain-text relationship headline.
 */
export function formatKinshipHeadline(presentation: KinshipSummaryPresentation): string {
  return `${presentation.headingPrefix}${presentation.highlight}${presentation.headingSuffix}`.trim();
}

/**
 * Extracts 1-2 uppercase archival monogram initials from a person's display name,
 * ignoring parenthetical birth/death year suffixes such as `(1744)`.
 */
export function extractPersonMonogramInitials(fullName: string): string {
  const withoutParens = fullName.replace(/\([^)]*\)/g, ' ').trim();
  const tokens = withoutParens
    .split(/[\s-]+/)
    .map((part) => part.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''))
    .filter(Boolean);
  const firstToken = tokens[0];
  if (!firstToken) {
    return '?';
  }
  const first = firstToken.charAt(0);
  if (tokens.length === 1) {
    return first.toUpperCase();
  }
  const last = (tokens.at(-1) ?? firstToken).charAt(0);
  return `${first}${last}`.toUpperCase();
}

/**
 * Partitions a connected kinship path into an ascend -> MRCA apex -> descend V-topology
 * when it climbs via `child` edges and descends via `parent` edges, or a `linear` chain otherwise.
 */
export function partitionKinshipTopology(
  personIds: readonly string[],
  steps: readonly KinshipStep[]
): KinshipTopology {
  if (personIds.length < 3 || steps.length !== personIds.length - 1) {
    const orderedNodes: KinshipTopologyNode[] = personIds.map((personId, index) => ({
      personId,
      index,
      edgeFromPrev: index > 0 ? (steps[index - 1]?.relation ?? null) : null,
      role: index === 0 || index === personIds.length - 1 ? 'endpoint' : 'linear',
    }));
    return { topology: 'linear', ascending: [], apex: null, descending: [], orderedNodes };
  }

  let apexIndex = -1;
  let seenParent = false;
  let validV = true;

  for (let i = 0; i < steps.length; i += 1) {
    const rel = steps[i]?.relation;
    if (rel === 'child') {
      if (seenParent) {
        validV = false;
        break;
      }
    } else if (rel === 'parent') {
      if (!seenParent) {
        if (i === 0) {
          validV = false;
          break;
        }
        seenParent = true;
        apexIndex = i;
      }
    } else {
      validV = false;
      break;
    }
  }

  if (!validV || apexIndex <= 0 || apexIndex >= personIds.length - 1) {
    const orderedNodes: KinshipTopologyNode[] = personIds.map((personId, index) => ({
      personId,
      index,
      edgeFromPrev: index > 0 ? (steps[index - 1]?.relation ?? null) : null,
      role: index === 0 || index === personIds.length - 1 ? 'endpoint' : 'linear',
    }));
    return { topology: 'linear', ascending: [], apex: null, descending: [], orderedNodes };
  }

  const orderedNodes: KinshipTopologyNode[] = personIds.map((personId, index) => {
    let role: KinshipNodeRole = 'descending';
    if (index === apexIndex) {
      role = 'apex';
    } else if (index === 0 || index === personIds.length - 1) {
      role = 'endpoint';
    } else if (index < apexIndex) {
      role = 'ascending';
    }
    return {
      personId,
      index,
      edgeFromPrev: index > 0 ? (steps[index - 1]?.relation ?? null) : null,
      role,
    };
  });

  const apexNode = orderedNodes[apexIndex];
  if (!apexNode) {
    throw new Error('Expected kinship path node');
  }
  return {
    topology: 'v',
    ascending: orderedNodes.slice(0, apexIndex),
    apex: apexNode,
    descending: orderedNodes.slice(apexIndex + 1),
    orderedNodes,
  };
}

/**
 * Formats a concise disclosure label for multi-path pedigree-collapse kinship results.
 */
export function formatMultiKinshipPathsLabel(result: MultiKinshipPathResult): string {
  if (!result.connected || result.paths.length === 0) {
    return 'No documented path';
  }
  const count = result.paths.length;
  if (result.truncated) {
    return `${count}+ family paths`;
  }
  return count === 1 ? '1 family path' : `${count} family paths`;
}

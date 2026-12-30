import type { KinshipEdge, Person } from '@kinloom/core';
import { isRedactedLivingPlaceholder } from './types.js';

export const FAN_MIN_GENERATIONS = 3;
export const FAN_MAX_GENERATIONS = 5;
export const FAN_MAX_PROPORTIONAL_GENERATIONS = 10;
export const FAN_DEFAULT_GENERATIONS = 5;

/**
 * Picks a rich default focal person for the Fan Chart when none is explicitly chosen:
 * prefers a person with the richest documented ancestor fan (total documented ancestors
 * across up to 5 generations, both parents known, and multi-generation depth).
 */
export function resolveDefaultFanFocalPerson(params: {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly preferredPersonId?: string | null;
}): Person | null {
  const { people, kinship, preferredPersonId } = params;

  if (preferredPersonId) {
    let preferred: Person | null = null;
    for (let i = 0; i < people.length; i += 1) {
      const person = people[i] as Person;
      if (person.id === preferredPersonId && !isRedactedLivingPlaceholder(person)) {
        preferred = person;
      }
    }
    if (preferred) {
      return preferred;
    }
  }

  const idToIdx = new Map<string, number>();
  const activePeople: Person[] = [];
  for (let i = 0; i < people.length; i += 1) {
    const person = people[i] as Person;
    if (isRedactedLivingPlaceholder(person)) {
      continue;
    }
    const existingIdx = idToIdx.get(person.id);
    if (existingIdx !== undefined) {
      activePeople[existingIdx] = person;
    } else {
      idToIdx.set(person.id, activePeople.length);
      activePeople.push(person);
    }
  }

  const n = activePeople.length;
  if (n === 0) {
    return null;
  }

  const parentsByIdx: (number[] | undefined)[] = new Array(n);
  for (let i = 0; i < kinship.length; i += 1) {
    const edge = kinship[i] as KinshipEdge;
    let parentId: string;
    let childId: string;
    if (edge.relation === 'parent') {
      parentId = edge.from;
      childId = edge.to;
    } else if (edge.relation === 'child') {
      parentId = edge.to;
      childId = edge.from;
    } else {
      continue;
    }
    const pIdx = idToIdx.get(parentId);
    const cIdx = idToIdx.get(childId);
    if (pIdx === undefined || cIdx === undefined) {
      continue;
    }
    const list = parentsByIdx[cIdx];
    if (!list) {
      parentsByIdx[cIdx] = [pIdx];
    } else if (!list.includes(pIdx)) {
      list.push(pIdx);
    }
  }

  const seenStamp = new Int32Array(n);
  let frontierA = new Int32Array(n);
  let frontierB = new Int32Array(n);

  let bestPerson: Person | null = null;
  let bestScore = -1;

  for (let i = 0; i < n; i += 1) {
    const person = activePeople[i] as Person;
    const directParents = parentsByIdx[i];
    const parentCount = directParents ? Math.min(2, directParents.length) : 0;

    let depth = 0;
    let count = 0;
    if (directParents && directParents.length > 0) {
      const stamp = i + 1;
      seenStamp[i] = stamp;
      let frontierLen = 0;
      for (let p = 0; p < directParents.length; p += 1) {
        const pid = directParents[p] as number;
        if (seenStamp[pid] !== stamp) {
          seenStamp[pid] = stamp;
          frontierA[frontierLen] = pid;
          frontierLen += 1;
          count += 1;
        }
      }
      if (frontierLen > 0) {
        depth = 1;
        for (let gen = 2; gen <= FAN_MAX_GENERATIONS; gen += 1) {
          let nextLen = 0;
          for (let f = 0; f < frontierLen; f += 1) {
            const cur = frontierA[f] as number;
            const curParents = parentsByIdx[cur];
            if (!curParents) {
              continue;
            }
            for (let p = 0; p < curParents.length; p += 1) {
              const pid = curParents[p] as number;
              if (seenStamp[pid] !== stamp) {
                seenStamp[pid] = stamp;
                frontierB[nextLen] = pid;
                nextLen += 1;
                count += 1;
              }
            }
          }
          if (nextLen === 0) {
            break;
          }
          depth = gen;
          const swap = frontierA;
          frontierA = frontierB;
          frontierB = swap;
          frontierLen = nextLen;
        }
      }
    }

    const isDirect =
      person.lineage_group === 'descendant' ||
      person.lineage_group === 'ancestor' ||
      person.lineage_group === 'pivot_ancestor'
        ? 1
        : 0;
    const score = count * 40 + depth * 55 + parentCount * 20 + isDirect * 5;
    if (
      score > bestScore ||
      (score === bestScore && bestPerson && (person.birth_year ?? 0) > (bestPerson.birth_year ?? 0))
    ) {
      bestScore = score;
      bestPerson = person;
    }
  }

  return bestPerson;
}

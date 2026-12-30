import type { Person } from '@kinloom/core';
import {
  formatGenerationLabel,
  sortPeopleChronologically,
  type TreeFamilyUnit,
  type TreeGenerationGroup,
  type TreeUnion,
  type TreeUnionKind,
} from './types.js';

export interface UnionDraft {
  readonly id: string;
  readonly kind: TreeUnionKind;
  readonly aId: string;
  readonly bId: string | null;
  readonly gen: number;
  readonly childIds: string[];
}

export function pickUnionPairKey(aId: string, bId: string | null): string {
  if (bId === null) {
    return `single:${aId}`;
  }
  return aId < bId ? `couple:${aId}+${bId}` : `couple:${bId}+${aId}`;
}

export function buildUnionDrafts(params: {
  readonly branchPeople: readonly Person[];
  readonly genByPersonId: ReadonlyMap<string, number>;
  readonly parentMap: ReadonlyMap<string, readonly string[]>;
  readonly spouseMap: ReadonlyMap<string, readonly string[]>;
  readonly directPersonIds: ReadonlySet<string>;
}): Map<string, UnionDraft> {
  const { branchPeople, genByPersonId, parentMap, spouseMap, directPersonIds } = params;
  const unionDrafts = new Map<string, UnionDraft>();

  for (const p of branchPeople) {
    const pGen = genByPersonId.get(p.id) ?? 0;
    const spouses = spouseMap.get(p.id);
    if (!spouses) {
      continue;
    }
    for (const spId of spouses) {
      if ((genByPersonId.get(spId) ?? 0) !== pGen) {
        continue;
      }
      const key = pickUnionPairKey(p.id, spId);
      if (!unionDrafts.has(key)) {
        const aDirect = directPersonIds.has(p.id);
        const bDirect = directPersonIds.has(spId);
        let primary = p.id;
        let secondary = spId;
        if (!aDirect && bDirect) {
          primary = spId;
          secondary = p.id;
        } else if (aDirect === bDirect) {
          const spCountA = spouses.length;
          const spCountB = spouseMap.get(spId)?.length ?? 0;
          if (spCountB > spCountA || (spCountB === spCountA && spId < p.id)) {
            primary = spId;
            secondary = p.id;
          }
        }
        unionDrafts.set(key, {
          id: key,
          kind: 'couple',
          aId: primary,
          bId: secondary,
          gen: pGen,
          childIds: [],
        });
      }
    }
  }

  for (const child of branchPeople) {
    const pids = parentMap.get(child.id);
    if (!pids || pids.length === 0) {
      continue;
    }
    let targetKey: string | null = null;
    if (pids.length >= 2) {
      for (let i = 0; i < pids.length && !targetKey; i += 1) {
        const pi = pids[i];
        if (!pi) continue;
        for (let j = i + 1; j < pids.length && !targetKey; j += 1) {
          const pj = pids[j];
          if (!pj) continue;
          const candidate = pickUnionPairKey(pi, pj);
          if (unionDrafts.has(candidate)) {
            targetKey = candidate;
          }
        }
      }
      if (!targetKey) {
        const [p0, p1] = pids;
        if (p0 && p1) {
          const g0 = genByPersonId.get(p0) ?? 0;
          const g1 = genByPersonId.get(p1) ?? 0;
          if (g0 === g1) {
            const key = pickUnionPairKey(p0, p1);
            const p0Direct = directPersonIds.has(p0);
            const p1Direct = directPersonIds.has(p1);
            unionDrafts.set(key, {
              id: key,
              kind: 'couple',
              aId: !p0Direct && p1Direct ? p1 : p0,
              bId: !p0Direct && p1Direct ? p0 : p1,
              gen: g0,
              childIds: [],
            });
            targetKey = key;
          }
        }
      }
    }
    if (!targetKey) {
      let parentId = pids[0];
      for (const pid of pids) {
        if (directPersonIds.has(pid)) {
          parentId = pid;
          break;
        }
      }
      if (!parentId) continue;
      const key = pickUnionPairKey(parentId, null);
      if (!unionDrafts.has(key)) {
        unionDrafts.set(key, {
          id: key,
          kind: 'single_parent',
          aId: parentId,
          bId: null,
          gen: genByPersonId.get(parentId) ?? 0,
          childIds: [],
        });
      }
      targetKey = key;
    }
    const draft = unionDrafts.get(targetKey);
    if (draft && !draft.childIds.includes(child.id)) {
      draft.childIds.push(child.id);
    }
  }

  return unionDrafts;
}

function minChildBirthYear(cids: readonly string[], peopleById: ReadonlyMap<string, Person>): number {
  let min = 9999;
  for (const cid of cids) {
    const yr = peopleById.get(cid)?.birth_year;
    if (yr !== null && yr !== undefined && yr < min) {
      min = yr;
    }
  }
  return min;
}

export function computeMarriageOrderByUnionId(
  unionDrafts: ReadonlyMap<string, UnionDraft>,
  peopleById: ReadonlyMap<string, Person>
): Map<string, { order: number; total: number }> {
  const coupleCountByPerson = new Map<string, number>();
  for (const draft of unionDrafts.values()) {
    if (draft.kind !== 'couple') {
      continue;
    }
    coupleCountByPerson.set(draft.aId, (coupleCountByPerson.get(draft.aId) ?? 0) + 1);
    if (draft.bId) {
      coupleCountByPerson.set(draft.bId, (coupleCountByPerson.get(draft.bId) ?? 0) + 1);
    }
  }

  const coupleDraftsByAnchor = new Map<string, UnionDraft[]>();
  for (const draft of unionDrafts.values()) {
    if (draft.kind !== 'couple') {
      continue;
    }
    const countA = coupleCountByPerson.get(draft.aId) ?? 0;
    const countB = draft.bId ? (coupleCountByPerson.get(draft.bId) ?? 0) : 0;
    const anchorId = draft.bId && countB > countA ? draft.bId : draft.aId;
    const list = coupleDraftsByAnchor.get(anchorId);
    if (list) {
      list.push(draft);
    } else {
      coupleDraftsByAnchor.set(anchorId, [draft]);
    }
  }
  const marriageOrderByUnionId = new Map<string, { order: number; total: number }>();
  for (const [anchorId, list] of coupleDraftsByAnchor.entries()) {
    if (list.length === 1) {
      const only = list[0];
      if (only) {
        marriageOrderByUnionId.set(only.id, { order: 1, total: 1 });
      }
      continue;
    }
    list.sort((u1, u2) => {
      const y1 = minChildBirthYear(u1.childIds, peopleById);
      const y2 = minChildBirthYear(u2.childIds, peopleById);
      if (y1 !== y2) {
        return y1 - y2;
      }
      const other1 = u1.aId === anchorId ? u1.bId : u1.aId;
      const other2 = u2.aId === anchorId ? u2.bId : u2.aId;
      const sp1 = other1 ? (peopleById.get(other1)?.birth_year ?? 9999) : 9999;
      const sp2 = other2 ? (peopleById.get(other2)?.birth_year ?? 9999) : 9999;
      return sp1 - sp2;
    });
    for (const [idx, item] of list.entries()) {
      marriageOrderByUnionId.set(item.id, { order: idx + 1, total: list.length });
    }
  }
  return marriageOrderByUnionId;
}

function matchesPairUnit(u: TreeUnion, m0: string, m1: string): boolean {
  const pids = u.partnerIds;
  for (let p = 0; p < pids.length; p += 1) {
    const pid = pids[p];
    if (pid !== m0 && pid !== m1) {
      return false;
    }
  }
  return true;
}

export function sortGenerationMembers(
  members: readonly Person[],
  spouseMap: ReadonlyMap<string, readonly string[]>,
  directPersonIds: ReadonlySet<string>
): Person[] {
  return members.toSorted((a, b) => {
    const da = directPersonIds.has(a.id) ? 0 : 1;
    const db = directPersonIds.has(b.id) ? 0 : 1;
    if (da !== db) {
      return da - db;
    }
    const spCountDiff = (spouseMap.get(b.id)?.length ?? 0) - (spouseMap.get(a.id)?.length ?? 0);
    if (spCountDiff !== 0) {
      return spCountDiff;
    }
    return sortPeopleChronologically(a, b);
  });
}

export function buildGenerationGroups(params: {
  readonly rankPeople: readonly Person[];
  readonly unions: readonly TreeUnion[];
  readonly genByPersonId: ReadonlyMap<string, number>;
  readonly spouseMap: ReadonlyMap<string, readonly string[]>;
  readonly directPersonIds: ReadonlySet<string>;
  readonly preSortedRankByGen?: ReadonlyMap<number, readonly Person[]>;
}): {
  readonly generations: TreeGenerationGroup[];
  readonly unitsById: Map<string, TreeFamilyUnit>;
} {
  const { rankPeople, unions, genByPersonId, spouseMap, directPersonIds, preSortedRankByGen } = params;
  let rankByGen: ReadonlyMap<number, readonly Person[]>;

  if (preSortedRankByGen) {
    rankByGen = preSortedRankByGen;
  } else {
    const mutableRankByGen = new Map<number, Person[]>();
    for (const p of rankPeople) {
      const g = genByPersonId.get(p.id) ?? 0;
      const list = mutableRankByGen.get(g);
      if (list) {
        list.push(p);
      } else {
        mutableRankByGen.set(g, [p]);
      }
    }
    rankByGen = mutableRankByGen;
  }

  // Only emit generation bands that contain at least one visible rank person.
  const allGenNums: number[] = [];
  let isAlreadySorted = true;
  let prevGen = Number.NEGATIVE_INFINITY;
  for (const gKey of rankByGen.keys()) {
    allGenNums.push(gKey);
    if (gKey < prevGen) {
      isAlreadySorted = false;
    }
    prevGen = gKey;
  }
  if (!isAlreadySorted) {
    allGenNums.sort((a, b) => a - b);
  }

  const unionsByGen = new Map<number, TreeUnion[]>();
  for (let i = 0; i < unions.length; i += 1) {
    const u = unions[i] as TreeUnion;
    const list = unionsByGen.get(u.gen);
    if (list) {
      list.push(u);
    } else {
      unionsByGen.set(u.gen, [u]);
    }
  }

  const unitsById = new Map<string, TreeFamilyUnit>();
  const generations: TreeGenerationGroup[] = [];

  for (let gIdx = 0; gIdx < allGenNums.length; gIdx += 1) {
    const g = allGenNums[gIdx] as number;
    const rawMembers = rankByGen.get(g);
    if (!rawMembers || rawMembers.length === 0) {
      continue;
    }
    const genMembers = preSortedRankByGen
      ? rawMembers
      : sortGenerationMembers(rawMembers, spouseMap, directPersonIds);

    const genMemberIds = new Set<string>();
    const genMemberCount = genMembers.length;
    const personIds = new Array<string>(genMemberCount);
    let minYear = Number.POSITIVE_INFINITY;
    let maxYear = Number.NEGATIVE_INFINITY;
    for (let mi = 0; mi < genMemberCount; mi += 1) {
      const m = genMembers[mi] as Person;
      genMemberIds.add(m.id);
      personIds[mi] = m.id;
      if (m.birth_year !== null) {
        if (m.birth_year < minYear) minYear = m.birth_year;
        if (m.birth_year > maxYear) maxYear = m.birth_year;
      }
    }

    const rawGenUnions = unionsByGen.get(g);
    const genUnions: TreeUnion[] = [];
    const coupleFirstByPartner = new Map<string, TreeUnion>();
    let coupleExtraByPartner: Map<string, TreeUnion[]> | null = null;
    const primaryFirstByPartner = new Map<string, TreeUnion>();
    let primaryExtraByPartner: Map<string, TreeUnion[]> | null = null;

    if (rawGenUnions) {
      for (let uIdx = 0; uIdx < rawGenUnions.length; uIdx += 1) {
        const u = rawGenUnions[uIdx] as TreeUnion;
        let allInGen = true;
        const pids = u.partnerIds;
        for (let p = 0; p < pids.length; p += 1) {
          if (!genMemberIds.has(pids[p] as string)) {
            allInGen = false;
            break;
          }
        }
        if (allInGen) {
          genUnions.push(u);
        }
        const existingPrimary = primaryFirstByPartner.get(u.primaryPartnerId);
        if (!existingPrimary) {
          primaryFirstByPartner.set(u.primaryPartnerId, u);
        } else {
          if (!primaryExtraByPartner) {
            primaryExtraByPartner = new Map();
          }
          const list = primaryExtraByPartner.get(u.primaryPartnerId);
          if (list) {
            list.push(u);
          } else {
            primaryExtraByPartner.set(u.primaryPartnerId, [existingPrimary, u]);
          }
        }
        if (u.kind === 'couple') {
          const existingA = coupleFirstByPartner.get(u.primaryPartnerId);
          if (!existingA) {
            coupleFirstByPartner.set(u.primaryPartnerId, u);
          } else {
            if (!coupleExtraByPartner) {
              coupleExtraByPartner = new Map();
            }
            const listA = coupleExtraByPartner.get(u.primaryPartnerId);
            if (listA) {
              listA.push(u);
            } else {
              coupleExtraByPartner.set(u.primaryPartnerId, [existingA, u]);
            }
          }
          if (u.secondaryPartnerId && u.secondaryPartnerId !== u.primaryPartnerId) {
            const existingB = coupleFirstByPartner.get(u.secondaryPartnerId);
            if (!existingB) {
              coupleFirstByPartner.set(u.secondaryPartnerId, u);
            } else {
              if (!coupleExtraByPartner) {
                coupleExtraByPartner = new Map();
              }
              const listB = coupleExtraByPartner.get(u.secondaryPartnerId);
              if (listB) {
                listB.push(u);
              } else {
                coupleExtraByPartner.set(u.secondaryPartnerId, [existingB, u]);
              }
            }
          }
        }
      }
    }

    const placedInUnit = new Set<string>();
    const genUnits: TreeFamilyUnit[] = [];

    for (let mIdx = 0; mIdx < genMembers.length; mIdx += 1) {
      const anchor = genMembers[mIdx] as Person;
      const anchorId = anchor.id;
      if (placedInUnit.has(anchorId)) {
        continue;
      }
      const multiCouples = coupleExtraByPartner?.get(anchorId);
      let orderedMemberIds: string[];

      if (multiCouples) {
        const anchorCoupleUnions = multiCouples.toSorted((u1, u2) => u1.marriageOrder - u2.marriageOrder);
        const availableSpouseIds: string[] = [];
        for (let c = 0; c < anchorCoupleUnions.length; c += 1) {
          const u = anchorCoupleUnions[c] as TreeUnion;
          const otherId = u.primaryPartnerId === anchorId ? u.secondaryPartnerId : u.primaryPartnerId;
          if (otherId && !placedInUnit.has(otherId) && genMemberIds.has(otherId)) {
            availableSpouseIds.push(otherId);
          }
        }
        placedInUnit.add(anchorId);
        for (let s = 0; s < availableSpouseIds.length; s += 1) {
          placedInUnit.add(availableSpouseIds[s] as string);
        }
        const firstSpouse = availableSpouseIds[0];
        const secondSpouse = availableSpouseIds[1];
        if (availableSpouseIds.length === 2 && firstSpouse && secondSpouse) {
          orderedMemberIds = [firstSpouse, anchorId, secondSpouse];
        } else if (availableSpouseIds.length === 0) {
          orderedMemberIds = [anchorId];
        } else if (availableSpouseIds.length === 1 && firstSpouse) {
          orderedMemberIds = [anchorId, firstSpouse];
        } else {
          orderedMemberIds = [anchorId, ...availableSpouseIds];
        }
      } else {
        const onlyUnion = coupleFirstByPartner.get(anchorId);
        placedInUnit.add(anchorId);
        if (onlyUnion) {
          const otherId =
            onlyUnion.primaryPartnerId === anchorId
              ? onlyUnion.secondaryPartnerId
              : onlyUnion.primaryPartnerId;
          if (otherId && !placedInUnit.has(otherId) && genMemberIds.has(otherId)) {
            placedInUnit.add(otherId);
            orderedMemberIds = [anchorId, otherId];
          } else {
            orderedMemberIds = [anchorId];
          }
        } else {
          orderedMemberIds = [anchorId];
        }
      }

      let unitUnionIds: string[];
      const memberCount = orderedMemberIds.length;
      if (memberCount === 1) {
        const multiPrimary = primaryExtraByPartner?.get(anchorId);
        if (multiPrimary) {
          const matched: TreeUnion[] = [];
          for (let c = 0; c < multiPrimary.length; c += 1) {
            const u = multiPrimary[c] as TreeUnion;
            if (u.partnerIds.length === 1 && u.partnerIds[0] === anchorId) {
              matched.push(u);
            }
          }
          if (matched.length === 0) {
            unitUnionIds = [];
          } else if (matched.length === 1) {
            unitUnionIds = [(matched[0] as TreeUnion).id];
          } else {
            matched.sort((u1, u2) => u1.marriageOrder - u2.marriageOrder);
            unitUnionIds = new Array<string>(matched.length);
            for (let k = 0; k < matched.length; k += 1) {
              unitUnionIds[k] = (matched[k] as TreeUnion).id;
            }
          }
        } else {
          const only = primaryFirstByPartner.get(anchorId);
          unitUnionIds =
            only && only.partnerIds.length === 1 && only.partnerIds[0] === anchorId ? [only.id] : [];
        }
      } else if (memberCount === 2) {
        const m0 = orderedMemberIds[0] as string;
        const m1 = orderedMemberIds[1] as string;
        let firstMatch: TreeUnion | null = null;
        let matched: TreeUnion[] | null = null;
        for (let mi = 0; mi < 2; mi += 1) {
          const memberId = mi === 0 ? m0 : m1;
          const multiPrimary = primaryExtraByPartner?.get(memberId);
          if (multiPrimary) {
            for (let c = 0; c < multiPrimary.length; c += 1) {
              const u = multiPrimary[c] as TreeUnion;
              if (matchesPairUnit(u, m0, m1)) {
                if (firstMatch === null) {
                  firstMatch = u;
                } else {
                  if (matched === null) matched = [firstMatch];
                  matched.push(u);
                }
              }
            }
          } else {
            const only = primaryFirstByPartner.get(memberId);
            if (only && matchesPairUnit(only, m0, m1)) {
              if (firstMatch === null) {
                firstMatch = only;
              } else {
                if (matched === null) matched = [firstMatch];
                matched.push(only);
              }
            }
          }
        }
        if (firstMatch === null) {
          unitUnionIds = [];
        } else if (matched === null) {
          unitUnionIds = [firstMatch.id];
        } else {
          matched.sort((u1, u2) => u1.marriageOrder - u2.marriageOrder);
          unitUnionIds = new Array<string>(matched.length);
          for (let k = 0; k < matched.length; k += 1) {
            unitUnionIds[k] = (matched[k] as TreeUnion).id;
          }
        }
      } else {
        const matched: TreeUnion[] = [];
        const memberIdSet = new Set(orderedMemberIds);
        for (let mi = 0; mi < memberCount; mi += 1) {
          const memberId = orderedMemberIds[mi] as string;
          const multiPrimary = primaryExtraByPartner?.get(memberId);
          if (multiPrimary) {
            for (let c = 0; c < multiPrimary.length; c += 1) {
              const u = multiPrimary[c] as TreeUnion;
              const pids = u.partnerIds;
              let allInUnit = true;
              for (let p = 0; p < pids.length; p += 1) {
                if (!memberIdSet.has(pids[p] as string)) {
                  allInUnit = false;
                  break;
                }
              }
              if (allInUnit) {
                matched.push(u);
              }
            }
          } else {
            const only = primaryFirstByPartner.get(memberId);
            if (only) {
              const pids = only.partnerIds;
              let allInUnit = true;
              for (let p = 0; p < pids.length; p += 1) {
                if (!memberIdSet.has(pids[p] as string)) {
                  allInUnit = false;
                  break;
                }
              }
              if (allInUnit) {
                matched.push(only);
              }
            }
          }
        }
        if (matched.length === 0) {
          unitUnionIds = [];
        } else if (matched.length === 1) {
          unitUnionIds = [(matched[0] as TreeUnion).id];
        } else {
          matched.sort((u1, u2) => u1.marriageOrder - u2.marriageOrder);
          unitUnionIds = new Array<string>(matched.length);
          for (let k = 0; k < matched.length; k += 1) {
            unitUnionIds[k] = (matched[k] as TreeUnion).id;
          }
        }
      }

      let isDirect = false;
      for (let mi = 0; mi < memberCount; mi += 1) {
        if (directPersonIds.has(orderedMemberIds[mi] as string)) {
          isDirect = true;
          break;
        }
      }

      const unitId =
        memberCount === 1
          ? (orderedMemberIds[0] as string)
          : memberCount === 2
            ? `${orderedMemberIds[0]}+${orderedMemberIds[1]}`
            : orderedMemberIds.join('+');

      const unit: TreeFamilyUnit = {
        id: unitId,
        gen: g,
        anchorId,
        orderedMemberIds,
        unionIds: unitUnionIds,
        isDirect,
      };
      genUnits.push(unit);
      unitsById.set(unitId, unit);
    }

    if (genUnits.length === 0) {
      continue;
    }

    const genLabel = formatGenerationLabel(g);
    const yearRange = minYear <= maxYear ? `${minYear}–${maxYear}` : genLabel;

    generations.push({
      gen: g,
      label: genLabel,
      yearRange,
      units: genUnits,
      unions: genUnions,
      personIds,
    });
  }

  return { generations, unitsById };
}

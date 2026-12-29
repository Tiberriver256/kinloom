import type {
  BookIrDescentStep,
  BookIrKinLink,
  BookIrLineageContext,
  BookIrStubSegment,
  BookIrTwoHopGroup,
  KinloomSiteConfig,
  Person,
} from '@kinloom/core';
import { cleanPersonDisplayName } from './bookArchivalText.js';
import { extractEdtfYear } from './bookDataModel.js';

export interface FocalAnchorCouple {
  readonly primary: Person;
  readonly spouse?: Person | undefined;
}

const ORDINAL_SMALL = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th'] as const;

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
] as const;

function formatOrdinal(n: number): string {
  if (n >= 1 && n < ORDINAL_SMALL.length) {
    return ORDINAL_SMALL[n] ?? `${n}th`;
  }
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${n}th`;
  }
  const mod10 = n % 10;
  if (mod10 === 1) return `${n}st`;
  if (mod10 === 2) return `${n}nd`;
  if (mod10 === 3) return `${n}rd`;
  return `${n}th`;
}

function formatGenerationWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

function extractFamilySurnameTokens(familyName: string): ReadonlySet<string> {
  const stop = new Set(['the', 'family', 'archive', 'history', 'lineage', 'chronicle', 'of', 'and']);
  const tokens = familyName
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !stop.has(t));
  return new Set(tokens);
}

function countGraphAncestors(
  startId: string,
  parentsOf: ReadonlyMap<string, readonly Person[]>
): { readonly count: number; readonly maxDepth: number } {
  const visited = new Set<string>([startId]);
  const queue: Array<{ readonly id: string; readonly depth: number }> = [{ id: startId, depth: 0 }];
  let count = 0;
  let maxDepth = 0;

  for (const cur of queue) {
    for (const par of parentsOf.get(cur.id) ?? []) {
      if (visited.has(par.id)) continue;
      visited.add(par.id);
      const nextDepth = cur.depth + 1;
      count += 1;
      if (nextDepth > maxDepth) {
        maxDepth = nextDepth;
      }
      queue.push({ id: par.id, depth: nextDepth });
    }
  }
  return { count, maxDepth };
}

function countGraphDescendants(startId: string, childrenOf: ReadonlyMap<string, readonly Person[]>): number {
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  let count = 0;
  for (const cur of queue) {
    for (const ch of childrenOf.get(cur) ?? []) {
      if (visited.has(ch.id)) continue;
      visited.add(ch.id);
      count += 1;
      queue.push(ch.id);
    }
  }
  return count;
}

function matchesDefaultBranch(person: Person, siteConfig: KinloomSiteConfig): boolean {
  const defId = siteConfig.defaultBranchId?.trim().toLowerCase();
  if (!defId) return false;
  if ((person.branch ?? '').trim().toLowerCase() === defId) return true;
  if ((person.lineage_group ?? '').trim().toLowerCase() === defId) return true;
  const branchCfg = (siteConfig.branches ?? []).find((b) => b.id.trim().toLowerCase() === defId);
  if (!branchCfg) return false;
  const groups = new Set((branchCfg.lineageGroups ?? []).map((g) => g.toLowerCase()));
  if (groups.has((person.lineage_group ?? '').trim().toLowerCase())) return true;
  const surnames = new Set((branchCfg.surnames ?? []).map((s) => s.toLowerCase()));
  if (person.surname && surnames.has(person.surname.trim().toLowerCase())) return true;
  return false;
}

/**
 * General-purpose, zero-hardcoding focal anchor resolver for Kinloom books.
 * Prefers explicit `rootPersonId` / `siteConfig.focalPersonId`, then ranks
 * `pivot` / `pivot_ancestor` records by matching `defaultBranchId` & `familyName`,
 * ancestor depth, descendant reach, birth year, and deterministic name order.
 */
export function resolveFocalAnchorCouple(params: {
  readonly deceasedPeople: readonly Person[];
  readonly parentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly childrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousesOf: ReadonlyMap<string, readonly Person[]>;
  readonly siteConfig: KinloomSiteConfig;
  readonly rootPersonId?: string | undefined;
}): FocalAnchorCouple | null {
  const { deceasedPeople, parentsOf, childrenOf, spousesOf, siteConfig, rootPersonId } = params;
  if (deceasedPeople.length === 0) {
    return null;
  }

  const deceasedById = new Map<string, Person>(deceasedPeople.map((p) => [p.id, p]));
  const familyTokens = extractFamilySurnameTokens(siteConfig.site.familyName || siteConfig.site.title || '');

  let primary: Person | undefined;
  if (rootPersonId && deceasedById.has(rootPersonId)) {
    primary = deceasedById.get(rootPersonId);
  } else if (siteConfig.focalPersonId && deceasedById.has(siteConfig.focalPersonId)) {
    primary = deceasedById.get(siteConfig.focalPersonId);
  } else {
    const pivots = deceasedPeople.filter((p) => (p.lineage_group ?? '').toLowerCase().includes('pivot'));
    const pool = pivots.length > 0 ? pivots : deceasedPeople;
    const ranked = pool
      .map((person) => {
        const anc = countGraphAncestors(person.id, parentsOf);
        const desc = countGraphDescendants(person.id, childrenOf);
        const branchHit = matchesDefaultBranch(person, siteConfig) ? 1 : 0;
        const surnameHit = person.surname && familyTokens.has(person.surname.trim().toLowerCase()) ? 1 : 0;
        const birthYear =
          typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
            ? person.birth_year
            : (extractEdtfYear(person.birth_edtf) ?? 0);
        return { person, anc, desc, branchHit, surnameHit, birthYear };
      })
      .toSorted((a, b) => {
        if (a.branchHit !== b.branchHit) return b.branchHit - a.branchHit;
        if (a.surnameHit !== b.surnameHit) return b.surnameHit - a.surnameHit;
        if (a.anc.maxDepth !== b.anc.maxDepth) return b.anc.maxDepth - a.anc.maxDepth;
        if (a.anc.count !== b.anc.count) return b.anc.count - a.anc.count;
        if (a.desc !== b.desc) return b.desc - a.desc;
        if (a.birthYear !== b.birthYear) return b.birthYear - a.birthYear;
        return a.person.full_name.localeCompare(b.person.full_name) || a.person.id.localeCompare(b.person.id);
      });
    primary = ranked[0]?.person;
  }

  if (!primary) {
    return null;
  }

  const primaryChildren = new Set((childrenOf.get(primary.id) ?? []).map((c) => c.id));
  const candidateSpouses = (spousesOf.get(primary.id) ?? [])
    .filter((sp) => !sp.is_living && deceasedById.has(sp.id) && sp.id !== primary.id)
    .toSorted((a, b) => {
      const aPivot = (a.lineage_group ?? '').toLowerCase().includes('pivot') ? 1 : 0;
      const bPivot = (b.lineage_group ?? '').toLowerCase().includes('pivot') ? 1 : 0;
      if (aPivot !== bPivot) return bPivot - aPivot;
      const aShared = (childrenOf.get(a.id) ?? []).filter((c) => primaryChildren.has(c.id)).length;
      const bShared = (childrenOf.get(b.id) ?? []).filter((c) => primaryChildren.has(c.id)).length;
      if (aShared !== bShared) return bShared - aShared;
      const aAnc = countGraphAncestors(a.id, parentsOf).count;
      const bAnc = countGraphAncestors(b.id, parentsOf).count;
      if (aAnc !== bAnc) return bAnc - aAnc;
      return a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id);
    });

  return {
    primary,
    spouse: candidateSpouses[0],
  };
}

interface BfsTree {
  readonly rootId: string;
  readonly parentEdge: ReadonlyMap<string, { readonly prevId: string; readonly node: Person }>;
}

function buildBfsTree(startId: string, nextOf: ReadonlyMap<string, readonly Person[]>): BfsTree {
  const parentEdge = new Map<string, { readonly prevId: string; readonly node: Person }>();
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  for (let qi = 0; qi < queue.length; qi += 1) {
    const cur = queue[qi] as string;
    for (const nxt of nextOf.get(cur) ?? []) {
      if (visited.has(nxt.id)) continue;
      visited.add(nxt.id);
      parentEdge.set(nxt.id, { prevId: cur, node: nxt });
      queue.push(nxt.id);
    }
  }
  return { rootId: startId, parentEdge };
}

function reconstructBfsPath(tree: BfsTree, targetId: string): readonly Person[] | null {
  if (tree.rootId === targetId) return [];
  if (!tree.parentEdge.has(targetId)) return null;
  const path: Person[] = [];
  let cursor = targetId;
  while (cursor !== tree.rootId) {
    const step = tree.parentEdge.get(cursor);
    if (!step) break;
    path.push(step.node);
    cursor = step.prevId;
  }
  return path.reverse();
}

export interface AnchorShortestPathIndex {
  readonly upByTargetId: ReadonlyMap<string, BfsTree>;
  readonly downByTargetId: ReadonlyMap<string, BfsTree>;
  readonly parentIdsByTargetId: ReadonlyMap<string, ReadonlySet<string>>;
  readonly spouseChildIds: ReadonlySet<string>;
}

/**
 * Precomputes single-source BFS shortest-path trees from the focal anchor couple
 * (at most 4 BFS traversals total), turning per-dossier lineage lookups from O(N^2) into O(depth).
 */
export function createAnchorShortestPathIndex(
  anchor: FocalAnchorCouple | null,
  parentsOf: ReadonlyMap<string, readonly Person[]>,
  childrenOf: ReadonlyMap<string, readonly Person[]>
): AnchorShortestPathIndex | undefined {
  if (!anchor) return undefined;
  const targets = anchor.spouse ? [anchor.primary, anchor.spouse] : [anchor.primary];
  const upByTargetId = new Map<string, BfsTree>();
  const downByTargetId = new Map<string, BfsTree>();
  const parentIdsByTargetId = new Map<string, ReadonlySet<string>>();
  for (const target of targets) {
    upByTargetId.set(target.id, buildBfsTree(target.id, parentsOf));
    downByTargetId.set(target.id, buildBfsTree(target.id, childrenOf));
    parentIdsByTargetId.set(target.id, new Set((parentsOf.get(target.id) ?? []).map((p) => p.id)));
  }
  const spouseChildIds = new Set<string>(
    anchor.spouse ? (childrenOf.get(anchor.spouse.id) ?? []).map((c) => c.id) : []
  );
  return { upByTargetId, downByTargetId, parentIdsByTargetId, spouseChildIds };
}

function findShortestPath(
  startId: string,
  targetId: string,
  nextOf: ReadonlyMap<string, readonly Person[]>
): readonly Person[] | null {
  if (startId === targetId) return [];
  const parentEdge = new Map<string, { readonly prevId: string; readonly node: Person }>();
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];

  for (const cur of queue) {
    for (const nxt of nextOf.get(cur) ?? []) {
      if (visited.has(nxt.id)) continue;
      visited.add(nxt.id);
      parentEdge.set(nxt.id, { prevId: cur, node: nxt });
      if (nxt.id === targetId) {
        const path: Person[] = [];
        let cursor = targetId;
        while (cursor !== startId) {
          const step = parentEdge.get(cursor);
          if (!step) break;
          path.push(step.node);
          cursor = step.prevId;
        }
        return path.reverse();
      }
      queue.push(nxt.id);
    }
  }
  return null;
}

function firstShortName(person: Person): string {
  const given = cleanPersonDisplayName(person.given_name || person.full_name)
    .replace(/“[^”]*”/g, '')
    .replace(/"[^"]*"/g, '')
    .trim();
  const tok = given.split(/\s+/)[0];
  return tok || cleanPersonDisplayName(person.full_name);
}

function sexWord(sex: string | undefined, male: string, female: string, neutral: string): string {
  const s = (sex ?? '').trim().toUpperCase();
  if (s === 'M') return male;
  if (s === 'F') return female;
  return neutral;
}

function ancestorRelationPhrase(sex: string | undefined, depth: number): string {
  if (depth <= 1) return sexWord(sex, 'Father', 'Mother', 'Parent');
  if (depth === 2) return sexWord(sex, 'Grandfather', 'Grandmother', 'Grandparent');
  if (depth === 3) return sexWord(sex, 'Great-grandfather', 'Great-grandmother', 'Great-grandparent');
  return `${formatOrdinal(depth - 2)} ${sexWord(sex, 'great-grandfather', 'great-grandmother', 'great-grandparent')}`;
}

function descendantRelationPhrase(sex: string | undefined, depth: number): string {
  if (depth <= 1) return sexWord(sex, 'Son', 'Daughter', 'Child');
  if (depth === 2) return sexWord(sex, 'Grandson', 'Granddaughter', 'Grandchild');
  if (depth === 3) return sexWord(sex, 'Great-grandson', 'Great-granddaughter', 'Great-grandchild');
  return `${formatOrdinal(depth - 2)} ${sexWord(sex, 'great-grandson', 'great-granddaughter', 'great-grandchild')}`;
}

function formatLivingYearSuffix(person: Person): string {
  const yr =
    typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
      ? person.birth_year
      : extractEdtfYear(person.birth_edtf);
  return yr !== null ? ` (b. ${yr})` : '';
}

function segmentsToPlainText(segments: readonly BookIrStubSegment[]): string {
  return segments.map((s) => s.text).join('');
}

function pushAnchorMentionSegments(
  segments: BookIrStubSegment[],
  anchor: FocalAnchorCouple,
  dossierPersonIds: ReadonlySet<string>,
  preferCouple: boolean
): void {
  const primaryName = cleanPersonDisplayName(anchor.primary.full_name);
  if (preferCouple && anchor.spouse) {
    const spouseName = cleanPersonDisplayName(anchor.spouse.full_name);
    segments.push({ text: 'focal ancestors ' });
    segments.push({
      text: primaryName,
      bold: true,
      personRefId: anchor.primary.id,
      personInScope: dossierPersonIds.has(anchor.primary.id),
    });
    segments.push({ text: ' & ' });
    segments.push({
      text: spouseName,
      bold: true,
      personRefId: anchor.spouse.id,
      personInScope: dossierPersonIds.has(anchor.spouse.id),
    });
  } else {
    segments.push({ text: 'focal anchor ' });
    segments.push({
      text: primaryName,
      bold: true,
      personRefId: anchor.primary.id,
      personInScope: dossierPersonIds.has(anchor.primary.id),
    });
  }
}

function computeTwoHopRelatives(params: {
  readonly person: Person;
  readonly hasPortrait: boolean;
  readonly dossierPersonIds: ReadonlySet<string>;
  readonly parentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousesOf: ReadonlyMap<string, readonly Person[]>;
  readonly toKinLink: (rel: Person) => BookIrKinLink;
}): BookIrTwoHopGroup | undefined {
  const { person, hasPortrait, dossierPersonIds, parentsOf, spousesOf, toKinLink } = params;
  const myParents = parentsOf.get(person.id) ?? [];
  const mySpouses = spousesOf.get(person.id) ?? [];

  // 1. Parents-in-law (2-Hop): triggered when a spouse is living OR when portrait-less with in-scope parents-in-law
  const hasLivingSpouse = mySpouses.some((sp) => sp.is_living);
  if (hasLivingSpouse || !hasPortrait) {
    const seen = new Set<string>();
    const inLaws: Person[] = [];
    const candidateSpouses = hasLivingSpouse ? mySpouses.filter((sp) => sp.is_living) : mySpouses;
    for (const sp of candidateSpouses) {
      for (const par of parentsOf.get(sp.id) ?? []) {
        if (!par.is_living && dossierPersonIds.has(par.id) && par.id !== person.id && !seen.has(par.id)) {
          seen.add(par.id);
          inLaws.push(par);
        }
      }
    }
    if (inLaws.length > 0 && (hasLivingSpouse || myParents.length === 0 || !hasPortrait)) {
      // Only show parents-in-law for portrait-less non-living spouse if subject is married-in (not already having living parents bridge)
      const hasLivingParent = myParents.some((p) => p.is_living);
      if (hasLivingSpouse || !hasLivingParent) {
        return {
          label: 'Parents-in-law (2-Hop)',
          links: inLaws.slice(0, 4).map((p) => toKinLink(p)),
        };
      }
    }
  }

  // 2. Grandparents (2-Hop): triggered when parents are living OR portrait-less with out-of-scope parents
  const hasLivingParent = myParents.some((p) => p.is_living);
  const hasOutOfScopeParent = myParents.some((p) => !dossierPersonIds.has(p.id));
  if (hasLivingParent || (!hasPortrait && hasOutOfScopeParent)) {
    const seen = new Set<string>();
    const grandparents: Person[] = [];
    const bridgeParents = hasLivingParent
      ? myParents.filter((p) => p.is_living)
      : myParents.filter((p) => !dossierPersonIds.has(p.id));
    for (const par of bridgeParents) {
      for (const gp of parentsOf.get(par.id) ?? []) {
        if (!gp.is_living && dossierPersonIds.has(gp.id) && gp.id !== person.id && !seen.has(gp.id)) {
          seen.add(gp.id);
          grandparents.push(gp);
        }
      }
    }
    if (grandparents.length > 0) {
      return {
        label: 'Grandparents (2-Hop)',
        links: grandparents.slice(0, 4).map((gp) => toKinLink(gp)),
      };
    }
  }

  return undefined;
}

/**
 * Computes the Prototype v2 top gold-rule orientation callout (`BookIrLineageContext`)
 * and optional 2-hop kinship links for a deceased person's dossier.
 *
 * Privacy invariant:
 * - When `includeLiving === false` (`public` edition), the input adjacency maps contain
 *   ZERO living people and ZERO living edges, so `summaryText`, `summarySegments`,
 *   `descentTrail`, and `twoHopRelatives` strictly reference deceased relatives only.
 * - When `includeLiving === true` (`private` edition), living bridges display ONLY
 *   `First Last (b. YYYY)` with zero dossier links, places, or marriage dates.
 */
export function buildDossierLineageContext(params: {
  readonly person: Person;
  readonly genRoman: string;
  readonly familyName: string;
  readonly hasPortrait: boolean;
  readonly includeLiving: boolean;
  readonly anchor: FocalAnchorCouple | null;
  readonly dossierPersonIds: ReadonlySet<string>;
  readonly parentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly childrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousesOf: ReadonlyMap<string, readonly Person[]>;
  readonly toKinLink: (rel: Person) => BookIrKinLink;
  readonly anchorPathIndex?: AnchorShortestPathIndex | undefined;
}): BookIrLineageContext | undefined {
  const {
    person,
    genRoman,
    familyName,
    hasPortrait,
    includeLiving,
    anchor,
    dossierPersonIds,
    parentsOf,
    childrenOf,
    spousesOf,
    toKinLink,
    anchorPathIndex,
  } = params;

  const lookupPathUp = (targetId: string, destId: string): readonly Person[] | null => {
    const tree = anchorPathIndex?.upByTargetId.get(targetId);
    return tree ? reconstructBfsPath(tree, destId) : findShortestPath(targetId, destId, parentsOf);
  };
  const lookupPathDown = (targetId: string, destId: string): readonly Person[] | null => {
    const tree = anchorPathIndex?.downByTargetId.get(targetId);
    return tree ? reconstructBfsPath(tree, destId) : findShortestPath(targetId, destId, childrenOf);
  };

  if (!anchor) {
    return undefined;
  }

  const twoHopRelatives = computeTwoHopRelatives({
    person,
    hasPortrait,
    dossierPersonIds,
    parentsOf,
    spousesOf,
    toKinLink,
  });

  // 1. Primary Focal Anchor
  if (person.id === anchor.primary.id) {
    const segs: BookIrStubSegment[] = [
      { text: 'Primary ' },
      { text: 'focal anchor', bold: true },
      { text: ' of this volume.' },
    ];
    if (anchor.spouse && dossierPersonIds.has(anchor.spouse.id)) {
      segs.push({ text: ' Spouse ' });
      segs.push({
        text: cleanPersonDisplayName(anchor.spouse.full_name),
        personRefId: anchor.spouse.id,
        personInScope: true,
      });
      const myParents = (parentsOf.get(person.id) ?? []).filter(
        (p) => !p.is_living && dossierPersonIds.has(p.id)
      );
      if (myParents.length > 0) {
        segs.push({ text: '; parents ' });
        myParents.slice(0, 2).forEach((par, idx) => {
          if (idx > 0) segs.push({ text: ' & ' });
          segs.push({
            text: cleanPersonDisplayName(par.full_name),
            personRefId: par.id,
            personInScope: true,
          });
        });
      }
      segs.push({ text: '.' });
    }
    return {
      kickerLabel: `DIRECT LINE · GEN ${genRoman} · FOCAL ANCHOR`,
      summaryText: segmentsToPlainText(segs),
      summarySegments: segs,
      ...(twoHopRelatives ? { twoHopRelatives } : {}),
    };
  }

  // 2. Focal Co-Anchor Spouse
  if (anchor.spouse && person.id === anchor.spouse.id) {
    const segs: BookIrStubSegment[] = [
      { text: 'Co-anchor of this volume and spouse of ' },
      {
        text: cleanPersonDisplayName(anchor.primary.full_name),
        bold: true,
        personRefId: anchor.primary.id,
        personInScope: dossierPersonIds.has(anchor.primary.id),
      },
      { text: '.' },
    ];
    return {
      kickerLabel: `DIRECT LINE · GEN ${genRoman} · FOCAL ANCHOR`,
      summaryText: segmentsToPlainText(segs),
      summarySegments: segs,
      anchorPersonId: anchor.primary.id,
      ...(twoHopRelatives ? { twoHopRelatives } : {}),
    };
  }

  // 3. Direct Ancestor of Focal Anchor (or Co-Anchor Spouse)
  const ancTargets: readonly Person[] = anchor.spouse ? [anchor.primary, anchor.spouse] : [anchor.primary];
  for (const target of ancTargets) {
    const pathUp = lookupPathUp(target.id, person.id);
    if (pathUp && pathUp.length > 0) {
      const depth = pathUp.length;
      const relPhrase = ancestorRelationPhrase(person.sex, depth);
      const targetName = cleanPersonDisplayName(target.full_name);
      const segs: BookIrStubSegment[] = [
        { text: `${relPhrase} of focal anchor ` },
        { text: targetName, bold: true },
      ];
      if (depth >= 3) {
        segs.push({ text: ` (${formatGenerationWord(depth)} generations up).` });
      } else {
        segs.push({ text: '.' });
      }

      // Build ordered descent trail (from child of subject down toward anchor, excluding endpoints)
      let descentTrail: BookIrDescentStep[] | undefined;
      if (depth >= 3) {
        // pathUp is [parentOfTarget, ..., childOfPerson, person]
        const intermediateDown = pathUp
          .slice(0, -1)
          .reverse()
          .filter((node) => !node.is_living && dossierPersonIds.has(node.id));
        if (intermediateDown.length > 0) {
          const sampled =
            intermediateDown.length <= 4
              ? intermediateDown
              : [
                  intermediateDown[0],
                  intermediateDown[Math.floor(intermediateDown.length / 2)],
                  intermediateDown[intermediateDown.length - 1],
                ].filter((n): n is Person => Boolean(n));
          descentTrail = sampled.map((n) => ({
            personId: n.id,
            shortName: firstShortName(n),
          }));
        }
      }

      return {
        kickerLabel: `DIRECT LINE · GEN ${genRoman}`,
        summaryText: segmentsToPlainText(segs),
        summarySegments: segs,
        anchorPersonId: target.id,
        ...(descentTrail && descentTrail.length > 0 ? { descentTrail } : {}),
        ...(twoHopRelatives ? { twoHopRelatives } : {}),
      };
    }
  }

  // 4. Direct Descendant of Focal Anchor (or Co-Anchor Spouse)
  for (const target of ancTargets) {
    const pathDown = lookupPathDown(target.id, person.id);
    if (pathDown && pathDown.length > 0) {
      const depth = pathDown.length;
      const relPhrase = descendantRelationPhrase(person.sex, depth);
      const firstChild = pathDown[0];
      const sharedWithSpouse = Boolean(
        anchor.spouse &&
          firstChild &&
          (anchorPathIndex
            ? anchorPathIndex.spouseChildIds.has(firstChild.id)
            : (childrenOf.get(anchor.spouse.id) ?? []).some((c) => c.id === firstChild.id))
      );
      const segs: BookIrStubSegment[] = [{ text: `${relPhrase} of ` }];
      if (target.id === anchor.primary.id && sharedWithSpouse) {
        pushAnchorMentionSegments(segs, anchor, dossierPersonIds, true);
      } else {
        segs.push({ text: 'focal anchor ' });
        segs.push({
          text: cleanPersonDisplayName(target.full_name),
          bold: true,
          personRefId: target.id,
          personInScope: dossierPersonIds.has(target.id),
        });
      }

      // If depth >= 2 and bridged through a living parent in Private Edition, name ONLY First Last (b. YYYY)
      if (includeLiving && depth >= 2) {
        const directParentOnPath = pathDown[pathDown.length - 2];
        if (directParentOnPath?.is_living) {
          const bridgeWord =
            depth === 2
              ? sexWord(directParentOnPath.sex, 'living son', 'living daughter', 'living child')
              : 'living parent';
          segs.push({ text: `, through ${bridgeWord} ` });
          segs.push({ text: cleanPersonDisplayName(directParentOnPath.full_name), bold: true });
          const yrSuffix = formatLivingYearSuffix(directParentOnPath);
          if (yrSuffix) {
            segs.push({ text: yrSuffix });
          }
        }
      }
      segs.push({ text: '.' });

      return {
        kickerLabel: `DIRECT DESCENDANT · GEN ${genRoman}`,
        summaryText: segmentsToPlainText(segs),
        summarySegments: segs,
        ...(twoHopRelatives ? { twoHopRelatives } : {}),
      };
    }
  }

  // 5. Allied / Married-In Spouse of a Direct Descendant or Relative
  for (const sp of spousesOf.get(person.id) ?? []) {
    if (sp.is_living && !includeLiving) continue;
    for (const target of ancTargets) {
      const spPathDown = lookupPathDown(target.id, sp.id);
      if (spPathDown && spPathDown.length > 0) {
        const spName = cleanPersonDisplayName(sp.full_name);
        const spDepth = spPathDown.length;
        const spRelWord = descendantRelationPhrase(sp.sex, spDepth).toLowerCase();
        const firstChild = spPathDown[0];
        const sharedWithSpouse = Boolean(
          anchor.spouse &&
            firstChild &&
            (anchorPathIndex
              ? anchorPathIndex.spouseChildIds.has(firstChild.id)
              : (childrenOf.get(anchor.spouse.id) ?? []).some((c) => c.id === firstChild.id))
        );
        const segs: BookIrStubSegment[] = [{ text: 'Married ' }];
        if (sp.is_living) {
          segs.push({ text: spName, bold: true });
          const yrSuffix = formatLivingYearSuffix(sp);
          if (yrSuffix) {
            segs.push({ text: yrSuffix });
          }
        } else {
          segs.push({
            text: spName,
            bold: true,
            personRefId: sp.id,
            personInScope: dossierPersonIds.has(sp.id),
          });
        }
        segs.push({ text: `, ${spRelWord} of ` });
        if (target.id === anchor.primary.id && sharedWithSpouse) {
          pushAnchorMentionSegments(segs, anchor, dossierPersonIds, true);
        } else {
          segs.push({ text: 'focal anchor ' });
          segs.push({
            text: cleanPersonDisplayName(target.full_name),
            bold: true,
            personRefId: target.id,
            personInScope: dossierPersonIds.has(target.id),
          });
        }
        segs.push({ text: '.' });

        return {
          kickerLabel: `ALLIED FAMILY · GEN ${genRoman}`,
          summaryText: segmentsToPlainText(segs),
          summarySegments: segs,
          ...(twoHopRelatives ? { twoHopRelatives } : {}),
        };
      }
    }
  }

  // 6. Collateral Relative (sibling of anchor or shared ancestor)
  const myParents = parentsOf.get(person.id) ?? [];
  for (const target of ancTargets) {
    const targetParents =
      anchorPathIndex?.parentIdsByTargetId.get(target.id) ??
      new Set((parentsOf.get(target.id) ?? []).map((p) => p.id));
    if (myParents.some((p) => targetParents.has(p.id))) {
      const sibWord = sexWord(person.sex, 'Brother', 'Sister', 'Sibling');
      const segs: BookIrStubSegment[] = [
        { text: `${sibWord} of focal anchor ` },
        { text: cleanPersonDisplayName(target.full_name), bold: true },
        { text: '.' },
      ];
      return {
        kickerLabel: `COLLATERAL LINE · GEN ${genRoman}`,
        summaryText: segmentsToPlainText(segs),
        summarySegments: segs,
        anchorPersonId: target.id,
        ...(twoHopRelatives ? { twoHopRelatives } : {}),
      };
    }
  }

  // 7. Allied spouse of a sibling or collateral relative, or general documented family member
  const deceasedSpouse = (spousesOf.get(person.id) ?? []).find(
    (sp) => !sp.is_living && dossierPersonIds.has(sp.id)
  );
  if (deceasedSpouse) {
    const segs: BookIrStubSegment[] = [
      { text: 'Allied family member; spouse of ' },
      {
        text: cleanPersonDisplayName(deceasedSpouse.full_name),
        bold: true,
        personRefId: deceasedSpouse.id,
        personInScope: true,
      },
      { text: '.' },
    ];
    return {
      kickerLabel: `ALLIED FAMILY · GEN ${genRoman}`,
      summaryText: segmentsToPlainText(segs),
      summarySegments: segs,
      ...(twoHopRelatives ? { twoHopRelatives } : {}),
    };
  }

  const fallbackText = `Documented in Generation ${genRoman} of the ${familyName} archive.`;
  return {
    kickerLabel: `EXTENDED LINE · GEN ${genRoman}`,
    summaryText: fallbackText,
    summarySegments: [{ text: fallbackText }],
    ...(twoHopRelatives ? { twoHopRelatives } : {}),
  };
}

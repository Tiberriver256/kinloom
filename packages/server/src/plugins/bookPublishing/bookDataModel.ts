import {
  type ArchiveEvent,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
} from '@kinloom/core';
import {
  cleanPersonDisplayName,
  type RenderedNarrativeBlock,
  restoreNordicPlaceDiacritics,
} from './bookFormatting.js';

export const ARCHIVAL_BRANCH_PALETTE = [
  '#1B2A4A', // Archival Navy
  '#8C4A32', // Terracotta
  '#2D6A4F', // Forest Sage
  '#A87628', // Burnished Ochre
] as const;

export interface BranchLegendEntry {
  readonly id: string;
  readonly label: string;
  readonly color: string;
}

export interface GenerationalModel {
  /** 0-indexed generation depth for every scoped person (0 = Gen I). */
  readonly generationByPersonId: ReadonlyMap<string, number>;
  /** 1-indexed generation number for dossier display superscripts. */
  readonly displayGenerationByPersonId: ReadonlyMap<string, number>;
  readonly generationCount: number;
  /** Redacted-scope kinship adjacency maps (never contains living/excluded person IDs). */
  readonly parentsByPersonId: ReadonlyMap<string, readonly string[]>;
  readonly childrenByPersonId: ReadonlyMap<string, readonly string[]>;
  readonly spousesByPersonId: ReadonlyMap<string, readonly string[]>;
}

export type ParentageKind = 'biological' | 'adoptive';

export interface AhnentafelSlot {
  /** Standard Ahnentafel number within this 4-generation sheet (1..15). */
  readonly ahnentafelNum: number;
  /** Column index 0..3 (0 = Root, 1 = Parents, 2 = Grandparents, 3 = Great-Grandparents). */
  readonly col: 0 | 1 | 2 | 3;
  /** Slot index within the column (0 for col 0; 0..1 for col 1; 0..3 for col 2; 0..7 for col 3). */
  readonly rowInCol: number;
  /** Null when this slot is a redacted living bridge in Public Edition. */
  readonly personId: string | null;
  readonly name: string;
  /** Optional birth-name parenthetical on biological companion sheets (e.g. 'b. Alfred Fostrom'). */
  readonly birthNameNote?: string | undefined;
  readonly lifespan: string;
  /** Concise birth/death geographic provenance (e.g. 'Cadillac, MI → Bagley, MN'). */
  readonly vitalPlaces?: string | undefined;
  readonly branchColor: string;
  readonly isRedactedLiving: boolean;
  /** Optional remarriage tag when this ancestor had multiple documented unions (e.g. '2 unions'). */
  readonly marriageTag?: string | undefined;
  /** Parentage kind connecting this parent to its child (col 1..3). */
  readonly parentageKind?: ParentageKind | undefined;
  /** For Gen 4 (col 3) ancestors with documented parents on a continuation sheet (e.g. 'Chart 3'). */
  readonly continuationChartCode?: string | undefined;
  /** For Root (col 0) with a companion biological/adoptive chart (e.g. 'Biological Line → Chart 1B'). */
  readonly companionChartRef?: string | undefined;
  /** Optional cross-reference to a spouse who anchors another primary chart (e.g. "m. Sylvia Lorraine Shogren · Chart 2"). */
  readonly spouseChartRef?: string | undefined;
}

export interface AhnentafelConnector {
  readonly childAhnentafel: number;
  readonly parentAhnentafel: number;
  readonly kind: ParentageKind;
}

export interface AhnentafelPedigreeChart {
  readonly chartId: string;
  /** Human-readable chart code, e.g. 'Chart 1A', 'Chart 1B', 'Chart 2'. */
  readonly chartCode: string;
  readonly title: string;
  readonly subtitle: string;
  /** Actual populated generation depth on this chart (1..4). */
  readonly maxDepth: 1 | 2 | 3 | 4;
  /** Parent chart code if this is a continuation or companion chart. */
  readonly parentChartCode?: string | undefined;
  /** Back-reference for continuation or companion charts (e.g. '← From Chart 1B, #8'). */
  readonly backRef?: string | undefined;
  readonly rootPersonId: string;
  readonly slots: readonly AhnentafelSlot[];
  readonly connectors: readonly AhnentafelConnector[];
}

export type AhnentafelPlateLayout = 'single' | 'stacked-2up' | 'stacked-1plus2';

export interface AhnentafelPedigreePlate {
  readonly plateId: string;
  readonly layout: AhnentafelPlateLayout;
  readonly heading: string;
  readonly subtitle: string;
  readonly charts: readonly AhnentafelPedigreeChart[];
}

export interface AhnentafelPedigreeSet {
  readonly charts: readonly AhnentafelPedigreeChart[];
  readonly branchLegend: readonly BranchLegendEntry[];
}

/**
 * Extracts the first 4-digit calendar year from any ISO or EDTF string,
 * including approximate (`1625~`), uncertain (`1814?`), open-start (`../1723-10-15`),
 * and open-end (`1942/..`) intervals.
 */
export function extractEdtfYear(edtf?: string | null): number | null {
  if (!edtf) {
    return null;
  }
  const match = /(\d{4})/.exec(edtf);
  return match?.[1] ? Number(match[1]) : null;
}

/**
 * Produces a comparable ISO-like sort key for chronological event sorting.
 * Undated events return `null` so callers can sort them strictly after dated events.
 */
export function eventChronologyKey(edtf?: string | null): string | null {
  if (!edtf?.trim()) {
    return null;
  }
  const cleaned = edtf
    .trim()
    .replace(/^\.\.\//, '')
    .replace(/\/\.\.$/, '')
    .replaceAll(/[~?]/g, '')
    .split('T')[0];
  if (!cleaned || !/^\d{4}/.test(cleaned)) {
    const yr = extractEdtfYear(edtf);
    return yr !== null ? `${String(yr).padStart(4, '0')}-99-99` : null;
  }
  return cleaned;
}

/**
 * Sorts events chronologically ascending with undated events ALWAYS placed at the end
 * (never ahead of dated life events).
 */
export function sortEventsChronologically<T extends Pick<ArchiveEvent, 'edtf_date' | 'title'>>(
  events: readonly T[]
): T[] {
  return [...events].toSorted((a, b) => {
    const ka = eventChronologyKey(a.edtf_date);
    const kb = eventChronologyKey(b.edtf_date);
    if (ka === null && kb === null) {
      return a.title.localeCompare(b.title);
    }
    if (ka === null) {
      return 1;
    }
    if (kb === null) {
      return -1;
    }
    const cmp = ka.localeCompare(kb);
    return cmp !== 0 ? cmp : a.title.localeCompare(b.title);
  });
}

/**
 * Computes the documented archive year span (`earliestYear`–`latestYear`) cleanly
 * using parsed 4-digit years so open-start EDTF dates like `../1723-10-15` never
 * produce corrupted tokens like `../1`.
 */
export function computeArchiveYearSpan(
  events: readonly Pick<ArchiveEvent, 'edtf_date'>[],
  people: readonly Pick<Person, 'birth_edtf' | 'death_edtf'>[]
): { readonly earliestYear: string; readonly latestYear: string } {
  const years: number[] = [];
  for (const ev of events) {
    const y = extractEdtfYear(ev.edtf_date);
    if (y !== null) {
      years.push(y);
    }
  }
  for (const p of people) {
    const b = extractEdtfYear(p.birth_edtf);
    const d = extractEdtfYear(p.death_edtf);
    if (b !== null) years.push(b);
    if (d !== null) years.push(d);
  }
  if (years.length === 0) {
    return { earliestYear: '—', latestYear: '—' };
  }
  return {
    earliestYear: String(Math.min(...years)),
    latestYear: String(Math.max(...years)),
  };
}

/**
 * Selects the authoritative narratives for a person's biographical dossier:
 * - Always prioritizes dedicated biographies (`subject_person_id === personId`).
 * - Falls back to untargeted shared era essays (`!subject_person_id && person_ids.includes(personId)`)
 *   only when the person has no dedicated biography.
 * - Never assigns another individual's dedicated biography to this person.
 */
export function selectPersonNarratives<T extends Pick<Narrative, 'subject_person_id' | 'person_ids'>>(
  personId: string,
  narratives: readonly T[]
): T[] {
  const dedicated = narratives.filter((n) => n.subject_person_id === personId);
  if (dedicated.length > 0) {
    return dedicated;
  }
  return narratives.filter((n) => !n.subject_person_id && n.person_ids.includes(personId));
}

function buildAdjacency(
  nodeIds: ReadonlySet<string>,
  edges: readonly KinshipEdge[]
): {
  parentsOf: Map<string, string[]>;
  childrenOf: Map<string, string[]>;
  spousesOf: Map<string, string[]>;
} {
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const spousesOf = new Map<string, string[]>();

  const pushUnique = (map: Map<string, string[]>, key: string, val: string): void => {
    const list = map.get(key) ?? [];
    if (!list.includes(val)) {
      list.push(val);
      map.set(key, list);
    }
  };

  for (const edge of edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      continue;
    }
    if (edge.relation === 'parent') {
      pushUnique(childrenOf, edge.from, edge.to);
      pushUnique(parentsOf, edge.to, edge.from);
    } else if (edge.relation === 'child') {
      pushUnique(parentsOf, edge.from, edge.to);
      pushUnique(childrenOf, edge.to, edge.from);
    } else if (edge.relation === 'spouse') {
      pushUnique(spousesOf, edge.from, edge.to);
      pushUnique(spousesOf, edge.to, edge.from);
    }
  }

  return { parentsOf, childrenOf, spousesOf };
}

function medianYear(years: readonly number[]): number | null {
  if (years.length === 0) return null;
  const sorted = [...years].toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted[mid];
  return val ?? null;
}

/**
 * Pure genealogical generation solver — decoupled from HTML/SVG presentation.
 *
 * Key invariants:
 * 1. Computes topological relative generations across the FULL unredacted kinship graph
 *    (`fullPeople` + `fullKinship`) before projecting onto `scopedPeople` so deceased
 *    descendants connected through redacted living parents/spouses retain their exact
 *    modern generation instead of collapsing into Generation I!
 * 2. Never leaks any living person's identity, dates, or kinship edges into the returned
 *    redacted adjacency maps.
 * 3. Anchors any genuinely disconnected graph component to the primary component's
 *    generational scale using median birth year (~28 years/generation) so 20th-century
 *    relatives never sit alongside 17th-century founders.
 */
export function computeGenerationalModel(params: {
  readonly fullPeople: readonly Person[];
  readonly fullKinship: readonly KinshipEdge[];
  readonly scopedPeople: readonly Person[];
  readonly scopedKinship: readonly KinshipEdge[];
}): GenerationalModel {
  const fullById = new Map(params.fullPeople.map((p) => [p.id, p]));
  const fullIds = new Set(fullById.keys());
  const fullAdj = buildAdjacency(fullIds, params.fullKinship);

  // Step 1: Partition full graph into connected components and assign internal relative generations via BFS
  const visited = new Set<string>();
  const components: Array<{
    readonly members: string[];
    readonly relGen: Map<string, number>;
  }> = [];

  for (const person of params.fullPeople) {
    if (visited.has(person.id)) continue;
    const relGen = new Map<string, number>();
    const members: string[] = [];
    const queue: string[] = [person.id];
    visited.add(person.id);
    relGen.set(person.id, 0);

    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) break;
      members.push(cur);
      const curG = relGen.get(cur) ?? 0;

      for (const pid of fullAdj.parentsOf.get(cur) ?? []) {
        if (!visited.has(pid)) {
          visited.add(pid);
          relGen.set(pid, curG - 1);
          queue.push(pid);
        }
      }
      for (const cid of fullAdj.childrenOf.get(cur) ?? []) {
        if (!visited.has(cid)) {
          visited.add(cid);
          relGen.set(cid, curG + 1);
          queue.push(cid);
        }
      }
      for (const sid of fullAdj.spousesOf.get(cur) ?? []) {
        if (!visited.has(sid)) {
          visited.add(sid);
          relGen.set(sid, curG);
          queue.push(sid);
        }
      }
    }

    components.push({ members, relGen });
  }

  // Sort components largest-first so the primary lineage anchors the generational calendar
  components.sort((a, b) => b.members.length - a.members.length);

  const globalGen = new Map<string, number>();
  const primary = components[0];
  const primaryGenMedianYear = new Map<number, number>();

  if (primary) {
    const minPrimary = Math.min(...primary.relGen.values());
    const yearsByGen = new Map<number, number[]>();
    for (const [id, g] of primary.relGen) {
      const normG = g - minPrimary;
      globalGen.set(id, normG);
      const birthY = extractEdtfYear(fullById.get(id)?.birth_edtf);
      if (birthY !== null) {
        const arr = yearsByGen.get(normG) ?? [];
        arr.push(birthY);
        yearsByGen.set(normG, arr);
      }
    }
    for (const [g, ys] of yearsByGen) {
      const med = medianYear(ys);
      if (med !== null) {
        primaryGenMedianYear.set(g, med);
      }
    }
  }

  // Anchor any genuinely disconnected secondary components by nearest median birth year
  const primaryEntries = [...primaryGenMedianYear.entries()].toSorted((a, b) => a[0] - b[0]);
  for (let cIdx = 1; cIdx < components.length; cIdx += 1) {
    const comp = components[cIdx];
    if (!comp) continue;
    const minComp = Math.min(...comp.relGen.values());
    const rootYears: number[] = [];
    for (const [id, g] of comp.relGen) {
      if (g === minComp) {
        const y = extractEdtfYear(fullById.get(id)?.birth_edtf);
        if (y !== null) rootYears.push(y);
      }
    }
    const compRootMed =
      medianYear(rootYears) ??
      medianYear(
        comp.members
          .map((id) => extractEdtfYear(fullById.get(id)?.birth_edtf))
          .filter((y): y is number => y !== null)
      );

    let offset = 0;
    if (compRootMed !== null && primaryEntries.length > 0) {
      let bestGen = 0;
      let bestDiff = Infinity;
      for (const [pg, pMed] of primaryEntries) {
        const diff = Math.abs(pMed - compRootMed);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestGen = pg;
        }
      }
      offset = bestGen;
    }

    for (const [id, g] of comp.relGen) {
      globalGen.set(id, g - minComp + offset);
    }
  }

  // Step 2: Project cleanly onto scopedPeople (redacted, deceased-only in public edition)
  const scopedIds = new Set(params.scopedPeople.map((p) => p.id));
  const rawScopedGens = params.scopedPeople.map((p) => globalGen.get(p.id) ?? 0);
  const minScoped = rawScopedGens.length > 0 ? Math.min(...rawScopedGens) : 0;

  const generationByPersonId = new Map<string, number>();
  const displayGenerationByPersonId = new Map<string, number>();
  let maxNorm = 0;
  for (const p of params.scopedPeople) {
    const g = (globalGen.get(p.id) ?? minScoped) - minScoped;
    generationByPersonId.set(p.id, g);
    displayGenerationByPersonId.set(p.id, g + 1);
    if (g > maxNorm) {
      maxNorm = g;
    }
  }

  const scopedAdj = buildAdjacency(scopedIds, params.scopedKinship);
  return {
    generationByPersonId,
    displayGenerationByPersonId,
    generationCount: params.scopedPeople.length > 0 ? maxNorm + 1 : 0,
    parentsByPersonId: scopedAdj.parentsOf,
    childrenByPersonId: scopedAdj.childrenOf,
    spousesByPersonId: scopedAdj.spousesOf,
  };
}

/**
 * Builds a dynamic, archive-specific branch legend and color resolver from
 * `siteConfig.branches` (or the actual `person.branch` values present),
 * eliminating hardcoded Lincoln/Hanks labels on other family archives.
 */
export function buildBranchLegend(
  scopedPeople: readonly Person[],
  siteConfig?: KinloomSiteConfig
): {
  readonly legend: readonly BranchLegendEntry[];
  readonly colorForPerson: (person: Pick<Person, 'branch' | 'lineage_group'>) => string;
} {
  const configured = siteConfig?.branches ?? [];
  const legend: BranchLegendEntry[] = [];
  const colorByKey = new Map<string, string>();

  if (configured.length > 0) {
    configured.slice(0, 4).forEach((b, idx) => {
      const color = ARCHIVAL_BRANCH_PALETTE[idx % ARCHIVAL_BRANCH_PALETTE.length] ?? '#1B2A4A';
      legend.push({ id: b.id, label: b.label, color });
      colorByKey.set(b.id.toLowerCase(), color);
      colorByKey.set(b.label.toLowerCase(), color);
      for (const grp of b.lineageGroups ?? []) {
        colorByKey.set(grp.toLowerCase(), color);
      }
    });
  } else {
    const seen = new Map<string, number>();
    for (const p of scopedPeople) {
      const raw = (p.branch ?? p.lineage_group ?? 'Primary Line').trim();
      if (raw) {
        seen.set(raw, (seen.get(raw) ?? 0) + 1);
      }
    }
    const topBranches = [...seen.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 4);
    topBranches.forEach(([raw, _cnt], idx) => {
      const color = ARCHIVAL_BRANCH_PALETTE[idx % ARCHIVAL_BRANCH_PALETTE.length] ?? '#1B2A4A';
      const label = raw.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      legend.push({ id: raw.toLowerCase(), label, color });
      colorByKey.set(raw.toLowerCase(), color);
    });
  }

  const colorForPerson = (person: Pick<Person, 'branch' | 'lineage_group'>): string => {
    const bKey = (person.branch ?? '').trim().toLowerCase();
    const bColor = bKey ? colorByKey.get(bKey) : undefined;
    if (bColor) return bColor;
    const gKey = (person.lineage_group ?? '').trim().toLowerCase();
    const gColor = gKey ? colorByKey.get(gKey) : undefined;
    if (gColor) return gColor;
    for (const [k, c] of colorByKey) {
      if (
        (bKey && (bKey.includes(k) || k.includes(bKey))) ||
        (gKey && (gKey.includes(k) || k.includes(gKey)))
      ) {
        return c;
      }
    }
    return ARCHIVAL_BRANCH_PALETTE[0];
  };

  return { legend, colorForPerson };
}

interface ResolvedParentPair {
  readonly fatherId: string | null;
  readonly motherId: string | null;
  readonly kind: ParentageKind;
}

function pickFatherAndMother(
  parentIds: readonly string[],
  fullById: ReadonlyMap<string, Person>
): { fatherId: string | null; motherId: string | null } {
  const valid = parentIds
    .map((id) => fullById.get(id))
    .filter((p): p is Person => p !== undefined)
    .toSorted(
      (a, b) =>
        (a.birth_edtf ?? '9999').localeCompare(b.birth_edtf ?? '9999') ||
        a.full_name.localeCompare(b.full_name)
    );

  let father: Person | null = null;
  let mother: Person | null = null;
  const unassigned: Person[] = [];

  for (const p of valid) {
    if (p.sex === 'M' && !father) {
      father = p;
    } else if (p.sex === 'F' && !mother) {
      mother = p;
    } else {
      unassigned.push(p);
    }
  }
  for (const p of unassigned) {
    if (!father) {
      father = p;
    } else if (!mother) {
      mother = p;
    }
  }

  return { fatherId: father?.id ?? null, motherId: mother?.id ?? null };
}

function resolvePersonParentPairs(
  personId: string,
  fullById: ReadonlyMap<string, Person>,
  fullParentsOf: ReadonlyMap<string, readonly string[]>,
  preferredKind?: ParentageKind
): { readonly primary: ResolvedParentPair | null; readonly companion: ResolvedParentPair | null } {
  const rawIds = fullParentsOf.get(personId) ?? [];
  if (rawIds.length === 0) {
    return { primary: null, companion: null };
  }

  const adoptiveIds: string[] = [];
  const biologicalIds: string[] = [];
  for (const pid of rawIds) {
    const parent = fullById.get(pid);
    if (!parent) continue;
    const grp = (parent.lineage_group ?? '').toLowerCase();
    if (grp.includes('adopt')) {
      adoptiveIds.push(pid);
    } else {
      biologicalIds.push(pid);
    }
  }

  const adoptivePair: ResolvedParentPair | null =
    adoptiveIds.length > 0 ? { ...pickFatherAndMother(adoptiveIds, fullById), kind: 'adoptive' } : null;
  const biologicalPair: ResolvedParentPair | null =
    biologicalIds.length > 0 ? { ...pickFatherAndMother(biologicalIds, fullById), kind: 'biological' } : null;

  if (adoptivePair && biologicalPair) {
    if (preferredKind === 'biological') {
      return { primary: biologicalPair, companion: adoptivePair };
    }
    if (preferredKind === 'adoptive') {
      return { primary: adoptivePair, companion: biologicalPair };
    }
    // Auto-order: match person's own branch/surname to primary legal/adoptive vs. biological
    const person = fullById.get(personId);
    const personBranch = (person?.branch ?? '').toLowerCase();
    const adoptiveMatchesBranch = adoptiveIds.some(
      (id) => (fullById.get(id)?.branch ?? '').toLowerCase() === personBranch && personBranch !== ''
    );
    if (adoptiveMatchesBranch) {
      return { primary: adoptivePair, companion: biologicalPair };
    }
    return { primary: biologicalPair, companion: adoptivePair };
  }

  if (adoptivePair && !biologicalPair) {
    const childGroup = (fullById.get(personId)?.lineage_group ?? '').toLowerCase();
    const isCrossingAdoptionBoundary = !childGroup.includes('adopt');
    return {
      primary: { ...adoptivePair, kind: isCrossingAdoptionBoundary ? 'adoptive' : 'biological' },
      companion: null,
    };
  }
  return { primary: biologicalPair ?? adoptivePair, companion: null };
}

function countAncestorsAndDepth(
  personId: string,
  fullParentsOf: ReadonlyMap<string, readonly string[]>
): { count: number; maxDepth: number } {
  const seen = new Set<string>([personId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: personId, depth: 0 }];
  let maxDepth = 0;

  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) break;
    if (cur.depth > maxDepth) {
      maxDepth = cur.depth;
    }
    if (cur.depth >= 14) continue;
    for (const pid of fullParentsOf.get(cur.id) ?? []) {
      if (!seen.has(pid)) {
        seen.add(pid);
        queue.push({ id: pid, depth: cur.depth + 1 });
      }
    }
  }
  return { count: seen.size - 1, maxDepth };
}

/**
 * Pure decoupled genealogical builder for Classical 4-Generation Horizontal
 * Ahnentafel Pedigree Charts (`1 → 2 → 4 → 8` slots per chart).
 *
 * Key invariants (Edward Tufte, Elizabeth Shown Mills, Josef Müller-Brockmann):
 * 1. Exact Ahnentafel slot math: child `n` connects to father `2n` and mother `2n + 1`.
 * 2. Adoption separation: never interleaves 4 parents into one slot. Primary legal/adoptive
 *    parents trace with `kind: 'adoptive'` (dashed connector), while secondary biological
 *    parents route cleanly to a dedicated companion sheet (`Chart 1B`) with bidirectional links.
 * 3. Remarriage clarity: never chains `A ↔ B ↔ C`; places only the ancestral parent in the
 *    slot with a quiet `2 unions` badge when multiple spouses exist.
 * 4. Privacy preservation: if an ancestor path traverses a redacted living person in Public
 *    Edition, emits a redacted placeholder slot (`isRedactedLiving: true`, `personId: null`,
 *    `name: 'Living — Private'`) without leaking PII or breaking orthogonal topology.
 * 5. Multi-generation navigation: Gen 4 ancestors (`#8–#15`) who have documented parents receive
 *    automatic continuation sheets (`Chart N`) up to `maxCharts`, with exact bidirectional
 *    `continuationChartCode` and `backRef` pointers (zero dangling chart numbers!).
 */
const US_STATE_ABBREVS: Readonly<Record<string, string>> = {
  Alabama: 'AL',
  Alaska: 'AK',
  Arizona: 'AZ',
  Arkansas: 'AR',
  California: 'CA',
  Colorado: 'CO',
  Connecticut: 'CT',
  Delaware: 'DE',
  Florida: 'FL',
  Georgia: 'GA',
  Hawaii: 'HI',
  Idaho: 'ID',
  Illinois: 'IL',
  Indiana: 'IN',
  Iowa: 'IA',
  Kansas: 'KS',
  Kentucky: 'KY',
  Louisiana: 'LA',
  Maine: 'ME',
  Maryland: 'MD',
  Massachusetts: 'MA',
  Michigan: 'MI',
  Minnesota: 'MN',
  Mississippi: 'MS',
  Missouri: 'MO',
  Montana: 'MT',
  Nebraska: 'NE',
  Nevada: 'NV',
  'New Hampshire': 'NH',
  'New Jersey': 'NJ',
  'New Mexico': 'NM',
  'New York': 'NY',
  'North Carolina': 'NC',
  'North Dakota': 'ND',
  Ohio: 'OH',
  Oklahoma: 'OK',
  Oregon: 'OR',
  Pennsylvania: 'PA',
  'Rhode Island': 'RI',
  'South Carolina': 'SC',
  'South Dakota': 'SD',
  Tennessee: 'TN',
  Texas: 'TX',
  Utah: 'UT',
  Vermont: 'VT',
  Virginia: 'VA',
  Washington: 'WA',
  'West Virginia': 'WV',
  Wisconsin: 'WI',
  Wyoming: 'WY',
};

function restoreHistoricalNordicNameDiacritics(name: string, birthYear: number | null): string {
  // Preserve Americanized spellings for 20th-century U.S. descendants; restore authentic Swedish/Finnish parish orthography for earlier ancestors
  let out = name
    .replace(/\bNystrom\b/g, 'Nyström')
    .replace(/\bHogkull\b/g, 'Högkull')
    .replace(/\bSkattegard\b/g, 'Skattegård')
    .replace(/\bVasselsjon\b/g, 'Vässelsjön')
    .replace(/\bPedersore\b/g, 'Pedersöre');
  if (birthYear === null || birthYear < 1890) {
    out = out.replace(/\bSjogren\b/g, 'Sjögren');
  }
  return out;
}

function compactPlaceName(rawPlace: string): string {
  const clean = restoreNordicPlaceDiacritics(rawPlace)
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/,\s*(?:United States(?: of America)?|USA|U\.S\.A\.)$/i, '')
    .trim();
  const parts = clean
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  const last = parts[parts.length - 1] ?? '';
  const abbr = US_STATE_ABBREVS[last];
  if (abbr && parts.length >= 2) {
    const city = (parts[0] ?? '').replace(/\bTownship\b/g, 'Twp.').replace(/\bCounty\b/g, 'Co.');
    return `${city}, ${abbr}`;
  }
  if (parts.length >= 3) {
    return `${parts[0]}, ${last}`;
  }
  return clean.replace(/\bTownship\b/g, 'Twp.').replace(/\bCounty\b/g, 'Co.');
}

function formatPersonPedigreePlaces(
  person: Person,
  eventsByPerson: ReadonlyMap<string, readonly ArchiveEvent[]>,
  placeById: ReadonlyMap<string, Place>,
  fallbackFarmPlace?: string
): string | undefined {
  const pevs = eventsByPerson.get(person.id) ?? [];
  const resolveId = (id?: string | null): string => {
    if (!id) return '';
    const pl = placeById.get(id);
    return pl ? compactPlaceName(pl.name) : '';
  };

  let birthPlace = '';
  let deathPlace = '';
  let anyPlace = resolveId(person.primary_place_id);

  for (const ev of pevs) {
    const pName = resolveId(ev.place_id);
    if (!pName) continue;
    const cat = (ev.category ?? '').toLowerCase();
    const titleLow = (ev.title ?? '').toLowerCase();
    if (!birthPlace && (cat === 'birth' || titleLow.includes('born') || titleLow.includes('bapti'))) {
      birthPlace = pName;
    } else if (
      !deathPlace &&
      (cat === 'death' || cat === 'burial' || titleLow.includes('died') || titleLow.includes('buried'))
    ) {
      deathPlace = pName;
    }
    if (!anyPlace) anyPlace = pName;
  }

  if (fallbackFarmPlace) {
    return fallbackFarmPlace;
  }
  if (birthPlace && deathPlace && birthPlace.toLowerCase() !== deathPlace.toLowerCase()) {
    const joined = `${birthPlace} → ${deathPlace}`;
    if (joined.length <= 34) return joined;
    // Shorten to city/country or state if slightly long
    const bShort = birthPlace.split(',')[0]?.trim() ?? birthPlace;
    const dShort = deathPlace;
    const compact = `${bShort} → ${dShort}`;
    return compact.length <= 34 ? compact : birthPlace.slice(0, 32);
  }
  const single = birthPlace || deathPlace || anyPlace;
  return single ? (single.length > 34 ? `${single.slice(0, 33)}…` : single) : undefined;
}

export function buildAhnentafelPedigreeCharts(params: {
  readonly fullPeople: readonly Person[];
  readonly fullKinship: readonly KinshipEdge[];
  readonly scopedPeople: readonly Person[];
  readonly scopedKinship?: readonly KinshipEdge[] | undefined;
  readonly places?: readonly Place[] | undefined;
  readonly events?: readonly ArchiveEvent[] | undefined;
  readonly siteConfig?: KinloomSiteConfig | undefined;
  readonly rootPersonId?: string | undefined;
  readonly maxCharts?: number | undefined;
}): AhnentafelPedigreeSet {
  const maxCharts = Math.max(1, params.maxCharts ?? 10);
  const { legend: branchLegend, colorForPerson } = buildBranchLegend(params.scopedPeople, params.siteConfig);

  if (params.scopedPeople.length === 0) {
    return { charts: [], branchLegend };
  }

  const fullById = new Map(params.fullPeople.map((p) => [p.id, p]));
  const scopedById = new Map(params.scopedPeople.map((p) => [p.id, p]));
  for (const sp of params.scopedPeople) {
    if (!fullById.has(sp.id)) {
      fullById.set(sp.id, sp);
    }
  }
  const placeById = new Map((params.places ?? []).map((pl) => [pl.id, pl]));
  const eventsByPerson = new Map<string, ArchiveEvent[]>();
  for (const ev of params.events ?? []) {
    for (const part of ev.participants ?? []) {
      const list = eventsByPerson.get(part.person_id) ?? [];
      list.push(ev);
      eventsByPerson.set(part.person_id, list);
    }
  }

  const fullIds = new Set(fullById.keys());
  const fullAdj = buildAdjacency(fullIds, params.fullKinship);
  const scopedAdj = buildAdjacency(new Set(scopedById.keys()), params.scopedKinship ?? params.fullKinship);

  const ancestorStatsCache = new Map<string, { count: number; maxDepth: number }>();
  const getAncestorStats = (personId: string): { count: number; maxDepth: number } => {
    const hit = ancestorStatsCache.get(personId);
    if (hit) return hit;
    const computed = countAncestorsAndDepth(personId, fullAdj.parentsOf);
    ancestorStatsCache.set(personId, computed);
    return computed;
  };

  // Step 1: Select primary focal roots
  const focalRoots: string[] = [];
  if (params.rootPersonId && scopedById.has(params.rootPersonId)) {
    focalRoots.push(params.rootPersonId);
  } else {
    const pivots = params.scopedPeople
      .filter((p) => (p.lineage_group ?? '').toLowerCase().includes('pivot'))
      .map((p) => ({ person: p, stats: getAncestorStats(p.id) }))
      .toSorted(
        (a, b) =>
          b.stats.count - a.stats.count ||
          b.stats.maxDepth - a.stats.maxDepth ||
          a.person.full_name.localeCompare(b.person.full_name)
      );

    if (pivots.length > 0) {
      for (const pv of pivots.slice(0, 2)) {
        focalRoots.push(pv.person.id);
      }
    } else {
      const ranked = params.scopedPeople
        .map((p) => {
          const stats = getAncestorStats(p.id);
          const birthY = extractEdtfYear(p.birth_edtf) ?? 0;
          return { person: p, stats, birthY };
        })
        .toSorted(
          (a, b) =>
            b.stats.count - a.stats.count ||
            b.stats.maxDepth - a.stats.maxDepth ||
            b.birthY - a.birthY ||
            a.person.full_name.localeCompare(b.person.full_name)
        );
      const top = ranked[0];
      if (top) {
        focalRoots.push(top.person.id);
      }
    }
  }

  interface ChartJob {
    readonly chartCode: string;
    readonly rootPersonId: string;
    readonly preferredRootKind?: ParentageKind | undefined;
    readonly titleOverride?: string;
    readonly subtitleOverride?: string;
    readonly parentChartCode?: string | undefined;
    readonly backRef?: string | undefined;
    readonly parentChartIndex?: number;
    readonly parentSlotAhnentafel?: number;
  }

  const builtCharts: Array<{
    chartId: string;
    chartCode: string;
    title: string;
    subtitle: string;
    maxDepth: 1 | 2 | 3 | 4;
    parentChartCode?: string | undefined;
    backRef?: string | undefined;
    rootPersonId: string;
    slots: AhnentafelSlot[];
    connectors: AhnentafelConnector[];
  }> = [];

  const rootedKeys = new Set<string>();
  const pendingContinuations: Array<{
    personId: string;
    sourceChartCode: string;
    sourceAhnentafel: number;
    parentChartIndex: number;
    affinityGroup: number;
  }> = [];

  const depthWords = ['One', 'Two', 'Three', 'Four'] as const;
  const romanGens = ['I', 'II', 'III', 'IV'] as const;

  let nextPrimaryNum = 1;

  const buildSingleChart = (job: ChartJob, affinityGroup: number): number | null => {
    const key = `${job.rootPersonId}::${job.preferredRootKind ?? 'primary'}`;
    if (rootedKeys.has(key) || builtCharts.length >= maxCharts) {
      return null;
    }
    rootedKeys.add(key);

    const rootPerson = fullById.get(job.rootPersonId);
    if (!rootPerson) return null;

    const slots: AhnentafelSlot[] = [];
    const connectors: AhnentafelConnector[] = [];
    const slotPersonByNum = new Map<number, string>();

    const rootPairs = resolvePersonParentPairs(
      job.rootPersonId,
      fullById,
      fullAdj.parentsOf,
      job.preferredRootKind
    );

    const makeSlot = (
      ahnNum: number,
      col: 0 | 1 | 2 | 3,
      rowInCol: number,
      personId: string,
      parentageKind?: ParentageKind
    ): AhnentafelSlot => {
      const scoped = scopedById.get(personId);
      if (!scoped) {
        return {
          ahnentafelNum: ahnNum,
          col,
          rowInCol,
          personId: null,
          name: 'Living — Private',
          lifespan: '',
          branchColor: '#9A9284',
          isRedactedLiving: true,
          parentageKind,
        };
      }
      const birthY = extractEdtfYear(scoped.birth_edtf);
      let displayName = restoreHistoricalNordicNameDiacritics(
        cleanPersonDisplayName(scoped.full_name),
        birthY
      );

      // Never format a Swedish farm/locality inside parentheses as a maiden surname (e.g. "Maja (Hosum Skattegard)")
      let farmFallbackPlace: string | undefined;
      const farmParenMatch = /^(.+?)\s*\(([^)]*(?:Skatteg[aå]rd|Parish|Torp|G[aå]rd)[^)]*)\)$/i.exec(
        displayName
      );
      if (farmParenMatch?.[1] && farmParenMatch[2]) {
        displayName = farmParenMatch[1].trim();
        farmFallbackPlace = `${restoreNordicPlaceDiacritics(farmParenMatch[2].trim())}, Sweden`;
      }

      // On biological companion chart #1, surface birth name if an alt_name matches biological father's surname
      let birthNameNote: string | undefined;
      if (ahnNum === 1 && job.preferredRootKind === 'biological' && job.backRef?.includes('Adoptive')) {
        const bioFather = rootPairs.primary?.fatherId ? fullById.get(rootPairs.primary.fatherId) : undefined;
        const bioSurname = bioFather?.surname?.toLowerCase() ?? '';
        const matchedAlt = (scoped.alt_names ?? []).find(
          (alt) => bioSurname && alt.toLowerCase().includes(bioSurname)
        );
        if (matchedAlt) {
          birthNameNote = `b. ${cleanPersonDisplayName(matchedAlt)}`;
        }
      }

      const spouseCount = (scopedAdj.spousesOf.get(scoped.id) ?? []).length;
      const rawLife = formatDeceasedLifespan(scoped);
      let lifespan = rawLife;
      if (!lifespan || lifespan === 'Dates unknown' || lifespan === 'Historical Record') {
        // Compute scholarly floruit from earliest documented child birth year when available
        const childYears = (fullAdj.childrenOf.get(scoped.id) ?? [])
          .map((cid) => extractEdtfYear(fullById.get(cid)?.birth_edtf))
          .filter((y): y is number => y !== null);
        if (childYears.length > 0) {
          const minChild = Math.min(...childYears);
          lifespan = `fl.\u00A0c.\u00A0${minChild - 25}`;
        } else {
          lifespan = 'dates unrecorded';
        }
      }

      const vitalPlaces = formatPersonPedigreePlaces(scoped, eventsByPerson, placeById, farmFallbackPlace);

      return {
        ahnentafelNum: ahnNum,
        col,
        rowInCol,
        personId: scoped.id,
        name: displayName,
        birthNameNote,
        lifespan,
        vitalPlaces,
        branchColor: colorForPerson(scoped),
        isRedactedLiving: false,
        marriageTag: spouseCount > 1 ? `${spouseCount} unions` : undefined,
        parentageKind,
      };
    };

    slots.push(makeSlot(1, 0, 0, job.rootPersonId));
    slotPersonByNum.set(1, job.rootPersonId);

    for (let col = 0; col < 3; col += 1) {
      const colStart = 1 << col;
      const colEnd = (1 << (col + 1)) - 1;
      for (let num = colStart; num <= colEnd; num += 1) {
        const childId = slotPersonByNum.get(num);
        if (!childId) continue;

        const pairs = num === 1 ? rootPairs : resolvePersonParentPairs(childId, fullById, fullAdj.parentsOf);
        const pair = pairs.primary;
        if (!pair) continue;

        const nextCol = (col + 1) as 1 | 2 | 3;
        const nextColStart = 1 << nextCol;

        if (pair.fatherId) {
          const fatherNum = num * 2;
          slotPersonByNum.set(fatherNum, pair.fatherId);
          slots.push(makeSlot(fatherNum, nextCol, fatherNum - nextColStart, pair.fatherId, pair.kind));
          connectors.push({ childAhnentafel: num, parentAhnentafel: fatherNum, kind: pair.kind });
        }
        if (pair.motherId) {
          const motherNum = num * 2 + 1;
          slotPersonByNum.set(motherNum, pair.motherId);
          slots.push(makeSlot(motherNum, nextCol, motherNum - nextColStart, pair.motherId, pair.kind));
          connectors.push({ childAhnentafel: num, parentAhnentafel: motherNum, kind: pair.kind });
        }
      }
    }

    const maxCol = Math.max(...slots.map((s) => s.col));
    const maxDepth = (maxCol + 1) as 1 | 2 | 3 | 4;
    const rootName = restoreHistoricalNordicNameDiacritics(
      cleanPersonDisplayName(rootPerson.full_name),
      extractEdtfYear(rootPerson.birth_edtf)
    );
    const depthLabel = depthWords[maxDepth - 1] ?? 'Four';
    const genSpan = maxDepth > 1 ? `Generations I–${romanGens[maxDepth - 1]}` : 'Generation I';
    const ancestorLabel = `${slots.length} documented ${slots.length === 1 ? 'ancestor' : 'ancestors'}`;

    const kindNote =
      rootPairs.primary?.kind === 'adoptive'
        ? `Adoptive Lineage · ${ancestorLabel} · ${genSpan}`
        : job.preferredRootKind === 'biological' && job.backRef?.includes('Adoptive')
          ? `Biological Lineage · ${ancestorLabel} · ${genSpan}`
          : job.parentChartCode
            ? `${depthLabel}-Generation Continuation · ${ancestorLabel}`
            : `${depthLabel}-Generation Ancestor Pedigree · ${ancestorLabel}`;

    const title = job.titleOverride ?? `${job.chartCode}: ${rootName}`;
    const subtitle = job.subtitleOverride ?? kindNote;

    const chartIdx = builtCharts.length;
    builtCharts.push({
      chartId: `pedigree-${job.chartCode.toLowerCase().replaceAll(/\s+/g, '-')}`,
      chartCode: job.chartCode,
      title,
      subtitle,
      maxDepth,
      parentChartCode: job.parentChartCode,
      backRef: job.backRef,
      rootPersonId: job.rootPersonId,
      slots,
      connectors,
    });

    if (job.parentChartIndex !== undefined && job.parentSlotAhnentafel !== undefined) {
      const parentChart = builtCharts[job.parentChartIndex];
      if (parentChart) {
        const sIdx = parentChart.slots.findIndex((s) => s.ahnentafelNum === job.parentSlotAhnentafel);
        const existingSlot = sIdx >= 0 ? parentChart.slots[sIdx] : undefined;
        if (existingSlot) {
          parentChart.slots[sIdx] = {
            ...existingSlot,
            continuationChartCode: job.chartCode,
          };
        }
      }
    }

    for (const slot of slots) {
      if (slot.col === 3 && slot.personId) {
        const hasParents = (fullAdj.parentsOf.get(slot.personId) ?? []).some((pid) => fullById.has(pid));
        if (hasParents) {
          pendingContinuations.push({
            personId: slot.personId,
            sourceChartCode: job.chartCode,
            sourceAhnentafel: slot.ahnentafelNum,
            parentChartIndex: chartIdx,
            affinityGroup,
          });
        }
      }
    }

    return chartIdx;
  };

  // Build primary charts (symmetric Chart 1A / Chart 1B when companion adoptive/biological line exists!)
  focalRoots.forEach((rootId, rootOrder) => {
    if (builtCharts.length >= maxCharts) return;
    const rootPairs = resolvePersonParentPairs(rootId, fullById, fullAdj.parentsOf);
    const hasCompanion = Boolean(rootPairs.companion);
    const primaryCode = hasCompanion ? `Chart ${nextPrimaryNum}A` : `Chart ${nextPrimaryNum}`;
    const primaryAffinity = rootOrder === 1 ? 0 : 1; // Keep Chart 2's continuations adjacent to Chart 2!
    const primaryIdx = buildSingleChart(
      {
        chartCode: primaryCode,
        rootPersonId: rootId,
        preferredRootKind: rootPairs.primary?.kind,
      },
      primaryAffinity
    );

    if (primaryIdx !== null && rootPairs.companion && builtCharts.length < maxCharts) {
      const companionCode = `Chart ${nextPrimaryNum}B`;
      const companionLabel = rootPairs.companion.kind === 'biological' ? 'Biological Line' : 'Adoptive Line';
      const primaryLabel = rootPairs.primary?.kind === 'adoptive' ? 'Adoptive Line' : 'Biological Line';
      const companionIdx = buildSingleChart(
        {
          chartCode: companionCode,
          rootPersonId: rootId,
          preferredRootKind: rootPairs.companion.kind,
          parentChartCode: primaryCode,
          backRef: `← ${primaryLabel} · ${primaryCode} ({{CHART_PG:${primaryCode}}})`,
        },
        primaryAffinity
      );
      if (companionIdx !== null) {
        const primaryChart = builtCharts[primaryIdx];
        const rootSlot = primaryChart?.slots[0];
        if (primaryChart && rootSlot) {
          primaryChart.slots[0] = {
            ...rootSlot,
            companionChartRef: `${companionLabel} → ${companionCode} ({{CHART_PG:${companionCode}}})`,
          };
        }
      }
    }
    nextPrimaryNum += 1;
  });

  // Order continuations by branch affinity (so Chart 2's Swedish continuations immediately face Chart 2!),
  // then by richness (deepest/broadest lineages first)
  while (pendingContinuations.length > 0 && builtCharts.length < maxCharts) {
    pendingContinuations.sort((a, b) => {
      if (a.affinityGroup !== b.affinityGroup) return a.affinityGroup - b.affinityGroup;
      const sa = getAncestorStats(a.personId);
      const sb = getAncestorStats(b.personId);
      const aSparse = sa.count <= 4;
      const bSparse = sb.count <= 4;
      if (aSparse && bSparse && a.parentChartIndex === b.parentChartIndex) {
        return a.sourceAhnentafel - b.sourceAhnentafel;
      }
      return sb.count - sa.count || sb.maxDepth - sa.maxDepth || a.sourceAhnentafel - b.sourceAhnentafel;
    });
    const next = pendingContinuations.shift();
    if (!next) break;
    const code = `Chart ${nextPrimaryNum}`;
    const idx = buildSingleChart(
      {
        chartCode: code,
        rootPersonId: next.personId,
        parentChartCode: next.sourceChartCode,
        backRef: `← From ${next.sourceChartCode}, #${next.sourceAhnentafel} ({{CHART_PG:${next.sourceChartCode}}})`,
        parentChartIndex: next.parentChartIndex,
        parentSlotAhnentafel: next.sourceAhnentafel,
      },
      next.affinityGroup
    );
    if (idx !== null) {
      nextPrimaryNum += 1;
    }
  }

  // Cross-link pivot spouses across ALL primary + companion charts (including Chart 1B!)
  const primaryChartsByRootId = new Map<string, string[]>();
  for (const ch of builtCharts) {
    if (
      !ch.parentChartCode ||
      ch.backRef?.includes('Adoptive Line') ||
      ch.backRef?.includes('Biological Line')
    ) {
      const list = primaryChartsByRootId.get(ch.rootPersonId) ?? [];
      list.push(ch.chartCode);
      primaryChartsByRootId.set(ch.rootPersonId, list);
    }
  }
  for (const ch of builtCharts) {
    const isPrimaryOrCompanion =
      !ch.parentChartCode || ch.backRef?.includes('Adoptive Line') || ch.backRef?.includes('Biological Line');
    if (!isPrimaryOrCompanion) continue;
    const rootSlot = ch.slots[0];
    if (!rootSlot?.personId) continue;
    const spouseIds = scopedAdj.spousesOf.get(rootSlot.personId) ?? [];
    for (const sid of spouseIds) {
      const targetCodes = primaryChartsByRootId.get(sid);
      const sp = scopedById.get(sid);
      if (targetCodes && targetCodes.length > 0 && sp && !targetCodes.includes(ch.chartCode)) {
        const spName = cleanPersonDisplayName(sp.full_name);
        const refStr =
          targetCodes.length >= 2
            ? `m. ${spName} · Charts ${targetCodes[0]?.replace('Chart ', '')}–${targetCodes[targetCodes.length - 1]?.replace('Chart ', '')} ({{CHART_PG:${targetCodes[0]}}}–{{CHART_PG:${targetCodes[targetCodes.length - 1]}}})`
            : `m. ${spName} · ${targetCodes[0]} ({{CHART_PG:${targetCodes[0]}}})`;
        ch.slots[0] = {
          ...rootSlot,
          spouseChartRef: refStr,
        };
        break;
      }
    }
  }

  return { charts: builtCharts, branchLegend };
}

/**
 * Packs sparse terminal continuation pedigree charts (`<= 5` documented ancestors) into
 * balanced 2-up or 1+2 stacked archival plates so NO hardcover page is wasted on a 2–4 box stub.
 */
export function packPedigreeChartsIntoPlates(
  charts: readonly AhnentafelPedigreeChart[]
): readonly AhnentafelPedigreePlate[] {
  const plates: AhnentafelPedigreePlate[] = [];
  let i = 0;

  while (i < charts.length) {
    const cur = charts[i];
    if (!cur) break;
    const isSparseContinuation =
      Boolean(cur.parentChartCode) && !cur.backRef?.includes('Line ·') && cur.slots.length <= 5;

    if (!isSparseContinuation) {
      plates.push({
        plateId: cur.chartId,
        layout: 'single',
        heading: `Ancestor Pedigree — ${cur.title}`,
        subtitle: cur.subtitle,
        charts: [cur],
      });
      i += 1;
      continue;
    }

    // Look ahead for consecutive sparse continuations to pack cleanly
    const next1 = charts[i + 1];
    const next2 = charts[i + 2];
    const next1Sparse =
      Boolean(next1?.parentChartCode) &&
      !next1?.backRef?.includes('Line ·') &&
      (next1?.slots.length ?? 99) <= 5;
    const next2Sparse =
      Boolean(next2?.parentChartCode) &&
      !next2?.backRef?.includes('Line ·') &&
      (next2?.slots.length ?? 99) <= 4;

    if (next1 && next1Sparse && next2 && next2Sparse && next1.maxDepth <= 2 && next2.maxDepth <= 2) {
      // 1+2 stacked plate: top full-width chart + bottom two side-by-side 2-generation charts!
      const totalAnc = cur.slots.length + next1.slots.length + next2.slots.length;
      plates.push({
        plateId: `${cur.chartId}-${next1.chartId}-${next2.chartId}`,
        layout: 'stacked-1plus2',
        heading: `Ancestor Pedigree — Continuation Charts ${cur.chartCode.replace('Chart ', '')}, ${next1.chartCode.replace('Chart ', '')} & ${next2.chartCode.replace('Chart ', '')}`,
        subtitle: `Extended Ancestral Branches · ${totalAnc} documented ancestors across three continuation lines`,
        charts: [cur, next1, next2],
      });
      i += 3;
      continue;
    }

    if (next1 && next1Sparse) {
      const totalAnc = cur.slots.length + next1.slots.length;
      plates.push({
        plateId: `${cur.chartId}-${next1.chartId}`,
        layout: 'stacked-2up',
        heading: `Ancestor Pedigree — Continuation Charts ${cur.chartCode.replace('Chart ', '')} & ${next1.chartCode.replace('Chart ', '')}`,
        subtitle: `Extended Ancestral Branches · ${totalAnc} documented ancestors across two continuation lines`,
        charts: [cur, next1],
      });
      i += 2;
      continue;
    }

    plates.push({
      plateId: cur.chartId,
      layout: 'single',
      heading: `Ancestor Pedigree — ${cur.title}`,
      subtitle: cur.subtitle,
      charts: [cur],
    });
    i += 1;
  }

  return plates;
}

/**
 * Paginates archival endnotes dynamically by estimated wrapped line budget across
 * a 2-column landscape page so long Evidence Explained citations NEVER clip mid-sentence
 * or silently drop notes across page breaks.
 */
export function paginateEndnotesByLineBudget<T>(
  items: readonly T[],
  getPlainText: (item: T, index: number) => string,
  options?: {
    readonly charsPerLine?: number;
    readonly maxLinesPerPage?: number;
    readonly maxItemsPerPage?: number;
  }
): Array<{ readonly startNum: number; readonly items: readonly T[] }> {
  const charsPerLine = options?.charsPerLine ?? 48;
  const maxLinesPerPage = options?.maxLinesPerPage ?? 52;
  const maxItemsPerPage = options?.maxItemsPerPage ?? 16;
  const pages: Array<{ readonly startNum: number; readonly items: readonly T[] }> = [];
  let curItems: T[] = [];
  let curStart = 1;
  let curLines = 0;

  items.forEach((item, idx) => {
    const text = getPlainText(item, idx);
    const estLines = Math.max(2, Math.ceil(text.length / charsPerLine) + 1);
    if (
      curItems.length > 0 &&
      (curLines + estLines > maxLinesPerPage || curItems.length >= maxItemsPerPage)
    ) {
      pages.push({ startNum: curStart, items: curItems });
      curStart = idx + 1;
      curItems = [item];
      curLines = estLines;
    } else {
      curItems.push(item);
      curLines += estLines;
    }
  });
  if (curItems.length > 0) {
    pages.push({ startNum: curStart, items: curItems });
  }
  return pages;
}

/**
 * Cleans redundant same-year residence rows (e.g. multiple 1940 census residence duplicates)
 * and normalizes awkward "resided in Rural" phrasing into clean archival prose.
 */
function confidenceRank(sources?: readonly { readonly confidence?: string | undefined }[]): number {
  const norm = (sources?.[0]?.confidence ?? 'medium').toLowerCase();
  if (norm === 'high' || norm === 'confirmed') return 3;
  if (norm === 'medium' || norm === 'inferred') return 2;
  return 1;
}

export function deduplicateChronologicalEvents<
  T extends Pick<ArchiveEvent, 'edtf_date' | 'title' | 'category' | 'event_kind'> & {
    readonly sources?: readonly { readonly confidence?: string | undefined }[] | undefined;
  },
>(events: readonly T[]): T[] {
  const seenResidenceIdx = new Map<string, number>();
  const out: T[] = [];
  for (const ev of events) {
    const isRes =
      ev.category === 'residence' ||
      ev.event_kind === 'residence_anchor' ||
      /\bresided\b|\bcensus\b/i.test(ev.title);
    const yr = extractEdtfYear(ev.edtf_date);
    if (isRes && yr !== null) {
      const key = `${yr}::${ev.category ?? ev.event_kind ?? 'res'}`;
      const prevIdx = seenResidenceIdx.get(key);
      if (prevIdx !== undefined) {
        const prev = out[prevIdx];
        if (prev && confidenceRank(ev.sources) > confidenceRank(prev.sources)) {
          out[prevIdx] = ev;
        }
        continue;
      }
      seenResidenceIdx.set(key, out.length);
    }
    out.push(ev);
  }
  return out;
}

// =============================================================================
// INLINE CITATION PROOF IMAGERY — ALGORITHM & PRINT PLACEMENT ENGINE
// =============================================================================

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
}

export type ProofPrintLayout = 'panoramic-strip' | 'landscape-card' | 'portrait-card';

export interface SelectedInlineProofExhibit {
  readonly media: MediaItem;
  readonly figNum: number;
  readonly footnoteNums: readonly number[];
  readonly layout: ProofPrintLayout;
  readonly aspectRatio: number;
  readonly placement: 'opener-rail' | 'opener-main' | 'continuation-inline';
  readonly afterBlockIndex?: number | undefined;
}

export interface ContinuationPagePlan {
  readonly items: readonly (
    | { readonly type: 'block'; readonly block: RenderedNarrativeBlock }
    | { readonly type: 'proof'; readonly exhibit: SelectedInlineProofExhibit }
  )[];
  readonly includeOverflowEvents: boolean;
}

export function parseImageBytesDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    view.getUint8(0) === 0x89 &&
    view.getUint8(1) === 0x50 &&
    view.getUint8(2) === 0x4e &&
    view.getUint8(3) === 0x47
  ) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) {
      return { width, height, aspectRatio: Number((width / height).toFixed(3)) };
    }
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 30 &&
    view.getUint32(0, false) === 0x52494646 &&
    view.getUint32(8, false) === 0x57454250
  ) {
    const chunk = String.fromCharCode(
      view.getUint8(12),
      view.getUint8(13),
      view.getUint8(14),
      view.getUint8(15)
    );
    if (chunk === 'VP8X') {
      const width = 1 + (view.getUint8(24) | (view.getUint8(25) << 8) | (view.getUint8(26) << 16));
      const height = 1 + (view.getUint8(27) | (view.getUint8(28) << 8) | (view.getUint8(29) << 16));
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: Number((width / height).toFixed(3)) };
      }
    } else if (chunk === 'VP8 ') {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: Number((width / height).toFixed(3)) };
      }
    } else if (chunk === 'VP8L') {
      const b0 = view.getUint8(21);
      const b1 = view.getUint8(22);
      const b2 = view.getUint8(23);
      const b3 = view.getUint8(24);
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: Number((width / height).toFixed(3)) };
      }
    }
  }

  // JPEG: FF D8 ... scan segments until SOF0 (C0), SOF1 (C1), SOF2 (C2)
  if (view.getUint8(0) === 0xff && view.getUint8(1) === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (view.getUint8(offset) !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.length && view.getUint8(offset) === 0xff) {
        offset += 1;
      }
      if (offset >= bytes.length) break;
      const marker = view.getUint8(offset);
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2) break;
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && offset + 7 < bytes.length) {
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        if (width > 0 && height > 0) {
          return { width, height, aspectRatio: Number((width / height).toFixed(3)) };
        }
      }
      offset += segLen;
    }
  }

  return null;
}

const DATA_URI_DIMS_CACHE = new Map<string, ImageDimensions | null>();

export function parseImageDataUriDimensions(dataUri: string): ImageDimensions | null {
  if (!dataUri.startsWith('data:image/')) return null;
  const cacheKey =
    dataUri.length <= 256 ? dataUri : `${dataUri.length}:${dataUri.slice(0, 128)}:${dataUri.slice(-64)}`;
  if (DATA_URI_DIMS_CACHE.has(cacheKey)) {
    return DATA_URI_DIMS_CACHE.get(cacheKey) ?? null;
  }
  const commaIdx = dataUri.indexOf(',');
  if (commaIdx < 0) return null;
  const meta = dataUri.slice(0, commaIdx).toLowerCase();
  if (!meta.includes(';base64')) return null;

  // Decode enough prefix bytes to reach PNG IHDR (24B), WebP VP8 (30B), or JPEG SOF0/2 (up to ~64KB)
  const b64Prefix = dataUri.slice(commaIdx + 1, commaIdx + 1 + 96000);
  let parsed: ImageDimensions | null = null;
  try {
    parsed = parseImageBytesDimensions(Buffer.from(b64Prefix, 'base64'));
  } catch {
    parsed = null;
  }
  if (DATA_URI_DIMS_CACHE.size >= 512) {
    const oldestKey = DATA_URI_DIMS_CACHE.keys().next().value;
    if (oldestKey !== undefined) DATA_URI_DIMS_CACHE.delete(oldestKey);
  }
  DATA_URI_DIMS_CACHE.set(cacheKey, parsed);
  return parsed;
}

/**
 * Classifies an archival proof image into its optimal print frame geometry:
 * - `panoramic-strip` (AR >= 2.15): wide stitched census rows -> full-width span
 * - `landscape-card` (1.15 <= AR < 2.15): census ledgers, draft cards, plat maps -> single column full width
 * - `portrait-card` (AR < 1.15): book pages, death certificates, tall obits, headstones -> generous side-placard frame
 */
export function classifyProofPrintLayout(
  dims: ImageDimensions | null,
  kind?: string | null,
  caption?: string | null
): { readonly layout: ProofPrintLayout; readonly aspectRatio: number } {
  if (dims) {
    if (dims.aspectRatio >= 2.15) {
      return { layout: 'panoramic-strip', aspectRatio: dims.aspectRatio };
    }
    if (dims.aspectRatio >= 1.15) {
      return { layout: 'landscape-card', aspectRatio: dims.aspectRatio };
    }
    return { layout: 'portrait-card', aspectRatio: dims.aspectRatio };
  }
  const lowCap = (caption ?? '').toLowerCase();
  if (/census|population schedule|mantalsl/.test(lowCap)) {
    return { layout: 'panoramic-strip', aspectRatio: 2.6 };
  }
  if (
    kind === 'headstone' ||
    kind === 'portrait' ||
    /death certificate|birth certificate|marriage|certificate|license|obituary|obit|gravestone|headstone|marker|biography|county history|history of|plat book|leaf |leaves |p\.[\s\u00A0]|pp\.[\s\u00A0]|morning report|special order|discharge|enlistment|baptism|confirmation|burial|rippikirja|husf[öo]rh[öo]r/.test(
      lowCap
    )
  ) {
    return { layout: 'portrait-card', aspectRatio: 0.76 };
  }
  return { layout: 'landscape-card', aspectRatio: 1.45 };
}

/**
 * Decoupled editorial algorithm that selects, deduplicates, classifies, and places
 * primary-source proof scans (`record_scan`, `document_scan`, `headstone`) inline
 * within a person's biographical dossier and continuation pages.
 */
export function selectInlineBiographyProofMedia(params: {
  readonly personId?: string | undefined;
  readonly blocks: readonly RenderedNarrativeBlock[];
  readonly openingBlockCount: number;
  readonly personMedia: readonly MediaItem[];
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly mediaBySourceId: ReadonlyMap<string, readonly MediaItem[]>;
  readonly cameoMediaId?: string | undefined;
  readonly hasPortraitCameo: boolean;
  readonly isRenderableUri: (uri: string | undefined | null) => boolean;
  readonly maxContinuationExhibits?: number | undefined;
  readonly imageDimensionsByFile?:
    | Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
    | undefined;
}): {
  readonly openerRailExhibit: SelectedInlineProofExhibit | null;
  readonly openerMainExhibit: SelectedInlineProofExhibit | null;
  readonly continuationExhibits: readonly SelectedInlineProofExhibit[];
  readonly embeddedMediaIds: ReadonlySet<string>;
} {
  const maxCont = params.maxContinuationExhibits ?? 4;

  interface CandidateProof {
    readonly media: MediaItem;
    readonly firstBlockIndex: number;
    readonly footnoteNums: Set<number>;
    readonly layout: ProofPrintLayout;
    readonly aspectRatio: number;
    readonly citedInProse: boolean;
  }

  const candidatesById = new Map<string, CandidateProof>();

  const considerMedia = (
    media: MediaItem | undefined,
    blockIdx: number,
    footnoteNum: number | undefined,
    citedInProse: boolean
  ): void => {
    if (!media || media.id === params.cameoMediaId) return;
    if (!params.isRenderableUri(media.file)) return;
    if (media.kind === 'portrait') return;
    if (
      params.personId &&
      media.kind === 'headstone' &&
      media.person_id &&
      media.person_id !== params.personId
    ) {
      return;
    }

    const existing = candidatesById.get(media.id);
    if (existing) {
      if (footnoteNum) existing.footnoteNums.add(footnoteNum);
      return;
    }

    const lookupExternalDims = (fileUri: string): ImageDimensions | null => {
      const map = params.imageDimensionsByFile;
      if (!map) return null;
      const direct = map[fileUri];
      if (direct && direct.widthPx > 0 && direct.heightPx > 0) {
        return {
          width: direct.widthPx,
          height: direct.heightPx,
          aspectRatio: Number((direct.widthPx / direct.heightPx).toFixed(3)),
        };
      }
      const cleanPath = fileUri.split('?')[0] ?? fileUri;
      const lastSlash = cleanPath.lastIndexOf('/');
      const rawBase = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : cleanPath;
      let decodedBase = rawBase;
      try {
        decodedBase = decodeURIComponent(rawBase);
      } catch {
        decodedBase = rawBase;
      }
      const byBase = map[decodedBase] ?? map[rawBase];
      if (byBase && byBase.widthPx > 0 && byBase.heightPx > 0) {
        return {
          width: byBase.widthPx,
          height: byBase.heightPx,
          aspectRatio: Number((byBase.widthPx / byBase.heightPx).toFixed(3)),
        };
      }
      return null;
    };
    const dims = lookupExternalDims(media.file) ?? parseImageDataUriDimensions(media.file);
    if (dims && (dims.width < 120 || dims.height < 80)) {
      return; // Skip tiny unreadable thumbnails
    }
    const { layout, aspectRatio } = classifyProofPrintLayout(dims, media.kind, media.caption);
    const fnSet = new Set<number>();
    if (footnoteNum) fnSet.add(footnoteNum);
    candidatesById.set(media.id, {
      media,
      firstBlockIndex: blockIdx,
      footnoteNums: fnSet,
      layout,
      aspectRatio,
      citedInProse,
    });
  };

  // 1. Walk narrative blocks in reading order to capture inline [^src_id|med_id] & [^src_id] proof links
  params.blocks.forEach((blk, idx) => {
    for (const ref of blk.proofRefs) {
      if (ref.mediaId) {
        considerMedia(params.mediaById.get(ref.mediaId), idx, ref.footnoteNum, true);
      } else {
        const linked = params.mediaBySourceId.get(ref.sourceId);
        if (linked?.[0]) {
          considerMedia(linked[0], idx, ref.footnoteNum, true);
        }
      }
    }
  });

  // 2. Supplement with direct personMedia proof items (for biographies without inline pipe tokens)
  for (const m of params.personMedia) {
    considerMedia(m, params.openingBlockCount, undefined, false);
  }

  const allCandidates = [...candidatesById.values()];
  if (allCandidates.length === 0) {
    return {
      openerRailExhibit: null,
      openerMainExhibit: null,
      continuationExhibits: [],
      embeddedMediaIds: new Set<string>(),
    };
  }

  const usedIds = new Set<string>();
  const kindCounts = new Map<string, number>();
  const markUsed = (c: CandidateProof): void => {
    usedIds.add(c.media.id);
    const k = c.media.kind || 'document_scan';
    kindCounts.set(k, (kindCounts.get(k) ?? 0) + 1);
  };

  // 3. Opener Left-Rail Exhibit (ONLY when subject has no portrait cameo!)
  // Prefer portrait/near-square headstone or primary vital record cited in the biography.
  let openerRailRaw: CandidateProof | null = null;
  if (!params.hasPortraitCameo) {
    const railCandidates = allCandidates
      .filter((c) => !usedIds.has(c.media.id) && c.aspectRatio <= 1.48)
      .toSorted((a, b) => {
        const score = (c: CandidateProof): number =>
          (params.personId && c.media.person_id === params.personId ? 35 : 0) +
          (c.media.kind === 'headstone' ? 30 : c.media.kind === 'record_scan' ? 20 : 12) +
          (c.citedInProse ? 10 : 0) +
          (c.firstBlockIndex < params.openingBlockCount ? 8 : 0) -
          Math.abs(c.aspectRatio - 0.9) * 10;
        return score(b) - score(a);
      });
    openerRailRaw = railCandidates[0] ?? null;
    if (openerRailRaw) markUsed(openerRailRaw);
  }

  // 4. Opener Main Exhibit: a wide/landscape proof scan directly cited in the opening paragraphs!
  let openerMainRaw: CandidateProof | null = null;
  const openerMainCandidates = allCandidates
    .filter((c) => !usedIds.has(c.media.id) && c.citedInProse && c.firstBlockIndex < params.openingBlockCount)
    .toSorted((a, b) => {
      const score = (c: CandidateProof): number =>
        (c.layout === 'panoramic-strip' ? 25 : c.layout === 'landscape-card' ? 15 : 10) +
        (c.media.kind === 'record_scan' || c.media.kind === 'document_scan' ? 10 : 0);
      return score(b) - score(a);
    });
  openerMainRaw = openerMainCandidates[0] ?? null;
  if (openerMainRaw) markUsed(openerMainRaw);

  // 5. Continuation Inline Exhibits: place directly after the citing paragraph, enforcing spacing & diversity!
  const contSelectedRaw: CandidateProof[] = [];
  const contCandidates = allCandidates
    .filter((c) => !usedIds.has(c.media.id) && c.firstBlockIndex >= params.openingBlockCount)
    .toSorted((a, b) => a.firstBlockIndex - b.firstBlockIndex);

  // Group by paragraph index so each paragraph picks at most 1 best-diverse exhibit
  const byBlock = new Map<number, CandidateProof[]>();
  for (const c of contCandidates) {
    const arr = byBlock.get(c.firstBlockIndex) ?? [];
    arr.push(c);
    byBlock.set(c.firstBlockIndex, arr);
  }

  let lastExhibitBlockIdx = -10;
  for (const [blkIdx, group] of [...byBlock.entries()].toSorted((a, b) => a[0] - b[0])) {
    if (contSelectedRaw.length >= maxCont) break;
    // Keep at least 1 paragraph of breathing room between exhibits (unless panoramic vs portrait)
    if (blkIdx - lastExhibitBlockIdx < 1) continue;
    const best = group
      .filter((c) => !usedIds.has(c.media.id))
      .toSorted((a, b) => {
        const score = (c: CandidateProof): number => {
          const kCount = kindCounts.get(c.media.kind || 'document_scan') ?? 0;
          return (
            (params.personId && c.media.person_id === params.personId ? 24 : -18) +
            (c.citedInProse ? 20 : 0) +
            (c.media.kind === 'record_scan' ? 14 : c.media.kind === 'document_scan' ? 12 : 6) +
            (c.layout === 'panoramic-strip' ? 6 : c.layout === 'landscape-card' ? 4 : 2) -
            kCount * 9
          );
        };
        return score(b) - score(a);
      })[0];
    if (best) {
      markUsed(best);
      contSelectedRaw.push(best);
      lastExhibitBlockIdx = blkIdx;
    }
  }

  // Assign sequential Figure numbers in natural reading order
  let figNum = 0;
  const toExhibit = (
    c: CandidateProof,
    placement: SelectedInlineProofExhibit['placement'],
    afterBlockIndex?: number
  ): SelectedInlineProofExhibit => {
    figNum += 1;
    return {
      media: c.media,
      figNum,
      footnoteNums: [...c.footnoteNums].toSorted((a, b) => a - b),
      layout: c.layout,
      aspectRatio: c.aspectRatio,
      placement,
      afterBlockIndex,
    };
  };

  const openerRailExhibit = openerRailRaw ? toExhibit(openerRailRaw, 'opener-rail') : null;
  const openerMainExhibit = openerMainRaw ? toExhibit(openerMainRaw, 'opener-main') : null;
  const continuationExhibits = contSelectedRaw.map((c) =>
    toExhibit(c, 'continuation-inline', c.firstBlockIndex)
  );

  return {
    openerRailExhibit,
    openerMainExhibit,
    continuationExhibits,
    embeddedMediaIds: usedIds,
  };
}

/**
 * Paginates biography continuation blocks + inline proof exhibits into balanced
 * 2-column archival pages with:
 * - Zero orphaned section headings at the bottom of any page
 * - Accurate column-point height budgets (accounting for full-width panoramic strips)
 * - Guaranteed placement of overflow chronological life events
 */
export function paginateBiographyContinuationPages(params: {
  readonly continuationBlocks: readonly RenderedNarrativeBlock[];
  readonly blockIndexOffset: number;
  readonly continuationExhibits: readonly SelectedInlineProofExhibit[];
  readonly overflowEventCount: number;
  readonly maxPages?: number | undefined;
  readonly maxColPt?: number | undefined;
  readonly charsPerColLine?: number | undefined;
}): readonly ContinuationPagePlan[] {
  const maxPages = params.maxPages ?? 4;
  const MAX_COL_PT = params.maxColPt ?? 778;
  const charsPerColLine = params.charsPerColLine ?? 58;

  type PlanItem = ContinuationPagePlan['items'][number];
  const exhibitsByBlock = new Map<number, SelectedInlineProofExhibit[]>();
  for (const ex of params.continuationExhibits) {
    if (ex.afterBlockIndex !== undefined) {
      const arr = exhibitsByBlock.get(ex.afterBlockIndex) ?? [];
      arr.push(ex);
      exhibitsByBlock.set(ex.afterBlockIndex, arr);
    }
  }

  // Build flat stream of atomic units: headings bind to their following paragraph!
  const stream: PlanItem[] = [];
  params.continuationBlocks.forEach((blk, relIdx) => {
    stream.push({ type: 'block', block: blk });
    const absIdx = params.blockIndexOffset + relIdx;
    const exs = exhibitsByBlock.get(absIdx);
    if (exs) {
      for (const ex of exs) {
        stream.push({ type: 'proof', exhibit: ex });
      }
    }
  });

  // Drop any trailing lone heading at the very end of the biography stream
  while (stream.length > 0) {
    const last = stream[stream.length - 1];
    if (last?.type === 'block' && last.block.kind === 'heading') {
      stream.pop();
    } else {
      break;
    }
  }

  const estimateItemPt = (item: PlanItem): number => {
    if (item.type === 'proof') {
      if (item.exhibit.layout === 'panoramic-strip') return 262; // Spans both columns (up to 2.15in) + column balance slack
      if (item.exhibit.layout === 'portrait-card') return 232; // Generous 2.85in tall side-placard portrait frame
      return 235; // Full-column-width landscape card (up to 2.35in tall + caption)
    }
    if (item.block.kind === 'heading') return 44;
    if (item.block.kind === 'blockquote') {
      const qLines = Math.max(2, Math.ceil(item.block.plainText.length / Math.max(36, charsPerColLine - 6)));
      return qLines * 14.0 + 14;
    }
    const lines = Math.max(2, Math.ceil(item.block.plainText.length / charsPerColLine));
    return lines * 14.4 + 6;
  };

  const rawPages: { items: PlanItem[]; usedPt: number }[] = [];
  let curItems: PlanItem[] = [];
  let curPt = 0;

  for (let i = 0; i < stream.length; i += 1) {
    const item = stream[i];
    if (!item) continue;
    const itemPt = estimateItemPt(item);
    // Keep heading attached to its following paragraph. Only bind a following proof exhibit
    // when the page does NOT yet hold a proof exhibit (otherwise flow prose cleanly beneath the existing exhibit!).
    const pageHasProof = curItems.some((x) => x.type === 'proof');
    let lookaheadPt = 0;
    if (item.type === 'block' && item.block.kind === 'heading') {
      const next1 = stream[i + 1];
      if (next1) {
        lookaheadPt += Math.min(135, estimateItemPt(next1));
        const next2 = stream[i + 2];
        if (
          !pageHasProof &&
          next2?.type === 'proof' &&
          itemPt + lookaheadPt + estimateItemPt(next2) <= MAX_COL_PT
        ) {
          lookaheadPt += estimateItemPt(next2);
        }
      }
    } else if (
      item.type === 'block' &&
      (item.block.kind === 'paragraph' || item.block.kind === 'blockquote')
    ) {
      const next1 = stream[i + 1];
      if (!pageHasProof && next1?.type === 'proof' && itemPt + estimateItemPt(next1) <= MAX_COL_PT) {
        lookaheadPt += estimateItemPt(next1);
      }
    }
    const neededPt = itemPt + lookaheadPt;

    if (curItems.length > 0 && ((item.type === 'proof' && pageHasProof) || curPt + neededPt > MAX_COL_PT)) {
      rawPages.push({ items: curItems, usedPt: curPt });
      if (rawPages.length >= maxPages) {
        curItems = [];
        curPt = 0;
        break;
      }
      curItems = [item];
      curPt = itemPt;
    } else {
      curItems.push(item);
      curPt += itemPt;
    }
  }

  if (curItems.length > 0 && rawPages.length < maxPages) {
    rawPages.push({ items: curItems, usedPt: curPt });
  }

  // Safety pass: never leave a lone heading as the last item on any page
  for (let pIdx = 0; pIdx < rawPages.length; pIdx += 1) {
    const pg = rawPages[pIdx];
    if (!pg) continue;
    while (pg.items.length > 0) {
      const tail = pg.items[pg.items.length - 1];
      if (tail?.type === 'block' && tail.block.kind === 'heading') {
        pg.items.pop();
        const nextPg = rawPages[pIdx + 1];
        if (nextPg) {
          nextPg.items.unshift(tail);
        }
      } else {
        break;
      }
    }
  }

  const nonEmpty = rawPages.filter((p) => p.items.length > 0);
  const eventsPt = params.overflowEventCount > 0 ? (32 + params.overflowEventCount * 21) * 2 : 0;

  if (nonEmpty.length === 0 && params.overflowEventCount > 0) {
    return [{ items: [], includeOverflowEvents: true }];
  }

  const plans: ContinuationPagePlan[] = nonEmpty.map((pg, idx) => ({
    items: pg.items,
    includeOverflowEvents:
      params.overflowEventCount > 0 &&
      params.overflowEventCount <= 10 &&
      idx === nonEmpty.length - 1 &&
      pg.usedPt + eventsPt <= MAX_COL_PT - 30,
  }));

  // If overflow events didn't fit on the final prose page, give them a clean continuation page
  if (params.overflowEventCount > 0 && !plans.some((p) => p.includeOverflowEvents)) {
    plans.push({ items: [], includeOverflowEvents: true });
  }

  return plans;
}

import {
  type ArchiveBundle,
  type ArchiveEvent,
  type BookIrRecipeChapter,
  type BookIrRecipeGroup,
  type BookIrRecipeItem,
  collectLivingNames,
  compileLivingNamePattern,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  resolveEffectiveLiving,
  type SourceRecord,
  scrubLivingNames,
} from '@kinloom/core';
import { cleanPersonDisplayName, restoreNordicPlaceDiacritics } from './bookArchivalText.js';
import { formatInlineProofCaption, type RenderedNarrativeBlock } from './bookMarkdownProofs.js';
import { typographize } from './bookTypography.js';
import { type RedactedBookArchive, runBookPrivacyGate } from './privacyGate.js';
import type { BookEdition } from './types.js';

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
  /** True for Tier 2 minimal living slots in Private Family Editions (name + b. YYYY only, zero places). */
  readonly isLiving?: boolean | undefined;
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

export interface ParsedEdtfSortDate {
  readonly year: number;
  readonly month: number | null;
  readonly day: number | null;
}

function stripRepeatedEdgeDots(value: string): string {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) === 46) {
    start += 1;
  }
  const trimmedStart = start >= 2 ? start : 0;

  let end = value.length;
  while (end > trimmedStart && value.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  const trimmedEnd = value.length - end >= 2 ? end : value.length;

  return value.slice(trimmedStart, trimmedEnd);
}

function replaceAsciiArrows(value: string): string {
  if (!value.includes('->')) {
    return value;
  }
  const parts = value.split('->');
  const lastIndex = parts.length - 1;
  return parts
    .map((part, index) => {
      let next = part;
      if (index > 0) {
        next = next.trimStart();
      }
      if (index < lastIndex) {
        next = next.trimEnd();
      }
      return next;
    })
    .join(' → ');
}

const STRUCTURED_EDTF_RE = /^(-?\d{2,4}[Xx]{0,2})(?:-(\d{2}|[Xx]{2}))?(?:-(\d{2}|[Xx]{2}))?$/;
const TWO_DIGITS_RE = /^\d{2}$/;
const FALLBACK_FOUR_DIGIT_YEAR_RE = /(?:^|[^\d-])(-?\d{4})(?!\d)/;

/**
 * Zero-allocation fast path for canonical ASCII ISO dates (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`).
 * Returns packed integer `year * 10000 + (month ?? 99) * 100 + (day ?? 99)`, or `Number.NaN`
 * if the string needs the full EDTF fallback parser.
 */
function tryParseCanonicalEdtfKey(edtf: string): number {
  const len = edtf.length;
  if (len !== 10 && len !== 4 && len !== 7) {
    return Number.NaN;
  }
  const c0 = edtf.charCodeAt(0);
  const c1 = edtf.charCodeAt(1);
  const c2 = edtf.charCodeAt(2);
  const c3 = edtf.charCodeAt(3);
  if (c0 < 48 || c0 > 57 || c1 < 48 || c1 > 57 || c2 < 48 || c2 > 57 || c3 < 48 || c3 > 57) {
    return Number.NaN;
  }
  const year = (c0 - 48) * 1000 + (c1 - 48) * 100 + (c2 - 48) * 10 + (c3 - 48);
  if (len === 4) {
    return year * 10000 + 9999;
  }
  if (edtf.charCodeAt(4) !== 45) {
    return Number.NaN;
  }
  const c5 = edtf.charCodeAt(5);
  const c6 = edtf.charCodeAt(6);
  if (c5 < 48 || c5 > 57 || c6 < 48 || c6 > 57) {
    return Number.NaN;
  }
  const monthNum = (c5 - 48) * 10 + (c6 - 48);
  const month = monthNum >= 1 && monthNum <= 12 ? monthNum : 99;
  if (len === 7) {
    return year * 10000 + month * 100 + 99;
  }
  if (edtf.charCodeAt(7) !== 45) {
    return Number.NaN;
  }
  const c8 = edtf.charCodeAt(8);
  const c9 = edtf.charCodeAt(9);
  if (c8 < 48 || c8 > 57 || c9 < 48 || c9 > 57) {
    return Number.NaN;
  }
  const dayNum = (c8 - 48) * 10 + (c9 - 48);
  const day = month !== 99 && dayNum >= 1 && dayNum <= 31 ? dayNum : 99;
  return year * 10000 + month * 100 + day;
}

function parseEdtfSortDateFallback(edtf: string): ParsedEdtfSortDate | null {
  const trimmed = edtf.trim();
  if (!trimmed) {
    return null;
  }

  let candidate = trimmed;
  const slashIdx = candidate.indexOf('/');
  if (slashIdx !== -1) {
    const left = candidate.slice(0, slashIdx).trim();
    const right = candidate.slice(slashIdx + 1).trim();
    candidate = left && left !== '..' ? left : right;
  }

  let cleaned = stripRepeatedEdgeDots(candidate);
  if (cleaned.includes('~') || cleaned.includes('?') || cleaned.includes('%')) {
    cleaned = cleaned.replaceAll(/[~?%]/g, '');
  }
  const tIdx = cleaned.indexOf('T');
  if (tIdx !== -1) {
    cleaned = cleaned.slice(0, tIdx);
  }
  cleaned = cleaned.trim();

  if (!cleaned) {
    return null;
  }

  const structured = STRUCTURED_EDTF_RE.exec(cleaned);
  if (structured?.[1]) {
    const rawYearToken = structured[1];
    const isNegative = rawYearToken.startsWith('-');
    const yearBody = isNegative ? rawYearToken.slice(1) : rawYearToken;
    if (yearBody.length === 4) {
      const normalizedYearStr = yearBody.replaceAll(/[Xx]/g, '0');
      const parsedYear = Number.parseInt(isNegative ? `-${normalizedYearStr}` : normalizedYearStr, 10);
      if (Number.isFinite(parsedYear)) {
        const rawMonth = structured[2];
        const monthNum = rawMonth && TWO_DIGITS_RE.test(rawMonth) ? Number.parseInt(rawMonth, 10) : null;
        const month = monthNum !== null && monthNum >= 1 && monthNum <= 12 ? monthNum : null;
        const rawDay = structured[3];
        const dayNum =
          month !== null && rawDay && TWO_DIGITS_RE.test(rawDay) ? Number.parseInt(rawDay, 10) : null;
        const day = dayNum !== null && dayNum >= 1 && dayNum <= 31 ? dayNum : null;
        return { year: parsedYear, month, day };
      }
    }
  }

  const fallback = FALLBACK_FOUR_DIGIT_YEAR_RE.exec(cleaned);
  if (fallback?.[1]) {
    const parsedYear = Number.parseInt(fallback[1], 10);
    if (Number.isFinite(parsedYear)) {
      return { year: parsedYear, month: null, day: null };
    }
  }

  return null;
}

function parseEdtfSortKey(edtf?: string | null): number {
  if (!edtf) {
    return Number.NaN;
  }
  const fast = tryParseCanonicalEdtfKey(edtf);
  if (!Number.isNaN(fast)) {
    return fast;
  }
  const parsed = parseEdtfSortDateFallback(edtf);
  return parsed === null ? Number.NaN : parsed.year * 10000 + (parsed.month ?? 99) * 100 + (parsed.day ?? 99);
}

/**
 * Parses an ISO or EDTF date string into a numeric `(year, month, day)` sort tuple.
 * Handles approximate/uncertain qualifiers (`~`, `?`, `%`), open-interval prefixes
 * and suffixes (`..`, `../`, `/`, `/..`), unspecified digits (`198X`, `18XX`,
 * `1985-XX`), negative BCE years (`-0500`), and unstructured fallback strings
 * containing a 4-digit year (for example, `before 1840`).
 */
export function parseEdtfSortDate(edtf?: string | null): ParsedEdtfSortDate | null {
  if (!edtf) {
    return null;
  }
  const fast = tryParseCanonicalEdtfKey(edtf);
  if (!Number.isNaN(fast)) {
    const year = Math.floor(fast / 10000);
    const rem = fast - year * 10000;
    const m = Math.floor(rem / 100);
    const d = rem - m * 100;
    return { year, month: m === 99 ? null : m, day: d === 99 ? null : d };
  }
  return parseEdtfSortDateFallback(edtf);
}

/**
 * Extracts the numeric calendar year from any ISO or EDTF string,
 * including approximate (`1625~`), uncertain (`1814?`), open-start (`../1723-10-15`,
 * `..1617-12-26`, `/1695`), open-end (`1942/..`), wildcard (`198X`), and BCE (`-0500`) forms.
 */
export function extractEdtfYear(edtf?: string | null): number | null {
  if (!edtf) {
    return null;
  }
  const fast = tryParseCanonicalEdtfKey(edtf);
  if (!Number.isNaN(fast)) {
    return Math.floor(fast / 10000);
  }
  return parseEdtfSortDateFallback(edtf)?.year ?? null;
}

/**
 * Compares two EDTF dates chronologically using numeric year, month, and day values.
 * Undated values sort strictly after dated values; unspecified months/days sort after
 * dated months/days in the same year/month.
 */
export function compareEdtfDates(a?: string | null, b?: string | null): number {
  if (a === b) {
    return 0;
  }
  const ka = parseEdtfSortKey(a);
  const kb = parseEdtfSortKey(b);
  const aMissing = Number.isNaN(ka);
  const bMissing = Number.isNaN(kb);
  if (aMissing && bMissing) {
    return 0;
  }
  if (aMissing) {
    return 1;
  }
  if (bMissing) {
    return -1;
  }
  return ka - kb;
}

/**
 * Compares two people oldest-to-youngest using resolved numeric sort years (when provided),
 * direct numeric `birth_year`, parsed EDTF birth dates, then deterministic name and id tie-breaks.
 */
export function comparePeopleChronologically(
  a: Pick<Person, 'id' | 'full_name' | 'birth_edtf' | 'birth_year'>,
  b: Pick<Person, 'id' | 'full_name' | 'birth_edtf' | 'birth_year'>,
  sortYears?: ReadonlyMap<string, number>
): number {
  const ka = parseEdtfSortKey(a.birth_edtf);
  const kb = parseEdtfSortKey(b.birth_edtf);
  const aHasDate = !Number.isNaN(ka);
  const bHasDate = !Number.isNaN(kb);
  const ya =
    sortYears?.get(a.id) ??
    (typeof a.birth_year === 'number' && Number.isFinite(a.birth_year) ? a.birth_year : null) ??
    (aHasDate ? Math.floor(ka / 10000) : 9999);
  const yb =
    sortYears?.get(b.id) ??
    (typeof b.birth_year === 'number' && Number.isFinite(b.birth_year) ? b.birth_year : null) ??
    (bHasDate ? Math.floor(kb / 10000) : 9999);
  if (ya !== yb) {
    return ya - yb;
  }
  if (aHasDate && !bHasDate) {
    return -1;
  }
  if (!aHasDate && bHasDate) {
    return 1;
  }
  if (aHasDate && bHasDate && ka !== kb) {
    return ka - kb;
  }
  return a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id);
}

/**
 * Sorts events chronologically ascending with undated events ALWAYS placed at the end
 * (never ahead of dated life events).
 */
export function sortEventsChronologically<T extends Pick<ArchiveEvent, 'edtf_date' | 'title'>>(
  events: readonly T[]
): T[] {
  const len = events.length;
  if (len <= 1) {
    return [...events];
  }
  const keyed: Array<{ readonly event: T; readonly key: number }> = new Array(len);
  for (let i = 0; i < len; i += 1) {
    const event = events[i];
    if (!event) continue;
    const k = parseEdtfSortKey(event.edtf_date);
    keyed[i] = { event, key: Number.isNaN(k) ? Number.POSITIVE_INFINITY : k };
  }
  keyed.sort((a, b) => {
    if (a.key !== b.key) {
      return a.key - b.key;
    }
    return a.event.title.localeCompare(b.event.title);
  });
  return keyed.map((entry) => entry.event);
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
  let minYear = Number.POSITIVE_INFINITY;
  let maxYear = Number.NEGATIVE_INFINITY;
  for (const ev of events) {
    const y = extractEdtfYear(ev.edtf_date);
    if (y !== null) {
      if (y < minYear) minYear = y;
      if (y > maxYear) maxYear = y;
    }
  }
  for (const p of people) {
    const b = extractEdtfYear(p.birth_edtf);
    if (b !== null) {
      if (b < minYear) minYear = b;
      if (b > maxYear) maxYear = b;
    }
    const d = extractEdtfYear(p.death_edtf);
    if (d !== null) {
      if (d < minYear) minYear = d;
      if (d > maxYear) maxYear = d;
    }
  }
  if (!Number.isFinite(minYear)) {
    return { earliestYear: '—', latestYear: '—' };
  }
  return {
    earliestYear: String(minYear),
    latestYear: String(maxYear),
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
    .toSorted((a, b) => comparePeopleChronologically(a, b));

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
    return pl ? compactPlaceName(pl.full_name ?? pl.name) : '';
  };

  const nonSubjectRoles = new Set([
    'parent',
    'spouse',
    'child',
    'sibling',
    'household',
    'witness',
    'kin',
    'estate',
  ]);
  const cleanNameLow = cleanPersonDisplayName(person.full_name).toLowerCase();
  const givenTok = (person.given_name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const surnameTok = (person.surname ?? '').trim().toLowerCase();
  const isPrimarySubjectEv = (ev: ArchiveEvent): boolean => {
    const myPt = (ev.participants ?? []).find((pt) => pt.person_id === person.id);
    if (myPt?.role) {
      if (myPt.role === 'principal' || myPt.role === 'subject' || myPt.role === 'primary') return true;
      if (nonSubjectRoles.has(myPt.role)) return false;
    }
    const tLow = (ev.title ?? '').toLowerCase();
    if (cleanNameLow && tLow.includes(cleanNameLow)) return true;
    return Boolean(givenTok && surnameTok && tLow.includes(givenTok) && tLow.includes(surnameTok));
  };
  const extractSpecificTitlePlace = (ev: ArchiveEvent, fallbackPlace: string): string => {
    const t = ev.title ?? '';
    const m = /\bin\s+([A-Z][A-Za-z.'’ -]+(?:,\s*[A-Z][A-Za-z.'’ -]+){0,2}?)(?:\s*\(|$)/.exec(t);
    if (m?.[1]) {
      const cand = compactPlaceName(m[1].trim());
      if (cand.length >= 4 && cand.includes(',')) {
        return cand;
      }
      if (/^London$/i.test(m[1].trim())) {
        return 'London, England';
      }
    }
    return fallbackPlace;
  };

  const pBirthYr = extractEdtfYear(person.birth_edtf);
  const pDeathYr = extractEdtfYear(person.death_edtf);
  let birthPlace = '';
  let deathPlace = '';
  let anyPlace = resolveId(person.primary_place_id);

  for (const ev of pevs) {
    const basePlName = resolveId(ev.place_id);
    if (!basePlName) continue;
    if (!anyPlace) anyPlace = basePlName;
    if (!isPrimarySubjectEv(ev)) continue;
    const cat = (ev.category ?? '').toLowerCase();
    const titleStr = ev.title ?? '';
    const evYr = extractEdtfYear(ev.edtf_date) ?? ev.year ?? null;
    if (
      !birthPlace &&
      (cat === 'birth' || /\b(?:birth|born|bapti)/i.test(titleStr)) &&
      !(pBirthYr !== null && evYr !== null && Math.abs(evYr - pBirthYr) > 5)
    ) {
      birthPlace = extractSpecificTitlePlace(ev, basePlName);
    } else if (
      !deathPlace &&
      (cat === 'death' || cat === 'burial' || /\b(?:death|died|burial|buried|assassinat)/i.test(titleStr)) &&
      !(pDeathYr !== null && evYr !== null && Math.abs(evYr - pDeathYr) > 5)
    ) {
      deathPlace = extractSpecificTitlePlace(ev, basePlName);
    }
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
  readonly redactedLivingIds?: ReadonlySet<string> | undefined;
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

  // Step 1: Select primary focal roots (prefer deceased adult ancestors over living descendants or stillborns/infants)
  const deceasedScoped = params.scopedPeople.filter((p) => !p.is_living);
  const rawCandidatePool = deceasedScoped.length > 0 ? deceasedScoped : params.scopedPeople;
  const isInfantWithoutLineage = (p: Person): boolean => {
    const birthY = extractEdtfYear(p.birth_edtf);
    const deathY = extractEdtfYear(p.death_edtf);
    const isShortInfantLifespan =
      (birthY !== null && deathY !== null && deathY - birthY <= 1) ||
      /\b(?:stillborn|stillbirth|infant)\b/i.test(p.full_name);
    if (!isShortInfantLifespan) return false;
    const hasChildren = (fullAdj.childrenOf.get(p.id)?.length ?? 0) > 0;
    const hasSpouses = (fullAdj.spousesOf.get(p.id)?.length ?? 0) > 0;
    return !hasChildren && !hasSpouses;
  };
  const adultCandidates = rawCandidatePool.filter((p) => !isInfantWithoutLineage(p));
  const rootCandidatePool = adultCandidates.length > 0 ? adultCandidates : rawCandidatePool;
  const focalRoots: string[] = [];
  if (params.rootPersonId && scopedById.has(params.rootPersonId)) {
    focalRoots.push(params.rootPersonId);
  } else {
    const pivots = rootCandidatePool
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
      const ranked = rootCandidatePool
        .map((p) => {
          const stats = getAncestorStats(p.id);
          const birthY = extractEdtfYear(p.birth_edtf) ?? 0;
          const hasFamilyTie =
            (fullAdj.childrenOf.get(p.id)?.length ?? 0) > 0 || (fullAdj.spousesOf.get(p.id)?.length ?? 0) > 0
              ? 1
              : 0;
          return { person: p, stats, birthY, hasFamilyTie };
        })
        .toSorted(
          (a, b) =>
            b.stats.count - a.stats.count ||
            b.stats.maxDepth - a.stats.maxDepth ||
            b.hasFamilyTie - a.hasFamilyTie ||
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

    const isPersonRedactedLiving = (pid: string): boolean => {
      if (scopedById.has(pid)) {
        return false;
      }
      if (params.redactedLivingIds) {
        return params.redactedLivingIds.has(pid);
      }
      const fp = fullById.get(pid);
      return !fp || Boolean(fp.is_living);
    };

    const makeSlot = (
      ahnNum: number,
      col: 0 | 1 | 2 | 3,
      rowInCol: number,
      personId: string,
      parentageKind?: ParentageKind
    ): AhnentafelSlot => {
      const subject = scopedById.get(personId) ?? fullById.get(personId);
      if (!subject || isPersonRedactedLiving(personId)) {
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
      const scoped = subject;
      const birthY =
        typeof scoped.birth_year === 'number' && Number.isFinite(scoped.birth_year)
          ? scoped.birth_year
          : extractEdtfYear(scoped.birth_edtf);

      // Private-edition Tier 2 minimal living slot: name + b. YYYY ONLY, zero vital places or marriage tags.
      if (scoped.is_living) {
        const displayName = cleanPersonDisplayName(scoped.full_name);
        return {
          ahnentafelNum: ahnNum,
          col,
          rowInCol,
          personId: scoped.id,
          name: displayName,
          lifespan: birthY !== null ? `b. ${birthY}` : '',
          vitalPlaces: undefined,
          branchColor: colorForPerson(scoped),
          isRedactedLiving: false,
          isLiving: true,
          parentageKind,
        };
      }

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

      const rawSpouses = scopedById.has(scoped.id)
        ? (scopedAdj.spousesOf.get(scoped.id) ?? [])
        : (fullAdj.spousesOf.get(scoped.id) ?? []).filter((sid) => !isPersonRedactedLiving(sid));
      const spouseCount = rawSpouses.length;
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
 * Cleans redundant same-year residence rows (e.g. multiple 1940 census residence duplicates)
 * and normalizes awkward "resided in Rural" phrasing into clean archival prose.
 */
function confidenceRank(sources?: readonly { readonly confidence?: string | undefined }[]): number {
  const norm = (sources?.[0]?.confidence ?? 'medium').toLowerCase();
  if (norm === 'high' || norm === 'confirmed') return 3;
  if (norm === 'medium' || norm === 'inferred') return 2;
  return 1;
}

const RE_DEDUP_RESIDENCE_TITLE = /\bresided\b|\bcensus\b/i;

export function deduplicateChronologicalEvents<
  T extends Pick<ArchiveEvent, 'edtf_date' | 'title' | 'category' | 'event_kind'> & {
    readonly sources?: readonly { readonly confidence?: string | undefined }[] | undefined;
  },
>(events: readonly T[]): T[] {
  if (events.length <= 1) {
    return events.length === 0 ? [] : [events[0] as T];
  }
  let seenResidenceIdx: Map<string, number> | null = null;
  const out: T[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i] as T;
    const isRes =
      ev.category === 'residence' ||
      ev.event_kind === 'residence_anchor' ||
      RE_DEDUP_RESIDENCE_TITLE.test(ev.title);
    if (isRes) {
      const yr = extractEdtfYear(ev.edtf_date);
      if (yr !== null) {
        const key = `${yr}::${ev.category ?? ev.event_kind ?? 'res'}`;
        if (seenResidenceIdx === null) {
          seenResidenceIdx = new Map<string, number>();
        } else {
          const prevIdx = seenResidenceIdx.get(key);
          if (prevIdx !== undefined) {
            const prev = out[prevIdx];
            if (prev && confidenceRank(ev.sources) > confidenceRank(prev.sources)) {
              out[prevIdx] = ev;
            }
            continue;
          }
        }
        seenResidenceIdx.set(key, out.length);
      }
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
  readonly eventStartIndex?: number | undefined;
  readonly eventCount?: number | undefined;
}

export type ContinuationPlanItem = ContinuationPagePlan['items'][number];

export interface ContinuationGeometryConfig {
  readonly colCount: 1 | 2;
  readonly charsPerColLine: number;
  readonly contentWidthPt: number;
  readonly colWidthPt: number;
  readonly isCompactHeight: boolean;
  readonly isNarrowPortrait: boolean;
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
  readonly isDedicatedNarrative?: boolean | undefined;
  readonly personBirthYear?: number | null | undefined;
  readonly personDeathYear?: number | null | undefined;
  readonly excludeSharedMediaIds?: ReadonlySet<string> | undefined;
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
    firstContinuationBlockIndex: number | undefined;
    explicitPipeInOpener: boolean;
    explicitPipeInContinuation: boolean;
    readonly footnoteNums: Set<number>;
    readonly layout: ProofPrintLayout;
    readonly aspectRatio: number;
    citedInProse: boolean;
  }

  const candidatesById = new Map<string, CandidateProof>();

  const considerMedia = (
    media: MediaItem | undefined,
    blockIdx: number,
    footnoteNum: number | undefined,
    citedInProse: boolean,
    explicitPipe = false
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
    // On shared multi-person fallback narratives, prevent cloning scans that belong to a different relative
    // or have already been featured inline in an earlier dossier, or fall outside the subject's lifespan!
    if (params.personId && params.isDedicatedNarrative === false) {
      const linkedPeople = [...(media.person_id ? [media.person_id] : []), ...(media.person_ids ?? [])];
      if (linkedPeople.length > 0 && !linkedPeople.includes(params.personId)) {
        return;
      }
      if (!explicitPipe && params.excludeSharedMediaIds?.has(media.id)) {
        return;
      }
    }
    if (media.date_edtf && (params.personBirthYear || params.personDeathYear)) {
      const mediaYr = extractEdtfYear(media.date_edtf);
      const isPosthumousRecord = /tomb|headstone|cemetery|probate|estate|treasury|evening star|death/i.test(
        `${media.caption ?? ''} ${media.file}`
      );
      if (mediaYr !== null && params.personBirthYear && mediaYr < params.personBirthYear && !explicitPipe) {
        return;
      }
      if (
        mediaYr !== null &&
        params.personDeathYear &&
        mediaYr > params.personDeathYear &&
        !isPosthumousRecord &&
        !explicitPipe
      ) {
        return;
      }
    }

    const existing = candidatesById.get(media.id);
    if (existing) {
      if (footnoteNum) existing.footnoteNums.add(footnoteNum);
      if (citedInProse) existing.citedInProse = true;
      if (explicitPipe) {
        if (blockIdx < params.openingBlockCount) {
          existing.explicitPipeInOpener = true;
        } else {
          if (
            !existing.explicitPipeInContinuation ||
            blockIdx < (existing.firstContinuationBlockIndex ?? Number.POSITIVE_INFINITY)
          ) {
            existing.firstContinuationBlockIndex = blockIdx;
          }
          existing.explicitPipeInContinuation = true;
        }
      } else if (
        citedInProse &&
        blockIdx >= params.openingBlockCount &&
        existing.firstContinuationBlockIndex === undefined
      ) {
        existing.firstContinuationBlockIndex = blockIdx;
      }
      return;
    }

    const dims = lookupImageDimensions(media.file, params.imageDimensionsByFile);
    if (dims && (dims.width < 120 || dims.height < 80)) {
      return; // Skip tiny unreadable thumbnails
    }
    const { layout, aspectRatio } = classifyProofPrintLayout(dims, media.kind, media.caption);
    const fnSet = new Set<number>();
    if (footnoteNum) fnSet.add(footnoteNum);
    candidatesById.set(media.id, {
      media,
      firstBlockIndex: blockIdx,
      firstContinuationBlockIndex:
        citedInProse && blockIdx >= params.openingBlockCount ? blockIdx : undefined,
      explicitPipeInOpener: explicitPipe && blockIdx < params.openingBlockCount,
      explicitPipeInContinuation: explicitPipe && blockIdx >= params.openingBlockCount,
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
        considerMedia(params.mediaById.get(ref.mediaId), idx, ref.footnoteNum, true, true);
      } else {
        const linked = params.mediaBySourceId.get(ref.sourceId);
        if (linked?.[0]) {
          const subjectMatch = params.personId
            ? linked.find((m) => m.person_id === params.personId)
            : undefined;
          considerMedia(subjectMatch ?? linked[0], idx, ref.footnoteNum, true, false);
        }
      }
    }
  });

  // 2. Supplement with direct personMedia proof items (for biographies without inline pipe tokens)
  for (const m of params.personMedia) {
    considerMedia(m, params.openingBlockCount, undefined, false, false);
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

  const contProseBlocks = params.blocks.slice(params.openingBlockCount).filter((b) => b.kind !== 'heading');
  const contProseChars = contProseBlocks.reduce((acc, b) => acc + b.plainText.length, 0);
  const reserveSoleExhibitForShortContinuation =
    allCandidates.length === 1 &&
    contProseBlocks.length > 0 &&
    contProseChars < 1750 &&
    allCandidates[0]?.firstContinuationBlockIndex !== undefined &&
    !allCandidates[0]?.explicitPipeInOpener;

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
  if (!params.hasPortraitCameo && !reserveSoleExhibitForShortContinuation) {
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
  if (!reserveSoleExhibitForShortContinuation) {
    const openerMainCandidates = allCandidates
      .filter(
        (c) => !usedIds.has(c.media.id) && c.citedInProse && c.firstBlockIndex < params.openingBlockCount
      )
      .toSorted((a, b) => {
        const score = (c: CandidateProof): number =>
          (c.explicitPipeInOpener ? 120 : 0) +
          (params.personId && c.media.person_id === params.personId ? 18 : 0) +
          (c.layout === 'panoramic-strip' ? 25 : c.layout === 'landscape-card' ? 15 : 10) +
          (c.media.kind === 'record_scan' || c.media.kind === 'document_scan' ? 10 : 0);
        return score(b) - score(a);
      });
    openerMainRaw = openerMainCandidates[0] ?? null;
    if (openerMainRaw) markUsed(openerMainRaw);
  }

  // 5. Continuation Inline Exhibits: place directly after the citing paragraph, enforcing spacing & diversity!
  const contSelectedRaw: Array<{ readonly candidate: CandidateProof; readonly anchorBlockIndex: number }> =
    [];
  const contCandidates = allCandidates
    .filter(
      (c) =>
        !usedIds.has(c.media.id) &&
        (c.firstBlockIndex >= params.openingBlockCount ||
          c.firstContinuationBlockIndex !== undefined ||
          (c.citedInProse && c.firstBlockIndex !== openerMainRaw?.firstBlockIndex))
    )
    .map((c) => ({
      candidate: c,
      anchorBlockIndex:
        c.firstBlockIndex >= params.openingBlockCount
          ? c.firstBlockIndex
          : (c.firstContinuationBlockIndex ?? c.firstBlockIndex),
    }))
    .toSorted((a, b) => a.anchorBlockIndex - b.anchorBlockIndex);

  // Group by paragraph index so each paragraph picks at most 1 best-diverse exhibit
  const byBlock = new Map<number, CandidateProof[]>();
  for (const entry of contCandidates) {
    const arr = byBlock.get(entry.anchorBlockIndex) ?? [];
    arr.push(entry.candidate);
    byBlock.set(entry.anchorBlockIndex, arr);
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
      contSelectedRaw.push({ candidate: best, anchorBlockIndex: blkIdx });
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

  const openerRailExhibit = openerRailRaw
    ? toExhibit(openerRailRaw, 'opener-rail', openerRailRaw.firstBlockIndex)
    : null;

  // Order main + continuation inline exhibits by visual placement tier first (opener-main before
  // continuation-inline) and then by prose block anchor so Fig. 1..N never invert across pages.
  const proseStreamRaw: Array<{
    readonly candidate: CandidateProof;
    readonly placement: 'opener-main' | 'continuation-inline';
    readonly anchorBlockIndex: number;
  }> = [
    ...(openerMainRaw
      ? [
          {
            candidate: openerMainRaw,
            placement: 'opener-main' as const,
            anchorBlockIndex: openerMainRaw.firstBlockIndex,
          },
        ]
      : []),
    ...contSelectedRaw.map((entry) => ({
      candidate: entry.candidate,
      placement: 'continuation-inline' as const,
      anchorBlockIndex: entry.anchorBlockIndex,
    })),
  ].toSorted((a, b) => {
    const tierDiff = (a.placement === 'opener-main' ? 0 : 1) - (b.placement === 'opener-main' ? 0 : 1);
    return tierDiff !== 0 ? tierDiff : a.anchorBlockIndex - b.anchorBlockIndex;
  });

  let openerMainExhibit: SelectedInlineProofExhibit | null = null;
  const continuationExhibits: SelectedInlineProofExhibit[] = [];
  for (const item of proseStreamRaw) {
    const built = toExhibit(item.candidate, item.placement, item.anchorBlockIndex);
    if (item.placement === 'opener-main' && openerMainExhibit === null) {
      openerMainExhibit = built;
    } else {
      continuationExhibits.push(built);
    }
  }

  return {
    openerRailExhibit,
    openerMainExhibit,
    continuationExhibits,
    embeddedMediaIds: usedIds,
  };
}

function extractVisibleBlockMetrics(
  html: string,
  fallbackPlain: string
): { readonly visibleChars: number; readonly calloutCount: number } {
  if (!html) {
    return { visibleChars: fallbackPlain.length, calloutCount: 0 };
  }
  const calloutMatches = html.match(/class="fig-callout"/g);
  const calloutCount = calloutMatches ? calloutMatches.length : 0;
  const stripped = html
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:nbsp|#160|#xA0);/gi, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, 'x');
  return {
    visibleChars: Math.max(fallbackPlain.length, stripped.length),
    calloutCount,
  };
}

function estimateUniqueProofMetaChars(
  caption: string,
  dateEdtf: string | null | undefined,
  provenance: string | null | undefined
): number {
  const capWords = new Set(
    caption
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4)
  );
  const parts: string[] = [];
  if (dateEdtf) {
    const yr = /(\d{4})/.exec(dateEdtf)?.[1];
    if (yr && !caption.includes(yr)) {
      parts.push(dateEdtf.slice(0, 10));
    }
  }
  if (provenance) {
    const cleanedProv = provenance
      .replace(/,?\s*\b(?:IO_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
      .trim();
    const clauses = cleanedProv
      .split(/\s*[;,]\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    const kept = clauses.filter((cl) => {
      const words = cl
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4);
      if (words.length === 0) return true;
      const overlap = words.filter((w) => capWords.has(w)).length;
      return overlap < words.length;
    });
    if (kept.length > 0) {
      parts.push(kept.join(', '));
    }
  }
  return Math.min(185, parts.join(' · ').length);
}

function estimateContinuationProofPt(
  ex: SelectedInlineProofExhibit,
  geom: ContinuationGeometryConfig
): number {
  const rawCap = ex.media.caption || ex.media.kind.replaceAll('_', ' ');
  const maxCapChars = geom.isNarrowPortrait || geom.isCompactHeight ? 240 : 320;
  const cleanCap = formatInlineProofCaption(rawCap, maxCapChars).slice(0, maxCapChars + 12);
  const provChars = estimateUniqueProofMetaChars(cleanCap, ex.media.date_edtf, ex.media.provenance);

  if (ex.layout === 'panoramic-strip') {
    const ar = Math.min(6.0, Math.max(1.5, ex.aspectRatio || 2.6));
    const innerW = Math.max(160, geom.contentWidthPt - 19);
    const maxImgH = (geom.isCompactHeight ? 1.65 : 2.15) * 72;
    const imgH = Math.min(maxImgH, innerW / ar);
    const capCharsPerLine = Math.max(24, Math.floor(innerW / 3.65));
    const provCharsPerLine = Math.max(24, Math.floor(innerW / 3.95));
    const provH = provChars > 0 ? Math.ceil(provChars / provCharsPerLine) * 8.2 + 1.5 : 0;
    const capH = 3.5 + Math.max(1, Math.ceil(Math.max(12, cleanCap.length) / capCharsPerLine)) * 10.3;
    return 26 + imgH + 17.5 + provH + capH;
  }

  if (ex.layout === 'portrait-card') {
    const ar = Math.min(1.4, Math.max(0.35, ex.aspectRatio || 0.76));
    const innerW = Math.max(120, geom.colWidthPt - 17);
    const cssMaxW = (geom.isNarrowPortrait ? 1.75 : 2.35) * 72;
    const cssMaxH = (geom.isCompactHeight ? 2.15 : 2.85) * 72;
    const imgH = Math.min(cssMaxH, cssMaxW / ar);
    const imgW = imgH * ar;
    const sideCapW = Math.max(44, innerW - imgW - 9);
    const sideCapCpl = Math.max(10, Math.floor(sideCapW / 4.28));
    const sideProvCpl = Math.max(9, Math.floor(sideCapW / 4.45));
    const sideProvH = provChars > 0 ? Math.ceil(provChars / sideProvCpl) * 8.2 + 1.5 : 0;
    const sideCapH = 3.5 + Math.max(1, Math.ceil(Math.max(12, cleanCap.length) / sideCapCpl)) * 10.3;
    const sideFigH = 14 + sideProvH + sideCapH;
    return 21 + Math.max(imgH, sideFigH);
  }

  // `landscape-card` (`.proof-exhibit-card` stacked image + caption inside a single column)
  const ar = Math.min(3.0, Math.max(0.8, ex.aspectRatio || 1.45));
  const innerW = Math.max(120, geom.colWidthPt - 16);
  const maxImgH = (geom.isCompactHeight ? 1.95 : 2.55) * 72;
  const imgH = Math.min(maxImgH, innerW / ar);
  const capCharsPerLine = Math.max(22, Math.floor(innerW / 3.65));
  const provCharsPerLine = Math.max(22, Math.floor(innerW / 3.95));
  const provH = provChars > 0 ? Math.ceil(provChars / provCharsPerLine) * 8.2 + 1.5 : 0;
  const capH = 3.5 + Math.max(1, Math.ceil(Math.max(12, cleanCap.length) / capCharsPerLine)) * 10.3;
  return 21 + imgH + 17.5 + provH + capH;
}

function resolveEffectiveContinuationCpl(geom: ContinuationGeometryConfig): number {
  const widthBasedCpl = Math.floor(geom.colWidthPt / (geom.colCount === 1 ? 4.24 : 4.48));
  return Math.max(geom.charsPerColLine, widthBasedCpl);
}

function simulateTwoColumnSegmentPt(
  segItems: readonly ContinuationPlanItem[],
  geom: ContinuationGeometryConfig
): number {
  if (segItems.length === 0) {
    return 0;
  }
  const chunks: number[] = [];
  let pendingHeadingPt = 0;
  const lineHeightPt = 13.38;
  const effectiveCpl = resolveEffectiveContinuationCpl(geom);
  const headCharsPerLine = Math.max(20, Math.floor(effectiveCpl * 0.72));

  for (let idx = 0; idx < segItems.length; idx += 1) {
    const item = segItems[idx];
    if (!item) continue;
    const prev = idx > 0 ? segItems[idx - 1] : undefined;
    const hasIndent = prev?.type === 'block' && prev.block.kind === 'paragraph';

    if (item.type === 'block' && item.block.kind === 'heading') {
      const topMargin = idx === 0 && pendingHeadingPt === 0 ? 0 : 9;
      const hLines = Math.max(1, Math.ceil(item.block.plainText.length / headCharsPerLine));
      pendingHeadingPt += topMargin + hLines * 11.4 + 4;
      continue;
    }

    if (item.type === 'block' && item.block.kind === 'blockquote') {
      const { visibleChars, calloutCount } = extractVisibleBlockMetrics(
        item.block.html,
        item.block.plainText
      );
      const qLines = Math.max(
        2,
        Math.ceil((visibleChars + calloutCount * 4) / Math.max(28, effectiveCpl - 6))
      );
      chunks.push(pendingHeadingPt + qLines * 13.4 + 12);
      pendingHeadingPt = 0;
      continue;
    }

    if (item.type === 'block') {
      const { visibleChars, calloutCount } = extractVisibleBlockMetrics(
        item.block.html,
        item.block.plainText
      );
      const effChars = visibleChars + (hasIndent ? 3 : 0) + calloutCount * 3;
      const lines = Math.max(1, Math.ceil(effChars / effectiveCpl));
      if (lines <= 5) {
        // `orphans: 3; widows: 3` makes <= 5-line paragraphs unsplittable across columns
        chunks.push(pendingHeadingPt + lines * lineHeightPt);
      } else {
        chunks.push(pendingHeadingPt + 3 * lineHeightPt);
        for (let l = 0; l < lines - 6; l += 1) {
          chunks.push(lineHeightPt);
        }
        chunks.push(3 * lineHeightPt);
      }
      pendingHeadingPt = 0;
      continue;
    }

    // Non-panoramic proof exhibit (`break-inside: avoid` atomic block)
    const proofH = estimateContinuationProofPt(item.exhibit, geom);
    chunks.push(pendingHeadingPt + proofH);
    pendingHeadingPt = 0;
  }

  if (pendingHeadingPt > 0) {
    if (chunks.length > 0) {
      chunks[chunks.length - 1] = (chunks[chunks.length - 1] ?? 0) + pendingHeadingPt;
    } else {
      chunks.push(pendingHeadingPt);
    }
  }

  const total = chunks.reduce((acc, c) => acc + c, 0);
  let bestTallerCol = total;
  let col1Sum = 0;
  for (const chunk of chunks) {
    col1Sum += chunk;
    const taller = Math.max(col1Sum, total - col1Sum);
    if (taller < bestTallerCol) {
      bestTallerCol = taller;
    }
  }
  return bestTallerCol + 4;
}

/**
 * Simulates the rendered vertical height (in typographic points) of `.bio-continuation-cols`:
 * - `colCount === 1`: exact sequential sum of headings, paragraphs, blockquotes, and exhibits.
 * - `colCount === 2`: splits at `panoramic-strip` (`column-span: all`) items and computes CSS
 *   `column-fill: balance` height across `orphans: 3; widows: 3` paragraph line chunks,
 *   `break-after: avoid` fused headings, and `break-inside: avoid` atomic exhibits/blockquotes.
 */
export function simulateContinuationVerticalPt(
  items: readonly ContinuationPlanItem[],
  geom: ContinuationGeometryConfig
): number {
  if (items.length === 0) {
    return 0;
  }

  if (geom.colCount === 1) {
    let sumPt = 0;
    const effectiveCpl = resolveEffectiveContinuationCpl(geom);
    const headCharsPerLine = Math.max(20, Math.floor(effectiveCpl * 0.72));
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];
      if (!item) continue;
      const prev = idx > 0 ? items[idx - 1] : undefined;
      const hasIndent = prev?.type === 'block' && prev.block.kind === 'paragraph';
      if (item.type === 'proof') {
        sumPt += estimateContinuationProofPt(item.exhibit, geom);
      } else if (item.block.kind === 'heading') {
        const topMargin = idx === 0 ? 0 : 9;
        const hLines = Math.max(1, Math.ceil(item.block.plainText.length / headCharsPerLine));
        sumPt += topMargin + hLines * 11.4 + 4;
      } else if (item.block.kind === 'blockquote') {
        const { visibleChars, calloutCount } = extractVisibleBlockMetrics(
          item.block.html,
          item.block.plainText
        );
        const qLines = Math.max(
          2,
          Math.ceil((visibleChars + calloutCount * 4) / Math.max(28, effectiveCpl - 6))
        );
        sumPt += qLines * 13.4 + 12;
      } else {
        const { visibleChars, calloutCount } = extractVisibleBlockMetrics(
          item.block.html,
          item.block.plainText
        );
        const effChars = visibleChars + (hasIndent ? 3 : 0) + calloutCount * 3;
        const lines = Math.max(1, Math.ceil(effChars / effectiveCpl));
        sumPt += lines * 13.38;
      }
    }
    return sumPt;
  }

  let totalVertPt = 0;
  let segment: ContinuationPlanItem[] = [];
  for (const item of items) {
    if (item.type === 'proof' && item.exhibit.layout === 'panoramic-strip') {
      if (segment.length > 0) {
        totalVertPt += simulateTwoColumnSegmentPt(segment, geom);
        segment = [];
      }
      totalVertPt += estimateContinuationProofPt(item.exhibit, geom);
    } else {
      segment.push(item);
    }
  }
  if (segment.length > 0) {
    totalVertPt += simulateTwoColumnSegmentPt(segment, geom);
  }
  return totalVertPt;
}

const PAGE_BASE_COST = 50_000;
const SPLIT_CITING_PROOF_PENALTY = 650;
const CONT_EVENTS_BELOW_PROSE_HEADER_PT = 25;
const CONT_EVENTS_STANDALONE_HEADER_PT = 19;

/**
 * Paginates biography continuation blocks + inline proof exhibits + overflow chronological
 * life events via a 2-column CSS fragmentation simulator and Joint Dynamic Programming solver:
 * - Zero orphaned section headings at the bottom of any page or column
 * - Multi-exhibit packing (up to 2 exhibits on compact trims, 3 on standard/tall trims)
 * - Zero prose or overflow-event tail runt pages via joint prose/event balancing and
 *   balanced K-way standalone event partitioning
 */
export function paginateBiographyContinuationPages(params: {
  readonly continuationBlocks: readonly RenderedNarrativeBlock[];
  readonly blockIndexOffset: number;
  readonly continuationExhibits: readonly SelectedInlineProofExhibit[];
  readonly overflowEventCount: number;
  readonly maxPages?: number | undefined;
  readonly maxColPt?: number | undefined;
  readonly charsPerColLine?: number | undefined;
  readonly colCount?: 1 | 2 | undefined;
  readonly maxVerticalPt?: number | undefined;
  readonly contentHeightPt?: number | undefined;
  readonly contentWidthPt?: number | undefined;
  readonly colWidthPt?: number | undefined;
  readonly bannerPt?: number | undefined;
  readonly isCompactHeight?: boolean | undefined;
  readonly isNarrowPortrait?: boolean | undefined;
  readonly overflowEventRowHeightsPt?: readonly number[] | undefined;
}): readonly ContinuationPagePlan[] {
  const maxColPt = params.maxColPt ?? 778;
  const charsPerColLine = Math.max(24, params.charsPerColLine ?? 58);
  const inferredNarrowPortrait = params.colCount === 1 || (maxColPt <= 500 && charsPerColLine >= 60);
  const isNarrowPortrait = params.isNarrowPortrait ?? inferredNarrowPortrait;
  const colCount: 1 | 2 = params.colCount ?? (isNarrowPortrait ? 1 : 2);
  const isCompactHeight = params.isCompactHeight ?? (!isNarrowPortrait && maxColPt <= 620);

  const maxVerticalPt =
    params.maxVerticalPt ?? (colCount === 1 ? (params.maxColPt ?? 485) : Math.round(maxColPt * 0.545));
  const bannerPt = params.bannerPt ?? (isNarrowPortrait ? 33 : 38);
  const safetyPt = isCompactHeight ? 18 : 22;
  const contentHeightPt = Math.max(
    bannerPt + maxVerticalPt,
    params.contentHeightPt ?? maxVerticalPt + bannerPt + safetyPt
  );
  const colWidthPt = params.colWidthPt ?? Math.round(charsPerColLine * (colCount === 1 ? 4.24 : 4.48));
  const contentWidthPt = params.contentWidthPt ?? (colCount === 1 ? colWidthPt : colWidthPt * 2 + 25.92);

  const geom: ContinuationGeometryConfig = {
    colCount,
    charsPerColLine,
    contentWidthPt,
    colWidthPt,
    isCompactHeight,
    isNarrowPortrait,
  };

  const totalEvents = Math.max(0, params.overflowEventCount);
  const defaultEventRowPt = isNarrowPortrait ? 23.0 : 19.0;
  const eventRowHeights: number[] = Array.from({ length: totalEvents }, (_, idx) => {
    const custom = params.overflowEventRowHeightsPt?.[idx];
    if (custom === undefined || custom <= 0) {
      return defaultEventRowPt;
    }
    return custom >= 28 ? Math.max(18.1, custom - 6.5) : custom;
  });
  const evPrefix: number[] = [0];
  for (let i = 0; i < totalEvents; i += 1) {
    evPrefix.push((evPrefix[i] ?? 0) + (eventRowHeights[i] ?? defaultEventRowPt));
  }

  const pageFillCost = (usedBodyVertPt: number): number => {
    const fill = Math.min(1.2, Math.max(0, (bannerPt + usedBodyVertPt) / contentHeightPt));
    const balancePenalty = 3_600 * (fill - 0.74) ** 2;
    if (fill < 0.32) {
      return 16_000 + 18_000 * (0.32 - fill) + balancePenalty;
    }
    if (fill < 0.49) {
      const deficit = 0.49 - fill;
      return 900 + 15_000 * deficit + 36_000 * deficit * deficit + balancePenalty;
    }
    return balancePenalty;
  };

  const standaloneMemo = new Map<
    number,
    { readonly slices: readonly (readonly [number, number])[]; readonly cost: number }
  >();

  const partitionStandaloneEvents = (
    startIdx: number,
    endIdx: number
  ): { readonly slices: readonly (readonly [number, number])[]; readonly cost: number } => {
    const count = endIdx - startIdx;
    if (count <= 0) {
      return { slices: [], cost: 0 };
    }
    if (endIdx === totalEvents) {
      const cached = standaloneMemo.get(startIdx);
      if (cached) {
        return cached;
      }
    }
    const maxRowsPt = Math.max(24, maxVerticalPt - CONT_EVENTS_STANDALONE_HEADER_PT);

    // Compute minimum feasible standalone pages K_ev
    let minPages = 1;
    let curSum = 0;
    for (let i = startIdx; i < endIdx; i += 1) {
      const h = eventRowHeights[i] ?? defaultEventRowPt;
      if (curSum > 0 && curSum + h > maxRowsPt) {
        minPages += 1;
        curSum = h;
      } else {
        curSum += h;
      }
    }

    if (minPages === 1) {
      const bodyPt = CONT_EVENTS_STANDALONE_HEADER_PT + ((evPrefix[endIdx] ?? 0) - (evPrefix[startIdx] ?? 0));
      const res = {
        slices: [[startIdx, endIdx] as const],
        cost: PAGE_BASE_COST + pageFillCost(bodyPt),
      };
      if (endIdx === totalEvents) {
        standaloneMemo.set(startIdx, res);
      }
      return res;
    }

    // Exact balanced K_ev-way DP over `[startIdx .. endIdx)` with monotone window pruning
    const dp: Float64Array[] = Array.from({ length: minPages + 1 }, () => {
      const row = new Float64Array(count + 1);
      row.fill(Number.POSITIVE_INFINITY);
      return row;
    });
    const prevSplit: Int32Array[] = Array.from({ length: minPages + 1 }, () => {
      const row = new Int32Array(count + 1);
      row.fill(-1);
      return row;
    });
    const row0 = dp[0];
    if (row0) row0[0] = 0;

    for (let q = 1; q <= minPages; q += 1) {
      const dpQ = dp[q];
      const dpPrev = dp[q - 1];
      const prevQ = prevSplit[q];
      if (!dpQ || !dpPrev || !prevQ) continue;
      const maxStart = count - (minPages - q);
      for (let i = q - 1; i < maxStart; i += 1) {
        const prevCost = dpPrev[i] as number;
        if (!Number.isFinite(prevCost)) continue;
        const evStartPt = evPrefix[startIdx + i] as number;
        for (let j = i + 1; j <= maxStart; j += 1) {
          const rowsPt = (evPrefix[startIdx + j] as number) - evStartPt;
          if (j > i + 1 && rowsPt > maxRowsPt) {
            break;
          }
          const overflowPen = rowsPt > maxRowsPt ? 200_000 + (rowsPt - maxRowsPt) * 500 : 0;
          const cand =
            prevCost + PAGE_BASE_COST + pageFillCost(CONT_EVENTS_STANDALONE_HEADER_PT + rowsPt) + overflowPen;
          if (cand < (dpQ[j] as number)) {
            dpQ[j] = cand;
            prevQ[j] = i;
          }
        }
      }
    }

    const slices: Array<readonly [number, number]> = [];
    let curJ = count;
    for (let q = minPages; q >= 1; q -= 1) {
      const i = prevSplit[q]?.[curJ] ?? q - 1;
      slices.push([startIdx + i, startIdx + curJ]);
      curJ = i;
    }
    slices.reverse();
    const res = { slices, cost: dp[minPages]?.[count] ?? Number.POSITIVE_INFINITY };
    if (endIdx === totalEvents) {
      standaloneMemo.set(startIdx, res);
    }
    return res;
  };

  const zeroStandaloneCount = totalEvents > 0 ? partitionStandaloneEvents(0, totalEvents).slices.length : 0;

  interface EventTailPlan {
    readonly eventsOnProsePage: number;
    readonly standaloneSlices: readonly (readonly [number, number])[];
    readonly cost: number;
  }

  const planEventTail = (proseVertPt: number): EventTailPlan => {
    if (totalEvents === 0) {
      return { eventsOnProsePage: 0, standaloneSlices: [], cost: pageFillCost(proseVertPt) };
    }

    let bestPlan: EventTailPlan | null = null;
    const totalEvPt = evPrefix[totalEvents] ?? 0;

    // Option A: All overflow events fit directly below prose on the final prose page
    if (proseVertPt + CONT_EVENTS_BELOW_PROSE_HEADER_PT + totalEvPt <= maxVerticalPt) {
      bestPlan = {
        eventsOnProsePage: totalEvents,
        standaloneSlices: [],
        cost: pageFillCost(proseVertPt + CONT_EVENTS_BELOW_PROSE_HEADER_PT + totalEvPt),
      };
    }

    // Option B: 0 events on final prose page, or partial prefix flow `m >= 3` leaving `>= 3` events
    const candidateMs: number[] = [0];
    for (let m = 3; m <= totalEvents - 3; m += 1) {
      if (proseVertPt + CONT_EVENTS_BELOW_PROSE_HEADER_PT + (evPrefix[m] ?? 0) <= maxVerticalPt) {
        candidateMs.push(m);
      } else {
        break;
      }
    }

    for (const m of candidateMs) {
      const standalone = partitionStandaloneEvents(m, totalEvents);
      if (m > 0 && standalone.slices.length >= zeroStandaloneCount) {
        const firstSlice = standalone.slices[0];
        const firstRowsPt = firstSlice ? (evPrefix[firstSlice[1]] ?? 0) - (evPrefix[firstSlice[0]] ?? 0) : 0;
        const firstFill = (bannerPt + CONT_EVENTS_STANDALONE_HEADER_PT + firstRowsPt) / contentHeightPt;
        if (firstFill < 0.45) {
          continue;
        }
      }
      const prosePageBodyPt =
        m > 0 ? proseVertPt + CONT_EVENTS_BELOW_PROSE_HEADER_PT + (evPrefix[m] ?? 0) : proseVertPt;
      const totalCost = pageFillCost(prosePageBodyPt) + standalone.cost;
      if (!bestPlan || totalCost < bestPlan.cost) {
        bestPlan = {
          eventsOnProsePage: m,
          standaloneSlices: standalone.slices,
          cost: totalCost,
        };
      }
    }

    return (
      bestPlan ?? {
        eventsOnProsePage: 0,
        standaloneSlices: [[0, totalEvents]],
        cost: pageFillCost(proseVertPt) + PAGE_BASE_COST,
      }
    );
  };

  // Map inline proof exhibits to their citing block index, advancing past section headings so
  // `[heading, paragraph]` never splits into an orphaned `[heading, proof]` island!
  const exhibitsByBlock = new Map<number, SelectedInlineProofExhibit[]>();
  for (const ex of params.continuationExhibits) {
    const rawIdx = ex.afterBlockIndex ?? params.blockIndexOffset;
    let clampedRelIdx =
      params.continuationBlocks.length > 0
        ? Math.min(params.continuationBlocks.length - 1, Math.max(0, rawIdx - params.blockIndexOffset))
        : 0;
    while (
      clampedRelIdx + 1 < params.continuationBlocks.length &&
      params.continuationBlocks[clampedRelIdx]?.kind === 'heading'
    ) {
      clampedRelIdx += 1;
    }
    const clampedIdx = params.blockIndexOffset + clampedRelIdx;
    const arr = exhibitsByBlock.get(clampedIdx) ?? [];
    arr.push(ex);
    exhibitsByBlock.set(clampedIdx, arr);
  }

  const stream: ContinuationPlanItem[] = [];
  if (params.continuationBlocks.length === 0) {
    for (const ex of params.continuationExhibits) {
      stream.push({ type: 'proof', exhibit: ex });
    }
  } else {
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
  }

  // Strip any trailing lone heading at the very end of the biography stream
  while (stream.length > 0) {
    const last = stream[stream.length - 1];
    if (last?.type === 'block' && last.block.kind === 'heading') {
      stream.pop();
    } else {
      break;
    }
  }

  // Group into atomic editorial units: headings fuse hard-atomically with their following block;
  // proof exhibits remain distinct units with soft split-affinity to their citing block.
  interface EditorialUnit {
    readonly items: readonly ContinuationPlanItem[];
    readonly isProof: boolean;
    readonly citesFollowingProof: boolean;
  }

  const units: EditorialUnit[] = [];
  let pendingHeadings: ContinuationPlanItem[] = [];
  for (let i = 0; i < stream.length; i += 1) {
    const item = stream[i];
    if (!item) continue;
    if (item.type === 'block' && item.block.kind === 'heading') {
      pendingHeadings.push(item);
      continue;
    }
    if (item.type === 'proof') {
      units.push({
        items: [...pendingHeadings, item],
        isProof: true,
        citesFollowingProof: false,
      });
      pendingHeadings = [];
      continue;
    }
    const nextItem = stream[i + 1];
    units.push({
      items: [...pendingHeadings, item],
      isProof: false,
      citesFollowingProof: nextItem?.type === 'proof',
    });
    pendingHeadings = [];
  }

  const U = units.length;
  if (U === 0) {
    if (totalEvents === 0) {
      return [];
    }
    const standalone = partitionStandaloneEvents(0, totalEvents);
    if (
      standalone.slices.length === 1 &&
      standalone.slices[0]?.[0] === 0 &&
      standalone.slices[0]?.[1] === totalEvents &&
      params.overflowEventRowHeightsPt === undefined
    ) {
      return [{ items: [], includeOverflowEvents: totalEvents > 0 }];
    }
    return standalone.slices.map(([start, end]) => ({
      items: [],
      includeOverflowEvents: end > start,
      eventStartIndex: end > start ? start : 0,
      eventCount: Math.max(0, end - start),
    }));
  }

  const maxProofsPerPage = isCompactHeight ? 2 : 3;
  const maxPanoramicsPerPage = isCompactHeight ? 1 : 2;
  const maxProsePages = Math.max(1, params.maxPages ?? 16);

  // Precompute per-item layout metrics once (O(stream.length)) so span simulation never re-parses HTML
  const effectiveCpl = resolveEffectiveContinuationCpl(geom);
  const headCharsPerLine = Math.max(20, Math.floor(effectiveCpl * 0.72));
  const blockquoteCpl = Math.max(28, effectiveCpl - 6);
  const lineHeightPt = 13.38;

  type PrecomputedItem =
    | { readonly kind: 'heading'; readonly basePt: number }
    | { readonly kind: 'blockquote'; readonly pt: number }
    | { readonly kind: 'paragraph'; readonly linesNoIndent: number; readonly linesWithIndent: number }
    | { readonly kind: 'proof'; readonly pt: number; readonly isPanoramic: boolean };

  const precomputedUnits: readonly (readonly PrecomputedItem[])[] = units.map((u) =>
    u.items.map((it): PrecomputedItem => {
      if (it.type === 'proof') {
        return {
          kind: 'proof',
          pt: estimateContinuationProofPt(it.exhibit, geom),
          isPanoramic: it.exhibit.layout === 'panoramic-strip',
        };
      }
      if (it.block.kind === 'heading') {
        const hLines = Math.max(1, Math.ceil(it.block.plainText.length / headCharsPerLine));
        return { kind: 'heading', basePt: hLines * 11.4 + 4 };
      }
      if (it.block.kind === 'blockquote') {
        const { visibleChars, calloutCount } = extractVisibleBlockMetrics(it.block.html, it.block.plainText);
        const qLines = Math.max(2, Math.ceil((visibleChars + calloutCount * 4) / blockquoteCpl));
        return { kind: 'blockquote', pt: qLines * 13.4 + 12 };
      }
      const { visibleChars, calloutCount } = extractVisibleBlockMetrics(it.block.html, it.block.plainText);
      return {
        kind: 'paragraph',
        linesNoIndent: Math.max(1, Math.ceil((visibleChars + calloutCount * 3) / effectiveCpl)),
        linesWithIndent: Math.max(1, Math.ceil((visibleChars + 3 + calloutCount * 3) / effectiveCpl)),
      };
    })
  );

  // Sparse incremental precomputation of feasible unit spans `[a .. b)` (contiguous window `[a+1 .. maxB[a]]`)
  const spanOffsets = new Int32Array(U);
  const spanMaxB = new Int32Array(U);
  const spanVertList: number[] = [];

  // Reusable two-column segment buffers for amortized O(1) column-balance queries
  const segPrefixSums: number[] = [];

  for (let a = 0; a < U; a += 1) {
    spanOffsets[a] = spanVertList.length;
    let maxB = a;
    let proofCount = 0;
    let panoramicCount = 0;

    if (geom.colCount === 1) {
      let sumPt = 0;
      let isFirstItem = true;
      let prevWasParagraph = false;

      for (let b = a + 1; b <= U; b += 1) {
        const preItems = precomputedUnits[b - 1];
        if (!preItems) break;
        for (const pi of preItems) {
          if (pi.kind === 'proof') {
            proofCount += 1;
            if (pi.isPanoramic) panoramicCount += 1;
            sumPt += pi.pt;
            prevWasParagraph = false;
          } else if (pi.kind === 'heading') {
            sumPt += (isFirstItem ? 0 : 9) + pi.basePt;
            prevWasParagraph = false;
          } else if (pi.kind === 'blockquote') {
            sumPt += pi.pt;
            prevWasParagraph = false;
          } else {
            const lines = prevWasParagraph ? pi.linesWithIndent : pi.linesNoIndent;
            sumPt += lines * lineHeightPt;
            prevWasParagraph = true;
          }
          isFirstItem = false;
        }

        if (
          b > a + 1 &&
          (proofCount > maxProofsPerPage ||
            panoramicCount > maxPanoramicsPerPage ||
            (panoramicCount > 0 && proofCount > 2))
        ) {
          break;
        }
        if (b > a + 1 && sumPt > maxVerticalPt) {
          break;
        }
        spanVertList.push(sumPt);
        maxB = b;
      }
    } else {
      let completedVertPt = 0;
      let segTotal = 0;
      let segSplitIdx = -1;
      let segItemCount = 0;
      let segPrevWasParagraph = false;
      let pendingHeadingPt = 0;
      segPrefixSums.length = 0;

      const pushChunk = (val: number): void => {
        segTotal += val;
        segPrefixSums.push(segTotal);
      };

      const evalOpenSegment = (): number => {
        const m = segPrefixSums.length;
        if (m === 0) {
          return pendingHeadingPt > 0 ? pendingHeadingPt + 4 : 0;
        }
        const half = segTotal * 0.5;
        while (segSplitIdx + 1 < m && (segPrefixSums[segSplitIdx + 1] as number) <= half) {
          segSplitIdx += 1;
        }
        let bestTaller = segTotal;
        if (segSplitIdx >= 0) {
          const col1 = segPrefixSums[segSplitIdx] as number;
          const taller = Math.max(col1, segTotal - col1);
          if (taller < bestTaller) bestTaller = taller;
        }
        if (segSplitIdx + 1 < m) {
          const col1 = segPrefixSums[segSplitIdx + 1] as number;
          const taller = Math.max(col1, segTotal - col1);
          if (taller < bestTaller) bestTaller = taller;
        }
        return bestTaller + 4;
      };

      for (let b = a + 1; b <= U; b += 1) {
        const preItems = precomputedUnits[b - 1];
        if (!preItems) break;

        for (const pi of preItems) {
          if (pi.kind === 'proof') {
            proofCount += 1;
            if (pi.isPanoramic) {
              panoramicCount += 1;
              if (segItemCount > 0) {
                if (pendingHeadingPt > 0) {
                  if (segPrefixSums.length > 0) {
                    segTotal += pendingHeadingPt;
                    segPrefixSums[segPrefixSums.length - 1] = segTotal;
                  } else {
                    pushChunk(pendingHeadingPt);
                  }
                  pendingHeadingPt = 0;
                }
                completedVertPt += evalOpenSegment();
                segPrefixSums.length = 0;
                segTotal = 0;
                segSplitIdx = -1;
                segItemCount = 0;
                segPrevWasParagraph = false;
              }
              completedVertPt += pi.pt;
            } else {
              pushChunk(pendingHeadingPt + pi.pt);
              pendingHeadingPt = 0;
              segItemCount += 1;
              segPrevWasParagraph = false;
            }
          } else if (pi.kind === 'heading') {
            const topMargin = segItemCount === 0 && pendingHeadingPt === 0 ? 0 : 9;
            pendingHeadingPt += topMargin + pi.basePt;
            segItemCount += 1;
            segPrevWasParagraph = false;
          } else if (pi.kind === 'blockquote') {
            pushChunk(pendingHeadingPt + pi.pt);
            pendingHeadingPt = 0;
            segItemCount += 1;
            segPrevWasParagraph = false;
          } else {
            const lines = segPrevWasParagraph ? pi.linesWithIndent : pi.linesNoIndent;
            if (lines <= 5) {
              pushChunk(pendingHeadingPt + lines * lineHeightPt);
            } else {
              pushChunk(pendingHeadingPt + 3 * lineHeightPt);
              for (let l = 0; l < lines - 6; l += 1) {
                pushChunk(lineHeightPt);
              }
              pushChunk(3 * lineHeightPt);
            }
            pendingHeadingPt = 0;
            segItemCount += 1;
            segPrevWasParagraph = true;
          }
        }

        if (
          b > a + 1 &&
          (proofCount > maxProofsPerPage ||
            panoramicCount > maxPanoramicsPerPage ||
            (panoramicCount > 0 && proofCount > 2))
        ) {
          break;
        }

        const vertPt = completedVertPt + (segItemCount > 0 ? evalOpenSegment() : 0);
        if (b > a + 1 && vertPt > maxVerticalPt) {
          break;
        }
        spanVertList.push(vertPt);
        maxB = b;
      }
    }

    spanMaxB[a] = maxB;
  }

  const getSpanVertPt = (a: number, b: number): number => {
    if (a < 0 || a >= U || b <= a || b > (spanMaxB[a] as number)) {
      return Number.POSITIVE_INFINITY;
    }
    return spanVertList[(spanOffsets[a] as number) + (b - a - 1)] ?? Number.POSITIVE_INFINITY;
  };

  const materializeSpanItems = (a: number, b: number): ContinuationPlanItem[] => {
    const out: ContinuationPlanItem[] = [];
    for (let idx = a; idx < b; idx += 1) {
      const u = units[idx];
      if (!u) continue;
      for (const it of u.items) {
        out.push(it);
      }
    }
    return out;
  };

  const tailPlanByStart = new Map<number, EventTailPlan>();
  const getTailPlanForStart = (a: number, vertPt: number): EventTailPlan => {
    const cached = tailPlanByStart.get(a);
    if (cached) {
      return cached;
    }
    const computed = planEventTail(Math.min(maxVerticalPt, vertPt));
    tailPlanByStart.set(a, computed);
    return computed;
  };

  const solveProseDp = (
    maxK: number
  ): {
    readonly proseSpans: readonly (readonly [number, number])[];
    readonly tailPlan: EventTailPlan;
  } | null => {
    const kCap = Math.min(U, maxK);
    const dp: Float64Array[] = Array.from({ length: kCap + 1 }, () => {
      const row = new Float64Array(U + 1);
      row.fill(Number.POSITIVE_INFINITY);
      return row;
    });
    const prevIdx: Int32Array[] = Array.from({ length: kCap + 1 }, () => {
      const row = new Int32Array(U + 1);
      row.fill(-1);
      return row;
    });
    const dp0 = dp[0];
    if (dp0) dp0[0] = 0;

    let bestFinalCost = Number.POSITIVE_INFINITY;
    let bestK = -1;
    let bestLastStart = -1;
    let bestTailPlan: EventTailPlan | null = null;

    const splitPenaltyAt = (boundaryIdx: number): number => {
      if (boundaryIdx <= 0 || boundaryIdx >= U) return 0;
      const leftUnit = units[boundaryIdx - 1];
      const rightUnit = units[boundaryIdx];
      return leftUnit?.citesFollowingProof && rightUnit?.isProof ? SPLIT_CITING_PROOF_PENALTY : 0;
    };

    for (let k = 1; k <= kCap; k += 1) {
      const dpK = dp[k];
      const dpPrev = dp[k - 1];
      const prevK = prevIdx[k];
      if (!dpK || !dpPrev || !prevK) continue;

      for (let a = k - 1; a < U; a += 1) {
        const prevCost = dpPrev[a] as number;
        if (!Number.isFinite(prevCost)) continue;
        const maxB = spanMaxB[a] as number;
        if (maxB <= a) continue;
        const offset = spanOffsets[a] as number;
        const affinityPen = splitPenaltyAt(a);

        for (let b = a + 1; b <= maxB; b += 1) {
          const vertPt = spanVertList[offset + (b - a - 1)] as number;
          const singleUnitOverflowPen = vertPt > maxVerticalPt ? 200_000 + (vertPt - maxVerticalPt) * 500 : 0;

          if (b < U) {
            const cand =
              prevCost + PAGE_BASE_COST + pageFillCost(vertPt) + affinityPen + singleUnitOverflowPen;
            if (cand < (dpK[b] as number)) {
              dpK[b] = cand;
              prevK[b] = a;
            }
          } else {
            const tail = getTailPlanForStart(a, vertPt);
            const totalCand = prevCost + PAGE_BASE_COST + affinityPen + singleUnitOverflowPen + tail.cost;
            if (totalCand < bestFinalCost) {
              bestFinalCost = totalCand;
              bestK = k;
              bestLastStart = a;
              bestTailPlan = tail;
            }
          }
        }
      }
    }

    if (bestK < 1 || !bestTailPlan) {
      return null;
    }

    const spans: Array<readonly [number, number]> = [[bestLastStart, U]];
    let curEnd = bestLastStart;
    for (let k = bestK - 1; k >= 1; k -= 1) {
      const start = prevIdx[k]?.[curEnd] ?? k - 1;
      spans.push([start, curEnd]);
      curEnd = start;
    }
    spans.reverse();
    return { proseSpans: spans, tailPlan: bestTailPlan };
  };

  const solved = solveProseDp(maxProsePages) ?? solveProseDp(U);
  if (!solved) {
    return [];
  }

  const cappedProseSpans = solved.proseSpans.slice(0, maxProsePages);
  const wasCapped = cappedProseSpans.length < solved.proseSpans.length;
  const activeTailPlan: EventTailPlan = wasCapped
    ? planEventTail(
        Math.min(
          maxVerticalPt,
          getSpanVertPt(
            cappedProseSpans[cappedProseSpans.length - 1]?.[0] ?? 0,
            cappedProseSpans[cappedProseSpans.length - 1]?.[1] ?? 1
          )
        )
      )
    : solved.tailPlan;

  const hasExplicitMaxPages = params.maxPages !== undefined;
  const maxTotalPages = hasExplicitMaxPages ? Math.max(1, params.maxPages ?? 1) : Number.POSITIVE_INFINITY;
  const forceEventsOntoLastProse =
    hasExplicitMaxPages && cappedProseSpans.length >= maxTotalPages && totalEvents > 0;

  const plans: ContinuationPagePlan[] = cappedProseSpans.map(([a, b], idx) => {
    const isFinalProse = idx === cappedProseSpans.length - 1;
    const evCount = isFinalProse
      ? forceEventsOntoLastProse
        ? totalEvents
        : activeTailPlan.eventsOnProsePage
      : 0;
    return {
      items: materializeSpanItems(a, b),
      includeOverflowEvents: evCount > 0,
      eventStartIndex: 0,
      eventCount: evCount,
    };
  });

  if (!forceEventsOntoLastProse) {
    const rawSlices = activeTailPlan.standaloneSlices.filter(([s, e]) => e > s);
    const allowedStandalone = Number.isFinite(maxTotalPages)
      ? Math.max(0, maxTotalPages - plans.length)
      : rawSlices.length;
    if (allowedStandalone === 0 && rawSlices.length > 0 && plans.length > 0) {
      const lastIdx = plans.length - 1;
      const lastPlan = plans[lastIdx];
      if (lastPlan) {
        plans[lastIdx] = {
          ...lastPlan,
          includeOverflowEvents: totalEvents > 0,
          eventStartIndex: 0,
          eventCount: totalEvents,
        };
      }
    } else if (rawSlices.length > allowedStandalone && allowedStandalone > 0) {
      const kept = rawSlices.slice(0, allowedStandalone - 1);
      const mergeStart = rawSlices[allowedStandalone - 1]?.[0] ?? 0;
      for (const [start, end] of [...kept, [mergeStart, totalEvents] as const]) {
        const cnt = Math.max(0, end - start);
        if (cnt > 0) {
          plans.push({
            items: [],
            includeOverflowEvents: true,
            eventStartIndex: start,
            eventCount: cnt,
          });
        }
      }
    } else {
      for (const [start, end] of rawSlices) {
        const cnt = Math.max(0, end - start);
        if (cnt > 0) {
          plans.push({
            items: [],
            includeOverflowEvents: true,
            eventStartIndex: start,
            eventCount: cnt,
          });
        }
      }
    }
  }

  return plans;
}

/**
 * Computes an oldest-to-youngest chronological sort year for every person in an
 * archive, inferring generation-aligned years from spouses, parents, children, or
 * earliest dated life events when a person's exact birth year is unrecorded so
 * undated spouses stay alongside their family in the same volume.
 */
export function buildChronologicalSortYears(
  people: readonly Person[],
  kinship: readonly KinshipEdge[],
  events: readonly ArchiveEvent[]
): Map<string, number> {
  const directYears = new Map<string, number>();
  for (const person of people) {
    const direct =
      typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
        ? person.birth_year
        : extractEdtfYear(person.birth_edtf);
    if (direct !== null) {
      directYears.set(person.id, direct);
    }
  }

  const spousesOf = new Map<string, string[]>();
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const pushEdge = (map: Map<string, string[]>, key: string, val: string): void => {
    const list = map.get(key);
    if (list) {
      list.push(val);
    } else {
      map.set(key, [val]);
    }
  };

  for (const edge of kinship) {
    if (edge.relation === 'spouse') {
      pushEdge(spousesOf, edge.from, edge.to);
      pushEdge(spousesOf, edge.to, edge.from);
    } else if (edge.relation === 'parent') {
      pushEdge(parentsOf, edge.to, edge.from);
      pushEdge(childrenOf, edge.from, edge.to);
    }
  }

  const earliestEventYear = new Map<string, number>();
  for (const event of events) {
    const y =
      (typeof event.year === 'number' && Number.isFinite(event.year) ? event.year : null) ??
      extractEdtfYear(event.edtf_date);
    if (y === null) {
      continue;
    }
    for (const pt of event.participants ?? []) {
      const prev = earliestEventYear.get(pt.person_id);
      if (prev === undefined || y < prev) {
        earliestEventYear.set(pt.person_id, y);
      }
    }
  }

  const resolved = new Map<string, number>(directYears);
  for (const person of people) {
    if (resolved.has(person.id)) {
      continue;
    }
    // 1. Spouse's birth year keeps married couples together in the same era/volume
    const spouseYears = (spousesOf.get(person.id) ?? [])
      .map((sid) => directYears.get(sid))
      .filter((y): y is number => y !== undefined);
    if (spouseYears.length > 0) {
      resolved.set(person.id, Math.min(...spouseYears));
      continue;
    }
    // 2. Parent birth year + 28
    const parentYears = (parentsOf.get(person.id) ?? [])
      .map((pid) => directYears.get(pid))
      .filter((y): y is number => y !== undefined);
    if (parentYears.length > 0) {
      resolved.set(person.id, Math.max(...parentYears) + 28);
      continue;
    }
    // 3. Child birth year - 28
    const childYears = (childrenOf.get(person.id) ?? [])
      .map((cid) => directYears.get(cid))
      .filter((y): y is number => y !== undefined);
    if (childYears.length > 0) {
      resolved.set(person.id, Math.min(...childYears) - 28);
      continue;
    }
    // 4. Earliest life event year or death year - 55
    const evtY = earliestEventYear.get(person.id);
    if (evtY !== undefined) {
      resolved.set(person.id, evtY);
      continue;
    }
    const deathY =
      typeof person.death_year === 'number' && Number.isFinite(person.death_year)
        ? person.death_year
        : extractEdtfYear(person.death_edtf);
    if (deathY !== null) {
      resolved.set(person.id, deathY - 55);
      continue;
    }
    resolved.set(person.id, 9999);
  }

  return resolved;
}

/**
 * Sorts people strictly from oldest to youngest using resolved chronological birth/era years.
 */
export function sortPeopleOldestToYoungest(
  people: readonly Person[],
  kinship: readonly KinshipEdge[],
  events: readonly ArchiveEvent[]
): { readonly sorted: Person[]; readonly sortYears: ReadonlyMap<string, number> } {
  const sortYears = buildChronologicalSortYears(people, kinship, events);
  const sorted = [...people].sort((a, b) => comparePeopleChronologically(a, b, sortYears));
  return { sorted, sortYears };
}

export interface SelectScopedPeopleParams {
  /** Pre-filtered person list (e.g. from `runBookPrivacyGate`). */
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly events: readonly ArchiveEvent[];
  readonly siteConfig: KinloomSiteConfig;
  readonly branchId?: string | undefined;
  readonly rootPersonId?: string | undefined;
}

/**
 * Filters a privacy-filtered person list by optional `branchId` (matching branch id,
 * `lineage_group`, configured branch `lineageGroups`, or `surnames`) and optional
 * `rootPersonId` (BFS ancestor traversal over `parent` kinship edges), then sorts
 * oldest-to-youngest.
 */
export function selectScopedPeople(params: SelectScopedPeopleParams): {
  readonly people: readonly Person[];
  readonly sortYears: ReadonlyMap<string, number>;
} {
  const { kinship, events, siteConfig, branchId, rootPersonId } = params;
  let people = [...params.people];

  if (branchId?.trim()) {
    const normalizedBranch = branchId.trim().toLowerCase();
    const configuredBranch = (siteConfig.branches ?? []).find((b) => b.id.toLowerCase() === normalizedBranch);
    const allowedGroups = new Set((configuredBranch?.lineageGroups ?? []).map((g) => g.toLowerCase()));
    const allowedSurnames = new Set((configuredBranch?.surnames ?? []).map((s) => s.toLowerCase()));

    people = people.filter((person) => {
      if (person.branch?.toLowerCase() === normalizedBranch) {
        return true;
      }
      if ((person.lineage_group ?? '').toLowerCase() === normalizedBranch) {
        return true;
      }
      if (allowedGroups.has((person.lineage_group ?? '').toLowerCase())) {
        return true;
      }
      if (person.surname && allowedSurnames.has(person.surname.toLowerCase())) {
        return true;
      }
      return false;
    });
  }

  if (rootPersonId?.trim()) {
    const targetId = rootPersonId.trim();
    const parentsByChild = new Map<string, string[]>();
    for (const edge of kinship ?? []) {
      if (edge.relation === 'parent') {
        const list = parentsByChild.get(edge.to) ?? [];
        list.push(edge.from);
        parentsByChild.set(edge.to, list);
      }
    }
    const ancestorIds = new Set<string>([targetId]);
    const queue = [targetId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) continue;
      for (const parentId of parentsByChild.get(current) ?? []) {
        if (!ancestorIds.has(parentId)) {
          ancestorIds.add(parentId);
          queue.push(parentId);
        }
      }
    }
    people = people.filter((p) => ancestorIds.has(p.id));
  }

  const { sorted, sortYears } = sortPeopleOldestToYoungest(people, kinship ?? [], events ?? []);
  return { people: sorted, sortYears };
}

export interface BookChapterGroup {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly people: readonly Person[];
}

export interface GroupScopedPeopleIntoChaptersOptions {
  /**
   * When provided and `siteConfig.lineageSections` is empty, groups people by
   * `lineage_group` with `${minimalConfigFallbackFamilyName} Biographical Chronicles`
   * for single-group archives (used by `bookIrCompiler.ts`).
   * When omitted, falls through to a single `'chronicle'` chapter (used by `compiler.ts`).
   */
  readonly minimalConfigFallbackFamilyName?: string | undefined;
  /**
   * When true, derives a section's subtitle from the matching `siteConfig.branches`
   * description when `section.subtitle` is omitted (used by `bookIrCompiler.ts`).
   */
  readonly useBranchDescriptionFallback?: boolean | undefined;
}

/**
 * Groups privacy-filtered scoped people into chapters using configured `lineageSections`
 * (respecting shared lineage groups across distinct branches), with an optional
 * minimal-config fallback when no `lineageSections` are configured.
 */
export function groupScopedPeopleIntoChapters(
  people: readonly Person[],
  siteConfig: KinloomSiteConfig,
  options?: GroupScopedPeopleIntoChaptersOptions
): readonly BookChapterGroup[] {
  const lineageSections = Array.isArray(siteConfig.lineageSections) ? siteConfig.lineageSections : [];
  if (lineageSections.length === 0 && options?.minimalConfigFallbackFamilyName !== undefined) {
    // Fallback for synthetic/minimal configs without explicit lineageSections
    const branchLabelById = new Map<string, string>();
    for (const br of siteConfig.branches ?? []) {
      branchLabelById.set(br.id, br.label);
    }
    const grouped = new Map<string, Person[]>();
    for (const person of people) {
      const key = person.lineage_group?.trim() || 'main-lineage';
      const list = grouped.get(key) ?? [];
      list.push(person);
      grouped.set(key, list);
    }
    const sortedGroups = Array.from(grouped.entries()).sort(
      (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
    );
    return sortedGroups.map(([groupKey, members], idx) => ({
      id: `chapter-${idx + 1}-${groupKey}`,
      title:
        sortedGroups.length === 1
          ? `${options.minimalConfigFallbackFamilyName} Biographical Chronicles`
          : typographize(branchLabelById.get(groupKey) ?? groupKey),
      subtitle: 'Biographical dossiers and archival records',
      people: members,
    }));
  }

  const chapters: BookChapterGroup[] = [];
  const assigned = new Set<string>();
  const branchesByGroup = new Map<string, Set<string>>();
  for (const sec of lineageSections) {
    const secBranch = sec.branchId?.toLowerCase();
    if (!secBranch) {
      continue;
    }
    for (const g of sec.lineageGroups ?? []) {
      const lowerGroup = g.toLowerCase();
      let branches = branchesByGroup.get(lowerGroup);
      if (!branches) {
        branches = new Set<string>();
        branchesByGroup.set(lowerGroup, branches);
      }
      branches.add(secBranch);
    }
  }

  for (const section of lineageSections) {
    const sectionGroups = new Set((section.lineageGroups ?? []).map((g) => g.toLowerCase()));
    const sectionBranch = section.branchId?.toLowerCase();
    const members = people.filter((p) => {
      if (assigned.has(p.id)) {
        return false;
      }
      const pGroup = (p.lineage_group ?? '').toLowerCase();
      const pBranch = p.branch?.toLowerCase();
      if (sectionGroups.size > 0) {
        if (!sectionGroups.has(pGroup)) {
          return false;
        }
        const groupBranches = sectionBranch ? branchesByGroup.get(pGroup) : undefined;
        const groupSharedAcrossBranches = groupBranches !== undefined && groupBranches.size > 1;
        if (groupSharedAcrossBranches && pBranch && pBranch !== sectionBranch) {
          return false;
        }
        return true;
      }
      return Boolean(sectionBranch && pBranch === sectionBranch);
    });

    if (members.length > 0) {
      for (const member of members) {
        assigned.add(member.id);
      }
      const matchingBranch =
        options?.useBranchDescriptionFallback && sectionBranch
          ? (siteConfig.branches ?? []).find((b) => b.id === sectionBranch)
          : undefined;
      const derivedSubtitle =
        section.subtitle ??
        (matchingBranch?.description ? matchingBranch.description : undefined) ??
        'Biographical dossiers and archival records';
      chapters.push({
        id: section.id,
        title: typographize(replaceAsciiArrows(section.title)),
        subtitle: typographize(derivedSubtitle),
        people: members,
      });
    }
  }

  const remaining = people.filter((p) => !assigned.has(p.id));
  if (remaining.length > 0) {
    chapters.push({
      id: chapters.length === 0 ? 'chronicle' : 'collateral-and-additional',
      title: chapters.length === 0 ? 'Documented Family Lineage' : 'Additional & Collateral Relatives',
      subtitle: 'Biographical dossiers, kinship ties, and original records',
      people: remaining,
    });
  }
  return chapters;
}

export interface BuildSafeAncestralKinshipMapsParams {
  /** Raw full-archive person records (pre-redaction); living records are excluded unless `includeLiving` is true. */
  readonly rawFullPeople: readonly Person[];
  /** Raw full-archive kinship edges (pre-redaction); only `parent` edges whose endpoints survive into `safeFullPersonById` are indexed. */
  readonly rawFullKinship: readonly KinshipEdge[];
  /** Pre-filtered Tier-2-sanitized people from `runBookPrivacyGate`; prioritized when `includeLiving && preferRedactedPeopleWhenIncludingLiving`. */
  readonly redactedPeople?: readonly Person[] | undefined;
  readonly includeLiving: boolean;
  /**
   * When true and `includeLiving` is enabled, populates `safeFullPersonById` from
   * Tier-2-sanitized `redactedPeople` first and only supplements with non-living records
   * from `rawFullPeople` so unsanitized living fields never leak (`bookIrCompiler.ts`).
   * When false, populates directly from `rawFullPeople` when `includeLiving` is true (`compiler.ts`).
   */
  readonly preferRedactedPeopleWhenIncludingLiving: boolean;
  readonly privacyConfig?: KinloomSiteConfig['privacy'] | undefined;
  readonly referenceYear: number;
}

export interface SafeAncestralKinshipMaps {
  /** IDs of raw full-archive people identified as living and excluded when `includeLiving` is false. */
  readonly redactedFullLivingIds: ReadonlySet<string>;
  readonly safeFullPersonById: ReadonlyMap<string, Person>;
  readonly safeFullParentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly safeFullChildrenOf: ReadonlyMap<string, readonly Person[]>;
}

/**
 * Builds privacy-safe full-archive ancestral lookup and parent/child adjacency maps.
 * Enforces living-person exclusion when `includeLiving` is false (using `is_living` and
 * `resolveEffectiveLiving`), and optionally prefers Tier-2-sanitized `redactedPeople`
 * when `includeLiving` is enabled.
 */
export function buildSafeAncestralKinshipMaps(
  params: BuildSafeAncestralKinshipMapsParams
): SafeAncestralKinshipMaps {
  const {
    rawFullPeople,
    rawFullKinship,
    redactedPeople,
    includeLiving,
    preferRedactedPeopleWhenIncludingLiving,
    privacyConfig,
    referenceYear,
  } = params;

  const isEffectivelyLiving = (person: Person): boolean =>
    Boolean(
      person.is_living ||
        (privacyConfig ? resolveEffectiveLiving(person, privacyConfig, referenceYear) : false)
    );

  const redactedFullLivingIds = new Set<string>(
    includeLiving ? [] : rawFullPeople.filter((p) => isEffectivelyLiving(p)).map((p) => p.id)
  );

  const safeFullPersonById = new Map<string, Person>();
  if (includeLiving && preferRedactedPeopleWhenIncludingLiving) {
    // Always populate from Tier-2-sanitized redacted.people first so unsanitized living fields never leak.
    for (const rp of redactedPeople ?? []) {
      safeFullPersonById.set(rp.id, rp);
    }
    for (const fp of rawFullPeople) {
      if (!safeFullPersonById.has(fp.id) && !isEffectivelyLiving(fp)) {
        safeFullPersonById.set(fp.id, fp);
      }
    }
  } else {
    for (const fp of rawFullPeople) {
      if (!redactedFullLivingIds.has(fp.id)) {
        safeFullPersonById.set(fp.id, fp);
      }
    }
  }

  const safeFullParentsOf = new Map<string, Person[]>();
  const safeFullChildrenOf = new Map<string, Person[]>();
  for (const edge of rawFullKinship) {
    if (edge.relation !== 'parent') continue;
    const parentP = safeFullPersonById.get(edge.from);
    const childP = safeFullPersonById.get(edge.to);
    if (!parentP || !childP) continue;
    const pArr = safeFullParentsOf.get(childP.id) ?? [];
    if (!pArr.some((x) => x.id === parentP.id)) {
      pArr.push(parentP);
      safeFullParentsOf.set(childP.id, pArr);
    }
    const cArr = safeFullChildrenOf.get(parentP.id) ?? [];
    if (!cArr.some((x) => x.id === childP.id)) {
      cArr.push(childP);
      safeFullChildrenOf.set(parentP.id, cArr);
    }
  }

  return {
    redactedFullLivingIds,
    safeFullPersonById,
    safeFullParentsOf,
    safeFullChildrenOf,
  };
}

/**
 * Looks up image dimensions by checking `imageDimensionsByFile` directly,
 * then query-stripped and percent-decoded basenames, and finally falling back
 * to `parseImageDataUriDimensions`.
 */
export function lookupImageDimensions(
  fileUri: string,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
): ImageDimensions | null {
  if (imageDimensionsByFile) {
    const direct = imageDimensionsByFile[fileUri];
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
    const byBase = imageDimensionsByFile[decodedBase] ?? imageDimensionsByFile[rawBase];
    if (byBase && byBase.widthPx > 0 && byBase.heightPx > 0) {
      return {
        width: byBase.widthPx,
        height: byBase.heightPx,
        aspectRatio: Number((byBase.widthPx / byBase.heightPx).toFixed(3)),
      };
    }
  }
  return parseImageDataUriDimensions(fileUri);
}

/**
 * Returns deduplicated person IDs linked to a media item (`person_id` followed by `person_ids`).
 */
export function resolveMediaPersonIds(media: MediaItem): string[] {
  const out: string[] = [];
  if (media.person_id) {
    out.push(media.person_id);
  }
  for (const pid of media.person_ids ?? []) {
    if (pid && !out.includes(pid)) {
      out.push(pid);
    }
  }
  return out;
}

export interface PrepareBookArchiveParams {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly edition: BookEdition;
  readonly referenceYear: number;
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly dedication?: string | undefined;
  readonly includeLiving?: boolean | undefined;
  readonly allowLivingPortraits?: boolean | undefined;
  readonly acknowledgeReviewFlags?: boolean | undefined;
  readonly branchId?: string | undefined;
  readonly rootPersonId?: string | undefined;
  /** When true, fall back to `siteConfig.site.title` before `'Family Archive'` for `rawFamilyName`. */
  readonly useSiteTitleForFamilyNameFallback?: boolean | undefined;
  /** Default title builder when neither `title` nor `siteConfig.site.title` is set. */
  readonly formatDefaultTitle?: ((familyName: string) => string) | undefined;
  /** Default subtitle builder when no explicit/site subtitle or year span is available. */
  readonly formatDefaultSubtitle?: ((familyName: string) => string) | undefined;
  /** When true, derive `lifeSpanForSubtitle` from `redacted.people`; when false, from `bundle.people`. */
  readonly useRedactedPeopleForSubtitleSpan: boolean;
  /** When true, rewrite "family history explorer" to "family history chronicle" with case preservation. */
  readonly rewriteExplorerSubtitle: boolean;
  /** When true, exclude `is_living` people from `scopedPeople` (placing them in `livingScopedPeople` when `includeLiving`). */
  readonly excludeLivingFromScopedPeople: boolean;
  /** Resolver returning linked person IDs for scoping media items. */
  readonly resolveMediaPersonIds: (media: MediaItem) => readonly string[];
}

export interface PreparedBookArchive {
  readonly redacted: RedactedBookArchive;
  readonly familyName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly lifeSpanForSubtitle: ReturnType<typeof computeArchiveYearSpan>;
  readonly includeLiving: boolean;
  readonly scopedAllPeople: readonly Person[];
  readonly scopedSortYears: ReadonlyMap<string, number>;
  readonly scopedPeople: readonly Person[];
  readonly livingScopedPeople: Person[];
  readonly scopedPersonIds: Set<string>;
  readonly personById: Map<string, Person>;
  readonly placeById: Map<string, Place>;
  readonly sourceById: Map<string, SourceRecord>;
  readonly scopedEvents: ArchiveEvent[];
  readonly scopedMedia: MediaItem[];
  readonly scopedNarratives: Narrative[];
}

function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function isLineTerminator(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

function matchesAsciiIgnoreCase(str: string, offset: number, lowerAscii: string): boolean {
  if (offset + lowerAscii.length > str.length) {
    return false;
  }
  for (let i = 0; i < lowerAscii.length; i += 1) {
    const c = str.charCodeAt(offset + i);
    const normalized = c >= 65 && c <= 90 ? c + 32 : c;
    if (normalized !== lowerAscii.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/**
 * Linear-time replacement for `/^The\s+(.+?)\s+Family\b/i` to avoid polynomial
 * regex backtracking on titles with long runs of whitespace.
 */
function extractTitleFamilyName(rawTitle: string | undefined): string | null {
  const trimmed = rawTitle?.trim();
  if (!trimmed || trimmed.length < 12) {
    return null;
  }
  if (!matchesAsciiIgnoreCase(trimmed, 0, 'the') || trimmed.charAt(3).trim().length !== 0) {
    return null;
  }
  let start = 4;
  while (start < trimmed.length && trimmed.charAt(start).trim().length === 0) {
    start += 1;
  }
  for (let i = start; i <= trimmed.length - 6; i += 1) {
    if (isLineTerminator(trimmed.charCodeAt(i))) {
      let wsEnd = i + 1;
      while (wsEnd < trimmed.length && trimmed.charAt(wsEnd).trim().length === 0) {
        wsEnd += 1;
      }
      if (
        wsEnd <= trimmed.length - 6 &&
        matchesAsciiIgnoreCase(trimmed, wsEnd, 'family') &&
        (wsEnd + 6 === trimmed.length || !isAsciiWordChar(trimmed.charCodeAt(wsEnd + 6)))
      ) {
        let nameEnd = i;
        while (nameEnd > start && trimmed.charAt(nameEnd - 1).trim().length === 0) {
          nameEnd -= 1;
        }
        return nameEnd > start ? trimmed.slice(start, nameEnd) : null;
      }
      return null;
    }
    if (
      i > start &&
      trimmed.charAt(i - 1).trim().length === 0 &&
      matchesAsciiIgnoreCase(trimmed, i, 'family') &&
      (i + 6 === trimmed.length || !isAsciiWordChar(trimmed.charCodeAt(i + 6)))
    ) {
      let nameEnd = i - 1;
      while (nameEnd > start && trimmed.charAt(nameEnd - 1).trim().length === 0) {
        nameEnd -= 1;
      }
      if (nameEnd > start) {
        return trimmed.slice(start, nameEnd);
      }
    }
  }
  return null;
}

/**
 * Shared archive-preparation pipeline for both `compileBookIr` and `compileArchivalBook`:
 * runs `runBookPrivacyGate` (enforcing living-person privacy filtering before any book data
 * is assembled), derives typographized family/title/subtitle metadata, scopes people, and
 * filters events, media, and narratives according to explicit compiler options.
 */
export function prepareBookArchive(params: PrepareBookArchiveParams): PreparedBookArchive {
  const redacted = runBookPrivacyGate({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    edition: params.edition,
    includeLiving: params.includeLiving,
    allowLivingPortraits: params.allowLivingPortraits,
    acknowledgeReviewFlags: params.acknowledgeReviewFlags,
    referenceYear: params.referenceYear,
    dedication: params.dedication,
  });

  const rawFamilyNameSource = params.useSiteTitleForFamilyNameFallback
    ? params.siteConfig.site.familyName || params.siteConfig.site.title || 'Family Archive'
    : params.siteConfig.site.familyName || 'Family Archive';
  const rawFamilyName = typographize(rawFamilyNameSource);
  const titleFamilyName = extractTitleFamilyName(params.title);
  const familyName = titleFamilyName ? typographize(`${titleFamilyName} Family`) : rawFamilyName;
  const defaultTitle = params.formatDefaultTitle
    ? params.formatDefaultTitle(familyName)
    : `${familyName} Family Archive`;
  const title = typographize(params.title?.trim() || params.siteConfig.site.title || defaultTitle);

  const subtitleSpanPeople = params.useRedactedPeopleForSubtitleSpan ? redacted.people : params.bundle.people;
  const lifeSpanForSubtitle = computeArchiveYearSpan(
    [],
    subtitleSpanPeople.filter((p) => !p.is_living)
  );
  const defaultSubtitle = params.formatDefaultSubtitle
    ? params.formatDefaultSubtitle(familyName)
    : `An Archival Monograph of the ${familyName} Lineage`;
  const rawSubtitle =
    params.subtitle?.trim() ||
    params.siteConfig.site.description ||
    (lifeSpanForSubtitle.earliestYear !== '—'
      ? `Documented Lives, Lineage & Original Records, ${lifeSpanForSubtitle.earliestYear}–${lifeSpanForSubtitle.latestYear}`
      : defaultSubtitle);
  const adaptedSubtitle = params.rewriteExplorerSubtitle
    ? rawSubtitle.replace(/\bfamily history explorer\b/gi, (match) => {
        if (match === match.toUpperCase()) return 'FAMILY HISTORY CHRONICLE';
        if (match[0] === 'F' && match.includes('History Explorer')) return 'Family History Chronicle';
        if (match[0] === 'F') return 'Family history chronicle';
        return 'family history chronicle';
      })
    : rawSubtitle;
  const subtitle = typographize(adaptedSubtitle);

  const includeLiving = params.edition === 'private' && params.includeLiving === true;
  const { people: scopedAllPeople, sortYears: scopedSortYears } = selectScopedPeople({
    people: redacted.people,
    kinship: [...redacted.kinship],
    events: [...redacted.events],
    siteConfig: params.siteConfig,
    branchId: params.branchId,
    rootPersonId: params.rootPersonId,
  });

  const scopedPeople = params.excludeLivingFromScopedPeople
    ? scopedAllPeople.filter((p) => !p.is_living)
    : scopedAllPeople;
  const livingScopedPeople =
    params.excludeLivingFromScopedPeople && includeLiving ? scopedAllPeople.filter((p) => p.is_living) : [];
  const scopedPersonIds = new Set(scopedPeople.map((p) => p.id));
  const personById = new Map<string, Person>(scopedAllPeople.map((p) => [p.id, p]));
  const placeById = new Map<string, Place>(redacted.places.map((pl) => [pl.id, pl]));
  const sourceById = new Map<string, SourceRecord>(redacted.sources.map((s) => [s.id, s]));

  const scopedEvents = sortEventsChronologically(
    redacted.events.filter(
      (ev) =>
        (ev.participants?.length ?? 0) === 0 ||
        ev.participants.some((pt) => scopedPersonIds.has(pt.person_id))
    )
  );
  const scopedMedia = redacted.media.filter((m) => {
    const linked = params.resolveMediaPersonIds(m);
    return linked.length === 0 || linked.some((pid) => scopedPersonIds.has(pid));
  });
  const scopedNarratives = redacted.narratives.filter(
    (n) =>
      (!n.subject_person_id || scopedPersonIds.has(n.subject_person_id)) &&
      ((n.person_ids?.length ?? 0) === 0 || n.person_ids.some((id) => scopedPersonIds.has(id)))
  );

  return {
    redacted,
    familyName,
    title,
    subtitle,
    lifeSpanForSubtitle,
    includeLiving,
    scopedAllPeople,
    scopedSortYears,
    scopedPeople,
    livingScopedPeople,
    scopedPersonIds,
    personById,
    placeById,
    sourceById,
    scopedEvents,
    scopedMedia,
    scopedNarratives,
  };
}

export interface IndexScopedBookEntitiesParams {
  readonly scopedEvents: readonly ArchiveEvent[];
  readonly scopedMedia: readonly MediaItem[];
  readonly scopedNarratives: readonly Narrative[];
  /** When true, a narrative without `subject_person_id` but with exactly one `person_ids` entry is indexed as dedicated. */
  readonly treatSinglePersonNarrativeAsDedicated?: boolean | undefined;
  /** Optional custom resolver for `allLinkedMediaByPersonId` (defaults to `resolveMediaPersonIds`). */
  readonly resolveMediaPersonIds?: ((media: MediaItem) => readonly string[]) | undefined;
}

export interface IndexedScopedBookEntities {
  readonly eventsByPersonId: Map<string, ArchiveEvent[]>;
  readonly primaryMediaByPersonId: Map<string, MediaItem[]>;
  readonly allLinkedMediaByPersonId: Map<string, MediaItem[]>;
  readonly mediaById: Map<string, MediaItem>;
  readonly mediaBySourceId: Map<string, MediaItem[]>;
  readonly mediaIdsByFile: Map<string, string[]>;
  readonly dedicatedNarrativesByPersonId: Map<string, Narrative[]>;
  readonly sharedNarrativesByPersonId: Map<string, Narrative[]>;
  readonly mentioningSubjectNarrativesByPersonId: Map<string, Narrative[]>;
}

/**
 * Pre-indexes scoped events, media, and narratives in O(E + M + N) to eliminate
 * repeated per-person scans across dossier compilation.
 */
export function indexScopedBookEntities(params: IndexScopedBookEntitiesParams): IndexedScopedBookEntities {
  const eventsByPersonId = new Map<string, ArchiveEvent[]>();
  for (const ev of params.scopedEvents) {
    const seen = new Set<string>();
    for (const pt of ev.participants ?? []) {
      if (seen.has(pt.person_id)) continue;
      seen.add(pt.person_id);
      const list = eventsByPersonId.get(pt.person_id);
      if (list) list.push(ev);
      else eventsByPersonId.set(pt.person_id, [ev]);
    }
  }

  const primaryMediaByPersonId = new Map<string, MediaItem[]>();
  const allLinkedMediaByPersonId = new Map<string, MediaItem[]>();
  const mediaById = new Map<string, MediaItem>();
  const mediaBySourceId = new Map<string, MediaItem[]>();
  const mediaIdsByFile = new Map<string, string[]>();
  const resolveLinked = params.resolveMediaPersonIds ?? resolveMediaPersonIds;
  for (const m of params.scopedMedia) {
    mediaById.set(m.id, m);
    const fList = mediaIdsByFile.get(m.file);
    if (fList) fList.push(m.id);
    else mediaIdsByFile.set(m.file, [m.id]);
    if (m.source_id) {
      const sList = mediaBySourceId.get(m.source_id) ?? [];
      sList.push(m);
      mediaBySourceId.set(m.source_id, sList);
    }
    if (m.person_id) {
      const pList = primaryMediaByPersonId.get(m.person_id) ?? [];
      pList.push(m);
      primaryMediaByPersonId.set(m.person_id, pList);
    }
    for (const pid of resolveLinked(m)) {
      const aList = allLinkedMediaByPersonId.get(pid) ?? [];
      aList.push(m);
      allLinkedMediaByPersonId.set(pid, aList);
    }
  }

  const dedicatedNarrativesByPersonId = new Map<string, Narrative[]>();
  const sharedNarrativesByPersonId = new Map<string, Narrative[]>();
  const mentioningSubjectNarrativesByPersonId = new Map<string, Narrative[]>();
  for (const n of params.scopedNarratives) {
    const dedicatedSubjectId = params.treatSinglePersonNarrativeAsDedicated
      ? (n.subject_person_id ?? (n.person_ids?.length === 1 ? n.person_ids[0] : undefined))
      : n.subject_person_id;
    if (dedicatedSubjectId) {
      const dList = dedicatedNarrativesByPersonId.get(dedicatedSubjectId) ?? [];
      dList.push(n);
      dedicatedNarrativesByPersonId.set(dedicatedSubjectId, dList);
      for (const pid of n.person_ids ?? []) {
        if (pid === dedicatedSubjectId) continue;
        const mList = mentioningSubjectNarrativesByPersonId.get(pid) ?? [];
        mList.push(n);
        mentioningSubjectNarrativesByPersonId.set(pid, mList);
      }
    } else {
      for (const pid of n.person_ids ?? []) {
        const sList = sharedNarrativesByPersonId.get(pid) ?? [];
        sList.push(n);
        sharedNarrativesByPersonId.set(pid, sList);
      }
    }
  }

  return {
    eventsByPersonId,
    primaryMediaByPersonId,
    allLinkedMediaByPersonId,
    mediaById,
    mediaBySourceId,
    mediaIdsByFile,
    dedicatedNarrativesByPersonId,
    sharedNarrativesByPersonId,
    mentioningSubjectNarrativesByPersonId,
  };
}

export interface BuildScopedKinshipIndexParams {
  readonly kinship: readonly KinshipEdge[];
  readonly people: readonly Person[];
  readonly includeChildEdges: boolean;
  readonly symmetricSpouses: boolean;
  readonly computeGenerations?: boolean | undefined;
}

export interface ScopedKinshipIndex {
  readonly parentsOf: Map<string, Person[]>;
  readonly spousesOf: Map<string, Person[]>;
  readonly spousePairs: Set<string>;
  readonly childrenOf: Map<string, Person[]>;
  readonly genNum: Map<string, number>;
}

/**
 * Builds scoped kinship adjacency maps (`parentsOf`, `spousesOf`, `spousePairs`, `childrenOf`)
 * and optional topological generation numbers (`genNum`) with explicit flags for `child` edge
 * handling and symmetric spouse insertion.
 */
export function buildScopedKinshipIndex(params: BuildScopedKinshipIndexParams): ScopedKinshipIndex {
  const byId = new Map(params.people.map((p) => [p.id, p]));
  const parentsOf = new Map<string, Person[]>();
  const spousesOf = new Map<string, Person[]>();
  const spousePairs = new Set<string>();
  const childrenOf = new Map<string, Person[]>();

  for (const edge of params.kinship) {
    const fromP = byId.get(edge.from);
    const toP = byId.get(edge.to);
    if (!fromP || !toP) {
      continue;
    }
    if (edge.relation === 'parent') {
      const pList = parentsOf.get(toP.id) ?? [];
      if (!pList.some((x) => x.id === fromP.id)) {
        pList.push(fromP);
        parentsOf.set(toP.id, pList);
      }
      const cList = childrenOf.get(fromP.id) ?? [];
      if (!cList.some((x) => x.id === toP.id)) {
        cList.push(toP);
        childrenOf.set(fromP.id, cList);
      }
    } else if (params.includeChildEdges && edge.relation === 'child') {
      const pList = parentsOf.get(fromP.id) ?? [];
      if (!pList.some((x) => x.id === toP.id)) {
        pList.push(toP);
        parentsOf.set(fromP.id, pList);
      }
      const cList = childrenOf.get(toP.id) ?? [];
      if (!cList.some((x) => x.id === fromP.id)) {
        cList.push(fromP);
        childrenOf.set(toP.id, cList);
      }
    } else if (edge.relation === 'spouse') {
      spousePairs.add(`${fromP.id}::${toP.id}`);
      const sListA = spousesOf.get(fromP.id) ?? [];
      if (!sListA.some((x) => x.id === toP.id)) {
        sListA.push(toP);
        spousesOf.set(fromP.id, sListA);
      }
      if (params.symmetricSpouses) {
        spousePairs.add(`${toP.id}::${fromP.id}`);
        const sListB = spousesOf.get(toP.id) ?? [];
        if (!sListB.some((x) => x.id === fromP.id)) {
          sListB.push(fromP);
          spousesOf.set(toP.id, sListB);
        }
      }
    }
  }

  const genNum = new Map<string, number>();
  if (params.computeGenerations) {
    const computeGen = (id: string, visiting = new Set<string>()): number => {
      const cached = genNum.get(id);
      if (cached !== undefined) {
        return cached;
      }
      if (visiting.has(id)) {
        return 1;
      }
      visiting.add(id);
      const parents = parentsOf.get(id) ?? [];
      if (parents.length === 0) {
        genNum.set(id, 1);
        return 1;
      }
      const maxP = Math.max(...parents.map((p) => computeGen(p.id, visiting)));
      const g = maxP + 1;
      genNum.set(id, g);
      return g;
    };
    for (const p of params.people) {
      computeGen(p.id);
    }
    for (const p of params.people) {
      if ((parentsOf.get(p.id) ?? []).length === 0) {
        for (const sp of spousesOf.get(p.id) ?? []) {
          const spGen = genNum.get(sp.id) ?? 1;
          if (spGen > (genNum.get(p.id) ?? 1)) {
            genNum.set(p.id, spGen);
          }
        }
      }
    }
  }

  return { parentsOf, spousesOf, spousePairs, childrenOf, genNum };
}

/**
 * Collects and chronologically sorts a person's deduplicated siblings across
 * scoped `childrenOf` and full-archive `safeFullChildrenOf` maps.
 */
export function collectPersonSiblings(params: {
  readonly personId: string;
  readonly parents: readonly Person[];
  readonly childrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly safeFullChildrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly sortYears?: ReadonlyMap<string, number> | undefined;
}): Person[] {
  if (params.parents.length === 0) {
    return [];
  }
  const siblingMap = new Map<string, Person>();
  for (let pi = 0; pi < params.parents.length; pi += 1) {
    const par = params.parents[pi];
    if (!par) continue;
    const scopedKids = params.childrenOf.get(par.id);
    if (scopedKids) {
      for (let i = 0; i < scopedKids.length; i += 1) {
        const sib = scopedKids[i];
        if (sib && sib.id !== params.personId) siblingMap.set(sib.id, sib);
      }
    }
    const fullKids = params.safeFullChildrenOf.get(par.id);
    if (fullKids && fullKids !== scopedKids) {
      for (let i = 0; i < fullKids.length; i += 1) {
        const sib = fullKids[i];
        if (sib && sib.id !== params.personId && !siblingMap.has(sib.id)) siblingMap.set(sib.id, sib);
      }
    }
  }
  if (siblingMap.size === 0) {
    return [];
  }
  const arr = [...siblingMap.values()];
  if (arr.length <= 1) {
    return arr;
  }
  arr.sort((a, b) => comparePeopleChronologically(a, b, params.sortYears));
  return arr;
}

const RE_STRIP_USA_PLACE_SUFFIX = /,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i;

/**
 * Normalizes a person's alternate names (excluding duplicates of `cleanName`)
 * and collects deduplicated recorded place IDs and display-formatted place names.
 */
export function collectNormalizedAltNamesAndPlaces(params: {
  readonly person: Pick<Person, 'alt_names' | 'primary_place_id'>;
  readonly cleanName: string;
  readonly personEvents: readonly Pick<ArchiveEvent, 'place_id'>[];
  readonly placeById: ReadonlyMap<string, Pick<Place, 'full_name' | 'name'>>;
  readonly fallbackToPlaceName?: boolean | undefined;
  readonly formatPlaceById?: ((placeId: string) => string) | undefined;
}): {
  readonly altNamesClean: string[];
  readonly recordedPlaceIds: Set<string>;
  readonly recordedPlaces: string[];
} {
  const rawAlts = params.person.alt_names;
  let altNamesClean: string[];
  if (!rawAlts || rawAlts.length === 0) {
    altNamesClean = [];
  } else {
    const cleanNameLow = params.cleanName.toLowerCase();
    altNamesClean = [];
    for (let i = 0; i < rawAlts.length; i += 1) {
      const cleaned = cleanPersonDisplayName(rawAlts[i] ?? '');
      if (cleaned.length > 0 && cleaned.toLowerCase() !== cleanNameLow) {
        altNamesClean.push(cleaned);
      }
    }
  }

  const recordedPlaceIds = new Set<string>();
  if (params.person.primary_place_id) recordedPlaceIds.add(params.person.primary_place_id);
  for (let i = 0; i < params.personEvents.length; i += 1) {
    const pid = params.personEvents[i]?.place_id;
    if (pid) recordedPlaceIds.add(pid);
  }

  const recordedPlaces: string[] = [];
  for (const pid of recordedPlaceIds) {
    let formatted: string;
    if (params.formatPlaceById) {
      formatted = params.formatPlaceById(pid);
    } else {
      const place = params.placeById.get(pid);
      const rawPl = params.fallbackToPlaceName
        ? (place?.full_name ?? place?.name ?? '')
        : (place?.full_name ?? '');
      formatted = rawPl
        ? restoreNordicPlaceDiacritics(typographize(rawPl.replace(RE_STRIP_USA_PLACE_SUFFIX, '').trim()))
        : '';
    }
    if (formatted) {
      recordedPlaces.push(formatted);
    }
  }

  return { altNamesClean, recordedPlaceIds, recordedPlaces };
}

/**
 * Filters candidate person media down to renderable, non-embedded, non-cameo
 * exhibition photo plates (excluding documentary record scans and headstones).
 */
export function filterExhibitionPhotoPlates(params: {
  readonly media: readonly MediaItem[];
  readonly isRenderableFile: (fileUri: string) => boolean;
  readonly embeddedMediaIds: ReadonlySet<string>;
  readonly cameoMediaId?: string | undefined;
}): MediaItem[] {
  return params.media.filter(
    (m) =>
      params.isRenderableFile(m.file) &&
      !params.embeddedMediaIds.has(m.id) &&
      (!params.cameoMediaId || m.id !== params.cameoMediaId) &&
      m.kind !== 'record_scan' &&
      m.kind !== 'document_scan' &&
      m.kind !== 'headstone'
  );
}

/**
 * Decoupled structural recipe input for compiling the optional "Family Kitchen" chapter
 * in the Family Book without creating a hard runtime dependency on the recipes plugin.
 */
export interface BookRecipeChapterItemInput {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly story_md: string;
  readonly course: string;
  readonly source_era: string;
  readonly servings: string;
  readonly prep_minutes: number | null;
  readonly cook_minutes: number | null;
  readonly provenance_note: string;
  readonly attributed_person_id: string | null;
  readonly ingredients: readonly {
    readonly quantity: string;
    readonly unit: string;
    readonly item: string;
    readonly note: string;
    readonly group: string;
  }[];
  readonly steps: readonly {
    readonly instruction: string;
    readonly note?: string | undefined;
  }[];
  readonly deleted_at?: string | null | undefined;
}

const BOOK_RECIPE_COURSE_LABELS: Readonly<Record<string, string>> = {
  breakfast: 'Breakfast & Morning Fare',
  appetizer: 'Appetizers & Small Plates',
  soup_salad: 'Soups & Salads',
  main: 'Main Courses',
  side: 'Side Dishes',
  bread: 'Breads & Baking',
  dessert: 'Desserts & Sweets',
  beverage: 'Beverages',
  preserve: 'Preserves & Pantry',
  other: 'Family Specialties',
};

const BOOK_RECIPE_COURSE_ORDER = [
  'breakfast',
  'appetizer',
  'soup_salad',
  'main',
  'side',
  'bread',
  'dessert',
  'beverage',
  'preserve',
  'other',
] as const;

const MAX_BOOK_CHAPTER_RECIPES = 150;

function scrubBookRecipeText(value: string, pattern: RegExp | null): string {
  if (!value) {
    return '';
  }
  const cleaned = value.trim();
  if (!cleaned || !pattern) {
    return cleaned;
  }
  pattern.lastIndex = 0;
  return scrubLivingNames(cleaned, pattern);
}

/**
 * Compiles optional heirloom recipes into a privacy-gated `BookIrRecipeChapter` ("Family Kitchen").
 * Redacts living-person attributions and scrubs living-person names from all exported prose,
 * ingredients, steps, and provenance notes.
 */
export function prepareBookRecipeChapter(params: {
  readonly recipes: readonly BookRecipeChapterItemInput[];
  readonly bundle: ArchiveBundle;
  /** Optional full unredacted people list (e.g. rawBundle.people on multi-volume EPUBs) used for living-person privacy checks and ancestor resolution. */
  readonly privacyPeople?: readonly Person[] | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
  readonly groupBy?: 'course' | 'ancestor' | undefined;
}): BookIrRecipeChapter | undefined {
  const active = params.recipes.filter((r) => !r.deleted_at).slice(0, MAX_BOOK_CHAPTER_RECIPES);
  if (active.length === 0) {
    return undefined;
  }

  const livingIds = new Set<string>();
  const livingPeople: Person[] = [];
  const personById = new Map<string, Person>();
  const sourcePeople = params.privacyPeople ?? params.bundle.people;
  for (const person of sourcePeople) {
    personById.set(person.id, person);
    const isLiving = resolveEffectiveLiving(person, params.siteConfig.privacy, params.referenceYear);
    if (isLiving) {
      livingIds.add(person.id);
      livingPeople.push(person);
    }
  }

  const rawLivingPattern = compileLivingNamePattern(collectLivingNames(livingPeople));
  const ciLivingPattern = rawLivingPattern ? new RegExp(rawLivingPattern.source, 'giu') : null;
  const scrub = (text: string): string => scrubBookRecipeText(text, ciLivingPattern);

  const items: BookIrRecipeItem[] = active.map((recipe) => {
    const candidatePersonId =
      recipe.attributed_person_id && !livingIds.has(recipe.attributed_person_id)
        ? recipe.attributed_person_id
        : null;
    const ancestor = candidatePersonId ? personById.get(candidatePersonId) : undefined;
    const safePersonId = ancestor ? ancestor.id : null;
    const attributedAncestorName = ancestor ? cleanPersonDisplayName(ancestor.full_name) : undefined;
    const attributedAncestorLifespan = ancestor ? formatDeceasedLifespan(ancestor) : '';
    const displayAncestor =
      attributedAncestorName && attributedAncestorLifespan
        ? `${attributedAncestorName} (${attributedAncestorLifespan})`
        : attributedAncestorName;

    const storyParagraphs = scrub(recipe.story_md)
      .split(/\n{2,}/)
      .map((p) => p.replaceAll(/\s+/g, ' ').trim())
      .filter((p) => p.length > 0);

    return {
      id: recipe.id,
      slug: recipe.slug,
      title: scrub(recipe.title),
      ...(recipe.summary.trim() ? { summary: scrub(recipe.summary) } : {}),
      ...(storyParagraphs.length > 0 ? { storyParagraphs } : {}),
      course: recipe.course,
      courseLabel: BOOK_RECIPE_COURSE_LABELS[recipe.course] ?? 'Family Specialties',
      ...(recipe.source_era.trim() ? { sourceEra: scrub(recipe.source_era) } : {}),
      ...(recipe.servings.trim() ? { servings: scrub(recipe.servings) } : {}),
      prepMinutes: recipe.prep_minutes,
      cookMinutes: recipe.cook_minutes,
      ...(recipe.provenance_note.trim() ? { provenanceNote: scrub(recipe.provenance_note) } : {}),
      ...(safePersonId ? { attributedAncestorId: safePersonId } : {}),
      ...(displayAncestor ? { attributedAncestorName: displayAncestor } : {}),
      ingredients: recipe.ingredients.map((ing) => ({
        quantity: scrub(ing.quantity),
        unit: scrub(ing.unit),
        item: scrub(ing.item),
        ...(ing.note.trim() ? { note: scrub(ing.note) } : {}),
        ...(ing.group.trim() ? { group: scrub(ing.group) } : {}),
      })),
      steps: recipe.steps.map((step, idx) => ({
        number: idx + 1,
        instruction: scrub(step.instruction),
        ...(step.note?.trim() ? { note: scrub(step.note) } : {}),
      })),
    };
  });

  const grouping = params.groupBy ?? 'course';
  const grouped = new Map<
    string,
    { readonly title: string; readonly sortKey: string; recipes: BookIrRecipeItem[] }
  >();

  for (const item of items) {
    if (grouping === 'ancestor') {
      const groupTitle = item.attributedAncestorName ?? 'Shared Family Kitchen';
      const key = `ancestor:${groupTitle.toLowerCase()}`;
      const sortKey = item.attributedAncestorName
        ? `0:${groupTitle.toLowerCase()}`
        : `1:${groupTitle.toLowerCase()}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.recipes.push(item);
      } else {
        grouped.set(key, { title: groupTitle, sortKey, recipes: [item] });
      }
    } else {
      const idx = BOOK_RECIPE_COURSE_ORDER.indexOf(item.course as (typeof BOOK_RECIPE_COURSE_ORDER)[number]);
      const key = `course:${item.course}`;
      const sortKey = `${String(idx >= 0 ? idx : 99).padStart(2, '0')}:${item.courseLabel}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.recipes.push(item);
      } else {
        grouped.set(key, { title: item.courseLabel, sortKey, recipes: [item] });
      }
    }
  }

  const romanNumerals = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  const groups: BookIrRecipeGroup[] = [...grouped.values()]
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .map((entry, idx) => ({
      id: `family-kitchen-grp-${idx + 1}`,
      romanNumeral: romanNumerals[idx] ?? String(idx + 1),
      title: entry.title,
      recipes: entry.recipes.sort((a, b) => a.title.localeCompare(b.title)),
    }));

  const recipeLabel = items.length === 1 ? '1 heirloom recipe' : `${items.length} heirloom recipes`;
  return {
    title: 'Family Kitchen',
    subtitle: `${recipeLabel} · Culinary traditions & archival provenance`,
    grouping,
    totalRecipes: items.length,
    groups,
  };
}

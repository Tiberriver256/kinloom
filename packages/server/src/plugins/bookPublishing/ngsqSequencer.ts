import {
  type ArchiveEvent,
  assertLedgerEditionMatches,
  BOOK_LEDGER_SCHEMA_VERSION,
  type BookAlliedTrackConfig,
  type BookIrErratumEntry,
  type BookIrQuickFinder,
  type BookIrQuickFinderEntry,
  type BookIrQuickFinderGroup,
  type BookLedgerAppearance,
  type BookLedgerFrozenVolume,
  type BookLedgerPersonEntry,
  type BookLedgerPrintedFacts,
  type BookLedgerStatusAtPrint,
  type BookLedgerV2,
  createEmptyBookLedgerV2,
  detectPrintedFactsErrata,
  formatContinuationCitation,
  formatDeceasedLifespan,
  formatOmittedSiblingRegisterNumber,
  formatPreProgenitorLetter,
  formatPreProgenitorRegisterNumber,
  type KinloomSiteConfig,
  type KinshipEdge,
  nextSpouseSuffix,
  normalizeTrackPrefix,
  type Person,
  resolveCanonicalPersonId,
} from '@kinloom/core';
import { cleanPersonDisplayName } from './bookArchivalText.js';
import { comparePeopleChronologically, extractEdtfYear } from './bookDataModel.js';
import { resolveFocalAnchorCouple } from './bookLineageContext.js';
import { typographize } from './bookTypography.js';
import type { BookEdition } from './types.js';

const NUMERIC_COLLATOR = new Intl.Collator(undefined, { numeric: true });

export type NgsqStrategy = 'progenitor' | 'hourglass';

export type NgsqSectionKind =
  | 'ancestral'
  | 'descendant'
  | 'unplaced'
  | 'continuation_completions'
  | 'continuation_carry_forward'
  | 'continuation_new_generations'
  | 'continuation_errata';

export interface NgsqSequencedEntry {
  readonly person: Person;
  readonly canonicalId: string;
  readonly registerNumber: string;
  readonly entryKind: 'full_dossier' | 'living_minimal';
  readonly statusAtPrint: 'full_dossier' | 'living_minimal';
  readonly generation: number;
  readonly isInlinePartner: boolean;
  readonly partnerOfPersonId?: string | undefined;
  readonly continuationCitation?: string | undefined;
  readonly continuationCategory?: 'completion' | 'carry_forward' | 'new_generation' | 'errata' | undefined;
  readonly errataNotes?: readonly string[] | undefined;
  readonly preProgenitorSuperscript?: string | undefined;
  readonly clusterId: string;
}

export interface NgsqSequencedSection {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly sectionKind: NgsqSectionKind;
  readonly trackPrefix: string;
  readonly entries: readonly NgsqSequencedEntry[];
  readonly errataEntries?: readonly BookIrErratumEntry[] | undefined;
}

export interface NgsqListedMemberRecord {
  readonly person: Person;
  readonly canonicalId: string;
  readonly registerNumber: string | null;
  readonly listedUnderRegisterNumber?: string | undefined;
  readonly sectionId: string;
  readonly generation: number;
  readonly statusAtPrint: 'living_child_listed' | 'living_spouse_listed';
}

export interface NgsqSequencingInput {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly events?: readonly ArchiveEvent[] | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly edition: BookEdition;
  readonly editionYear: number;
  readonly strategy: NgsqStrategy;
  readonly rootPersonId?: string | undefined;
  readonly priorLedger?: BookLedgerV2 | undefined;
  readonly continuationMode?: boolean | undefined;
  readonly aliases?: Readonly<Record<string, string>> | undefined;
  readonly sortYears?: ReadonlyMap<string, number> | undefined;
}

export interface NgsqSequencingResult {
  readonly strategy: NgsqStrategy;
  readonly edition: BookEdition;
  readonly editionYear: number;
  readonly isContinuation: boolean;
  readonly continuationFromYear?: number | undefined;
  readonly nextVolumeNumberStart: number;
  readonly focalAnchor: { readonly primaryId: string; readonly partnerId?: string | undefined } | null;
  readonly sections: readonly NgsqSequencedSection[];
  readonly listedMembers: readonly NgsqListedMemberRecord[];
  readonly registerByPersonId: ReadonlyMap<string, string>;
  readonly statusByPersonId: ReadonlyMap<string, BookLedgerStatusAtPrint>;
  readonly listedUnderByPersonId: ReadonlyMap<string, string>;
  readonly generationByPersonId: ReadonlyMap<string, number>;
  readonly spousePairs: ReadonlySet<string>;
  readonly highestSpouseSuffixByPersonId: ReadonlyMap<string, string | null>;
  readonly sequences: Readonly<Record<string, number>>;
  readonly aliases: Readonly<Record<string, string>>;
  readonly priorLedger?: BookLedgerV2 | undefined;
  readonly renumberedCount: number;
}

export interface PackableSectionEntry {
  readonly id: string;
  readonly clusterId: string;
  readonly estimatedLines: number;
  readonly imageCount?: number | undefined;
}

export interface PackableSection<TEntry extends PackableSectionEntry> {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly sectionKind: NgsqSectionKind;
  readonly trackPrefix: string;
  readonly entries: readonly TEntry[];
  readonly errataEntries?: readonly BookIrErratumEntry[] | undefined;
}

export interface PackedVolumeSectionSlice<TEntry extends PackableSectionEntry> {
  readonly sectionId: string;
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly sectionKind: NgsqSectionKind;
  readonly trackPrefix: string;
  readonly partIndex: number;
  readonly isSplitPart: boolean;
  readonly entries: readonly TEntry[];
  readonly errataEntries?: readonly BookIrErratumEntry[] | undefined;
}

export interface PackedBalancedVolume<TEntry extends PackableSectionEntry> {
  readonly volumeNumber: number;
  readonly sections: readonly PackedVolumeSectionSlice<TEntry>[];
  readonly sectionIds: readonly string[];
  readonly estimatedLines: number;
  readonly estimatedPages: number;
  readonly entryCount: number;
}

const DEFAULT_LINES_PER_PAGE = 42;
const CHAPTER_HEADER_LINES = 24;
const FRONT_AND_BACK_MATTER_LINES = 18 * DEFAULT_LINES_PER_PAGE;

function personBirthYear(person: Person): number | null {
  return typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
    ? person.birth_year
    : extractEdtfYear(person.birth_edtf);
}

function personDeathYear(person: Person): number | null {
  if (person.is_living) return null;
  return typeof person.death_year === 'number' && Number.isFinite(person.death_year)
    ? person.death_year
    : extractEdtfYear(person.death_edtf);
}

function toPrintedFacts(person: Person): BookLedgerPrintedFacts {
  return {
    displayName: cleanPersonDisplayName(person.full_name),
    birthYear: personBirthYear(person),
    deathYear: personDeathYear(person),
  };
}

interface NormalizedGraph {
  readonly personById: ReadonlyMap<string, Person>;
  readonly people: readonly Person[];
  readonly parentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly childrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousesOf: ReadonlyMap<string, readonly Person[]>;
}

function birthYearOrMax(person: Person): number {
  return personBirthYear(person) ?? 9999;
}

function comparePeopleStable(a: Person, b: Person, sortYears?: ReadonlyMap<string, number>): number {
  return comparePeopleChronologically(a, b, sortYears) || a.id.localeCompare(b.id);
}

const EMPTY_PEOPLE: readonly Person[] = [];
function getRelatives(map: ReadonlyMap<string, readonly Person[]>, id: string): readonly Person[] {
  return map.get(id) ?? EMPTY_PEOPLE;
}

function lastAppearanceOf(entry: BookLedgerPersonEntry): BookLedgerAppearance {
  return entry.appearances[entry.appearances.length - 1] as BookLedgerAppearance;
}

function firstAppearanceOf(entry: BookLedgerPersonEntry): BookLedgerAppearance {
  return entry.appearances[0] as BookLedgerAppearance;
}

function buildNormalizedGraph(
  rawPeople: readonly Person[],
  rawKinship: readonly KinshipEdge[],
  rawEvents: readonly ArchiveEvent[],
  aliases: Readonly<Record<string, string>>,
  edition: BookEdition,
  sortYears?: ReadonlyMap<string, number>
): NormalizedGraph {
  const personById = new Map<string, Person>();
  for (const person of rawPeople) {
    if (edition === 'public' && person.is_living) continue;
    const cid = resolveCanonicalPersonId(aliases, person.id);
    if (!personById.has(cid)) {
      personById.set(cid, cid === person.id ? person : { ...person, id: cid });
    }
  }

  const marriageYearByPair = new Map<string, number>();
  for (const ev of rawEvents) {
    const isMarriage =
      (ev.category ?? '').toLowerCase() === 'marriage' || /\b(?:marriage|married)\b/i.test(ev.title);
    const yr = isMarriage ? extractEdtfYear(ev.edtf_date) : null;
    if (yr === null) continue;
    const ids = [
      ...new Set(ev.participants.map((pt) => resolveCanonicalPersonId(aliases, pt.person_id))),
    ].filter((id) => personById.has(id));
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = ids[i] as string;
        const b = ids[j] as string;
        const prev = marriageYearByPair.get(`${a}::${b}`);
        if (prev === undefined || yr < prev) {
          marriageYearByPair.set(`${a}::${b}`, yr);
          marriageYearByPair.set(`${b}::${a}`, yr);
        }
      }
    }
  }

  const parentsMap = new Map<string, Person[]>();
  const childrenMap = new Map<string, Person[]>();
  const spousesMap = new Map<string, Person[]>();
  const pushUnique = (map: Map<string, Person[]>, key: string, target: Person): void => {
    const arr = map.get(key) ?? [];
    if (!arr.some((x) => x.id === target.id)) {
      arr.push(target);
      map.set(key, arr);
    }
  };

  for (const edge of rawKinship) {
    const fromId = resolveCanonicalPersonId(aliases, edge.from);
    const toId = resolveCanonicalPersonId(aliases, edge.to);
    if (fromId === toId) continue;
    const fromPerson = personById.get(fromId);
    const toPerson = personById.get(toId);
    if (!fromPerson || !toPerson) continue;
    if (edge.relation === 'parent') {
      pushUnique(parentsMap, toId, fromPerson);
      pushUnique(childrenMap, fromId, toPerson);
    } else if (edge.relation === 'spouse') {
      pushUnique(spousesMap, fromId, toPerson);
      pushUnique(spousesMap, toId, fromPerson);
    }
  }

  const comparePeople = (a: Person, b: Person): number => comparePeopleStable(a, b, sortYears);

  for (const [key, list] of parentsMap) parentsMap.set(key, list.toSorted(comparePeople));
  for (const [key, list] of childrenMap) childrenMap.set(key, list.toSorted(comparePeople));
  for (const [key, list] of spousesMap) {
    spousesMap.set(
      key,
      list.toSorted((a, b) => {
        const ma = marriageYearByPair.get(`${key}::${a.id}`);
        const mb = marriageYearByPair.get(`${key}::${b.id}`);
        if (ma !== undefined && mb !== undefined && ma !== mb) return ma - mb;
        if (ma !== undefined && mb === undefined) return -1;
        if (ma === undefined && mb !== undefined) return 1;
        return comparePeople(a, b);
      })
    );
  }

  return {
    personById,
    people: [...personById.values()].toSorted(comparePeople),
    parentsOf: parentsMap,
    childrenOf: childrenMap,
    spousesOf: spousesMap,
  };
}

class RegisterAllocator {
  readonly sequences = new Map<string, number>([['', 1]]);
  readonly registerByPersonId = new Map<string, string>();
  readonly usedRegisters = new Set<string>();
  readonly highestSpouseSuffixByPersonId = new Map<string, string | null>();
  readonly statusByPersonId = new Map<string, BookLedgerStatusAtPrint>();
  readonly listedUnderByPersonId = new Map<string, string>();
  readonly generationByPersonId = new Map<string, number>();
  readonly spousePairs = new Set<string>();
  renumberedCount = 0;

  constructor(priorLedger?: BookLedgerV2) {
    if (!priorLedger) return;
    for (const [prefix, nextNum] of Object.entries(priorLedger.sequences)) {
      this.sequences.set(prefix, Math.max(1, nextNum));
    }
    for (const [personId, entry] of Object.entries(priorLedger.people)) {
      if (entry.registerNumber !== null) {
        this.registerByPersonId.set(personId, entry.registerNumber);
        this.usedRegisters.add(entry.registerNumber);
      }
      if (entry.listedUnderRegisterNumber) {
        this.listedUnderByPersonId.set(personId, entry.listedUnderRegisterNumber);
      }
      this.highestSpouseSuffixByPersonId.set(personId, entry.highestSpouseSuffix);
      this.statusByPersonId.set(personId, entry.statusAtPrint);
      this.generationByPersonId.set(personId, lastAppearanceOf(entry).generation);
    }
  }

  private recordAllocation(canonicalId: string, candidate: string): string {
    this.registerByPersonId.set(canonicalId, candidate);
    this.usedRegisters.add(candidate);
    if (!this.highestSpouseSuffixByPersonId.has(canonicalId)) {
      this.highestSpouseSuffixByPersonId.set(canonicalId, null);
    }
    return candidate;
  }

  allocateNumber(canonicalId: string, rawPrefix: string): string {
    const existing = this.registerByPersonId.get(canonicalId);
    if (existing !== undefined) return existing;
    const prefix = normalizeTrackPrefix(rawPrefix);
    let next = this.sequences.get(prefix) ?? 1;
    let candidate = `${prefix}${next}`;
    while (this.usedRegisters.has(candidate)) {
      next += 1;
      candidate = `${prefix}${next}`;
    }
    this.sequences.set(prefix, next + 1);
    return this.recordAllocation(canonicalId, candidate);
  }

  allocateSpouseNumber(spouseCanonicalId: string, primaryCanonicalId: string): string {
    const existing = this.registerByPersonId.get(spouseCanonicalId);
    if (existing !== undefined) return existing;
    const primaryReg = this.registerByPersonId.get(primaryCanonicalId) as string;
    let suffix = nextSpouseSuffix(this.highestSpouseSuffixByPersonId.get(primaryCanonicalId) ?? null);
    let candidate = `${primaryReg}${suffix}`;
    while (this.usedRegisters.has(candidate)) {
      suffix = nextSpouseSuffix(suffix);
      candidate = `${primaryReg}${suffix}`;
    }
    this.highestSpouseSuffixByPersonId.set(primaryCanonicalId, suffix);
    return this.recordAllocation(spouseCanonicalId, candidate);
  }

  allocatePreProgenitorNumber(
    canonicalId: string,
    rawPrefix: string,
    stepsAboveProgenitor: number
  ): { readonly registerNumber: string; readonly superscript: string } {
    const superscript = formatPreProgenitorLetter(stepsAboveProgenitor);
    let ordinal = 1;
    let candidate = formatPreProgenitorRegisterNumber(rawPrefix, stepsAboveProgenitor, ordinal);
    while (this.usedRegisters.has(candidate)) {
      ordinal += 1;
      candidate = formatPreProgenitorRegisterNumber(rawPrefix, stepsAboveProgenitor, ordinal);
    }
    return { registerNumber: this.recordAllocation(canonicalId, candidate), superscript };
  }

  allocateOmittedSiblingNumber(canonicalId: string, baseRegisterNumber: string): string {
    let ordinal = 1;
    let candidate = formatOmittedSiblingRegisterNumber(baseRegisterNumber, ordinal);
    while (this.usedRegisters.has(candidate)) {
      ordinal += 1;
      candidate = formatOmittedSiblingRegisterNumber(baseRegisterNumber, ordinal);
    }
    return this.recordAllocation(canonicalId, candidate);
  }

  markSpousePair(aId: string, bId: string): void {
    this.spousePairs.add(`${aId}::${bId}`);
    this.spousePairs.add(`${bId}::${aId}`);
  }

  toSequencesRecord(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of [...this.sequences.entries()].toSorted(([a], [b]) => a.localeCompare(b))) {
      out[k] = v;
    }
    return out;
  }
}

function collectGraphReach(
  startIds: readonly string[],
  adj: ReadonlyMap<string, readonly Person[]>,
  includeStart: boolean
): Set<string> {
  const result = new Set<string>(includeStart ? startIds : []);
  const queue = [...startIds];
  const seen = new Set<string>(startIds);
  for (const cur of queue) {
    for (const neighbor of getRelatives(adj, cur)) {
      if (!seen.has(neighbor.id)) {
        seen.add(neighbor.id);
        result.add(neighbor.id);
        queue.push(neighbor.id);
      }
    }
  }
  return result;
}

function shouldCarryForwardInNgsq(
  person: Person,
  graph: NormalizedGraph,
  allocator: RegisterAllocator
): boolean {
  if (!person.is_living) return true;
  const priorStatus = allocator.statusByPersonId.get(person.id);
  if (priorStatus === 'living_minimal' || priorStatus === 'full_dossier') return true;
  return (
    getRelatives(graph.spousesOf, person.id).length > 0 ||
    getRelatives(graph.childrenOf, person.id).length > 0
  );
}

function recordListedChild(params: {
  readonly child: Person;
  readonly parentReg: string;
  readonly sectionId: string;
  readonly generation: number;
  readonly allocator: RegisterAllocator;
  readonly emittedIds: Set<string>;
  readonly listedMembers: NgsqListedMemberRecord[];
}): void {
  const { child, parentReg, sectionId, generation, allocator, emittedIds, listedMembers } = params;
  if (allocator.statusByPersonId.has(child.id)) return;
  allocator.statusByPersonId.set(child.id, 'living_child_listed');
  allocator.listedUnderByPersonId.set(child.id, parentReg);
  allocator.generationByPersonId.set(child.id, generation);
  emittedIds.add(child.id);
  listedMembers.push({
    person: child,
    canonicalId: child.id,
    registerNumber: allocator.registerByPersonId.get(child.id) ?? null,
    listedUnderRegisterNumber: parentReg,
    sectionId,
    generation,
    statusAtPrint: 'living_child_listed',
  });
}

function attachSpousesForHead(params: {
  readonly head: Person;
  readonly headReg: string;
  readonly generation: number;
  readonly sectionId: string;
  readonly clusterId: string;
  readonly spouses: readonly Person[];
  readonly stopIds?: ReadonlySet<string> | undefined;
  readonly edition: BookEdition;
  readonly allocator: RegisterAllocator;
  readonly emittedIds: Set<string>;
  readonly entries: NgsqSequencedEntry[];
  readonly listedMembers: NgsqListedMemberRecord[];
  readonly priorLedger?: BookLedgerV2 | undefined;
  readonly continuationCategory?: NgsqSequencedEntry['continuationCategory'] | undefined;
  readonly defaultContinuationVol?: number | undefined;
  readonly preProgenitorSuperscript?: string | undefined;
  readonly skipLiving?: boolean | undefined;
}): Set<string> {
  const {
    head,
    headReg,
    generation,
    sectionId,
    clusterId,
    spouses,
    stopIds,
    edition,
    allocator,
    emittedIds,
    entries,
    listedMembers,
    priorLedger,
    continuationCategory,
    defaultContinuationVol,
    preProgenitorSuperscript,
    skipLiving,
  } = params;
  const inlineSpouseIds = new Set<string>();

  for (const sp of spouses) {
    if (stopIds?.has(sp.id)) continue;
    if (emittedIds.has(sp.id)) {
      allocator.markSpousePair(head.id, sp.id);
      continue;
    }

    const priorSp = priorLedger?.people[sp.id];
    if (continuationCategory && priorSp?.statusAtPrint === 'full_dossier') continue;

    // Cross-marriage guard: never duplicate a spouse who already holds a canonical register number from another line
    const existingReg = allocator.registerByPersonId.get(sp.id);
    const isThisHeadsSpouseSuffix =
      existingReg !== undefined &&
      existingReg.startsWith(headReg) &&
      /^[a-z]+$/.test(existingReg.slice(headReg.length));
    if (existingReg !== undefined && !isThisHeadsSpouseSuffix) {
      allocator.markSpousePair(head.id, sp.id);
      continue;
    }

    if (sp.is_living) {
      if (edition === 'private' && !skipLiving) {
        const spReg = allocator.allocateSpouseNumber(sp.id, head.id);
        allocator.markSpousePair(head.id, sp.id);
        allocator.statusByPersonId.set(sp.id, 'living_spouse_listed');
        allocator.generationByPersonId.set(sp.id, generation);
        emittedIds.add(sp.id);
        listedMembers.push({
          person: sp,
          canonicalId: sp.id,
          registerNumber: spReg,
          sectionId,
          generation,
          statusAtPrint: 'living_spouse_listed',
        });
      }
      continue;
    }

    const spReg = allocator.allocateSpouseNumber(sp.id, head.id);
    emittedIds.add(sp.id);
    inlineSpouseIds.add(sp.id);
    allocator.markSpousePair(head.id, sp.id);
    allocator.statusByPersonId.set(sp.id, 'full_dossier');
    allocator.generationByPersonId.set(sp.id, generation);

    const priorVol = priorSp?.appearances[0]?.volumeNumber ?? defaultContinuationVol;
    const spCit =
      continuationCategory && priorVol !== undefined && (priorSp || continuationCategory === 'completion')
        ? formatContinuationCitation(
            priorVol,
            priorSp?.registerNumber ?? priorSp?.listedUnderRegisterNumber ?? headReg
          )
        : undefined;
    const spErrata =
      continuationCategory === 'completion' && priorSp
        ? detectPrintedFactsErrata(priorSp.printedFacts, toPrintedFacts(sp), { ignoreLivingToDeceased: true })
        : [];

    entries.push({
      person: sp,
      canonicalId: sp.id,
      registerNumber: spReg,
      entryKind: 'full_dossier',
      statusAtPrint: 'full_dossier',
      generation,
      isInlinePartner: true,
      partnerOfPersonId: head.id,
      ...(spCit ? { continuationCitation: spCit } : {}),
      ...(continuationCategory ? { continuationCategory } : {}),
      ...(spErrata.length > 0 ? { errataNotes: spErrata.map((c) => c.summary) } : {}),
      ...(preProgenitorSuperscript ? { preProgenitorSuperscript } : {}),
      clusterId,
    });
  }

  return inlineSpouseIds;
}

interface SequenceTrackParams {
  readonly sectionId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly sectionKind: NgsqSectionKind;
  readonly trackPrefix: string;
  readonly roots: readonly Person[];
  readonly allowedIds?: ReadonlySet<string> | undefined;
  readonly stopIds?: ReadonlySet<string> | undefined;
  readonly includePreProgenitors?: boolean | undefined;
  readonly graph: NormalizedGraph;
  readonly edition: BookEdition;
  readonly allocator: RegisterAllocator;
  readonly emittedIds: Set<string>;
  readonly listedMembers: NgsqListedMemberRecord[];
  readonly preferredPartnerByPrimaryId?: ReadonlyMap<string, string> | undefined;
}

function sequenceForwardNgsqTrack(params: SequenceTrackParams): NgsqSequencedSection | null {
  const {
    sectionId,
    title,
    subtitle,
    sectionKind,
    trackPrefix,
    roots,
    allowedIds,
    stopIds,
    includePreProgenitors,
    graph,
    edition,
    allocator,
    emittedIds,
    listedMembers,
    preferredPartnerByPrimaryId,
  } = params;

  const normPrefix = normalizeTrackPrefix(trackPrefix);
  const entries: NgsqSequencedEntry[] = [];
  const queuedIds = new Set<string>();

  const isEligible = (p: Person): boolean =>
    !stopIds?.has(p.id) && (!allowedIds || allowedIds.has(p.id)) && !(edition === 'public' && p.is_living);

  if (includePreProgenitors && roots.length > 0) {
    const preLevels: Array<{ readonly person: Person; readonly stepsAbove: number }> = [];
    const seenPre = new Set<string>(roots.map((r) => r.id));
    let frontier: readonly Person[] = roots;
    let step = 1;
    while (frontier.length > 0) {
      const nextFrontier: Person[] = [];
      for (const node of frontier) {
        for (const par of getRelatives(graph.parentsOf, node.id)) {
          if (seenPre.has(par.id) || emittedIds.has(par.id) || !isEligible(par) || par.is_living) continue;
          seenPre.add(par.id);
          preLevels.push({ person: par, stepsAbove: step });
          nextFrontier.push(par);
        }
      }
      frontier = nextFrontier;
      step += 1;
    }

    for (const item of preLevels.toSorted(
      (a, b) => b.stepsAbove - a.stepsAbove || comparePeopleChronologically(a.person, b.person)
    )) {
      if (emittedIds.has(item.person.id)) continue;
      const spouses = getRelatives(graph.spousesOf, item.person.id);
      const { registerNumber, superscript } = allocator.allocatePreProgenitorNumber(
        item.person.id,
        normPrefix,
        item.stepsAbove
      );
      const clusterId = `cluster:${sectionId}:${item.person.id}`;
      emittedIds.add(item.person.id);
      allocator.statusByPersonId.set(item.person.id, 'full_dossier');
      allocator.generationByPersonId.set(item.person.id, -item.stepsAbove);
      entries.push({
        person: item.person,
        canonicalId: item.person.id,
        registerNumber,
        entryKind: 'full_dossier',
        statusAtPrint: 'full_dossier',
        generation: -item.stepsAbove,
        isInlinePartner: false,
        preProgenitorSuperscript: superscript,
        clusterId,
      });

      attachSpousesForHead({
        head: item.person,
        headReg: registerNumber,
        generation: -item.stepsAbove,
        sectionId,
        clusterId,
        spouses: spouses.filter(isEligible),
        stopIds,
        edition,
        allocator,
        emittedIds,
        entries,
        listedMembers,
        preProgenitorSuperscript: superscript,
        skipLiving: true,
      });
    }
  }

  let currentGeneration: Array<{ readonly person: Person; readonly generation: number }> = [];
  for (const root of roots) {
    if (!isEligible(root) || emittedIds.has(root.id) || queuedIds.has(root.id)) continue;
    if (!shouldCarryForwardInNgsq(root, graph, allocator)) continue;
    queuedIds.add(root.id);
    currentGeneration.push({ person: root, generation: 1 });
  }

  while (currentGeneration.length > 0) {
    const nextGeneration: Array<{ readonly person: Person; readonly generation: number }> = [];
    for (const node of currentGeneration) {
      const person = node.person;
      if (emittedIds.has(person.id)) continue;

      const regNum = allocator.allocateNumber(person.id, normPrefix);
      const entryKind: 'full_dossier' | 'living_minimal' = person.is_living
        ? 'living_minimal'
        : 'full_dossier';
      const clusterId = `cluster:${sectionId}:${person.id}`;

      emittedIds.add(person.id);
      allocator.statusByPersonId.set(person.id, entryKind);
      allocator.generationByPersonId.set(person.id, node.generation);
      entries.push({
        person,
        canonicalId: person.id,
        registerNumber: regNum,
        entryKind,
        statusAtPrint: entryKind,
        generation: node.generation,
        isInlinePartner: false,
        clusterId,
      });

      const preferredId = preferredPartnerByPrimaryId?.get(person.id);
      const rawSpouses = getRelatives(graph.spousesOf, person.id);
      const orderedSpouses = preferredId
        ? [
            ...rawSpouses.filter((s) => s.id === preferredId),
            ...rawSpouses.filter((s) => s.id !== preferredId),
          ]
        : rawSpouses;

      const inlineSpouseIds = attachSpousesForHead({
        head: person,
        headReg: regNum,
        generation: node.generation,
        sectionId,
        clusterId,
        spouses: orderedSpouses,
        stopIds,
        edition,
        allocator,
        emittedIds,
        entries,
        listedMembers,
      });

      const childMap = new Map<string, Person>();
      for (const ch of getRelatives(graph.childrenOf, person.id)) childMap.set(ch.id, ch);
      for (const spId of inlineSpouseIds) {
        for (const ch of getRelatives(graph.childrenOf, spId)) childMap.set(ch.id, ch);
      }

      for (const child of [...childMap.values()].toSorted((a, b) => comparePeopleStable(a, b))) {
        if (!isEligible(child) || emittedIds.has(child.id) || queuedIds.has(child.id)) continue;
        if (shouldCarryForwardInNgsq(child, graph, allocator)) {
          queuedIds.add(child.id);
          nextGeneration.push({ person: child, generation: node.generation + 1 });
        } else if (edition === 'private' && child.is_living) {
          recordListedChild({
            child,
            parentReg: regNum,
            sectionId,
            generation: node.generation + 1,
            allocator,
            emittedIds,
            listedMembers,
          });
        }
      }
    }
    currentGeneration = nextGeneration;
  }

  return entries.length > 0
    ? {
        id: sectionId,
        title: typographize(title),
        subtitle: typographize(subtitle),
        sectionKind,
        trackPrefix: normPrefix,
        entries,
      }
    : null;
}

function findOldestFoundersInSubset(
  subsetIds: ReadonlySet<string>,
  graph: NormalizedGraph,
  emittedIds: ReadonlySet<string>
): Person[] {
  const candidates: Person[] = [];
  for (const id of subsetIds) {
    if (emittedIds.has(id)) continue;
    const p = graph.personById.get(id);
    if (!p) continue;
    const hasParentInSubset = getRelatives(graph.parentsOf, id).some(
      (par) => subsetIds.has(par.id) && !emittedIds.has(par.id)
    );
    if (hasParentInSubset) continue;
    // A married-in spouse with no parents whose partner descends from someone inside this subset is never a root founder.
    const isMarriedIntoSubsetDescendant =
      getRelatives(graph.parentsOf, id).length === 0 &&
      getRelatives(graph.spousesOf, id).some(
        (sp) =>
          subsetIds.has(sp.id) &&
          !emittedIds.has(sp.id) &&
          getRelatives(graph.parentsOf, sp.id).some((par) => subsetIds.has(par.id) && !emittedIds.has(par.id))
      );
    if (!isMarriedIntoSubsetDescendant) candidates.push(p);
  }

  const sorted = candidates.toSorted((a, b) => {
    const aHasParent = getRelatives(graph.parentsOf, a.id).length > 0 ? 1 : 0;
    const bHasParent = getRelatives(graph.parentsOf, b.id).length > 0 ? 1 : 0;
    if (aHasParent !== bHasParent) return bHasParent - aHasParent;
    const da = collectGraphReach([a.id], graph.childrenOf, true).size;
    const db = collectGraphReach([b.id], graph.childrenOf, true).size;
    return birthYearOrMax(a) - birthYearOrMax(b) || db - da || a.id.localeCompare(b.id);
  });

  const roots: Person[] = [];
  const coveredAsSpouse = new Set<string>();
  for (const cand of sorted) {
    if (coveredAsSpouse.has(cand.id)) continue;
    roots.push(cand);
    for (const sp of getRelatives(graph.spousesOf, cand.id)) {
      if (subsetIds.has(sp.id)) coveredAsSpouse.add(sp.id);
    }
  }
  return roots;
}

function nextAutoAlliedPrefix(usedPrefixes: Set<string>): string {
  for (let i = 0; i < 26; i += 1) {
    const ch = String.fromCharCode(65 + i);
    if (ch === 'U') continue;
    const pref = `${ch}-`;
    if (!usedPrefixes.has(pref)) {
      usedPrefixes.add(pref);
      return pref;
    }
  }
  let idx = 1;
  while (usedPrefixes.has(`L${idx}-`)) idx += 1;
  const pref = `L${idx}-`;
  usedPrefixes.add(pref);
  return pref;
}

function matchesTrackConfig(
  person: Person,
  track: BookAlliedTrackConfig,
  trackRootDescendants?: ReadonlySet<string>
): boolean {
  if (trackRootDescendants?.has(person.id)) return true;
  if (track.branchId && (person.branch ?? '').toLowerCase() === track.branchId.toLowerCase()) return true;
  const pGroup = (person.lineage_group ?? '').toLowerCase();
  return track.lineageGroups.some((g) => g.toLowerCase() === pGroup);
}

function resolveProgenitorRoot(
  graph: NormalizedGraph,
  siteConfig: KinloomSiteConfig,
  rootPersonId?: string
): Person | null {
  const explicitId = siteConfig.book?.anchor?.primaryPersonId ?? rootPersonId ?? siteConfig.focalPersonId;
  const explicit = explicitId ? graph.personById.get(explicitId) : undefined;
  if (explicit) return explicit;

  const deceased = graph.people.filter((p) => !p.is_living);
  const pool = deceased.length > 0 ? deceased : graph.people;
  if (pool.length === 0) return null;

  const rootless = pool.filter((p) => getRelatives(graph.parentsOf, p.id).length === 0);
  const candidates = rootless.length > 0 ? rootless : pool;
  const familySurname = siteConfig.site.familyName.trim().toLowerCase();
  const defBranch = (siteConfig.defaultBranchId ?? '').trim().toLowerCase();

  return (
    candidates
      .map((p) => ({
        p,
        descCount: collectGraphReach([p.id], graph.childrenOf, true).size,
        surnameHit: familySurname && p.surname.toLowerCase() === familySurname ? 1 : 0,
        branchHit:
          defBranch &&
          ((p.branch ?? '').toLowerCase() === defBranch || p.lineage_group.toLowerCase() === defBranch)
            ? 1
            : 0,
        birthYear: birthYearOrMax(p),
      }))
      .toSorted(
        (a, b) =>
          b.descCount - a.descCount ||
          b.branchHit - a.branchHit ||
          b.surnameHit - a.surnameHit ||
          a.birthYear - b.birthYear ||
          a.p.id.localeCompare(b.p.id)
      )[0]?.p ?? null
  );
}

function resolveHourglassAnchor(
  graph: NormalizedGraph,
  siteConfig: KinloomSiteConfig,
  rootPersonId?: string
): { readonly primary: Person; readonly partner?: Person | undefined } | null {
  const bookAnchor = siteConfig.book?.anchor;
  const explicitPrimary = bookAnchor?.primaryPersonId
    ? graph.personById.get(bookAnchor.primaryPersonId)
    : undefined;
  if (explicitPrimary) {
    const partner =
      (bookAnchor?.partnerPersonId ? graph.personById.get(bookAnchor.partnerPersonId) : undefined) ??
      getRelatives(graph.spousesOf, explicitPrimary.id)[0];
    return { primary: explicitPrimary, partner };
  }
  const deceased = graph.people.filter((p) => !p.is_living);
  const resolved = resolveFocalAnchorCouple({
    deceasedPeople: deceased.length > 0 ? deceased : graph.people,
    parentsOf: graph.parentsOf,
    childrenOf: graph.childrenOf,
    spousesOf: graph.spousesOf,
    siteConfig,
    rootPersonId,
  });
  if (!resolved) return null;
  return {
    primary: resolved.primary,
    partner: resolved.spouse ?? getRelatives(graph.spousesOf, resolved.primary.id)[0],
  };
}

function sequenceContinuationVolume(params: {
  readonly graph: NormalizedGraph;
  readonly priorLedger: BookLedgerV2;
  readonly edition: BookEdition;
  readonly editionYear: number;
  readonly strategy: NgsqStrategy;
  readonly focalAnchor: { readonly primaryId: string; readonly partnerId?: string | undefined } | null;
  readonly allocator: RegisterAllocator;
  readonly aliases: Readonly<Record<string, string>>;
}): NgsqSequencingResult {
  const { graph, priorLedger, edition, editionYear, strategy, focalAnchor, allocator, aliases } = params;
  const maxFrozenVol = priorLedger.frozenVolumes.reduce((m, v) => Math.max(m, v.volumeNumber), 0);
  const continuationFromYear = priorLedger.frozenVolumes.reduce((m, v) => Math.max(m, v.editionYear), 0);
  const nextVolumeNumberStart = maxFrozenVol + 1;

  const emittedIds = new Set<string>();
  const listedMembers: NgsqListedMemberRecord[] = [];
  const sections: NgsqSequencedSection[] = [];

  const resolveParentFrozenRef = (
    personId: string
  ): { readonly reg: string; readonly vol: number } | null => {
    for (const par of getRelatives(graph.parentsOf, personId)) {
      const priorPar = priorLedger.people[par.id];
      if (priorPar?.registerNumber) {
        return { reg: priorPar.registerNumber, vol: firstAppearanceOf(priorPar).volumeNumber };
      }
    }
    return null;
  };

  // 1. Section 1: Biographical Completions (previously living -> now deceased, including childless & surviving spouses)
  const completionEntries: NgsqSequencedEntry[] = [];
  const completionCandidates = graph.people
    .filter((p) => {
      if (p.is_living) return false;
      const prior = priorLedger.people[p.id];
      return prior !== undefined && prior.statusAtPrint !== 'full_dossier';
    })
    .toSorted((a, b) => {
      const pa = priorLedger.people[a.id] as BookLedgerPersonEntry;
      const pb = priorLedger.people[b.id] as BookLedgerPersonEntry;
      const aSp = pa.statusAtPrint === 'living_spouse_listed' ? 1 : 0;
      const bSp = pb.statusAtPrint === 'living_spouse_listed' ? 1 : 0;
      if (aSp !== bSp) return aSp - bSp;
      return (
        NUMERIC_COLLATOR.compare(pa.registerNumber ?? 'zzzz', pb.registerNumber ?? 'zzzz') ||
        a.id.localeCompare(b.id)
      );
    });

  for (const person of completionCandidates) {
    if (emittedIds.has(person.id)) continue;
    const prior = priorLedger.people[person.id] as BookLedgerPersonEntry;
    const firstApp = firstAppearanceOf(prior);
    const citTarget = (prior.registerNumber ?? prior.listedUnderRegisterNumber) as string;
    const regNum = prior.registerNumber ?? allocator.allocateNumber(person.id, '');
    const gen = lastAppearanceOf(prior).generation;
    const errataChanges = detectPrintedFactsErrata(prior.printedFacts, toPrintedFacts(person), {
      ignoreLivingToDeceased: true,
    });
    const clusterId = `cluster:continuation-completions:${person.id}`;

    emittedIds.add(person.id);
    allocator.statusByPersonId.set(person.id, 'full_dossier');
    allocator.generationByPersonId.set(person.id, gen);
    completionEntries.push({
      person,
      canonicalId: person.id,
      registerNumber: regNum,
      entryKind: 'full_dossier',
      statusAtPrint: 'full_dossier',
      generation: gen,
      isInlinePartner: false,
      continuationCitation: formatContinuationCitation(firstApp.volumeNumber, citTarget),
      continuationCategory: 'completion',
      ...(errataChanges.length > 0 ? { errataNotes: errataChanges.map((c) => c.summary) } : {}),
      clusterId,
    });

    attachSpousesForHead({
      head: person,
      headReg: regNum,
      generation: gen,
      sectionId: `continuation-${editionYear}-completions`,
      clusterId,
      spouses: getRelatives(graph.spousesOf, person.id),
      edition,
      allocator,
      emittedIds,
      entries: completionEntries,
      listedMembers,
      priorLedger,
      continuationCategory: 'completion',
      defaultContinuationVol: firstApp.volumeNumber,
      skipLiving: true,
    });
  }

  if (completionEntries.length > 0) {
    sections.push({
      id: `continuation-${editionYear}-completions`,
      title: 'Biographical Completions',
      subtitle: `Full biographical dossiers for family members previously recorded as living in the ${continuationFromYear} edition`,
      sectionKind: 'continuation_completions',
      trackPrefix: '',
      entries: completionEntries,
    });
  }

  // 2. Section 2: Carry-Forward Households (Tier 2 private ONLY)
  const carryForwardEntries: NgsqSequencedEntry[] = [];
  if (edition === 'private') {
    const carryCandidates = graph.people.filter((p) => {
      if (!p.is_living || emittedIds.has(p.id)) return false;
      const prior = priorLedger.people[p.id];
      if (!prior) return false;
      if (prior.statusAtPrint === 'living_child_listed') {
        return (
          getRelatives(graph.spousesOf, p.id).length > 0 || getRelatives(graph.childrenOf, p.id).length > 0
        );
      }
      if (prior.statusAtPrint === 'living_minimal') {
        const hasNewChild = getRelatives(graph.childrenOf, p.id).some((c) => !priorLedger.people[c.id]);
        const hasNewSpouse = getRelatives(graph.spousesOf, p.id).some(
          (s) => !priorLedger.people[s.id] && !emittedIds.has(s.id)
        );
        return hasNewChild || hasNewSpouse;
      }
      return false;
    });

    for (const person of carryCandidates) {
      const prior = priorLedger.people[person.id] as BookLedgerPersonEntry;
      const firstApp = firstAppearanceOf(prior);
      const citTarget = (prior.registerNumber ??
        prior.listedUnderRegisterNumber ??
        resolveParentFrozenRef(person.id)?.reg) as string;
      const regNum = prior.registerNumber ?? allocator.allocateNumber(person.id, '');
      const gen = lastAppearanceOf(prior).generation;
      const clusterId = `cluster:continuation-carry:${person.id}`;

      emittedIds.add(person.id);
      allocator.statusByPersonId.set(person.id, 'living_minimal');
      allocator.generationByPersonId.set(person.id, gen);
      carryForwardEntries.push({
        person,
        canonicalId: person.id,
        registerNumber: regNum,
        entryKind: 'living_minimal',
        statusAtPrint: 'living_minimal',
        generation: gen,
        isInlinePartner: false,
        continuationCitation: formatContinuationCitation(firstApp.volumeNumber, citTarget),
        continuationCategory: 'carry_forward',
        clusterId,
      });

      attachSpousesForHead({
        head: person,
        headReg: regNum,
        generation: gen,
        sectionId: `continuation-${editionYear}-carry-forward`,
        clusterId,
        spouses: getRelatives(graph.spousesOf, person.id),
        edition,
        allocator,
        emittedIds,
        entries: carryForwardEntries,
        listedMembers,
        priorLedger,
        continuationCategory: 'carry_forward',
        defaultContinuationVol: firstApp.volumeNumber,
      });
    }
  }

  if (carryForwardEntries.length > 0) {
    sections.push({
      id: `continuation-${editionYear}-carry-forward`,
      title: 'Carry-Forward Households',
      subtitle: `Expanded and newly established family households continued from the ${continuationFromYear} edition`,
      sectionKind: 'continuation_carry_forward',
      trackPrefix: '',
      entries: carryForwardEntries,
    });
  }

  // 3. Section 3: New Generations & Newly Documented Records
  const newGenEntries: NgsqSequencedEntry[] = [];
  const newGenSectionId = `continuation-${editionYear}-new-generations`;
  const newPeople = graph.people.filter((p) => !priorLedger.people[p.id] && !emittedIds.has(p.id));
  const newPeopleIds = new Set(newPeople.map((p) => p.id));

  // 3a. Newly discovered pre-progenitors above any frozen gen-1 root
  const frozenGen1Roots = Object.entries(priorLedger.people).flatMap(([id, e]) =>
    e.registerNumber !== null && firstAppearanceOf(e).generation === 1 ? [{ id, reg: e.registerNumber }] : []
  );
  const preQueue: Array<{
    readonly person: Person;
    readonly trackPrefix: string;
    readonly stepsAbove: number;
  }> = [];
  const seenPreIds = new Set<string>();
  for (const rootInfo of frozenGen1Roots) {
    const dashIdx = rootInfo.reg.indexOf('-');
    const prefix = dashIdx >= 0 ? rootInfo.reg.slice(0, dashIdx + 1) : '';
    let frontier = [rootInfo.id];
    let step = 1;
    while (frontier.length > 0) {
      const nextFrontier: string[] = [];
      for (const childId of frontier) {
        for (const par of getRelatives(graph.parentsOf, childId)) {
          if (!newPeopleIds.has(par.id) || seenPreIds.has(par.id) || par.is_living) continue;
          seenPreIds.add(par.id);
          preQueue.push({ person: par, trackPrefix: prefix, stepsAbove: step });
          nextFrontier.push(par.id);
        }
      }
      frontier = nextFrontier;
      step += 1;
    }
  }
  for (const item of preQueue.toSorted((a, b) => b.stepsAbove - a.stepsAbove)) {
    const { registerNumber, superscript } = allocator.allocatePreProgenitorNumber(
      item.person.id,
      item.trackPrefix,
      item.stepsAbove
    );
    emittedIds.add(item.person.id);
    allocator.statusByPersonId.set(item.person.id, 'full_dossier');
    allocator.generationByPersonId.set(item.person.id, -item.stepsAbove);
    newGenEntries.push({
      person: item.person,
      canonicalId: item.person.id,
      registerNumber,
      entryKind: 'full_dossier',
      statusAtPrint: 'full_dossier',
      generation: -item.stepsAbove,
      isInlinePartner: false,
      continuationCategory: 'new_generation',
      preProgenitorSuperscript: superscript,
      clusterId: `cluster:continuation-new:${item.person.id}`,
    });
  }

  // 3b. Newly discovered spouses of already-frozen people (freezing prior a/b/c letters via highestSpouseSuffix)
  for (const person of newPeople) {
    if (emittedIds.has(person.id) || getRelatives(graph.parentsOf, person.id).length > 0) continue;
    const frozenSpouse = getRelatives(graph.spousesOf, person.id).find(
      (sp) => Boolean(priorLedger.people[sp.id]?.registerNumber) && !newPeopleIds.has(sp.id)
    );
    if (!frozenSpouse) continue;
    const priorSp = priorLedger.people[frozenSpouse.id] as BookLedgerPersonEntry;
    const priorReg = priorSp.registerNumber as string;
    const firstApp = firstAppearanceOf(priorSp);
    const gen = lastAppearanceOf(priorSp).generation;

    attachSpousesForHead({
      head: frozenSpouse,
      headReg: priorReg,
      generation: gen,
      sectionId: newGenSectionId,
      clusterId: `cluster:continuation-new:${person.id}`,
      spouses: [person],
      edition,
      allocator,
      emittedIds,
      entries: newGenEntries,
      listedMembers,
      priorLedger,
      continuationCategory: 'completion',
      defaultContinuationVol: firstApp.volumeNumber,
    });
  }

  // 3c. Newly discovered omitted siblings of already-frozen full_dossier parents (45.1, never colliding with a/b/c)
  for (const person of newPeople) {
    if (emittedIds.has(person.id) || person.is_living) continue;
    const frozenParent = getRelatives(graph.parentsOf, person.id).find((par) => {
      const priorPar = priorLedger.people[par.id];
      return priorPar?.statusAtPrint === 'full_dossier' && priorPar.registerNumber !== null;
    });
    if (!frozenParent) continue;
    const priorPar = priorLedger.people[frozenParent.id] as BookLedgerPersonEntry;
    const frozenSibs = getRelatives(graph.childrenOf, frozenParent.id).filter(
      (sib) => sib.id !== person.id && Boolean(priorLedger.people[sib.id]?.registerNumber)
    );
    if (frozenSibs.length === 0) continue;

    const personBirth = birthYearOrMax(person);
    const sortedSibs = frozenSibs.toSorted(
      (a, b) => birthYearOrMax(a) - birthYearOrMax(b) || a.id.localeCompare(b.id)
    );
    const precedingSib = ([...sortedSibs].reverse().find((sib) => birthYearOrMax(sib) <= personBirth) ??
      sortedSibs[0]) as Person;
    const baseReg = priorLedger.people[precedingSib.id]?.registerNumber as string;
    const regNum = allocator.allocateOmittedSiblingNumber(person.id, baseReg);
    const firstApp = firstAppearanceOf(priorPar);
    const parentGen = lastAppearanceOf(priorPar).generation;

    emittedIds.add(person.id);
    allocator.statusByPersonId.set(person.id, 'full_dossier');
    allocator.generationByPersonId.set(person.id, parentGen + 1);
    newGenEntries.push({
      person,
      canonicalId: person.id,
      registerNumber: regNum,
      entryKind: 'full_dossier',
      statusAtPrint: 'full_dossier',
      generation: parentGen + 1,
      isInlinePartner: false,
      continuationCitation: formatContinuationCitation(
        firstApp.volumeNumber,
        priorPar.registerNumber as string
      ),
      continuationCategory: 'new_generation',
      clusterId: `cluster:continuation-new:${person.id}`,
    });
  }

  // 3d. New Generations (forward NGSQ BFS from remaining new descendants, starting at sequences[""])
  const remainingNew = newPeople.filter((p) => !emittedIds.has(p.id));
  const remainingNewIds = new Set(remainingNew.map((p) => p.id));
  const newRoots = findOldestFoundersInSubset(remainingNewIds, graph, emittedIds);
  const queuedNew = new Set<string>();
  let wave: Array<{
    readonly person: Person;
    readonly generation: number;
    readonly parentCit?: string | undefined;
  }> = [];

  for (const root of newRoots) {
    const parentRef = resolveParentFrozenRef(root.id);
    const parentGen =
      getRelatives(graph.parentsOf, root.id)
        .map((par) => allocator.generationByPersonId.get(par.id))
        .find((g): g is number => g !== undefined) ?? 0;

    if (shouldCarryForwardInNgsq(root, graph, allocator)) {
      queuedNew.add(root.id);
      wave.push({
        person: root,
        generation: parentGen + 1,
        parentCit: parentRef ? formatContinuationCitation(parentRef.vol, parentRef.reg) : undefined,
      });
    } else if (edition === 'private' && root.is_living) {
      const parentReg =
        parentRef?.reg ??
        getRelatives(graph.parentsOf, root.id)
          .map((par) => allocator.registerByPersonId.get(par.id))
          .find((r): r is string => r !== undefined);
      if (parentReg) {
        recordListedChild({
          child: root,
          parentReg,
          sectionId: newGenSectionId,
          generation: parentGen + 1,
          allocator,
          emittedIds,
          listedMembers,
        });
      }
    }
  }

  while (wave.length > 0) {
    const nextWave: typeof wave = [];
    for (const item of wave) {
      const person = item.person;
      if (emittedIds.has(person.id)) continue;
      const prefix = getRelatives(graph.parentsOf, person.id).length > 0 ? '' : 'U-';
      const regNum = allocator.allocateNumber(person.id, prefix);
      const entryKind: 'full_dossier' | 'living_minimal' = person.is_living
        ? 'living_minimal'
        : 'full_dossier';
      const clusterId = `cluster:continuation-new:${person.id}`;

      emittedIds.add(person.id);
      allocator.statusByPersonId.set(person.id, entryKind);
      allocator.generationByPersonId.set(person.id, item.generation);
      newGenEntries.push({
        person,
        canonicalId: person.id,
        registerNumber: regNum,
        entryKind,
        statusAtPrint: entryKind,
        generation: item.generation,
        isInlinePartner: false,
        continuationCitation: item.parentCit,
        continuationCategory: 'new_generation',
        clusterId,
      });

      attachSpousesForHead({
        head: person,
        headReg: regNum,
        generation: item.generation,
        sectionId: newGenSectionId,
        clusterId,
        spouses: getRelatives(graph.spousesOf, person.id),
        edition,
        allocator,
        emittedIds,
        entries: newGenEntries,
        listedMembers,
        priorLedger,
        continuationCategory: 'new_generation',
      });

      for (const ch of getRelatives(graph.childrenOf, person.id)) {
        if (!remainingNewIds.has(ch.id) || emittedIds.has(ch.id) || queuedNew.has(ch.id)) continue;
        if (shouldCarryForwardInNgsq(ch, graph, allocator)) {
          queuedNew.add(ch.id);
          nextWave.push({ person: ch, generation: item.generation + 1 });
        } else if (edition === 'private' && ch.is_living) {
          recordListedChild({
            child: ch,
            parentReg: regNum,
            sectionId: newGenSectionId,
            generation: item.generation + 1,
            allocator,
            emittedIds,
            listedMembers,
          });
        }
      }
    }
    wave = nextWave;
  }

  if (newGenEntries.length > 0) {
    sections.push({
      id: newGenSectionId,
      title: 'New Generations & Newly Documented Records',
      subtitle: `Descendants and newly documented records appended seamlessly after the ${continuationFromYear} sequence`,
      sectionKind: 'continuation_new_generations',
      trackPrefix: '',
      entries: newGenEntries,
    });
  }

  // 4. Section 4: Additions & Corrections
  const errataEntries: BookIrErratumEntry[] = [];
  for (const [personId, priorEntry] of Object.entries(priorLedger.people)) {
    const currentPerson = graph.personById.get(personId);
    if (!currentPerson) continue;
    const isCompletedInSec1 = completionEntries.some((e) => e.canonicalId === personId);
    const changes = detectPrintedFactsErrata(priorEntry.printedFacts, toPrintedFacts(currentPerson), {
      ignoreLivingToDeceased: isCompletedInSec1 || currentPerson.is_living,
    });
    if (changes.length === 0) continue;
    const firstApp = firstAppearanceOf(priorEntry);
    errataEntries.push({
      personId,
      displayName: cleanPersonDisplayName(currentPerson.full_name),
      registerNumber: (priorEntry.registerNumber ?? priorEntry.listedUnderRegisterNumber) as string,
      priorVolumeNumber: firstApp.volumeNumber,
      priorEditionYear: firstApp.editionYear,
      changes: changes.map((c) => c.summary),
    });
  }

  if (errataEntries.length > 0) {
    sections.push({
      id: `continuation-${editionYear}-errata`,
      title: 'Additions & Corrections',
      subtitle: `Documented fact updates to entries printed in the ${continuationFromYear} edition`,
      sectionKind: 'continuation_errata',
      trackPrefix: '',
      entries: [],
      errataEntries,
    });
  }

  return {
    strategy,
    edition,
    editionYear,
    isContinuation: true,
    continuationFromYear,
    nextVolumeNumberStart,
    focalAnchor,
    sections,
    listedMembers,
    registerByPersonId: allocator.registerByPersonId,
    statusByPersonId: allocator.statusByPersonId,
    listedUnderByPersonId: allocator.listedUnderByPersonId,
    generationByPersonId: allocator.generationByPersonId,
    spousePairs: allocator.spousePairs,
    highestSpouseSuffixByPersonId: allocator.highestSpouseSuffixByPersonId,
    sequences: allocator.toSequencesRecord(),
    aliases,
    priorLedger,
    renumberedCount: allocator.renumberedCount,
  };
}

/**
 * Pure-function NGSQ Modified Register sequencer supporting `progenitor`, `hourglass`, and
 * 60-year Continuation Mode with zero renumbering of frozen ledger entries.
 */
export function sequenceNgsqBook(input: NgsqSequencingInput): NgsqSequencingResult {
  if (input.priorLedger) {
    assertLedgerEditionMatches(input.priorLedger, input.edition);
  }

  const aliases: Record<string, string> = {
    ...(input.priorLedger?.aliases ?? {}),
    ...(input.aliases ?? {}),
  };
  const graph = buildNormalizedGraph(
    input.people,
    input.kinship,
    input.events ?? [],
    aliases,
    input.edition,
    input.sortYears
  );
  const allocator = new RegisterAllocator(input.priorLedger);
  const isContinuation = Boolean(
    input.priorLedger && input.priorLedger.frozenVolumes.length > 0 && (input.continuationMode ?? true)
  );

  const resolvedHourglassAnchor = resolveHourglassAnchor(graph, input.siteConfig, input.rootPersonId);
  const resolvedProgenitorRoot = resolveProgenitorRoot(graph, input.siteConfig, input.rootPersonId);
  const focalAnchor =
    input.strategy === 'hourglass' && resolvedHourglassAnchor
      ? {
          primaryId: resolvedHourglassAnchor.primary.id,
          ...(resolvedHourglassAnchor.partner ? { partnerId: resolvedHourglassAnchor.partner.id } : {}),
        }
      : resolvedProgenitorRoot
        ? {
            primaryId: resolvedProgenitorRoot.id,
            ...(getRelatives(graph.spousesOf, resolvedProgenitorRoot.id)[0]
              ? { partnerId: getRelatives(graph.spousesOf, resolvedProgenitorRoot.id)[0]?.id }
              : {}),
          }
        : null;

  if (isContinuation && input.priorLedger) {
    return sequenceContinuationVolume({
      graph,
      priorLedger: input.priorLedger,
      edition: input.edition,
      editionYear: input.editionYear,
      strategy: input.strategy,
      focalAnchor,
      allocator,
      aliases,
    });
  }

  const emittedIds = new Set<string>();
  const listedMembers: NgsqListedMemberRecord[] = [];
  const sections: NgsqSequencedSection[] = [];
  const usedPrefixes = new Set<string>(['', 'U-']);
  const alliedCfg = input.siteConfig.book?.alliedLines;

  if (input.strategy === 'progenitor') {
    if (resolvedProgenitorRoot) {
      const mainDesc = collectGraphReach([resolvedProgenitorRoot.id], graph.childrenOf, true);
      const mainPre = collectGraphReach([resolvedProgenitorRoot.id], graph.parentsOf, false);
      const mainAllowed = new Set<string>([...mainDesc, ...mainPre]);
      for (const id of [...mainDesc, ...mainPre]) {
        for (const sp of getRelatives(graph.spousesOf, id)) mainAllowed.add(sp.id);
      }
      const preferredPartner = new Map<string, string>();
      if (input.siteConfig.book?.anchor?.partnerPersonId) {
        preferredPartner.set(resolvedProgenitorRoot.id, input.siteConfig.book.anchor.partnerPersonId);
      }
      const mainSection = sequenceForwardNgsqTrack({
        sectionId: 'progenitor-descendants',
        title: `${input.siteConfig.site.familyName || 'Family'} Descendant Register`,
        subtitle: `Forward NGSQ Modified Register from progenitor ${cleanPersonDisplayName(resolvedProgenitorRoot.full_name)}`,
        sectionKind: 'descendant',
        trackPrefix: '',
        roots: [resolvedProgenitorRoot],
        allowedIds: mainAllowed,
        includePreProgenitors: true,
        graph,
        edition: input.edition,
        allocator,
        emittedIds,
        listedMembers,
        preferredPartnerByPrimaryId: preferredPartner,
      });
      if (mainSection) sections.push(mainSection);
    }

    if (alliedCfg?.mode === 'explicit' && alliedCfg.tracks.length > 0) {
      for (const track of alliedCfg.tracks) {
        const pref = normalizeTrackPrefix(track.prefix);
        usedPrefixes.add(pref);
        const rootDesc = track.rootPersonId
          ? collectGraphReach([track.rootPersonId], graph.childrenOf, true)
          : undefined;
        const trackIds = new Set(
          graph.people
            .filter((p) => !emittedIds.has(p.id) && matchesTrackConfig(p, track, rootDesc))
            .map((p) => p.id)
        );
        const explicitRoot = track.rootPersonId ? graph.personById.get(track.rootPersonId) : undefined;
        const roots =
          explicitRoot && !emittedIds.has(explicitRoot.id)
            ? [explicitRoot]
            : findOldestFoundersInSubset(trackIds, graph, emittedIds);
        const sec = sequenceForwardNgsqTrack({
          sectionId: track.id,
          title: track.label,
          subtitle: track.subtitle ?? 'Allied ancestral line in forward NGSQ Modified Register order',
          sectionKind: 'ancestral',
          trackPrefix: pref,
          roots,
          allowedIds: trackIds,
          graph,
          edition: input.edition,
          allocator,
          emittedIds,
          listedMembers,
        });
        if (sec) sections.push(sec);
      }
    } else {
      const seenAllied = new Set<string>();
      for (const emittedId of [...emittedIds]) {
        const parents = getRelatives(graph.parentsOf, emittedId).filter(
          (par) => !emittedIds.has(par.id) && !seenAllied.has(par.id)
        );
        if (parents.length === 0) continue;
        const componentIds = new Set<string>();
        for (const aid of collectGraphReach([emittedId], graph.parentsOf, false)) {
          if (emittedIds.has(aid) || seenAllied.has(aid)) continue;
          for (const d of collectGraphReach([aid], graph.childrenOf, true)) {
            if (!emittedIds.has(d) && !seenAllied.has(d)) componentIds.add(d);
          }
        }
        if (componentIds.size === 0) continue;
        for (const cid of componentIds) seenAllied.add(cid);
        const owner = graph.personById.get(emittedId);
        const surname = owner?.surname.trim() || parents[0]?.surname.trim() || 'Allied';
        const pref = nextAutoAlliedPrefix(usedPrefixes);
        const sec = sequenceForwardNgsqTrack({
          sectionId: `allied-${pref.replace('-', '').toLowerCase()}-${surname.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          title: `${surname} Allied Ancestral Line`,
          subtitle: 'Maternal and allied ancestral lineage in forward NGSQ Modified Register order',
          sectionKind: 'ancestral',
          trackPrefix: pref,
          roots: findOldestFoundersInSubset(componentIds, graph, emittedIds),
          allowedIds: componentIds,
          graph,
          edition: input.edition,
          allocator,
          emittedIds,
          listedMembers,
        });
        if (sec) sections.push(sec);
      }
    }
  } else {
    const anchorPrimary = resolvedHourglassAnchor?.primary;
    const anchorPartner = resolvedHourglassAnchor?.partner;
    const anchorStartIds = [anchorPrimary?.id, anchorPartner?.id].filter((x): x is string => Boolean(x));
    const descIds = collectGraphReach(anchorStartIds, graph.childrenOf, true);
    const stopForAncestral = new Set<string>(descIds);
    for (const dId of descIds) {
      for (const sp of getRelatives(graph.spousesOf, dId)) stopForAncestral.add(sp.id);
    }

    const explicitTracks = alliedCfg?.tracks ?? [];
    if (explicitTracks.length > 0) {
      for (const track of explicitTracks) {
        const pref = normalizeTrackPrefix(track.prefix);
        usedPrefixes.add(pref);
        const rootDesc = track.rootPersonId
          ? collectGraphReach([track.rootPersonId], graph.childrenOf, true)
          : undefined;
        const matchedIds = new Set<string>();
        for (const p of graph.people) {
          if (
            !stopForAncestral.has(p.id) &&
            !emittedIds.has(p.id) &&
            matchesTrackConfig(p, track, rootDesc)
          ) {
            matchedIds.add(p.id);
          }
        }
        for (const id of [...matchedIds]) {
          for (const sp of getRelatives(graph.spousesOf, id)) {
            if (!stopForAncestral.has(sp.id) && !emittedIds.has(sp.id)) matchedIds.add(sp.id);
          }
        }
        const explicitRoot = track.rootPersonId ? graph.personById.get(track.rootPersonId) : undefined;
        const roots =
          explicitRoot && !stopForAncestral.has(explicitRoot.id) && !emittedIds.has(explicitRoot.id)
            ? [explicitRoot]
            : findOldestFoundersInSubset(matchedIds, graph, emittedIds);
        const sec = sequenceForwardNgsqTrack({
          sectionId: track.id,
          title: track.label,
          subtitle: track.subtitle ?? 'Ancestral branch converging on the focal couple',
          sectionKind: 'ancestral',
          trackPrefix: pref,
          roots,
          allowedIds: matchedIds,
          stopIds: stopForAncestral,
          graph,
          edition: input.edition,
          allocator,
          emittedIds,
          listedMembers,
        });
        if (sec) sections.push(sec);
      }
    } else if (anchorPrimary) {
      const seedParents = [
        ...getRelatives(graph.parentsOf, anchorPrimary.id),
        ...(anchorPartner ? getRelatives(graph.parentsOf, anchorPartner.id) : EMPTY_PEOPLE),
      ];
      const seenSecIds = new Set<string>();
      for (const par of seedParents) {
        const branchIds = new Set<string>();
        for (const aid of collectGraphReach([par.id], graph.parentsOf, true)) {
          if (stopForAncestral.has(aid) || emittedIds.has(aid)) continue;
          for (const d of collectGraphReach([aid], graph.childrenOf, true)) {
            if (!stopForAncestral.has(d) && !emittedIds.has(d)) branchIds.add(d);
          }
          for (const sp of getRelatives(graph.spousesOf, aid)) {
            if (!stopForAncestral.has(sp.id) && !emittedIds.has(sp.id)) branchIds.add(sp.id);
          }
        }
        if (branchIds.size === 0) continue;
        const pref = nextAutoAlliedPrefix(usedPrefixes);
        const baseId = `ancestral-${par.surname.toLowerCase().replace(/[^a-z0-9]+/g, '-') || par.id}`;
        const secId = seenSecIds.has(baseId) ? `${baseId}-${pref.replace('-', '').toLowerCase()}` : baseId;
        seenSecIds.add(secId);
        const sec = sequenceForwardNgsqTrack({
          sectionId: secId,
          title: `${par.surname || cleanPersonDisplayName(par.full_name)} Ancestral Line`,
          subtitle: 'Ancestral branch in forward NGSQ Modified Register order converging on the focal couple',
          sectionKind: 'ancestral',
          trackPrefix: pref,
          roots: findOldestFoundersInSubset(branchIds, graph, emittedIds),
          allowedIds: branchIds,
          stopIds: stopForAncestral,
          graph,
          edition: input.edition,
          allocator,
          emittedIds,
          listedMembers,
        });
        if (sec) sections.push(sec);
      }
    }

    if (anchorPrimary) {
      const descAllowed = new Set<string>(descIds);
      for (const id of descIds) {
        for (const sp of getRelatives(graph.spousesOf, id)) descAllowed.add(sp.id);
      }
      const preferredPartner = new Map<string, string>();
      if (anchorPartner) preferredPartner.set(anchorPrimary.id, anchorPartner.id);
      const coupleLabel = anchorPartner
        ? `${cleanPersonDisplayName(anchorPrimary.full_name)} & ${cleanPersonDisplayName(anchorPartner.full_name)}`
        : cleanPersonDisplayName(anchorPrimary.full_name);

      const descSec = sequenceForwardNgsqTrack({
        sectionId: 'descendant-series',
        title: 'Descendant Series',
        subtitle: `Forward NGSQ Modified Register beginning with ${coupleLabel}`,
        sectionKind: 'descendant',
        trackPrefix: '',
        roots: [anchorPrimary],
        allowedIds: descAllowed,
        graph,
        edition: input.edition,
        allocator,
        emittedIds,
        listedMembers,
        preferredPartnerByPrimaryId: preferredPartner,
      });
      if (descSec) sections.push(descSec);
    }
  }

  // Unplaced Records Appendix (#U-1)
  const remaining = graph.people.filter(
    (p) => !emittedIds.has(p.id) && shouldCarryForwardInNgsq(p, graph, allocator)
  );
  if (remaining.length > 0) {
    const remainingIds = new Set(remaining.map((p) => p.id));
    const roots = findOldestFoundersInSubset(remainingIds, graph, emittedIds);
    const unplaced = sequenceForwardNgsqTrack({
      sectionId: 'unplaced-records',
      title: 'Unplaced & Additional Records',
      subtitle: 'Documented individuals not yet linked to a numbered ancestral or descendant line',
      sectionKind: 'unplaced',
      trackPrefix: 'U-',
      roots: roots.length > 0 ? roots : remaining,
      allowedIds: remainingIds,
      graph,
      edition: input.edition,
      allocator,
      emittedIds,
      listedMembers,
    });
    if (unplaced) sections.push(unplaced);
  }

  return {
    strategy: input.strategy,
    edition: input.edition,
    editionYear: input.editionYear,
    isContinuation: false,
    nextVolumeNumberStart: 1,
    focalAnchor,
    sections,
    listedMembers,
    registerByPersonId: allocator.registerByPersonId,
    statusByPersonId: allocator.statusByPersonId,
    listedUnderByPersonId: allocator.listedUnderByPersonId,
    generationByPersonId: allocator.generationByPersonId,
    spousePairs: allocator.spousePairs,
    highestSpouseSuffixByPersonId: allocator.highestSpouseSuffixByPersonId,
    sequences: allocator.toSequencesRecord(),
    aliases,
    priorLedger: input.priorLedger,
    renumberedCount: allocator.renumberedCount,
  };
}

interface AtomicPackCluster<TEntry extends PackableSectionEntry> {
  readonly section: PackableSection<TEntry>;
  readonly entries: readonly TEntry[];
  readonly estimatedLines: number;
  readonly imageCount: number;
  readonly isErrataOnly: boolean;
}

/**
 * Pure-function greedy balanced volume packer.
 * Keeps indivisible couple/partner clusters together, supports hybrid volumes, and rebalances pamphlet tails.
 */
export function packSectionsIntoBalancedVolumes<TEntry extends PackableSectionEntry>(params: {
  readonly sections: readonly PackableSection<TEntry>[];
  readonly targetPagesPerVolume: number;
  readonly maxPagesPerVolume: number;
  readonly minTailPages?: number | undefined;
  readonly startingVolumeNumber?: number | undefined;
  readonly linesPerPage?: number | undefined;
  readonly maxImagesPerVolume?: number | undefined;
  readonly finalVolumeExtraBackMatterLines?: number | undefined;
}): readonly PackedBalancedVolume<TEntry>[] {
  const linesPerPage = params.linesPerPage ?? DEFAULT_LINES_PER_PAGE;
  const startingVolumeNumber = params.startingVolumeNumber ?? 1;
  const maxImagesPerVolume =
    params.maxImagesPerVolume !== undefined && params.maxImagesPerVolume > 0
      ? Math.floor(params.maxImagesPerVolume)
      : undefined;
  const extraFinalBackMatterLines = Math.max(0, Math.round(params.finalVolumeExtraBackMatterLines ?? 0));
  const maxContentLines = Math.max(
    linesPerPage * 20,
    params.maxPagesPerVolume * linesPerPage - FRONT_AND_BACK_MATTER_LINES
  );
  const targetContentLines = Math.min(
    maxContentLines,
    Math.max(linesPerPage * 16, params.targetPagesPerVolume * linesPerPage - FRONT_AND_BACK_MATTER_LINES)
  );
  const minTailPages =
    params.minTailPages ?? Math.max(40, Math.min(110, Math.round(params.targetPagesPerVolume * 0.35)));
  const minTailContentLines = Math.max(
    linesPerPage * 12,
    minTailPages * linesPerPage - FRONT_AND_BACK_MATTER_LINES
  );

  const allClusters: AtomicPackCluster<TEntry>[] = [];
  for (const section of params.sections) {
    if (section.entries.length === 0 && (section.errataEntries?.length ?? 0) > 0) {
      allClusters.push({
        section,
        entries: [],
        estimatedLines: CHAPTER_HEADER_LINES + (section.errataEntries?.length ?? 0) * 8,
        imageCount: 0,
        isErrataOnly: true,
      });
      continue;
    }
    let idx = 0;
    while (idx < section.entries.length) {
      const first = section.entries[idx] as TEntry;
      const group: TEntry[] = [first];
      let lines = first.estimatedLines;
      let images = first.imageCount ?? 0;
      let j = idx + 1;
      while (j < section.entries.length && section.entries[j]?.clusterId === first.clusterId) {
        const member = section.entries[j] as TEntry;
        group.push(member);
        lines += member.estimatedLines;
        images += member.imageCount ?? 0;
        j += 1;
      }
      allClusters.push({
        section,
        entries: group,
        estimatedLines: lines,
        imageCount: images,
        isErrataOnly: false,
      });
      idx = j;
    }
  }

  if (allClusters.length === 0) {
    return [
      {
        volumeNumber: startingVolumeNumber,
        sections: [],
        sectionIds: [],
        estimatedLines: 0,
        estimatedPages: 24,
        entryCount: 0,
      },
    ];
  }

  const measureBucketLines = (clusters: readonly AtomicPackCluster<TEntry>[]): number => {
    let total = 0;
    let prevSectionId: string | null = null;
    for (const c of clusters) {
      if (c.section.id !== prevSectionId) {
        if (!c.isErrataOnly) total += CHAPTER_HEADER_LINES;
        prevSectionId = c.section.id;
      }
      total += c.estimatedLines;
    }
    return total;
  };
  const measureBucketImages = (clusters: readonly AtomicPackCluster<TEntry>[]): number =>
    clusters.reduce((sum, c) => sum + c.imageCount, 0);

  const buckets: AtomicPackCluster<TEntry>[][] = [];
  let current: AtomicPackCluster<TEntry>[] = [];
  let currentLines = 0;
  let currentImages = 0;
  let currentLastSectionId: string | null = null;

  for (const cluster of allClusters) {
    const headerAdd =
      !cluster.isErrataOnly && cluster.section.id !== currentLastSectionId ? CHAPTER_HEADER_LINES : 0;
    const projected = currentLines + headerAdd + cluster.estimatedLines;
    const projectedImages = currentImages + cluster.imageCount;
    const exceedsImages = maxImagesPerVolume !== undefined && projectedImages > maxImagesPerVolume;
    const shouldBreak =
      current.length > 0 &&
      (projected > maxContentLines ||
        exceedsImages ||
        (currentLines >= targetContentLines &&
          (cluster.section.id !== currentLastSectionId || projected > targetContentLines * 1.08)));

    if (shouldBreak) {
      buckets.push(current);
      current = [cluster];
      currentLines = (cluster.isErrataOnly ? 0 : CHAPTER_HEADER_LINES) + cluster.estimatedLines;
      currentImages = cluster.imageCount;
      currentLastSectionId = cluster.section.id;
    } else {
      current.push(cluster);
      currentLines = projected;
      currentImages = projectedImages;
      currentLastSectionId = cluster.section.id;
    }
  }
  buckets.push(current);

  if (extraFinalBackMatterLines > 0) {
    const lastIdx = buckets.length - 1;
    const lastBucket = buckets[lastIdx] as AtomicPackCluster<TEntry>[];
    const lastLines = measureBucketLines(lastBucket);
    const finalMaxContentLines = Math.max(linesPerPage * 20, maxContentLines - extraFinalBackMatterLines);
    if (lastLines > finalMaxContentLines && lastBucket.length >= 2) {
      let bestSplit = Math.max(1, lastBucket.length - 1);
      let bestScore = Number.POSITIVE_INFINITY;
      for (let split = 1; split < lastBucket.length; split += 1) {
        const left = lastBucket.slice(0, split);
        const right = lastBucket.slice(split);
        const leftLines = measureBucketLines(left);
        const rightLines = measureBucketLines(right);
        if (leftLines > maxContentLines || rightLines > finalMaxContentLines) continue;
        if (
          maxImagesPerVolume !== undefined &&
          (measureBucketImages(left) > maxImagesPerVolume || measureBucketImages(right) > maxImagesPerVolume)
        ) {
          continue;
        }
        const score = Math.abs(leftLines - (rightLines + extraFinalBackMatterLines));
        if (score < bestScore) {
          bestScore = score;
          bestSplit = split;
        }
      }
      buckets.splice(lastIdx, 1, lastBucket.slice(0, bestSplit), lastBucket.slice(bestSplit));
    }
  }

  // Rebalance pamphlet tail volume
  if (buckets.length >= 2) {
    const lastIdx = buckets.length - 1;
    const prevIdx = lastIdx - 1;
    const lastBucket = buckets[lastIdx] as AtomicPackCluster<TEntry>[];
    const prevBucket = buckets[prevIdx] as AtomicPackCluster<TEntry>[];
    const lastLines = measureBucketLines(lastBucket);
    const prevLines = measureBucketLines(prevBucket);
    if (lastLines + extraFinalBackMatterLines < minTailContentLines) {
      const merged = [...prevBucket, ...lastBucket];
      const mergedImages = measureBucketImages(merged);
      if (
        measureBucketLines(merged) + extraFinalBackMatterLines <= maxContentLines &&
        (maxImagesPerVolume === undefined || mergedImages <= maxImagesPerVolume)
      ) {
        buckets.splice(prevIdx, 2, merged);
      } else {
        let bestSplit = prevBucket.length;
        let bestDiff = Math.abs(prevLines - (lastLines + extraFinalBackMatterLines));
        for (let split = 1; split < merged.length; split += 1) {
          const left = merged.slice(0, split);
          const right = merged.slice(split);
          const leftLines = measureBucketLines(left);
          const rightLines = measureBucketLines(right);
          if (leftLines > maxContentLines || rightLines + extraFinalBackMatterLines > maxContentLines) {
            continue;
          }
          if (
            maxImagesPerVolume !== undefined &&
            (measureBucketImages(left) > maxImagesPerVolume ||
              measureBucketImages(right) > maxImagesPerVolume)
          ) {
            continue;
          }
          const diff = Math.abs(leftLines - (rightLines + extraFinalBackMatterLines));
          if (diff < bestDiff) {
            bestDiff = diff;
            bestSplit = split;
          }
        }
        buckets[prevIdx] = merged.slice(0, bestSplit);
        buckets[lastIdx] = merged.slice(bestSplit);
      }
    }
  }

  const sectionOccurrenceCount = new Map<string, number>();
  for (const bucket of buckets) {
    const seen = new Set<string>();
    for (const c of bucket) {
      if (!seen.has(c.section.id)) {
        seen.add(c.section.id);
        sectionOccurrenceCount.set(c.section.id, (sectionOccurrenceCount.get(c.section.id) ?? 0) + 1);
      }
    }
  }
  const sectionPartProgress = new Map<string, number>();

  return buckets.map((bucket, idx) => {
    const volumeNumber = startingVolumeNumber + idx;
    const slices: PackedVolumeSectionSlice<TEntry>[] = [];
    for (const cluster of bucket) {
      const prevSlice = slices[slices.length - 1];
      if (prevSlice && prevSlice.sectionId === cluster.section.id) {
        slices[slices.length - 1] = { ...prevSlice, entries: [...prevSlice.entries, ...cluster.entries] };
      } else {
        const partIdx = (sectionPartProgress.get(cluster.section.id) ?? 0) + 1;
        sectionPartProgress.set(cluster.section.id, partIdx);
        const isSplitPart = (sectionOccurrenceCount.get(cluster.section.id) ?? 1) > 1;
        slices.push({
          sectionId: cluster.section.id,
          id: isSplitPart ? `${cluster.section.id}-pt${partIdx}` : cluster.section.id,
          title: isSplitPart ? `${cluster.section.title} (Part ${partIdx})` : cluster.section.title,
          subtitle: cluster.section.subtitle,
          sectionKind: cluster.section.sectionKind,
          trackPrefix: cluster.section.trackPrefix,
          partIndex: partIdx,
          isSplitPart,
          entries: [...cluster.entries],
          ...(cluster.section.errataEntries ? { errataEntries: cluster.section.errataEntries } : {}),
        });
      }
    }
    const estimatedLines = measureBucketLines(bucket);
    return {
      volumeNumber,
      sections: slices,
      sectionIds: slices.map((s) => s.sectionId),
      estimatedLines,
      estimatedPages: Math.max(24, Math.ceil((estimatedLines + FRONT_AND_BACK_MATTER_LINES) / linesPerPage)),
      entryCount: slices.reduce((sum, s) => sum + s.entries.length, 0),
    };
  });
}

export function finalizeBookLedgerWithVolumes(params: {
  readonly sequencing: NgsqSequencingResult;
  readonly packedVolumes: readonly PackedBalancedVolume<PackableSectionEntry>[];
}): BookLedgerV2 {
  const { sequencing, packedVolumes } = params;
  const base = sequencing.priorLedger ?? createEmptyBookLedgerV2(sequencing.edition);
  assertLedgerEditionMatches(base, sequencing.edition);

  const volumeBySectionId = new Map<string, number>();
  const volumeByEntryId = new Map<string, { readonly volumeNumber: number; readonly sectionId: string }>();

  const newFrozenVolumes: BookLedgerFrozenVolume[] = packedVolumes.map((vol) => {
    for (const slice of vol.sections) {
      if (!volumeBySectionId.has(slice.sectionId)) volumeBySectionId.set(slice.sectionId, vol.volumeNumber);
      for (const entry of slice.entries) {
        volumeByEntryId.set(entry.id, { volumeNumber: vol.volumeNumber, sectionId: slice.sectionId });
      }
    }
    return {
      volumeNumber: vol.volumeNumber,
      editionYear: sequencing.editionYear,
      sections: vol.sectionIds.length > 0 ? [...vol.sectionIds] : ['empty'],
      entryCount: vol.entryCount,
    };
  });

  const frozenVolumes = sequencing.isContinuation
    ? [...base.frozenVolumes, ...newFrozenVolumes]
    : newFrozenVolumes;

  const people: Record<string, BookLedgerPersonEntry> = {};
  for (const [pid, existing] of Object.entries(base.people)) {
    people[pid] = {
      ...existing,
      appearances: [...existing.appearances],
      printedFacts: { ...existing.printedFacts },
    };
  }

  const upsert = (args: {
    readonly canonicalId: string;
    readonly person: Person;
    readonly registerNumber: string | null;
    readonly listedUnderRegisterNumber?: string | undefined;
    readonly volumeNumber: number;
    readonly sectionId: string;
    readonly generation: number;
    readonly statusAtPrint: BookLedgerStatusAtPrint;
  }): void => {
    const existing = people[args.canonicalId];
    const newApp: BookLedgerAppearance = {
      volumeNumber: args.volumeNumber,
      editionYear: sequencing.editionYear,
      sectionId: args.sectionId,
      generation: args.generation,
      statusAtPrint: args.statusAtPrint,
    };
    const priorApps = existing ? existing.appearances : [];
    const dupApp = priorApps.some(
      (a) =>
        a.volumeNumber === newApp.volumeNumber &&
        a.editionYear === newApp.editionYear &&
        a.sectionId === newApp.sectionId &&
        a.statusAtPrint === newApp.statusAtPrint
    );
    const finalReg = args.registerNumber ?? existing?.registerNumber ?? null;
    const listedUnder =
      finalReg === null ? (args.listedUnderRegisterNumber ?? existing?.listedUnderRegisterNumber) : undefined;

    people[args.canonicalId] = {
      registerNumber: finalReg,
      ...(listedUnder ? { listedUnderRegisterNumber: listedUnder } : {}),
      highestSpouseSuffix:
        sequencing.highestSpouseSuffixByPersonId.get(args.canonicalId) ??
        existing?.highestSpouseSuffix ??
        null,
      appearances: dupApp ? priorApps : [...priorApps, newApp],
      statusAtPrint: args.statusAtPrint,
      printedFacts: toPrintedFacts(args.person),
    };
  };

  for (const section of sequencing.sections) {
    for (const entry of section.entries) {
      const placement = volumeByEntryId.get(entry.canonicalId);
      upsert({
        canonicalId: entry.canonicalId,
        person: entry.person,
        registerNumber: entry.registerNumber,
        volumeNumber: placement ? placement.volumeNumber : sequencing.nextVolumeNumberStart,
        sectionId: placement ? placement.sectionId : section.id,
        generation: entry.generation,
        statusAtPrint: entry.statusAtPrint,
      });
    }
  }

  for (const listed of sequencing.listedMembers) {
    upsert({
      canonicalId: listed.canonicalId,
      person: listed.person,
      registerNumber: listed.registerNumber,
      listedUnderRegisterNumber: listed.listedUnderRegisterNumber,
      volumeNumber: volumeBySectionId.get(listed.sectionId) ?? sequencing.nextVolumeNumberStart,
      sectionId: listed.sectionId,
      generation: listed.generation,
      statusAtPrint: listed.statusAtPrint,
    });
  }

  return {
    schemaVersion: BOOK_LEDGER_SCHEMA_VERSION,
    editionTier: sequencing.edition,
    numberingSystem: 'ngsq-modified-register',
    sequences: { ...sequencing.sequences },
    frozenVolumes,
    people,
    aliases: { ...sequencing.aliases },
  };
}

export function formatRegisterRangeLabel(
  registerNumbers: readonly (string | undefined)[]
): string | undefined {
  const present = registerNumbers.filter((r): r is string => Boolean(r && r.trim().length > 0));
  if (present.length === 0) return undefined;
  const first = present[0] as string;
  const last = present[present.length - 1] as string;
  return first === last ? `#${first}` : `#${first} – #${last}`;
}

export function buildModernFamilyQuickFinder(params: {
  readonly focalPersonId: string;
  readonly partnerPersonId?: string | undefined;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly parentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousesOf: ReadonlyMap<string, readonly Person[]>;
  readonly childrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly registerByPersonId: ReadonlyMap<string, string>;
  readonly listedUnderByPersonId?: ReadonlyMap<string, string> | undefined;
  readonly volumeByPersonId: ReadonlyMap<string, number>;
  readonly edition: BookEdition;
}): BookIrQuickFinder | null {
  const {
    focalPersonId,
    partnerPersonId,
    peopleById,
    parentsOf,
    spousesOf,
    childrenOf,
    registerByPersonId,
    listedUnderByPersonId,
    volumeByPersonId,
    edition,
  } = params;

  const focal = peopleById.get(focalPersonId);
  if (!focal || (edition === 'public' && focal.is_living)) return null;

  const resolvedPartner =
    (partnerPersonId ? peopleById.get(partnerPersonId) : undefined) ??
    getRelatives(spousesOf, focal.id).find((s) => !(edition === 'public' && s.is_living));

  const formatQuickLifespan = (p: Person): string | undefined => {
    if (p.is_living) {
      const by = personBirthYear(p);
      return by !== null ? `b. ${by}` : 'Living';
    }
    const span = formatDeceasedLifespan(p);
    return span !== 'Dates unknown' && span !== 'Historical Record' ? span : undefined;
  };

  const resolveEntry = (p: Person, relationLabel: string): BookIrQuickFinderEntry | null => {
    if (edition === 'public' && p.is_living) return null;
    const directReg = registerByPersonId.get(p.id);
    const parentReg = listedUnderByPersonId?.get(p.id);
    const regDisplay = directReg ?? (parentReg ? `under #${parentReg}` : undefined);
    if (!regDisplay) return null;
    const volNum =
      volumeByPersonId.get(p.id) ??
      (parentReg
        ? [...registerByPersonId.entries()]
            .filter(([, reg]) => reg === parentReg)
            .map(([pid]) => volumeByPersonId.get(pid))
            .find((v): v is number => v !== undefined)
        : undefined) ??
      1;
    return {
      personId: p.id,
      displayName: cleanPersonDisplayName(p.full_name),
      relationLabel,
      lifespan: formatQuickLifespan(p),
      registerNumber: regDisplay,
      volumeNumber: volNum,
      ...(p.is_living ? { isLiving: true } : {}),
    };
  };

  const groups: BookIrQuickFinderGroup[] = [];
  const coupleEntries = [
    resolveEntry(focal, 'Focal Anchor'),
    ...(resolvedPartner && resolvedPartner.id !== focal.id
      ? [resolveEntry(resolvedPartner, 'Spouse / Partner')]
      : []),
  ].filter((x): x is BookIrQuickFinderEntry => x !== null);
  if (coupleEntries.length > 0) groups.push({ heading: 'Focal Family Couple', entries: coupleEntries });

  const parentEntries: BookIrQuickFinderEntry[] = [];
  const seenParents = new Set<string>();
  const addParents = (target: Person): void => {
    const label = `Parent of ${cleanPersonDisplayName(target.given_name || target.full_name)}`;
    for (const par of getRelatives(parentsOf, target.id)) {
      if (seenParents.has(par.id)) continue;
      seenParents.add(par.id);
      const e = resolveEntry(par, label);
      if (e) parentEntries.push(e);
    }
  };
  addParents(focal);
  if (resolvedPartner) addParents(resolvedPartner);
  if (parentEntries.length > 0)
    groups.push({ heading: 'Parents & Prior Generation', entries: parentEntries });

  const childMap = new Map<string, Person>();
  for (const ch of getRelatives(childrenOf, focal.id)) childMap.set(ch.id, ch);
  if (resolvedPartner) {
    for (const ch of getRelatives(childrenOf, resolvedPartner.id)) childMap.set(ch.id, ch);
  }
  const orderedChildren = [...childMap.values()].toSorted((a, b) => comparePeopleStable(a, b));
  const childEntries = orderedChildren
    .map((ch) => resolveEntry(ch, 'Child'))
    .filter((x): x is BookIrQuickFinderEntry => x !== null);
  if (childEntries.length > 0) groups.push({ heading: 'Children', entries: childEntries });

  const grandchildMap = new Map<string, { readonly person: Person; readonly parentName: string }>();
  for (const ch of orderedChildren) {
    const parentShort = cleanPersonDisplayName(ch.given_name || ch.full_name);
    for (const gc of getRelatives(childrenOf, ch.id)) {
      if (!grandchildMap.has(gc.id)) grandchildMap.set(gc.id, { person: gc, parentName: parentShort });
    }
  }
  const grandchildEntries = [...grandchildMap.values()]
    .toSorted((a, b) => comparePeopleStable(a.person, b.person))
    .map(({ person: gc, parentName }) => resolveEntry(gc, `Child of ${parentName}`))
    .filter((x): x is BookIrQuickFinderEntry => x !== null);
  if (grandchildEntries.length > 0) groups.push({ heading: 'Grandchildren', entries: grandchildEntries });

  if (groups.length === 0) return null;
  const focalCoupleLabel = resolvedPartner
    ? `${cleanPersonDisplayName(focal.full_name)} & ${cleanPersonDisplayName(resolvedPartner.full_name)}`
    : cleanPersonDisplayName(focal.full_name);

  return {
    heading: 'Modern Family Quick Finder',
    subtitle: `Instant volume and register-number directory centered on ${focalCoupleLabel}`,
    focalCoupleLabel,
    focalPersonId: focal.id,
    ...(resolvedPartner ? { partnerPersonId: resolvedPartner.id } : {}),
    groups,
  };
}

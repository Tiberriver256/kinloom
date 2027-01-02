import {
  type ArchiveRawSnapshot,
  asRevisionId,
  type BundleCache,
  type CachedBundleObject,
  type Clock,
  collectLivingNames,
  compileLivingNamePattern,
  compileLivingNameRegex,
  type EntityLookupKey,
  type EntityPayload,
  type EntityReadStore,
  type EntityType,
  type ExtractedSnapshotCollections,
  edtfYear,
  entityLookupCompositeKey,
  extractCollectionsFromEntityRows,
  fastLocaleCompare,
  filterMediaForPrivacy,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Place,
  type PrivacyConfig,
  parseEntityPayload,
  type RawEvent,
  type RawPerson,
  type RevisionBatchMeta,
  type RevisionId,
  type RevisionLogStore,
  type RevisionQuery,
  type RevisionRecord,
  redactSingleNarrative,
  redactSingleRawPerson,
  redactSingleSource,
  resolveEffectiveLiving,
  type StoredEntityRow,
  safeParseEntityPayload,
  sanitizeRawEventForWrite,
  scrubLivingNames,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
  storedRecordToEntityPayload,
  toEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { matchesIfNoneMatch } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import { buildPrivacyCacheKey, resolveRepositoryCacheIdentity } from './feedHelpers.js';

interface CachedPublicLivingPrivacyEntry {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly context: LivingPrivacyContext;
}

const publicLivingPrivacyContextCaches = new WeakMap<object, Map<string, CachedPublicLivingPrivacyEntry>>();

interface CachedExportYamlEntry {
  readonly headRevisionId: number;
  readonly referenceYear: number;
  readonly etag: string;
  readonly files: Readonly<Record<string, string>>;
}

interface CachedExportSnapshotEntry {
  readonly headRevisionId: number;
  readonly referenceYear: number;
  readonly etag: string;
  readonly entities: readonly StoredEntityRow[];
  readonly kinship: readonly ArchiveRawSnapshot['kinship'][number][];
}

const exportYamlCaches = new WeakMap<object, Map<string, CachedExportYamlEntry>>();
const exportSnapshotCaches = new WeakMap<object, Map<string, CachedExportSnapshotEntry>>();

export interface BundleReadServiceDeps {
  repository: EntityReadStore & RevisionLogStore;
  bundleCache: BundleCache;
  clock: Clock;
  siteConfig: KinloomSiteConfig;
  mode?: 'private' | 'public';
}

export type GetBundleResult =
  { status: 'not_modified'; etag: string } | { status: 'hit'; object: CachedBundleObject };

export type ExportYamlResult =
  | { status: 'not_modified'; etag: string; head_revision_id: RevisionId }
  | {
      status: 'ok';
      etag: string;
      head_revision_id: RevisionId;
      exported_at: string;
      files: Record<string, string>;
    };

export type ExportSnapshotResult =
  | { status: 'not_modified'; etag: string; head_revision_id: RevisionId }
  | {
      status: 'ok';
      etag: string;
      head_revision_id: RevisionId;
      exported_at: string;
      snapshot: ArchiveRawSnapshot;
    };

function parseRevisionFromEtag(etag: string): number | null {
  const match = /^"?r(\d+)(?:-[a-f0-9]+)?"?$/i.exec(etag.trim());
  if (!match) {
    return null;
  }
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

export interface BundleReadTelemetry {
  now(): number;
  recordSpan(span: 'd1' | 'r2' | 'bundle', durationMs: number): void;
  setCacheStatus(status: 'hit' | 'miss' | 'not_modified' | 'bypass'): void;
  setBundleRevision(revision: number | null): void;
}

async function timeServiceSpan<T>(
  telemetry: BundleReadTelemetry | undefined,
  span: 'd1' | 'r2' | 'bundle',
  fn: () => Promise<T>
): Promise<T> {
  if (!telemetry) {
    return fn();
  }
  const start = telemetry.now();
  try {
    return await fn();
  } finally {
    const elapsed = telemetry.now() - start;
    telemetry.recordSpan(span, Math.max(0, elapsed));
  }
}

const MAX_SUBSET_SCAN_CHARS = 16_384;

interface PrivacyPersonSlice {
  readonly id: string;
  readonly is_living: boolean;
  readonly full_name: string;
  readonly given_name: string;
  readonly surname: string;
  readonly alt_names: string[];
  readonly birth_edtf: string;
  readonly death_edtf: string;
}

function coerceEdtfFast(value: unknown): string | null {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function extractPersonPrivacySlice(raw: EntityPayload): PrivacyPersonSlice | null {
  const id = raw['id'];
  const fullName = raw['full_name'];
  const givenName = raw['given_name'];
  const surname = raw['surname'];
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof fullName !== 'string' ||
    typeof givenName !== 'string' ||
    typeof surname !== 'string'
  ) {
    const parsed = safeParseEntityPayload('person', raw);
    return parsed.success ? parsed.data : null;
  }
  const rawIsLiving = raw['is_living'];
  const isLiving = rawIsLiving === undefined ? false : rawIsLiving;
  const birthEdtf = coerceEdtfFast(raw['birth_edtf']);
  const deathEdtf = coerceEdtfFast(raw['death_edtf']);
  if (typeof isLiving !== 'boolean' || birthEdtf === null || deathEdtf === null) {
    const parsed = safeParseEntityPayload('person', raw);
    return parsed.success ? parsed.data : null;
  }
  let altNames: string[];
  const rawAlts = raw['alt_names'];
  if (rawAlts === undefined) {
    altNames = [];
  } else if (Array.isArray(rawAlts)) {
    for (let i = 0; i < rawAlts.length; i += 1) {
      if (typeof rawAlts[i] !== 'string') {
        const parsed = safeParseEntityPayload('person', raw);
        return parsed.success ? parsed.data : null;
      }
    }
    altNames = rawAlts as string[];
  } else {
    const parsed = safeParseEntityPayload('person', raw);
    return parsed.success ? parsed.data : null;
  }
  return {
    id,
    is_living: isLiving,
    full_name: fullName,
    given_name: givenName,
    surname,
    alt_names: altNames,
    birth_edtf: birthEdtf,
    death_edtf: deathEdtf,
  };
}

function isPureAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 128) {
      return false;
    }
  }
  return true;
}

function asciiLeadingBit(c: number): number {
  const lower = c >= 65 && c <= 90 ? c | 32 : c;
  if (lower >= 97 && lower <= 122) {
    return 1 << (lower - 97);
  }
  if (lower >= 48 && lower <= 57) {
    return 1 << 26;
  }
  return 1 << 27;
}

function mayStartWithCandidate(raw: string, firstCharMask: number, hasNonAsciiFirst: boolean): boolean {
  const len = raw.length;
  let i = 0;
  while (i < len && raw.charCodeAt(i) <= 32) {
    i += 1;
  }
  if (i >= len) {
    return false;
  }
  const c = raw.charCodeAt(i);
  if (c >= 128) {
    return hasNonAsciiFirst;
  }
  return (firstCharMask & asciiLeadingBit(c)) !== 0;
}

function findDeceasedNameCollisions(
  candidateLowerSet: ReadonlySet<string>,
  deceasedPeople: readonly PrivacyPersonSlice[]
): Set<string> | null {
  if (candidateLowerSet.size === 0 || deceasedPeople.length === 0) {
    return null;
  }
  let firstCharMask = 0;
  let hasNonAsciiFirst = false;
  for (const lower of candidateLowerSet) {
    if (lower.length === 0) {
      continue;
    }
    const c0 = lower.charCodeAt(0);
    if (c0 >= 128) {
      hasNonAsciiFirst = true;
    } else {
      firstCharMask |= asciiLeadingBit(c0);
    }
  }
  let collidedLower: Set<string> | null = null;
  for (let i = 0; i < deceasedPeople.length; i += 1) {
    const dec = deceasedPeople[i];
    if (!dec) {
      continue;
    }
    if (mayStartWithCandidate(dec.full_name, firstCharMask, hasNonAsciiFirst)) {
      const fullLower = dec.full_name.trim().toLowerCase();
      if (candidateLowerSet.has(fullLower)) {
        if (!collidedLower) {
          collidedLower = new Set<string>();
        }
        collidedLower.add(fullLower);
      }
    }
    const alts = dec.alt_names;
    for (let j = 0; j < alts.length; j += 1) {
      const alt = alts[j];
      if (alt && mayStartWithCandidate(alt, firstCharMask, hasNonAsciiFirst)) {
        const altLower = alt.trim().toLowerCase();
        if (candidateLowerSet.has(altLower)) {
          if (!collidedLower) {
            collidedLower = new Set<string>();
          }
          collidedLower.add(altLower);
        }
      }
    }
  }
  return collidedLower;
}

function sortLivingNamesLongestFirst(names: Iterable<string>): string[] {
  return [...names].toSorted((a, b) => b.length - a.length || fastLocaleCompare(a, b));
}

interface LivingPrivacyContext {
  readonly livingIds: ReadonlySet<string>;
  getLivingPattern(): RegExp | null;
  getUnlinkedTextPattern(): RegExp | null;
  getSourceLivingPattern(): RegExp | null;
  getLivingPatternForText(combinedText: string): RegExp | null;
  getUnlinkedTextPatternForText(combinedText: string): RegExp | null;
  getSourceLivingPatternForText(combinedText: string): RegExp | null;
  hasUnlinkedLivingNames(): boolean;
}

class PrivateLivingPrivacyContext implements LivingPrivacyContext {
  readonly livingIds: ReadonlySet<string>;

  constructor(livingIds: ReadonlySet<string>) {
    this.livingIds = livingIds;
  }

  getLivingPattern(): RegExp | null {
    return null;
  }

  getUnlinkedTextPattern(): RegExp | null {
    return null;
  }

  getSourceLivingPattern(): RegExp | null {
    return null;
  }

  getLivingPatternForText(_combinedText: string): RegExp | null {
    return null;
  }

  getUnlinkedTextPatternForText(_combinedText: string): RegExp | null {
    return null;
  }

  getSourceLivingPatternForText(_combinedText: string): RegExp | null {
    return null;
  }

  hasUnlinkedLivingNames(): boolean {
    return false;
  }
}

class LazyPublicLivingPrivacyContext implements LivingPrivacyContext {
  readonly livingIds: ReadonlySet<string>;
  private readonly effectiveLivingPeople: readonly PrivacyPersonSlice[];
  private readonly effectiveDeceasedPeople: readonly PrivacyPersonSlice[];
  private livingNamesCache: readonly string[] | undefined;
  private livingPatternCache: RegExp | null | undefined;
  private unlinkedNamesCache: readonly string[] | undefined;
  private unlinkedTextPatternCache: RegExp | null | undefined;
  private sourceLivingPatternCache: RegExp | null | undefined;

  constructor(
    livingIds: ReadonlySet<string>,
    effectiveLivingPeople: readonly PrivacyPersonSlice[],
    effectiveDeceasedPeople: readonly PrivacyPersonSlice[]
  ) {
    this.livingIds = livingIds;
    this.effectiveLivingPeople = effectiveLivingPeople;
    this.effectiveDeceasedPeople = effectiveDeceasedPeople;
  }

  private getLivingNames(): readonly string[] {
    if (this.livingNamesCache === undefined) {
      this.livingNamesCache =
        this.effectiveLivingPeople.length > 0 ? collectLivingNames(this.effectiveLivingPeople) : [];
    }
    return this.livingNamesCache;
  }

  private getUnlinkedLivingNames(): readonly string[] {
    if (this.unlinkedNamesCache !== undefined) {
      return this.unlinkedNamesCache;
    }
    const livingNames = this.getLivingNames();
    if (livingNames.length === 0 || this.effectiveDeceasedPeople.length === 0) {
      this.unlinkedNamesCache = livingNames;
      return livingNames;
    }
    const livingLowerSet = new Set<string>();
    for (let i = 0; i < livingNames.length; i += 1) {
      const name = livingNames[i];
      if (name) {
        livingLowerSet.add(name.toLowerCase());
      }
    }
    const collidedLower = findDeceasedNameCollisions(livingLowerSet, this.effectiveDeceasedPeople);
    this.unlinkedNamesCache = collidedLower
      ? livingNames.filter((name) => !collidedLower.has(name.toLowerCase()))
      : livingNames;
    return this.unlinkedNamesCache;
  }

  hasUnlinkedLivingNames(): boolean {
    if (this.effectiveLivingPeople.length === 0) {
      return false;
    }
    if (this.unlinkedTextPatternCache !== undefined) {
      return this.unlinkedTextPatternCache !== null;
    }
    return this.getUnlinkedLivingNames().length > 0;
  }

  getLivingPattern(): RegExp | null {
    if (this.livingPatternCache === undefined) {
      this.livingPatternCache = compileLivingNamePattern(this.getLivingNames());
    }
    return this.livingPatternCache;
  }

  getUnlinkedTextPattern(): RegExp | null {
    if (this.unlinkedTextPatternCache !== undefined) {
      return this.unlinkedTextPatternCache;
    }
    const unlinkedNames = this.getUnlinkedLivingNames();
    if (unlinkedNames === this.livingNamesCache) {
      this.unlinkedTextPatternCache = this.getLivingPattern();
    } else {
      this.unlinkedTextPatternCache = compileLivingNamePattern(unlinkedNames);
    }
    return this.unlinkedTextPatternCache;
  }

  getSourceLivingPattern(): RegExp | null {
    if (this.sourceLivingPatternCache === undefined) {
      this.sourceLivingPatternCache =
        this.effectiveLivingPeople.length > 0
          ? compileLivingNameRegex(this.effectiveLivingPeople, this.effectiveDeceasedPeople)
          : null;
    }
    return this.sourceLivingPatternCache;
  }

  private collectMatchingLivingNames(combinedText: string): Set<string> | null {
    let matched: Set<string> | null = null;
    for (let i = 0; i < this.effectiveLivingPeople.length; i += 1) {
      const p = this.effectiveLivingPeople[i];
      if (!p) {
        continue;
      }
      const full = p.full_name.trim();
      if (full && full.toLowerCase() !== 'living' && combinedText.includes(full)) {
        if (!matched) {
          matched = new Set<string>();
        }
        matched.add(full);
      }
      const alts = p.alt_names;
      for (let j = 0; j < alts.length; j += 1) {
        const alt = alts[j];
        if (!alt) {
          continue;
        }
        const trimmed = alt.trim();
        if (trimmed && trimmed.toLowerCase() !== 'living' && combinedText.includes(trimmed)) {
          if (!matched) {
            matched = new Set<string>();
          }
          matched.add(trimmed);
        }
      }
    }
    return matched;
  }

  getLivingPatternForText(combinedText: string): RegExp | null {
    if (!combinedText || this.effectiveLivingPeople.length === 0) {
      return null;
    }
    if (this.livingPatternCache !== undefined) {
      return this.livingPatternCache;
    }
    if (combinedText.length > MAX_SUBSET_SCAN_CHARS) {
      return this.getLivingPattern();
    }
    const matched = this.collectMatchingLivingNames(combinedText);
    if (!matched) {
      return null;
    }
    return compileLivingNamePattern(sortLivingNamesLongestFirst(matched));
  }

  getUnlinkedTextPatternForText(combinedText: string): RegExp | null {
    if (!combinedText || this.effectiveLivingPeople.length === 0) {
      return null;
    }
    if (this.unlinkedTextPatternCache !== undefined) {
      return this.unlinkedTextPatternCache;
    }
    if (combinedText.length > MAX_SUBSET_SCAN_CHARS) {
      return this.getUnlinkedTextPattern();
    }
    const matched = this.collectMatchingLivingNames(combinedText);
    if (!matched) {
      return null;
    }
    if (this.effectiveDeceasedPeople.length > 0) {
      const matchedLower = new Set<string>();
      for (const name of matched) {
        matchedLower.add(name.toLowerCase());
      }
      const collidedLower = findDeceasedNameCollisions(matchedLower, this.effectiveDeceasedPeople);
      if (collidedLower) {
        for (const name of matched) {
          if (collidedLower.has(name.toLowerCase())) {
            matched.delete(name);
          }
        }
        if (matched.size === 0) {
          return null;
        }
      }
    }
    return compileLivingNamePattern(sortLivingNamesLongestFirst(matched));
  }

  getSourceLivingPatternForText(combinedText: string): RegExp | null {
    if (!combinedText || this.effectiveLivingPeople.length === 0) {
      return null;
    }
    if (this.sourceLivingPatternCache !== undefined) {
      return this.sourceLivingPatternCache;
    }
    if (combinedText.length > MAX_SUBSET_SCAN_CHARS || !isPureAscii(combinedText)) {
      return this.getSourceLivingPattern();
    }
    const combinedLower = combinedText.toLowerCase();
    const candidates: PrivacyPersonSlice[] = [];
    for (let i = 0; i < this.effectiveLivingPeople.length; i += 1) {
      const p = this.effectiveLivingPeople[i];
      if (!p) {
        continue;
      }
      let mayMatch = false;
      const full = p.full_name.trim();
      if (
        !isPureAscii(full) ||
        (full.length >= 6 && full.includes(' ') && combinedLower.includes(full.toLowerCase()))
      ) {
        mayMatch = true;
      }
      if (!mayMatch) {
        const surname = p.surname.trim();
        if (
          surname.length > 0 &&
          (!isPureAscii(surname) ||
            !isPureAscii(p.given_name) ||
            combinedLower.includes(surname.toLowerCase()))
        ) {
          mayMatch = true;
        }
      }
      if (!mayMatch) {
        const alts = p.alt_names;
        for (let j = 0; j < alts.length; j += 1) {
          const alt = alts[j];
          if (!alt) {
            continue;
          }
          const trimmed = alt.trim();
          if (
            !isPureAscii(trimmed) ||
            (trimmed.length >= 6 && trimmed.includes(' ') && combinedLower.includes(trimmed.toLowerCase()))
          ) {
            mayMatch = true;
            break;
          }
        }
      }
      if (mayMatch) {
        candidates.push(p);
      }
    }
    if (candidates.length === 0) {
      return null;
    }
    return compileLivingNameRegex(candidates, this.effectiveDeceasedPeople);
  }
}

function scrubPlaceLivingNamesInPlace(place: Place, pattern: RegExp | null): Place {
  if (!pattern) {
    return place;
  }
  if (place.summary) {
    place.summary = scrubLivingNames(place.summary, pattern);
  }
  if (place.photo_caption) {
    place.photo_caption = scrubLivingNames(place.photo_caption, pattern);
  }
  return place;
}

function collectMediaScrubText(media: MediaItem): string {
  const parts: string[] = [];
  if (media.caption) {
    parts.push(media.caption);
  }
  if (media.provenance) {
    parts.push(media.provenance);
  }
  if (media.transcription) {
    parts.push(media.transcription);
  }
  if (media.translation) {
    parts.push(media.translation);
  }
  if (media.callouts) {
    for (const callout of media.callouts) {
      if (callout.label) {
        parts.push(callout.label);
      }
      if (callout.note) {
        parts.push(callout.note);
      }
    }
  }
  return parts.length === 0 ? '' : parts.length === 1 ? (parts[0] ?? '') : parts.join('\n');
}

function scrubMediaLivingNamesInPlace(media: MediaItem, pattern: RegExp | null): MediaItem {
  if (!pattern) {
    return media;
  }
  if (media.caption) {
    media.caption = scrubLivingNames(media.caption, pattern);
  }
  if (media.provenance) {
    media.provenance = scrubLivingNames(media.provenance, pattern);
  }
  if (media.transcription) {
    media.transcription = scrubLivingNames(media.transcription, pattern);
  }
  if (media.translation) {
    media.translation = scrubLivingNames(media.translation, pattern);
  }
  if (media.callouts) {
    for (const callout of media.callouts) {
      callout.label = scrubLivingNames(callout.label, pattern);
      if (callout.note) {
        callout.note = scrubLivingNames(callout.note, pattern);
      }
    }
  }
  return media;
}

function applyLivingEventWriteRedactionInPlace(
  target: RawEvent,
  privacyConfig?: Partial<PrivacyConfig>
): void {
  const showBirthYear = privacyConfig?.privateModeShowsBirthYear ?? true;
  const stripPortraits = privacyConfig?.stripLivingPortraits ?? true;
  const yr = showBirthYear ? edtfYear(target.edtf_date) : null;
  target.edtf_date = yr !== null ? String(yr) : '';
  target.place_id = null;
  target.summary = 'Living relative record (location and exact date omitted).';
  if (stripPortraits) {
    target.photo_url = undefined;
    delete target.photo_placeholder_caption;
  }
  for (const src of target.sources) {
    delete src.citation_detail;
    delete src.claimed_date;
    delete src.scan_title;
    if (stripPortraits) {
      delete src.scan_url;
    }
  }
}

interface RedactedPayloadResult {
  readonly payload: EntityPayload | null;
  readonly isLivingLinked: boolean;
}

export class BundleReadService {
  private readonly repository: EntityReadStore & RevisionLogStore;
  private readonly bundleCache: BundleCache;
  private readonly clock: Clock;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly mode: 'private' | 'public';

  constructor(deps: BundleReadServiceDeps) {
    this.repository = deps.repository;
    this.bundleCache = deps.bundleCache;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode ?? 'private';
  }

  private get stripLivingPortraits(): boolean {
    return this.mode === 'public' || this.siteConfig.privacy.stripLivingPortraits;
  }

  private async loadLivingPrivacyContext(): Promise<LivingPrivacyContext> {
    if (this.mode !== 'public') {
      return new PrivateLivingPrivacyContext(await this.repository.getLivingPersonIds());
    }

    const referenceYear = this.clock.currentYear();
    const repoKey = resolveRepositoryCacheIdentity(this.repository);
    const privacyKey = buildPrivacyCacheKey(this.siteConfig.privacy);
    let bucket = publicLivingPrivacyContextCaches.get(repoKey);
    const cached = bucket?.get(privacyKey);
    if (cached && cached.referenceYear === referenceYear) {
      const headRevisionId = await this.repository.getHeadRevisionId();
      if (headRevisionId > 0 && headRevisionId === cached.headRevisionId) {
        return cached.context;
      }
    }

    // Execute cold loads independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
    const effectiveLivingPeople: PrivacyPersonSlice[] = [];
    const effectiveDeceasedPeople: PrivacyPersonSlice[] = [];
    let resolvedLivingIds: ReadonlySet<string>;
    let headRevisionIdNum: RevisionId;

    if (typeof this.repository.loadPersonPrivacySlices === 'function') {
      const projected = await this.repository.loadPersonPrivacySlices();
      headRevisionIdNum = projected.head_revision_id;
      const livingSet = new Set<string>();
      for (let i = 0; i < projected.people.length; i += 1) {
        const person = projected.people[i];
        if (!person) {
          continue;
        }
        const isLiving = resolveEffectiveLiving(person, this.siteConfig.privacy, referenceYear);
        if (isLiving) {
          livingSet.add(person.id);
          effectiveLivingPeople.push(person.is_living ? person : { ...person, is_living: true });
        } else {
          effectiveDeceasedPeople.push(person);
        }
      }
      resolvedLivingIds = livingSet;
    } else {
      const [repoLivingIds, loaded] = await Promise.all([
        this.repository.getLivingPersonIds(),
        typeof this.repository.loadActiveEntitiesByTypes === 'function'
          ? this.repository.loadActiveEntitiesByTypes(['person'])
          : this.repository.loadActiveSnapshot(),
      ]);
      headRevisionIdNum = loaded.head_revision_id;
      let mergedLivingIds: Set<string> | null = null;
      for (let i = 0; i < loaded.entities.length; i += 1) {
        const row = loaded.entities[i];
        if (row?.entity_type !== 'person') {
          continue;
        }
        const person = extractPersonPrivacySlice(row.data);
        if (!person) {
          continue;
        }
        const isLiving = resolveEffectiveLiving(person, this.siteConfig.privacy, referenceYear);
        if (isLiving) {
          effectiveLivingPeople.push(person.is_living ? person : { ...person, is_living: true });
          if (!repoLivingIds.has(person.id)) {
            if (!mergedLivingIds) {
              mergedLivingIds = new Set<string>(repoLivingIds);
            }
            mergedLivingIds.add(person.id);
          }
        } else {
          effectiveDeceasedPeople.push(person);
        }
      }
      resolvedLivingIds = mergedLivingIds ?? repoLivingIds;
    }

    const context = new LazyPublicLivingPrivacyContext(
      resolvedLivingIds,
      effectiveLivingPeople,
      effectiveDeceasedPeople
    );

    if (Number.isFinite(headRevisionIdNum) && headRevisionIdNum > 0) {
      if (!bucket) {
        bucket = new Map();
        publicLivingPrivacyContextCaches.set(repoKey, bucket);
      }
      const latest = bucket.get(privacyKey);
      if (!latest || headRevisionIdNum >= latest.headRevisionId) {
        bucket.set(privacyKey, {
          headRevisionId: headRevisionIdNum,
          referenceYear,
          context,
        });
      }
    }

    return context;
  }

  private redactEventForReadInPlace(
    event: RawEvent,
    privacyCtx: LivingPrivacyContext,
    singleEntity: boolean
  ): { readonly event: RawEvent; readonly hasLivingParticipant: boolean } {
    let hasLivingParticipant = false;
    for (let i = 0; i < event.participants.length; i += 1) {
      const pt = event.participants[i];
      if (pt && privacyCtx.livingIds.has(pt.person_id)) {
        hasLivingParticipant = true;
        break;
      }
    }

    if (hasLivingParticipant) {
      applyLivingEventWriteRedactionInPlace(event, this.siteConfig.privacy);
    }

    if (this.mode !== 'public') {
      return { event, hasLivingParticipant };
    }

    let textPattern: RegExp | null;
    if (singleEntity) {
      const textParts: string[] = [];
      if (event.title) {
        textParts.push(event.title);
      }
      if (!hasLivingParticipant && event.summary) {
        textParts.push(event.summary);
      }
      if (hasLivingParticipant) {
        if (event.alternate_dates) {
          for (const alt of event.alternate_dates) {
            if (alt.note) {
              textParts.push(alt.note);
            }
          }
        }
        if (event.alternate_places) {
          for (const alt of event.alternate_places) {
            if (alt.note) {
              textParts.push(alt.note);
            }
          }
        }
        if (event.fact_conflicts) {
          for (const alt of event.fact_conflicts) {
            if (alt.note) {
              textParts.push(alt.note);
            }
          }
        }
      }
      const combinedText =
        textParts.length === 0 ? '' : textParts.length === 1 ? (textParts[0] ?? '') : textParts.join('\n');
      textPattern = hasLivingParticipant
        ? privacyCtx.getLivingPatternForText(combinedText)
        : privacyCtx.getUnlinkedTextPatternForText(combinedText);
    } else {
      textPattern = hasLivingParticipant
        ? privacyCtx.getLivingPattern()
        : privacyCtx.getUnlinkedTextPattern();
    }

    if (textPattern) {
      if (event.title) {
        event.title = scrubLivingNames(event.title, textPattern);
      }
      if (!hasLivingParticipant && event.summary) {
        event.summary = scrubLivingNames(event.summary, textPattern);
      }
      if (hasLivingParticipant) {
        if (event.alternate_dates) {
          for (const alt of event.alternate_dates) {
            if (alt.note) {
              alt.note = scrubLivingNames(alt.note, textPattern);
            }
          }
        }
        if (event.alternate_places) {
          for (const alt of event.alternate_places) {
            if (alt.note) {
              alt.note = scrubLivingNames(alt.note, textPattern);
            }
          }
        }
        if (event.fact_conflicts) {
          for (const alt of event.fact_conflicts) {
            if (alt.note) {
              alt.note = scrubLivingNames(alt.note, textPattern);
            }
          }
        }
      }
    }

    if (!hasLivingParticipant && event.sources.length > 0) {
      let hasSourceText = false;
      for (let i = 0; i < event.sources.length; i += 1) {
        const src = event.sources[i];
        if (src && (src.citation_detail || src.scan_title)) {
          hasSourceText = true;
          break;
        }
      }
      if (hasSourceText) {
        let sourceLivingPattern: RegExp | null;
        if (singleEntity) {
          const srcParts: string[] = [];
          for (const src of event.sources) {
            if (src.citation_detail) {
              srcParts.push(src.citation_detail);
            }
            if (src.scan_title) {
              srcParts.push(src.scan_title);
            }
          }
          const combinedSrcText = srcParts.length === 1 ? (srcParts[0] ?? '') : srcParts.join('\n');
          sourceLivingPattern = privacyCtx.getSourceLivingPatternForText(combinedSrcText);
        } else {
          sourceLivingPattern = privacyCtx.getSourceLivingPattern();
        }
        if (sourceLivingPattern) {
          for (const src of event.sources) {
            if (src.citation_detail) {
              src.citation_detail = scrubLivingNames(src.citation_detail, sourceLivingPattern);
            }
            if (src.scan_title) {
              src.scan_title = scrubLivingNames(src.scan_title, sourceLivingPattern);
            }
          }
        }
      }
    }

    return { event, hasLivingParticipant };
  }

  async getBundle(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<GetBundleResult> {
    const { telemetry } = params;
    let headRev: RevisionId;
    let cached:
      | { status: 'not_modified'; etag: string }
      | { status: 'hit'; object: CachedBundleObject }
      | { status: 'miss' };

    if (this.bundleCache.hasWarmMemo?.() && this.bundleCache.getCachedFromMemo) {
      headRev = await timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId());
      const memoResult = this.bundleCache.getCachedFromMemo(params.ifNoneMatch, headRev);
      if (memoResult.status !== 'miss') {
        cached = memoResult;
      } else {
        cached = await timeServiceSpan(telemetry, 'r2', () => this.bundleCache.getCached(params.ifNoneMatch));
      }
    } else {
      [headRev, cached] = await Promise.all([
        timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId()),
        timeServiceSpan(telemetry, 'r2', () => this.bundleCache.getCached(params.ifNoneMatch)),
      ]);
    }

    if (cached.status === 'not_modified') {
      const cachedRev = parseRevisionFromEtag(cached.etag);
      if (cachedRev !== null && cachedRev >= headRev) {
        telemetry?.setCacheStatus('not_modified');
        telemetry?.setBundleRevision(cachedRev);
        return cached;
      }
    } else if (cached.status === 'hit') {
      if (cached.object.revision_id >= headRev) {
        telemetry?.setCacheStatus('hit');
        telemetry?.setBundleRevision(cached.object.revision_id);
        return cached;
      }
      if (typeof cached.object.body !== 'string') {
        await cached.object.body.cancel().catch(() => undefined);
      }
    }

    telemetry?.setCacheStatus('miss');
    const snapshot = await timeServiceSpan(telemetry, 'd1', () => this.repository.loadActiveSnapshot());
    const rebuilt = await timeServiceSpan(telemetry, 'r2', () => this.bundleCache.rebuildAndStore(snapshot));
    telemetry?.setBundleRevision(rebuilt.revision_id);
    if (matchesIfNoneMatch(params.ifNoneMatch, rebuilt.etag)) {
      telemetry?.setCacheStatus('not_modified');
      return { status: 'not_modified', etag: rebuilt.etag };
    }
    return { status: 'hit', object: rebuilt };
  }

  /**
   * Reads a single entity record with living-person privacy pre-filtering applied against current
   * effective living status using `this.mode` (`'private'` or `'public'`). Living-linked `media`
   * entities fail closed with `404 NOT_FOUND` when portrait stripping is enabled, and living-only
   * `narrative` entities fail closed with `404 NOT_FOUND` in `'public'` mode. In `'public'` mode,
   * `narrative`, `place`, `source`, `event`, and `media` text fields are also scrubbed of living names.
   */
  async getEntity(params: { entityType: EntityType; entityId: string }): Promise<{
    entity: EntityPayload;
    current_revision_id: RevisionId;
    has_primary_source: boolean;
    deleted_at: string | null;
    updated_at: string;
  }> {
    const row = await this.repository.getEntity(params.entityType, params.entityId);
    if (!row) {
      throw new KinloomHttpError(
        404,
        'NOT_FOUND',
        `Entity ${params.entityType}/${params.entityId} was not found.`
      );
    }

    if ('edge' in row) {
      return {
        entity: storedRecordToEntityPayload(row),
        current_revision_id: row.current_revision_id,
        has_primary_source: true,
        deleted_at: row.deleted_at,
        updated_at: row.updated_at,
      };
    }

    const redactedEntity = await this.redactEntityForRead(row.entity_type, row.data);
    return {
      entity: redactedEntity,
      current_revision_id: row.current_revision_id,
      has_primary_source: row.has_primary_source,
      deleted_at: row.deleted_at,
      updated_at: row.updated_at,
    };
  }

  /**
   * Lists revision records with `before_json`/`after_json` payloads pre-filtered against current
   * effective living status using `this.mode` (`'private'` or `'public'`). In `'private'` mode,
   * `person`, `event`, and `media` payloads are redacted. In `'public'` mode, `narrative`, `place`,
   * and `source` payloads plus revision and batch summaries are also redacted/scrubbed. Malformed
   * legacy payloads fail closed by stripping or scrubbing sensitive fields.
   */
  async listRevisions(query: RevisionQuery): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
    batches: Record<string, RevisionBatchMeta>;
  }> {
    const limit = query.limit === undefined ? 50 : Math.min(200, Math.max(1, query.limit));
    const listed = await this.repository.listRevisions({
      ...query,
      limit,
    });

    const batchIds: string[] = [];
    const seen = new Set<string>();
    let needsLivingRedaction = false;
    const mediaEventIds: string[] = [];
    for (const item of listed.items) {
      if (item.batch_id && !seen.has(item.batch_id)) {
        seen.add(item.batch_id);
        batchIds.push(item.batch_id);
      }
      if (
        this.mode === 'public' ||
        item.entity_type === 'person' ||
        item.entity_type === 'event' ||
        item.entity_type === 'media'
      ) {
        needsLivingRedaction = true;
        if (item.entity_type === 'media') {
          for (const payload of [item.before_json, item.after_json]) {
            const eventId = payload?.['event_id'];
            if (typeof eventId === 'string' && eventId.length > 0) {
              mediaEventIds.push(eventId);
            }
          }
        }
      }
    }

    const [metaMap, privacyCtx, mediaEventsById] = await Promise.all([
      batchIds.length > 0 && this.repository.listRevisionBatchesByIds
        ? this.repository.listRevisionBatchesByIds(batchIds)
        : Promise.resolve(null),
      needsLivingRedaction ? this.loadLivingPrivacyContext() : Promise.resolve(null),
      mediaEventIds.length > 0 && this.stripLivingPortraits
        ? this.loadEventsForMediaIds(mediaEventIds)
        : Promise.resolve(new Map<string, Pick<RawEvent, 'id' | 'participants'>>()),
    ]);

    const batches: Record<string, RevisionBatchMeta> = {};
    if (metaMap) {
      const batchPattern =
        this.mode === 'public' && metaMap.size > 0 ? (privacyCtx?.getUnlinkedTextPattern() ?? null) : null;
      for (const [batchId, meta] of metaMap.entries()) {
        if (batchPattern) {
          const nextTitle = scrubLivingNames(meta.title, batchPattern);
          const nextNotes = meta.notes !== null ? scrubLivingNames(meta.notes, batchPattern) : null;
          batches[batchId] =
            nextTitle === meta.title && nextNotes === meta.notes
              ? meta
              : { ...meta, title: nextTitle, notes: nextNotes };
        } else {
          batches[batchId] = meta;
        }
      }
    }

    const items =
      needsLivingRedaction && privacyCtx
        ? this.redactRevisionItems(listed.items, privacyCtx, mediaEventsById)
        : listed.items;

    return {
      items,
      next_cursor: listed.next_cursor,
      batches,
    };
  }

  /**
   * Reads a single historical revision snapshot (`after_json`) with living-person privacy
   * redaction applied against current effective living status using `this.mode`.
   * Fails closed with `404 NOT_FOUND` when the revision is missing, has no `after_json`,
   * is a living-linked `media` snapshot under portrait stripping, or is a living-only
   * `narrative` snapshot in `'public'` mode.
   */
  async getRevisionSnapshot(revisionId: RevisionId): Promise<{
    readonly revision_id: RevisionId;
    readonly entity_type: EntityType;
    readonly entity_id: string;
    readonly created_at: string;
    readonly summary: string;
    readonly data: EntityPayload;
  }> {
    const rev = await this.repository.getRevisionById(revisionId);
    if (!rev || rev.after_json === null) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Revision ${revisionId} was not found.`);
    }

    let data: EntityPayload = rev.after_json;
    let summary = rev.summary;
    const needsRedaction =
      this.mode === 'public' ||
      rev.entity_type === 'person' ||
      rev.entity_type === 'event' ||
      rev.entity_type === 'media';

    if (needsRedaction) {
      const eventIds: string[] = [];
      if (rev.entity_type === 'media') {
        const eventId = rev.after_json['event_id'];
        if (typeof eventId === 'string' && eventId.length > 0) {
          eventIds.push(eventId);
        }
      }
      const [privacyCtx, mediaEventsById] = await Promise.all([
        this.loadLivingPrivacyContext(),
        eventIds.length > 0 && this.stripLivingPortraits
          ? this.loadEventsForMediaIds(eventIds)
          : Promise.resolve(new Map<string, Pick<RawEvent, 'id' | 'participants'>>()),
      ]);

      let isLivingLinked = rev.entity_type === 'person' && privacyCtx.livingIds.has(rev.entity_id);
      if (rev.entity_type !== 'kinship_edge') {
        const redactedResult = this.redactRevisionPayloadWithMeta(
          rev.entity_type,
          rev.entity_id,
          rev.after_json,
          privacyCtx,
          mediaEventsById,
          this.clock.currentYear(),
          true
        );
        const redacted = redactedResult.payload;
        if (
          redacted === null ||
          ((rev.entity_type === 'media' || rev.entity_type === 'narrative') && redacted['redacted'] === true)
        ) {
          throw new KinloomHttpError(404, 'NOT_FOUND', `Revision ${revisionId} was not found.`);
        }
        data = redacted;
        if (rev.entity_type === 'event' || rev.entity_type === 'narrative') {
          isLivingLinked = redactedResult.isLivingLinked;
        }
      }

      if (this.mode === 'public') {
        const summaryPattern = isLivingLinked
          ? privacyCtx.getLivingPatternForText(rev.summary)
          : privacyCtx.getUnlinkedTextPatternForText(rev.summary);
        summary = scrubLivingNames(rev.summary, summaryPattern);
      }
    }

    return {
      revision_id: asRevisionId(rev.revision_id),
      entity_type: rev.entity_type,
      entity_id: rev.entity_id,
      created_at: rev.created_at,
      summary,
      data,
    };
  }

  async exportYaml(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<ExportYamlResult> {
    const { telemetry } = params;
    const referenceYear = this.clock.currentYear();
    const repoKey = resolveRepositoryCacheIdentity(this.repository);
    const privacyKey = buildPrivacyCacheKey(this.siteConfig.privacy);
    let bucket = exportYamlCaches.get(repoKey);
    const cached = bucket?.get(privacyKey);
    const hasWarmCandidate = cached !== undefined && cached.referenceYear === referenceYear;

    if (params.ifNoneMatch !== null || hasWarmCandidate) {
      const headRev = await timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId());
      const etag = `"r${headRev}"`;
      if (params.ifNoneMatch !== null && matchesIfNoneMatch(params.ifNoneMatch, etag)) {
        telemetry?.setCacheStatus('not_modified');
        telemetry?.setBundleRevision(headRev);
        return { status: 'not_modified', etag, head_revision_id: headRev };
      }
      if (hasWarmCandidate && headRev > 0 && headRev === cached.headRevisionId) {
        telemetry?.setCacheStatus('hit');
        telemetry?.setBundleRevision(headRev);
        return {
          status: 'ok',
          etag: cached.etag,
          head_revision_id: asRevisionId(cached.headRevisionId),
          exported_at: this.clock.nowIso(),
          files: { ...cached.files },
        };
      }
    }

    const snapshot = await timeServiceSpan(telemetry, 'd1', () => this.repository.loadActiveSnapshot());
    telemetry?.setCacheStatus('bypass');
    telemetry?.setBundleRevision(snapshot.head_revision_id);
    const collections = extractCollectionsFromEntityRows(snapshot.entities);
    const kinship: KinshipEdge[] = [];
    for (let i = 0; i < snapshot.kinship.length; i += 1) {
      const row = snapshot.kinship[i];
      if (row && row.deleted_at === null) {
        kinship.push(row.edge);
      }
    }
    const { redactedPeople, redactedEvents, redactedMedia } = this.applyExportPrivacy(collections);

    const files: Record<string, string> = {
      'people.yaml': serializePeopleYaml(redactedPeople, { sortById: true }),
      'events.yaml': serializeEventsYaml(redactedEvents, { sortById: true }),
      'places.yaml': serializePlacesYaml(collections.places, { sortById: true }),
      'sources.yaml': serializeSourcesYaml(collections.sources, { sortById: true }),
      'kinship.yaml': serializeKinshipYaml(kinship, { sortDeterministic: true }),
      'media.yaml': serializeMediaYaml(redactedMedia, { sortById: true }),
      'narratives.yaml': serializeNarrativesYaml(collections.narratives, { sortById: true }),
    };

    const actualEtag = `"r${snapshot.head_revision_id}"`;
    if (Number.isFinite(snapshot.head_revision_id) && snapshot.head_revision_id > 0) {
      if (!bucket) {
        bucket = new Map();
        exportYamlCaches.set(repoKey, bucket);
      }
      const latest = bucket.get(privacyKey);
      if (!latest || snapshot.head_revision_id >= latest.headRevisionId) {
        bucket.set(privacyKey, {
          headRevisionId: snapshot.head_revision_id,
          referenceYear,
          etag: actualEtag,
          files,
        });
      }
    }
    return {
      status: 'ok',
      etag: actualEtag,
      head_revision_id: snapshot.head_revision_id,
      exported_at: this.clock.nowIso(),
      files: { ...files },
    };
  }

  async exportSnapshot(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<ExportSnapshotResult> {
    const { telemetry } = params;
    const referenceYear = this.clock.currentYear();
    const repoKey = resolveRepositoryCacheIdentity(this.repository);
    const privacyKey = buildPrivacyCacheKey(this.siteConfig.privacy);
    let bucket = exportSnapshotCaches.get(repoKey);
    const cached = bucket?.get(privacyKey);
    const hasWarmCandidate = cached !== undefined && cached.referenceYear === referenceYear;

    if (params.ifNoneMatch !== null || hasWarmCandidate) {
      const headRev = await timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId());
      const etag = `"r${headRev}"`;
      if (params.ifNoneMatch !== null && matchesIfNoneMatch(params.ifNoneMatch, etag)) {
        telemetry?.setCacheStatus('not_modified');
        telemetry?.setBundleRevision(headRev);
        return { status: 'not_modified', etag, head_revision_id: headRev };
      }
      if (hasWarmCandidate && headRev > 0 && headRev === cached.headRevisionId) {
        telemetry?.setCacheStatus('hit');
        telemetry?.setBundleRevision(headRev);
        return {
          status: 'ok',
          etag: cached.etag,
          head_revision_id: asRevisionId(cached.headRevisionId),
          exported_at: this.clock.nowIso(),
          snapshot: {
            head_revision_id: asRevisionId(cached.headRevisionId),
            entities: cached.entities.slice(),
            kinship: cached.kinship.slice(),
          },
        };
      }
    }

    const snapshot = await timeServiceSpan(telemetry, 'd1', () => this.repository.loadActiveSnapshot());
    telemetry?.setCacheStatus('bypass');
    telemetry?.setBundleRevision(snapshot.head_revision_id);

    // Pass 1: redact people to compute effective living IDs and person metadata map.
    const livingIds = new Set<string>();
    const peopleById = new Map<string, RawPerson>();
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'person') {
        continue;
      }
      const parsed = parseEntityPayload('person', row.data);
      if (resolveEffectiveLiving(parsed, this.siteConfig.privacy, referenceYear)) {
        livingIds.add(parsed.id);
      }
      const redacted = redactSingleRawPerson(parsed, 'private', {
        privacy: this.siteConfig.privacy,
        referenceYear,
      });
      peopleById.set(redacted.id, redacted);
    }

    // Pass 2: redact only events with a living participant (or malformed participants) and track
    // living-participant event IDs for media privacy filtering.
    const livingEventIds = new Set<string>();
    const redactedEventsById = new Map<string, RawEvent>();
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'event') {
        continue;
      }
      const rawParticipants = row.data['participants'];
      if (Array.isArray(rawParticipants)) {
        let hasLivingParticipant = false;
        let allParticipantsValid = true;
        for (let i = 0; i < rawParticipants.length; i += 1) {
          const pt = rawParticipants[i];
          if (
            typeof pt !== 'object' ||
            pt === null ||
            typeof (pt as { person_id?: unknown }).person_id !== 'string'
          ) {
            allParticipantsValid = false;
            break;
          }
          if (livingIds.has((pt as { person_id: string }).person_id)) {
            hasLivingParticipant = true;
          }
        }
        if (allParticipantsValid && !hasLivingParticipant) {
          continue;
        }
      }
      const parsed = parseEntityPayload('event', row.data);
      const sanitized = sanitizeRawEventForWrite(parsed, livingIds, this.siteConfig.privacy);
      redactedEventsById.set(sanitized.id, sanitized);
      if (sanitized.participants.some((pt) => livingIds.has(pt.person_id))) {
        livingEventIds.add(sanitized.id);
      }
    }

    // Pass 3: assemble redacted snapshot entities with zero redundant Zod-parsing or deep-cloning
    // for untouched place, source, narrative, event, and privacy-safe media rows.
    const stripLivingPortraits = this.siteConfig.privacy.stripLivingPortraits;
    const redactedEntities: StoredEntityRow[] = [];
    for (const row of snapshot.entities) {
      if (row.entity_type === 'person') {
        const redacted = peopleById.get(row.entity_id);
        if (redacted) {
          redactedEntities.push({
            ...row,
            data: toEntityPayload(redacted),
          });
        }
      } else if (row.entity_type === 'event') {
        const redacted = redactedEventsById.get(row.entity_id);
        if (redacted) {
          redactedEntities.push({
            ...row,
            data: toEntityPayload(redacted),
          });
        } else {
          redactedEntities.push(row);
        }
      } else if (row.entity_type === 'media') {
        const data = row.data;
        const legacyPersonId = data['person_id'];
        const rawPersonIds = data['person_ids'];
        if (
          (legacyPersonId !== undefined && legacyPersonId !== null && legacyPersonId !== '') ||
          (rawPersonIds !== undefined && !Array.isArray(rawPersonIds))
        ) {
          const parsedMedia = parseEntityPayload('media', data);
          const eventsForMedia = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
          if (parsedMedia.event_id && livingEventIds.has(parsedMedia.event_id)) {
            const livingEv = redactedEventsById.get(parsedMedia.event_id);
            if (livingEv) {
              eventsForMedia.set(livingEv.id, { id: livingEv.id, participants: livingEv.participants });
            }
          }
          const filtered = filterMediaForPrivacy([parsedMedia], peopleById, eventsForMedia, {
            cloneInputs: false,
            stripLivingPortraits,
          });
          const allowed = filtered[0];
          if (allowed) {
            redactedEntities.push({
              ...row,
              data: toEntityPayload(allowed),
            });
          }
          continue;
        }
        let blocked = false;
        if (Array.isArray(rawPersonIds)) {
          for (let i = 0; i < rawPersonIds.length; i += 1) {
            const pid = rawPersonIds[i];
            if (typeof pid !== 'string') {
              blocked = true;
              break;
            }
            const person = peopleById.get(pid);
            if (!person || (stripLivingPortraits && person.is_living)) {
              blocked = true;
              break;
            }
          }
        }
        if (blocked) {
          continue;
        }
        const eventId = data['event_id'];
        if (stripLivingPortraits && typeof eventId === 'string' && livingEventIds.has(eventId)) {
          continue;
        }
        redactedEntities.push(row);
      } else {
        redactedEntities.push(row);
      }
    }

    const actualEtag = `"r${snapshot.head_revision_id}"`;
    if (Number.isFinite(snapshot.head_revision_id) && snapshot.head_revision_id > 0) {
      if (!bucket) {
        bucket = new Map();
        exportSnapshotCaches.set(repoKey, bucket);
      }
      const latest = bucket.get(privacyKey);
      if (!latest || snapshot.head_revision_id >= latest.headRevisionId) {
        bucket.set(privacyKey, {
          headRevisionId: snapshot.head_revision_id,
          referenceYear,
          etag: actualEtag,
          entities: redactedEntities,
          kinship: snapshot.kinship,
        });
      }
    }
    return {
      status: 'ok',
      etag: actualEtag,
      head_revision_id: snapshot.head_revision_id,
      exported_at: this.clock.nowIso(),
      snapshot: {
        head_revision_id: snapshot.head_revision_id,
        entities: redactedEntities.slice(),
        kinship: snapshot.kinship.slice(),
      },
    };
  }

  private async loadEventsForMediaIds(
    eventIds: readonly string[]
  ): Promise<Map<string, Pick<RawEvent, 'id' | 'participants'>>> {
    const uniqueIds = [...new Set(eventIds.filter((id) => id.length > 0))];
    const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
    if (uniqueIds.length === 0) {
      return eventsById;
    }

    if (this.repository.getEntitiesBatch) {
      const keys: EntityLookupKey[] = uniqueIds.map((entityId) => ({ entityType: 'event', entityId }));
      const rows = await this.repository.getEntitiesBatch(keys);
      for (const eventId of uniqueIds) {
        const row = rows.get(entityLookupCompositeKey('event', eventId));
        if (row && !('edge' in row)) {
          const parsed = safeParseEntityPayload('event', row.data);
          if (parsed.success) {
            eventsById.set(parsed.data.id, { id: parsed.data.id, participants: parsed.data.participants });
          }
        }
      }
      return eventsById;
    }

    const rows = await Promise.all(uniqueIds.map((id) => this.repository.getEntity('event', id)));
    for (const row of rows) {
      if (row && !('edge' in row)) {
        const parsed = safeParseEntityPayload('event', row.data);
        if (parsed.success) {
          eventsById.set(parsed.data.id, { id: parsed.data.id, participants: parsed.data.participants });
        }
      }
    }
    return eventsById;
  }

  private redactRevisionItems(
    items: readonly RevisionRecord[],
    privacyCtx: LivingPrivacyContext,
    mediaEventsById: ReadonlyMap<string, Pick<RawEvent, 'id' | 'participants'>>
  ): RevisionRecord[] {
    const referenceYear = this.clock.currentYear();
    return items.map((item) => {
      const shouldRedactPayload =
        item.entity_type === 'person' ||
        item.entity_type === 'event' ||
        item.entity_type === 'media' ||
        (this.mode === 'public' &&
          (item.entity_type === 'narrative' ||
            item.entity_type === 'place' ||
            item.entity_type === 'source'));

      const beforeRes: RedactedPayloadResult =
        shouldRedactPayload && item.entity_type !== 'kinship_edge'
          ? this.redactRevisionPayloadWithMeta(
              item.entity_type,
              item.entity_id,
              item.before_json,
              privacyCtx,
              mediaEventsById,
              referenceYear,
              false
            )
          : { payload: item.before_json, isLivingLinked: false };
      const afterRes: RedactedPayloadResult =
        shouldRedactPayload && item.entity_type !== 'kinship_edge'
          ? this.redactRevisionPayloadWithMeta(
              item.entity_type,
              item.entity_id,
              item.after_json,
              privacyCtx,
              mediaEventsById,
              referenceYear,
              false
            )
          : { payload: item.after_json, isLivingLinked: false };

      const nextBefore = beforeRes.payload;
      const nextAfter = afterRes.payload;

      let nextSummary = item.summary;
      if (this.mode === 'public') {
        const isLivingLinked =
          (item.entity_type === 'person' && privacyCtx.livingIds.has(item.entity_id)) ||
          ((item.entity_type === 'event' || item.entity_type === 'narrative') &&
            (beforeRes.isLivingLinked || afterRes.isLivingLinked)) ||
          (item.entity_type === 'media' &&
            (nextBefore?.['redacted'] === true || nextAfter?.['redacted'] === true));
        const summaryPattern = isLivingLinked
          ? privacyCtx.getLivingPattern()
          : privacyCtx.getUnlinkedTextPattern();
        nextSummary = scrubLivingNames(item.summary, summaryPattern);
      }

      if (nextBefore === item.before_json && nextAfter === item.after_json && nextSummary === item.summary) {
        return item;
      }
      return {
        ...item,
        summary: nextSummary,
        before_json: nextBefore,
        after_json: nextAfter,
      };
    });
  }

  private redactRevisionPayloadWithMeta(
    entityType: Exclude<EntityType, 'kinship_edge'>,
    entityId: string,
    payload: EntityPayload | null,
    privacyCtx: LivingPrivacyContext,
    mediaEventsById: ReadonlyMap<string, Pick<RawEvent, 'id' | 'participants'>>,
    referenceYear: number,
    singleEntity: boolean
  ): RedactedPayloadResult {
    if (payload === null) {
      return { payload: null, isLivingLinked: false };
    }

    const { livingIds } = privacyCtx;

    if (entityType === 'person') {
      const parsed = safeParseEntityPayload('person', payload);
      const isCurrentlyLiving = livingIds.has(entityId) || (parsed.success && livingIds.has(parsed.data.id));
      if (parsed.success) {
        if (isCurrentlyLiving) {
          parsed.data.is_living = true;
        }
        const redacted = redactSingleRawPerson(parsed.data, this.mode, {
          privacy: this.siteConfig.privacy,
          referenceYear,
          clone: false,
          ...(isCurrentlyLiving ? { isLiving: true } : {}),
        });
        return { payload: toEntityPayload(redacted), isLivingLinked: isCurrentlyLiving };
      }
      // Fail closed on malformed legacy person payloads by omitting sensitive fields.
      const safeCopy: EntityPayload = structuredClone(payload);
      if (this.mode === 'public') {
        safeCopy['full_name'] = 'Living';
        safeCopy['given_name'] = 'Living';
        safeCopy['surname'] = '';
        safeCopy['alt_names'] = [];
        safeCopy['death_edtf'] = '';
      }
      safeCopy['birth_edtf'] = '';
      safeCopy['portrait_url'] = null;
      safeCopy['thumb_url'] = null;
      delete safeCopy['pronunciation'];
      return { payload: safeCopy, isLivingLinked: isCurrentlyLiving };
    }

    if (entityType === 'event') {
      const parsed = safeParseEntityPayload('event', payload);
      if (parsed.success) {
        const res = this.redactEventForReadInPlace(parsed.data, privacyCtx, singleEntity);
        return { payload: toEntityPayload(res.event), isLivingLinked: res.hasLivingParticipant };
      }
      // Fail closed on malformed legacy event payloads by omitting sensitive fields.
      const safeCopy: EntityPayload = structuredClone(payload);
      if (this.mode === 'public' && typeof safeCopy['title'] === 'string') {
        const pattern = singleEntity
          ? privacyCtx.getLivingPatternForText(safeCopy['title'])
          : privacyCtx.getLivingPattern();
        safeCopy['title'] = scrubLivingNames(safeCopy['title'], pattern);
      }
      safeCopy['edtf_date'] = '';
      safeCopy['place_id'] = null;
      safeCopy['summary'] = 'Living relative record (location and exact date omitted).';
      delete safeCopy['photo_url'];
      delete safeCopy['photo_placeholder_caption'];
      if (Array.isArray(safeCopy['sources'])) {
        safeCopy['sources'] = [];
      }
      return { payload: safeCopy, isLivingLinked: true };
    }

    if (entityType === 'media') {
      if (!this.stripLivingPortraits) {
        return { payload, isLivingLinked: false };
      }
      const parsed = safeParseEntityPayload('media', payload);
      if (parsed.success) {
        const check = validateMediaForPrivacy(parsed.data, livingIds, mediaEventsById);
        if (check.ok) {
          if (this.mode === 'public') {
            if (singleEntity) {
              const combinedText = collectMediaScrubText(parsed.data);
              const pattern = privacyCtx.getUnlinkedTextPatternForText(combinedText);
              if (pattern) {
                return {
                  payload: toEntityPayload(scrubMediaLivingNamesInPlace(parsed.data, pattern)),
                  isLivingLinked: false,
                };
              }
              if (privacyCtx.hasUnlinkedLivingNames()) {
                return { payload: toEntityPayload(parsed.data), isLivingLinked: false };
              }
            } else {
              const unlinkedTextPattern = privacyCtx.getUnlinkedTextPattern();
              if (unlinkedTextPattern) {
                return {
                  payload: toEntityPayload(scrubMediaLivingNamesInPlace(parsed.data, unlinkedTextPattern)),
                  isLivingLinked: false,
                };
              }
            }
          }
          return { payload, isLivingLinked: false };
        }
      }
      // Fail closed for living-linked or malformed media revision payloads.
      const redactedMedia: EntityPayload = { redacted: true };
      if (typeof payload['id'] === 'string') {
        redactedMedia['id'] = payload['id'];
      }
      if (typeof payload['kind'] === 'string') {
        redactedMedia['kind'] = payload['kind'];
      }
      return { payload: redactedMedia, isLivingLinked: true };
    }

    if (this.mode !== 'public') {
      return { payload, isLivingLinked: false };
    }

    if (entityType === 'narrative') {
      const parsed = safeParseEntityPayload('narrative', payload);
      if (parsed.success) {
        const hasLivingSubject = Boolean(
          parsed.data.subject_person_id && livingIds.has(parsed.data.subject_person_id)
        );
        const hasLivingPerson = parsed.data.person_ids.some((pid) => livingIds.has(pid));
        const isLivingLinked = hasLivingSubject || hasLivingPerson;
        if (isLivingLinked && !parsed.data.person_ids.some((pid) => !livingIds.has(pid))) {
          const redactedNarrative: EntityPayload = { redacted: true, living_redacted: true };
          if (typeof payload['id'] === 'string') {
            redactedNarrative['id'] = payload['id'];
          }
          if (typeof payload['kind'] === 'string') {
            redactedNarrative['kind'] = payload['kind'];
          }
          return { payload: redactedNarrative, isLivingLinked: true };
        }
        let pattern: RegExp | null;
        if (singleEntity) {
          const combinedText = parsed.data.summary
            ? `${parsed.data.title}\n${parsed.data.summary}\n${parsed.data.body_md}`
            : `${parsed.data.title}\n${parsed.data.body_md}`;
          pattern = isLivingLinked
            ? privacyCtx.getLivingPatternForText(combinedText)
            : privacyCtx.getUnlinkedTextPatternForText(combinedText);
        } else {
          pattern = isLivingLinked ? privacyCtx.getLivingPattern() : privacyCtx.getUnlinkedTextPattern();
        }
        const redacted = redactSingleNarrative(parsed.data, livingIds, pattern, 'public', {
          clone: false,
          unlinkedLivingPattern: pattern,
        });
        return { payload: toEntityPayload(redacted), isLivingLinked };
      }
      // Fail closed on malformed legacy narrative payloads in public mode.
      const safeCopy: EntityPayload = structuredClone(payload);
      delete safeCopy['subject_person_id'];
      safeCopy['person_ids'] = Array.isArray(safeCopy['person_ids'])
        ? safeCopy['person_ids'].filter(
            (pid): pid is string => typeof pid === 'string' && !livingIds.has(pid)
          )
        : [];
      if (typeof safeCopy['title'] === 'string') {
        const pattern = singleEntity
          ? privacyCtx.getLivingPatternForText(safeCopy['title'])
          : privacyCtx.getLivingPattern();
        safeCopy['title'] = scrubLivingNames(safeCopy['title'], pattern);
      } else {
        safeCopy['title'] = 'Living';
      }
      delete safeCopy['summary'];
      safeCopy['body_md'] = '';
      safeCopy['living_redacted'] = true;
      return { payload: safeCopy, isLivingLinked: true };
    }

    if (entityType === 'place') {
      const parsed = safeParseEntityPayload('place', payload);
      if (parsed.success) {
        let pattern: RegExp | null;
        if (singleEntity) {
          const combinedText =
            parsed.data.summary && parsed.data.photo_caption
              ? `${parsed.data.summary}\n${parsed.data.photo_caption}`
              : (parsed.data.summary ?? parsed.data.photo_caption ?? '');
          pattern = privacyCtx.getUnlinkedTextPatternForText(combinedText);
        } else {
          pattern =
            parsed.data.summary || parsed.data.photo_caption ? privacyCtx.getUnlinkedTextPattern() : null;
        }
        return {
          payload: toEntityPayload(scrubPlaceLivingNamesInPlace(parsed.data, pattern)),
          isLivingLinked: false,
        };
      }
      // Fail closed on malformed legacy place payloads in public mode.
      const safeCopy: EntityPayload = structuredClone(payload);
      const placePattern = privacyCtx.getUnlinkedTextPattern() ?? privacyCtx.getLivingPattern();
      if (typeof safeCopy['summary'] === 'string') {
        safeCopy['summary'] = scrubLivingNames(safeCopy['summary'], placePattern);
      } else if (safeCopy['summary'] !== undefined) {
        delete safeCopy['summary'];
      }
      if (typeof safeCopy['photo_caption'] === 'string') {
        safeCopy['photo_caption'] = scrubLivingNames(safeCopy['photo_caption'], placePattern);
      } else if (safeCopy['photo_caption'] !== undefined) {
        delete safeCopy['photo_caption'];
      }
      return { payload: safeCopy, isLivingLinked: false };
    }

    // entityType === 'source'
    const parsed = safeParseEntityPayload('source', payload);
    if (parsed.success) {
      let pattern: RegExp | null;
      if (singleEntity) {
        const parts: string[] = [];
        if (parsed.data.citation) parts.push(parsed.data.citation);
        if (parsed.data.author) parts.push(parsed.data.author);
        if (parsed.data.publisher) parts.push(parsed.data.publisher);
        if (parsed.data.repository) parts.push(parsed.data.repository);
        const combinedText =
          parts.length === 0 ? '' : parts.length === 1 ? (parts[0] ?? '') : parts.join('\n');
        pattern = privacyCtx.getSourceLivingPatternForText(combinedText);
      } else {
        pattern =
          parsed.data.citation || parsed.data.author || parsed.data.publisher || parsed.data.repository
            ? privacyCtx.getSourceLivingPattern()
            : null;
      }
      const redacted = redactSingleSource(parsed.data, pattern, 'public', { clone: false });
      return { payload: toEntityPayload(redacted), isLivingLinked: false };
    }
    // Fail closed on malformed legacy source payloads in public mode.
    const safeCopy: EntityPayload = structuredClone(payload);
    const sourcePattern = privacyCtx.getSourceLivingPattern() ?? privacyCtx.getLivingPattern();
    for (const field of ['citation', 'author', 'publisher', 'repository'] as const) {
      if (typeof safeCopy[field] === 'string') {
        safeCopy[field] = scrubLivingNames(safeCopy[field], sourcePattern);
      } else if (safeCopy[field] !== undefined && safeCopy[field] !== null) {
        delete safeCopy[field];
      }
    }
    return { payload: safeCopy, isLivingLinked: false };
  }

  private async redactEntityForRead(
    entityType: Exclude<EntityType, 'kinship_edge'>,
    rawData: EntityPayload
  ): Promise<EntityPayload> {
    if (entityType === 'person') {
      const parsed = parseEntityPayload('person', rawData);
      const redacted = redactSingleRawPerson(parsed, this.mode, {
        privacy: this.siteConfig.privacy,
        referenceYear: this.clock.currentYear(),
        clone: false,
      });
      return toEntityPayload(redacted);
    }
    if (entityType === 'event') {
      const parsed = parseEntityPayload('event', rawData);
      const privacyCtx = await this.loadLivingPrivacyContext();
      return toEntityPayload(this.redactEventForReadInPlace(parsed, privacyCtx, true).event);
    }
    if (entityType === 'media') {
      const parsed = parseEntityPayload('media', rawData);
      const combinedText = this.mode === 'public' ? collectMediaScrubText(parsed) : '';
      let privacyCtx: LivingPrivacyContext | null = null;
      if (this.stripLivingPortraits) {
        const needsPublicContext = this.mode === 'public' && combinedText.length > 0;
        let livingIds: ReadonlySet<string>;
        let eventsById: Map<string, Pick<RawEvent, 'id' | 'participants'>> | undefined;
        if (parsed.event_id) {
          const [resolvedLivingIds, resolvedEvents] = await Promise.all([
            needsPublicContext
              ? this.loadLivingPrivacyContext().then((ctx) => {
                  privacyCtx = ctx;
                  return ctx.livingIds;
                })
              : this.repository.getLivingPersonIds(),
            this.loadEventsForMediaIds([parsed.event_id]),
          ]);
          livingIds = resolvedLivingIds;
          eventsById = resolvedEvents;
        } else if (needsPublicContext) {
          privacyCtx = await this.loadLivingPrivacyContext();
          livingIds = privacyCtx.livingIds;
        } else {
          livingIds = await this.repository.getLivingPersonIds();
        }
        const check = validateMediaForPrivacy(parsed, livingIds, eventsById);
        if (!check.ok) {
          throw new KinloomHttpError(404, 'NOT_FOUND', `Entity media/${parsed.id} was not found.`);
        }
      }
      if (this.mode === 'public' && combinedText.length > 0) {
        const ctx = privacyCtx ?? (await this.loadLivingPrivacyContext());
        const pattern = ctx.getUnlinkedTextPatternForText(combinedText);
        return toEntityPayload(scrubMediaLivingNamesInPlace(parsed, pattern));
      }
      return toEntityPayload(parsed);
    }
    if (this.mode !== 'public') {
      return structuredClone(rawData);
    }
    if (entityType === 'narrative') {
      const parsed = parseEntityPayload('narrative', rawData);
      const privacyCtx = await this.loadLivingPrivacyContext();
      if (isLivingOnlyNarrative(parsed, privacyCtx.livingIds)) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Entity narrative/${parsed.id} was not found.`);
      }
      const isLivingLinked =
        Boolean(parsed.subject_person_id && privacyCtx.livingIds.has(parsed.subject_person_id)) ||
        parsed.person_ids.some((pid) => privacyCtx.livingIds.has(pid));
      const combinedText = parsed.summary
        ? `${parsed.title}\n${parsed.summary}\n${parsed.body_md}`
        : `${parsed.title}\n${parsed.body_md}`;
      const pattern = isLivingLinked
        ? privacyCtx.getLivingPatternForText(combinedText)
        : privacyCtx.getUnlinkedTextPatternForText(combinedText);
      const redacted = redactSingleNarrative(parsed, privacyCtx.livingIds, pattern, 'public', {
        clone: false,
        unlinkedLivingPattern: pattern,
      });
      return toEntityPayload(redacted);
    }
    if (entityType === 'place') {
      const parsed = parseEntityPayload('place', rawData);
      if (!parsed.summary && !parsed.photo_caption) {
        return toEntityPayload(parsed);
      }
      const privacyCtx = await this.loadLivingPrivacyContext();
      const combinedText =
        parsed.summary && parsed.photo_caption
          ? `${parsed.summary}\n${parsed.photo_caption}`
          : (parsed.summary ?? parsed.photo_caption ?? '');
      const pattern = privacyCtx.getUnlinkedTextPatternForText(combinedText);
      return toEntityPayload(scrubPlaceLivingNamesInPlace(parsed, pattern));
    }
    // entityType === 'source'
    const parsed = parseEntityPayload('source', rawData);
    const parts: string[] = [];
    if (parsed.citation) parts.push(parsed.citation);
    if (parsed.author) parts.push(parsed.author);
    if (parsed.publisher) parts.push(parsed.publisher);
    if (parsed.repository) parts.push(parsed.repository);
    if (parts.length === 0) {
      return toEntityPayload(parsed);
    }
    const privacyCtx = await this.loadLivingPrivacyContext();
    const combinedText = parts.length === 1 ? (parts[0] ?? '') : parts.join('\n');
    const pattern = privacyCtx.getSourceLivingPatternForText(combinedText);
    const redacted = redactSingleSource(parsed, pattern, 'public', { clone: false });
    return toEntityPayload(redacted);
  }

  private applyExportPrivacy(
    collections: Pick<ExtractedSnapshotCollections, 'people' | 'events' | 'media'>
  ): {
    redactedPeople: RawPerson[];
    redactedEvents: RawEvent[];
    redactedMedia: ExtractedSnapshotCollections['media'];
  } {
    const privacy = this.siteConfig.privacy;
    const referenceYear = this.clock.currentYear();
    const hasMedia = collections.media.length > 0;
    const livingIds = new Set<string>();
    const peopleById = hasMedia ? new Map<string, RawPerson>() : undefined;
    const people = collections.people;

    // Collections come directly from extractCollectionsFromEntityRows and are owned exclusively
    // by exportYaml, so living records can be redacted in place without cloning deceased records.
    for (let i = 0; i < people.length; i += 1) {
      const person = people[i];
      if (!person) {
        continue;
      }
      const isLiving = resolveEffectiveLiving(person, privacy, referenceYear);
      if (isLiving) {
        livingIds.add(person.id);
        redactSingleRawPerson(person, 'private', {
          privacy,
          referenceYear,
          clone: false,
          isLiving: true,
        });
      }
      if (peopleById !== undefined) {
        peopleById.set(person.id, person);
      }
    }

    const stripLivingPortraits = privacy.stripLivingPortraits;
    const events = collections.events;
    const trackLivingEvents = hasMedia && stripLivingPortraits && livingIds.size > 0;
    const livingEventsById = trackLivingEvents
      ? new Map<string, Pick<RawEvent, 'id' | 'participants'>>()
      : undefined;

    if (livingIds.size > 0) {
      for (let i = 0; i < events.length; i += 1) {
        const event = events[i];
        if (!event) {
          continue;
        }
        const participants = event.participants;
        let hasLivingParticipant = false;
        for (let j = 0; j < participants.length; j += 1) {
          const pt = participants[j];
          if (pt && livingIds.has(pt.person_id)) {
            hasLivingParticipant = true;
            break;
          }
        }
        if (hasLivingParticipant) {
          applyLivingEventWriteRedactionInPlace(event, privacy);
          if (livingEventsById !== undefined) {
            livingEventsById.set(event.id, event);
          }
        }
      }
    }

    const redactedMedia =
      hasMedia && peopleById !== undefined
        ? filterMediaForPrivacy(collections.media, peopleById, livingEventsById, {
            cloneInputs: false,
            stripLivingPortraits,
          })
        : [];

    return { redactedPeople: people, redactedEvents: events, redactedMedia };
  }
}

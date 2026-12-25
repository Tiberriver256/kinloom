/**
 * Pure, zero-Zod, fail-closed Weekly Digest compiler for `@kinloom/core`.
 *
 * Implements:
 * - Fail-closed living-person privacy wall (always compiled against a `'public'`-mode
 *   `ArchiveBundle` with compile-time `resolveEffectiveLiving` + hardened `LivingTextGuard`).
 * - Anti-noise aggregation (hard exclusions, revert targeting, same-window create-then-delete
 *   cancellation, steward review gate, chunked `batch_group_id` deduplication, standalone
 *   web-edit coalescing, volume budgets, empty-week suppression, humanized attribution, and
 *   duplicate-event warnings).
 */

import { extractUpcomingMilestones, type UpcomingDigestMilestone } from '../calendar/extractMilestones.js';
import type {
  DiscussionEntityType,
  DiscussionThreadKind,
  DiscussionThreadStatus,
} from '../discussions/schemas.js';
import type { StoredDiscussionThreadWithComments } from '../discussions/store.js';
import { fastLocaleCompare } from '../fastCompare.js';
import {
  type CompiledLivingNameMatcher,
  collectLivingNameHitsWithMatcher,
  compileLivingNameMatcher,
  type LivingNamePerson,
} from '../privacy/livingNameMatcher.js';
import {
  escapeLivingNameRegExp,
  resolveEffectiveLiving,
  validateMediaForPrivacy,
} from '../privacy/policy.js';
import {
  type DuplicateEventWarning,
  detectDuplicateEventWarnings,
  type FeedGroupLike,
  formatRevisionFieldLabel,
} from '../recentChanges/fieldReportFormatter.js';
import { computeEntityDiff } from '../revisions.js';
import {
  CHANGE_KIND_DIGEST_SECTIONS,
  type ChangeKind,
  inferLegacyBatchChangeKind,
  inferLegacyChangeKind,
} from '../schemas/changeKind.js';
import type { KinloomSiteConfig, PrivacyConfig } from '../schemas/config.js';
import type {
  ArchiveBundle,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';
import type {
  EntityPayload,
  RevisionBatchMeta,
  RevisionRecord,
  StewardReviewStamp,
} from '../schemas/revisions.js';

export const DIGEST_SECTION_KINDS = ['addition', 'story', 'research', 'fix'] as const;
export type DigestSectionKind = (typeof DIGEST_SECTION_KINDS)[number];

export const MAX_BULLETS_PER_SECTION = 5;
export const MAX_TOTAL_BULLETS = 15;
export const MAX_LINKED_RECORDS_PER_BULLET = 3;
export const MAX_DIGEST_DISCUSSION_ITEMS = 5;

export type DigestTriggerKind = 'scheduled' | 'manual' | 'manual_force';
export type AgentBatchPolicy = 'require_review' | 'include_all';

export type DigestExcludedReason =
  | 'withheld_privacy'
  | 'system_seed'
  | 'chore'
  | 'reverted'
  | 'create_delete_cancelled'
  | 'previously_included'
  | 'unreviewed_agent'
  | 'outside_window';

export interface LivingGuardMatchOptions {
  /** Deceased person IDs touched by the same batch/item for homonymous given_name disambiguation. */
  readonly touchedDeceasedPersonIds?: ReadonlySet<string> | undefined;
}

export interface LivingTextGuard {
  readonly livingPersonIds: ReadonlySet<string>;
  readonly livingSlugs: ReadonlySet<string>;
  readonly matcher: CompiledLivingNameMatcher;
  readonly foldedMatcher: CompiledLivingNameMatcher;
  matches(text: string, options?: LivingGuardMatchOptions): boolean;
}

export interface BuildLivingTextGuardInput {
  readonly rawPeople: readonly RawPerson[];
  readonly privacy?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear: number;
}

export interface DigestLinkedRecord {
  readonly entityType: 'person' | 'narrative' | 'place' | 'source';
  readonly entityId: string;
  readonly label: string;
  readonly path: string;
}

export interface DigestBullet {
  readonly id: string;
  readonly kind: DigestSectionKind;
  readonly title: string;
  readonly notes: string | null;
  readonly attribution: string;
  readonly authorType: 'human' | 'agent';
  readonly createdAt: string;
  readonly effectiveAt: string;
  readonly batchIds: readonly string[];
  readonly revisionIds: readonly number[];
  readonly distinctPeopleCount: number;
  readonly linkedRecords: readonly DigestLinkedRecord[];
  readonly extraLinkedRecordCount: number;
}

export interface DigestSection {
  readonly kind: DigestSectionKind;
  readonly heading: string;
  readonly bullets: readonly DigestBullet[];
  readonly totalCount: number;
  readonly overflowCount: number;
  readonly overflowLabel: string | null;
  readonly overflowPath: string | null;
}

export interface DigestDiscussionItem {
  readonly threadId: string;
  readonly threadKind: DiscussionThreadKind;
  readonly status: DiscussionThreadStatus;
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly title: string;
  readonly summary: string | null;
  readonly attribution: string;
  readonly replyCount: number;
  readonly updatedAt: string;
  readonly path: string;
  readonly isLivingRedacted: boolean;
}

export interface DigestDiscussionSection {
  readonly heading: string;
  readonly items: readonly DigestDiscussionItem[];
  readonly totalCount: number;
  readonly openResearchCount: number;
  readonly activeDiscussionCount: number;
  readonly overflowCount: number;
  readonly overflowLabel: string | null;
  readonly overflowPath: string | null;
}

export interface DigestExcludedSummary {
  privacy: number;
  system_seed: number;
  chore: number;
  reverted: number;
  create_delete_cancelled: number;
  previously_included: number;
  unreviewed_agent: number;
  outside_window: number;
}

export interface DigestExcludedItem {
  readonly id: string;
  readonly reason: DigestExcludedReason;
}

export interface HeldUnreviewedBatch {
  readonly batch_id: string;
  readonly batch_group_id: string | null;
  readonly change_kind: DigestSectionKind;
  readonly title: string;
  readonly author_name: string;
  readonly created_at: string;
  readonly revision_count: number;
  readonly review_path: string;
}

export interface CompileWeeklyDigestInput {
  readonly publicBundle: ArchiveBundle;
  readonly rawPeople: readonly RawPerson[];
  readonly rawEvents?: readonly RawEvent[] | undefined;
  readonly rawNarratives?: readonly Narrative[] | undefined;
  readonly rawMedia?: readonly MediaItem[] | undefined;
  readonly rawPlaces?: readonly Place[] | undefined;
  readonly rawSources?: readonly SourceRecord[] | undefined;
  readonly siteConfig: Pick<KinloomSiteConfig, 'site' | 'privacy'>;
  readonly referenceYear: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly dateRangeLabel?: string | undefined;
  readonly revisions: readonly RevisionRecord[];
  readonly batchesById: ReadonlyMap<string, RevisionBatchMeta> | Readonly<Record<string, RevisionBatchMeta>>;
  readonly previouslyIncludedBatchIds?: ReadonlySet<string> | readonly string[] | undefined;
  readonly triggerKind?: DigestTriggerKind | undefined;
  readonly agentBatchPolicy?: AgentBatchPolicy | undefined;
  readonly livingGuard?: LivingTextGuard | undefined;
  readonly customSubject?: string | undefined;
  /** Optional raw discussion threads updated in the digest window (privacy-filtered by `LivingTextGuard`). */
  readonly discussionThreads?: readonly StoredDiscussionThreadWithComments[] | undefined;
}

export interface CompiledWeeklyDigest {
  readonly subject: string;
  readonly subjectFallbackUsed: boolean;
  readonly dateRange: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly isEmpty: boolean;
  readonly totalSubstantiveItems: number;
  readonly totalVisibleBullets: number;
  readonly sections: readonly DigestSection[];
  readonly includedBatchIds: readonly string[];
  readonly excluded_summary: Readonly<DigestExcludedSummary>;
  readonly excluded_items: readonly DigestExcludedItem[];
  readonly held_unreviewed_batches: readonly HeldUnreviewedBatch[];
  readonly duplicate_event_warnings: readonly DuplicateEventWarning[];
  readonly upcomingMilestones?: readonly UpcomingDigestMilestone[];
  readonly discussionActivity?: DigestDiscussionSection | undefined;
}

const FOLD_PUNCTUATION_RE = /['’‘`\-–—_/]+/g;
const COMBINING_MARKS_RE = /\p{Mn}+/gu;
const WHITESPACE_RE = /\s+/g;

const LINK_TYPE_PRIORITY: Readonly<Record<DigestLinkedRecord['entityType'], number>> = {
  person: 0,
  narrative: 1,
  place: 2,
  source: 3,
};

const OVERFLOW_NOUN_BY_SECTION: Readonly<
  Record<DigestSectionKind, { readonly singular: string; readonly plural: string }>
> = {
  addition: { singular: 'new addition', plural: 'new additions' },
  story: { singular: 'story update', plural: 'story updates' },
  research: { singular: 'research update', plural: 'research updates' },
  fix: { singular: 'correction', plural: 'corrections' },
};

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Normalizes text for living-name privacy scanning:
 * NFKD decomposition -> combining diacritic stripping -> punctuation-to-space folding
 * (`'`, `’`, `-`, `_`, `/` -> `' '`) -> whitespace collapse -> lowercase.
 */
export function normalizeTextForLivingGuard(value: string): string {
  return value
    .normalize('NFKD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(FOLD_PUNCTUATION_RE, ' ')
    .replace(WHITESPACE_RE, ' ')
    .trim()
    .toLowerCase();
}

function buildTokenBoundaryRegex(tokens: readonly string[]): RegExp | null {
  const unique = [...new Set(tokens.filter((t) => t.length > 0))].toSorted(
    (a, b) => b.length - a.length || fastLocaleCompare(a, b)
  );
  if (unique.length === 0) {
    return null;
  }
  const body = unique.map((token) => escapeLivingNameRegExp(token)).join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, 'iu');
}

function isPlaceholderLivingName(normalized: string): boolean {
  return normalized.length === 0 || normalized === 'living';
}

function toFoldedLivingNamePerson(person: RawPerson): LivingNamePerson {
  return {
    full_name: normalizeTextForLivingGuard(person.full_name),
    given_name: normalizeTextForLivingGuard(person.given_name),
    surname: normalizeTextForLivingGuard(person.surname),
    alt_names: person.alt_names.map((alt) => normalizeTextForLivingGuard(alt)),
    birth_edtf: person.birth_edtf,
  };
}

/**
 * Builds a hardened, fail-closed {@link LivingTextGuard} from raw people records.
 *
 * Uses `resolveEffectiveLiving` + `compileLivingNameMatcher` + NFKD diacritic stripping +
 * punctuation-to-space folding + `alt_names` + `given_name` (`length >= 3`, fail-closed
 * when ambiguous against deceased homonymous ancestors).
 */
export function buildLivingTextGuard(input: BuildLivingTextGuardInput): LivingTextGuard {
  const { rawPeople, privacy, referenceYear } = input;
  const livingPeople: RawPerson[] = [];
  const deceasedPeople: RawPerson[] = [];
  const livingPersonIds = new Set<string>();
  const livingSlugs = new Set<string>();

  for (const person of rawPeople) {
    if (resolveEffectiveLiving(person, privacy, referenceYear)) {
      livingPeople.push(person);
      livingPersonIds.add(person.id);
      const slug = person.slug.trim();
      if (slug.length > 0) {
        livingSlugs.add(slug);
      }
    } else {
      deceasedPeople.push(person);
    }
  }

  const matcher = compileLivingNameMatcher(livingPeople, deceasedPeople, { referenceYear });
  const foldedMatcher = compileLivingNameMatcher(
    livingPeople.map(toFoldedLivingNamePerson),
    deceasedPeople.map(toFoldedLivingNamePerson),
    { referenceYear }
  );

  const rawIdentifiers: string[] = [];
  const foldedIdentifiers: string[] = [];
  const livingFullAndAltSet = new Set<string>();
  const livingGivenNames = new Set<string>();

  for (const person of livingPeople) {
    const trimmedId = person.id.trim();
    rawIdentifiers.push(trimmedId);
    const foldedId = normalizeTextForLivingGuard(trimmedId);
    if (foldedId.length >= 3) {
      foldedIdentifiers.push(foldedId);
    }
    const slug = person.slug.trim();
    if (slug.length > 0) {
      rawIdentifiers.push(slug);
      const foldedSlug = normalizeTextForLivingGuard(slug);
      if (!isPlaceholderLivingName(foldedSlug) && foldedSlug.length >= 3) {
        foldedIdentifiers.push(foldedSlug);
      }
    }

    const foldedFull = normalizeTextForLivingGuard(person.full_name);
    if (!isPlaceholderLivingName(foldedFull) && foldedFull.length >= 3) {
      livingFullAndAltSet.add(foldedFull);
    }

    for (const alt of person.alt_names) {
      const foldedAlt = normalizeTextForLivingGuard(alt);
      if (!isPlaceholderLivingName(foldedAlt) && foldedAlt.length >= 3) {
        livingFullAndAltSet.add(foldedAlt);
      }
    }

    const foldedGiven = normalizeTextForLivingGuard(person.given_name);
    if (!isPlaceholderLivingName(foldedGiven)) {
      if (foldedGiven.length >= 3) {
        livingGivenNames.add(foldedGiven);
      }
      const firstToken = foldedGiven.split(' ')[0] ?? '';
      if (!isPlaceholderLivingName(firstToken) && firstToken.length >= 3) {
        livingGivenNames.add(firstToken);
      }
    }
  }

  // Only allow disambiguating a touched deceased ancestor's full_name when that full_name
  // does NOT collide with any living person's full_name or alt_names (fail-closed on homonyms).
  const safeDeceasedFullNameById = new Map<string, string>();
  for (const person of deceasedPeople) {
    const foldedFull = normalizeTextForLivingGuard(person.full_name);
    if (
      !isPlaceholderLivingName(foldedFull) &&
      foldedFull.length >= 3 &&
      !livingFullAndAltSet.has(foldedFull)
    ) {
      safeDeceasedFullNameById.set(person.id, foldedFull);
    }
  }

  const rawIdentifierRegex = buildTokenBoundaryRegex(rawIdentifiers);
  const foldedIdentifierRegex = buildTokenBoundaryRegex(foldedIdentifiers);
  const livingFullAndAltRegex = buildTokenBoundaryRegex([...livingFullAndAltSet]);
  const livingGivenNameRegex = buildTokenBoundaryRegex([...livingGivenNames]);

  return {
    livingPersonIds,
    livingSlugs,
    matcher,
    foldedMatcher,
    matches(text: string, options?: LivingGuardMatchOptions): boolean {
      if (!text || text.trim().length === 0) {
        return false;
      }
      const folded = normalizeTextForLivingGuard(text);
      if (rawIdentifierRegex?.test(text)) {
        return true;
      }
      if (foldedIdentifierRegex && folded.length > 0 && foldedIdentifierRegex.test(folded)) {
        return true;
      }
      if (livingFullAndAltRegex && folded.length > 0 && livingFullAndAltRegex.test(folded)) {
        return true;
      }
      if (collectLivingNameHitsWithMatcher(matcher, [{ location: 'raw', text }]).length > 0) {
        return true;
      }
      if (
        folded.length > 0 &&
        collectLivingNameHitsWithMatcher(foldedMatcher, [{ location: 'folded', text: folded }]).length > 0
      ) {
        return true;
      }
      if (livingGivenNameRegex && folded.length > 0) {
        let candidateText = folded;
        const touchedDeceased = options?.touchedDeceasedPersonIds;
        if (touchedDeceased && touchedDeceased.size > 0) {
          const safeDeceasedNames: string[] = [];
          for (const deceasedId of touchedDeceased) {
            const safeName = safeDeceasedFullNameById.get(deceasedId);
            if (safeName) {
              safeDeceasedNames.push(safeName);
            }
          }
          if (safeDeceasedNames.length > 0) {
            const sortedNames = [...new Set(safeDeceasedNames)].toSorted(
              (a, b) => b.length - a.length || fastLocaleCompare(a, b)
            );
            const maskRegex = new RegExp(
              `(?<![\\p{L}\\p{N}_])(?:${sortedNames.map((n) => escapeLivingNameRegExp(n)).join('|')})(?![\\p{L}\\p{N}_])`,
              'giu'
            );
            candidateText = candidateText.replace(maskRegex, ' ');
          }
        }
        if (livingGivenNameRegex.test(candidateText)) {
          return true;
        }
      }
      return false;
    },
  };
}

function formatUtcIsoDateShort(iso: string): { month: string; day: number; year: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const month = MONTH_ABBR[monthIdx];
  if (!month || !Number.isInteger(day) || day < 1 || day > 31) {
    return null;
  }
  return { month, day, year };
}

export function formatDigestDateRange(windowStart: string, windowEnd: string): string {
  const start = formatUtcIsoDateShort(windowStart);
  const end = formatUtcIsoDateShort(windowEnd);
  if (!start || !end) {
    return `${windowStart.slice(0, 10)} – ${windowEnd.slice(0, 10)}`;
  }
  if (start.year === end.year) {
    if (start.month === end.month && start.day === end.day) {
      return `${end.month} ${end.day}, ${end.year}`;
    }
    return `${start.month} ${start.day} – ${end.month} ${end.day}, ${end.year}`;
  }
  return `${start.month} ${start.day}, ${start.year} – ${end.month} ${end.day}, ${end.year}`;
}

function isDigestSectionKind(kind: ChangeKind | null | undefined): kind is DigestSectionKind {
  return kind === 'addition' || kind === 'story' || kind === 'research' || kind === 'fix';
}

function maxIsoTimestamp(a: string, b: string | null | undefined): string {
  if (!b) {
    return a;
  }
  return b > a ? b : a;
}

function maxIsoInList(values: readonly string[]): string {
  let latest = '';
  for (const val of values) {
    if (val > latest) {
      latest = val;
    }
  }
  return latest;
}

function extractStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

function extractEventParticipantIds(payload: EntityPayload | null | undefined): string[] {
  if (!payload || !Array.isArray(payload['participants'])) {
    return [];
  }
  const out: string[] = [];
  for (const raw of payload['participants']) {
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const pid = (raw as Record<string, unknown>)['person_id'];
      if (typeof pid === 'string' && pid.trim().length > 0) {
        out.push(pid.trim());
      }
    }
  }
  return out;
}

function extractMediaFromPayload(
  entityId: string,
  payload: EntityPayload | null | undefined
): Pick<MediaItem, 'id' | 'person_id' | 'person_ids' | 'event_id'> | null {
  if (!payload) {
    return null;
  }
  const personId = typeof payload['person_id'] === 'string' ? payload['person_id'] : null;
  const personIds = extractStringArray(payload['person_ids']);
  const eventId = typeof payload['event_id'] === 'string' ? payload['event_id'] : null;
  return {
    id: entityId,
    person_id: personId,
    person_ids: personIds.length > 0 ? personIds : undefined,
    event_id: eventId,
  };
}

function extractMediaTextSurfaces(payload: EntityPayload | null | undefined): string[] {
  if (!payload) {
    return [];
  }
  const out: string[] = [];
  for (const key of ['caption', 'title']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      out.push(val.trim());
    }
  }
  return out;
}

function extractMediaStorageKeys(payload: EntityPayload | null | undefined): string[] {
  if (!payload) {
    return [];
  }
  const out: string[] = [];
  for (const key of ['file', 'filename', 'thumb_file']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      out.push(val.trim());
    }
  }
  return out;
}

function formatHumanAttribution(
  authorType: 'human' | 'agent',
  authorName: string,
  reviewerName: string | null
): string {
  if (authorType === 'agent') {
    const cleanedReviewer = reviewerName?.trim() ?? '';
    return cleanedReviewer.length > 0
      ? `Archive Research Assistant (reviewed by ${cleanedReviewer})`
      : 'Archive Research Assistant';
  }
  const trimmed = authorName.trim();
  return trimmed.length > 0 ? trimmed : 'Family Member';
}

function joinTwoOrOne(items: readonly string[]): string {
  return items.length === 2 ? `${items[0]} and ${items[1]}` : (items[0] ?? '');
}

function pickLatestReview(
  stamps: readonly (StewardReviewStamp | null | undefined)[]
): StewardReviewStamp | null {
  let latest: StewardReviewStamp | null = null;
  for (const stamp of stamps) {
    if (stamp && (!latest || stamp.reviewed_at > latest.reviewed_at)) {
      latest = stamp;
    }
  }
  return latest;
}

function getBatchReviewFromRevisions(revisions: readonly RevisionRecord[]): StewardReviewStamp | null {
  const explicit = revisions.find((r) => r.review?.target_kind === 'batch')?.review ?? null;
  if (explicit) {
    return explicit;
  }
  if (revisions.length > 0 && revisions.every((r) => Boolean(r.review))) {
    return pickLatestReview(revisions.map((r) => r.review));
  }
  return null;
}

function normalizeBatchesMap(
  input: ReadonlyMap<string, RevisionBatchMeta> | Readonly<Record<string, RevisionBatchMeta>>
): Map<string, RevisionBatchMeta> {
  if (input instanceof Map) {
    return new Map(input);
  }
  return new Map(Object.entries(input));
}

function normalizeStringSet(input: ReadonlySet<string> | readonly string[] | undefined): Set<string> {
  if (!input) {
    return new Set();
  }
  return new Set(input);
}

interface CandidateDigestItem {
  readonly id: string;
  readonly kind: DigestSectionKind;
  readonly title: string;
  readonly notes: string | null;
  readonly authorType: 'human' | 'agent';
  readonly authorName: string;
  readonly reviewerName: string | null;
  readonly createdAt: string;
  readonly effectiveAt: string;
  readonly batchIds: readonly string[];
  readonly revisions: readonly RevisionRecord[];
  readonly standaloneSummaries: readonly string[];
}

interface ClearedDigestItem {
  readonly bullet: DigestBullet;
  readonly feedGroup: FeedGroupLike;
}

/**
 * Pure, deterministic, fail-closed Weekly Digest compiler.
 */
export function compileWeeklyDigest(input: CompileWeeklyDigestInput): CompiledWeeklyDigest {
  if (input.publicBundle.meta.build_mode !== 'public') {
    throw new Error(
      `compileWeeklyDigest requires a 'public'-mode ArchiveBundle (received '${input.publicBundle.meta.build_mode}').`
    );
  }

  const triggerKind: DigestTriggerKind = input.triggerKind ?? 'scheduled';
  const agentBatchPolicy: AgentBatchPolicy = input.agentBatchPolicy ?? 'require_review';
  const batchesById = normalizeBatchesMap(input.batchesById);
  const previouslyIncluded = normalizeStringSet(input.previouslyIncludedBatchIds);
  const dateRange = input.dateRangeLabel?.trim() || formatDigestDateRange(input.windowStart, input.windowEnd);

  const excluded_summary: DigestExcludedSummary = {
    privacy: 0,
    system_seed: 0,
    chore: 0,
    reverted: 0,
    create_delete_cancelled: 0,
    previously_included: 0,
    unreviewed_agent: 0,
    outside_window: 0,
  };
  const excluded_items: DigestExcludedItem[] = [];
  const held_unreviewed_batches: HeldUnreviewedBatch[] = [];

  // 1. Compute effective living people & build livingGuard
  const effectiveLivingPersonIds = new Set<string>();
  for (const rawPerson of input.rawPeople) {
    if (resolveEffectiveLiving(rawPerson, input.siteConfig.privacy, input.referenceYear)) {
      effectiveLivingPersonIds.add(rawPerson.id);
    }
  }
  for (const bundlePerson of input.publicBundle.people) {
    if (
      bundlePerson.is_living ||
      resolveEffectiveLiving(bundlePerson, input.siteConfig.privacy, input.referenceYear)
    ) {
      effectiveLivingPersonIds.add(bundlePerson.id);
    }
  }

  const livingGuard =
    input.livingGuard ??
    buildLivingTextGuard({
      rawPeople: input.rawPeople,
      privacy: input.siteConfig.privacy,
      referenceYear: input.referenceYear,
    });

  // 2. Build pre-redaction event, narrative, and media maps for fail-closed living detection
  const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
  const effectiveLivingEventIds = new Set<string>();
  const registerEvent = (ev: Pick<RawEvent, 'id' | 'participants'>) => {
    const existing = eventsById.get(ev.id);
    if (!existing) {
      eventsById.set(ev.id, ev);
    }
    if (ev.participants.some((pt) => effectiveLivingPersonIds.has(pt.person_id))) {
      effectiveLivingEventIds.add(ev.id);
    }
  };
  for (const ev of input.rawEvents ?? []) {
    registerEvent(ev);
  }
  for (const ev of input.publicBundle.events) {
    registerEvent(ev);
  }
  for (const rev of input.revisions) {
    if (rev.entity_type !== 'event') {
      continue;
    }
    const pIds = [
      ...extractEventParticipantIds(rev.after_json),
      ...extractEventParticipantIds(rev.before_json),
    ];
    if (pIds.length > 0 && !eventsById.has(rev.entity_id)) {
      eventsById.set(rev.entity_id, {
        id: rev.entity_id,
        participants: pIds.map((person_id) => ({ person_id, role: 'participant' })),
      });
    }
    if (pIds.some((pid) => effectiveLivingPersonIds.has(pid))) {
      effectiveLivingEventIds.add(rev.entity_id);
    }
  }

  const effectiveLivingNarrativeIds = new Set<string>();
  const registerNarrative = (n: Pick<Narrative, 'id' | 'subject_person_id' | 'person_ids'>) => {
    if (
      (n.subject_person_id && effectiveLivingPersonIds.has(n.subject_person_id)) ||
      n.person_ids.some((pid) => effectiveLivingPersonIds.has(pid))
    ) {
      effectiveLivingNarrativeIds.add(n.id);
    }
  };
  for (const n of input.rawNarratives ?? []) {
    registerNarrative(n);
  }
  for (const n of input.publicBundle.narratives ?? []) {
    registerNarrative(n);
  }
  for (const rev of input.revisions) {
    if (rev.entity_type !== 'narrative') {
      continue;
    }
    for (const payload of [rev.after_json, rev.before_json]) {
      if (!payload) {
        continue;
      }
      const subj = typeof payload['subject_person_id'] === 'string' ? payload['subject_person_id'] : null;
      const pids = extractStringArray(payload['person_ids']);
      if (
        (subj && effectiveLivingPersonIds.has(subj)) ||
        pids.some((pid) => effectiveLivingPersonIds.has(pid))
      ) {
        effectiveLivingNarrativeIds.add(rev.entity_id);
      }
    }
  }

  const mediaById = new Map<string, MediaItem>();
  const effectiveLivingMediaIds = new Set<string>();
  const rawMediaStorageKeys = new Set<string>();
  const registerMedia = (m: MediaItem) => {
    if (!mediaById.has(m.id)) {
      mediaById.set(m.id, m);
    }
    rawMediaStorageKeys.add(m.file.trim());
    if (m.thumb_file && m.thumb_file.trim().length > 0) {
      rawMediaStorageKeys.add(m.thumb_file.trim());
    }
    const check = validateMediaForPrivacy(m, effectiveLivingPersonIds, eventsById);
    if (!check.ok) {
      effectiveLivingMediaIds.add(m.id);
    }
  };
  for (const m of input.rawMedia ?? []) {
    registerMedia(m);
  }
  for (const m of input.publicBundle.media ?? []) {
    registerMedia(m);
  }
  for (const rev of input.revisions) {
    if (rev.entity_type !== 'media') {
      continue;
    }
    for (const payload of [rev.after_json, rev.before_json]) {
      for (const key of extractMediaStorageKeys(payload)) {
        rawMediaStorageKeys.add(key);
      }
      const mediaSlice = extractMediaFromPayload(rev.entity_id, payload);
      if (mediaSlice) {
        const check = validateMediaForPrivacy(mediaSlice, effectiveLivingPersonIds, eventsById);
        if (!check.ok) {
          effectiveLivingMediaIds.add(rev.entity_id);
        }
      }
    }
  }

  const effectiveLivingPlaceIds = new Set<string>();
  const effectiveLivingSourceIds = new Set<string>();
  const recordReferencesLivingPerson = (payload: Record<string, unknown> | null | undefined): boolean => {
    if (!payload) {
      return false;
    }
    const singlePersonId = payload['person_id'];
    if (typeof singlePersonId === 'string' && effectiveLivingPersonIds.has(singlePersonId.trim())) {
      return true;
    }
    const arrayPersonIds = extractStringArray(payload['person_ids']);
    return arrayPersonIds.some((pid) => effectiveLivingPersonIds.has(pid.trim()));
  };
  for (const place of input.rawPlaces ?? []) {
    if (recordReferencesLivingPerson(place as unknown as Record<string, unknown>)) {
      effectiveLivingPlaceIds.add(place.id);
    }
  }
  for (const place of input.publicBundle.places ?? []) {
    if (recordReferencesLivingPerson(place as unknown as Record<string, unknown>)) {
      effectiveLivingPlaceIds.add(place.id);
    }
  }
  for (const source of input.rawSources ?? []) {
    if (recordReferencesLivingPerson(source as unknown as Record<string, unknown>)) {
      effectiveLivingSourceIds.add(source.id);
    }
  }
  for (const source of input.publicBundle.sources ?? []) {
    if (recordReferencesLivingPerson(source as unknown as Record<string, unknown>)) {
      effectiveLivingSourceIds.add(source.id);
    }
  }
  for (const rev of input.revisions) {
    if (rev.entity_type !== 'place' && rev.entity_type !== 'source') {
      continue;
    }
    for (const payload of [rev.after_json, rev.before_json]) {
      if (recordReferencesLivingPerson(payload)) {
        if (rev.entity_type === 'place') {
          effectiveLivingPlaceIds.add(rev.entity_id);
        } else {
          effectiveLivingSourceIds.add(rev.entity_id);
        }
      }
    }
  }

  // 3. Build current publicBundle presence set and public entity link lookup
  const currentBundleEntityKeys = new Set<string>();
  const publicLinkByKey = new Map<string, DigestLinkedRecord>();

  for (const p of input.publicBundle.people) {
    currentBundleEntityKeys.add(`person:${p.id}`);
    if (
      !effectiveLivingPersonIds.has(p.id) &&
      !p.is_living &&
      p.full_name.trim().length > 0 &&
      p.full_name.trim().toLowerCase() !== 'living'
    ) {
      publicLinkByKey.set(`person:${p.id}`, {
        entityType: 'person',
        entityId: p.id,
        label: p.full_name.trim(),
        path: `/person/${p.slug}`,
      });
    }
  }
  for (const ev of input.publicBundle.events) {
    currentBundleEntityKeys.add(`event:${ev.id}`);
  }
  for (const pl of input.publicBundle.places) {
    currentBundleEntityKeys.add(`place:${pl.id}`);
    publicLinkByKey.set(`place:${pl.id}`, {
      entityType: 'place',
      entityId: pl.id,
      label: pl.name.trim(),
      path: `/places/${pl.slug}`,
    });
  }
  for (const src of input.publicBundle.sources) {
    currentBundleEntityKeys.add(`source:${src.id}`);
    publicLinkByKey.set(`source:${src.id}`, {
      entityType: 'source',
      entityId: src.id,
      label: src.citation.trim(),
      path: `/sources/${encodeURIComponent(src.id)}`,
    });
  }
  for (const m of input.publicBundle.media ?? []) {
    currentBundleEntityKeys.add(`media:${m.id}`);
  }
  for (const n of input.publicBundle.narratives ?? []) {
    currentBundleEntityKeys.add(`narrative:${n.id}`);
    if (!effectiveLivingNarrativeIds.has(n.id) && n.title.trim().length > 0) {
      publicLinkByKey.set(`narrative:${n.id}`, {
        entityType: 'narrative',
        entityId: n.id,
        label: n.title.trim(),
        path: `/stories/${n.slug}`,
      });
    }
  }

  // 4. Identify reverted revision targets and same-window create-then-delete cancellations
  const revertedTargetIds = new Set<number>();
  for (const rev of input.revisions) {
    if (rev.reverted_revision_id !== null && rev.reverted_revision_id !== undefined) {
      revertedTargetIds.add(rev.reverted_revision_id);
    }
  }

  const createdInWindowKeys = new Set<string>();
  const deletedInWindowKeys = new Set<string>();
  for (const rev of input.revisions) {
    if (rev.action === 'revert' || revertedTargetIds.has(rev.revision_id)) {
      continue;
    }
    const entityKey = `${rev.entity_type}:${rev.entity_id}`;
    if (rev.action === 'create') {
      createdInWindowKeys.add(entityKey);
    } else if (rev.action === 'delete') {
      deletedInWindowKeys.add(entityKey);
    }
  }

  const isKnownLivingEntityKey = (entityKey: string): boolean => {
    const colonIdx = entityKey.indexOf(':');
    const entityType = entityKey.slice(0, colonIdx);
    const entityId = entityKey.slice(colonIdx + 1);
    if (entityType === 'person') return effectiveLivingPersonIds.has(entityId);
    if (entityType === 'event') return effectiveLivingEventIds.has(entityId);
    if (entityType === 'narrative') return effectiveLivingNarrativeIds.has(entityId);
    if (entityType === 'media') return effectiveLivingMediaIds.has(entityId);
    return false;
  };

  const cancelledEntityKeys = new Set<string>();
  for (const entityKey of createdInWindowKeys) {
    if (isKnownLivingEntityKey(entityKey)) {
      continue;
    }
    if (entityKey.startsWith('kinship_edge:')) {
      if (deletedInWindowKeys.has(entityKey)) {
        cancelledEntityKeys.add(entityKey);
      }
    } else if (!currentBundleEntityKeys.has(entityKey)) {
      cancelledEntityKeys.add(entityKey);
    }
  }

  // 5. Filter individual revisions for hard exclusions and split into batched vs standalone
  const batchedRevisionsByBatchId = new Map<string, RevisionRecord[]>();
  const standaloneRevisions: RevisionRecord[] = [];
  const rawKinshipEdgeIds = new Set<string>();

  for (const rev of input.revisions) {
    if (rev.entity_type === 'kinship_edge') {
      rawKinshipEdgeIds.add(rev.entity_id);
    }
    if (rev.author_type === 'system_seed') {
      excluded_summary.system_seed += 1;
      excluded_items.push({ id: `rev:${rev.revision_id}`, reason: 'system_seed' });
      continue;
    }
    if (rev.action === 'revert' || revertedTargetIds.has(rev.revision_id)) {
      excluded_summary.reverted += 1;
      excluded_items.push({ id: `rev:${rev.revision_id}`, reason: 'reverted' });
      continue;
    }
    const entityKey = `${rev.entity_type}:${rev.entity_id}`;
    if (cancelledEntityKeys.has(entityKey)) {
      excluded_summary.create_delete_cancelled += 1;
      excluded_items.push({ id: `rev:${rev.revision_id}`, reason: 'create_delete_cancelled' });
      continue;
    }
    if (rev.batch_id) {
      const bucket = batchedRevisionsByBatchId.get(rev.batch_id);
      if (bucket) {
        bucket.push(rev);
      } else {
        batchedRevisionsByBatchId.set(rev.batch_id, [rev]);
      }
    } else {
      standaloneRevisions.push(rev);
    }
  }

  // Privacy evaluation helper for any candidate item (used for both regular items and held batches)
  const evaluatePrivacyAndLinks = (
    item: CandidateDigestItem
  ):
    | {
        ok: true;
        linkedRecords: DigestLinkedRecord[];
        extraLinkedRecordCount: number;
        distinctPeopleCount: number;
      }
    | { ok: false } => {
    const touchedDeceasedPersonIds = new Set<string>();
    const linkedByKey = new Map<string, DigestLinkedRecord>();
    const extraTextSurfaces: string[] = [];

    const addPublicLink = (key: string) => {
      if (linkedByKey.has(key)) {
        return;
      }
      const link = publicLinkByKey.get(key);
      if (link) {
        linkedByKey.set(key, link);
      }
    };

    for (const rev of item.revisions) {
      switch (rev.entity_type) {
        case 'person': {
          if (effectiveLivingPersonIds.has(rev.entity_id)) {
            return { ok: false };
          }
          touchedDeceasedPersonIds.add(rev.entity_id);
          addPublicLink(`person:${rev.entity_id}`);
          break;
        }
        case 'event': {
          if (effectiveLivingEventIds.has(rev.entity_id)) {
            return { ok: false };
          }
          const participantIds = new Set<string>([
            ...extractEventParticipantIds(rev.after_json),
            ...extractEventParticipantIds(rev.before_json),
            ...(eventsById.get(rev.entity_id)?.participants.map((pt) => pt.person_id) ?? []),
          ]);
          for (const pid of participantIds) {
            touchedDeceasedPersonIds.add(pid);
            addPublicLink(`person:${pid}`);
          }
          break;
        }
        case 'narrative': {
          if (effectiveLivingNarrativeIds.has(rev.entity_id)) {
            return { ok: false };
          }
          for (const payload of [rev.after_json, rev.before_json]) {
            if (!payload) {
              continue;
            }
            const subj =
              typeof payload['subject_person_id'] === 'string' ? payload['subject_person_id'] : null;
            if (subj) {
              touchedDeceasedPersonIds.add(subj);
              addPublicLink(`person:${subj}`);
            }
            for (const pid of extractStringArray(payload['person_ids'])) {
              touchedDeceasedPersonIds.add(pid);
              addPublicLink(`person:${pid}`);
            }
          }
          addPublicLink(`narrative:${rev.entity_id}`);
          break;
        }
        case 'media': {
          if (effectiveLivingMediaIds.has(rev.entity_id)) {
            return { ok: false };
          }
          const storedMedia = mediaById.get(rev.entity_id);
          if (storedMedia) {
            const trimmedCaption = storedMedia.caption.trim();
            if (trimmedCaption.length > 0) {
              extraTextSurfaces.push(trimmedCaption);
            }
            for (const pid of getMediaPersonIds(storedMedia)) {
              touchedDeceasedPersonIds.add(pid);
              addPublicLink(`person:${pid}`);
            }
          }
          for (const payload of [rev.after_json, rev.before_json]) {
            const mediaSlice = extractMediaFromPayload(rev.entity_id, payload);
            if (mediaSlice) {
              for (const pid of getMediaPersonIds(mediaSlice)) {
                touchedDeceasedPersonIds.add(pid);
                addPublicLink(`person:${pid}`);
              }
            }
            for (const textSurface of extractMediaTextSurfaces(payload)) {
              extraTextSurfaces.push(textSurface);
            }
          }
          break;
        }
        case 'kinship_edge': {
          for (const payload of [rev.after_json, rev.before_json]) {
            if (!payload) {
              continue;
            }
            for (const field of ['from', 'to']) {
              const pid = typeof payload[field] === 'string' ? payload[field].trim() : '';
              if (!pid) {
                continue;
              }
              if (effectiveLivingPersonIds.has(pid)) {
                return { ok: false };
              }
              touchedDeceasedPersonIds.add(pid);
              addPublicLink(`person:${pid}`);
            }
          }
          break;
        }
        case 'place': {
          addPublicLink(`place:${rev.entity_id}`);
          break;
        }
        case 'source': {
          addPublicLink(`source:${rev.entity_id}`);
          break;
        }
      }
    }

    const sortedLinks = [...linkedByKey.values()].toSorted(
      (a, b) =>
        LINK_TYPE_PRIORITY[a.entityType] - LINK_TYPE_PRIORITY[b.entityType] ||
        fastLocaleCompare(a.label, b.label) ||
        fastLocaleCompare(a.entityId, b.entityId)
    );

    const guardOptions: LivingGuardMatchOptions = { touchedDeceasedPersonIds };
    const surfacesToScan: string[] = [
      item.title,
      ...(item.notes ? [item.notes] : []),
      ...item.standaloneSummaries,
      ...extraTextSurfaces,
      ...sortedLinks.flatMap((link) => [link.label, link.path]),
      formatHumanAttribution(item.authorType, item.authorName, item.reviewerName),
    ];

    for (const surface of surfacesToScan) {
      if (livingGuard.matches(surface, guardOptions)) {
        return { ok: false };
      }
      // Never leak raw kinship_edge IDs or R2 media storage keys in rendered text
      for (const kinId of rawKinshipEdgeIds) {
        if (kinId.length > 0 && surface.includes(kinId)) {
          return { ok: false };
        }
      }
      for (const storageKey of rawMediaStorageKeys) {
        if (storageKey.length > 0 && surface.includes(storageKey)) {
          return { ok: false };
        }
      }
    }

    return {
      ok: true,
      linkedRecords: sortedLinks.slice(0, MAX_LINKED_RECORDS_PER_BULLET),
      extraLinkedRecordCount: Math.max(0, sortedLinks.length - MAX_LINKED_RECORDS_PER_BULLET),
      distinctPeopleCount: touchedDeceasedPersonIds.size,
    };
  };

  // 6. Group batched revisions by `batch_group_id ?? batch_id` and apply review/window gates
  const candidates: CandidateDigestItem[] = [];

  interface BatchChunkInfo {
    readonly batchId: string;
    readonly kind: DigestSectionKind;
    readonly meta: RevisionBatchMeta | undefined;
    readonly revisions: readonly RevisionRecord[];
    readonly review: StewardReviewStamp | null;
    readonly createdAt: string;
  }

  const batchGroups = new Map<string, BatchChunkInfo[]>();

  // Also check batches present in batchesById with 0 surviving revisions (e.g. reverted)
  const allBatchIds = new Set<string>([
    ...batchedRevisionsByBatchId.keys(),
    ...[...batchesById.keys()].filter((id) => !id.startsWith('rev_')),
  ]);

  for (const batchId of allBatchIds) {
    const meta = batchesById.get(batchId);
    const revs = batchedRevisionsByBatchId.get(batchId) ?? [];

    if (meta?.author_type === 'system_seed') {
      excluded_summary.system_seed += 1;
      excluded_items.push({ id: `batch:${batchId}`, reason: 'system_seed' });
      continue;
    }
    if (meta?.reverted_at !== null && meta?.reverted_at !== undefined) {
      excluded_summary.reverted += 1;
      excluded_items.push({ id: `batch:${batchId}`, reason: 'reverted' });
      continue;
    }
    if (revs.length === 0) {
      excluded_summary.reverted += 1;
      excluded_items.push({ id: `batch:${batchId}`, reason: 'reverted' });
      continue;
    }
    if (triggerKind !== 'manual_force' && previouslyIncluded.has(batchId)) {
      excluded_summary.previously_included += 1;
      excluded_items.push({ id: `batch:${batchId}`, reason: 'previously_included' });
      continue;
    }

    const kind: ChangeKind = meta?.change_kind ?? inferLegacyBatchChangeKind(revs);
    const includeInDigest = meta ? meta.include_in_digest : kind !== 'chore';
    if (!isDigestSectionKind(kind) || !includeInDigest) {
      excluded_summary.chore += 1;
      excluded_items.push({ id: `batch:${batchId}`, reason: 'chore' });
      continue;
    }

    const groupKey = meta?.batch_group_id ?? batchId;
    const review = getBatchReviewFromRevisions(revs);
    const createdAt = meta?.created_at ?? maxIsoInList(revs.map((r) => r.created_at));

    const chunk: BatchChunkInfo = {
      batchId,
      kind,
      meta,
      revisions: revs,
      review,
      createdAt,
    };
    const existing = batchGroups.get(groupKey);
    if (existing) {
      existing.push(chunk);
    } else {
      batchGroups.set(groupKey, [chunk]);
    }
  }

  for (const [groupKey, chunks] of batchGroups.entries()) {
    const sortedChunks = chunks.toSorted((a, b) => fastLocaleCompare(a.batchId, b.batchId));
    const primaryChunk = sortedChunks[0] as BatchChunkInfo;
    const allRevs = sortedChunks.flatMap((c) => c.revisions);
    const primaryMeta = primaryChunk.meta;
    const authorType: 'human' | 'agent' =
      (primaryMeta?.author_type ?? allRevs[0]?.author_type) === 'agent' ? 'agent' : 'human';
    const authorName = primaryMeta?.author_name ?? (allRevs[0] as RevisionRecord).author_name;
    const kind: DigestSectionKind = primaryChunk.kind;

    const createdAt = maxIsoInList(sortedChunks.map((c) => c.createdAt));

    const allChunksReviewed = sortedChunks.every((c) => c.review !== null);
    const latestReview = allChunksReviewed ? pickLatestReview(sortedChunks.map((c) => c.review)) : null;

    const title = primaryMeta?.title.trim() || allRevs[0]?.summary.trim() || 'Archive update';
    const notes =
      sortedChunks
        .map((c) => c.meta?.notes?.trim() ?? '')
        .filter((n) => n.length > 0)
        .join('\n') || null;

    // Steward review gate for AI agent batches
    if (authorType === 'agent' && agentBatchPolicy === 'require_review' && !allChunksReviewed) {
      const probeCandidate: CandidateDigestItem = {
        id: groupKey,
        kind,
        title,
        notes,
        authorType,
        authorName,
        reviewerName: null,
        createdAt,
        effectiveAt: createdAt,
        batchIds: sortedChunks.map((c) => c.batchId),
        revisions: allRevs,
        standaloneSummaries: [],
      };
      const privacyCheck = evaluatePrivacyAndLinks(probeCandidate);
      if (!privacyCheck.ok) {
        excluded_summary.privacy += 1;
        excluded_items.push({ id: `batch:${groupKey}`, reason: 'withheld_privacy' });
      } else {
        excluded_summary.unreviewed_agent += 1;
        excluded_items.push({ id: `batch:${groupKey}`, reason: 'unreviewed_agent' });
        held_unreviewed_batches.push({
          batch_id: primaryChunk.batchId,
          batch_group_id: primaryMeta?.batch_group_id ?? null,
          change_kind: kind,
          title,
          author_name: authorName,
          created_at: createdAt,
          revision_count: allRevs.length,
          review_path: '/changes?author=agent&unreviewed=1',
        });
      }
      continue;
    }

    const effectiveAt = maxIsoTimestamp(createdAt, latestReview?.reviewed_at ?? null);
    if (effectiveAt <= input.windowStart || effectiveAt > input.windowEnd) {
      excluded_summary.outside_window += 1;
      excluded_items.push({ id: `batch:${groupKey}`, reason: 'outside_window' });
      continue;
    }

    candidates.push({
      id: groupKey,
      kind,
      title,
      notes,
      authorType,
      authorName,
      reviewerName: latestReview?.reviewer_name ?? null,
      createdAt,
      effectiveAt,
      batchIds: sortedChunks.map((c) => c.batchId),
      revisions: allRevs,
      standaloneSummaries: [],
    });
  }

  // 7. Coalesce standalone web edits by `(primary_person_id ?? entity_key, author_id, change_kind)`
  const resolvePrimaryPersonId = (rev: RevisionRecord): string | null => {
    if (rev.entity_type === 'person') {
      return rev.entity_id;
    }
    if (rev.entity_type === 'event') {
      const pids = extractEventParticipantIds(rev.after_json ?? rev.before_json);
      return pids[0] ?? eventsById.get(rev.entity_id)?.participants[0]?.person_id ?? null;
    }
    if (rev.entity_type === 'narrative') {
      const payload = rev.after_json ?? rev.before_json;
      const subj = typeof payload?.['subject_person_id'] === 'string' ? payload['subject_person_id'] : null;
      if (subj) {
        return subj;
      }
      return extractStringArray(payload?.['person_ids'])[0] ?? null;
    }
    if (rev.entity_type === 'media') {
      const stored = mediaById.get(rev.entity_id);
      if (stored) {
        return getMediaPersonIds(stored)[0] ?? null;
      }
      const slice = extractMediaFromPayload(rev.entity_id, rev.after_json ?? rev.before_json);
      return slice ? (getMediaPersonIds(slice)[0] ?? null) : null;
    }
    return null;
  };

  interface StandaloneBucket {
    readonly key: string;
    readonly kind: DigestSectionKind;
    readonly authorType: 'human' | 'agent';
    readonly authorName: string;
    readonly primaryPersonId: string | null;
    readonly revisions: RevisionRecord[];
    readonly overrides: RevisionBatchMeta[];
  }

  const standaloneBuckets = new Map<string, StandaloneBucket>();

  for (const rev of standaloneRevisions) {
    const override = batchesById.get(`rev_${rev.revision_id}`);
    const kind: ChangeKind =
      override?.change_kind ??
      rev.change_kind ??
      inferLegacyChangeKind(rev.entity_type, rev.action) ??
      'chore';
    const includeInDigest =
      override !== undefined
        ? override.include_in_digest
        : (rev.include_in_digest ?? isDigestSectionKind(kind));

    if (!isDigestSectionKind(kind) || !includeInDigest) {
      excluded_summary.chore += 1;
      excluded_items.push({ id: `rev:${rev.revision_id}`, reason: 'chore' });
      continue;
    }

    if (rev.author_type === 'agent' && agentBatchPolicy === 'require_review' && !rev.review) {
      excluded_summary.unreviewed_agent += 1;
      excluded_items.push({ id: `rev:${rev.revision_id}`, reason: 'unreviewed_agent' });
      continue;
    }

    const effectiveAt = maxIsoTimestamp(rev.created_at, rev.review?.reviewed_at ?? null);
    if (effectiveAt <= input.windowStart || effectiveAt > input.windowEnd) {
      excluded_summary.outside_window += 1;
      excluded_items.push({ id: `rev:${rev.revision_id}`, reason: 'outside_window' });
      continue;
    }

    const primaryPersonId = resolvePrimaryPersonId(rev);
    const groupTarget = primaryPersonId ?? `${rev.entity_type}:${rev.entity_id}`;
    const bucketKey = `standalone:${groupTarget}:${rev.author_id}:${kind}`;
    const existing = standaloneBuckets.get(bucketKey);
    if (existing) {
      existing.revisions.push(rev);
      if (override) {
        existing.overrides.push(override);
      }
    } else {
      standaloneBuckets.set(bucketKey, {
        key: bucketKey,
        kind,
        authorType: rev.author_type === 'agent' ? 'agent' : 'human',
        authorName: rev.author_name,
        primaryPersonId,
        revisions: [rev],
        overrides: override ? [override] : [],
      });
    }
  }

  for (const bucket of standaloneBuckets.values()) {
    const revs = bucket.revisions.toSorted((a, b) => a.revision_id - b.revision_id);
    const latestCreatedAt = maxIsoInList(revs.map((r) => r.created_at));
    const latestReview = pickLatestReview(revs.map((r) => r.review));
    const effectiveAt = maxIsoTimestamp(latestCreatedAt, latestReview?.reviewed_at ?? null);
    const overrideTitle = bucket.overrides.find((o) => o.title.trim().length > 0)?.title.trim();

    let title: string;
    if (overrideTitle) {
      title = overrideTitle;
    } else if (revs.length === 1) {
      title = (revs[0] as RevisionRecord).summary.trim() || 'Updated archive record';
    } else {
      const targetLabel =
        (bucket.primaryPersonId
          ? publicLinkByKey.get(`person:${bucket.primaryPersonId}`)?.label
          : undefined) ??
        publicLinkByKey.get(`${revs[0]?.entity_type}:${revs[0]?.entity_id}`)?.label ??
        'archive record';

      const fieldLabels = new Set<string>();
      for (const r of revs) {
        if (r.action === 'update') {
          const diff = computeEntityDiff(r.before_json, r.after_json);
          for (const field of diff.fields) {
            fieldLabels.add(formatRevisionFieldLabel(field.path).toLowerCase());
          }
        }
      }
      const uniqueFields = [...fieldLabels];
      if (uniqueFields.length === 0) {
        title = `Updated ${targetLabel} (${revs.length} edits)`;
      } else if (uniqueFields.length <= 2) {
        title = `Updated ${targetLabel} (${joinTwoOrOne(uniqueFields)} — ${revs.length} edits)`;
      } else {
        const extra = uniqueFields.length - 2;
        title = `Updated ${targetLabel} (${uniqueFields[0]}, ${uniqueFields[1]}, and ${extra} other ${extra === 1 ? 'detail' : 'details'} — ${revs.length} edits)`;
      }
    }

    candidates.push({
      id: `rev:${(revs[0] as RevisionRecord).revision_id}`,
      kind: bucket.kind,
      title,
      notes: null,
      authorType: bucket.authorType,
      authorName: bucket.authorName,
      reviewerName: latestReview?.reviewer_name ?? null,
      createdAt: latestCreatedAt,
      effectiveAt,
      batchIds: [],
      revisions: revs,
      standaloneSummaries: revs.map((r) => r.summary.trim()).filter((s) => s.length > 0),
    });
  }

  // 8. Enforce Fail-Closed Privacy Wall across every candidate item
  const clearedItems: ClearedDigestItem[] = [];
  for (const item of candidates) {
    const check = evaluatePrivacyAndLinks(item);
    if (!check.ok) {
      excluded_summary.privacy += 1;
      excluded_items.push({ id: item.id, reason: 'withheld_privacy' });
      continue;
    }

    const attribution = formatHumanAttribution(item.authorType, item.authorName, item.reviewerName);
    const bullet: DigestBullet = {
      id: item.id,
      kind: item.kind,
      title: item.title,
      notes: item.notes,
      attribution,
      authorType: item.authorType,
      createdAt: item.createdAt,
      effectiveAt: item.effectiveAt,
      batchIds: item.batchIds,
      revisionIds: item.revisions.map((r) => r.revision_id),
      distinctPeopleCount: check.distinctPeopleCount,
      linkedRecords: check.linkedRecords,
      extraLinkedRecordCount: check.extraLinkedRecordCount,
    };
    clearedItems.push({
      bullet,
      feedGroup: { key: item.id, revisions: item.revisions },
    });
  }

  // 9. Rank & apply volume budgets (max 5/section, max 15 total)
  const compareBullets = (a: DigestBullet, b: DigestBullet): number => {
    const aHuman = a.authorType === 'human' ? 1 : 0;
    const bHuman = b.authorType === 'human' ? 1 : 0;
    if (aHuman !== bHuman) {
      return bHuman - aHuman;
    }
    if (a.distinctPeopleCount !== b.distinctPeopleCount) {
      return b.distinctPeopleCount - a.distinctPeopleCount;
    }
    if (a.createdAt !== b.createdAt) {
      return b.createdAt > a.createdAt ? 1 : -1;
    }
    return fastLocaleCompare(a.id, b.id);
  };

  const bulletsBySection: Record<DigestSectionKind, DigestBullet[]> = {
    addition: [],
    story: [],
    research: [],
    fix: [],
  };
  for (const item of clearedItems) {
    bulletsBySection[item.bullet.kind].push(item.bullet);
  }

  // Sort each section and cap at 5/section first
  const perSectionCandidates: Record<DigestSectionKind, DigestBullet[]> = {
    addition: [],
    story: [],
    research: [],
    fix: [],
  };
  for (const kind of DIGEST_SECTION_KINDS) {
    const sorted = bulletsBySection[kind].toSorted(compareBullets);
    bulletsBySection[kind] = sorted;
    perSectionCandidates[kind] = sorted.slice(0, MAX_BULLETS_PER_SECTION);
  }

  // Enforce global 15-bullet cap across all 4 sections
  const allVisiblePool: DigestBullet[] = [
    ...perSectionCandidates.addition,
    ...perSectionCandidates.story,
    ...perSectionCandidates.research,
    ...perSectionCandidates.fix,
  ];
  const survivingIds = new Set(
    allVisiblePool
      .toSorted(compareBullets)
      .slice(0, MAX_TOTAL_BULLETS)
      .map((b) => b.id)
  );

  const sections: DigestSection[] = [];
  let totalVisibleBullets = 0;

  for (const kind of DIGEST_SECTION_KINDS) {
    const allInSection = bulletsBySection[kind];
    const visible = perSectionCandidates[kind].filter((b) => survivingIds.has(b.id));
    const overflowCount = Math.max(0, allInSection.length - visible.length);
    totalVisibleBullets += visible.length;

    const noun = OVERFLOW_NOUN_BY_SECTION[kind];
    const overflowLabel =
      overflowCount > 0
        ? `+${overflowCount} more ${overflowCount === 1 ? noun.singular : noun.plural} — View all in Recent Changes`
        : null;
    const overflowPath =
      overflowCount > 0
        ? `/changes?from=${encodeURIComponent(input.windowStart)}&to=${encodeURIComponent(input.windowEnd)}&change_kind=${kind}`
        : null;

    sections.push({
      kind,
      heading: CHANGE_KIND_DIGEST_SECTIONS[kind] as string,
      bullets: visible,
      totalCount: allInSection.length,
      overflowCount,
      overflowLabel,
      overflowPath,
    });
  }

  // 10. Compile email subject with fail-closed livingGuard fallback
  const safeStaticSubject = `Weekly Archive Updates — ${dateRange}`;
  const siteTitle = input.siteConfig.site.title.trim();
  const rawSubject =
    input.customSubject?.trim() ||
    (siteTitle.length > 0 ? `${siteTitle} Weekly Updates — ${dateRange}` : safeStaticSubject);
  const subjectFallbackUsed = livingGuard.matches(rawSubject);
  const subject = subjectFallbackUsed ? safeStaticSubject : rawSubject;

  // 11. Collect includedBatchIds & privacy-filtered duplicate event warnings
  const includedBatchIdSet = new Set<string>();
  for (const item of clearedItems) {
    for (const bid of item.bullet.batchIds) {
      includedBatchIdSet.add(bid);
    }
  }
  const includedBatchIds = [...includedBatchIdSet].toSorted(fastLocaleCompare);

  const rawWarningsMap = detectDuplicateEventWarnings(
    clearedItems.map((c) => c.feedGroup),
    input.publicBundle
  );
  const seenWarningKeys = new Set<string>();
  const duplicate_event_warnings: DuplicateEventWarning[] = [];
  for (const warningList of rawWarningsMap.values()) {
    for (const warning of warningList) {
      if (seenWarningKeys.has(warning.key)) {
        continue;
      }
      if (
        effectiveLivingPersonIds.has(warning.personId) ||
        effectiveLivingEventIds.has(warning.firstEventId) ||
        effectiveLivingEventIds.has(warning.secondEventId) ||
        livingGuard.matches(warning.personName) ||
        livingGuard.matches(warning.firstTitle) ||
        livingGuard.matches(warning.secondTitle)
      ) {
        continue;
      }
      seenWarningKeys.add(warning.key);
      duplicate_event_warnings.push(warning);
    }
  }

  // 12. Compile privacy-filtered active discussions and open research requests
  const buildDiscussionThreadPath = (
    thread: StoredDiscussionThreadWithComments,
    isLivingLinked: boolean
  ): string => {
    const qs = `?discussion=1&thread=${encodeURIComponent(thread.thread_id)}`;
    const publicLink = publicLinkByKey.get(`${thread.entity_type}:${thread.entity_id}`);
    switch (thread.entity_type) {
      case 'person': {
        if (isLivingLinked) {
          return `/person/${encodeURIComponent(thread.entity_id)}${qs}`;
        }
        return publicLink
          ? `${publicLink.path}${qs}`
          : `/person/${encodeURIComponent(thread.entity_id)}${qs}`;
      }
      case 'place': {
        return publicLink
          ? `${publicLink.path}${qs}`
          : `/places/${encodeURIComponent(thread.entity_id)}${qs}`;
      }
      case 'event':
        return `/time${qs}`;
      case 'source':
      case 'media':
        return `/evidence${qs}`;
      case 'narrative': {
        if (isLivingLinked) {
          return `/${qs}`;
        }
        return publicLink ? `${publicLink.path}${qs}` : `/${qs}`;
      }
    }
  };

  const isDiscussionThreadLivingLinked = (thread: StoredDiscussionThreadWithComments): boolean => {
    if (thread.entity_type === 'person') {
      if (
        effectiveLivingPersonIds.has(thread.entity_id) ||
        !publicLinkByKey.has(`person:${thread.entity_id}`)
      ) {
        return true;
      }
    } else if (thread.entity_type === 'event') {
      if (effectiveLivingEventIds.has(thread.entity_id)) {
        return true;
      }
    } else if (thread.entity_type === 'narrative') {
      if (effectiveLivingNarrativeIds.has(thread.entity_id)) {
        return true;
      }
    } else if (thread.entity_type === 'media') {
      if (effectiveLivingMediaIds.has(thread.entity_id)) {
        return true;
      }
    } else if (thread.entity_type === 'place') {
      if (effectiveLivingPlaceIds.has(thread.entity_id)) {
        return true;
      }
    } else if (thread.entity_type === 'source') {
      if (effectiveLivingSourceIds.has(thread.entity_id)) {
        return true;
      }
    }
    if (thread.anchor.kind === 'media_region' && effectiveLivingMediaIds.has(thread.anchor.media_id)) {
      return true;
    }
    for (const src of thread.linked_sources) {
      if (
        effectiveLivingPersonIds.has(src.id) ||
        effectiveLivingMediaIds.has(src.id) ||
        effectiveLivingEventIds.has(src.id) ||
        effectiveLivingNarrativeIds.has(src.id) ||
        effectiveLivingPlaceIds.has(src.id) ||
        effectiveLivingSourceIds.has(src.id)
      ) {
        return true;
      }
    }
    return false;
  };

  const compiledDiscussionItems: DigestDiscussionItem[] = [];
  let openResearchCount = 0;
  let activeDiscussionCount = 0;

  for (const thread of input.discussionThreads ?? []) {
    if (thread.deleted_at !== null) {
      continue;
    }
    if (thread.updated_at <= input.windowStart || thread.updated_at > input.windowEnd) {
      continue;
    }

    const entityLivingLinked = isDiscussionThreadLivingLinked(thread);
    const touchedDeceasedPersonIds =
      thread.entity_type === 'person' && !entityLivingLinked
        ? new Set<string>([thread.entity_id])
        : undefined;
    const matchOptions = touchedDeceasedPersonIds ? { touchedDeceasedPersonIds } : undefined;

    const publicLink = publicLinkByKey.get(`${thread.entity_type}:${thread.entity_id}`);
    const rawEntityLabel = publicLink?.label?.trim() ?? '';
    const entityLabelLeaksLiving =
      rawEntityLabel.length > 0 && livingGuard.matches(rawEntityLabel, matchOptions);

    // Match wiki revision privacy policy: exclude living-linked threads completely so Weekly Digest
    // never reveals living-person thread existence, never embeds opaque living person IDs, and
    // never triggers a digest send on an otherwise quiet week.
    if (entityLivingLinked || entityLabelLeaksLiving) {
      excluded_summary.privacy += 1;
      continue;
    }

    const activeComments = thread.comments.filter((c) => c.deleted_at === null);
    const replyCount = Math.max(0, activeComments.length - 1);
    const isOpenResearch =
      thread.thread_kind === 'research_request' &&
      (thread.status === 'open' || thread.status === 'in_progress');
    if (isOpenResearch) {
      openResearchCount += 1;
    } else {
      activeDiscussionCount += 1;
    }

    const latestComment = activeComments[activeComments.length - 1] ?? activeComments[0];
    const rawAuthorName = (latestComment?.author_name ?? thread.author_name).trim() || 'Family Member';
    const safeAttribution = livingGuard.matches(rawAuthorName, matchOptions)
      ? 'Family Member'
      : rawAuthorName;

    const entityLabel = rawEntityLabel || 'an archive record';
    const title =
      thread.thread_kind === 'research_request'
        ? `Research request on ${entityLabel}`
        : `Discussion on ${entityLabel}`;

    let summary: string | null = null;
    let isLivingRedacted = false;

    const rawPreview = (latestComment?.body_md ?? '').replace(/\s+/g, ' ').trim();
    if (rawPreview.length > 0) {
      const truncated = rawPreview.length > 160 ? `${rawPreview.slice(0, 157)}...` : rawPreview;
      if (livingGuard.matches(rawPreview, matchOptions) || livingGuard.matches(truncated, matchOptions)) {
        summary = null;
        isLivingRedacted = true;
      } else {
        summary = truncated;
      }
    }

    compiledDiscussionItems.push({
      threadId: thread.thread_id,
      threadKind: thread.thread_kind,
      status: thread.status,
      entityType: thread.entity_type,
      entityId: thread.entity_id,
      title,
      summary,
      attribution: safeAttribution,
      replyCount,
      updatedAt: thread.updated_at,
      path: buildDiscussionThreadPath(thread, false),
      isLivingRedacted,
    });
  }

  compiledDiscussionItems.sort((a, b) => {
    const aOpenResearch =
      a.threadKind === 'research_request' && (a.status === 'open' || a.status === 'in_progress') ? 1 : 0;
    const bOpenResearch =
      b.threadKind === 'research_request' && (b.status === 'open' || b.status === 'in_progress') ? 1 : 0;
    if (aOpenResearch !== bOpenResearch) {
      return bOpenResearch - aOpenResearch;
    }
    if (a.updatedAt !== b.updatedAt) {
      return b.updatedAt > a.updatedAt ? 1 : -1;
    }
    return fastLocaleCompare(a.threadId, b.threadId);
  });

  const visibleDiscussions = compiledDiscussionItems.slice(0, MAX_DIGEST_DISCUSSION_ITEMS);
  const discussionOverflowCount = Math.max(0, compiledDiscussionItems.length - visibleDiscussions.length);
  const discussionActivity: DigestDiscussionSection | undefined =
    compiledDiscussionItems.length > 0
      ? {
          heading: 'Active Discussions & Open Research Requests',
          items: visibleDiscussions,
          totalCount: compiledDiscussionItems.length,
          openResearchCount,
          activeDiscussionCount,
          overflowCount: discussionOverflowCount,
          overflowLabel:
            discussionOverflowCount > 0
              ? `+${discussionOverflowCount} more active ${discussionOverflowCount === 1 ? 'discussion' : 'discussions'} in the archive`
              : null,
          overflowPath: discussionOverflowCount > 0 ? '/' : null,
        }
      : undefined;

  const totalSubstantiveItems = clearedItems.length + compiledDiscussionItems.length;

  const parsedWindowEndMs = Date.parse(input.windowEnd);
  const upcomingMilestones = Number.isFinite(parsedWindowEndMs)
    ? extractUpcomingMilestones({
        people: input.rawPeople,
        events: input.rawEvents ?? [],
        privacy: input.siteConfig.privacy,
        referenceYear: input.referenceYear,
        fromDate: new Date(parsedWindowEndMs),
        windowDays: 14,
      })
    : [];

  return {
    subject,
    subjectFallbackUsed,
    dateRange,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    isEmpty: totalSubstantiveItems === 0,
    totalSubstantiveItems,
    totalVisibleBullets,
    sections,
    includedBatchIds,
    excluded_summary,
    excluded_items,
    held_unreviewed_batches,
    duplicate_event_warnings,
    upcomingMilestones,
    ...(discussionActivity ? { discussionActivity } : {}),
  };
}

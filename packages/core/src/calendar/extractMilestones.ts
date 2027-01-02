/**
 * Pure, fail-closed milestone extraction from archive people and events for ICS feeds
 * and Weekly Digest upcoming-milestone summaries.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - Designed to accept raw `people` and `events` collections (from `ArchiveRepository.loadActiveSnapshot()`)
 *   so that {@link resolveEffectiveLiving} and {@link compileLivingNameMatcher} / {@link compileLivingNamePattern}
 *   have complete visibility into living relatives' names before redaction.
 * - Strictly excludes all living people and all events involving or naming a living relative in BOTH
 *   public and private modes, matching Kinloom's privacy invariant (`AGENTS.md` and `applyPrivacyFilter` in
 *   `packages/core/src/privacy/policy.ts`, which strips living exact birth dates even in private mode).
 * - Safe to call on pre-filtered collections as well: living records remain excluded fail-closed.
 */

import { lastDayOfMonth } from '../edtf/calendar.js';
import { fastLocaleCompare } from '../fastCompare.js';
import {
  collectLivingNameHitsWithMatcher,
  compileLivingNameMatcher,
  type LivingNamePerson,
} from '../privacy/livingNameMatcher.js';
import { collectLivingNames, compileLivingNamePattern, resolveEffectiveLiving } from '../privacy/policy.js';
import { mayMatchPattern } from '../privacy/prefilter.js';
import type { PrivacyConfig } from '../schemas/config.js';
import type { RawEvent, RawPerson } from '../schemas/entities.js';

export const CALENDAR_MILESTONE_CATEGORIES = ['birthday', 'anniversary', 'memorial'] as const;
export type CalendarMilestoneCategory = (typeof CALENDAR_MILESTONE_CATEGORIES)[number];

export interface ExactCalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly isoDate: string;
}

export interface CalendarMilestone {
  readonly id: string;
  readonly category: CalendarMilestoneCategory;
  readonly title: string;
  readonly summary: string;
  readonly month: number;
  readonly day: number;
  readonly originYear: number;
  readonly edtfDate: string;
  readonly personIds: readonly string[];
  readonly canonicalPath: string;
}

export interface ExtractCalendarMilestonesInput {
  readonly people: readonly RawPerson[];
  readonly events: readonly RawEvent[];
  readonly privacy?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear: number;
  /** Subset of milestone categories to include (defaults to all three). */
  readonly categories?: readonly CalendarMilestoneCategory[] | undefined;
}

export interface UpcomingDigestMilestone {
  readonly id: string;
  readonly category: CalendarMilestoneCategory;
  readonly title: string;
  readonly occurrenceDate: string;
  readonly displayDate: string;
  readonly originYear: number;
  readonly yearsSince: number;
  readonly canonicalPath: string;
}

export interface ExtractUpcomingMilestonesInput {
  readonly people: readonly RawPerson[];
  readonly events: readonly RawEvent[];
  readonly privacy?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear: number;
  /** Start of the lookahead window (typically the digest `windowEnd` date). */
  readonly fromDate: Date;
  /** Inclusive lookahead window in calendar days (defaults to `14`). */
  readonly windowDays?: number | undefined;
}

const EXACT_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ANNIVERSARY_KEYWORD_RE = /\b(?:marriage|married|wedding|anniversary|milestone)\b/i;
const ANNIVERSARY_CATEGORIES = new Set(['marriage', 'wedding', 'anniversary', 'milestone']);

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

const CATEGORY_ORDER: Readonly<Record<CalendarMilestoneCategory, number>> = {
  birthday: 0,
  anniversary: 1,
  memorial: 2,
};

/**
 * Parses an EDTF date string strictly as an unambiguous exact calendar day (`YYYY-MM-DD`).
 *
 * @remarks
 * Rejects approximate (`~`, `?`, `%`), year-only (`1884`), month-only (`1884-02`),
 * unspecified (`188X`), and interval (`1884-02-12/1885-01-01`) values so uncertain dates
 * never pollute recurring family calendars.
 */
export function parseExactCalendarDay(raw: string | null | undefined): ExactCalendarDay | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  const match = EXACT_DAY_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || year < 1000 || year > 2999) {
    return null;
  }
  if (month < 1 || month > 12) {
    return null;
  }
  const maxDay = lastDayOfMonth(year, month);
  if (day < 1 || day > maxDay) {
    return null;
  }
  return {
    year,
    month,
    day,
    isoDate: trimmed,
  };
}

function isAnniversaryOrMilestoneEvent(event: RawEvent): boolean {
  if (event.event_kind !== 'point_event') {
    return false;
  }
  if (event.scope !== 'personal' && event.scope !== 'family') {
    return false;
  }
  const normalizedCategory = event.category?.trim().toLowerCase() ?? '';
  if (normalizedCategory && ANNIVERSARY_CATEGORIES.has(normalizedCategory)) {
    return true;
  }
  return ANNIVERSARY_KEYWORD_RE.test(event.title);
}

function formatPersonPossessiveBirthday(fullName: string): string {
  const clean = fullName.trim();
  if (clean.endsWith('s') || clean.endsWith('S')) {
    return `${clean}' Birthday`;
  }
  return `${clean}'s Birthday`;
}

const FOLD_PUNCTUATION_RE = /['’‘`\-–—_/]+/g;
const COMBINING_MARKS_RE = /\p{Mn}+/gu;
const WHITESPACE_RE = /\s+/g;

function foldTextForLivingScan(value: string): string {
  return value
    .normalize('NFKD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(FOLD_PUNCTUATION_RE, ' ')
    .replace(WHITESPACE_RE, ' ')
    .trim()
    .toLowerCase();
}

function toFoldedLivingPerson(person: RawPerson): LivingNamePerson {
  return {
    full_name: foldTextForLivingScan(person.full_name),
    given_name: foldTextForLivingScan(person.given_name),
    surname: foldTextForLivingScan(person.surname),
    alt_names: person.alt_names.map((alt) => foldTextForLivingScan(alt)).filter((alt) => alt.length > 0),
    birth_edtf: person.birth_edtf,
  };
}

function createEventLivingNameChecker(
  livingPeople: readonly RawPerson[],
  deceasedPeople: readonly RawPerson[],
  referenceYear: number
): (title: string, summary: string, eventYear: number) => boolean {
  if (livingPeople.length === 0) {
    return () => false;
  }

  const rawMatcher = compileLivingNameMatcher(livingPeople, deceasedPeople, { referenceYear });
  const foldedMatcher = compileLivingNameMatcher(
    livingPeople.map(toFoldedLivingPerson),
    deceasedPeople.map(toFoldedLivingPerson),
    { referenceYear }
  );

  const livingAsFlagged = livingPeople.map((p) => ({
    is_living: true as const,
    full_name: p.full_name,
    alt_names: p.alt_names,
  }));
  const exactPattern = compileLivingNamePattern(collectLivingNames(livingAsFlagged));
  const foldedExactNames = collectLivingNames(
    livingPeople.map((p) => ({
      is_living: true as const,
      full_name: foldTextForLivingScan(p.full_name),
      alt_names: p.alt_names.map(foldTextForLivingScan),
    }))
  );
  const foldedExactPattern = compileLivingNamePattern(foldedExactNames);

  return (title: string, summary: string, eventYear: number): boolean => {
    const rawTargets = [
      { location: 'title', text: title, maxYear: eventYear },
      { location: 'summary', text: summary, maxYear: eventYear },
    ];
    if (collectLivingNameHitsWithMatcher(rawMatcher, rawTargets).length > 0) {
      return true;
    }

    if (exactPattern) {
      if (mayMatchPattern(exactPattern, title)) {
        exactPattern.lastIndex = 0;
        if (exactPattern.test(title)) {
          return true;
        }
      }
      if (mayMatchPattern(exactPattern, summary)) {
        exactPattern.lastIndex = 0;
        if (exactPattern.test(summary)) {
          return true;
        }
      }
    }

    const foldedTitle = foldTextForLivingScan(title);
    const foldedSummary = foldTextForLivingScan(summary);
    const foldedTargets = [
      { location: 'title', text: foldedTitle, maxYear: eventYear },
      { location: 'summary', text: foldedSummary, maxYear: eventYear },
    ];
    if (collectLivingNameHitsWithMatcher(foldedMatcher, foldedTargets).length > 0) {
      return true;
    }

    if (foldedExactPattern) {
      if (mayMatchPattern(foldedExactPattern, foldedTitle)) {
        foldedExactPattern.lastIndex = 0;
        if (foldedExactPattern.test(foldedTitle)) {
          return true;
        }
      }
      if (mayMatchPattern(foldedExactPattern, foldedSummary)) {
        foldedExactPattern.lastIndex = 0;
        if (foldedExactPattern.test(foldedSummary)) {
          return true;
        }
      }
    }

    return false;
  };
}

function monthDayKey(month: number, day: number): number {
  return (month << 5) | day;
}

function extractCalendarMilestonesCore(
  input: ExtractCalendarMilestonesInput,
  allowedMonthDays?: ReadonlySet<number>
): CalendarMilestone[] {
  const activeCategories = new Set<CalendarMilestoneCategory>(
    input.categories && input.categories.length > 0 ? input.categories : CALENDAR_MILESTONE_CATEGORIES
  );

  const peopleById = new Map<string, RawPerson>();
  const livingPersonIds = new Set<string>();
  const livingPeople: RawPerson[] = [];
  const deceasedPeople: RawPerson[] = [];

  for (const person of input.people) {
    peopleById.set(person.id, person);
    const isLiving = resolveEffectiveLiving(person, input.privacy, input.referenceYear);
    if (isLiving) {
      livingPersonIds.add(person.id);
      livingPeople.push(person);
    } else {
      deceasedPeople.push(person);
    }
  }

  const milestones: CalendarMilestone[] = [];

  for (const person of deceasedPeople) {
    const displayName = person.full_name.trim() || `${person.given_name} ${person.surname}`.trim();
    if (!displayName || displayName.toLowerCase() === 'living') {
      continue;
    }

    const canonicalPath = `/person/${encodeURIComponent(person.slug)}`;

    if (activeCategories.has('birthday')) {
      const birth = parseExactCalendarDay(person.birth_edtf);
      if (birth && (!allowedMonthDays || allowedMonthDays.has(monthDayKey(birth.month, birth.day)))) {
        milestones.push({
          id: `birthday-${person.id}`,
          category: 'birthday',
          title: formatPersonPossessiveBirthday(displayName),
          summary: `Born ${birth.isoDate}`,
          month: birth.month,
          day: birth.day,
          originYear: birth.year,
          edtfDate: birth.isoDate,
          personIds: [person.id],
          canonicalPath,
        });
      }
    }

    if (activeCategories.has('memorial')) {
      const death = parseExactCalendarDay(person.death_edtf);
      if (death && (!allowedMonthDays || allowedMonthDays.has(monthDayKey(death.month, death.day)))) {
        milestones.push({
          id: `memorial-${person.id}`,
          category: 'memorial',
          title: `${displayName} Memorial`,
          summary: `Passed away ${death.isoDate}`,
          month: death.month,
          day: death.day,
          originYear: death.year,
          edtfDate: death.isoDate,
          personIds: [person.id],
          canonicalPath,
        });
      }
    }
  }

  if (activeCategories.has('anniversary')) {
    let eventMentionsLivingName: ((title: string, summary: string, eventYear: number) => boolean) | null =
      null;

    for (const event of input.events) {
      if (!isAnniversaryOrMilestoneEvent(event)) {
        continue;
      }
      const exactDay = parseExactCalendarDay(event.edtf_date);
      if (!exactDay) {
        continue;
      }
      if (allowedMonthDays && !allowedMonthDays.has(monthDayKey(exactDay.month, exactDay.day))) {
        continue;
      }

      const participantIds = event.participants.map((p) => p.person_id);
      let involvesLiving = false;
      let primaryPerson: RawPerson | undefined;

      for (const pid of participantIds) {
        if (livingPersonIds.has(pid)) {
          involvesLiving = true;
        }
        if (!primaryPerson) {
          primaryPerson = peopleById.get(pid);
        }
      }

      if (involvesLiving) {
        continue;
      }

      const title = event.title.trim();
      if (!title) {
        continue;
      }

      const rawSummary = event.summary.trim();
      if (eventMentionsLivingName === null) {
        eventMentionsLivingName = createEventLivingNameChecker(
          livingPeople,
          deceasedPeople,
          input.referenceYear
        );
      }
      if (eventMentionsLivingName(title, rawSummary, exactDay.year)) {
        continue;
      }

      const canonicalPath = primaryPerson ? `/person/${encodeURIComponent(primaryPerson.slug)}` : '/';
      const summaryText = rawSummary || `${title} (${exactDay.isoDate})`;

      milestones.push({
        id: `anniversary-${event.id}`,
        category: 'anniversary',
        title,
        summary: summaryText,
        month: exactDay.month,
        day: exactDay.day,
        originYear: exactDay.year,
        edtfDate: exactDay.isoDate,
        personIds: participantIds,
        canonicalPath,
      });
    }
  }

  milestones.sort(
    (a, b) =>
      a.month - b.month ||
      a.day - b.day ||
      CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
      fastLocaleCompare(a.id, b.id)
  );

  return milestones;
}

/**
 * Extracts recurring annual historical milestones from archive people and events with
 * fail-closed living-person privacy enforcement.
 *
 * @remarks
 * Always excludes all living people (classified via {@link resolveEffectiveLiving}) and
 * excludes any anniversary/milestone event whose participants include a living person or
 * whose `title` or `summary` mentions a living relative's name.
 */
export function extractCalendarMilestones(input: ExtractCalendarMilestonesInput): CalendarMilestone[] {
  return extractCalendarMilestonesCore(input);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Extracts public-safe historical milestones occurring within the next `windowDays`
 * (inclusive, default 14) starting from `fromDate` (UTC calendar date).
 *
 * @remarks
 * Always fail-closed: delegates to {@link extractCalendarMilestones} which excludes all
 * living people and any events naming a living relative so zero living-person records
 * ever appear in Weekly Digest emails.
 */
export function extractUpcomingMilestones(input: ExtractUpcomingMilestonesInput): UpcomingDigestMilestone[] {
  const windowDays = Math.max(0, Math.min(365, Math.trunc(input.windowDays ?? 14)));
  const startUtcMs = Date.UTC(
    input.fromDate.getUTCFullYear(),
    input.fromDate.getUTCMonth(),
    input.fromDate.getUTCDate()
  );
  const endUtcMs = startUtcMs + windowDays * 86_400_000;

  const startYear = input.fromDate.getUTCFullYear();
  const endYear = new Date(endUtcMs).getUTCFullYear();
  const candidateYears = startYear === endYear ? [startYear] : [startYear, endYear];

  let allowedMonthDays: Set<number> | undefined;
  if (windowDays < 365) {
    allowedMonthDays = new Set<number>();
    for (let ms = startUtcMs; ms <= endUtcMs; ms += 86_400_000) {
      const d = new Date(ms);
      allowedMonthDays.add(monthDayKey(d.getUTCMonth() + 1, d.getUTCDate()));
    }
  }

  const allMilestones = extractCalendarMilestonesCore(
    {
      people: input.people,
      events: input.events,
      privacy: input.privacy,
      referenceYear: input.referenceYear,
    },
    allowedMonthDays
  );

  const upcoming: { readonly sortMs: number; readonly item: UpcomingDigestMilestone }[] = [];

  for (const milestone of allMilestones) {
    for (const year of candidateYears) {
      // Skip Feb 29 in non-leap years (no phantom March 1 date).
      if (milestone.day > lastDayOfMonth(year, milestone.month)) {
        continue;
      }
      const occMs = Date.UTC(year, milestone.month - 1, milestone.day);
      if (occMs < startUtcMs || occMs > endUtcMs) {
        continue;
      }
      const occurrenceDate = `${year}-${pad2(milestone.month)}-${pad2(milestone.day)}`;
      const displayDate = `${MONTH_ABBR[milestone.month - 1] ?? 'Jan'} ${milestone.day}`;
      upcoming.push({
        sortMs: occMs,
        item: {
          id: milestone.id,
          category: milestone.category,
          title: milestone.title,
          occurrenceDate,
          displayDate,
          originYear: milestone.originYear,
          yearsSince: Math.max(0, year - milestone.originYear),
          canonicalPath: milestone.canonicalPath,
        },
      });
      break;
    }
  }

  upcoming.sort(
    (a, b) =>
      a.sortMs - b.sortMs ||
      CATEGORY_ORDER[a.item.category] - CATEGORY_ORDER[b.item.category] ||
      fastLocaleCompare(a.item.id, b.item.id)
  );

  return upcoming.map((entry) => entry.item);
}

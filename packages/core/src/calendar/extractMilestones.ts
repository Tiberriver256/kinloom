/**
 * Pure, fail-closed milestone extraction from archive people and events for ICS feeds
 * and Weekly Digest upcoming-milestone summaries.
 *
 * @remarks
 * Privacy state: Accepts raw person and event collections and enforces
 * {@link resolveEffectiveLiving} deterministically. Public feeds and digests MUST pass
 * `includeLiving: false` (the default) so zero living-person names or birth dates appear.
 */

import { lastDayOfMonth } from '../edtf/calendar.js';
import { fastLocaleCompare } from '../fastCompare.js';
import { resolveEffectiveLiving } from '../privacy/policy.js';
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
  readonly isLiving: boolean;
}

export interface ExtractCalendarMilestonesInput {
  readonly people: readonly RawPerson[];
  readonly events: readonly RawEvent[];
  readonly privacy?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear: number;
  /**
   * When `false` (default, required for public feeds and digests), all milestones involving
   * any person classified as living by {@link resolveEffectiveLiving} are excluded.
   * May be set to `true` only for authenticated private-archive user calendar tokens.
   */
  readonly includeLiving?: boolean | undefined;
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

/**
 * Extracts recurring annual family milestones from archive people and events with
 * fail-closed living-person privacy enforcement.
 */
export function extractCalendarMilestones(input: ExtractCalendarMilestonesInput): CalendarMilestone[] {
  const includeLiving = input.includeLiving === true;
  const activeCategories = new Set<CalendarMilestoneCategory>(
    input.categories && input.categories.length > 0 ? input.categories : CALENDAR_MILESTONE_CATEGORIES
  );

  const peopleById = new Map<string, RawPerson>();
  const livingPersonIds = new Set<string>();

  for (const person of input.people) {
    peopleById.set(person.id, person);
    const isLiving = resolveEffectiveLiving(person, input.privacy, input.referenceYear);
    if (isLiving) {
      livingPersonIds.add(person.id);
    }
  }

  const milestones: CalendarMilestone[] = [];

  for (const person of input.people) {
    const isLiving = livingPersonIds.has(person.id);
    if (isLiving && !includeLiving) {
      continue;
    }

    const displayName = person.full_name.trim() || `${person.given_name} ${person.surname}`.trim();
    if (!displayName || displayName.toLowerCase() === 'living') {
      continue;
    }

    const canonicalPath = `/person/${encodeURIComponent(person.slug)}`;

    if (activeCategories.has('birthday')) {
      const birth = parseExactCalendarDay(person.birth_edtf);
      if (birth) {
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
          isLiving,
        });
      }
    }

    if (activeCategories.has('memorial') && !isLiving) {
      const death = parseExactCalendarDay(person.death_edtf);
      if (death) {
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
          isLiving: false,
        });
      }
    }
  }

  if (activeCategories.has('anniversary')) {
    for (const event of input.events) {
      if (!isAnniversaryOrMilestoneEvent(event)) {
        continue;
      }
      const exactDay = parseExactCalendarDay(event.edtf_date);
      if (!exactDay) {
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

      if (involvesLiving && !includeLiving) {
        continue;
      }

      const title = event.title.trim();
      if (!title) {
        continue;
      }

      const canonicalPath = primaryPerson ? `/person/${encodeURIComponent(primaryPerson.slug)}` : '/';
      const summaryText = event.summary.trim() || `${title} (${exactDay.isoDate})`;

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
        isLiving: involvesLiving,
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

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Extracts public-safe historical milestones occurring within the next `windowDays`
 * (inclusive, default 14) starting from `fromDate` (UTC calendar date).
 *
 * @remarks
 * Always fail-closed: forces `includeLiving: false` so zero living-person records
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

  const allMilestones = extractCalendarMilestones({
    people: input.people,
    events: input.events,
    privacy: input.privacy,
    referenceYear: input.referenceYear,
    includeLiving: false,
  });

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

import type { EntityPayload } from '@kinloom/core';
import { areJsonValuesEqual } from '../../../machines/entityEditor/reducers.js';
import type { RelativeRelation } from './fieldTypes.js';
import { asString, asStringArray } from './fieldTypes.js';

export interface ParsedHistoricalDate {
  readonly status: 'empty' | 'valid' | 'suggestion' | 'invalid';
  readonly normalized: string;
  readonly humanLabel: string;
  readonly hint?: string;
}

export interface VitalDatesEvaluation {
  readonly chronologyError: string | null;
  readonly hasInvalidDate: boolean;
}

interface InternalParsedHistoricalDate {
  readonly result: ParsedHistoricalDate;
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const MONTH_LOOKUP: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const RE_EDTF_DECADE = /^(\d{3})X$/i;
const RE_EDTF_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?([~?])?$/;
const RE_NATURAL_DECADE = /^(?:(?:about|abt\.?|circa|ca\.?|c\.?)\s+)?(\d{3})0s$/i;
const RE_LEADING_APPROX = /^(?:about|abt\.?|circa|ca\.?|c\.?|~)\s*(.+)$/i;
const RE_MDY_TEXT = /^([a-zA-Z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})([~?])?$/;
const RE_DMY_TEXT = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-zA-Z]+)\.?,?\s+(\d{4})([~?])?$/;
const RE_MY_TEXT = /^([a-zA-Z]+)\.?,?\s+(\d{4})([~?])?$/;
const RE_SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const RE_BARE_YEAR = /^\d{4}$/;

const EMPTY_DATE_RESULT: ParsedHistoricalDate = { status: 'empty', normalized: '', humanLabel: '' };
const EMPTY_INTERNAL_DATE: InternalParsedHistoricalDate = {
  result: EMPTY_DATE_RESULT,
  year: 0,
  month: 0,
  day: 0,
};

let cachedMaxYear = 0;
let cachedYearStartMs = 0;
let cachedYearEndMs = 0;

function getMaxAllowedYear(): number {
  const nowMs = Date.now();
  if (nowMs >= cachedYearStartMs && nowMs < cachedYearEndMs) {
    return cachedMaxYear;
  }
  const now = new Date(nowMs);
  const year = now.getFullYear();
  cachedMaxYear = year;
  cachedYearStartMs = new Date(year, 0, 1).getTime();
  cachedYearEndMs = new Date(year + 1, 0, 1).getTime();
  return year;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return DAYS_IN_MONTH[month] ?? 0;
}

function isValidMonthDay(year: number, month: number, day: number | undefined, maxYear: number): boolean {
  if (!Number.isInteger(year) || year < 1000 || year > maxYear) {
    return false;
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return false;
  }
  if (day === undefined) {
    return true;
  }
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    return false;
  }
  return day <= daysInGregorianMonth(year, month);
}

function formatReadableEdtf(year: number, month?: number, day?: number, qualifier?: '~' | '?'): string {
  const monthName = month !== undefined ? MONTH_NAMES[month - 1] : undefined;
  let core = String(year);
  if (monthName && day !== undefined) {
    core = `${monthName} ${day}, ${year}`;
  } else if (monthName) {
    core = `${monthName} ${year}`;
  }
  if (qualifier === '~') {
    return `About ${core}`;
  }
  if (qualifier === '?') {
    return `${core} (uncertain)`;
  }
  return core;
}

function parseHistoricalDateInternal(raw: string, maxYear: number): InternalParsedHistoricalDate {
  const trimmed = raw.trim();
  if (!trimmed) {
    return EMPTY_INTERNAL_DATE;
  }
  const maxDecade = Math.floor(maxYear / 10) * 10;
  const ch0 = trimmed.charCodeAt(0);
  const lastCh = trimmed.charCodeAt(trimmed.length - 1);
  const startsWithDigit = ch0 >= 48 && ch0 <= 57;

  if (startsWithDigit) {
    // 1. Canonical EDTF decade: 184X
    if (trimmed.length === 4 && (lastCh === 88 || lastCh === 120)) {
      const edtfDecade = RE_EDTF_DECADE.exec(trimmed);
      if (edtfDecade) {
        const decadeStart = Number(`${edtfDecade[1]}0`);
        if (decadeStart >= 1000 && decadeStart <= maxDecade) {
          return {
            result: {
              status: 'valid',
              normalized: `${edtfDecade[1]}X`,
              humanLabel: `${decadeStart}s`,
            },
            year: decadeStart,
            month: 0,
            day: 0,
          };
        }
      }
    }

    // 2. Canonical EDTF: YYYY, YYYY-MM, YYYY-MM-DD with optional trailing ~ or ?
    const edtfMatch = RE_EDTF_DATE.exec(trimmed);
    if (edtfMatch) {
      const year = Number(edtfMatch[1]);
      const month = edtfMatch[2] ? Number(edtfMatch[2]) : undefined;
      const day = edtfMatch[3] ? Number(edtfMatch[3]) : undefined;
      const qualifier = edtfMatch[4] as '~' | '?' | undefined;
      if (
        month !== undefined ? isValidMonthDay(year, month, day, maxYear) : year >= 1000 && year <= maxYear
      ) {
        return {
          result: {
            status: 'valid',
            normalized: trimmed,
            humanLabel: formatReadableEdtf(year, month, day, qualifier),
          },
          year,
          month: month ?? 0,
          day: day ?? 0,
        };
      }
      return {
        result: {
          status: 'invalid',
          normalized: trimmed,
          humanLabel: '',
          hint:
            year > maxYear
              ? `Year ${year} is in the future — enter ${maxYear} or earlier.`
              : 'Check that date (e.g. June 14, 1845 or 1845).',
        },
        year: 0,
        month: 0,
        day: 0,
      };
    }

    // 3. Natural decade without prefix: "1840s"
    if (lastCh === 115 || lastCh === 83) {
      const decadeMatch = RE_NATURAL_DECADE.exec(trimmed);
      if (decadeMatch) {
        const decadeStart = Number(`${decadeMatch[1]}0`);
        if (decadeStart >= 1000 && decadeStart <= maxDecade) {
          return {
            result: {
              status: 'suggestion',
              normalized: `${decadeMatch[1]}X`,
              humanLabel: `${decadeStart}s`,
            },
            year: decadeStart,
            month: 0,
            day: 0,
          };
        }
      }
    }

    // 8. US slash date "M/D/YYYY" (e.g., "6/14/1845")
    if (trimmed.includes('/')) {
      const slashMatch = RE_SLASH_DATE.exec(trimmed);
      if (slashMatch) {
        const month = Number(slashMatch[1]);
        const day = Number(slashMatch[2]);
        const year = Number(slashMatch[3]);
        if (isValidMonthDay(year, month, day, maxYear)) {
          const normalized = `${year}-${pad2(month)}-${pad2(day)}`;
          return {
            result: {
              status: 'suggestion',
              normalized,
              humanLabel: formatReadableEdtf(year, month, day),
            },
            year,
            month,
            day,
          };
        }
      }
    }

    // 6. "DD Month YYYY" (e.g., "14 June 1845")
    const dmyTextMatch = RE_DMY_TEXT.exec(trimmed);
    if (dmyTextMatch) {
      const day = Number(dmyTextMatch[1]);
      const month = MONTH_LOOKUP[(dmyTextMatch[2] ?? '').toLowerCase()];
      const year = Number(dmyTextMatch[3]);
      const qualifier = dmyTextMatch[4] as '~' | '?' | undefined;
      if (month && isValidMonthDay(year, month, day, maxYear)) {
        const normalized = `${year}-${pad2(month)}-${pad2(day)}${qualifier ?? ''}`;
        return {
          result: {
            status: 'suggestion',
            normalized,
            humanLabel: formatReadableEdtf(year, month, day, qualifier),
          },
          year,
          month,
          day,
        };
      }
    }
  } else {
    // 3. Natural decade with prefix: "about 1840s", "c. 1840s"
    if (lastCh === 115 || lastCh === 83) {
      const decadeMatch = RE_NATURAL_DECADE.exec(trimmed);
      if (decadeMatch) {
        const decadeStart = Number(`${decadeMatch[1]}0`);
        if (decadeStart >= 1000 && decadeStart <= maxDecade) {
          return {
            result: {
              status: 'suggestion',
              normalized: `${decadeMatch[1]}X`,
              humanLabel: `${decadeStart}s`,
            },
            year: decadeStart,
            month: 0,
            day: 0,
          };
        }
      }
    }

    // 4. Leading approximate prefixes: "about 1842", "c. June 1842", "circa June 14, 1842", "~1842"
    const leadingApprox = RE_LEADING_APPROX.exec(trimmed);
    if (leadingApprox?.[1] && leadingApprox[1].trim() !== trimmed) {
      const inner = parseHistoricalDateInternal(leadingApprox[1], maxYear);
      if (inner.result.status === 'valid' || inner.result.status === 'suggestion') {
        const normalized =
          inner.result.normalized.endsWith('~') ||
          inner.result.normalized.endsWith('?') ||
          inner.result.normalized.endsWith('X')
            ? inner.result.normalized
            : `${inner.result.normalized}~`;
        const humanLabel = inner.result.humanLabel.startsWith('About ')
          ? inner.result.humanLabel
          : `About ${inner.result.humanLabel}`;
        return {
          result: {
            status: 'suggestion',
            normalized,
            humanLabel,
          },
          year: inner.year,
          month: inner.month,
          day: inner.day,
        };
      }
    }

    // 5. "Month DD, YYYY" or "Month DD YYYY" (e.g., "June 14, 1845")
    const mdyTextMatch = RE_MDY_TEXT.exec(trimmed);
    if (mdyTextMatch) {
      const month = MONTH_LOOKUP[(mdyTextMatch[1] ?? '').toLowerCase()];
      const day = Number(mdyTextMatch[2]);
      const year = Number(mdyTextMatch[3]);
      const qualifier = mdyTextMatch[4] as '~' | '?' | undefined;
      if (month && isValidMonthDay(year, month, day, maxYear)) {
        const normalized = `${year}-${pad2(month)}-${pad2(day)}${qualifier ?? ''}`;
        return {
          result: {
            status: 'suggestion',
            normalized,
            humanLabel: formatReadableEdtf(year, month, day, qualifier),
          },
          year,
          month,
          day,
        };
      }
    }

    // 7. "Month YYYY" (e.g., "June 1845")
    const myTextMatch = RE_MY_TEXT.exec(trimmed);
    if (myTextMatch) {
      const month = MONTH_LOOKUP[(myTextMatch[1] ?? '').toLowerCase()];
      const year = Number(myTextMatch[2]);
      const qualifier = myTextMatch[3] as '~' | '?' | undefined;
      if (month && isValidMonthDay(year, month, undefined, maxYear)) {
        const normalized = `${year}-${pad2(month)}${qualifier ?? ''}`;
        return {
          result: {
            status: 'suggestion',
            normalized,
            humanLabel: formatReadableEdtf(year, month, undefined, qualifier),
          },
          year,
          month,
          day: 0,
        };
      }
    }
  }

  return {
    result: {
      status: 'invalid',
      normalized: trimmed,
      humanLabel: '',
      hint: 'Try a year like 1845, “June 14, 1845”, or “about 1842”.',
    },
    year: 0,
    month: 0,
    day: 0,
  };
}

/**
 * Parses both canonical EDTF dates (`1845`, `1845-06`, `1845-06-14`, `1842~`, `1842?`, `184X`)
 * and forgiving natural historical inputs (`about 1842`, `c. June 1842`, `1840s`, `June 14, 1845`,
 * `14 Jun 1845`, `6/14/1845`).
 */
export function parseNaturalHistoricalDate(raw: string): ParsedHistoricalDate {
  return parseHistoricalDateInternal(raw, getMaxAllowedYear()).result;
}

function evaluateChronologyFromParsed(
  birth: InternalParsedHistoricalDate,
  death: InternalParsedHistoricalDate
): string | null {
  if (birth.year === 0 || death.year === 0) {
    return null;
  }
  const isEarlier =
    death.year < birth.year ||
    (death.year === birth.year && birth.month > 0 && death.month > 0 && death.month < birth.month) ||
    (death.year === birth.year &&
      birth.month === death.month &&
      birth.day > 0 &&
      death.day > 0 &&
      death.day < birth.day);

  if (isEarlier) {
    return `Death date (${death.result.humanLabel || death.year}) is earlier than birth date (${birth.result.humanLabel || birth.year}). Double-check the dates.`;
  }
  if (death.year - birth.year > 125) {
    return `Lifespan of ${death.year - birth.year} years (${birth.year}–${death.year}) exceeds 125 years — double-check for a typo before saving.`;
  }
  return null;
}

export function evaluateVitalDates(
  birthRaw: string,
  deathRaw: string,
  isLiving: boolean
): VitalDatesEvaluation {
  const maxYear = getMaxAllowedYear();
  const birth = parseHistoricalDateInternal(birthRaw, maxYear);
  if (isLiving) {
    return {
      chronologyError: null,
      hasInvalidDate: birth.result.status === 'invalid',
    };
  }
  const death = parseHistoricalDateInternal(deathRaw, maxYear);
  return {
    chronologyError: evaluateChronologyFromParsed(birth, death),
    hasInvalidDate: birth.result.status === 'invalid' || death.result.status === 'invalid',
  };
}

export function hasInvalidVitalDate(birthRaw: string, deathRaw: string, isLiving: boolean): boolean {
  const maxYear = getMaxAllowedYear();
  if (parseHistoricalDateInternal(birthRaw, maxYear).result.status === 'invalid') {
    return true;
  }
  if (!isLiving && parseHistoricalDateInternal(deathRaw, maxYear).result.status === 'invalid') {
    return true;
  }
  return false;
}

export function checkVitalDateChronology(
  birthRaw: string,
  deathRaw: string,
  isLiving: boolean
): string | null {
  if (isLiving) {
    return null;
  }
  const maxYear = getMaxAllowedYear();
  const birth = parseHistoricalDateInternal(birthRaw, maxYear);
  if (birth.year === 0) {
    return null;
  }
  const death = parseHistoricalDateInternal(deathRaw, maxYear);
  return evaluateChronologyFromParsed(birth, death);
}

export function formatPersonPreviewLifespan(birthRaw: string, deathRaw: string, isLiving: boolean): string {
  if (isLiving) {
    return 'Living · Privacy Protected';
  }
  const maxYear = getMaxAllowedYear();
  const birth = parseHistoricalDateInternal(birthRaw, maxYear).result;
  const death = parseHistoricalDateInternal(deathRaw, maxYear).result;
  const birthLabel = birth.status === 'valid' || birth.status === 'suggestion' ? birth.humanLabel : '';
  const deathLabel = death.status === 'valid' || death.status === 'suggestion' ? death.humanLabel : '';

  if (birthLabel && deathLabel) {
    const bothBareYears = RE_BARE_YEAR.test(birthLabel) && RE_BARE_YEAR.test(deathLabel);
    return bothBareYears ? `${birthLabel}–${deathLabel}` : `${birthLabel} – ${deathLabel}`;
  }
  if (birthLabel) {
    return `b. ${birthLabel}`;
  }
  if (deathLabel) {
    return `d. ${deathLabel}`;
  }
  return 'Dates not entered yet';
}

export function computeSyncedFullName(
  prevGiven: string,
  prevSurname: string,
  prevFull: string,
  nextGiven: string,
  nextSurname: string
): string | null {
  const prevCombined = `${prevGiven.trim()} ${prevSurname.trim()}`.trim();
  const currentFull = prevFull.trim();
  if (!currentFull || currentFull === prevCombined) {
    return `${nextGiven.trim()} ${nextSurname.trim()}`.trim();
  }
  return null;
}

export interface PersonEditChangeSummary {
  readonly changedCount: number;
  readonly changedLabels: readonly string[];
  readonly suggestedSummary: string;
}

const PERSON_FIELD_LABELS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'full_name', label: 'name' },
  { key: 'given_name', label: 'given name' },
  { key: 'surname', label: 'surname' },
  { key: 'birth_edtf', label: 'birth date' },
  { key: 'death_edtf', label: 'death date' },
  { key: 'alt_names', label: 'nicknames' },
  { key: 'is_living', label: 'living status' },
  { key: 'sex', label: 'sex' },
  { key: 'lineage_group', label: 'family branch' },
  { key: 'pronunciation', label: 'pronunciation' },
];

export function areStringArraysEqual(before: unknown, after: unknown): boolean {
  if (before === after) {
    return true;
  }
  const a = asStringArray(before);
  const b = asStringArray(after);
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export function suggestPersonEditSummary(
  baseSnapshot: EntityPayload,
  draft: EntityPayload,
  options?: { readonly citationChanged?: boolean }
): PersonEditChangeSummary {
  const changedLabels: string[] = [];
  if (baseSnapshot !== draft) {
    for (const field of PERSON_FIELD_LABELS) {
      const before = baseSnapshot[field.key];
      const after = draft[field.key];
      if (before === after) {
        continue;
      }
      const same =
        field.key === 'alt_names'
          ? areStringArraysEqual(before, after)
          : field.key === 'is_living'
            ? Boolean(before) === Boolean(after)
            : field.key === 'pronunciation'
              ? areJsonValuesEqual(before ?? null, after ?? null)
              : asString(before).trim() === asString(after).trim();
      if (!same) {
        changedLabels.push(field.label);
      }
    }
  }

  if (options?.citationChanged) {
    changedLabels.push('source status');
  }

  // Collapse given name + surname + name into a single "name" label when synced together
  const hasFullNameChange = changedLabels.includes('name');
  const deduped = hasFullNameChange
    ? changedLabels.filter((label) => label !== 'given name' && label !== 'surname')
    : changedLabels;

  if (deduped.length === 0) {
    return { changedCount: 0, changedLabels: [], suggestedSummary: '' };
  }
  if (deduped.length === 1) {
    return {
      changedCount: 1,
      changedLabels: deduped,
      suggestedSummary: `Updated ${deduped[0]}`,
    };
  }
  if (deduped.length === 2) {
    return {
      changedCount: 2,
      changedLabels: deduped,
      suggestedSummary: `Updated ${deduped[0]} and ${deduped[1]}`,
    };
  }
  return {
    changedCount: deduped.length,
    changedLabels: deduped,
    suggestedSummary: `Updated ${deduped[0]}, ${deduped[1]}, and ${deduped.length - 2} more`,
  };
}

export function buildPersonCreateSummarySuggestions(
  fullName: string,
  relativeContext?: { readonly relation: RelativeRelation; readonly anchorPersonName: string } | null,
  mode: 'create' | 'link' = 'create'
): readonly string[] {
  const cleanName = fullName.trim();
  const verb = mode === 'link' ? 'Linked' : 'Added';
  const primary = relativeContext
    ? `${verb} ${cleanName || 'relative'} as ${relativeContext.relation} of ${relativeContext.anchorPersonName}`
    : cleanName
      ? `Added ${cleanName} to family archive`
      : 'Added new family member';
  return [primary, 'From census or vital record', 'From family photo album', 'From family memory'];
}

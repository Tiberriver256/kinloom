import type { EntityPayload } from '@kinloom/core';
import type { RelativeRelation } from './fieldTypes.js';
import { asString, asStringArray } from './fieldTypes.js';

export interface ParsedHistoricalDate {
  readonly status: 'empty' | 'valid' | 'suggestion' | 'invalid';
  readonly normalized: string;
  readonly humanLabel: string;
  readonly hint?: string;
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

function getMaxAllowedYear(): number {
  return new Date().getFullYear();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidMonthDay(year: number, month: number, day?: number): boolean {
  const maxYear = getMaxAllowedYear();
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
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= maxDay;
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

/**
 * Parses both canonical EDTF dates (`1845`, `1845-06`, `1845-06-14`, `1842~`, `1842?`, `184X`)
 * and forgiving natural historical inputs (`about 1842`, `c. June 1842`, `1840s`, `June 14, 1845`,
 * `14 Jun 1845`, `6/14/1845`).
 */
export function parseNaturalHistoricalDate(raw: string): ParsedHistoricalDate {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { status: 'empty', normalized: '', humanLabel: '' };
  }
  const maxYear = getMaxAllowedYear();
  const maxDecade = Math.floor(maxYear / 10) * 10;

  // 1. Canonical EDTF decade: 184X
  const edtfDecade = /^(\d{3})X$/i.exec(trimmed);
  if (edtfDecade) {
    const decadeStart = Number(`${edtfDecade[1]}0`);
    if (decadeStart >= 1000 && decadeStart <= maxDecade) {
      return {
        status: 'valid',
        normalized: `${edtfDecade[1]}X`,
        humanLabel: `${decadeStart}s`,
      };
    }
  }

  // 2. Canonical EDTF: YYYY, YYYY-MM, YYYY-MM-DD with optional trailing ~ or ?
  const edtfMatch = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?([~?])?$/.exec(trimmed);
  if (edtfMatch) {
    const year = Number(edtfMatch[1]);
    const month = edtfMatch[2] ? Number(edtfMatch[2]) : undefined;
    const day = edtfMatch[3] ? Number(edtfMatch[3]) : undefined;
    const qualifier = edtfMatch[4] as '~' | '?' | undefined;
    if (month !== undefined ? isValidMonthDay(year, month, day) : year >= 1000 && year <= maxYear) {
      return {
        status: 'valid',
        normalized: trimmed,
        humanLabel: formatReadableEdtf(year, month, day, qualifier),
      };
    }
    return {
      status: 'invalid',
      normalized: trimmed,
      humanLabel: '',
      hint:
        year > maxYear
          ? `Year ${year} is in the future — enter ${maxYear} or earlier.`
          : 'Check that date (e.g. June 14, 1845 or 1845).',
    };
  }

  // 3. Natural decade: "1840s", "about 1840s", "c. 1840s"
  const decadeMatch = /^(?:(?:about|abt\.?|circa|ca\.?|c\.?)\s+)?(\d{3})0s$/i.exec(trimmed);
  if (decadeMatch) {
    const decadeStart = Number(`${decadeMatch[1]}0`);
    if (decadeStart >= 1000 && decadeStart <= maxDecade) {
      return {
        status: 'suggestion',
        normalized: `${decadeMatch[1]}X`,
        humanLabel: `${decadeStart}s`,
      };
    }
  }

  // 4. Leading approximate prefixes: "about 1842", "c. June 1842", "circa June 14, 1842", "~1842"
  const leadingApprox = /^(?:about|abt\.?|circa|ca\.?|c\.?|~)\s*(.+)$/i.exec(trimmed);
  if (leadingApprox?.[1] && leadingApprox[1].trim() !== trimmed) {
    const inner = parseNaturalHistoricalDate(leadingApprox[1]);
    if (inner.status === 'valid' || inner.status === 'suggestion') {
      const normalized =
        inner.normalized.endsWith('~') || inner.normalized.endsWith('?') || inner.normalized.endsWith('X')
          ? inner.normalized
          : `${inner.normalized}~`;
      const humanLabel = inner.humanLabel.startsWith('About ')
        ? inner.humanLabel
        : `About ${inner.humanLabel}`;
      return {
        status: 'suggestion',
        normalized,
        humanLabel,
      };
    }
  }

  // 5. "Month DD, YYYY" or "Month DD YYYY" (e.g., "June 14, 1845")
  const mdyTextMatch = /^([a-zA-Z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})([~?])?$/.exec(trimmed);
  if (mdyTextMatch) {
    const month = MONTH_LOOKUP[(mdyTextMatch[1] ?? '').toLowerCase()];
    const day = Number(mdyTextMatch[2]);
    const year = Number(mdyTextMatch[3]);
    const qualifier = mdyTextMatch[4] as '~' | '?' | undefined;
    if (month && isValidMonthDay(year, month, day)) {
      const normalized = `${year}-${pad2(month)}-${pad2(day)}${qualifier ?? ''}`;
      return {
        status: 'suggestion',
        normalized,
        humanLabel: formatReadableEdtf(year, month, day, qualifier),
      };
    }
  }

  // 6. "DD Month YYYY" (e.g., "14 June 1845")
  const dmyTextMatch = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-zA-Z]+)\.?,?\s+(\d{4})([~?])?$/.exec(trimmed);
  if (dmyTextMatch) {
    const day = Number(dmyTextMatch[1]);
    const month = MONTH_LOOKUP[(dmyTextMatch[2] ?? '').toLowerCase()];
    const year = Number(dmyTextMatch[3]);
    const qualifier = dmyTextMatch[4] as '~' | '?' | undefined;
    if (month && isValidMonthDay(year, month, day)) {
      const normalized = `${year}-${pad2(month)}-${pad2(day)}${qualifier ?? ''}`;
      return {
        status: 'suggestion',
        normalized,
        humanLabel: formatReadableEdtf(year, month, day, qualifier),
      };
    }
  }

  // 7. "Month YYYY" (e.g., "June 1845")
  const myTextMatch = /^([a-zA-Z]+)\.?,?\s+(\d{4})([~?])?$/.exec(trimmed);
  if (myTextMatch) {
    const month = MONTH_LOOKUP[(myTextMatch[1] ?? '').toLowerCase()];
    const year = Number(myTextMatch[2]);
    const qualifier = myTextMatch[3] as '~' | '?' | undefined;
    if (month && isValidMonthDay(year, month)) {
      const normalized = `${year}-${pad2(month)}${qualifier ?? ''}`;
      return {
        status: 'suggestion',
        normalized,
        humanLabel: formatReadableEdtf(year, month, undefined, qualifier),
      };
    }
  }

  // 8. US slash date "M/D/YYYY" (e.g., "6/14/1845")
  const slashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    if (isValidMonthDay(year, month, day)) {
      const normalized = `${year}-${pad2(month)}-${pad2(day)}`;
      return {
        status: 'suggestion',
        normalized,
        humanLabel: formatReadableEdtf(year, month, day),
      };
    }
  }

  return {
    status: 'invalid',
    normalized: trimmed,
    humanLabel: '',
    hint: 'Try a year like 1845, “June 14, 1845”, or “about 1842”.',
  };
}

export function hasInvalidVitalDate(birthRaw: string, deathRaw: string, isLiving: boolean): boolean {
  if (parseNaturalHistoricalDate(birthRaw).status === 'invalid') {
    return true;
  }
  if (!isLiving && parseNaturalHistoricalDate(deathRaw).status === 'invalid') {
    return true;
  }
  return false;
}

function extractDateTuple(raw: string): readonly [number, number, number] | null {
  const parsed = parseNaturalHistoricalDate(raw);
  if (parsed.status === 'empty' || parsed.status === 'invalid') {
    return null;
  }
  const decadeMatch = /^(\d{3})X$/i.exec(parsed.normalized);
  if (decadeMatch) {
    return [Number(`${decadeMatch[1]}0`), 0, 0];
  }
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(parsed.normalized);
  if (!match) {
    return null;
  }
  return [Number(match[1]), match[2] ? Number(match[2]) : 0, match[3] ? Number(match[3]) : 0];
}

export function checkVitalDateChronology(
  birthRaw: string,
  deathRaw: string,
  isLiving: boolean
): string | null {
  if (isLiving) {
    return null;
  }
  const birth = extractDateTuple(birthRaw);
  const death = extractDateTuple(deathRaw);
  if (!birth || !death) {
    return null;
  }
  const isEarlier =
    death[0] < birth[0] ||
    (death[0] === birth[0] && birth[1] > 0 && death[1] > 0 && death[1] < birth[1]) ||
    (death[0] === birth[0] && birth[1] === death[1] && birth[2] > 0 && death[2] > 0 && death[2] < birth[2]);

  if (isEarlier) {
    const birthParsed = parseNaturalHistoricalDate(birthRaw);
    const deathParsed = parseNaturalHistoricalDate(deathRaw);
    return `Death date (${deathParsed.humanLabel || death[0]}) is earlier than birth date (${birthParsed.humanLabel || birth[0]}). Double-check the dates.`;
  }
  if (death[0] - birth[0] > 125) {
    return `Lifespan of ${death[0] - birth[0]} years (${birth[0]}–${death[0]}) exceeds 125 years — double-check for a typo before saving.`;
  }
  return null;
}

export function formatPersonPreviewLifespan(birthRaw: string, deathRaw: string, isLiving: boolean): string {
  if (isLiving) {
    return 'Living · Privacy Protected';
  }
  const birth = parseNaturalHistoricalDate(birthRaw);
  const death = parseNaturalHistoricalDate(deathRaw);
  const birthLabel = birth.status === 'valid' || birth.status === 'suggestion' ? birth.humanLabel : '';
  const deathLabel = death.status === 'valid' || death.status === 'suggestion' ? death.humanLabel : '';

  if (birthLabel && deathLabel) {
    const bothBareYears = /^\d{4}$/.test(birthLabel) && /^\d{4}$/.test(deathLabel);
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

export function suggestPersonEditSummary(
  baseSnapshot: EntityPayload,
  draft: EntityPayload,
  options?: { readonly citationChanged?: boolean }
): PersonEditChangeSummary {
  const changedLabels: string[] = [];
  for (const field of PERSON_FIELD_LABELS) {
    const before = baseSnapshot[field.key];
    const after = draft[field.key];
    const same =
      field.key === 'alt_names'
        ? JSON.stringify(asStringArray(before)) === JSON.stringify(asStringArray(after))
        : field.key === 'is_living'
          ? Boolean(before) === Boolean(after)
          : field.key === 'pronunciation'
            ? JSON.stringify(before ?? null) === JSON.stringify(after ?? null)
            : asString(before).trim() === asString(after).trim();
    if (!same) {
      changedLabels.push(field.label);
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

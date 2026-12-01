import { CliValidationError } from '../../../errors.js';

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export type WeekdayName = (typeof WEEKDAY_NAMES)[number];

export const MONTH_NAMES = [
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
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export interface CalendarDate extends CalendarDateParts {
  readonly iso: string;
  readonly epochDay: number;
}

export interface YearsMonthsDays {
  readonly years: number;
  readonly months: number;
  readonly days: number;
}

export interface CalendarDateDiff {
  readonly startDate: string;
  readonly endDate: string;
  readonly startWeekday: WeekdayName;
  readonly endWeekday: WeekdayName;
  readonly startFormatted: string;
  readonly endFormatted: string;
  readonly direction: 'forward' | 'same' | 'reversed';
  readonly reversed: boolean;
  readonly totalDays: number;
  readonly absDays: number;
  readonly years: number;
  readonly remainingDays: number;
  readonly yearsMonthsDays: YearsMonthsDays;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) {
    return 29;
  }
  return DAYS_IN_MONTH[month] ?? 0;
}

// Howard Hinnant's civil-from/to-days algorithm (proleptic Gregorian, exact integer UTC days since 1970-01-01).
export function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mPrime = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mPrime + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function civilFromDays(epochDay: number): CalendarDateParts {
  const z = epochDay + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = y + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

function formatIsoParts(parts: CalendarDateParts): string {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function makeCalendarDate(year: number, month: number, day: number): CalendarDate {
  return {
    iso: formatIsoParts({ year, month, day }),
    year,
    month,
    day,
    epochDay: daysFromCivil(year, month, day),
  };
}

export function parseCalendarDate(raw: string, label = 'date'): CalendarDate {
  const trimmed = raw.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) {
    throw new CliValidationError(`Invalid ${label} '${raw}'. Expected ISO calendar date YYYY-MM-DD.`);
  }
  const year = Number.parseInt(match[1] ?? '', 10);
  const month = Number.parseInt(match[2] ?? '', 10);
  const day = Number.parseInt(match[3] ?? '', 10);
  if (year < 1 || month < 1 || month > 12) {
    throw new CliValidationError(`Invalid ${label} '${raw}'. Month must be 01..12 and year must be >= 0001.`);
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new CliValidationError(
      `Invalid ${label} '${raw}'. Day ${String(day).padStart(2, '0')} is out of range for ${match[1]}-${match[2]} (max ${maxDay}).`
    );
  }
  return makeCalendarDate(year, month, day);
}

export function getWeekdayName(date: CalendarDate): WeekdayName {
  // 1970-01-01 (epochDay 0) was Thursday (index 4 when Sunday = 0).
  const idx = (((date.epochDay + 4) % 7) + 7) % 7;
  return WEEKDAY_NAMES[idx] ?? 'Sunday';
}

export function getIsoWeekday(date: CalendarDate): number {
  const sunIdx = (((date.epochDay + 4) % 7) + 7) % 7;
  return sunIdx === 0 ? 7 : sunIdx;
}

export function formatLongDate(date: CalendarDate): string {
  const weekday = getWeekdayName(date);
  const monthName = MONTH_NAMES[date.month - 1];
  return `${weekday}, ${date.day} ${monthName} ${date.year}`;
}

function anniversaryDate(start: CalendarDate, yearsOffset: number): CalendarDate {
  const targetYear = start.year + yearsOffset;
  if (start.month === 2 && start.day === 29 && !isLeapYear(targetYear)) {
    return makeCalendarDate(targetYear, 3, 1);
  }
  return makeCalendarDate(targetYear, start.month, start.day);
}

function addMonthsClamped(base: CalendarDate, monthsOffset: number): CalendarDate {
  const totalMonths = base.year * 12 + (base.month - 1) + monthsOffset;
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  const day = Math.min(base.day, daysInMonth(year, month));
  return makeCalendarDate(year, month, day);
}

export function computeDateDiff(start: CalendarDate, end: CalendarDate): CalendarDateDiff {
  const rawDays = end.epochDay - start.epochDay;
  const reversed = rawDays < 0;
  const direction: CalendarDateDiff['direction'] =
    rawDays > 0 ? 'forward' : rawDays < 0 ? 'reversed' : 'same';
  const lo = reversed ? end : start;
  const hi = reversed ? start : end;
  const absDays = hi.epochDay - lo.epochDay;

  let years = hi.year - lo.year;
  let anniv = anniversaryDate(lo, years);
  if (anniv.epochDay > hi.epochDay) {
    years -= 1;
    anniv = anniversaryDate(lo, years);
  }
  const remainingDays = hi.epochDay - anniv.epochDay;

  let months = Math.min(11, (hi.year - anniv.year) * 12 + (hi.month - anniv.month));
  let monthAnchor = addMonthsClamped(anniv, months);
  if (monthAnchor.epochDay > hi.epochDay) {
    months -= 1;
    monthAnchor = addMonthsClamped(anniv, months);
  }
  const days = hi.epochDay - monthAnchor.epochDay;

  return {
    startDate: start.iso,
    endDate: end.iso,
    startWeekday: getWeekdayName(start),
    endWeekday: getWeekdayName(end),
    startFormatted: formatLongDate(start),
    endFormatted: formatLongDate(end),
    direction,
    reversed,
    totalDays: rawDays,
    absDays,
    years,
    remainingDays,
    yearsMonthsDays: { years, months, days },
  };
}

import { MONTHS } from '@kinloom/core';

export type EdtfFormatRegister = 'archival' | 'public';

export interface FormatArchivalEdtfOptions {
  readonly register?: EdtfFormatRegister;
}

const OLD_STYLE_DOUBLE_YEAR_RE = /^(\d{4})\/(\d{1,2})([~?%]?)$/;
const OLD_STYLE_FULL_DATE_RE = /^(\d{4})\/(\d{1,2})-(\d{2})-(\d{2})([~?%]?)$/;
const OLD_STYLE_MONTH_DATE_RE = /^(\d{4})\/(\d{1,2})-(\d{2})([~?%]?)$/;
const JULIAN_GREGORIAN_PROSE_RE =
  /^(?:\d{1,2}\/\d{1,2}\s+[A-Za-z]+\s+\d{4}(?:\/\d{1,2})?|(?:[A-Za-z]+\s+\d{1,2},\s+|\d{1,2}\s+[A-Za-z]+\s+)\d{4}\/\d{1,2})$/;

/**
 * Normalize era designations without periods (BCE/CE, BC/AD) and place AD before year numbers
 * (e.g. "50 A.D." -> "AD 50", "176 B.C.E." -> "176 BCE"), preserving "AD" after spelled-out centuries.
 */
export function normalizeEraDesignations(value: string): string {
  return value
    .replaceAll(/\bB\.C\.E\.(?=\s|$|[),.;:])/g, 'BCE')
    .replaceAll(/\bC\.E\.(?=\s|$|[),.;:])/g, 'CE')
    .replaceAll(/\bB\.C\.(?=\s|$|[),.;:])/g, 'BC')
    .replaceAll(/\bA\.D\.(?=\s|$|[),.;:])/g, 'AD')
    .replaceAll(/\b(\d{1,4})\s+AD\b/g, 'AD $1');
}

function getQualifierPrefix(marker: string | undefined, register: EdtfFormatRegister): string {
  if (marker === '~' || marker === '%') {
    return register === 'public' ? 'about ' : 'c. ';
  }
  if (marker === '?') {
    return register === 'public' ? 'estimated ' : 'est. ';
  }
  return '';
}

function formatSingleArchivalPoint(rawPart: string, register: EdtfFormatRegister): string {
  const trimmed = normalizeEraDesignations(rawPart.trim());
  if (!trimmed) {
    return '';
  }

  let prefix = '';
  let core = trimmed;
  const lastChar = core.at(-1);
  if (lastChar === '~' || lastChar === '%' || lastChar === '?') {
    prefix = getQualifierPrefix(lastChar, register);
    core = core.slice(0, -1);
  }

  const bceYearMatch = /^-(\d{1,4})$/.exec(core);
  if (bceYearMatch) {
    const absYear = Number(bceYearMatch[1]);
    if (absYear > 0) {
      return `${prefix}${absYear} BCE`;
    }
  }

  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(core);
  if (dayMatch) {
    const year = dayMatch[1];
    const monthIdx = Number(dayMatch[2]) - 1;
    const day = Number(dayMatch[3]);
    if (monthIdx >= 0 && monthIdx < 12 && day >= 1 && day <= 31) {
      return `${prefix}${day} ${MONTHS[monthIdx]} ${year}`;
    }
  }

  const monthMatch = /^(\d{4})-(\d{2})$/.exec(core);
  if (monthMatch) {
    const year = monthMatch[1];
    const monthIdx = Number(monthMatch[2]) - 1;
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${prefix}${MONTHS[monthIdx]} ${year}`;
    }
  }

  const decadeMatch = /^(\d{3})X$/i.exec(core);
  if (decadeMatch) {
    return `${prefix}${Number(decadeMatch[1]) * 10}s`;
  }

  return `${prefix}${core}`;
}

/**
 * Format an EDTF date or interval into day-first human-readable archival notation
 * (e.g. "1778-01-05" -> "5 Jan 1778", "1781~" -> "c. 1781", "/1820" -> "Bef. 1820"),
 * while preserving Old Style double-dating ("1731/2", "11/21 July 1605") and normalizing
 * period-free era designations (BCE/CE, AD before numeral).
 *
 * Pass `{ register: 'public' }` for plain-English public labels ("about", "estimated", "before", "after").
 */
export function formatArchivalEdtfDate(
  edtf: string | number | null | undefined,
  options?: FormatArchivalEdtfOptions
): string {
  if (
    edtf === null ||
    edtf === undefined ||
    edtf === '' ||
    (typeof edtf === 'number' && !Number.isFinite(edtf))
  ) {
    return 'Undated';
  }
  const raw = String(edtf).trim();
  if (!raw) {
    return 'Undated';
  }

  const register: EdtfFormatRegister = options?.register ?? 'archival';

  // Preserve Old Style double-dated years and Julian/Gregorian dual dates verbatim
  const oldStyleYear = OLD_STYLE_DOUBLE_YEAR_RE.exec(raw);
  if (oldStyleYear) {
    const prefix = getQualifierPrefix(oldStyleYear[3], register);
    return `${prefix}${oldStyleYear[1]}/${oldStyleYear[2]}`;
  }

  const oldStyleFull = OLD_STYLE_FULL_DATE_RE.exec(raw);
  if (oldStyleFull) {
    const yearPair = `${oldStyleFull[1]}/${oldStyleFull[2]}`;
    const monthIdx = Number(oldStyleFull[3]) - 1;
    const day = Number(oldStyleFull[4]);
    const prefix = getQualifierPrefix(oldStyleFull[5], register);
    if (monthIdx >= 0 && monthIdx < 12 && day >= 1 && day <= 31) {
      return `${prefix}${day} ${MONTHS[monthIdx]} ${yearPair}`;
    }
  }

  const oldStyleMonth = OLD_STYLE_MONTH_DATE_RE.exec(raw);
  if (oldStyleMonth) {
    const yearPair = `${oldStyleMonth[1]}/${oldStyleMonth[2]}`;
    const monthIdx = Number(oldStyleMonth[3]) - 1;
    const prefix = getQualifierPrefix(oldStyleMonth[4], register);
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${prefix}${MONTHS[monthIdx]} ${yearPair}`;
    }
  }

  if (JULIAN_GREGORIAN_PROSE_RE.test(raw)) {
    return normalizeEraDesignations(raw);
  }

  const slashIdx = raw.indexOf('/');
  if (slashIdx !== -1) {
    const leftRaw = raw.slice(0, slashIdx).trim();
    const rightRaw = raw.slice(slashIdx + 1).trim();
    const leftOpen = !leftRaw || leftRaw === '..';
    const rightOpen = !rightRaw || rightRaw === '..';

    if (leftOpen && !rightOpen) {
      const boundPrefix = register === 'public' ? 'before ' : 'Bef. ';
      return `${boundPrefix}${formatSingleArchivalPoint(rightRaw, register)}`;
    }
    if (!leftOpen && rightOpen) {
      const boundPrefix = register === 'public' ? 'after ' : 'Aft. ';
      return `${boundPrefix}${formatSingleArchivalPoint(leftRaw, register)}`;
    }
    if (!leftOpen && !rightOpen) {
      const leftFmt = formatSingleArchivalPoint(leftRaw, register);
      const rightFmt = formatSingleArchivalPoint(rightRaw, register);
      const leftBce = /^(\d+)\s+BCE$/.exec(leftFmt);
      const rightBce = /^(\d+)\s+BCE$/.exec(rightFmt);
      if (leftBce && rightBce) {
        return `${leftBce[1]}–${rightBce[1]} BCE`;
      }
      const hasSpaces = leftFmt.includes(' ') || rightFmt.includes(' ');
      return hasSpaces ? `${leftFmt} – ${rightFmt}` : `${leftFmt}–${rightFmt}`;
    }
    return 'Undated';
  }

  return formatSingleArchivalPoint(raw, register);
}

/**
 * Format an EDTF date or interval with plain-English epistemic qualifiers
 * ("about", "estimated", "before", "after") for public-facing gallery and UI labels.
 */
export function formatPublicEdtfDate(edtf: string | number | null | undefined): string {
  return formatArchivalEdtfDate(edtf, { register: 'public' });
}

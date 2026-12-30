import { edtfYear, parseEdtfInterval } from '../edtf.js';
import { fastLocaleCompare } from '../fastCompare.js';
import type {
  ArchivalMediaKind,
  ArchiveBundle,
  BuildMode,
  MediaItem,
  Person,
  RawPerson,
} from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';

const MEMORIAL_OR_GRAVESTONE_RE =
  /\b(gravestone|headstone|tombstone|grave\s*marker|memorial|monument|cemetery|obituary|cenotaph|plaque)\b/i;

const NON_PHOTO_LIFESPAN_CAPTION_RE =
  /\b(gravestone|headstone|tombstone|grave\s*marker|memorial|monument|cemetery|obituary|cenotaph|plaque|document|deed|map\s+of|plat\s+map|atlas)\b/i;

const NON_LIVING_CAPTURE_KINDS = new Set<string>([
  'headstone',
  'gravestone',
  'memorial',
  'monument',
  'cemetery',
  'document',
  'document_scan',
  'record_scan',
  'map',
  'obituary',
]);

export interface MediaAgeResult {
  readonly age?: number | undefined;
  readonly minAge?: number | undefined;
  readonly maxAge?: number | undefined;
  readonly approximate: boolean;
  readonly label: string;
}

export interface ComputeAgeAtMediaDateOptions {
  readonly buildMode?: BuildMode | undefined;
}

export type MediaAgePersonInput = Pick<RawPerson, 'is_living' | 'full_name' | 'birth_edtf' | 'death_edtf'> & {
  readonly birth_year?: number | null | undefined;
  readonly death_year?: number | null | undefined;
};

export type MediaAgeMediaInput = Pick<MediaItem, 'kind' | 'date_edtf' | 'caption'> & {
  readonly file?: string | undefined;
  readonly extensions?: Record<string, unknown> | undefined;
};

export type MediaLifespanIssueKind = 'born_after_media' | 'died_before_media';

export interface MediaLifespanFinding {
  readonly mediaId: string;
  readonly mediaFile: string;
  readonly mediaKind: ArchivalMediaKind;
  readonly mediaDateEdtf: string;
  readonly mediaYearRange: readonly [number | null, number | null];
  readonly personId: string;
  readonly personName: string;
  readonly issue: MediaLifespanIssueKind;
  readonly personBirthYear: number | null;
  readonly personDeathYear: number | null;
  readonly yearDelta: number;
  readonly message: string;
}

interface ParsedDateSpan {
  readonly minYear: number | null;
  readonly maxYear: number | null;
  readonly month: number | null;
  readonly day: number | null;
  readonly precision: 'day' | 'month' | 'year' | 'range';
  readonly approximate: boolean;
}

function parseSinglePartDate(raw: string): ParsedDateSpan | null {
  const interval = parseEdtfInterval(raw);
  if (!interval) {
    const fallbackYear = edtfYear(raw);
    if (fallbackYear === null) {
      return null;
    }
    return {
      minYear: fallbackYear,
      maxYear: fallbackYear,
      month: null,
      day: null,
      precision: 'year',
      approximate: true,
    };
  }
  if (interval.precision === 'decade') {
    return {
      minYear: interval.year,
      maxYear: interval.year + 9,
      month: null,
      day: null,
      precision: 'range',
      approximate: true,
    };
  }
  return {
    minYear: interval.year,
    maxYear: interval.year,
    month: interval.month,
    day: interval.day,
    precision: interval.precision,
    approximate: interval.approximate,
  };
}

function parseDateSpan(raw: string | null | undefined, fallbackYear?: number | null): ParsedDateSpan | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    if (fallbackYear !== null && fallbackYear !== undefined) {
      return {
        minYear: fallbackYear,
        maxYear: fallbackYear,
        month: null,
        day: null,
        precision: 'year',
        approximate: false,
      };
    }
    return null;
  }

  const slashIdx = trimmed.indexOf('/');
  if (slashIdx !== -1) {
    const leftRaw = trimmed.slice(0, slashIdx).trim();
    const rightRaw = trimmed.slice(slashIdx + 1).trim();
    const leftOpen = !leftRaw || leftRaw === '..';
    const rightOpen = !rightRaw || rightRaw === '..';
    if (leftOpen && rightOpen) {
      return null;
    }
    const left = leftOpen ? null : parseSinglePartDate(leftRaw);
    const right = rightOpen ? null : parseSinglePartDate(rightRaw);
    if (!left && !right) {
      return null;
    }
    const minYear = left ? left.minYear : null;
    const maxYear = right ? right.maxYear : null;
    if (minYear !== null && maxYear !== null && minYear > maxYear) {
      return null;
    }
    return {
      minYear,
      maxYear,
      month: null,
      day: null,
      precision: 'range',
      approximate: true,
    };
  }

  return parseSinglePartDate(trimmed);
}

function isMemorialMediaForAge(media: MediaAgeMediaInput): boolean {
  const kind = String(media.kind).trim().toLowerCase();
  if (
    kind === 'headstone' ||
    kind === 'gravestone' ||
    kind === 'memorial' ||
    kind === 'monument' ||
    kind === 'cemetery' ||
    kind === 'obituary'
  ) {
    return true;
  }
  if (media.extensions?.['memorial'] === true || media.extensions?.['posthumous'] === true) {
    return true;
  }
  return MEMORIAL_OR_GRAVESTONE_RE.test(media.caption);
}

function isExcludedFromLifespanValidation(media: MediaItem): boolean {
  const kind = String(media.kind).trim().toLowerCase();
  if (NON_LIVING_CAPTURE_KINDS.has(kind)) {
    return true;
  }
  if (media.extensions?.['memorial'] === true || media.extensions?.['posthumous'] === true) {
    return true;
  }
  return NON_PHOTO_LIFESPAN_CAPTION_RE.test(media.caption);
}

function isDateAfterDeath(mediaSpan: ParsedDateSpan, deathSpan: ParsedDateSpan): boolean {
  if (mediaSpan.minYear === null || deathSpan.maxYear === null) {
    return false;
  }
  if (mediaSpan.minYear > deathSpan.maxYear) {
    return true;
  }
  if (
    mediaSpan.minYear === deathSpan.maxYear &&
    mediaSpan.maxYear === deathSpan.maxYear &&
    mediaSpan.month !== null &&
    deathSpan.month !== null
  ) {
    if (mediaSpan.month > deathSpan.month) {
      return true;
    }
    if (
      mediaSpan.month === deathSpan.month &&
      mediaSpan.day !== null &&
      deathSpan.day !== null &&
      mediaSpan.day > deathSpan.day
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Computes a tagged person's age at the date of a photograph or media item.
 *
 * @remarks
 * Supports exact EDTF dates, month/year-only dates, circa qualifiers (`~`, `?`, `%`),
 * decades (`192X`), and bounded intervals (`1920/1925`). Returns `null` for memorial,
 * gravestone, or posthumous media, missing dates, pre-birth dates, or living people in
 * `'public'` mode.
 */
export function computeAgeAtMediaDate(
  person: MediaAgePersonInput,
  media: MediaAgeMediaInput,
  options?: ComputeAgeAtMediaDateOptions
): MediaAgeResult | null {
  if (person.is_living) {
    if (options?.buildMode === 'public' || person.full_name.trim() === 'Living') {
      return null;
    }
  }

  if (isMemorialMediaForAge(media)) {
    return null;
  }

  const birth = parseDateSpan(person.birth_edtf, person.birth_year);
  const captured = parseDateSpan(media.date_edtf);
  if (
    !birth ||
    !captured ||
    birth.minYear === null ||
    birth.maxYear === null ||
    captured.minYear === null ||
    captured.maxYear === null
  ) {
    return null;
  }

  const death = parseDateSpan(person.death_edtf, person.death_year);
  if (death && isDateAfterDeath(captured, death)) {
    return null;
  }

  const effectiveCapturedMaxYear =
    death?.maxYear !== null && death?.maxYear !== undefined
      ? Math.min(captured.maxYear, death.maxYear)
      : captured.maxYear;

  const isSingleYearCapture =
    captured.minYear === effectiveCapturedMaxYear && birth.minYear === birth.maxYear;

  if (isSingleYearCapture) {
    const birthYear = birth.minYear;
    const captureYear = captured.minYear;
    const rawDiff = captureYear - birthYear;
    if (rawDiff < 0) {
      return null;
    }

    const eitherApprox = birth.approximate || captured.approximate;
    if (!eitherApprox && birth.month !== null && captured.month !== null) {
      if (captured.month > birth.month) {
        return {
          age: rawDiff,
          minAge: rawDiff,
          maxAge: rawDiff,
          approximate: false,
          label: `age ${rawDiff}`,
        };
      }
      if (captured.month < birth.month) {
        const age = rawDiff - 1;
        if (age < 0) {
          return null;
        }
        return {
          age,
          minAge: age,
          maxAge: age,
          approximate: false,
          label: `age ${age}`,
        };
      }
      if (birth.day !== null && captured.day !== null) {
        const age = captured.day < birth.day ? rawDiff - 1 : rawDiff;
        if (age < 0) {
          return null;
        }
        return {
          age,
          minAge: age,
          maxAge: age,
          approximate: false,
          label: `age ${age}`,
        };
      }
    }

    return {
      age: rawDiff,
      minAge: rawDiff,
      maxAge: rawDiff,
      approximate: true,
      label: `age ~${rawDiff}`,
    };
  }

  const maxAge = effectiveCapturedMaxYear - birth.minYear;
  if (maxAge < 0) {
    return null;
  }
  const minAge = Math.max(0, captured.minYear - birth.maxYear);
  if (minAge === maxAge) {
    return {
      age: minAge,
      minAge,
      maxAge,
      approximate: true,
      label: `age ~${minAge}`,
    };
  }

  return {
    minAge,
    maxAge,
    approximate: true,
    label: `age ${minAge}–${maxAge}`,
  };
}

/**
 * Validates non-memorial media items against tagged people's lifespans, flagging records where
 * a tagged person was born after the media year or died more than 1 year before the media year.
 */
export function validateMediaLifespan(bundle: ArchiveBundle): MediaLifespanFinding[] {
  const mediaItems = bundle.media ?? [];
  if (mediaItems.length === 0) {
    return [];
  }

  const peopleById = new Map<string, Person>();
  for (const person of bundle.people) {
    peopleById.set(person.id, person);
  }

  const findings: MediaLifespanFinding[] = [];

  for (const media of mediaItems) {
    if (isExcludedFromLifespanValidation(media)) {
      continue;
    }
    const rawDate = media.date_edtf?.trim() ?? '';
    if (!rawDate) {
      continue;
    }
    const mediaSpan = parseDateSpan(rawDate);
    if (!mediaSpan) {
      continue;
    }

    const taggedIds = getMediaPersonIds(media);
    for (const personId of taggedIds) {
      const person = peopleById.get(personId);
      if (!person || (person.is_living && person.full_name.trim() === 'Living')) {
        continue;
      }

      const birthYear = person.birth_year ?? edtfYear(person.birth_edtf);
      const deathYear = person.death_year ?? edtfYear(person.death_edtf);

      if (birthYear !== null && mediaSpan.maxYear !== null && birthYear > mediaSpan.maxYear) {
        const yearDelta = birthYear - mediaSpan.maxYear;
        findings.push({
          mediaId: media.id,
          mediaFile: media.file,
          mediaKind: media.kind,
          mediaDateEdtf: rawDate,
          mediaYearRange: [mediaSpan.minYear, mediaSpan.maxYear],
          personId: person.id,
          personName: person.full_name,
          issue: 'born_after_media',
          personBirthYear: birthYear,
          personDeathYear: deathYear,
          yearDelta,
          message: `${person.full_name} was born in ${birthYear}, ${yearDelta} year${yearDelta === 1 ? '' : 's'} after media date ${rawDate}.`,
        });
        continue;
      }

      if (deathYear !== null && mediaSpan.minYear !== null && mediaSpan.minYear - deathYear > 1) {
        const yearDelta = mediaSpan.minYear - deathYear;
        findings.push({
          mediaId: media.id,
          mediaFile: media.file,
          mediaKind: media.kind,
          mediaDateEdtf: rawDate,
          mediaYearRange: [mediaSpan.minYear, mediaSpan.maxYear],
          personId: person.id,
          personName: person.full_name,
          issue: 'died_before_media',
          personBirthYear: birthYear,
          personDeathYear: deathYear,
          yearDelta,
          message: `${person.full_name} died in ${deathYear}, ${yearDelta} years before non-memorial media date ${rawDate}.`,
        });
      }
    }
  }

  findings.sort(
    (a, b) =>
      fastLocaleCompare(a.mediaId, b.mediaId) ||
      fastLocaleCompare(a.personId, b.personId) ||
      fastLocaleCompare(a.issue, b.issue)
  );

  return findings;
}

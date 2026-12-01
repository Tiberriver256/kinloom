import { type ParsedEdtfInterval, parseEdtfInterval } from '@kinloom/core';
import { type CalendarDate, computeDateDiff, parseCalendarDate } from '../shared/calendarMath.js';
import type {
  ContextAuditEventAge,
  ContextAuditLifespan,
  ContextAuditLocations,
  ContextChronologyAnomaly,
  ContextChronologyAuditResult,
  LooseYamlRecord,
  RelativeIdGroups,
} from './types.js';
import { asNonEmptyString, isPlainRecord } from './yamlScanner.js';

const EXACT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const POSTHUMOUS_GESTATION_DAYS = 280;

const POSTHUMOUS_EVENT_RE =
  /\b(burial|buried|funeral|probate|estate|obituary|memorial|headstone|gravestone|tombstone|will|interment|interred|cemetery|cenotaph|administration|inventory|inquest|posthumous|heirs?|executors?|widow)\b/i;

const PASSIVE_POSTHUMOUS_ROLES = new Set([
  'deceased_parent',
  'parent_of_groom',
  'parent_of_bride',
  'cited_parent',
  'subject_parent',
  'mentioned',
]);

const PRE_BIRTH_CONTEXT_RE = /\b(pre[- ]?birth|before\s+birth|family\s+context|ancestral\s+background)\b/i;

const EXPLAINED_AGE_DRIFT_RE =
  /\b(discrepanc(?:y|ies)|drift(?:ed|ing)?|misstated|overstated|understated|reported\s+as|incorrectly|erroneously|actually|enumerator\s+error|age\s+error|off\s+by\s+\d+\s+years?)\b/i;

const OTHER_HOUSEHOLD_MEMBER_RE =
  /\b(son|daughter|wife|husband|spouse|mother|father|brother|sister|child|children|grandson|granddaughter|nephew|niece|uncle|aunt|cousin|in-law|servant|boarder|lodger|farmhand|laborer|hired\s+(?:man|hand)|widow|infant|baby)\b/i;

const DURATION_PREFIX_RE = /\b(?:for|after|within|over|nearly|about|past|last|next|every|during)\s*$/i;

const PRIMARY_EVENT_SUBJECT_ROLES = new Set([
  'subject',
  'principal',
  'head',
  'head_of_household',
  'primary',
  'birth_subject',
  'death_subject',
  'deceased',
  'decedent',
]);

const NAME_PART_SPLIT_RE = /[\s,."“”'’()]+/;
const GENERATIONAL_OR_TITLE_TOKENS = new Set([
  'jr',
  'sr',
  'ii',
  'iii',
  'iv',
  'v',
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'rev',
  'capt',
  'col',
  'gen',
  'hon',
  'sen',
  'st',
]);
const EXPLICIT_AGE_LINKING_WORDS = new Set([
  'is',
  'was',
  'were',
  'as',
  'at',
  'enumerated',
  'listed',
  'recorded',
  'reported',
  'shown',
  'appears',
  'son',
  'daughter',
  'child',
  'infant',
  'baby',
  'wife',
  'husband',
  'spouse',
  'head',
  'brother',
  'sister',
  'mother',
  'father',
  'grandson',
  'granddaughter',
  'nephew',
  'niece',
  'stepson',
  'stepdaughter',
  'boarder',
  'lodger',
  'widow',
  'widower',
  'a',
  'an',
  'the',
  'about',
  'approx',
  'approximately',
  'ca',
  'circa',
]);
const PRE_NOMINAL_AGE_RE = /(?:-year-old|\byears?\s+old|\byrs?\.?\s+old)\s*$/i;
const POSSESSIVE_RE = /['’]s\b/i;
const RELATION_OF_BEFORE_RE =
  /\b(?:father|mother|parent|husband|wife|spouse|son|daughter|child|brother|sister|widow|widower|grandfather|grandmother|grandson|granddaughter|uncle|aunt|nephew|niece|cousin)\s+of\s*$/i;
const PRE_NOMINAL_TARGET_RE =
  /^\s+(?:(?:eldest|oldest|youngest|older|younger|infant|baby|step|adopted|foster)\s+)?(?:(?:son|daughter|child|boy|girl|brother|sister|grandson|granddaughter|nephew|niece|wife|husband|spouse)\s+)?([\p{Lu}][\p{L}'-]+)(['’]s\b)?/u;
const WORD_TOKEN_RE = /[\p{L}]+/gu;
const CO_PARTICIPANT_CLAUSE_RE = /(?:;|\b(?:with|and)\b)\s*([^;.]*)$/i;
const PROPER_NAME_CLAUSE_RE = /^\s*(?:[\p{Lu}][\p{L}'-]+\.?\s+){1,3}[\p{Lu}][\p{L}'-]+\.?\s*[,(]?\s*$/u;

const BIRTH_ID_RE = /(?:^|[_-])(?:birt|birth)(?:[_-]|$)/i;
const BIRTH_TITLE_RE = /\b(birth|born)\b/i;
const NON_PRIMARY_BIRTH_TITLE_RE =
  /\b(baptis\w*|christen\w*|affidavit\w*|delayed|petition\w*|correction\w*|amend\w*|census|enumerat\w*)\b|\bcourt\b(?!\s+house\b|\s+st(?:reet|\.)?\b)/i;
const NON_PRIMARY_BIRTH_ID_RE =
  /(?:^|[_-])(?:baptis\w*|bapt|christen\w*|chr|affidavit\w*|delayed|petition\w*|court|correction\w*|amend\w*|census)(?:[_-]|$)/i;
const BIRTH_SUBJECT_ROLES = new Set([
  '',
  'birth_subject',
  'born',
  'subject',
  'principal',
  'primary',
  'child',
  'infant',
  'newborn',
]);

const DEATH_ID_RE = /(?:^|[_-])(?:deat|death)(?:[_-]|$)/i;
const DEATH_TITLE_RE = /\b(death|died|passing|passed\s+away)\b/i;
const NON_DEATH_TITLE_RE =
  /\b(burial|buried|interment|interred|funeral|probate\w*|estate|obituary|headstone|gravestone|cemetery|tombstone|cremation|inquest|widow\w*|traged\w*|newspaper\w*|article|clipping|census|enumerat\w*)\b|\bmemorial\b(?!\s+(?:hospital|medical|clinic|center)\b)|\blast\s+will\b|\bwill\s+(?:and\s+testament|probated?|proved?|filed|recorded|executed|contested)\b|\b(?:his|her|their)\s+will\b|\bnews\s+(?:report|article|clipping|item|story|account|notice|brief)\b/i;
const NON_DEATH_ID_RE =
  /(?:^|[_-])(?:burial|buri|interment|funeral|probate\w*|estate|last_will|will_probate|obituary|obit|memorial|headstone|gravestone|cemetery|tombstone|cremation|inquest|widow\w*|newspaper\w*|news_report|news_article|news_clipping|census)(?:[_-]|$)/i;
const DEATH_SUBJECT_ROLES = new Set([
  '',
  'death_subject',
  'deceased',
  'decedent',
  'subject',
  'principal',
  'primary',
]);

interface ParsedAuditDate {
  raw: string;
  exact: CalendarDate | null;
  interval: ParsedEdtfInterval | null;
}

function tryParseExactCalendarDate(raw: string): CalendarDate | null {
  const trimmed = raw.trim();
  if (!EXACT_ISO_DATE_RE.test(trimmed)) {
    return null;
  }
  try {
    return parseCalendarDate(trimmed);
  } catch {
    return null;
  }
}

function parseAuditDate(rawValue: unknown): ParsedAuditDate | null {
  const raw = asNonEmptyString(rawValue);
  if (!raw) {
    return null;
  }
  const exact = tryParseExactCalendarDate(raw);
  const interval = parseEdtfInterval(raw);
  if (!exact && !interval) {
    return null;
  }
  return { raw, exact, interval };
}

function pluralize(count: number, unit: string): string {
  return `${count} ${unit}${Math.abs(count) === 1 ? '' : 's'}`;
}

function isStrictlyAfter(a: ParsedAuditDate, b: ParsedAuditDate): boolean {
  if (a.exact && b.exact) {
    return a.exact.epochDay > b.exact.epochDay;
  }
  if (a.interval && b.interval) {
    return (
      Number.isFinite(a.interval.startMs) &&
      Number.isFinite(b.interval.endMs) &&
      a.interval.startMs > b.interval.endMs
    );
  }
  return false;
}

function isStrictlyBefore(a: ParsedAuditDate, b: ParsedAuditDate): boolean {
  if (a.exact && b.exact) {
    return a.exact.epochDay < b.exact.epochDay;
  }
  if (a.interval && b.interval) {
    return (
      Number.isFinite(a.interval.endMs) &&
      Number.isFinite(b.interval.startMs) &&
      a.interval.endMs < b.interval.startMs
    );
  }
  return false;
}

function areEdtfDatesCompatible(a: ParsedAuditDate, b: ParsedAuditDate): boolean {
  if (a.exact && b.exact) {
    return a.exact.epochDay === b.exact.epochDay;
  }
  if (a.interval && b.interval) {
    return a.interval.startMs <= b.interval.endMs && b.interval.startMs <= a.interval.endMs;
  }
  return true;
}

function normalizeRole(raw: unknown): string {
  return asNonEmptyString(raw)
    .toLowerCase()
    .replaceAll(/[\s-]+/g, '_');
}

function getParticipantRolesForPerson(event: LooseYamlRecord, personId: string): string[] {
  const participants = Array.isArray(event['participants']) ? event['participants'] : [];
  const roles: string[] = [];
  for (const pt of participants) {
    if (isPlainRecord(pt) && pt['person_id'] === personId) {
      roles.push(normalizeRole(pt['role']));
    }
  }
  return roles;
}

function isPosthumousAllowed(event: LooseYamlRecord, targetRoles: readonly string[]): boolean {
  if (targetRoles.length > 0 && targetRoles.every((role) => PASSIVE_POSTHUMOUS_ROLES.has(role))) {
    return true;
  }
  const eventId = asNonEmptyString(event['id']).replaceAll(/[_-]+/g, ' ');
  const eventKind = asNonEmptyString(event['event_kind']).replaceAll(/[_-]+/g, ' ');
  const title = asNonEmptyString(event['title']);
  const summary = asNonEmptyString(event['summary']);
  const combined = `${eventKind} ${eventId} ${title} ${summary}`;
  return POSTHUMOUS_EVENT_RE.test(combined);
}

function isPreBirthFamilyContext(event: LooseYamlRecord): boolean {
  const scope = asNonEmptyString(event['scope']).toLowerCase();
  const eventKind = asNonEmptyString(event['event_kind']).toLowerCase();
  const title = asNonEmptyString(event['title']);
  const summary = asNonEmptyString(event['summary']);
  if ((scope === 'family' || scope === 'local' || scope === 'macro') && eventKind === 'context_span') {
    return true;
  }
  return PRE_BIRTH_CONTEXT_RE.test(`${title} ${summary}`);
}

function isSubjectBirthEvent(event: LooseYamlRecord, targetRoles: readonly string[]): boolean {
  if (targetRoles.length === 0 || !targetRoles.some((r) => BIRTH_SUBJECT_ROLES.has(r))) {
    return false;
  }
  const eventKind = asNonEmptyString(event['event_kind']).toLowerCase();
  if (eventKind === 'birth') {
    return true;
  }
  const id = asNonEmptyString(event['id']);
  const title = asNonEmptyString(event['title']);
  const category = asNonEmptyString(event['category']).toLowerCase();
  const isPositive = category === 'birth' || BIRTH_ID_RE.test(id) || BIRTH_TITLE_RE.test(title);
  if (!isPositive) {
    return false;
  }
  return !NON_PRIMARY_BIRTH_TITLE_RE.test(title) && !NON_PRIMARY_BIRTH_ID_RE.test(id);
}

function isSubjectDeathEvent(event: LooseYamlRecord, targetRoles: readonly string[]): boolean {
  if (targetRoles.length === 0 || !targetRoles.some((r) => DEATH_SUBJECT_ROLES.has(r))) {
    return false;
  }
  const eventKind = asNonEmptyString(event['event_kind']).toLowerCase();
  if (eventKind === 'death') {
    return true;
  }
  const id = asNonEmptyString(event['id']);
  const title = asNonEmptyString(event['title']);
  const category = asNonEmptyString(event['category']).toLowerCase();
  const isPositive = category === 'death' || DEATH_ID_RE.test(id) || DEATH_TITLE_RE.test(title);
  if (!isPositive) {
    return false;
  }
  return !NON_DEATH_TITLE_RE.test(title) && !NON_DEATH_ID_RE.test(id);
}

function formatPersonDisplay(person: LooseYamlRecord, fallbackId: string): string {
  const fullName = asNonEmptyString(person['full_name']);
  return fullName ? `${fullName} (${fallbackId})` : fallbackId;
}

function computeLifespanSummary(
  personId: string,
  birth: ParsedAuditDate | null,
  death: ParsedAuditDate | null,
  personLine: number | undefined,
  anomalies: ContextChronologyAnomaly[]
): ContextAuditLifespan {
  const birthEdtf = birth?.raw ?? null;
  const deathEdtf = death?.raw ?? null;

  if (!birth || !death) {
    return {
      birthEdtf,
      deathEdtf,
      exact: false,
      years: null,
      months: null,
      days: null,
      totalDays: null,
      label: 'unknown (missing birth or death date)',
    };
  }

  if (birth.exact && death.exact) {
    const diff = computeDateDiff(birth.exact, death.exact);
    const ymd = diff.yearsMonthsDays;
    if (diff.reversed) {
      anomalies.push({
        kind: 'birth-after-death',
        severity: 'error',
        recordId: personId,
        file: 'data/people.yaml',
        ...(personLine !== undefined ? { line: personLine } : {}),
        message: `Birth date (${birth.raw}) is after death date (${death.raw}) by ${pluralize(diff.absDays, 'day')}.`,
      });
      return {
        birthEdtf,
        deathEdtf,
        exact: true,
        years: -ymd.years,
        months: ymd.months,
        days: ymd.days,
        totalDays: diff.totalDays,
        label: `invalid (birth after death: -${ymd.years}y ${ymd.months}m ${ymd.days}d)`,
      };
    }

    return {
      birthEdtf,
      deathEdtf,
      exact: true,
      years: ymd.years,
      months: ymd.months,
      days: ymd.days,
      totalDays: diff.totalDays,
      label: `${pluralize(ymd.years, 'year')}, ${pluralize(ymd.months, 'month')}, ${pluralize(ymd.days, 'day')} (${pluralize(diff.totalDays, 'day')})`,
    };
  }

  if (isStrictlyAfter(birth, death)) {
    anomalies.push({
      kind: 'birth-after-death',
      severity: 'error',
      recordId: personId,
      file: 'data/people.yaml',
      ...(personLine !== undefined ? { line: personLine } : {}),
      message: `Birth date (${birth.raw}) is after death date (${death.raw}).`,
    });
    const approxYears = birth.interval && death.interval ? death.interval.year - birth.interval.year : null;
    return {
      birthEdtf,
      deathEdtf,
      exact: false,
      years: approxYears,
      months: null,
      days: null,
      totalDays: null,
      label: 'invalid (birth after death)',
    };
  }

  const approxYears = birth.interval && death.interval ? death.interval.year - birth.interval.year : null;
  return {
    birthEdtf,
    deathEdtf,
    exact: false,
    years: approxYears,
    months: null,
    days: null,
    totalDays: null,
    label: approxYears !== null ? `about ${pluralize(approxYears, 'year')}` : 'unknown',
  };
}

function checkParentChildPair(params: {
  parentId: string;
  parent: LooseYamlRecord;
  childId: string;
  child: LooseYamlRecord;
  personLine: number | undefined;
  anomalies: ContextChronologyAnomaly[];
}): void {
  const { parentId, parent, childId, child, personLine, anomalies } = params;
  const parentSex = asNonEmptyString(parent['sex']).toUpperCase();
  const isMother = parentSex === 'F';
  const roleWord = isMother ? 'Mother' : parentSex === 'M' ? 'Father' : 'Parent';
  const maxAge = isMother ? 50 : 55;
  const minAge = 14;

  const parentBirth = parseAuditDate(parent['birth_edtf']);
  const parentDeath = parseAuditDate(parent['death_edtf']);
  const childBirth = parseAuditDate(child['birth_edtf']);
  if (!childBirth) {
    return;
  }

  const parentLabel = formatPersonDisplay(parent, parentId);
  const childLabel = formatPersonDisplay(child, childId);

  // Check parent age at child's birth (< 14 or > 55; mother > 50)
  if (parentBirth) {
    if (parentBirth.exact && childBirth.exact) {
      const diff = computeDateDiff(parentBirth.exact, childBirth.exact);
      const completedYears = diff.reversed ? -diff.yearsMonthsDays.years : diff.yearsMonthsDays.years;
      if (diff.reversed || completedYears < minAge) {
        anomalies.push({
          kind: 'parent-age-at-birth',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `${roleWord} ${parentLabel} (born ${parentBirth.raw}) was age ${diff.reversed ? `-${diff.yearsMonthsDays.years}y ${diff.yearsMonthsDays.months}m` : completedYears} (< ${minAge}) at birth of ${childLabel} (${childBirth.raw}).`,
        });
      } else if (completedYears > maxAge) {
        anomalies.push({
          kind: 'parent-age-at-birth',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `${roleWord} ${parentLabel} (born ${parentBirth.raw}) was age ${completedYears} (> ${maxAge}) at birth of ${childLabel} (${childBirth.raw}).`,
        });
      }
    } else if (parentBirth.interval && childBirth.interval) {
      const approxAge = childBirth.interval.year - parentBirth.interval.year;
      if (approxAge < minAge) {
        anomalies.push({
          kind: 'parent-age-at-birth',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `${roleWord} ${parentLabel} (born ${parentBirth.raw}) was approximately age ${approxAge} (< ${minAge}) at birth of ${childLabel} (${childBirth.raw}).`,
        });
      } else if (approxAge > maxAge) {
        anomalies.push({
          kind: 'parent-age-at-birth',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `${roleWord} ${parentLabel} (born ${parentBirth.raw}) was approximately age ${approxAge} (> ${maxAge}) at birth of ${childLabel} (${childBirth.raw}).`,
        });
      }
    }
  }

  // Check birth after mother's death or > 9 months after father's death
  if (parentDeath) {
    if (isMother) {
      if (isStrictlyAfter(childBirth, parentDeath)) {
        anomalies.push({
          kind: 'birth-after-parent-death',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `Child ${childLabel} (born ${childBirth.raw}) was born after mother ${parentLabel} died (${parentDeath.raw}).`,
        });
      }
    } else if (parentDeath.exact && childBirth.exact) {
      const diff = computeDateDiff(parentDeath.exact, childBirth.exact);
      const ymd = diff.yearsMonthsDays;
      const exceedsNineMonths =
        diff.direction === 'forward' &&
        (ymd.years > 0 || ymd.months > 9 || (ymd.months === 9 && ymd.days > 0));
      if (exceedsNineMonths) {
        anomalies.push({
          kind: 'birth-after-parent-death',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `Child ${childLabel} (born ${childBirth.raw}) was born ${ymd.years}y ${ymd.months}m ${ymd.days}d (> 9 months) after ${roleWord.toLowerCase()} ${parentLabel} died (${parentDeath.raw}).`,
        });
      }
    } else if (parentDeath.interval && childBirth.interval) {
      if (
        Number.isFinite(childBirth.interval.startMs) &&
        Number.isFinite(parentDeath.interval.endMs) &&
        childBirth.interval.startMs > parentDeath.interval.endMs + POSTHUMOUS_GESTATION_DAYS * DAY_MS
      ) {
        anomalies.push({
          kind: 'birth-after-parent-death',
          severity: 'error',
          recordId: childId,
          file: 'data/people.yaml',
          ...(personLine !== undefined ? { line: personLine } : {}),
          message: `Child ${childLabel} (born ${childBirth.raw}) was born more than 9 months after ${roleWord.toLowerCase()} ${parentLabel} died (${parentDeath.raw}).`,
        });
      }
    }
  }
}

function parseNumericAge(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 130) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{1,3}$/.test(trimmed)) {
      const n = Number.parseInt(trimmed, 10);
      if (n >= 0 && n <= 130) {
        return n;
      }
    }
  }
  return null;
}

interface TargetNameProfile {
  readonly allTokens: readonly string[];
  readonly allTokenSet: ReadonlySet<string>;
  readonly givenTokens: readonly string[];
  readonly givenTokenSet: ReadonlySet<string>;
  readonly primaryGivenLower: string;
}

function splitNameWords(raw: unknown): string[] {
  const str = asNonEmptyString(raw).toLowerCase();
  if (!str) {
    return [];
  }
  return str
    .split(NAME_PART_SPLIT_RE)
    .flatMap((part) => part.split('-'))
    .filter((part) => part.length >= 2 && !GENERATIONAL_OR_TITLE_TOKENS.has(part));
}

function buildTargetNameProfile(targetPerson: LooseYamlRecord): TargetNameProfile {
  const allTokenSet = new Set<string>();
  const addAllWords = (raw: unknown): void => {
    const str = asNonEmptyString(raw).toLowerCase();
    if (!str) {
      return;
    }
    for (const part of str.split(/[\s,."“”'’()-]+/)) {
      if (part.length >= 2) {
        allTokenSet.add(part);
      }
    }
  };
  addAllWords(targetPerson['given_name']);
  addAllWords(targetPerson['surname']);
  addAllWords(targetPerson['full_name']);
  if (Array.isArray(targetPerson['alt_names'])) {
    for (const alt of targetPerson['alt_names']) {
      addAllWords(alt);
    }
  }

  const surnameTokens = new Set(splitNameWords(targetPerson['surname']));
  const givenTokenSet = new Set<string>();

  const givenWords = splitNameWords(targetPerson['given_name']);
  if (givenWords[0] && !surnameTokens.has(givenWords[0])) {
    givenTokenSet.add(givenWords[0]);
  }

  const fullName = asNonEmptyString(targetPerson['full_name']);
  for (const match of fullName.matchAll(/["“'‘]([^"”'’]{2,30})["”'’]/g)) {
    for (const word of splitNameWords(match[1])) {
      if (!surnameTokens.has(word)) {
        givenTokenSet.add(word);
      }
    }
  }

  if (givenTokenSet.size === 0) {
    const fullWords = splitNameWords(fullName);
    if (fullWords[0] && !surnameTokens.has(fullWords[0])) {
      givenTokenSet.add(fullWords[0]);
    }
  }

  if (Array.isArray(targetPerson['alt_names'])) {
    for (const alt of targetPerson['alt_names']) {
      const firstWord = splitNameWords(alt)[0];
      if (firstWord && !surnameTokens.has(firstWord)) {
        givenTokenSet.add(firstWord);
      }
    }
  }

  const allTokens = [...allTokenSet];
  const givenTokens = [...givenTokenSet];
  const rawGiven = asNonEmptyString(targetPerson['given_name']).toLowerCase();
  const primaryGivenLower = rawGiven.split(/\s+/)[0] || givenTokens[0] || allTokens[0] || '';

  return {
    allTokens,
    allTokenSet,
    givenTokens,
    givenTokenSet,
    primaryGivenLower,
  };
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPrimaryEventSubject(
  event: LooseYamlRecord,
  personId: string,
  targetRoles: readonly string[]
): boolean {
  const explicitPrimaryId = asNonEmptyString(event['person_id']);
  if (explicitPrimaryId) {
    return explicitPrimaryId === personId;
  }

  if (targetRoles.some((role) => PRIMARY_EVENT_SUBJECT_ROLES.has(role))) {
    return true;
  }

  const participants = Array.isArray(event['participants']) ? event['participants'] : [];
  const participantIds = new Set<string>();
  for (const pt of participants) {
    if (isPlainRecord(pt)) {
      const pid = asNonEmptyString(pt['person_id']);
      if (pid) {
        participantIds.add(pid);
      }
    }
  }

  // Sole-participant records (such as GEDCOM CENS/RESI events with role 'resident') belong to that person.
  return (
    participantIds.size === 1 &&
    participantIds.has(personId) &&
    targetRoles.length > 0 &&
    targetRoles.every((role) => role === '' || role === 'resident')
  );
}

function isAttributedToOtherHouseholdMember(
  text: string,
  matchIndex: number,
  matchLength: number,
  targetNames: TargetNameProfile
): boolean {
  const before = text.slice(Math.max(0, matchIndex - 60), matchIndex);
  const clauseMatch = /(?:[;.]|\b(?:with|and)\b)\s*([^;.]*)$/i.exec(before);
  const localClause = clauseMatch ? (clauseMatch[1] ?? '') : before;
  if (OTHER_HOUSEHOLD_MEMBER_RE.test(localClause)) {
    if (targetNames.primaryGivenLower && localClause.toLowerCase().includes(targetNames.primaryGivenLower)) {
      const relIdx = localClause.search(OTHER_HOUSEHOLD_MEMBER_RE);
      const nameIdx = localClause.toLowerCase().indexOf(targetNames.primaryGivenLower);
      if (nameIdx !== -1 && nameIdx < relIdx) {
        return false;
      }
    }
    return true;
  }

  const coParticipantMatch = CO_PARTICIPANT_CLAUSE_RE.exec(before);
  if (coParticipantMatch) {
    const coClause = coParticipantMatch[1] ?? '';
    if (PROPER_NAME_CLAUSE_RE.test(coClause)) {
      const clauseWords = [...coClause.matchAll(WORD_TOKEN_RE)].map((m) => m[0].toLowerCase());
      if (clauseWords.length >= 2 && !clauseWords.some((w) => targetNames.givenTokenSet.has(w))) {
        return true;
      }
    }
  }

  const after = text.slice(matchIndex + matchLength, matchIndex + matchLength + 40);
  const afterRelation = /^\s+(?:[a-z]+\s+)?([a-z-]+)\b/i.exec(after);
  if (afterRelation?.[1] && OTHER_HOUSEHOLD_MEMBER_RE.test(afterRelation[1])) {
    return true;
  }
  const afterProperName = /^\s+([\p{Lu}][\p{L}'-]+)/u.exec(after);
  if (afterProperName?.[1]) {
    const tokenLower = afterProperName[1].toLowerCase();
    if (!targetNames.allTokenSet.has(tokenLower)) {
      return true;
    }
  }
  return false;
}

function isExplicitlyAttributedToTarget(
  text: string,
  matchIndex: number,
  matchLength: number,
  targetNames: TargetNameProfile
): boolean {
  if (targetNames.givenTokens.length === 0) {
    return false;
  }

  const matchedText = text.slice(matchIndex, matchIndex + matchLength);

  if (PRE_NOMINAL_AGE_RE.test(matchedText)) {
    const after = text.slice(matchIndex + matchLength, matchIndex + matchLength + 45);
    const afterMatch = PRE_NOMINAL_TARGET_RE.exec(after);
    if (afterMatch?.[1]) {
      if (afterMatch[2]) {
        return false;
      }
      const candidateLower = afterMatch[1].toLowerCase();
      const candidateHead = candidateLower.split(/['’-]+/)[0] ?? '';
      return (
        targetNames.givenTokenSet.has(candidateLower) ||
        (candidateHead.length >= 2 && targetNames.givenTokenSet.has(candidateHead))
      );
    }
    const afterRelation = /^\s+(?:[a-z]+\s+)?([a-z-]+)\b/i.exec(after);
    if (afterRelation?.[1] && OTHER_HOUSEHOLD_MEMBER_RE.test(afterRelation[1])) {
      return false;
    }
  }

  const before = text.slice(Math.max(0, matchIndex - 80), matchIndex);
  const clauseMatch = /(?:[;.:\n]|\b(?:with|and|or)\b)\s*([^;.:\n]*)$/i.exec(before);
  const localBefore = clauseMatch ? (clauseMatch[1] ?? '') : before;

  const givenAlt = targetNames.givenTokens.map(escapeRegExp).join('|');
  const givenRe = new RegExp(`\\b(?:${givenAlt})\\b`, 'gi');
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = givenRe.exec(localBefore)) !== null) {
    lastMatch = m;
  }
  if (!lastMatch) {
    return false;
  }

  const beforeName = localBefore.slice(0, lastMatch.index);
  if (RELATION_OF_BEFORE_RE.test(beforeName)) {
    return false;
  }

  const afterName = localBefore.slice(lastMatch.index + lastMatch[0].length);
  if (afterName.length > 40 || POSSESSIVE_RE.test(afterName) || afterName.includes(')')) {
    return false;
  }

  let wordCount = 0;
  for (const wordMatch of afterName.matchAll(WORD_TOKEN_RE)) {
    wordCount += 1;
    if (wordCount > 5) {
      return false;
    }
    const word = wordMatch[0];
    if (word.length === 1) {
      continue;
    }
    const wordLower = word.toLowerCase();
    if (!targetNames.allTokenSet.has(wordLower) && !EXPLICIT_AGE_LINKING_WORDS.has(wordLower)) {
      return false;
    }
  }

  return true;
}

function extractStatedAgesFromText(params: {
  text: string;
  targetNames: TargetNameProfile;
  isPrimarySubject: boolean;
}): number[] {
  const { text, targetNames, isPrimarySubject } = params;
  const ages: number[] = [];
  const patterns: ReadonlyArray<{ readonly re: RegExp; readonly checkDuration: boolean }> = [
    { re: /\b(?:aged|age\s*:|age)\s+(\d{1,3})\b/gi, checkDuration: false },
    { re: /\(\s*age\s*:?\s*(\d{1,3})\s*\)/gi, checkDuration: false },
    { re: /\b(\d{1,3})\s*(?:years?\s+old|yrs?\.?\s+old|-year-old)\b/gi, checkDuration: false },
    { re: /\b(\d{1,3})\s+yrs?\.?\b/gi, checkDuration: true },
  ];

  const seenIndices = new Set<number>();
  for (const { re, checkDuration } of patterns) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (seenIndices.has(match.index)) {
        continue;
      }
      const rawNum = match[1];
      if (!rawNum) {
        continue;
      }
      const age = Number.parseInt(rawNum, 10);
      if (age < 0 || age > 130) {
        continue;
      }
      if (checkDuration) {
        const prefix = text.slice(Math.max(0, match.index - 20), match.index);
        if (DURATION_PREFIX_RE.test(prefix)) {
          continue;
        }
      }
      if (isPrimarySubject) {
        if (isAttributedToOtherHouseholdMember(text, match.index, match[0].length, targetNames)) {
          continue;
        }
      } else if (!isExplicitlyAttributedToTarget(text, match.index, match[0].length, targetNames)) {
        continue;
      }
      seenIndices.add(match.index);
      ages.push(age);
    }
  }

  return ages;
}

function collectEventStatedAges(params: {
  event: LooseYamlRecord;
  personId: string;
  targetRoles: readonly string[];
  targetNames: TargetNameProfile;
}): { ages: number[]; explained: boolean } {
  const { event, personId, targetRoles, targetNames } = params;
  const isPrimarySubject = isPrimaryEventSubject(event, personId, targetRoles);

  const textParts = [
    asNonEmptyString(event['title']),
    asNonEmptyString(event['summary']),
    asNonEmptyString(event['description']),
    asNonEmptyString(event['notes']),
  ].filter((part) => part.length > 0);
  const combinedText = textParts.join(' ');
  const explained = EXPLAINED_AGE_DRIFT_RE.test(combinedText);

  const ages = new Set<number>();
  if (isPrimarySubject) {
    const directAge = parseNumericAge(event['age']) ?? parseNumericAge(event['stated_age']);
    if (directAge !== null) {
      ages.add(directAge);
    }
  }

  const participants = Array.isArray(event['participants']) ? event['participants'] : [];
  for (const pt of participants) {
    if (isPlainRecord(pt) && pt['person_id'] === personId) {
      const ptAge = parseNumericAge(pt['age']) ?? parseNumericAge(pt['stated_age']);
      if (ptAge !== null) {
        ages.add(ptAge);
      }
    }
  }

  for (const part of textParts) {
    for (const age of extractStatedAgesFromText({ text: part, targetNames, isPrimarySubject })) {
      ages.add(age);
    }
  }

  return { ages: [...ages], explained };
}

export interface BuildChronologyAuditParams {
  personId: string;
  targetPerson: LooseYamlRecord;
  relativeIds: RelativeIdGroups;
  peopleById: ReadonlyMap<string, LooseYamlRecord>;
  livingIds: ReadonlySet<string>;
  /** Scrubbed person events (living-participant events have exact dates/summaries redacted). */
  personEvents: readonly LooseYamlRecord[];
  locations: ContextAuditLocations;
}

export function buildChronologyAudit(params: BuildChronologyAuditParams): ContextChronologyAuditResult {
  const { personId, targetPerson, relativeIds, peopleById, livingIds, personEvents, locations } = params;
  const anomalies: ContextChronologyAnomaly[] = [];
  const personLine = locations.person?.line;

  const targetBirth = parseAuditDate(targetPerson['birth_edtf']);
  const targetDeath = parseAuditDate(targetPerson['death_edtf']);
  const lifespan = computeLifespanSummary(personId, targetBirth, targetDeath, personLine, anomalies);

  // Check parent -> target chronology (skip living parents to preserve privacy fence)
  for (const parentId of [...relativeIds.parentIds].toSorted()) {
    if (livingIds.has(parentId)) {
      continue;
    }
    const parent = peopleById.get(parentId);
    if (!parent) {
      continue;
    }
    checkParentChildPair({
      parentId,
      parent,
      childId: personId,
      child: targetPerson,
      personLine,
      anomalies,
    });
  }

  // Check target -> child chronology (skip living children to preserve privacy fence)
  for (const childId of [...relativeIds.childIds].toSorted()) {
    if (livingIds.has(childId)) {
      continue;
    }
    const child = peopleById.get(childId);
    if (!child) {
      continue;
    }
    checkParentChildPair({
      parentId: personId,
      parent: targetPerson,
      childId,
      child,
      personLine,
      anomalies,
    });
  }

  const targetNames = buildTargetNameProfile(targetPerson);

  const eventAges: Array<{ sortMs: number; entry: ContextAuditEventAge }> = [];
  const subjectBirthEvents: Array<{
    eventId: string;
    date: ParsedAuditDate | null;
    line: number | undefined;
  }> = [];
  const subjectDeathEvents: Array<{
    eventId: string;
    date: ParsedAuditDate | null;
    line: number | undefined;
  }> = [];

  for (const ev of personEvents) {
    const eventId = asNonEmptyString(ev['id']);
    const title = asNonEmptyString(ev['title']);
    const eventKind = asNonEmptyString(ev['event_kind']) || 'event';
    const evLine = locations.events[eventId]?.line;
    const evDate = parseAuditDate(ev['edtf_date']);
    const targetRoles = getParticipantRolesForPerson(ev, personId);

    if (isSubjectBirthEvent(ev, targetRoles)) {
      subjectBirthEvents.push({ eventId, date: evDate, line: evLine });
    }
    if (isSubjectDeathEvent(ev, targetRoles)) {
      subjectDeathEvents.push({ eventId, date: evDate, line: evLine });
    }

    if (!evDate) {
      continue;
    }

    const beforeBirth = targetBirth !== null && isStrictlyBefore(evDate, targetBirth);
    const afterDeath = targetDeath !== null && isStrictlyAfter(evDate, targetDeath);

    let exact = false;
    let years: number | null = null;
    let months: number | null = null;
    let days: number | null = null;
    let label: string;

    if (targetBirth?.exact && evDate.exact) {
      const diff = computeDateDiff(targetBirth.exact, evDate.exact);
      const ymd = diff.yearsMonthsDays;
      exact = true;
      years = diff.reversed ? -ymd.years : ymd.years;
      months = ymd.months;
      days = ymd.days;
      if (diff.reversed) {
        label = `before birth (-${ymd.years}y ${ymd.months}m ${ymd.days}d)`;
      } else {
        label = `${ymd.years}y ${ymd.months}m ${ymd.days}d${afterDeath ? ' (after death)' : ''}`;
      }
    } else if (targetBirth?.interval && evDate.interval) {
      const approxYears = evDate.interval.year - targetBirth.interval.year;
      years = approxYears;
      if (beforeBirth) {
        label = `before birth (about ${approxYears}y)`;
      } else {
        label = `about ${pluralize(approxYears, 'year')}${afterDeath ? ' (after death)' : ''}`;
      }
    } else {
      label = afterDeath ? 'after death (birth date unknown)' : 'unknown (birth date unknown)';
    }

    const sortMs =
      evDate.interval && Number.isFinite(evDate.interval.startMs)
        ? evDate.interval.startMs
        : Number.MAX_SAFE_INTEGER;
    eventAges.push({
      sortMs,
      entry: {
        eventId,
        title,
        eventKind,
        edtfDate: evDate.raw,
        line: evLine ?? null,
        exact,
        beforeBirth,
        afterDeath,
        years,
        months,
        days,
        label,
      },
    });

    // Event before birth
    if (beforeBirth) {
      const severity = isPreBirthFamilyContext(ev) ? 'warning' : 'error';
      anomalies.push({
        kind: 'event-before-birth',
        severity,
        recordId: eventId,
        file: 'data/events.yaml',
        ...(evLine !== undefined ? { line: evLine } : {}),
        message: `Event '${title || eventId}' (${evDate.raw}) occurs before birth (${targetBirth?.raw ?? ''}).`,
      });
    }

    // Non-posthumous event after death
    if (afterDeath && !isPosthumousAllowed(ev, targetRoles)) {
      anomalies.push({
        kind: 'event-after-death',
        severity: 'error',
        recordId: eventId,
        file: 'data/events.yaml',
        ...(evLine !== undefined ? { line: evLine } : {}),
        message: `Non-posthumous event '${title || eventId}' (${evDate.raw}) occurs after death (${targetDeath?.raw ?? ''}).`,
      });
    }

    // Stated census/event age drift (> 3 years without explanation)
    if (!beforeBirth && !afterDeath && years !== null) {
      const { ages: statedAges, explained } = collectEventStatedAges({
        event: ev,
        personId,
        targetRoles,
        targetNames,
      });
      if (!explained) {
        for (const statedAge of statedAges) {
          const drift = Math.abs(statedAge - years);
          if (drift > 3) {
            anomalies.push({
              kind: 'stated-age-drift',
              severity: 'warning',
              recordId: eventId,
              file: 'data/events.yaml',
              ...(evLine !== undefined ? { line: evLine } : {}),
              message: `Event '${title || eventId}' (${evDate.raw}) states age ${statedAge}, drifting ${pluralize(drift, 'year')} from expected age ${years} (birth ${targetBirth?.raw ?? ''}) without explanation.`,
            });
          }
        }
      }
    }
  }

  // Duplicate vital events
  if (subjectBirthEvents.length > 1) {
    const ids = subjectBirthEvents.map((e) => e.eventId).join(', ');
    const secondLine = subjectBirthEvents[1]?.line ?? subjectBirthEvents[0]?.line;
    anomalies.push({
      kind: 'duplicate-vital-event',
      severity: 'warning',
      recordId: personId,
      file: 'data/events.yaml',
      ...(secondLine !== undefined ? { line: secondLine } : {}),
      message: `Duplicate birth events linked as subject for '${personId}': ${ids}.`,
    });
  }
  if (subjectDeathEvents.length > 1) {
    const ids = subjectDeathEvents.map((e) => e.eventId).join(', ');
    const secondLine = subjectDeathEvents[1]?.line ?? subjectDeathEvents[0]?.line;
    anomalies.push({
      kind: 'duplicate-vital-event',
      severity: 'warning',
      recordId: personId,
      file: 'data/events.yaml',
      ...(secondLine !== undefined ? { line: secondLine } : {}),
      message: `Duplicate death events linked as subject for '${personId}': ${ids}.`,
    });
  }

  // Conflicting birth/death dates between people.yaml and subject vital events in events.yaml
  const checkVitalDateConflicts = (
    vitalKind: 'birth' | 'death',
    personDate: ParsedAuditDate | null,
    vitalEvents: ReadonlyArray<{ eventId: string; date: ParsedAuditDate | null; line: number | undefined }>
  ): void => {
    const fieldName = vitalKind === 'birth' ? 'birth_edtf' : 'death_edtf';
    const datedEvents = vitalEvents.filter(
      (item): item is { eventId: string; date: ParsedAuditDate; line: number | undefined } =>
        item.date !== null
    );

    if (personDate) {
      for (const item of datedEvents) {
        if (!areEdtfDatesCompatible(personDate, item.date)) {
          anomalies.push({
            kind: 'conflicting-vital-date',
            severity: 'error',
            recordId: item.eventId,
            file: 'data/events.yaml',
            ...(item.line !== undefined ? { line: item.line } : {}),
            message: `Conflicting ${vitalKind} date: people.yaml ${fieldName}='${personDate.raw}' conflicts with event '${item.eventId}' edtf_date='${item.date.raw}'.`,
          });
        }
      }
    }

    // Also check pairwise disagreement among subject vital events themselves
    for (let i = 0; i < datedEvents.length; i += 1) {
      const first = datedEvents[i];
      if (!first) continue;
      for (let j = i + 1; j < datedEvents.length; j += 1) {
        const second = datedEvents[j];
        if (!second) continue;
        if (!areEdtfDatesCompatible(first.date, second.date)) {
          anomalies.push({
            kind: 'conflicting-vital-date',
            severity: 'error',
            recordId: second.eventId,
            file: 'data/events.yaml',
            ...(second.line !== undefined ? { line: second.line } : {}),
            message: `Conflicting ${vitalKind} events: '${first.eventId}' (${first.date.raw}) conflicts with '${second.eventId}' (${second.date.raw}).`,
          });
        }
      }
    }
  };

  checkVitalDateConflicts('birth', targetBirth, subjectBirthEvents);
  checkVitalDateConflicts('death', targetDeath, subjectDeathEvents);

  const sortedEventAges = eventAges
    .toSorted((a, b) => a.sortMs - b.sortMs || a.entry.eventId.localeCompare(b.entry.eventId))
    .map((item) => item.entry);

  return {
    ok: anomalies.length === 0,
    lifespan,
    eventAges: sortedEventAges,
    anomalies,
  };
}

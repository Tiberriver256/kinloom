import { CliValidationError } from '../../../../errors.js';
import {
  ANCESTOR_HUNT_BASE,
  ANCESTOR_HUNT_DIRECTORY_URL,
  type ArchiveHostCategory,
  BERKELEY_YEARBOOKS_DATASET_URL,
  CALIFORNIA_REVEALED_IA_URL,
  CALIFORNIA_REVEALED_URL,
  CALISPHERE_URL,
  CLASSMATES_YEARBOOKS_URL,
  CYNDIS_LIST_YEARBOOKS_URL,
  DIGITALNC_YEARBOOKS_URL,
  FAMILYSEARCH_BOOKS_URL,
  IA_ADVANCED_SEARCH,
  IA_YEARBOOKS_COLLECTION_URL,
  TEXAS_PORTAL_BASE,
  type YearbookAttendanceWindow,
  type YearbookCheckFinding,
  type YearbookCheckInput,
  type YearbookCheckResult,
  type YearbookJurisdiction,
  type YearbookRole,
  type YearbookUrlResource,
  type YearbookUrlsResult,
} from './types.js';

export const JURISDICTIONS: readonly YearbookJurisdiction[] = [
  // U.S. states (50) + District of Columbia (1)
  { code: 'AL', name: 'Alabama', slug: 'alabama', country: 'US' },
  { code: 'AK', name: 'Alaska', slug: 'alaska', country: 'US' },
  { code: 'AZ', name: 'Arizona', slug: 'arizona', country: 'US' },
  { code: 'AR', name: 'Arkansas', slug: 'arkansas', country: 'US' },
  { code: 'CA', name: 'California', slug: 'california', country: 'US' },
  { code: 'CO', name: 'Colorado', slug: 'colorado', country: 'US' },
  { code: 'CT', name: 'Connecticut', slug: 'connecticut', country: 'US' },
  { code: 'DE', name: 'Delaware', slug: 'delaware', country: 'US' },
  {
    code: 'DC',
    name: 'District of Columbia',
    slug: 'district-of-columbia',
    country: 'US',
    aliases: ['washington dc', 'washington d c', 'washington, dc', 'washington, d.c.', 'd.c.'],
  },
  { code: 'FL', name: 'Florida', slug: 'florida', country: 'US' },
  { code: 'GA', name: 'Georgia', slug: 'georgia', country: 'US' },
  { code: 'HI', name: 'Hawaii', slug: 'hawaii', country: 'US' },
  { code: 'ID', name: 'Idaho', slug: 'idaho', country: 'US' },
  { code: 'IL', name: 'Illinois', slug: 'illinois', country: 'US' },
  { code: 'IN', name: 'Indiana', slug: 'indiana', country: 'US' },
  { code: 'IA', name: 'Iowa', slug: 'iowa', country: 'US' },
  { code: 'KS', name: 'Kansas', slug: 'kansas', country: 'US' },
  { code: 'KY', name: 'Kentucky', slug: 'kentucky', country: 'US' },
  { code: 'LA', name: 'Louisiana', slug: 'louisiana', country: 'US' },
  { code: 'ME', name: 'Maine', slug: 'maine', country: 'US' },
  { code: 'MD', name: 'Maryland', slug: 'maryland', country: 'US' },
  { code: 'MA', name: 'Massachusetts', slug: 'massachusetts', country: 'US' },
  { code: 'MI', name: 'Michigan', slug: 'michigan', country: 'US' },
  { code: 'MN', name: 'Minnesota', slug: 'minnesota', country: 'US' },
  { code: 'MS', name: 'Mississippi', slug: 'mississippi', country: 'US' },
  { code: 'MO', name: 'Missouri', slug: 'missouri', country: 'US' },
  { code: 'MT', name: 'Montana', slug: 'montana', country: 'US' },
  { code: 'NE', name: 'Nebraska', slug: 'nebraska', country: 'US' },
  { code: 'NV', name: 'Nevada', slug: 'nevada', country: 'US' },
  { code: 'NH', name: 'New Hampshire', slug: 'new-hampshire', country: 'US' },
  { code: 'NJ', name: 'New Jersey', slug: 'new-jersey', country: 'US' },
  { code: 'NM', name: 'New Mexico', slug: 'new-mexico', country: 'US' },
  { code: 'NY', name: 'New York', slug: 'new-york', country: 'US' },
  { code: 'NC', name: 'North Carolina', slug: 'north-carolina', country: 'US' },
  { code: 'ND', name: 'North Dakota', slug: 'north-dakota', country: 'US' },
  { code: 'OH', name: 'Ohio', slug: 'ohio', country: 'US' },
  { code: 'OK', name: 'Oklahoma', slug: 'oklahoma', country: 'US' },
  { code: 'OR', name: 'Oregon', slug: 'oregon', country: 'US' },
  { code: 'PA', name: 'Pennsylvania', slug: 'pennsylvania', country: 'US' },
  { code: 'RI', name: 'Rhode Island', slug: 'rhode-island', country: 'US' },
  { code: 'SC', name: 'South Carolina', slug: 'south-carolina', country: 'US' },
  { code: 'SD', name: 'South Dakota', slug: 'south-dakota', country: 'US' },
  { code: 'TN', name: 'Tennessee', slug: 'tennessee', country: 'US' },
  { code: 'TX', name: 'Texas', slug: 'texas', country: 'US' },
  { code: 'UT', name: 'Utah', slug: 'utah', country: 'US' },
  { code: 'VT', name: 'Vermont', slug: 'vermont', country: 'US' },
  { code: 'VA', name: 'Virginia', slug: 'virginia', country: 'US' },
  { code: 'WA', name: 'Washington', slug: 'washington', country: 'US' },
  { code: 'WV', name: 'West Virginia', slug: 'west-virginia', country: 'US' },
  { code: 'WI', name: 'Wisconsin', slug: 'wisconsin', country: 'US' },
  { code: 'WY', name: 'Wyoming', slug: 'wyoming', country: 'US' },

  // Canadian provinces and territories (13)
  { code: 'AB', name: 'Alberta', slug: 'alberta', country: 'CA' },
  { code: 'BC', name: 'British Columbia', slug: 'british-columbia', country: 'CA' },
  { code: 'MB', name: 'Manitoba', slug: 'manitoba', country: 'CA' },
  { code: 'NB', name: 'New Brunswick', slug: 'new-brunswick', country: 'CA' },
  {
    code: 'NL',
    name: 'Newfoundland and Labrador',
    slug: 'newfoundland-and-labrador',
    country: 'CA',
    aliases: ['newfoundland', 'newfoundland & labrador'],
  },
  { code: 'NS', name: 'Nova Scotia', slug: 'nova-scotia', country: 'CA' },
  { code: 'NT', name: 'Northwest Territories', slug: 'northwest-territories', country: 'CA' },
  { code: 'NU', name: 'Nunavut', slug: 'nunavut', country: 'CA' },
  { code: 'ON', name: 'Ontario', slug: 'ontario', country: 'CA' },
  { code: 'PE', name: 'Prince Edward Island', slug: 'prince-edward-island', country: 'CA', aliases: ['pei'] },
  { code: 'QC', name: 'Quebec', slug: 'quebec', country: 'CA', aliases: ['québec'] },
  { code: 'SK', name: 'Saskatchewan', slug: 'saskatchewan', country: 'CA' },
  { code: 'YT', name: 'Yukon', slug: 'yukon', country: 'CA', aliases: ['yukon territory'] },
];

function normalizeLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replaceAll('&', ' and ')
    .replace(/[.,-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const JURISDICTION_LOOKUP = new Map<string, YearbookJurisdiction>();
for (const jurisdiction of JURISDICTIONS) {
  JURISDICTION_LOOKUP.set(normalizeLookupKey(jurisdiction.code), jurisdiction);
  JURISDICTION_LOOKUP.set(normalizeLookupKey(jurisdiction.name), jurisdiction);
  JURISDICTION_LOOKUP.set(normalizeLookupKey(jurisdiction.slug), jurisdiction);
  if (jurisdiction.aliases) {
    for (const alias of jurisdiction.aliases) {
      JURISDICTION_LOOKUP.set(normalizeLookupKey(alias), jurisdiction);
    }
  }
}

export function findJurisdiction(raw: string): YearbookJurisdiction | undefined {
  const key = normalizeLookupKey(raw);
  return key ? JURISDICTION_LOOKUP.get(key) : undefined;
}

export function resolveJurisdiction(raw: string): YearbookJurisdiction {
  const match = findJurisdiction(raw);
  if (!match) {
    throw new CliValidationError(
      `Unknown U.S. state or Canadian province '${raw}'. Pass a 2-letter postal code (e.g. TX, NC, ON) or full name (e.g. Texas, North Carolina, Ontario).`
    );
  }
  return match;
}

export function ancestorHuntStateUrl(jurisdiction: YearbookJurisdiction): string {
  return `${ANCESTOR_HUNT_BASE}/blog/free-${jurisdiction.slug}-high-school-and-college-yearbooks-online/`;
}

export function classifyArchiveHost(rawUrl: string): ArchiveHostCategory {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return 'Local / Library';
  }
  if (host === 'archive.org' || host.endsWith('.archive.org')) {
    return 'Internet Archive';
  }
  if (
    host === 'californiarevealed.org' ||
    host.endsWith('.californiarevealed.org') ||
    host === 'calisphere.org' ||
    host.endsWith('.calisphere.org')
  ) {
    return 'California Revealed';
  }
  if (host === 'digitalnc.org' || host.endsWith('.digitalnc.org')) {
    return 'DigitalNC';
  }
  if (host === 'texashistory.unt.edu' || host.endsWith('.texashistory.unt.edu')) {
    return 'Portal to Texas History';
  }
  if (host === 'familysearch.org' || host.endsWith('.familysearch.org')) {
    return 'FamilySearch';
  }
  if (host === 'hathitrust.org' || host.endsWith('.hathitrust.org')) {
    return 'HathiTrust';
  }
  return 'Local / Library';
}

export function computeHighSchoolWindow(birthYear: number): {
  readonly expectedGraduationYear: number;
  readonly window: YearbookAttendanceWindow;
} {
  return {
    expectedGraduationYear: birthYear + 18,
    window: {
      from: birthYear + 14,
      to: birthYear + 19,
    },
  };
}

export function validateYearOption(year: number | undefined, flagName: string): number | undefined {
  if (year === undefined) {
    return undefined;
  }
  if (!Number.isInteger(year) || year < 1800 || year > 2100) {
    throw new CliValidationError(
      `Option '${flagName}' must be a 4-digit year between 1800 and 2100, got ${year}.`
    );
  }
  return year;
}

export function resolveYearBounds(input: {
  readonly yearFrom?: number | undefined;
  readonly yearTo?: number | undefined;
  readonly birthYear?: number | undefined;
}): {
  readonly yearFrom?: number | undefined;
  readonly yearTo?: number | undefined;
  readonly expectedGraduationYear?: number | undefined;
  readonly attendanceWindow?: YearbookAttendanceWindow | undefined;
} {
  const explicitFrom = validateYearOption(input.yearFrom, '--year-from');
  const explicitTo = validateYearOption(input.yearTo, '--year-to');
  const birthYear = validateYearOption(input.birthYear, '--birth-year');

  let yearFrom = explicitFrom;
  let yearTo = explicitTo;
  let expectedGraduationYear: number | undefined;
  let attendanceWindow: YearbookAttendanceWindow | undefined;

  if (birthYear !== undefined) {
    const computed = computeHighSchoolWindow(birthYear);
    expectedGraduationYear = computed.expectedGraduationYear;
    attendanceWindow = computed.window;
    if (yearFrom === undefined) {
      yearFrom = computed.window.from;
    }
    if (yearTo === undefined) {
      yearTo = computed.window.to;
    }
  }

  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
    throw new CliValidationError(`--year-from (${yearFrom}) must be <= --year-to (${yearTo}).`);
  }

  return { yearFrom, yearTo, expectedGraduationYear, attendanceWindow };
}

function quoteLuceneTerm(raw: string): string {
  const cleaned = raw.replaceAll('"', ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? `"${cleaned}"` : '';
}

export const IA_YEARBOOK_SCOPE =
  'mediatype:texts AND (collection:yearbooks OR collection:pub_yearbooks OR collection:yearbook-archive OR subject:"yearbooks")';

export function buildIaYearbookQuery(params: {
  readonly query?: string | undefined;
  readonly school?: string | undefined;
  readonly city?: string | undefined;
  readonly state?: YearbookJurisdiction | undefined;
  readonly yearFrom?: number | undefined;
  readonly yearTo?: number | undefined;
}): string {
  const clauses: string[] = [IA_YEARBOOK_SCOPE];

  const schoolClause = params.school ? quoteLuceneTerm(params.school) : '';
  if (schoolClause) {
    clauses.push(schoolClause);
  }
  const cityClause = params.city ? quoteLuceneTerm(params.city) : '';
  if (cityClause) {
    clauses.push(cityClause);
  }
  if (params.state) {
    clauses.push(`(${quoteLuceneTerm(params.state.name)} OR ${quoteLuceneTerm(params.state.code)})`);
  }
  const queryTrimmed = params.query?.trim() ?? '';
  if (queryTrimmed) {
    clauses.push(`(${queryTrimmed})`);
  }
  if (params.yearFrom !== undefined || params.yearTo !== undefined) {
    const lo = params.yearFrom !== undefined ? String(params.yearFrom) : '*';
    const hi = params.yearTo !== undefined ? String(params.yearTo) : '*';
    clauses.push(`year:[${lo} TO ${hi}]`);
  }

  return clauses.join(' AND ');
}

export function buildTexasYearbookQuery(params: {
  readonly query?: string | undefined;
  readonly school?: string | undefined;
  readonly city?: string | undefined;
}): string {
  const parts: string[] = [];
  if (params.school?.trim()) {
    parts.push(params.school.trim());
  }
  if (params.city?.trim()) {
    parts.push(params.city.trim());
  }
  if (params.query?.trim()) {
    parts.push(params.query.trim());
  }
  const combined = parts.join(' ').trim();
  if (!/\byearbook\b/i.test(combined)) {
    return combined ? `${combined} yearbook` : 'yearbook';
  }
  return combined;
}

export function extractFourDigitYear(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const match = /\b(1[89]\d{2}|20\d{2})\b/.exec(raw);
  if (!match) {
    return undefined;
  }
  const parsed = Number.parseInt(match[1] ?? '', 10);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function normalizePlaceName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeCountyName(raw: string): string {
  return normalizePlaceName(raw)
    .replace(/\b(county|parish|borough|municipality)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeStateForComparison(raw: string): string {
  const resolved = findJurisdiction(raw);
  return resolved ? resolved.code : normalizePlaceName(raw);
}

function classifyStudentStanding(age: number): string {
  if (age <= 13) return 'Pre-high-school / early entry';
  if (age === 14 || age === 15) return 'Freshman';
  if (age === 16) return 'Sophomore';
  if (age === 17) return 'Junior';
  if (age === 18 || age === 19) return 'Senior';
  return 'Post-high-school';
}

function evaluateRoleAge(
  role: YearbookRole,
  age: number,
  birthYear: number,
  year: number
): { readonly standing: string; readonly finding?: YearbookCheckFinding | undefined } {
  switch (role) {
    case 'student': {
      const standing = classifyStudentStanding(age);
      if (age >= 14 && age <= 19) {
        return { standing };
      }
      if (age === 13 || age === 20) {
        return {
          standing,
          finding: {
            code: 'AGE_OUT_OF_RANGE',
            severity: 'warn',
            message: `Age ${age} in ${year} (born ${birthYear}) sits just outside the typical high-school window (${birthYear + 14}-${birthYear + 19}); confirm grade label before linking.`,
          },
        };
      }
      return {
        standing,
        finding: {
          code: 'AGE_OUT_OF_RANGE',
          severity: 'conflict',
          message: `Age ${age} in ${year} (born ${birthYear}) is incompatible with a high-school student (expected window ${birthYear + 14}-${birthYear + 19}).`,
        },
      };
    }
    case 'college': {
      const standing = 'College';
      if (age >= 18 && age <= 24) {
        return { standing };
      }
      if (age === 17 || (age >= 25 && age <= 28)) {
        return {
          standing,
          finding: {
            code: 'AGE_OUT_OF_RANGE',
            severity: 'warn',
            message: `Age ${age} in ${year} (born ${birthYear}) sits outside the typical undergraduate window (18-24); verify graduate or non-traditional enrollment.`,
          },
        };
      }
      return {
        standing,
        finding: {
          code: 'AGE_OUT_OF_RANGE',
          severity: 'conflict',
          message: `Age ${age} in ${year} (born ${birthYear}) is implausible for a college student record.`,
        },
      };
    }
    case 'faculty': {
      const standing = 'Faculty';
      if (age >= 22 && age <= 75) {
        return { standing };
      }
      if ((age >= 18 && age <= 21) || (age >= 76 && age <= 85)) {
        return {
          standing,
          finding: {
            code: 'AGE_OUT_OF_RANGE',
            severity: 'warn',
            message: `Age ${age} in ${year} (born ${birthYear}) is atypical for school faculty; verify title and employment record.`,
          },
        };
      }
      return {
        standing,
        finding: {
          code: 'AGE_OUT_OF_RANGE',
          severity: 'conflict',
          message: `Age ${age} in ${year} (born ${birthYear}) is incompatible with a faculty member.`,
        },
      };
    }
    default: {
      const _exhaustive: never = role;
      return _exhaustive;
    }
  }
}

export function evaluateYearbookCandidate(input: YearbookCheckInput): YearbookCheckResult {
  const birthYear = validateYearOption(input.birthYear, '--birth-year') ?? input.birthYear;
  const year = validateYearOption(input.year, '--year') ?? input.year;
  const ageInYear = year - birthYear;
  const { expectedGraduationYear, window: highSchoolWindow } = computeHighSchoolWindow(birthYear);

  const findings: YearbookCheckFinding[] = [];
  const ageEval = evaluateRoleAge(input.role, ageInYear, birthYear, year);
  if (ageEval.finding) {
    findings.push(ageEval.finding);
  }

  if (input.expectedState?.trim() && input.candidateState?.trim()) {
    const expectedNorm = normalizeStateForComparison(input.expectedState);
    const candidateNorm = normalizeStateForComparison(input.candidateState);
    if (expectedNorm !== candidateNorm) {
      findings.push({
        code: 'STATE_MISMATCH',
        severity: 'conflict',
        message: `Candidate state '${input.candidateState.trim()}' does not match expected state '${input.expectedState.trim()}'.`,
      });
    }
  }

  if (input.expectedCounty?.trim() && input.candidateCounty?.trim()) {
    const expectedNorm = normalizeCountyName(input.expectedCounty);
    const candidateNorm = normalizeCountyName(input.candidateCounty);
    if (expectedNorm !== candidateNorm) {
      findings.push({
        code: 'COUNTY_MISMATCH',
        severity: 'conflict',
        message: `Candidate county '${input.candidateCounty.trim()}' does not match expected county '${input.expectedCounty.trim()}'.`,
      });
    }
  }

  if (input.expectedCity?.trim() && input.candidateCity?.trim()) {
    const expectedNorm = normalizePlaceName(input.expectedCity);
    const candidateNorm = normalizePlaceName(input.candidateCity);
    if (expectedNorm !== candidateNorm) {
      findings.push({
        code: 'CITY_MISMATCH',
        severity: 'warn',
        message: `Candidate city '${input.candidateCity.trim()}' differs from expected city '${input.expectedCity.trim()}'; verify whether the student attended a neighboring consolidated school.`,
      });
    }
  }

  const hasConflict = findings.some((f) => f.severity === 'conflict');
  const hasWarn = findings.some((f) => f.severity === 'warn');
  const verdict = hasConflict ? 'CONFLICT' : hasWarn ? 'WARN' : 'PASS';

  return {
    verdict,
    role: input.role,
    birth_year: birthYear,
    yearbook_year: year,
    age_in_year: ageInYear,
    expected_graduation_year: expectedGraduationYear,
    expected_high_school_window: highSchoolWindow,
    implied_class_standing: ageEval.standing,
    ...(input.school?.trim() ? { school: input.school.trim() } : {}),
    findings,
  };
}

export function buildYearbookUrls(params: {
  readonly school?: string | undefined;
  readonly city?: string | undefined;
  readonly state?: string | undefined;
  readonly name?: string | undefined;
  readonly yearFrom?: number | undefined;
  readonly yearTo?: number | undefined;
}): YearbookUrlsResult {
  const yearFrom = validateYearOption(params.yearFrom, '--year-from');
  const yearTo = validateYearOption(params.yearTo, '--year-to');
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
    throw new CliValidationError(`--year-from (${yearFrom}) must be <= --year-to (${yearTo}).`);
  }

  const jurisdiction = params.state?.trim() ? resolveJurisdiction(params.state) : undefined;
  const school = params.school?.trim() || undefined;
  const city = params.city?.trim() || undefined;
  const name = params.name?.trim() || undefined;

  const queryParts = [name, school, city, jurisdiction?.name].filter((part): part is string => Boolean(part));
  const combinedText = queryParts.join(' ');

  const national: YearbookUrlResource[] = [];
  if (jurisdiction) {
    national.push({
      name: `The Ancestor Hunt (${jurisdiction.name} Yearbooks Index)`,
      url: ancestorHuntStateUrl(jurisdiction),
      access: 'open-access',
      note: `Curated state-level index of free online ${jurisdiction.name} high school and college yearbooks.`,
      highlighted: true,
    });
  }
  national.push({
    name: 'The Ancestor Hunt (U.S. & Canada Directory)',
    url: ANCESTOR_HUNT_DIRECTORY_URL,
    access: 'open-access',
    note: 'Master directory of free online U.S. state and Canadian provincial yearbook links.',
  });

  if (queryParts.length > 0 || yearFrom !== undefined || yearTo !== undefined) {
    const iaQuery = buildIaYearbookQuery({
      query: name ? quoteLuceneTerm(name) : undefined,
      school,
      city,
      state: jurisdiction,
      yearFrom,
      yearTo,
    });
    national.push({
      name: 'Internet Archive Yearbooks (Filtered Search)',
      url: `${IA_ADVANCED_SEARCH}?${new URLSearchParams({ q: iaQuery }).toString()}`,
      access: 'open-access',
      note: 'Public metadata search scoped to Internet Archive yearbook collections.',
    });
  }
  national.push({
    name: 'Internet Archive Yearbooks Collection',
    url: IA_YEARBOOKS_COLLECTION_URL,
    access: 'open-access',
    note: 'Browse digitized U.S. and Canadian yearbooks with full-text OCR and BookReader page access.',
  });

  const fsUrl = combinedText
    ? `${FAMILYSEARCH_BOOKS_URL}records/item/search?${new URLSearchParams({ q: `${combinedText} yearbook` }).toString()}`
    : FAMILYSEARCH_BOOKS_URL;
  national.push({
    name: 'FamilySearch Digital Library',
    url: fsUrl,
    access: 'open-access',
    note: 'Free account required for viewing; strong coverage of regional high school and college annuals.',
  });

  national.push({
    name: "Cyndi's List — Schools & Yearbooks",
    url: CYNDIS_LIST_YEARBOOKS_URL,
    access: 'open-access',
    note: 'Categorized directory of free school history, alumni, and yearbook collections.',
  });

  const localLibraryQuery = [school, city, jurisdiction?.name, 'yearbook']
    .filter((part): part is string => Boolean(part))
    .join(' ');
  const localLibraryUrl = `https://search.worldcat.org/search?${new URLSearchParams({ q: localLibraryQuery }).toString()}`;

  const stateRegional: YearbookUrlResource[] = [];

  if (!jurisdiction || jurisdiction.code === 'NC') {
    stateRegional.push({
      name: 'DigitalNC — North Carolina Yearbooks',
      url: DIGITALNC_YEARBOOKS_URL,
      access: 'open-access',
      note: 'Open-access NC high school and college yearbooks (open in browser; lib.digitalnc.org is WAF-protected).',
      ...(jurisdiction?.code === 'NC' ? { highlighted: true } : {}),
    });
  }

  if (!jurisdiction || jurisdiction.code === 'TX') {
    const texasQuery = buildTexasYearbookQuery({ query: name, school, city });
    const hasTexasTerms = Boolean(name || school || city);
    const texasUrl = hasTexasTerms
      ? `${TEXAS_PORTAL_BASE}/search/?${new URLSearchParams({ q: texasQuery, t: 'fulltext' }).toString()}`
      : `${TEXAS_PORTAL_BASE}/`;
    stateRegional.push({
      name: 'The Portal to Texas History (UNT)',
      url: texasUrl,
      access: 'open-access',
      note: 'Open-access Texas yearbooks via University of North Texas (also searchable via `kinloom yearbooks search --source texas`).',
      ...(jurisdiction?.code === 'TX' ? { highlighted: true } : {}),
    });
  }

  if (!jurisdiction || jurisdiction.code === 'CA') {
    const caTerms = [name, school, city].filter((part): part is string => Boolean(part)).join(' ');
    const calisphereUrl = caTerms
      ? `${CALISPHERE_URL}search/?${new URLSearchParams({ q: `${caTerms} yearbook` }).toString()}`
      : CALISPHERE_URL;
    stateRegional.push(
      {
        name: 'California Revealed',
        url: CALIFORNIA_REVEALED_URL,
        access: 'open-access',
        note: 'California public-library digitized yearbooks and local history annuals (web portal may present a bot verification check; use the open Internet Archive mirror if blocked).',
        ...(jurisdiction?.code === 'CA' ? { highlighted: true } : {}),
      },
      {
        name: 'California Revealed (Internet Archive Mirror)',
        url: CALIFORNIA_REVEALED_IA_URL,
        access: 'open-access',
        note: 'Open Internet Archive mirror of California Revealed digitized yearbooks and local history collections without web bot verification.',
        ...(jurisdiction?.code === 'CA' ? { highlighted: true } : {}),
      },
      {
        name: 'Calisphere (University of California)',
        url: calisphereUrl,
        access: 'open-access',
        note: 'Aggregated California digitized yearbooks from libraries, archives, and museums.',
        ...(jurisdiction?.code === 'CA' ? { highlighted: true } : {}),
      }
    );
  }

  stateRegional.push({
    name: 'County & City Public Library Catalogs (WorldCat Locator)',
    url: localLibraryUrl,
    access: 'open-access',
    note: 'Locate local public library digital collections, vertical files, and physical yearbook holdings near the school.',
  });

  const openSourceDatasets: YearbookUrlResource[] = [
    {
      name: 'UC Berkeley / TTIC "A Century of Portraits" (MIT License)',
      url: BERKELEY_YEARBOOKS_DATASET_URL,
      access: 'open-source-dataset',
      note: 'MIT-licensed historical U.S. high-school yearbook portrait dataset (1905-2013) for code and historical research.',
    },
  ];

  const commercialClosedNote: YearbookUrlResource[] = [
    {
      name: 'Classmates.com (Closed Commercial Platform — Reference Only)',
      url: CLASSMATES_YEARBOOKS_URL,
      access: 'commercial-closed',
      note: 'Closed commercial paywall platform, distinct from open-access archives. Respect terms of service and copyright; do not scrape or redistribute commercial copies.',
    },
  ];

  return {
    filters: {
      ...(school ? { school } : {}),
      ...(city ? { city } : {}),
      ...(jurisdiction ? { state: jurisdiction.code, state_name: jurisdiction.name } : {}),
      ...(name ? { name } : {}),
      ...(yearFrom !== undefined ? { year_from: yearFrom } : {}),
      ...(yearTo !== undefined ? { year_to: yearTo } : {}),
    },
    national_open_access: national,
    state_regional_open_access: stateRegional,
    open_source_datasets: openSourceDatasets,
    commercial_closed_note: commercialClosedNote,
  };
}

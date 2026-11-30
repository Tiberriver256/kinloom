import { type CommandParseSpec, formatCommandUsage, type OptionSpec } from '../../runtime/args.js';

const CACHE_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'cacheTtlHours',
    kind: 'number',
    flags: ['--cache-ttl-hours'],
    min: 0,
    metavar: 'HOURS',
    help: 'Cache TTL in hours (default 168, env KINLOOM_YEARBOOKS_CACHE_TTL_HOURS; 0 disables cache reads).',
  },
  {
    key: 'refresh',
    kind: 'boolean',
    flags: ['--refresh'],
    help: 'Bypass disk cache reads and fetch a fresh copy.',
  },
];

const DIRECTORY_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'ST|State',
    help: 'U.S. state, DC, or Canadian province (2-letter code or full name). Omit to list state directories.',
  },
  {
    key: 'city',
    kind: 'string',
    flags: ['--city'],
    metavar: 'CITY',
    help: 'Filter directory entries by city name (case-insensitive word match).',
  },
  {
    key: 'school',
    kind: 'string',
    flags: ['--school'],
    metavar: 'NAME',
    help: 'Filter directory entries by school name (case-insensitive substring).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit'],
    min: 1,
    default: 50,
    metavar: 'N',
    help: 'Maximum number of entries to display (default: 50).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
  ...CACHE_OPTIONS,
];

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'school',
    kind: 'string',
    flags: ['--school'],
    metavar: 'NAME',
    help: 'High school or college name to search.',
  },
  {
    key: 'city',
    kind: 'string',
    flags: ['--city'],
    metavar: 'CITY',
    help: 'City name to include in the query.',
  },
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'ST|State',
    help: 'U.S. state, DC, or Canadian province (2-letter code or full name).',
  },
  {
    key: 'yearFrom',
    kind: 'integer',
    flags: ['--year-from'],
    metavar: 'YYYY',
    help: 'Lower publication year bound (inclusive).',
  },
  {
    key: 'yearTo',
    kind: 'integer',
    flags: ['--year-to'],
    metavar: 'YYYY',
    help: 'Upper publication year bound (inclusive).',
  },
  {
    key: 'birthYear',
    kind: 'integer',
    flags: ['--birth-year'],
    metavar: 'YYYY',
    help: 'Target person birth year; narrows omitted year bounds to [birth+14, birth+19].',
  },
  {
    key: 'source',
    kind: 'string',
    flags: ['--source'],
    choices: ['ia', 'texas', 'all'],
    default: 'all',
    help: 'Source archive: ia, texas, or all (default: all; queries Texas Portal when state is TX).',
  },
  {
    key: 'rows',
    kind: 'integer',
    flags: ['--rows', '--limit'],
    min: 1,
    default: 20,
    metavar: 'N',
    help: 'Maximum results per source (default: 20).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: 'Result page number (default: 1).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
  ...CACHE_OPTIONS,
];

const FULLTEXT_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'school',
    kind: 'string',
    flags: ['--school'],
    metavar: 'NAME',
    help: 'Scope OCR search to yearbooks matching this school name.',
  },
  {
    key: 'city',
    kind: 'string',
    flags: ['--city'],
    metavar: 'CITY',
    help: 'Scope OCR search to yearbooks matching this city.',
  },
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'ST|State',
    help: 'Scope OCR search to yearbooks matching this state or province.',
  },
  {
    key: 'yearFrom',
    kind: 'integer',
    flags: ['--year-from'],
    metavar: 'YYYY',
    help: 'Lower publication year bound (inclusive).',
  },
  {
    key: 'yearTo',
    kind: 'integer',
    flags: ['--year-to'],
    metavar: 'YYYY',
    help: 'Upper publication year bound (inclusive).',
  },
  {
    key: 'birthYear',
    kind: 'integer',
    flags: ['--birth-year'],
    metavar: 'YYYY',
    help: 'Target person birth year; narrows omitted year bounds to [birth+14, birth+19].',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection'],
    default: 'yearbooks',
    metavar: 'ID',
    help: 'Internet Archive collection identifier to scope full-text search (default: yearbooks; e.g. yearbook-archive).',
  },
  {
    key: 'rows',
    kind: 'integer',
    flags: ['--rows', '--limit'],
    min: 1,
    default: 15,
    metavar: 'N',
    help: 'Maximum full-text hits to return (default: 15).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: 'Result page number (default: 1).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
  ...CACHE_OPTIONS,
];

const CHECK_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'birthYear',
    kind: 'integer',
    flags: ['--birth-year'],
    required: true,
    metavar: 'YYYY',
    help: 'Target person birth year (required).',
  },
  {
    key: 'year',
    kind: 'integer',
    flags: ['--year'],
    required: true,
    metavar: 'YYYY',
    help: 'Candidate yearbook publication year (required).',
  },
  {
    key: 'expectedState',
    kind: 'string',
    flags: ['--expected-state'],
    metavar: 'ST',
    help: 'Expected U.S. state or Canadian province of the target person.',
  },
  {
    key: 'expectedCity',
    kind: 'string',
    flags: ['--expected-city'],
    metavar: 'CITY',
    help: 'Expected city or town of the target person.',
  },
  {
    key: 'expectedCounty',
    kind: 'string',
    flags: ['--expected-county'],
    metavar: 'COUNTY',
    help: 'Expected county of the target person.',
  },
  {
    key: 'candidateState',
    kind: 'string',
    flags: ['--candidate-state'],
    metavar: 'ST',
    help: 'State or province of the candidate yearbook school.',
  },
  {
    key: 'candidateCity',
    kind: 'string',
    flags: ['--candidate-city'],
    metavar: 'CITY',
    help: 'City or town of the candidate yearbook school.',
  },
  {
    key: 'candidateCounty',
    kind: 'string',
    flags: ['--candidate-county'],
    metavar: 'COUNTY',
    help: 'County of the candidate yearbook school.',
  },
  {
    key: 'school',
    kind: 'string',
    flags: ['--school'],
    metavar: 'NAME',
    help: 'Candidate school name (included in output report).',
  },
  {
    key: 'role',
    kind: 'string',
    flags: ['--role'],
    choices: ['student', 'college', 'faculty'],
    default: 'student',
    help: 'Expected role in the yearbook: student, college, or faculty (default: student).',
  },
  {
    key: 'failOnConflict',
    kind: 'boolean',
    flags: ['--fail-on-conflict'],
    help: 'Exit with code 1 when the verdict is CONFLICT (default exits 0).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
];

const URLS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'school',
    kind: 'string',
    flags: ['--school'],
    metavar: 'NAME',
    help: 'School name for pre-filled search links.',
  },
  {
    key: 'city',
    kind: 'string',
    flags: ['--city'],
    metavar: 'CITY',
    help: 'City name for pre-filled search links.',
  },
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'ST|State',
    help: 'U.S. state, DC, or Canadian province to highlight matching portals.',
  },
  {
    key: 'name',
    kind: 'string',
    flags: ['--name'],
    metavar: 'PERSON',
    help: 'Person name for pre-filled search links.',
  },
  {
    key: 'yearFrom',
    kind: 'integer',
    flags: ['--year-from'],
    metavar: 'YYYY',
    help: 'Lower publication year bound for search URLs.',
  },
  {
    key: 'yearTo',
    kind: 'integer',
    flags: ['--year-to'],
    metavar: 'YYYY',
    help: 'Upper publication year bound for search URLs.',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
];

export const DIRECTORY_PARSE_SPEC: CommandParseSpec = {
  options: DIRECTORY_OPTIONS,
  allowPositionals: false,
};

export const SEARCH_PARSE_SPEC: CommandParseSpec = {
  options: SEARCH_OPTIONS,
  allowPositionals: true,
  positionalLabel: 'query',
};

export const FULLTEXT_PARSE_SPEC: CommandParseSpec = {
  options: FULLTEXT_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  positionalLabel: 'query',
};

export const CHECK_PARSE_SPEC: CommandParseSpec = {
  options: CHECK_OPTIONS,
  allowPositionals: false,
};

export const URLS_PARSE_SPEC: CommandParseSpec = {
  options: URLS_OPTIONS,
  allowPositionals: false,
};

export function renderRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom yearbooks <command> [options]  (alias: kinloom yb)',
    summary: 'Search open-access U.S. & Canadian school yearbooks and validate candidates against GPS rules.',
    subcommands: [
      {
        name: 'directory',
        summary: 'Fetch and filter The Ancestor Hunt state/provincial open-access yearbook indexes.',
      },
      {
        name: 'search',
        summary: 'Search Internet Archive and Portal to Texas History yearbook collections.',
      },
      {
        name: 'fulltext',
        summary: 'Search Internet Archive full-text OCR inside digitized yearbooks for student names.',
      },
      {
        name: 'check',
        summary: 'Run local GPS anti-conflation checks (age, class standing, state/county/city).',
      },
      {
        name: 'urls',
        summary: 'Build categorized open-access, regional, dataset, and commercial-note yearbook URLs.',
      },
    ],
  });
}

export function renderDirectoryHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom yearbooks directory [--state <ST|State>] [options]',
    summary: 'Fetch and filter The Ancestor Hunt open-access yearbook directory pages.',
    options: DIRECTORY_OPTIONS,
  });
}

export function renderSearchHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom yearbooks search [QUERY...] [options]',
    summary: 'Search Internet Archive and Portal to Texas History for digitized school yearbooks.',
    options: SEARCH_OPTIONS,
  });
}

export function renderFulltextHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom yearbooks fulltext <QUERY...> [options]',
    summary: 'Search Internet Archive OCR text inside digitized yearbooks for student or faculty names.',
    options: FULLTEXT_OPTIONS,
  });
}

export function renderCheckHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom yearbooks check --birth-year <YYYY> --year <YYYY> [options]',
    summary: 'Validate whether a candidate yearbook record plausibly matches a target person.',
    options: CHECK_OPTIONS,
  });
}

export function renderUrlsHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom yearbooks urls [options]',
    summary: 'Print categorized open-access, regional, dataset, and commercial yearbook URLs offline.',
    options: URLS_OPTIONS,
  });
}

import {
  type CommandParseSpec,
  formatCommandUsage,
  jsonOptionSpec,
  limitOptionSpec,
  type OptionSpec,
} from '../../runtime/args.js';
import { DIGI_DEFAULT_TIMEOUT_MS, DIGIHAKEMISTO_PRESETS } from './domain.js';

const CACHE_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'refresh',
    kind: 'boolean',
    flags: ['--refresh'],
    help: 'Bypass the disk cache for this request (the fresh result is still cached).',
  },
  {
    key: 'cacheTtlHours',
    kind: 'number',
    flags: ['--cache-ttl-hours'],
    min: 0,
    metavar: 'HOURS',
    help: 'Cache TTL in hours (default 168, env KINLOOM_FI_ARCHIVES_CACHE_TTL_HOURS; 0 disables reads).',
  },
];

export const PARISHES_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    help: 'Filter parish names or codes (Finnish or Swedish).',
  },
  limitOptionSpec({
    flags: ['--limit'],
    min: undefined,
    max: undefined,
    default: undefined,
    metavar: undefined,
    help: 'Maximum parishes to display.',
  }),
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const HISKI_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'book',
    kind: 'string',
    flags: ['--book'],
    default: 'christened',
    help: 'Book type: christened|births, married|marriages, buried|burials, moved-in, moved-out, or all.',
  },
  {
    key: 'parish',
    kind: 'string',
    flags: ['--parish'],
    default: '*',
    help: "4-digit HisKi parish code, parish name, comma-separated codes, or '*' for all parishes.",
  },
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname'],
    help: 'Father / groom / person surname (isukunimi).',
  },
  {
    key: 'given',
    kind: 'string',
    flags: ['--given'],
    help: 'Child first name (christened) or person first name (other books).',
  },
  { key: 'fatherGiven', kind: 'string', flags: ['--father-given'], help: 'Father first name (ietunimi).' },
  {
    key: 'fatherPatronymic',
    kind: 'string',
    flags: ['--father-patronymic'],
    help: 'Father / person patronymic (ipatronyymi).',
  },
  {
    key: 'motherGiven',
    kind: 'string',
    flags: ['--mother-given'],
    help: 'Mother / bride / relative first name (aetunimi).',
  },
  {
    key: 'motherSurname',
    kind: 'string',
    flags: ['--mother-surname'],
    help: 'Mother / bride / relative surname (asukunimi).',
  },
  { key: 'village', kind: 'string', flags: ['--village'], help: 'Village or farm name (ikyla).' },
  { key: 'fromYear', kind: 'string', flags: ['--from-year', '--start-year'], help: 'Start year (YYYY).' },
  { key: 'toYear', kind: 'string', flags: ['--to-year', '--end-year'], help: 'End year (YYYY).' },
  limitOptionSpec({
    flags: ['--limit'],
    min: undefined,
    max: undefined,
    default: 30,
    metavar: undefined,
    help: 'Maximum records to return (1-1000, default 30).',
  }),
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const EVENT_OPTIONS: readonly OptionSpec[] = [
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const ARCHIVES_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'preset',
    kind: 'string',
    flags: ['--preset'],
    choices: Object.keys(DIGIHAKEMISTO_PRESETS).toSorted(),
    help: 'Built-in query preset (parishes, henkikirjat, tax, court, inventories, say).',
  },
  {
    key: 'digitized',
    kind: 'boolean',
    flags: ['--digitized'],
    help: 'Show only archives marked as digitized.',
  },
  limitOptionSpec({
    flags: ['--limit'],
    min: undefined,
    max: undefined,
    default: 30,
    metavar: undefined,
    help: 'Maximum archive rows to return (default 30).',
  }),
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const ARCHIVE_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'digitized',
    kind: 'boolean',
    flags: ['--digitized'],
    help: 'Show only digitized child series/volumes.',
  },
  limitOptionSpec({
    flags: ['--limit'],
    min: undefined,
    max: undefined,
    default: 50,
    metavar: undefined,
    help: 'Maximum child rows to return (default 50).',
  }),
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const ASTIA_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'listOnly',
    kind: 'boolean',
    flags: ['--list'],
    help: 'List folder scans without downloading (default when --out-dir is omitted).',
  },
  {
    key: 'pages',
    kind: 'string',
    flags: ['--pages'],
    default: 'all',
    metavar: 'SPEC',
    help: "1-based page selection for download (e.g. '1-5,10' or 'all').",
  },
  {
    key: 'outDir',
    kind: 'string',
    flags: ['-o', '--out', '--out-dir', '--output-dir'],
    metavar: 'DIR',
    help: 'Output directory for downloaded scans.',
  },
  limitOptionSpec({
    flags: ['--limit'],
    max: undefined,
    default: undefined,
    help: 'Maximum scans to list when --list is active.',
  }),
  jsonOptionSpec({ help: 'Emit deterministic JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const EMIGRANTS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname', '--last-name'],
    help: 'Emigrant surname (last_name).',
  },
  {
    key: 'given',
    kind: 'string',
    flags: ['--given', '--first-name'],
    help: 'Emigrant given name(s) (first_names).',
  },
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    help: 'Free-text quick search keyword.',
  },
  {
    key: 'registry',
    kind: 'string',
    flags: ['--registry'],
    default: 'all',
    help: 'Filter by registry (all, passports, passengers, passport_list, passenger_list, australian_finns, etc.).',
  },
  {
    key: 'birthDate',
    kind: 'string',
    flags: ['--birth-date'],
    help: 'Birth date filter (date_of_birth).',
  },
  {
    key: 'destinationCountry',
    kind: 'string',
    flags: ['--destination-country'],
    help: 'Destination country (e.g. USA, Canada, Australia).',
  },
  {
    key: 'destination',
    kind: 'string',
    flags: ['--destination'],
    help: 'Destination city or port.',
  },
  {
    key: 'homeRegion',
    kind: 'string',
    flags: ['--home-region'],
    help: 'Residence municipality or region before migration.',
  },
  {
    key: 'departureDate',
    kind: 'string',
    flags: ['--departure-date'],
    help: 'Departure date filter (DD.MM.YYYY).',
  },
  limitOptionSpec({
    flags: ['--limit'],
    min: undefined,
    max: undefined,
    default: 30,
    metavar: undefined,
    help: 'Maximum records to return (1-500, default 30).',
  }),
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const DIGI_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    help: 'Search query (alternative to positional QUERY).',
  },
  { key: 'fromYear', kind: 'string', flags: ['--from-year', '--start-year'], help: 'Start year (YYYY).' },
  { key: 'toYear', kind: 'string', flags: ['--to-year', '--end-year'], help: 'End year (YYYY).' },
  {
    key: 'format',
    kind: 'string',
    flags: ['--format'],
    default: 'newspaper',
    help: 'Publication format: newspaper, journal, book, ephemera, or all (default: newspaper).',
  },
  {
    key: 'sort',
    kind: 'string',
    flags: ['--sort'],
    default: 'relevance',
    help: 'Sort order: relevance, date-asc, or date-desc (default: relevance).',
  },
  limitOptionSpec({
    flags: ['--limit'],
    min: undefined,
    max: undefined,
    default: 20,
    metavar: undefined,
    help: 'Maximum results to display (1-100, default 20).',
  }),
  {
    key: 'timeoutMs',
    kind: 'integer',
    flags: ['--timeout-ms'],
    default: DIGI_DEFAULT_TIMEOUT_MS,
    help: `Per-attempt HTTP timeout in ms (500-30000, default ${DIGI_DEFAULT_TIMEOUT_MS}).`,
  },
  jsonOptionSpec({ help: 'Emit JSON with boolean cache_hit.' }),
  ...CACHE_OPTIONS,
];

export const URL_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'finna',
    kind: 'string',
    flags: ['--finna'],
    help: 'Finna browser search URL (Finna API is Cloudflare-challenged).',
  },
  {
    key: 'astia',
    kind: 'boolean',
    flags: ['--astia'],
    help: 'National Archives of Finland Astia search page.',
  },
  { key: 'hiski', kind: 'string', flags: ['--hiski'], help: 'HisKi portal or 4-digit parish page.' },
  { key: 'digihakemisto', kind: 'string', flags: ['--digihakemisto'], help: 'Digihakemisto home page.' },
  {
    key: 'digi',
    kind: 'string',
    flags: ['--digi'],
    help: 'National Library of Finland Digi newspapers search URL.',
  },
  {
    key: 'emigrants',
    kind: 'boolean',
    flags: ['--emigrants'],
    help: 'Migration Institute of Finland Emigrant Register portal.',
  },
  {
    key: 'sshy',
    kind: 'boolean',
    flags: ['--sshy'],
    help: "Finland's Family History Association (SSHY) portal.",
  },
];

export const PARISHES_SPEC: CommandParseSpec = { options: PARISHES_OPTIONS, allowPositionals: false };
export const HISKI_SPEC: CommandParseSpec = { options: HISKI_OPTIONS, allowPositionals: false };
export const EVENT_SPEC: CommandParseSpec = {
  options: EVENT_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'event_ref',
};
export const ARCHIVES_SPEC: CommandParseSpec = {
  options: ARCHIVES_OPTIONS,
  allowPositionals: true,
  maxPositionals: 1,
  positionalLabel: 'query',
};
export const ARCHIVE_SPEC: CommandParseSpec = {
  options: ARCHIVE_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'archive_id',
};
export const ASTIA_SPEC: CommandParseSpec = {
  options: ASTIA_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'folder_id_or_url',
};
export const EMIGRANTS_SPEC: CommandParseSpec = { options: EMIGRANTS_OPTIONS, allowPositionals: false };
export const DIGI_SPEC: CommandParseSpec = {
  options: DIGI_OPTIONS,
  allowPositionals: true,
  maxPositionals: 1,
  positionalLabel: 'query',
};
export const URL_SPEC: CommandParseSpec = { options: URL_OPTIONS, allowPositionals: false };

export function renderRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom fi-archives <command> [options]',
    summary:
      'Search Finnish historical archives (HisKi, Digihakemisto/Astia, Emigrant Register, and NLF Digi).',
    subcommands: [
      { name: 'parishes', summary: 'List or filter HisKi Finnish parishes and 4-digit codes.' },
      { name: 'hiski', summary: 'Search HisKi parish baptisms, marriages, burials, and moves.' },
      { name: 'event', summary: 'Inspect one HisKi event detail page (with SSHY scan link).' },
      { name: 'archives', summary: 'Search National Archives of Finland (Astia) via Digihakemisto.' },
      { name: 'archive', summary: 'Inspect one Digihakemisto/Astia archive series or volume list.' },
      { name: 'astia', summary: 'List Astia folder scans and download cached scan images.' },
      {
        name: 'emigrants',
        summary: 'Search Migration Institute of Finland Emigrant Register (free basic search).',
      },
      {
        name: 'digi',
        summary: 'Search National Library of Finland Digi newspapers with bounded timeout/retry.',
      },
      {
        name: 'url',
        summary: 'Build verified browser URLs for Finna, Astia, HisKi, Digihakemisto, Emigrants, Digi, SSHY.',
      },
    ],
  });
}

import { CliValidationError } from '../../../../errors.js';
import {
  type CommandParseSpec,
  type CommandUsageSpec,
  formatCommandUsage,
  type OptionSpec,
  type ParsedCommandArgs,
  type ParseOrHelpResult,
  parseCommandArgs,
} from '../../runtime/args.js';
import { emitStdout, type RecordCommandContext } from '../../runtime/types.js';
import { MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS, MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS } from './bridge.js';
import {
  FAMILYSEARCH_DEFAULT_DOWNLOAD_CONCURRENCY,
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  FAMILYSEARCH_MAX_DOWNLOAD_CONCURRENCY,
  FamilySearchError,
} from './types.js';

const MODE_OPTION: OptionSpec = {
  key: 'mode',
  kind: 'string',
  flags: ['--mode'],
  choices: ['auto', 'oauth', 'browser'],
  default: 'auto',
  metavar: 'MODE',
  help: 'Transport mode: auto, oauth, or browser (default: auto).',
};

const CDP_URL_OPTION: OptionSpec = {
  key: 'cdpUrl',
  kind: 'string',
  flags: ['--cdp-url'],
  metavar: 'URL|auto',
  help: 'Localhost Chrome DevTools Protocol URL or "auto" (reads DevToolsActivePort; or KINLOOM_FAMILYSEARCH_CDP_URL).',
};

const JSON_OPTION: OptionSpec = {
  key: 'asJson',
  kind: 'boolean',
  flags: ['--json'],
  help: 'Emit structured JSON output.',
};

const CONTINUE_ON_ERROR_OPTION: OptionSpec = {
  key: 'continueOnError',
  kind: 'boolean',
  flags: ['--continue-on-error'],
  negatable: true,
  default: true,
  help: 'In multi-target batch mode, keep processing remaining targets after per-item errors such as HTTP 404/401 (default: true; pass --no-continue-on-error to fail fast).',
};

const SINGLE_PID_OPTION: OptionSpec = {
  key: 'pid',
  kind: 'string',
  flags: ['--pid'],
  multiple: true,
  metavar: 'PID',
  help: 'FamilySearch Person ID alias for positional <PID> (for example, KWC1-234 or a Tree person URL).',
};

const BATCH_PID_OPTION: OptionSpec = {
  key: 'pid',
  kind: 'string',
  flags: ['--pid'],
  multiple: true,
  metavar: 'PID',
  help: 'FamilySearch Person ID alias for positional <PID> (repeatable for up to 50 PIDs, for example, --pid KWC1-234 --pid M2AB-345).',
};

export const LOGIN_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'mode',
    kind: 'string',
    flags: ['--mode'],
    choices: ['oauth', 'browser'],
    metavar: 'MODE',
    help: 'Auth mode: oauth (OAuth 2.0 + PKCE) or browser (visible Chromium / CDP).',
  },
  {
    key: 'env',
    kind: 'string',
    flags: ['--env'],
    choices: ['production', 'beta', 'integration'],
    metavar: 'ENV',
    help: 'FamilySearch environment (production, beta, integration).',
  },
  {
    key: 'clientId',
    kind: 'string',
    flags: ['--client-id'],
    metavar: 'ID',
    help: 'FamilySearch OAuth client id / App Key (or set KINLOOM_FAMILYSEARCH_CLIENT_ID).',
  },
  {
    key: 'redirectUri',
    kind: 'string',
    flags: ['--redirect-uri'],
    metavar: 'URL',
    help: 'Local loopback redirect URI for OAuth callback (http://127.0.0.1:... or http://localhost:...).',
  },
  {
    key: 'port',
    kind: 'integer',
    flags: ['--port'],
    min: 1,
    max: 65535,
    metavar: 'PORT',
    help: 'Loopback callback port for OAuth (default: ephemeral OS port).',
  },
  CDP_URL_OPTION,
  {
    key: 'timeoutMs',
    kind: 'integer',
    flags: ['--timeout-ms'],
    min: 1000,
    max: 600_000,
    default: 180_000,
    metavar: 'MS',
    help: 'Interactive login timeout in milliseconds (default: 180000).',
  },
  JSON_OPTION,
];

export const STATUS_OPTIONS: readonly OptionSpec[] = [
  MODE_OPTION,
  CDP_URL_OPTION,
  {
    key: 'verify',
    kind: 'boolean',
    flags: ['--verify'],
    help: 'Verify the active session against FamilySearch /platform/users/current.',
  },
  JSON_OPTION,
];

export const LOGOUT_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'all',
    kind: 'boolean',
    flags: ['--all'],
    help: 'Also delete the local FamilySearch Chromium browser profile directory.',
  },
  JSON_OPTION,
];

export const DISCONNECT_OPTIONS: readonly OptionSpec[] = [JSON_OPTION];

export const BRIDGE_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'env',
    kind: 'string',
    flags: ['--env'],
    choices: ['production', 'beta', 'integration'],
    metavar: 'ENV',
    help: 'FamilySearch environment (production, beta, integration).',
  },
  CDP_URL_OPTION,
  {
    key: 'idleMs',
    kind: 'integer',
    flags: ['--idle-ms'],
    min: MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS,
    max: MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS,
    metavar: 'MS',
    help: 'Idle cool-off timeout in milliseconds before the bridge exits (default: 14400000, 4 hours).',
  },
];

export const DOSSIER_OPTIONS: readonly OptionSpec[] = [
  SINGLE_PID_OPTION,
  {
    key: 'generations',
    kind: 'integer',
    flags: ['--generations', '-g'],
    min: 1,
    max: 8,
    default: 4,
    metavar: 'N',
    help: 'Ancestor generations above the root person (1..8, default: 4; e.g., 3 returns root + 3 ancestor generations = up to Ahnentafel 1..15).',
  },
  {
    key: 'sourceLimit',
    kind: 'integer',
    flags: ['--source-limit', '--sources-limit'],
    min: 1,
    max: 200,
    default: 100,
    metavar: 'N',
    help: 'Maximum sources to return (1..200, default: 100; --sources-limit is an alias).',
  },
  {
    key: 'memoryLimit',
    kind: 'integer',
    flags: ['--memory-limit'],
    min: 1,
    max: 100,
    default: 20,
    metavar: 'N',
    help: 'Maximum memories to return (1..100, default: 20).',
  },
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const PERSON_OPTIONS: readonly OptionSpec[] = [
  BATCH_PID_OPTION,
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const SOURCES_OPTIONS: readonly OptionSpec[] = [
  BATCH_PID_OPTION,
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 200,
    default: 100,
    metavar: 'N',
    help: 'Maximum sources to return (1..200, default: 100).',
  },
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const ANCESTRY_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'generations',
    kind: 'integer',
    flags: ['--generations', '-g'],
    min: 1,
    max: 8,
    default: 4,
    metavar: 'N',
    help: 'Ancestor generations above the root person (1..8, default: 4; e.g., 3 returns root + 3 ancestor generations = up to Ahnentafel 1..15).',
  },
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const MEMORIES_OPTIONS: readonly OptionSpec[] = [
  BATCH_PID_OPTION,
  {
    key: 'type',
    kind: 'string',
    flags: ['--type'],
    choices: ['photo', 'document', 'story', 'audio', 'all'],
    default: 'all',
    metavar: 'TYPE',
    help: 'Filter by memory type: photo, document, story, audio, or all (default: all).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 20,
    metavar: 'N',
    help: 'Maximum memories to return (1..100, default: 20).',
  },
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const DOWNLOAD_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'out',
    kind: 'string',
    flags: ['--out', '-o'],
    metavar: 'PATH',
    help: 'Destination file path for a single downloaded artifact or scan (--output is an alias; use --out-dir for multi-target batches).',
  },
  {
    key: 'output',
    kind: 'string',
    flags: ['--output'],
    metavar: 'PATH',
    help: 'Alias for --out.',
  },
  {
    key: 'outDir',
    kind: 'string',
    flags: ['--out-dir'],
    metavar: 'DIR',
    help: 'Destination directory for downloaded files (created recursively if needed; required for multi-target batches and supported for single-target downloads with deterministic filenames).',
  },
  {
    key: 'offset',
    kind: 'integer',
    flags: ['--offset'],
    min: -50,
    max: 50,
    metavar: 'N',
    help: 'Adjacent film frame offset for a single 3:1 image ARK (for example, 1 for facing/next page, -1 for previous page; range -50..50).',
  },
  {
    key: 'ark',
    kind: 'string',
    flags: ['--ark'],
    metavar: 'ARK_OR_URL',
    help: 'Record image or memory ARK alias for positional <ark-or-url> (for example, ark:/61903/3:1:..., bare 3:1:..., ark:/61903/3:2:..., or a FamilySearch ARK URL; supports --offset for 3:1 image ARKs; cannot be combined with --dgs, --memory, --image, --images, or positional targets).',
  },
  {
    key: 'memory',
    kind: 'string',
    flags: ['--memory'],
    metavar: 'ID_OR_URL',
    help: 'Memory target alias for positional <memory-id>, memory:<ID>, memory ARK (ark:/61903/3:2:*), or memory URL (cannot be combined with --ark, --dgs, --image, --images, --offset, or positional targets).',
  },
  {
    key: 'dgs',
    kind: 'string',
    flags: ['--dgs'],
    metavar: 'DGS',
    help: 'Digital film (DGS) target alias for dgs:<DGS> (pair with --image <N> for one frame or --images <SPEC> for a batch up to 25 frames, e.g., download --dgs 009999999 --images 10,12,15-18 --out-dir ./frames).',
  },
  {
    key: 'image',
    kind: 'integer',
    flags: ['--image'],
    min: 1,
    max: 100_000,
    metavar: 'N',
    help: '1-based frame index for a bare dgs:<DGS> or --dgs <DGS> target (for example, download --dgs 001122334 --image 5 --out page.jpg).',
  },
  {
    key: 'images',
    kind: 'string',
    flags: ['--images'],
    metavar: 'SPEC',
    help: `Comma-separated 1-based frame numbers and/or inclusive ranges for a bare dgs:<DGS> or --dgs <DGS> target (for example, 10,12,15-18 or 10..15; max ${FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE} frames per batch).`,
  },
  {
    key: 'concurrency',
    kind: 'integer',
    flags: ['--concurrency'],
    min: 1,
    max: FAMILYSEARCH_MAX_DOWNLOAD_CONCURRENCY,
    default: FAMILYSEARCH_DEFAULT_DOWNLOAD_CONCURRENCY,
    metavar: 'N',
    help: `Maximum concurrent downloads in multi-target batch mode (1..${FAMILYSEARCH_MAX_DOWNLOAD_CONCURRENCY}, default: ${FAMILYSEARCH_DEFAULT_DOWNLOAD_CONCURRENCY}).`,
  },
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const FILM_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'ark',
    kind: 'string',
    flags: ['--ark'],
    metavar: 'ARK_OR_URL',
    help: 'Digitized record image ARK alias for positional <3:1_ARK_OR_URL> (for example, ark:/61903/3:1:..., bare 3:1:..., or a FamilySearch 3:1 image ARK URL; cannot be combined with --dgs or a positional target).',
  },
  {
    key: 'dgs',
    kind: 'string',
    flags: ['--dgs'],
    metavar: 'DGS',
    help: 'Digital film (DGS) target alias for positional <DGS> (e.g., film --dgs 007621645 --start 1 --limit 10; normalizes leading zeros and compound waypoint-qualified strings identically to positional <DGS>; cannot be combined with --ark or a positional target).',
  },
  {
    key: 'start',
    kind: 'integer',
    flags: ['--start'],
    min: 1,
    max: 100_000,
    metavar: 'N',
    help: '1-based starting image number on the DGS film (default: 1 for DGS numbers, or max(1, current_image_number - 1) for 3:1 image ARKs).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 20,
    metavar: 'N',
    help: 'Maximum film frames to return (1..100, default: 20).',
  },
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const SEARCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'scope',
    kind: 'string',
    flags: ['--scope'],
    choices: ['records', 'tree'],
    default: 'records',
    metavar: 'SCOPE',
    help: 'Search scope: records or tree (default: records).',
  },
  {
    key: 'name',
    kind: 'string',
    flags: ['--name'],
    metavar: 'NAME',
    help: 'Combined full name (split into given and surname when --given/--surname are omitted).',
  },
  {
    key: 'given',
    kind: 'string',
    flags: ['--given', '--given-name'],
    metavar: 'NAME',
    help: 'Given name filter (--given-name is an alias; with --exact, enforces exact full-given-name equality and drops middle names or initials; without --exact, noisy collections can match single-letter middle initials, so pair with --exact-relatives or filter hits client-side when needed).',
  },
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname'],
    metavar: 'NAME',
    help: 'Surname filter (strictly filtered with --exact or --exact-surname via q.surname.exact=on).',
  },
  {
    key: 'place',
    kind: 'string',
    flags: ['--place', '--event-place'],
    metavar: 'PLACE',
    help: 'Event place filter (q.anyPlace plus .require=on on records search, or q.residenceLikePlace / q.marriageLikePlace / q.birthLikePlace / q.deathLikePlace when paired with --event-type Census/Marriage/Birth/Death and the matching specific place flag is unset; --event-place is an alias for --place).',
  },
  {
    key: 'eventType',
    kind: 'string',
    flags: ['--event-type', '--record-type'],
    metavar: 'TYPE',
    help: 'Historical records category filter (records scope only; maps to f.recordType: Birth, Marriage, Death, Census, Migration, Military, Probate, or Other, plus codes 0-7 and aliases such as Immigration, MilitaryDraftRegistration, MilitaryService, Burial, Christening, or Obituary). With --event-year and --event-place (--place), targets q.residenceLikeDate / q.residenceLikePlace for Census, q.marriageLikeDate / q.marriageLikePlace for Marriage, q.otherLikeDate for Migration and Military, q.birthLikeDate / q.birthLikePlace for Birth (when --birth-year / --birth-place are unset), or q.deathLikeDate / q.deathLikePlace for Death (when --death-year / --death-place are unset).',
  },
  {
    key: 'eventYear',
    kind: 'string',
    flags: ['--event-year'],
    metavar: 'YYYY[-YYYY]',
    help: '4-digit event year or year range (q.anyDate.from/to plus .require=on on records search, or q.residenceLikeDate / q.marriageLikeDate / q.otherLikeDate / q.birthLikeDate / q.deathLikeDate when paired with --event-type Census/Marriage/Migration/Military/Birth/Death; with --exact or --exact-year adds .exact=on to hard-filter strictly to the exact year/range).',
  },
  {
    key: 'residencePlace',
    kind: 'string',
    flags: ['--residence-place'],
    metavar: 'PLACE',
    help: 'Residence place filter (q.residenceLikePlace; ranks matching records).',
  },
  {
    key: 'birthPlace',
    kind: 'string',
    flags: ['--birth-place'],
    metavar: 'PLACE',
    help: 'Birth place filter (ranks matching records).',
  },
  {
    key: 'birthYear',
    kind: 'string',
    flags: ['--birth-year'],
    metavar: 'YYYY[-YYYY]',
    help: '4-digit birth year or year range (for example, 1890 or 1880-1900; sends q.birthLikeDate.from/to plus q.birthLikeDate.require=on on records search; add --exact or --exact-year for .exact=on).',
  },
  {
    key: 'deathPlace',
    kind: 'string',
    flags: ['--death-place'],
    metavar: 'PLACE',
    help: 'Death place filter (ranks matching records).',
  },
  {
    key: 'deathYear',
    kind: 'string',
    flags: ['--death-year'],
    metavar: 'YYYY[-YYYY]',
    help: '4-digit death year or year range (for example, 1954 or 1950-1960; sends q.deathLikeDate.from/to plus q.deathLikeDate.require=on on records search; add --exact or --exact-year for .exact=on).',
  },
  {
    key: 'fatherGiven',
    kind: 'string',
    flags: ['--father-given', '--father-given-name'],
    metavar: 'NAME',
    help: 'Father given name filter (q.fatherGivenName; --father-given-name is an alias; adds q.fatherGivenName.exact=on with --exact or --exact-relatives).',
  },
  {
    key: 'fatherSurname',
    kind: 'string',
    flags: ['--father-surname'],
    metavar: 'NAME',
    help: 'Father surname filter (q.fatherSurname; adds q.fatherSurname.exact=on with --exact or --exact-relatives).',
  },
  {
    key: 'motherGiven',
    kind: 'string',
    flags: ['--mother-given', '--mother-given-name'],
    metavar: 'NAME',
    help: 'Mother given name filter (q.motherGivenName; --mother-given-name is an alias; adds q.motherGivenName.exact=on with --exact or --exact-relatives).',
  },
  {
    key: 'motherSurname',
    kind: 'string',
    flags: ['--mother-surname'],
    metavar: 'NAME',
    help: 'Mother surname filter (q.motherSurname; adds q.motherSurname.exact=on with --exact or --exact-relatives).',
  },
  {
    key: 'spouseGiven',
    kind: 'string',
    flags: ['--spouse-given', '--spouse-given-name'],
    metavar: 'NAME',
    help: 'Spouse given name filter (q.spouseGivenName; --spouse-given-name is an alias; adds q.spouseGivenName.exact=on with --exact or --exact-relatives).',
  },
  {
    key: 'spouseSurname',
    kind: 'string',
    flags: ['--spouse-surname'],
    metavar: 'NAME',
    help: 'Spouse surname filter (q.spouseSurname; adds q.spouseSurname.exact=on with --exact or --exact-relatives).',
  },
  {
    key: 'exact',
    kind: 'boolean',
    flags: ['--exact'],
    help: 'Enable exact matching across all active filters (sets .exact=on and m.queryRequireDefault=on; note that q.givenName.exact=on drops middle names and initials—use --exact-surname, --exact-year, --exact-place, or --exact-relatives instead to keep middle-name matches).',
  },
  {
    key: 'exactSurname',
    kind: 'boolean',
    flags: ['--exact-surname'],
    help: 'Require exact surname matching without forcing exact full-given-name matching (sets q.surname.exact=on and m.queryRequireDefault=on while omitting q.givenName.exact=on so middle names and initials still match).',
  },
  {
    key: 'exactYear',
    kind: 'boolean',
    flags: ['--exact-year'],
    help: 'Require exact year/range matching on active date filters without touching q.givenName.exact (sets .exact=on on active q.anyDate, q.residenceLikeDate, q.marriageLikeDate, q.otherLikeDate, q.birthLikeDate, and/or q.deathLikeDate filters plus m.queryRequireDefault=on).',
  },
  {
    key: 'exactPlace',
    kind: 'boolean',
    flags: ['--exact-place'],
    help: 'Require exact place matching on active place filters without touching q.givenName.exact (sets .exact=on on active q.anyPlace, q.residenceLikePlace, q.marriageLikePlace, q.birthLikePlace, and/or q.deathLikePlace filters plus m.queryRequireDefault=on). Matches FamilySearch indexed locality strings verbatim, so township variants such as "Springfield Township" vs "Springfield" can return 0 hits.',
  },
  {
    key: 'exactRelatives',
    kind: 'boolean',
    flags: ['--exact-relatives'],
    help: 'Require exact matching on active parent/spouse name filters without touching q.givenName.exact (sets .exact=on on active q.father*, q.mother*, and q.spouse* filters plus m.queryRequireDefault=on; on Collection 5000016 NUMIDENT, downgrades parent .exact=on to .require=on because parents are indexed without gender).',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection'],
    metavar: 'ID',
    help: 'Numeric FamilySearch collection ID hard corpus filter (f.collectionId in web_url, q.collectionId on API; partner-restricted collections may limit search hits even when direct record <ARK> lookup succeeds).',
  },
  {
    key: 'filmNumber',
    kind: 'string',
    flags: ['--film-number'],
    metavar: 'FILM',
    help: 'Film or DGS number hard filter (sends q.filmNumber and q.filmNumber.require=on on records search; works for both legacy FHL microfilm numbers and 9-digit DGS numbers).',
  },
  {
    key: 'dgs',
    kind: 'string',
    flags: ['--dgs'],
    metavar: 'DGS',
    help: 'Digital film (DGS / Image Group Number) hard filter (normalizes 1-to-9-digit values with leading zeros and extracts canonical DGS from compound waypoint-qualified strings such as 005165796_002_M9SC-D2K; sends q.filmNumber and q.filmNumber.require=on).',
  },
  {
    key: 'country',
    kind: 'string',
    flags: ['--country'],
    metavar: 'COUNTRY',
    help: 'Hard corpus country filter on records search (f.recordCountry).',
  },
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'TEXT',
    help: 'Free-text query (Tree scope, or parsed as a name on records scope only when --given/--surname/--name are omitted).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum search hits to return (1..100, default: 10).',
  },
  {
    key: 'offset',
    kind: 'integer',
    flags: ['--offset'],
    min: 0,
    max: 10_000,
    metavar: 'N',
    help: 'Result offset for pagination (default: 0).',
  },
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const RECORD_OPTIONS: readonly OptionSpec[] = [
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const CATALOG_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'id',
    kind: 'string',
    flags: ['--id'],
    metavar: 'ID_OR_URL',
    help: 'Fetch one FamilySearch catalog item by numeric ID (for example, 513294), koha:<ID>, or /search/catalog/<ID> URL to inspect film_numbers, dgs_numbers, and film notes.',
  },
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'TEXT',
    help: 'Free-text keyword query (--keyword is an alias for --query).',
  },
  {
    key: 'keyword',
    kind: 'string',
    flags: ['--keyword'],
    metavar: 'TEXT',
    help: 'Alias for --query.',
  },
  {
    key: 'title',
    kind: 'string',
    flags: ['--title'],
    metavar: 'TITLE',
    help: 'Catalog title filter (maps to +title:"..." in Catalog v2; handles phrases and leading English articles such as "The ..." cleanly).',
  },
  {
    key: 'subject',
    kind: 'string',
    flags: ['--subject'],
    metavar: 'SUBJECT',
    help: 'Catalog subject heading filter (maps to +subject:"..." in Catalog v2, for example, "Land and property" or "Probate records").',
  },
  { key: 'place', kind: 'string', flags: ['--place'], metavar: 'PLACE', help: 'Locality or place filter.' },
  { key: 'surname', kind: 'string', flags: ['--surname'], metavar: 'NAME', help: 'Surname filter.' },
  { key: 'author', kind: 'string', flags: ['--author'], metavar: 'NAME', help: 'Author filter.' },
  {
    key: 'filmNumber',
    kind: 'string',
    flags: ['--film-number'],
    metavar: 'FILM',
    help: 'Reverse-lookup catalog entries by FHL microfilm or DGS number (maps to +film_number:"..." in Catalog v2; Catalog search only).',
  },
  {
    key: 'dgs',
    kind: 'string',
    flags: ['--dgs'],
    metavar: 'DGS',
    help: 'Reverse-lookup catalog entries by digital film (DGS) number (normalized with leading zeros and compound waypoint-suffix stripping; maps to +film_number:"..." in Catalog v2; Catalog search only).',
  },
  {
    key: 'wiki',
    kind: 'boolean',
    flags: ['--wiki'],
    help: 'Search the FamilySearch Research Wiki instead of the Catalog.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum catalog/wiki entries to return (1..100, default: 10).',
  },
  {
    key: 'offset',
    kind: 'integer',
    flags: ['--offset'],
    min: 0,
    max: 10_000,
    metavar: 'N',
    help: 'Result offset for pagination (default: 0; sends offset on Catalog v2 and sroffset on --wiki).',
  },
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

export const LOGIN_SPEC: CommandParseSpec = { options: LOGIN_OPTIONS, allowPositionals: false };
export const STATUS_SPEC: CommandParseSpec = { options: STATUS_OPTIONS, allowPositionals: false };
export const LOGOUT_SPEC: CommandParseSpec = { options: LOGOUT_OPTIONS, allowPositionals: false };
export const DISCONNECT_SPEC: CommandParseSpec = { options: DISCONNECT_OPTIONS, allowPositionals: false };
export const BRIDGE_SPEC: CommandParseSpec = { options: BRIDGE_OPTIONS, allowPositionals: false };
export const DOSSIER_SPEC: CommandParseSpec = {
  options: DOSSIER_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
export const PERSON_SPEC: CommandParseSpec = {
  options: PERSON_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
export const SOURCES_SPEC: CommandParseSpec = {
  options: SOURCES_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
export const ANCESTRY_SPEC: CommandParseSpec = {
  options: ANCESTRY_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'FamilySearch PID',
};
export const MEMORIES_SPEC: CommandParseSpec = {
  options: MEMORIES_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
export const DOWNLOAD_SPEC: CommandParseSpec = {
  options: DOWNLOAD_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  commaSplitFlags: ['--images'],
  positionalLabel: 'memory ID, ARK, DGS frame locator, or URL',
};
export const FILM_SPEC: CommandParseSpec = {
  options: FILM_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  maxPositionals: 1,
  positionalLabel: 'DGS film number, 3:1 image ARK, or DAS APID (TH-...)',
};
export const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
export const RECORD_SPEC: CommandParseSpec = {
  options: RECORD_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  positionalLabel: 'FamilySearch record ID, ARK, or URL',
};
export const CATALOG_SPEC: CommandParseSpec = { options: CATALOG_OPTIONS, allowPositionals: true };

const OPTION_SYNONYM_MAP: Readonly<Record<string, readonly string[]>> = {
  firstname: ['--given'],
  'first-name': ['--given'],
  first: ['--given'],
  fname: ['--given'],
  givenname: ['--given'],
  lastname: ['--surname'],
  'last-name': ['--surname'],
  last: ['--surname'],
  lname: ['--surname'],
  'family-name': ['--surname'],
  familyname: ['--surname'],
  fullname: ['--name'],
  'full-name': ['--name'],
  birthplace: ['--birth-place'],
  'birth-loc': ['--birth-place'],
  'birth-location': ['--birth-place'],
  deathplace: ['--death-place'],
  'death-loc': ['--death-place'],
  'death-location': ['--death-place'],
  residence: ['--residence-place'],
  residenceplace: ['--residence-place'],
  'res-place': ['--residence-place'],
  birthyear: ['--birth-year'],
  'birth-year-range': ['--birth-year'],
  birthyearrange: ['--birth-year'],
  born: ['--birth-year'],
  'birth-date': ['--birth-year'],
  deathyear: ['--death-year'],
  'death-year-range': ['--death-year'],
  deathyearrange: ['--death-year'],
  died: ['--death-year'],
  'death-date': ['--death-year'],
  eventyear: ['--event-year'],
  'event-year-range': ['--event-year'],
  eventyearrange: ['--event-year'],
  'any-year-range': ['--event-year'],
  anyyearrange: ['--event-year'],
  'year-range': ['--event-year'],
  yearrange: ['--event-year'],
  'year-from': ['--event-year'],
  yearfrom: ['--event-year'],
  'year-to': ['--event-year'],
  yearto: ['--event-year'],
  'event-date': ['--event-year'],
  'marriage-year-range': ['--event-year'],
  marriageyearrange: ['--event-year'],
  'marriage-year': ['--event-year'],
  marriageyear: ['--event-year'],
  year: ['--event-year'],
  date: ['--event-year'],
  'any-place': ['--place'],
  anyplace: ['--place'],
  'event-place': ['--place'],
  eventplace: ['--place'],
  'event-location': ['--place', '--event-place'],
  father: ['--father-given', '--father-surname'],
  fathergiven: ['--father-given'],
  fathersurname: ['--father-surname'],
  mother: ['--mother-given', '--mother-surname'],
  mothergiven: ['--mother-given'],
  mothersurname: ['--mother-surname'],
  spouse: ['--spouse-given', '--spouse-surname'],
  spousegiven: ['--spouse-given'],
  spousesurname: ['--spouse-surname'],
  film: ['--film-number'],
  filmnumber: ['--film-number'],
  'film-num': ['--film-number'],
  'film-id': ['--film-number'],
  filmid: ['--film-number'],
  microfilm: ['--film-number'],
  'digital-film': ['--dgs'],
  digitalfilm: ['--dgs'],
  'dgs-number': ['--dgs'],
  dgsnumber: ['--dgs'],
  'image-group': ['--dgs'],
  ign: ['--dgs'],
  'collection-id': ['--collection'],
  collectionid: ['--collection'],
  col: ['--collection'],
  cid: ['--collection'],
  collections: ['--collection'],
  eventtype: ['--event-type'],
  recordtype: ['--event-type'],
  nation: ['--country'],
  'record-country': ['--country'],
  location: ['--place'],
  locality: ['--place'],
  gen: ['--generations'],
  gens: ['--generations'],
  generation: ['--generations'],
  depth: ['--generations'],
  count: ['--limit'],
  max: ['--limit'],
  'max-results': ['--limit'],
  top: ['--limit'],
  start: ['--offset'],
  skip: ['--offset'],
  page: ['--offset'],
  output: ['--out'],
  file: ['--out'],
  'output-file': ['--out'],
  dest: ['--out'],
  outdir: ['--out-dir'],
  'output-dir': ['--out-dir'],
  outputdir: ['--out-dir'],
  dir: ['--out-dir'],
  frames: ['--images'],
  'image-range': ['--images'],
  parallel: ['--concurrency'],
  jobs: ['--concurrency'],
  format: ['--json'],
  cdp: ['--cdp-url'],
  'debug-url': ['--cdp-url'],
  search: ['--query'],
  text: ['--query'],
  keywords: ['--keyword', '--query'],
  keyword: ['--query'],
  subjects: ['--subject', '--query'],
  'media-type': ['--type'],
  kind: ['--type'],
  category: ['--type'],
  creator: ['--author'],
  compiler: ['--author'],
  'exact-match': ['--exact'],
  strict: ['--exact'],
  'surname-exact': ['--exact-surname'],
  'year-exact': ['--exact-year'],
  'exact-date': ['--exact-year'],
  'date-exact': ['--exact-year'],
  'place-exact': ['--exact-place'],
  'exact-location': ['--exact-place'],
  'relatives-exact': ['--exact-relatives'],
  'exact-relative': ['--exact-relatives'],
  'exact-parents': ['--exact-relatives'],
  'catalog-id': ['--id'],
  catalogid: ['--id'],
  titleno: ['--id'],
  frame: ['--image'],
  'image-number': ['--image'],
  'image-num': ['--image'],
  'memory-id': ['--memory'],
  memoryid: ['--memory'],
  'image-ark': ['--ark'],
  'record-ark': ['--ark'],
  'ark-url': ['--ark'],
  'person-id': ['--pid'],
  personid: ['--pid'],
  pids: ['--pid'],
};

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, idx) => idx);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n] ?? m;
}

export function suggestFamilySearchOption(
  unknownFlag: string,
  options: readonly OptionSpec[]
): string | null {
  const body = unknownFlag.replace(/^-+/, '').replaceAll('_', '-').toLowerCase();
  if (!body) {
    return null;
  }

  const allLongFlags = new Set<string>();
  const primaryLongFlags: string[] = [];
  for (const opt of options) {
    const firstLong = opt.flags.find((flag) => flag.startsWith('--'));
    if (firstLong) {
      primaryLongFlags.push(firstLong);
    }
    for (const flag of opt.flags) {
      if (flag.startsWith('--')) {
        allLongFlags.add(flag);
      }
    }
  }

  const synonyms = OPTION_SYNONYM_MAP[body];
  if (synonyms) {
    for (const candidate of synonyms) {
      if (allLongFlags.has(candidate)) {
        return candidate;
      }
    }
  }

  let bestFlag: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const flag of primaryLongFlags) {
    const candBody = flag.slice(2).toLowerCase();
    const dist = levenshteinDistance(body, candBody);
    const maxAllowed = candBody.length >= 8 ? 3 : 2;
    const prefixBonus = body.length >= 4 && candBody.startsWith(body);
    const isClose =
      prefixBonus || (dist <= maxAllowed && dist < Math.ceil(Math.max(body.length, candBody.length) / 2));
    if (isClose && dist < bestDist) {
      bestDist = dist;
      bestFlag = flag;
    }
  }
  return bestFlag;
}

const UNKNOWN_OPTION_ERROR_RE = /^Unknown option '([^']+)'\.$/;

interface OptionTypoHint {
  readonly requiredFlag: string;
  readonly excludedFlag?: string;
  readonly replacement: string;
}

const OPTION_TYPO_HINTS: Readonly<Record<string, OptionTypoHint>> = {
  'birth-year-range': { requiredFlag: '--birth-year', replacement: '--birth-year <YYYY-YYYY>' },
  birthyearrange: { requiredFlag: '--birth-year', replacement: '--birth-year <YYYY-YYYY>' },
  'death-year-range': { requiredFlag: '--death-year', replacement: '--death-year <YYYY-YYYY>' },
  deathyearrange: { requiredFlag: '--death-year', replacement: '--death-year <YYYY-YYYY>' },
  'event-year-range': { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  eventyearrange: { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  'any-year-range': { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  anyyearrange: { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  'year-range': { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  yearrange: { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  'year-from': { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  yearfrom: { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  'year-to': { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  yearto: { requiredFlag: '--event-year', replacement: '--event-year <YYYY-YYYY>' },
  'any-place': { requiredFlag: '--place', replacement: '--place <location>' },
  anyplace: { requiredFlag: '--place', replacement: '--place <location>' },
  'event-place': { requiredFlag: '--place', replacement: '--place <location>' },
  eventplace: { requiredFlag: '--place', replacement: '--place <location>' },
  'marriage-year-range': {
    requiredFlag: '--event-year',
    replacement: '--event-type Marriage --event-year <YYYY-YYYY>',
  },
  marriageyearrange: {
    requiredFlag: '--event-year',
    replacement: '--event-type Marriage --event-year <YYYY-YYYY>',
  },
  'marriage-year': {
    requiredFlag: '--event-year',
    replacement: '--event-type Marriage --event-year <YYYY-YYYY>',
  },
  marriageyear: {
    requiredFlag: '--event-year',
    replacement: '--event-type Marriage --event-year <YYYY-YYYY>',
  },
  'film-number': { requiredFlag: '--dgs', excludedFlag: '--film-number', replacement: '--dgs <DGS>' },
  filmnumber: { requiredFlag: '--dgs', excludedFlag: '--film-number', replacement: '--dgs <DGS>' },
  'film-num': { requiredFlag: '--dgs', excludedFlag: '--film-number', replacement: '--dgs <DGS>' },
  'catalog-id': { requiredFlag: '--id', replacement: '--id <id> (or positional <id>)' },
  catalogid: { requiredFlag: '--id', replacement: '--id <id> (or positional <id>)' },
};

function resolveTargetedOptionTypoHint(unknownFlag: string, options: readonly OptionSpec[]): string | null {
  const body = unknownFlag.replace(/^-+/, '').replaceAll('_', '-').toLowerCase();
  const entry = OPTION_TYPO_HINTS[body];
  if (!entry) {
    return null;
  }
  const hasRequiredFlag = options.some((opt) => opt.flags.includes(entry.requiredFlag));
  if (!hasRequiredFlag) {
    return null;
  }
  const excludedFlag = entry.excludedFlag;
  if (excludedFlag && options.some((opt) => opt.flags.includes(excludedFlag))) {
    return null;
  }
  return entry.replacement;
}

export function buildUnknownOptionError(
  unknownFlag: string,
  options: readonly OptionSpec[]
): FamilySearchError {
  const targetedReplacement = resolveTargetedOptionTypoHint(unknownFlag, options);
  const suggestion = targetedReplacement ?? suggestFamilySearchOption(unknownFlag, options);
  const validFlags = options.map((opt) => opt.flags[0]);
  const validHint = validFlags.length > 0 ? ` Valid options: ${validFlags.join(', ')}.` : '';
  const didYouMean = suggestion ? ` Did you mean ${suggestion}?` : '';
  const hint = suggestion
    ? `Use ${suggestion} instead of ${unknownFlag}.`
    : 'Run with --help to list all supported options.';
  return new FamilySearchError(
    'INVALID_ARGUMENT',
    `Unknown option '${unknownFlag}'.${didYouMean}${validHint}`,
    {
      exitCode: 2,
      hint,
    }
  );
}

export function parseFamilySearchArgs(argv: readonly string[], spec: CommandParseSpec): ParsedCommandArgs {
  try {
    return parseCommandArgs(argv, spec);
  } catch (err: unknown) {
    if (err instanceof CliValidationError) {
      const match = UNKNOWN_OPTION_ERROR_RE.exec(err.message);
      if (match?.[1]) {
        throw buildUnknownOptionError(match[1], spec.options);
      }
    }
    throw err;
  }
}

export function parseFamilySearchArgsOrHelp(
  argv: readonly string[],
  spec: CommandParseSpec,
  usage: Omit<CommandUsageSpec, 'options'> & { readonly options?: readonly OptionSpec[] },
  ctx: Pick<RecordCommandContext, 'io'>
): ParseOrHelpResult {
  const parsed = parseFamilySearchArgs(argv, spec);
  if (parsed.helpRequested) {
    return {
      ok: false,
      outcome: {
        exitCode: 0,
        bytesOut: emitStdout(
          ctx.io,
          formatCommandUsage({
            ...usage,
            options: usage.options ?? spec.options,
          })
        ),
      },
    };
  }
  return { ok: true, parsed };
}

export function renderFamilySearchRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom familysearch <command> [options]',
    summary:
      'Read-only FamilySearch Tree, sources, ancestry, memories, records, and catalog lookup (interactive browser login required).',
    subcommands: [
      {
        name: 'login',
        summary: 'Authenticate interactively in a visible browser (OAuth 2.0 + PKCE or headed browser).',
      },
      { name: 'status', summary: 'Inspect local session state and optionally verify against FamilySearch.' },
      {
        name: 'logout',
        summary: 'Remove local FamilySearch session credentials (and browser profile with --all).',
      },
      {
        name: 'disconnect',
        summary: 'Stop the local FamilySearch CDP bridge daemon without removing session.json.',
      },
      {
        name: 'dossier',
        summary:
          'Fetch person, sources, ancestry, and memories for a PID (<PID> or --pid <PID>) in one read-only call.',
      },
      {
        name: 'person',
        summary:
          'Read one or more FamilySearch Tree person profiles and relatives by PID (XXXX-XXX or --pid).',
      },
      {
        name: 'sources',
        summary:
          'List attached source descriptions and citations for one or more PIDs (positional or --pid).',
      },
      { name: 'ancestry', summary: 'Read 1-8 generations of ancestors for a PID.' },
      {
        name: 'memories',
        summary:
          'List photos, documents, stories, and audio memories attached to one or more PIDs (positional or --pid).',
      },
      {
        name: 'download',
        summary:
          'Download one or up to 25 memory artifacts, historical record scans (3:1:*), or DAS film frames (positional targets or --dgs <DGS> --image <N> | --images <SPEC> into --out or --out-dir).',
      },
      {
        name: 'film',
        summary:
          'List digitized frames on a DGS film (<DGS> or --dgs <DGS>), a DAS APID (TH-... or rmsId=TH-... URL), or adjacent prev/next frames around a 3:1 image ARK (positional or --ark <ARK_OR_URL>).',
      },
      { name: 'search', summary: 'Search FamilySearch historical records or Tree profiles.' },
      {
        name: 'record',
        summary: 'Read one or more historical records by ARK (ark:/61903/...) or FamilySearch URL.',
      },
      { name: 'catalog', summary: 'Search the FamilySearch Catalog or Research Wiki (--wiki).' },
    ],
    options: [
      {
        key: 'version',
        kind: 'boolean',
        flags: ['--version', '-V'],
        help: 'Print the installed @kinloom/cli version (add --json for {"version":"0.x.y"}).',
      },
    ],
    notes: [
      'Interactive human login requirement:',
      '  FamilySearch authentication requires a live human in an interactive terminal and visible browser.',
      '  Run `kinloom familysearch login` interactively before invoking authenticated read commands.',
      '  Kinloom never bypasses sign-in walls, MFA, CAPTCHAs, or WAF challenges.',
    ],
  });
}

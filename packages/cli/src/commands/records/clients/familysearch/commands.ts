import fs from 'node:fs';
import path from 'node:path';
import { CliValidationError } from '../../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringListOption,
  getStringOption,
  type OptionSpec,
  type ParsedCommandArgs,
  parseCommandArgs,
} from '../../runtime/args.js';
import { atomicWriteFileSync, sha256Hex } from '../../runtime/cache.js';
import { resolveUserPathFromContext } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  inspectBridgeStatus,
  MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS,
  MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS,
  readBridgeMetadata,
  resolveBridgeIdleTimeoutMs,
  startFamilySearchBridgeServer,
  stopRunningBridge,
} from './bridge.js';
import {
  createBrowserTransport,
  defaultHeadedBrowserFactory,
  formatStoredCdpTarget,
  parseCdpTarget,
  resolveCdpEndpoint,
  runBrowserLogin,
} from './browserTransport.js';
import {
  buildFilmFrameViewerUrl,
  buildFilmViewerUrl,
  extractDasFrameIdentityFromName,
  type ParsedMemoryDownloadTarget,
  parseFilmTarget,
  parseMemoryDownloadTarget,
  resolveDownloadFrameIdentity,
  resolveDownloadTargetsWithImages,
  resolveDownloadTargetWithImage,
} from './dasFilm.js';
import { computeDossierPrivacyWarning, computeDossierSourceMemoryIds } from './gedcomxNormalizers.js';
import { parseArkOrUrl, parseRecordTarget, validatePid } from './identifiers.js';
import { parseCatalogIdTarget } from './marcCatalog.js';
import {
  createOAuthTransport,
  runOAuthLogin,
  runPublicCatalogFetch,
  runPublicCatalogItemFetch,
} from './oauth.js';
import { buildDownloadOutputFilename, checkDownloadExtensionMismatch } from './rateLimitAndBinary.js';
import {
  assertValidRecordsSearchParams,
  normalizeCatalogFilmNumber,
  normalizeSearchDgs,
  normalizeSearchEventType,
  parseYearOrRange,
  validateCollectionId,
} from './searchQuery.js';
import {
  assertInteractiveHuman,
  clearSession,
  INTERACTIVE_LOGIN_ACTION,
  isOAuthSessionExpired,
  loadSession,
  redactFamilySearchSecrets,
  resolveFamilySearchEnv,
  resolveSessionPath,
} from './session.js';
import {
  FAMILYSEARCH_DEFAULT_DOWNLOAD_CONCURRENCY,
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_MAX_BATCH_SIZE,
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  FAMILYSEARCH_MAX_DOWNLOAD_CONCURRENCY,
  type FamilySearchAuthMode,
  FamilySearchError,
  type FamilySearchErrorCode,
  type FamilySearchMemoryFilter,
  type FamilySearchOverrides,
  type FamilySearchResolveMode,
  type FamilySearchSearchScope,
  type FamilySearchTransport,
  type FsAncestryResult,
  type FsBridgeStatus,
  type FsCatalogDetailResult,
  type FsCatalogParams,
  type FsDossierResult,
  type FsDossierSection,
  type FsDossierWarning,
  type FsDownloadBatchItem,
  type FsDownloadBatchResult,
  type FsDownloadResult,
  type FsFilmResult,
  type FsMemoriesBatchItem,
  type FsMemoriesBatchResult,
  type FsMemoriesResult,
  type FsPersonBatchItem,
  type FsPersonBatchResult,
  type FsPersonResult,
  type FsRecordBatchItem,
  type FsRecordBatchResult,
  type FsRecordResult,
  type FsSearchParams,
  type FsSourcesBatchItem,
  type FsSourcesBatchResult,
  type FsSourcesResult,
  type FsSpouseSummary,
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

const LOGIN_OPTIONS: readonly OptionSpec[] = [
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

const STATUS_OPTIONS: readonly OptionSpec[] = [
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

const LOGOUT_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'all',
    kind: 'boolean',
    flags: ['--all'],
    help: 'Also delete the local FamilySearch Chromium browser profile directory.',
  },
  JSON_OPTION,
];

const DISCONNECT_OPTIONS: readonly OptionSpec[] = [JSON_OPTION];

const BRIDGE_OPTIONS: readonly OptionSpec[] = [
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

const DOSSIER_OPTIONS: readonly OptionSpec[] = [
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

const PERSON_OPTIONS: readonly OptionSpec[] = [
  BATCH_PID_OPTION,
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

const SOURCES_OPTIONS: readonly OptionSpec[] = [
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

const ANCESTRY_OPTIONS: readonly OptionSpec[] = [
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

const MEMORIES_OPTIONS: readonly OptionSpec[] = [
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

const DOWNLOAD_OPTIONS: readonly OptionSpec[] = [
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

const FILM_OPTIONS: readonly OptionSpec[] = [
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

const SEARCH_OPTIONS: readonly OptionSpec[] = [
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

const RECORD_OPTIONS: readonly OptionSpec[] = [
  CONTINUE_ON_ERROR_OPTION,
  MODE_OPTION,
  CDP_URL_OPTION,
  JSON_OPTION,
];

const CATALOG_OPTIONS: readonly OptionSpec[] = [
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

const LOGIN_SPEC: CommandParseSpec = { options: LOGIN_OPTIONS, allowPositionals: false };
const STATUS_SPEC: CommandParseSpec = { options: STATUS_OPTIONS, allowPositionals: false };
const LOGOUT_SPEC: CommandParseSpec = { options: LOGOUT_OPTIONS, allowPositionals: false };
const DISCONNECT_SPEC: CommandParseSpec = { options: DISCONNECT_OPTIONS, allowPositionals: false };
const BRIDGE_SPEC: CommandParseSpec = { options: BRIDGE_OPTIONS, allowPositionals: false };
const DOSSIER_SPEC: CommandParseSpec = {
  options: DOSSIER_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
const PERSON_SPEC: CommandParseSpec = {
  options: PERSON_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
const SOURCES_SPEC: CommandParseSpec = {
  options: SOURCES_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
const ANCESTRY_SPEC: CommandParseSpec = {
  options: ANCESTRY_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'FamilySearch PID',
};
const MEMORIES_SPEC: CommandParseSpec = {
  options: MEMORIES_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  positionalLabel: 'FamilySearch PID',
};
const DOWNLOAD_SPEC: CommandParseSpec = {
  options: DOWNLOAD_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  commaSplitFlags: ['--images'],
  positionalLabel: 'memory ID, ARK, DGS frame locator, or URL',
};
const FILM_SPEC: CommandParseSpec = {
  options: FILM_OPTIONS,
  allowPositionals: true,
  minPositionals: 0,
  maxPositionals: 1,
  positionalLabel: 'DGS film number, 3:1 image ARK, or DAS APID (TH-...)',
};
const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const RECORD_SPEC: CommandParseSpec = {
  options: RECORD_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  positionalLabel: 'FamilySearch record ID, ARK, or URL',
};
const CATALOG_SPEC: CommandParseSpec = { options: CATALOG_OPTIONS, allowPositionals: true };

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

function buildUnknownOptionError(unknownFlag: string, options: readonly OptionSpec[]): FamilySearchError {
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

function parseFamilySearchArgs(argv: readonly string[], spec: CommandParseSpec): ParsedCommandArgs {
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

function parseOptionalYear(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  const parsed = parseYearOrRange(trimmed);
  if (!parsed) {
    throw new CliValidationError(
      `Invalid ${flag} value '${raw}' (expected 4-digit YYYY or range YYYY-YYYY).`
    );
  }
  return parsed.from === parsed.to ? parsed.from : `${parsed.from}-${parsed.to}`;
}

function resolveAuthenticatedTransport(options: {
  readonly requestedMode: FamilySearchResolveMode;
  readonly cdpUrl?: string | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
  readonly trackSecret: (secret: string | undefined) => void;
}): FamilySearchTransport {
  const { requestedMode, ctx, overrides, trackSecret } = options;
  const cliCdpUrl = options.cdpUrl?.trim() || undefined;
  const envCdpUrl = ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const effectiveCdpUrl = cliCdpUrl ?? envCdpUrl;
  const stored = loadSession(ctx.env);

  if (cliCdpUrl && (requestedMode === 'auto' || requestedMode === 'browser')) {
    return createBrowserTransport({
      env: stored?.env ?? resolveFamilySearchEnv(undefined, ctx.env),
      cdpUrl: cliCdpUrl,
      ctx,
      overrides,
    });
  }

  const envToken = ctx.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN']?.trim();
  if (envToken && (requestedMode === 'auto' || requestedMode === 'oauth')) {
    trackSecret(envToken);
    const env = resolveFamilySearchEnv(undefined, ctx.env);
    return createOAuthTransport({ env, accessToken: envToken, ctx, random: overrides?.random });
  }

  if (!stored) {
    if (effectiveCdpUrl && (requestedMode === 'auto' || requestedMode === 'browser')) {
      return createBrowserTransport({
        env: resolveFamilySearchEnv(undefined, ctx.env),
        cdpUrl: effectiveCdpUrl,
        ctx,
        overrides,
      });
    }
    throw new FamilySearchError(
      'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      'No FamilySearch session is active. Interactive human login is required before reading FamilySearch records.',
      {
        exitCode: 2,
        requiresInteractiveHuman: true,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }

  if (stored.mode === 'oauth') {
    trackSecret(stored.access_token);
    trackSecret(stored.refresh_token);
    trackSecret(stored.client_id);
    if (requestedMode === 'browser') {
      if (effectiveCdpUrl) {
        return createBrowserTransport({
          env: stored.env,
          cdpUrl: effectiveCdpUrl,
          ctx,
          overrides,
        });
      }
      throw new FamilySearchError(
        'INTERACTIVE_HUMAN_AUTH_REQUIRED',
        'No FamilySearch browser session is stored (only an OAuth session exists). Run `kinloom familysearch login --mode browser` interactively.',
        {
          exitCode: 2,
          requiresInteractiveHuman: true,
          actionRequired: INTERACTIVE_LOGIN_ACTION,
        }
      );
    }
    if (isOAuthSessionExpired(stored, ctx.nowMs())) {
      throw new FamilySearchError(
        'SESSION_EXPIRED',
        'Stored FamilySearch OAuth session has expired. Re-authenticate interactively with `kinloom familysearch login --mode oauth`.',
        {
          exitCode: 1,
          requiresInteractiveHuman: true,
          actionRequired: INTERACTIVE_LOGIN_ACTION,
        }
      );
    }
    return createOAuthTransport({
      env: stored.env,
      accessToken: stored.access_token,
      ctx,
      random: overrides?.random,
    });
  }

  if (requestedMode === 'oauth') {
    throw new FamilySearchError(
      'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      'No FamilySearch OAuth session is stored (only a browser session exists). Run `kinloom familysearch login --mode oauth` interactively.',
      {
        exitCode: 2,
        requiresInteractiveHuman: true,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }

  return createBrowserTransport({
    env: stored.env,
    profileDir: stored.profile_dir,
    cdpUrl: effectiveCdpUrl ?? stored.cdp_url,
    ctx,
    overrides,
  });
}

export async function runLoginSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, LOGIN_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch login [--mode oauth|browser] [--env production|beta|integration] [--client-id ID] [--redirect-uri URL] [--port N] [--cdp-url URL|auto] [--timeout-ms N] [--json]',
          summary: 'Sign in interactively with a live human in a visible browser.',
          options: LOGIN_OPTIONS,
        })
      ),
    };
  }

  const explicitMode = getStringOption(parsed, 'mode') as FamilySearchAuthMode | undefined;
  const clientId = getStringOption(parsed, 'clientId');
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const redirectUri = getStringOption(parsed, 'redirectUri');
  const port = getNumberOption(parsed, 'port');
  const timeoutMs = getNumberOption(parsed, 'timeoutMs') as number;
  const asJson = getBooleanOption(parsed, 'asJson');
  const env = resolveFamilySearchEnv(getStringOption(parsed, 'env'), ctx.env);

  const hasClientId = Boolean(clientId?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CLIENT_ID']?.trim());
  const hasCdpUrl = Boolean(cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim());
  const mode: FamilySearchAuthMode =
    explicitMode ?? (hasClientId && !hasCdpUrl ? 'oauth' : hasCdpUrl ? 'browser' : 'oauth');

  if (!(mode === 'oauth' && overrides?.oauthCallbackHook)) {
    assertInteractiveHuman(
      ctx.env,
      'Cannot run `kinloom familysearch login` in a non-interactive environment.',
      overrides?.isInteractive
    );
  }

  if (mode === 'oauth') {
    const { session, sessionPath } = await runOAuthLogin({
      env,
      clientId,
      redirectUri,
      port,
      timeoutMs,
      ctx,
      overrides,
      trackSecret,
    });
    const payload = {
      ok: true,
      mode: 'oauth',
      env: session.env,
      obtained_at: session.obtained_at,
      expires_at: session.expires_at ?? null,
      user: session.user ?? null,
      session_path: sessionPath,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch OAuth login succeeded (${session.env}). Session saved to ${sessionPath} (mode 0600).`
      ),
    };
  }

  const { session, sessionPath } = await runBrowserLogin({
    env,
    cdpUrl,
    timeoutMs,
    ctx,
    overrides,
  });
  const payload = {
    ok: true,
    mode: 'browser',
    env: session.env,
    authenticated_at: session.authenticated_at,
    cdp_url: session.cdp_url ?? null,
    user: session.user ?? null,
    session_path: sessionPath,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      `FamilySearch browser login succeeded (${session.env}). Session saved to ${sessionPath} (mode 0600).`
    ),
  };
}

export async function runStatusSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, STATUS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch status [--mode auto|oauth|browser] [--cdp-url URL|auto] [--verify] [--json]',
          summary: 'Inspect saved FamilySearch session metadata without printing tokens or secrets.',
          options: STATUS_OPTIONS,
        })
      ),
    };
  }

  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const verify = getBooleanOption(parsed, 'verify');
  const asJson = getBooleanOption(parsed, 'asJson');
  const sessionPath = resolveSessionPath(ctx.env);
  const envToken = ctx.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN']?.trim();
  const effectiveCdpUrl = cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const stored = loadSession(ctx.env);

  if (envToken) {
    trackSecret(envToken);
  }
  if (stored?.mode === 'oauth') {
    trackSecret(stored.access_token);
    trackSecret(stored.refresh_token);
    trackSecret(stored.client_id);
  }

  const formatBridgeSuffix = (bridge: FsBridgeStatus): string =>
    bridge.active
      ? `\nCDP bridge: active (pid ${bridge.pid}, target: ${bridge.cdp_target}, expires: ${bridge.expires_at})`
      : '';

  if (verify) {
    const preBridge = await inspectBridgeStatus(ctx.env);
    const verifyCdpUrl =
      cdpUrl?.trim() ||
      (!effectiveCdpUrl &&
      preBridge.active &&
      ((mode === 'browser' && stored?.mode !== 'browser') || (mode === 'auto' && !stored && !envToken))
        ? preBridge.cdp_target
        : undefined);
    const transport = resolveAuthenticatedTransport({
      requestedMode: mode,
      cdpUrl: verifyCdpUrl ?? cdpUrl,
      ctx,
      overrides,
      trackSecret,
    });
    const verified = await transport.verifyStatus();
    const bridge = await inspectBridgeStatus(ctx.env);
    const payload = {
      ok: true,
      authenticated: verified.authenticated,
      verified: verified.verified,
      mode: transport.mode,
      env: transport.env,
      user: verified.user ?? null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    const userLabel = verified.user?.contact_name ?? verified.user?.id ?? 'authenticated user';
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch session verified (${transport.mode}, ${transport.env}): ${userLabel}${formatBridgeSuffix(bridge)}`
      ),
    };
  }

  const bridge = await inspectBridgeStatus(ctx.env);
  const bridgeEnv = readBridgeMetadata(ctx.env)?.env ?? resolveFamilySearchEnv(undefined, ctx.env);

  const emitUnverifiedCdpStatus = (
    rawCdp: string,
    resolvedEnv: ReturnType<typeof resolveFamilySearchEnv>
  ) => {
    const normalizedCdp = formatStoredCdpTarget(parseCdpTarget(rawCdp));
    const payload = {
      ok: true,
      authenticated: true,
      verified: false,
      source: 'cdp',
      mode: 'browser',
      env: resolvedEnv,
      cdp_url: normalizedCdp,
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: active via Chrome CDP (browser, ${resolvedEnv}, cdp: ${normalizedCdp}). Run with --verify to confirm sign-in.${formatBridgeSuffix(bridge)}`
      ),
    };
  };

  const emitUnverifiedBridgeStatus = (activeBridge: Extract<FsBridgeStatus, { readonly active: true }>) => {
    const payload = {
      ok: true,
      authenticated: true,
      verified: false,
      source: 'browser_bridge',
      mode: 'browser',
      env: bridgeEnv,
      cdp_url: activeBridge.cdp_target,
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge: activeBridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: active via warm CDP bridge (browser, ${bridgeEnv}, cdp: ${activeBridge.cdp_target}). Run with --verify to confirm sign-in.${formatBridgeSuffix(activeBridge)}`
      ),
    };
  };

  const emitNotSignedInStatus = () => {
    const payload = {
      ok: true,
      authenticated: false,
      verified: false,
      source: 'none',
      mode: null,
      env: resolveFamilySearchEnv(undefined, ctx.env),
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: not signed in. Run \`kinloom familysearch login\` in an interactive terminal.${formatBridgeSuffix(bridge)}`
      ),
    };
  };

  if (cdpUrl?.trim() && (mode === 'auto' || mode === 'browser')) {
    return emitUnverifiedCdpStatus(cdpUrl, stored?.env ?? resolveFamilySearchEnv(undefined, ctx.env));
  }

  if (envToken && (mode === 'auto' || mode === 'oauth')) {
    const env = resolveFamilySearchEnv(undefined, ctx.env);
    const payload = {
      ok: true,
      authenticated: true,
      verified: false,
      source: 'env',
      mode: 'oauth',
      env,
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: active via environment token (oauth, ${env})${formatBridgeSuffix(bridge)}`
      ),
    };
  }

  if (mode === 'browser' && stored?.mode !== 'browser') {
    if (effectiveCdpUrl) {
      return emitUnverifiedCdpStatus(
        effectiveCdpUrl,
        stored?.env ?? resolveFamilySearchEnv(undefined, ctx.env)
      );
    }
    if (bridge.active) {
      return emitUnverifiedBridgeStatus(bridge);
    }
    return emitNotSignedInStatus();
  }

  if (mode === 'oauth' && stored?.mode !== 'oauth') {
    return emitNotSignedInStatus();
  }

  if (!stored) {
    if (effectiveCdpUrl) {
      return emitUnverifiedCdpStatus(effectiveCdpUrl, resolveFamilySearchEnv(undefined, ctx.env));
    }
    if (bridge.active) {
      return emitUnverifiedBridgeStatus(bridge);
    }
    return emitNotSignedInStatus();
  }

  const expired = stored.mode === 'oauth' ? isOAuthSessionExpired(stored, ctx.nowMs()) : false;
  const payload = {
    ok: true,
    authenticated: !expired,
    verified: false,
    source: 'session_file',
    mode: stored.mode,
    env: stored.env,
    expired,
    expires_at: stored.mode === 'oauth' ? (stored.expires_at ?? null) : null,
    user: stored.user ?? null,
    session_path: sessionPath,
    bridge,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  const stateLabel = expired ? 'expired' : 'active';
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      `FamilySearch status: ${stateLabel} (${stored.mode}, ${stored.env}, file: ${sessionPath})${formatBridgeSuffix(bridge)}`
    ),
  };
}

export async function runLogoutSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, LOGOUT_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom familysearch logout [--all] [--json]',
          summary: 'Clear stored FamilySearch session data.',
          options: LOGOUT_OPTIONS,
        })
      ),
    };
  }

  const removeProfile = getBooleanOption(parsed, 'all');
  const asJson = getBooleanOption(parsed, 'asJson');
  const bridgeStop = await stopRunningBridge(ctx.env);
  const cleared = clearSession(ctx.env, { removeProfile });
  const payload = {
    ok: true,
    removed_session: cleared.removedSession,
    removed_profile: cleared.removedProfile,
    disconnected_bridge: bridgeStop.stopped,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  const bridgeNote = bridgeStop.stopped ? ' Stopped active CDP bridge.' : '';
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      cleared.removedSession || cleared.removedProfile || bridgeStop.stopped
        ? `FamilySearch local session cleared (session=${cleared.removedSession}, profile=${cleared.removedProfile}).${bridgeNote}`
        : 'No local FamilySearch session was present.'
    ),
  };
}

export async function runDisconnectSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, DISCONNECT_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom familysearch disconnect [--json]',
          summary: 'Stop the local FamilySearch CDP bridge daemon without removing session.json.',
          options: DISCONNECT_OPTIONS,
        })
      ),
    };
  }

  const asJson = getBooleanOption(parsed, 'asJson');
  const result = await stopRunningBridge(ctx.env);
  const payload = {
    ok: true,
    disconnected: result.stopped,
    had_active_bridge: result.hadActiveBridge,
    cleaned_stale: result.cleanedStale,
    pid: result.pid,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  if (result.stopped) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch CDP bridge disconnected (pid ${String(result.pid ?? 'unknown')}). Local session.json was preserved.`
      ),
    };
  }
  if (result.cleanedStale) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        'Removed stale FamilySearch CDP bridge files. Local session.json was preserved.'
      ),
    };
  }
  return {
    exitCode: 0,
    bytesOut: emitStdout(ctx.io, 'No active FamilySearch CDP bridge was running.'),
  };
}

export async function runBridgeSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, BRIDGE_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom familysearch _bridge --cdp-url URL|auto [--env ENV] [--idle-ms MS]',
          summary: 'Internal foreground CDP bridge daemon for FamilySearch CLI calls.',
          options: BRIDGE_OPTIONS,
        })
      ),
    };
  }

  const env = resolveFamilySearchEnv(getStringOption(parsed, 'env'), ctx.env);
  const rawCdpUrl =
    getStringOption(parsed, 'cdpUrl')?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim();
  if (!rawCdpUrl) {
    throw new CliValidationError('Missing required --cdp-url for FamilySearch CDP bridge daemon.');
  }
  const cdpTarget = formatStoredCdpTarget(parseCdpTarget(rawCdpUrl));
  const resolvedCdpUrl = resolveCdpEndpoint(cdpTarget, { env: ctx.env });
  const explicitIdleMs = getNumberOption(parsed, 'idleMs');
  const idleTimeoutMs = resolveBridgeIdleTimeoutMs(ctx.env, explicitIdleMs);

  const server = await startFamilySearchBridgeServer({
    env: ctx.env,
    familySearchEnv: env,
    cdpTarget,
    resolvedCdpUrl,
    browserFactory: overrides?.browserFactory ?? defaultHeadedBrowserFactory,
    idleTimeoutMs,
    registerSignalHandlers: true,
    nowMs: ctx.nowMs,
  });

  await server.closed;
  return { exitCode: 0, bytesOut: 0 };
}

const FATAL_DOSSIER_ERROR_CODES: ReadonlySet<FamilySearchErrorCode> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'ANTI_BOT_CHALLENGE',
  'BROWSER_UNAVAILABLE',
  'UNSUPPORTED_HOST',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
]);

const FATAL_BATCH_ERROR_CODES: ReadonlySet<FamilySearchErrorCode> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'ANTI_BOT_CHALLENGE',
  'BROWSER_UNAVAILABLE',
  'UNSUPPORTED_HOST',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
]);

const FATAL_DOWNLOAD_BATCH_ERROR_CODES: ReadonlySet<FamilySearchErrorCode> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'ANTI_BOT_CHALLENGE',
  'BROWSER_UNAVAILABLE',
  'UNSUPPORTED_HOST',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
]);

function isFatalBatchError(err: unknown): boolean {
  return err instanceof FamilySearchError && FATAL_BATCH_ERROR_CODES.has(err.errorCode);
}

function isFatalDownloadBatchError(err: unknown): boolean {
  return err instanceof FamilySearchError && FATAL_DOWNLOAD_BATCH_ERROR_CODES.has(err.errorCode);
}

async function withTransportSession<T>(transport: FamilySearchTransport, fn: () => Promise<T>): Promise<T> {
  return transport.withSession ? await transport.withSession(fn) : await fn();
}

function isFatalDossierError(err: unknown): boolean {
  return err instanceof FamilySearchError && FATAL_DOSSIER_ERROR_CODES.has(err.errorCode);
}

function resolvePidTargets(parsed: ParsedCommandArgs, maxTargets: number): readonly [string, ...string[]] {
  const flagPids = getStringListOption(parsed, 'pid');
  for (const rawFlagPid of flagPids) {
    if (rawFlagPid.trim().length === 0) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Invalid '--pid' value '${rawFlagPid}'. Expected a FamilySearch PID (for example, KWC1-234) or Tree person URL.`,
        { exitCode: 2 }
      );
    }
  }

  const rawTargets = [...parsed.positionals, ...flagPids];
  const [firstRaw, ...restRaw] = rawTargets;
  if (firstRaw === undefined) {
    throw new CliValidationError(
      'Missing required FamilySearch PID (expected at least 1 positional <PID> or --pid <PID>, got 0).'
    );
  }
  if (rawTargets.length > maxTargets) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      maxTargets === 1
        ? `Too many FamilySearch PIDs (${rawTargets.length}). Pass a single positional <PID> or one '--pid <PID>'.`
        : `Too many PIDs (${rawTargets.length}). Maximum batch size is ${maxTargets}.`,
      { exitCode: 2 }
    );
  }

  return [validatePid(firstRaw), ...restRaw.map((raw) => validatePid(raw))];
}

export async function runDossierSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, DOSSIER_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch dossier <PID> | --pid <PID> [--generations 1-8] [--source-limit|--sources-limit N] [--memory-limit N] [--cdp-url URL|auto] [--mode auto|oauth|browser] [--json]',
          summary: 'Fetch person, sources, ancestry, and memories for a FamilySearch PID in one command.',
          options: DOSSIER_OPTIONS,
          notes: [
            'JSON output shape (--json):',
            '  { ok: true, pid, living, living_warning, privacy_warning, person: { ..., parents[], spouses[], children[] }, sources: { total, truncated, sources[] }, ancestry: { generations, ancestors[] }, memories: { total, truncated, memories[] }, source_memory_ids[], warnings[], transport } (sources and memories nest under sources.sources[] and memories.memories[], unlike search hits[] or catalog items[]).',
          ],
        })
      ),
    };
  }

  const [pid] = resolvePidTargets(parsed, 1);
  const generations = getNumberOption(parsed, 'generations') as number;
  const sourceLimit = getNumberOption(parsed, 'sourceLimit') as number;
  const memoryLimit = getNumberOption(parsed, 'memoryLimit') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');

  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  const warnings: FsDossierWarning[] = [];
  let firstNonFatalError: unknown;

  const fetchSection = async <T>(section: FsDossierSection, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err: unknown) {
      if (isFatalDossierError(err)) {
        throw err;
      }
      if (firstNonFatalError === undefined) {
        firstNonFatalError = err;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      warnings.push({
        section,
        error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
        message: redactFamilySearchSecrets(rawMessage),
      });
      return null;
    }
  };

  const { person, sources, ancestry, memories, effectivePid } = await withTransportSession(
    transport,
    async () => {
      const personRes: FsPersonResult | null = await fetchSection('person', () => transport.getPerson(pid));
      const resolvedPid = personRes?.pid && personRes.pid !== pid ? personRes.pid : pid;
      const sourcesRes: FsSourcesResult | null = await fetchSection('sources', () =>
        transport.getSources(resolvedPid, sourceLimit)
      );
      const ancestryRes: FsAncestryResult | null = await fetchSection('ancestry', () =>
        transport.getAncestry(resolvedPid, generations)
      );
      const memoriesRes: FsMemoriesResult | null = await fetchSection('memories', () =>
        transport.getMemories(resolvedPid, 'all', memoryLimit)
      );
      return {
        person: personRes,
        sources: sourcesRes,
        ancestry: ancestryRes,
        memories: memoriesRes,
        effectivePid: resolvedPid,
      };
    }
  );

  if (person === null && sources === null && ancestry === null && memories === null && firstNonFatalError) {
    throw firstNonFatalError;
  }

  if (sources?.truncated) {
    const suggestedLimit = Math.min(sources.total, 200);
    warnings.push({
      section: 'sources',
      error_code: 'TRUNCATED',
      message: `Sources list truncated at ${sources.sources.length} of ${sources.total} items; run 'kinloom familysearch sources ${effectivePid} --limit ${suggestedLimit}' to fetch all.`,
    });
  }
  if (memories?.truncated) {
    const suggestedLimit = Math.min(memories.total, 100);
    warnings.push({
      section: 'memories',
      error_code: 'TRUNCATED',
      message: `Memories list truncated at ${memories.memories.length} of ${memories.total} items; run 'kinloom familysearch memories ${effectivePid} --limit ${suggestedLimit}' to fetch all.`,
    });
  }

  const living = Boolean(person?.living || ancestry?.contains_living);
  const livingWarning = living ? FAMILYSEARCH_LIVING_WARNING : null;
  const privacyWarning = computeDossierPrivacyWarning({
    person,
    ancestry,
    currentYear: new Date(ctx.nowMs()).getUTCFullYear(),
  });

  const sourceMemoryIds = computeDossierSourceMemoryIds(sources, memories);
  const redirected = effectivePid !== pid;

  const result: FsDossierResult = {
    ok: true,
    pid: effectivePid,
    ...(redirected ? { requested_pid: pid, redirected_from: pid } : {}),
    living,
    living_warning: livingWarning,
    privacy_warning: privacyWarning,
    person,
    sources,
    ancestry,
    memories,
    source_memory_ids: sourceMemoryIds,
    warnings,
    transport: transport.mode,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const headerName = person
    ? `${person.name}${person.lifespan ? ` (${person.lifespan})` : ''}`
    : 'unavailable';
  const redirectNote = redirected ? ` (redirected from ${pid})` : '';
  const lines: string[] = [`Dossier for ${effectivePid}${redirectNote}: ${headerName}`];
  if (livingWarning) {
    lines.push(`WARNING: ${livingWarning}`);
  } else if (privacyWarning) {
    lines.push(`PRIVACY WARNING: ${privacyWarning}`);
  }
  if (person) {
    lines.push(
      `Person: living=${person.living ? 'yes' : 'no'}, parents=${person.parents.length}, spouses=${person.spouses.length}, children=${person.children.length}`
    );
  }
  if (sources) {
    lines.push(`Sources: ${sources.total} attached (showing ${sources.sources.length})`);
  }
  if (ancestry) {
    lines.push(`Ancestry: ${ancestry.generations} generations (${ancestry.ancestors.length} person(s))`);
  }
  if (memories) {
    lines.push(`Memories: ${memories.total} total (showing ${memories.memories.length})`);
  }
  if (sourceMemoryIds.length > 0) {
    lines.push(`Source-only memory IDs: ${sourceMemoryIds.join(', ')}`);
  }
  for (const warning of warnings) {
    lines.push(`Warning [${warning.section}]: ${warning.message}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatPersonLines(result: FsPersonResult): string[] {
  const lines: string[] = [
    `${result.name} [${result.pid}]${result.lifespan ? ` (${result.lifespan})` : ''}`,
    ...(result.redirected_from ? [`Redirected from: ${result.redirected_from}`] : []),
    `Living: ${result.living ? 'yes' : 'no'}`,
  ];
  if (result.living_warning) {
    lines.push(`WARNING: ${result.living_warning}`);
  }
  if (result.gender) lines.push(`Gender: ${result.gender}`);
  if (result.birth.date || result.birth.place) {
    lines.push(`Birth: ${[result.birth.date, result.birth.place].filter(Boolean).join(' | ')}`);
  }
  if (result.death.date || result.death.place) {
    lines.push(`Death: ${[result.death.date, result.death.place].filter(Boolean).join(' | ')}`);
  }
  const formatRelativeLine = (p: FsPersonResult['parents'][number]): string =>
    `${p.name ?? p.pid} [${p.pid}]${p.lifespan ? ` (${p.lifespan})` : ''}${p.living === true ? ' [LIVING]' : ''}`;
  const formatSpouseLine = (s: FsSpouseSummary): string => {
    const base = formatRelativeLine(s);
    const marriage = [s.marriage_date, s.marriage_place].filter(Boolean).join(' | ');
    return marriage ? `${base} [m. ${marriage}]` : base;
  };
  if (result.parents.length > 0) {
    lines.push(`Parents: ${result.parents.map(formatRelativeLine).join('; ')}`);
  }
  if (result.spouses.length > 0) {
    lines.push(`Spouses: ${result.spouses.map(formatSpouseLine).join('; ')}`);
  }
  if (result.children.length > 0) {
    lines.push(`Children: ${result.children.map(formatRelativeLine).join('; ')}`);
  }
  lines.push(`URL: ${result.url}`);
  return lines;
}

export async function runPersonSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, PERSON_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch person <PID> [PID2 ...] [--pid <PID> ...] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary: 'Read one FamilySearch Tree person profile and relatives, or a batch of up to 50 PIDs.',
          options: PERSON_OPTIONS,
          notes: [
            'JSON output shapes (--json):',
            '  Single PID (1 arg): top-level person fields: { ok: true, id, pid, name, gender, living, living_warning, lifespan, birth, death, facts, parents, spouses, children, url, transport }',
            '  Batch mode (2..50 args): each person nested under results[i].result: { ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const pids = resolvePidTargets(parsed, FAMILYSEARCH_MAX_BATCH_SIZE);
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (pids.length === 1) {
    const result = await transport.getPerson(pids[0]);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatPersonLines(result).join('\n')) };
  }

  const batchItems: FsPersonBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const pid of pids) {
      try {
        const result = await transport.getPerson(pid);
        batchItems.push({ target: pid, pid, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: pid,
          pid,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsPersonBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: pids.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Person batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatPersonLines(item.result));
    } else {
      lines.push('', `Person ${item.pid}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatSourcesLines(result: FsSourcesResult): string[] {
  const truncatedNote = result.truncated ? '; truncated, pass a higher --limit' : '';
  const lines: string[] = [
    `Sources for ${result.pid}: ${result.total} attached (showing ${result.sources.length}${truncatedNote})`,
  ];
  for (const src of result.sources) {
    lines.push(`- [${src.id}] ${src.title}`);
    if (src.citation) lines.push(`  Citation: ${src.citation}`);
    if (src.url) lines.push(`  URL: ${src.url}`);
    if (src.memory_id) lines.push(`  Memory ID: ${src.memory_id}`);
  }
  return lines;
}

export async function runSourcesSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, SOURCES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch sources <PID> [PID2 ...] [--pid <PID> ...] [--limit N] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'List attached source citations for one FamilySearch Tree PID or a batch of up to 50 PIDs.',
          options: SOURCES_OPTIONS,
          notes: [
            'JSON output shapes (--json):',
            '  Single PID (1 arg): { ok: true, pid, total, truncated, sources: [{ id, title, citation, url, ark, memory_id, notes, modified }], url, transport }',
            '  Batch mode (2..50 args): { ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const pids = resolvePidTargets(parsed, FAMILYSEARCH_MAX_BATCH_SIZE);
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const limit = getNumberOption(parsed, 'limit') as number;
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (pids.length === 1) {
    const result = await transport.getSources(pids[0], limit);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatSourcesLines(result).join('\n')) };
  }

  const batchItems: FsSourcesBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const pid of pids) {
      try {
        const result = await transport.getSources(pid, limit);
        batchItems.push({ target: pid, pid, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: pid,
          pid,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsSourcesBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: pids.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Sources batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatSourcesLines(item.result));
    } else {
      lines.push('', `Sources for ${item.pid}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runAncestrySubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, ANCESTRY_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch ancestry <PID> [--generations 1-8] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary: 'Read 1-8 generations of ancestors for a FamilySearch Tree person.',
          options: ANCESTRY_OPTIONS,
        })
      ),
    };
  }

  const pid = validatePid(parsed.positionals[0] as string);
  const generations = getNumberOption(parsed, 'generations') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });
  const result = await transport.getAncestry(pid, generations);

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines: string[] = [
    `Ancestry for ${result.pid} (${result.generations} generations, ${result.ancestors.length} person(s)):`,
  ];
  if (result.living_warning) {
    lines.push(`WARNING: ${result.living_warning}`);
  }
  for (const anc of result.ancestors) {
    const livingTag = anc.living ? ' [LIVING]' : '';
    lines.push(`- G${anc.generation} #${anc.ascendancy_number} [${anc.pid}] ${anc.name}${livingTag}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatMemoriesLines(result: FsMemoriesResult): string[] {
  const truncatedNote = result.truncated ? ', truncated' : '';
  const lines: string[] = [
    `Memories for ${result.pid} (filter=${result.filter_type}, total=${result.total}, showing=${result.memories.length}${truncatedNote}):`,
  ];
  for (const mem of result.memories) {
    lines.push(`- [${mem.id}] (${mem.media_type}) ${mem.title}`);
    if (mem.artifact_url) lines.push(`  Artifact: ${mem.artifact_url}`);
  }
  return lines;
}

export async function runMemoriesSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, MEMORIES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch memories <PID> [PID2 ...] [--pid <PID> ...] [--type photo|document|story|audio|all] [--limit N] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'List attached memories (photos, documents, stories, audio) for one PID or a batch of up to 50 PIDs.',
          options: MEMORIES_OPTIONS,
          notes: [
            'JSON output shapes (--json):',
            '  Single PID (1 arg): { ok: true, pid, filter_type, total, truncated, memories, url, transport }',
            '  Batch mode (2..50 args): { ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const pids = resolvePidTargets(parsed, FAMILYSEARCH_MAX_BATCH_SIZE);
  const filterType = getStringOption(parsed, 'type') as FamilySearchMemoryFilter;
  const limit = getNumberOption(parsed, 'limit') as number;
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (pids.length === 1) {
    const result = await transport.getMemories(pids[0], filterType, limit);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatMemoriesLines(result).join('\n')) };
  }

  const batchItems: FsMemoriesBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const pid of pids) {
      try {
        const result = await transport.getMemories(pid, filterType, limit);
        batchItems.push({ target: pid, pid, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: pid,
          pid,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsMemoriesBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: pids.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Memories batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatMemoriesLines(item.result));
    } else {
      lines.push('', `Memories for ${item.pid}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

interface ResolvedDownloadRequestTarget {
  readonly rawTarget: string;
  readonly target: string;
  readonly parsed: ParsedMemoryDownloadTarget;
}

type DownloadDestination =
  | { readonly kind: 'file'; readonly outputPath: string }
  | { readonly kind: 'dir'; readonly outDirPath: string };

function resolveDownloadRequestTargets(parsed: ParsedCommandArgs): {
  readonly targets: readonly ResolvedDownloadRequestTarget[];
  readonly offset: number | undefined;
} {
  const arkRaw = getStringOption(parsed, 'ark');
  const arkFlag = arkRaw?.trim() || undefined;
  const dgsRaw = getStringOption(parsed, 'dgs');
  const dgsFlag = dgsRaw?.trim() || undefined;
  const memoryRaw = getStringOption(parsed, 'memory');
  const memoryFlag = memoryRaw?.trim() || undefined;
  const positionalFirst = parsed.positionals[0]?.trim() || undefined;
  const hasPositionals = parsed.positionals.length > 0;

  if (arkRaw !== undefined && dgsRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with '--dgs' ('${dgsRaw}'). Pass either '--ark <ARK_OR_URL>' or '--dgs <DGS> --image <N>'.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && memoryRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with '--memory' ('${memoryRaw}'). Pass either '--ark <ARK_OR_URL>' or '--memory <ID_OR_URL>'.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && hasPositionals) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with positional download target '${positionalFirst ?? ''}'. Pass either '--ark <ARK_OR_URL>' or positional targets.`,
      { exitCode: 2 }
    );
  }
  if (memoryRaw !== undefined && dgsRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--memory' ('${memoryRaw}') with '--dgs' ('${dgsRaw}'). Pass either '--memory <ID_OR_URL>' or '--dgs <DGS> --image <N>'.`,
      { exitCode: 2 }
    );
  }
  if (memoryRaw !== undefined && hasPositionals) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--memory' ('${memoryRaw}') with positional download target '${positionalFirst ?? ''}'. Pass either '--memory <ID_OR_URL>' or positional targets.`,
      { exitCode: 2 }
    );
  }
  if (dgsRaw !== undefined && hasPositionals) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--dgs' ('${dgsRaw}') with positional download target '${positionalFirst ?? ''}'. Pass either '--dgs <DGS> --image <N>' or positional targets.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && !arkFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--ark' value '${arkRaw}'. Expected a FamilySearch ARK (for example, ark:/61903/3:1:... or 3:1:...) or ARK URL.`,
      { exitCode: 2 }
    );
  }
  if (memoryRaw !== undefined && !memoryFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--memory' value '${memoryRaw}'. Expected a FamilySearch memory ID (for example, 12345678), memory:<ID>, memory ARK (ark:/61903/3:2:*), or memory URL.`,
      { exitCode: 2 }
    );
  }
  if (dgsRaw !== undefined && !dgsFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--dgs' value '${dgsRaw}'. Expected a DGS film number (for example, 009999999 or 005165796_002_M9SC-D2K).`,
      { exitCode: 2 }
    );
  }

  const image = getNumberOption(parsed, 'image');
  const imagesRaw = getStringOption(parsed, 'images');
  const offset = getNumberOption(parsed, 'offset');

  if (image !== undefined && imagesRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--image' with '--images'. Pass '--image <N>' for a single frame or '--images <SPEC>' (for example, 10,12,15-18) for multiple frames.`,
      { exitCode: 2 }
    );
  }

  let targets: readonly ResolvedDownloadRequestTarget[];

  if (imagesRaw !== undefined) {
    if (arkFlag !== undefined || memoryFlag !== undefined || parsed.positionals.length > 1) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--images' is only supported for a single bare DGS target (for example, '--dgs 009999999 --images 10,12,15-18' or 'dgs:009999999 --images 10..15').`,
        { exitCode: 2 }
      );
    }
    const baseDgsTarget =
      dgsFlag !== undefined ? (/^dgs:/i.test(dgsFlag) ? dgsFlag : `dgs:${dgsFlag}`) : positionalFirst;
    if (!baseDgsTarget) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--images' requires a bare DGS target (for example, '--dgs 009999999 --images 10,12,15-18').`,
        { exitCode: 2 }
      );
    }
    const expanded = resolveDownloadTargetsWithImages(
      baseDgsTarget,
      imagesRaw,
      FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE
    );
    targets = expanded.map((item) => ({
      rawTarget: item.target,
      target: item.target,
      parsed: item.parsed,
    }));
  } else if (parsed.positionals.length > 1) {
    if (image !== undefined) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--image' is only supported for a single bare DGS target (for example, 'dgs:009999999 --image 5').`,
        { exitCode: 2 }
      );
    }
    if (parsed.positionals.length > FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Too many download targets (${parsed.positionals.length}). Maximum download batch size is ${FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE}.`,
        { exitCode: 2 }
      );
    }
    targets = parsed.positionals.map((raw) => {
      const trimmed = raw.trim();
      return {
        rawTarget: trimmed,
        target: trimmed,
        parsed: parseMemoryDownloadTarget(raw),
      };
    });
  } else {
    const rawTarget =
      arkFlag !== undefined
        ? arkFlag
        : memoryFlag !== undefined
          ? memoryFlag
          : dgsFlag !== undefined
            ? /^dgs:/i.test(dgsFlag)
              ? dgsFlag
              : `dgs:${dgsFlag}`
            : positionalFirst;
    if (!rawTarget) {
      throw new CliValidationError(
        'Missing required memory ID, ARK, URL, --ark <ARK_OR_URL>, --memory <ID_OR_URL>, or --dgs <DGS> target (expected at least 1 target, got 0).'
      );
    }
    const resolved = resolveDownloadTargetWithImage(rawTarget, image);
    if (
      arkFlag !== undefined &&
      resolved.parsed.kind !== 'record_image_ark' &&
      resolved.parsed.kind !== 'memory_ark' &&
      resolved.parsed.kind !== 'artifact_url'
    ) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--ark' expects a FamilySearch ARK (for example, ark:/61903/3:1:..., bare 3:1:..., ark:/61903/3:2:...) or FamilySearch URL, not '${arkFlag}'. Pass memory IDs with '--memory' or DGS locators with '--dgs'.`,
        { exitCode: 2 }
      );
    }
    if (
      memoryFlag !== undefined &&
      resolved.parsed.kind !== 'memory_id' &&
      resolved.parsed.kind !== 'memory_ark' &&
      resolved.parsed.kind !== 'artifact_url'
    ) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--memory' expects a memory ID, memory ARK (ark:/61903/3:2:*), or memory URL, not '${memoryFlag}'. Pass record image ARKs, DAS APIDs, or DGS locators positionally or with '--dgs'.`,
        { exitCode: 2 }
      );
    }
    targets = [{ rawTarget, target: resolved.target, parsed: resolved.parsed }];
  }

  if (offset !== undefined && offset !== 0) {
    if (targets.length > 1) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--offset' is only supported for a single historical record image ARK (ark:/61903/3:1:*).`,
        { exitCode: 2 }
      );
    }
    if (targets[0]?.parsed.kind !== 'record_image_ark') {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--offset' is only supported for historical record image ARKs (ark:/61903/3:1:*).`,
        { exitCode: 2 }
      );
    }
  }

  return { targets, offset };
}

function resolveDownloadDestination(
  parsed: ParsedCommandArgs,
  targetCount: number,
  ctx: RecordCommandContext
): DownloadDestination {
  const outFlag = getStringOption(parsed, 'out');
  const outputAlias = getStringOption(parsed, 'output');
  if (outFlag !== undefined && outputAlias !== undefined && outFlag !== outputAlias) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Conflicting output paths: '--out' ('${outFlag}') and '--output' ('${outputAlias}') must match when both are provided.`,
      { exitCode: 2 }
    );
  }
  const outRaw = outFlag ?? outputAlias;
  const outDirRaw = getStringOption(parsed, 'outDir');

  if (outRaw !== undefined && outDirRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--out' with '--out-dir'. Pass '--out <PATH>' for a single file or '--out-dir <DIR>' for a directory destination.`,
      { exitCode: 2 }
    );
  }
  if (outDirRaw !== undefined && outDirRaw.trim().length === 0) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--out-dir' value '${outDirRaw}'. Directory path cannot be empty.`,
      { exitCode: 2 }
    );
  }

  if (targetCount > 1) {
    if (outRaw !== undefined) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--out' cannot be used with multiple download targets (${targetCount}). Pass '--out-dir <DIR>' instead.`,
        { exitCode: 2 }
      );
    }
    if (outDirRaw === undefined) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Missing required option '--out-dir <DIR>' for multi-target download (${targetCount} targets).`,
        { exitCode: 2 }
      );
    }
  } else if (outRaw === undefined && outDirRaw === undefined) {
    throw new CliValidationError("Missing required option '--out' (or '--out-dir').");
  }

  if (outDirRaw !== undefined) {
    const outDirPath = resolveUserPathFromContext(outDirRaw.trim(), ctx);
    const existingStat = fs.statSync(outDirPath, { throwIfNoEntry: false });
    if (existingStat && !existingStat.isDirectory()) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Output directory '${outDirPath}' already exists and is not a directory.`,
        { exitCode: 2 }
      );
    }
    return { kind: 'dir', outDirPath };
  }

  return { kind: 'file', outputPath: resolveUserPathFromContext(outRaw as string, ctx) };
}

async function downloadAndWriteTarget(options: {
  readonly transport: FamilySearchTransport;
  readonly entry: ResolvedDownloadRequestTarget;
  readonly destination: DownloadDestination;
  readonly offset?: number | undefined;
  readonly usedNames?: Set<string> | undefined;
}): Promise<FsDownloadResult> {
  const { transport, entry, destination, offset, usedNames } = options;
  const fallbackFrameIdentity =
    entry.parsed.kind === 'das_frame_locator'
      ? {
          dgs_number: entry.parsed.dgsNumber,
          image_number: extractDasFrameIdentityFromName(entry.parsed.frameName).image_number,
        }
      : undefined;

  const downloaded = await transport.downloadMemory(
    entry.target,
    offset !== undefined ? { offset } : undefined
  );
  if (downloaded.bytes.length === 0) {
    throw new FamilySearchError('IMAGE_UNAVAILABLE', `Download returned 0 bytes for '${entry.rawTarget}'.`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }

  const resolvedIdentity = resolveDownloadFrameIdentity(downloaded, fallbackFrameIdentity);
  const outputPath =
    destination.kind === 'file'
      ? destination.outputPath
      : path.join(
          destination.outDirPath,
          buildDownloadOutputFilename({
            parsedTarget: entry.parsed,
            resolvedIdentity,
            ark: downloaded.ark,
            contentType: downloaded.contentType,
            urlHash:
              entry.parsed.kind === 'artifact_url' ? sha256Hex(entry.parsed.url).slice(0, 12) : undefined,
            usedNames,
          })
        );

  atomicWriteFileSync(outputPath, downloaded.bytes);
  const writtenStat = fs.statSync(outputPath, { throwIfNoEntry: false });
  if (!writtenStat?.isFile() || writtenStat.size !== downloaded.bytes.length) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Download did not materialize expected file at '${outputPath}'.`,
      { exitCode: 1, requiresInteractiveHuman: false }
    );
  }

  const extensionCheck = checkDownloadExtensionMismatch(downloaded.contentType, outputPath);
  const actualExt = path.extname(outputPath).toLowerCase();
  const extensionWarning =
    extensionCheck.extension_mismatch && extensionCheck.suggested_extension
      ? actualExt
        ? `content type '${downloaded.contentType}' does not match output extension '${actualExt}' (suggested extension: ${extensionCheck.suggested_extension}).`
        : `output path '${outputPath}' has no file extension for content type '${downloaded.contentType}' (suggested extension: ${extensionCheck.suggested_extension}; rename to '${outputPath}${extensionCheck.suggested_extension}' if needed).`
      : undefined;
  const webOrigin = FAMILYSEARCH_ENDPOINTS[transport.env].webOrigin;
  const viewerUrl = downloaded.ark
    ? `${webOrigin}/${downloaded.ark}`
    : resolvedIdentity.dgs_number && resolvedIdentity.image_number !== null
      ? buildFilmFrameViewerUrl(transport.env, resolvedIdentity.dgs_number, resolvedIdentity.image_number)
      : resolvedIdentity.dgs_number
        ? buildFilmViewerUrl(transport.env, resolvedIdentity.dgs_number)
        : null;

  return {
    ok: true,
    source_url: downloaded.sourceUrl,
    path: outputPath,
    output_path: outputPath,
    bytes: downloaded.bytes.length,
    sha256: sha256Hex(downloaded.bytes),
    content_type: downloaded.contentType,
    extension_mismatch: extensionCheck.extension_mismatch,
    suggested_extension: extensionCheck.suggested_extension,
    ...(extensionWarning ? { warning: extensionWarning } : {}),
    ark: downloaded.ark,
    dgs_number: resolvedIdentity.dgs_number,
    image_number: resolvedIdentity.image_number,
    viewer_url: viewerUrl,
    transport: transport.mode,
  };
}

export async function runDownloadSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, DOWNLOAD_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch download [<TARGET...> | --ark <ARK_OR_URL> | --memory <ID_OR_URL> | --dgs <DGS>] (--out <PATH> | --out-dir <DIR>) [--image N | --images SPEC] [--offset N] [--concurrency 1-4] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'Download one or up to 25 memory artifacts, viewable historical record scans (ark:/61903/3:1:*), or DAS film frames from allowlisted FamilySearch hosts atomically.',
          options: DOWNLOAD_OPTIONS,
          notes: [
            'Supported targets:',
            '  Memory IDs (e.g. 123456789, memory:123456789, or --memory 123456789), /memories/memory/<ID> or /platform/memories/memories/<ID> URLs (positional or via --memory <URL>), memory ARKs (ark:/61903/3:2:*, bare 3:2:*, or --ark <ARK_OR_URL>), and allowlisted artifact URLs.',
            '  Viewable historical record image ARKs (ark:/61903/3:1:*, bare 3:1:*, https://www.familysearch.org/ark:/61903/3:1:*, or --ark <ARK_OR_URL>), verified against FamilySearch accessControl rights; partner-restricted or non-downloadable scans fail cleanly with IMAGE_RESTRICTED or IMAGE_UNAVAILABLE.',
            '  DAS film frame locators (dgs:<DGS>.<FRAME>, dgs:<DGS>:<FRAME>, bare dgs:<DGS> --image <N>, --dgs <DGS> --image <N>, or --dgs <DGS> --images <SPEC>, e.g. --dgs 009999999 --images 10,12,15-18 --out-dir ./frames or --dgs 009999999 --images 10..15 --out-dir ./frames) or DAS APIDs (TH-...) returned by `kinloom familysearch film`.',
            '  Pass --offset <±N> (for example, --offset 1 for a facing ledger page or --offset -1 for the preceding page) with a single 3:1 image ARK to resolve and download an adjacent frame on the same film.',
            'Batch downloads (2..25 targets):',
            '  Supply multiple positional targets or `--dgs <DGS> --images <SPEC>` with `--out-dir <DIR>` (created recursively if needed). Writes deterministic, collision-free filenames (`dgs-<DGS>-img-<NNNN>.<ext>`, `ark-<id>.<ext>`, `memory-<id>.<ext>`), shares one transport session with bounded concurrency (`--concurrency 1-4`, default 2), and aborts immediately on SESSION_EXPIRED, ANTI_BOT_CHALLENGE, or BROWSER_UNAVAILABLE.',
            'JSON output shapes (--json):',
            '  Single target (1 target, --out or --out-dir): includes resolved path (and output_path), bytes, sha256, content_type, source_url, ark, dgs_number, image_number, viewer_url, extension_mismatch, suggested_extension, warning?, and transport. Note: the DGS field is named dgs_number (not dgs) and the 1-indexed frame field is image_number; for raw DGS/APID downloads, ark is null when FamilySearch /das/v2/ frame metadata omits a 3:1:* ARK.',
            '  Batch mode (2..25 targets, --out-dir): { ok, batch: true, out_dir, requested, succeeded, failed, results: [{ target, ok: true, result } | { target, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const { targets, offset } = resolveDownloadRequestTargets(parsed);
  const destination = resolveDownloadDestination(parsed, targets.length, ctx);
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const concurrency = getNumberOption(parsed, 'concurrency') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (targets.length === 1) {
    const singleEntry = targets[0] as ResolvedDownloadRequestTarget;
    if (destination.kind === 'dir') {
      fs.mkdirSync(destination.outDirPath, { recursive: true });
    }
    const result = await downloadAndWriteTarget({
      transport,
      entry: singleEntry,
      destination,
      offset,
    });

    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    const dgsLine = result.dgs_number
      ? `\nDGS: ${result.dgs_number}${result.image_number !== null ? ` (image #${result.image_number})` : ''}`
      : '';
    const mismatchLine = result.warning ? `\nWarning: ${result.warning}` : '';
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `Downloaded ${result.bytes} bytes (${result.content_type}) to ${result.output_path}\nSHA-256: ${result.sha256}${dgsLine}${mismatchLine}`
      ),
    };
  }

  const dirDestination = destination as Extract<DownloadDestination, { readonly kind: 'dir' }>;
  const batchItems: (FsDownloadBatchItem | undefined)[] = new Array(targets.length);
  const usedNames = new Set<string>();
  const workerCount = continueOnError ? Math.min(concurrency, targets.length) : 1;
  let nextIndex = 0;
  let fatalError: unknown;

  await withTransportSession(transport, async () => {
    fs.mkdirSync(dirDestination.outDirPath, { recursive: true });
    const runWorker = async (): Promise<void> => {
      while (fatalError === undefined) {
        const currentIndex = nextIndex;
        if (currentIndex >= targets.length) {
          return;
        }
        nextIndex += 1;
        const entry = targets[currentIndex] as ResolvedDownloadRequestTarget;
        try {
          const result = await downloadAndWriteTarget({
            transport,
            entry,
            destination: dirDestination,
            usedNames,
          });
          batchItems[currentIndex] = { target: entry.target, ok: true, result };
        } catch (err: unknown) {
          if (!continueOnError || isFatalDownloadBatchError(err)) {
            if (fatalError === undefined) {
              fatalError = err;
            }
            return;
          }
          const rawMessage = err instanceof Error ? err.message : String(err);
          batchItems[currentIndex] = {
            target: entry.target,
            ok: false,
            error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
            message: redactFamilySearchSecrets(rawMessage),
          };
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  });

  if (fatalError !== undefined) {
    throw fatalError;
  }

  const finalResults = batchItems.filter((item): item is FsDownloadBatchItem => item !== undefined);
  const succeeded = finalResults.filter((item) => item.ok).length;
  const failed = finalResults.length - succeeded;
  const batchResult: FsDownloadBatchResult = {
    ok: succeeded > 0,
    batch: true,
    out_dir: dirDestination.outDirPath,
    requested: targets.length,
    succeeded,
    failed,
    results: finalResults,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Download batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed) -> ${dirDestination.outDirPath}`,
  ];
  for (const item of finalResults) {
    if (item.ok) {
      lines.push(
        `- ${item.target}: ${item.result.bytes} bytes (${item.result.content_type}) -> ${item.result.output_path}`
      );
    } else {
      lines.push(`- ${item.target}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatFilmLines(result: FsFilmResult): string[] {
  const truncatedNote = result.truncated ? ', truncated' : '';
  const filmHeading = result.dgs_number
    ? `DGS Film ${result.dgs_number}`
    : `DAS Film ${result.film_apid ?? '(unknown)'}`;
  const lines: string[] = [
    `${filmHeading} (${result.total_images} images, start=${result.start}, showing=${result.returned}${truncatedNote})`,
  ];
  if (result.current_image_number !== null) {
    const arkNote = result.current_image_ark ? ` [${result.current_image_ark}]` : '';
    lines.push(`Current image: #${result.current_image_number}${arkNote}`);
  }
  if (result.prev_frame || result.prev_image_ark) {
    const prevTarget = result.prev_image_ark ?? result.prev_frame?.locator ?? '';
    const prevNum = result.prev_frame ? `#${result.prev_frame.image_number} ` : '';
    lines.push(`Prev: ${prevNum}${prevTarget}`.trim());
  }
  if (result.next_frame || result.next_image_ark) {
    const nextTarget = result.next_image_ark ?? result.next_frame?.locator ?? '';
    const nextNum = result.next_frame ? `#${result.next_frame.image_number} ` : '';
    lines.push(`Next: ${nextNum}${nextTarget}`.trim());
  }
  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  for (const frame of result.frames) {
    const arkSuffix = frame.ark ? ` | ${frame.ark}` : '';
    const restrictedSuffix = frame.restricted === true ? ' | [restricted]' : '';
    lines.push(
      `- #${frame.image_number} ${frame.name} | ${frame.locator} | ${frame.apid}${arkSuffix}${restrictedSuffix}`
    );
  }
  lines.push(`URL: ${result.url}`);
  return lines;
}

export async function runFilmSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, FILM_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch film [<DGS_OR_3_1_ARK_OR_TH_APID> | --dgs <DGS> | --ark <ARK_OR_URL>] [--start N] [--limit N] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'List digitized frames on a FamilySearch DGS film, resolve a DAS APID (TH-... or rmsId=TH-... URL), or inspect adjacent prev/next frames around a 3:1 image ARK.',
          options: FILM_OPTIONS,
          notes: [
            'Supported targets:',
            '  DGS film numbers (for example, 007621645, dgs:007621645, --dgs 007621645, compound waypoint-qualified 005165796_002_M9SC-D2K or --dgs 005165796_002_M9SC-D2K, or /en/records/images/search-results?imageGroupNumbers=007621645).',
            '  Digitized record image ARKs (ark:/61903/3:1:..., bare 3:1:..., full URL, or --ark <ARK_OR_URL>), resolving the parent DGS film plus prev_image_ark/next_image_ark (when exposed by FamilySearch) and prev_frame/next_frame locators.',
            '  DAS APIDs (TH-... or /records/images/image-details?rmsId=TH-... URLs), resolving the DAS film container or parent DGS film directly via /das/v2/.',
            '  Pass returned frame locators (dgs:<DGS>.<FRAME> or dgs:<DGS>:<FRAME>) or APIDs (TH-...) to `kinloom familysearch download`.',
            'Failure classification (--json error_code and actionable hint):',
            '  IMAGE_RESTRICTED: HTTP 403, DAS permission restriction (ThemisPrmAffiliate/ThemisPrmFhlc/ThemisPrmNoAccess), or accessControl restriction (FamilySearch Center, affiliate library, or partner authorization required).',
            '  NOT_FOUND: HTTP 404/410 (DGS film or image not found or not digitized online) or --start past total_images.',
            '  IMAGE_UNAVAILABLE: empty DAS manifest, 0 digitized frames, or non-standard DAS error payload.',
            'Frame-level restriction notice:',
            '  When a film resolves with readable frames (or explicit unrestricted permission or access-control metadata such as ThemisPrmAnyone, authorized=true, or restricted=false) and zero restriction signals, film sets restricted: false on the film result (individual frame restricted flags remain null when frame metadata omits explicit authorization). When the film or frames carry restricted accessControl, authorized=false, restricted=true, permission restrictions, or rights flags, film sets restricted: true and populates warnings[] because raw DGS frame downloads may still fail with IMAGE_RESTRICTED (HTTP 403). When only image templates or stream links exist without explicit authorization metadata and no frames are returned, restricted remains null.',
            '  Catalog available_online: true or digital_film_rights "UNREST" indicates online digitization in FamilySearch Catalog and can still require FamilySearch Center, affiliate library, or partner authorization on raw DAS frames.',
            'JSON output shape (--json):',
            '  { ok: true, dgs_number, film_apid, total_images, start, limit, returned, truncated, restricted, warnings, current_image_number, current_image_ark, prev_image_ark, next_image_ark, prev_frame, next_frame, waypoint_image_index, waypoint_image_count, frames: [{ image_number, name, apid, locator, ark, viewer_url, restricted }], url, transport }',
            '  Note: the DGS field is named dgs_number (not dgs). When queried with <DGS> or --dgs <DGS>, dgs_number is always populated with the normalized 9-digit DGS number.',
          ],
        })
      ),
    };
  }

  const arkRaw = getStringOption(parsed, 'ark');
  const arkFlag = arkRaw?.trim() || undefined;
  const dgsRaw = getStringOption(parsed, 'dgs');
  const dgsFlag = dgsRaw?.trim() || undefined;
  const positionalTarget = parsed.positionals[0]?.trim() || undefined;
  if (arkRaw !== undefined && dgsRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with '--dgs' ('${dgsRaw}'). Pass either '--ark <ARK_OR_URL>' or '--dgs <DGS>'.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && positionalTarget !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with positional film target '${positionalTarget}'. Pass either '--ark <ARK_OR_URL>' or a single positional target.`,
      { exitCode: 2 }
    );
  }
  if (dgsRaw !== undefined && positionalTarget !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--dgs' ('${dgsRaw}') with positional film target '${positionalTarget}'. Pass either '--dgs <DGS>' or a single positional target.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && !arkFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--ark' value '${arkRaw}'. Expected a digitized record image ARK (for example, ark:/61903/3:1:... or 3:1:...) or a FamilySearch 3:1 image ARK URL.`,
      { exitCode: 2 }
    );
  }
  if (dgsRaw !== undefined && !dgsFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--dgs' value '${dgsRaw}'. Expected a DGS film number (for example, 007621645 or 005165796_002_M9SC-D2K).`,
      { exitCode: 2 }
    );
  }
  const rawTarget =
    arkFlag !== undefined
      ? arkFlag
      : dgsFlag !== undefined
        ? /^dgs:/i.test(dgsFlag)
          ? dgsFlag
          : `dgs:${dgsFlag}`
        : positionalTarget;
  if (!rawTarget) {
    throw new CliValidationError(
      'Missing required DGS film number, 3:1 image ARK, DAS APID (TH-...), --dgs <DGS>, or --ark <ARK_OR_URL> target (expected 1 target, got 0).'
    );
  }
  const parsedTarget = parseFilmTarget(rawTarget);
  if (arkFlag !== undefined && parsedTarget.kind !== 'image_ark') {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Option '--ark' expects a digitized record image ARK (for example, ark:/61903/3:1:..., bare 3:1:..., or a FamilySearch 3:1 image ARK URL), not '${arkFlag}'. Pass DGS numbers with '--dgs' or DAS APIDs positionally.`,
      { exitCode: 2 }
    );
  }
  const start = getNumberOption(parsed, 'start');
  const limit = getNumberOption(parsed, 'limit') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  const result = await transport.getFilm(rawTarget, { start, limit });
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatFilmLines(result).join('\n')) };
}

export async function runSearchSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch search [--scope records|tree] [--name NAME] [--given|--given-name NAME] [--surname NAME] [--place|--event-place PLACE] [--event-type|--record-type TYPE] [--event-year YYYY[-YYYY]] [--residence-place PLACE] [--birth-place PLACE] [--birth-year YYYY[-YYYY]] [--death-place PLACE] [--death-year YYYY[-YYYY]] [--father-given|--father-given-name NAME] [--father-surname NAME] [--mother-given|--mother-given-name NAME] [--mother-surname NAME] [--spouse-given|--spouse-given-name NAME] [--spouse-surname NAME] [--exact] [--exact-surname] [--exact-year] [--exact-place] [--exact-relatives] [--collection ID] [--film-number FILM] [--dgs DGS] [--country COUNTRY] [--query TEXT] [--limit N] [--offset N] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary: 'Search FamilySearch historical records or Tree profiles.',
          options: SEARCH_OPTIONS,
          notes: [
            'Records scope (--scope records) filter behavior:',
            '  --exact sets .exact=on on active filters and m.queryRequireDefault=on so given-name, surname, date, place, and relationship filters act as strict required matches. Because q.givenName.exact=on drops middle names and initials, use --exact-surname, --exact-year, --exact-place, and/or --exact-relatives instead to enforce exact surname, date, place, or parent/spouse matching while keeping middle-name variations.',
            '  --exact-place requires matching the exact indexed locality string in FamilySearch (for example, "Springfield Township" vs "Springfield" can return 0 hits under --exact-place); omit --exact-place when township or county wording varies.',
            '  --given (--given-name) without --exact can match single-letter middle initials in noisy collections; combine with --exact-relatives or filter returned hits client-side when needed.',
            '  --event-type (--record-type) filters --scope records by f.recordType (Birth, Marriage, Death, Census, Migration, Military, Probate, or Other; also accepts numeric codes 0-7 and aliases like Immigration, MilitaryDraftRegistration, MilitaryService, Burial, Christening, or Obituary).',
            '  --event-year sends q.anyDate.from/to (or q.residenceLikeDate for --event-type Census, q.marriageLikeDate for Marriage, q.otherLikeDate for Migration and Military, q.birthLikeDate for Birth when --birth-year is unset, and q.deathLikeDate for Death when --death-year is unset) with .require=on on records search; --birth-year and --death-year likewise send q.birthLikeDate.require=on and q.deathLikeDate.require=on on records search. Because FamilySearch evaluates q.anyDate.require=on with a fuzzy multi-year window across all person dates when --event-type and --exact-year are omitted, add --exact-year (or --exact) for strict exact-year filtering.',
            '  --place (--event-place) sends q.anyPlace (or q.residenceLikePlace for --event-type Census when --residence-place is unset, q.marriageLikePlace for Marriage, q.birthLikePlace for Birth when --birth-place is unset, and q.deathLikePlace for Death when --death-place is unset) with .require=on on records search; add --exact or --exact-place for .exact=on.',
            '  --father-given (--father-given-name), --father-surname, --mother-given (--mother-given-name), --mother-surname, --spouse-given (--spouse-given-name), and --spouse-surname map to q.fatherGivenName, q.fatherSurname, q.motherGivenName, q.motherSurname, q.spouseGivenName, and q.spouseSurname.',
            '  --collection (f.collectionId in web_url, q.collectionId on API) and --country (f.recordCountry) hard-filter the corpus; inspect hit.collection_title to verify the matched collection. Partner-restricted collections may limit search hits even when direct record <ARK> lookup succeeds.',
            '  Some collections (for example, 1675357) omit 3:1 DigitalArtifact image_ark values from hr/v2/personas search hits; run `record <1:1:ARK>` to inspect the full record image_ark and film metadata.',
            '  --film-number and --dgs both map to q.filmNumber with q.filmNumber.require=on on records search (hr/v2/personas accepts both legacy FHL microfilm numbers and 9-digit DGS numbers on q.filmNumber and rejects q.digitalFilmNumber). --dgs normalizes 1-to-9-digit values with leading zeros. When combined with relative name filters (--father-*, --mother-*, --spouse-*) without --exact-relatives, FamilySearch ranks rather than hard-filters relative names on the reel and warnings[] emits a reminder.',
            '  Free-text --query is not supported alongside structured name fields on --scope records.',
            'JSON output shape (--json):',
            '  Returns hits[] (unlike catalog, which returns items[]): { ok: true, scope, query_summary, total, returned, hits: [{ id, pid, living, title, citation, score, confidence, name, lifespan, parents, spouses, birth, death, birth_date, birth_place, death_date, death_place, event_type, event_date, event_place, collection_id, collection_title, ark, image_ark, url, snippet }], warnings, hint?, web_url, transport }',
          ],
        })
      ),
    };
  }

  for (const positional of parsed.positionals) {
    const trimmed = positional.trim();
    if (trimmed.startsWith('--') && trimmed.length > 2) {
      const eqIdx = trimmed.indexOf('=');
      const flagHead = eqIdx === -1 ? trimmed : trimmed.slice(0, eqIdx);
      throw buildUnknownOptionError(flagHead, SEARCH_SPEC.options);
    }
  }
  const positionalText = parsed.positionals
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ');
  const queryOpt = getStringOption(parsed, 'query')?.trim();
  const query = [queryOpt, positionalText].filter(Boolean).join(' ').trim() || undefined;
  const params: FsSearchParams = {
    scope: getStringOption(parsed, 'scope') as FamilySearchSearchScope,
    name: getStringOption(parsed, 'name')?.trim() || undefined,
    given: getStringOption(parsed, 'given')?.trim() || undefined,
    surname: getStringOption(parsed, 'surname')?.trim() || undefined,
    place: getStringOption(parsed, 'place')?.trim() || undefined,
    eventType: normalizeSearchEventType(getStringOption(parsed, 'eventType')),
    eventYear: parseOptionalYear(getStringOption(parsed, 'eventYear'), '--event-year'),
    residencePlace: getStringOption(parsed, 'residencePlace')?.trim() || undefined,
    birthPlace: getStringOption(parsed, 'birthPlace')?.trim() || undefined,
    birthYear: parseOptionalYear(getStringOption(parsed, 'birthYear'), '--birth-year'),
    deathPlace: getStringOption(parsed, 'deathPlace')?.trim() || undefined,
    deathYear: parseOptionalYear(getStringOption(parsed, 'deathYear'), '--death-year'),
    fatherGiven: getStringOption(parsed, 'fatherGiven')?.trim() || undefined,
    fatherSurname: getStringOption(parsed, 'fatherSurname')?.trim() || undefined,
    motherGiven: getStringOption(parsed, 'motherGiven')?.trim() || undefined,
    motherSurname: getStringOption(parsed, 'motherSurname')?.trim() || undefined,
    spouseGiven: getStringOption(parsed, 'spouseGiven')?.trim() || undefined,
    spouseSurname: getStringOption(parsed, 'spouseSurname')?.trim() || undefined,
    exact: getBooleanOption(parsed, 'exact') || undefined,
    exactSurname: getBooleanOption(parsed, 'exactSurname') || undefined,
    exactYear: getBooleanOption(parsed, 'exactYear') || undefined,
    exactPlace: getBooleanOption(parsed, 'exactPlace') || undefined,
    exactRelatives: getBooleanOption(parsed, 'exactRelatives') || undefined,
    collection: validateCollectionId(getStringOption(parsed, 'collection')),
    filmNumber: getStringOption(parsed, 'filmNumber')?.trim() || undefined,
    dgs: normalizeSearchDgs(getStringOption(parsed, 'dgs')),
    country: getStringOption(parsed, 'country')?.trim() || undefined,
    query,
    offset: getNumberOption(parsed, 'offset'),
    limit: getNumberOption(parsed, 'limit') as number,
  };

  if (
    !params.name &&
    !params.given &&
    !params.surname &&
    !params.place &&
    !params.eventType &&
    !params.eventYear &&
    !params.residencePlace &&
    !params.birthPlace &&
    !params.birthYear &&
    !params.deathPlace &&
    !params.deathYear &&
    !params.fatherGiven &&
    !params.fatherSurname &&
    !params.motherGiven &&
    !params.motherSurname &&
    !params.spouseGiven &&
    !params.spouseSurname &&
    !params.collection &&
    !params.filmNumber &&
    !params.dgs &&
    !params.country &&
    !params.query
  ) {
    throw new CliValidationError(
      'Missing search criteria. Provide at least one of --name, --given (--given-name), --surname, --place (--event-place), --event-type (--record-type), --event-year, --residence-place, --birth-place, --birth-year, --death-place, --death-year, --father-given, --father-surname, --mother-given, --mother-surname, --spouse-given, --spouse-surname, --collection, --film-number, --dgs, --country, or --query.'
    );
  }

  assertValidRecordsSearchParams(params);

  const mode = (getStringOption(parsed, 'mode') ?? 'auto') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });
  const result = await transport.search(params);

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines: string[] = [
    `FamilySearch ${result.scope} search: ${result.total} hit(s) (showing ${result.hits.length})`,
  ];
  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  for (const hit of result.hits) {
    const primaryMeta =
      hit.birth_date || hit.birth_place
        ? [hit.birth_date, hit.birth_place]
        : [hit.event_type, hit.event_date, hit.event_place];
    const livingTag = hit.living === true ? '[LIVING]' : null;
    const collectionTag =
      result.scope === 'records' && (hit.collection_id || hit.collection_title)
        ? hit.collection_id && hit.collection_title
          ? `${hit.collection_title} [col:${hit.collection_id}]`
          : (hit.collection_title ?? `col:${hit.collection_id}`)
        : null;
    const meta = [hit.lifespan, livingTag, ...primaryMeta, collectionTag, hit.ark]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- [${hit.id}] ${hit.name}${meta ? ` | ${meta}` : ''}`);
    if (hit.url) lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatRecordLines(result: FsRecordResult): string[] {
  const lines: string[] = [`${result.title} [${result.ark}]`];
  if (result.privacy_warning) lines.push(`PRIVACY WARNING: ${result.privacy_warning}`);
  if (result.collection_id || result.collection_title) {
    const colLabel =
      result.collection_id && result.collection_title
        ? `${result.collection_id} (${result.collection_title})`
        : (result.collection_id ?? result.collection_title);
    lines.push(`Collection: ${colLabel}`);
  }
  const eventParts = [result.event_type, result.event_date, result.event_place].filter(Boolean);
  if (eventParts.length > 0) {
    lines.push(`Event: ${eventParts.join(' | ')}`);
  }
  const filmParts = [
    result.fhl_film_number ? `FHL ${result.fhl_film_number}` : null,
    result.digital_film_number ? `DGS ${result.digital_film_number}` : null,
    result.image_number ? `Image ${result.image_number}` : null,
  ].filter(Boolean);
  if (filmParts.length > 0) {
    lines.push(`Film: ${filmParts.join(' | ')}`);
  }
  if (result.image_number_note) {
    lines.push(`Image note: ${result.image_number_note}`);
  }
  if (result.citation) lines.push(`Citation: ${result.citation}`);
  if (result.persons.length > 0) {
    lines.push(`Persons: ${result.persons.map((p) => p.name).join('; ')}`);
  }
  if (result.relationship_facts.length > 0) {
    const formattedFacts = result.relationship_facts.map((fact) => {
      const details = [fact.date, fact.place, fact.value].filter(Boolean).join(' | ');
      return details ? `${fact.type} (${details})` : fact.type;
    });
    lines.push(`Relationship facts: ${formattedFacts.join('; ')}`);
  }
  if (result.image_url) lines.push(`Image: ${result.image_url}`);
  lines.push(`URL: ${result.url}`);
  return lines;
}

type ParsedRecordBatchTarget =
  | { readonly ok: true; readonly target: string; readonly ark: string }
  | {
      readonly ok: false;
      readonly target: string;
      readonly errorCode: FamilySearchErrorCode | 'UNKNOWN_ERROR';
      readonly message: string;
    };

function formatFailedRecordTarget(raw: string): string {
  try {
    return parseRecordTarget(raw).ark;
  } catch {
    try {
      return parseArkOrUrl(raw).ark;
    } catch {
      return raw.trim();
    }
  }
}

export async function runRecordSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, RECORD_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch record <ID_OR_ARK_OR_URL> [ID_OR_ARK_OR_URL2 ...] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'Inspect one FamilySearch historical record or a batch of up to 50 records by bare record ID (for example, ABCD-1234), ARK, or URL.',
          options: RECORD_OPTIONS,
          notes: [
            'Supported targets:',
            '  Bare short record IDs returned by search --scope records (for example, ABCD-123 or ABCD-1234; normalized to ark:/61903/1:1:<ID>), full persona/record ARKs (ark:/61903/1:1:... or ark:/61903/1:2:...), or FamilySearch ARK URLs.',
            'JSON output shapes (--json):',
            '  Single target (1 arg): { ok: true, ark, record_ark, title, collection_id, collection_title, event_type, event_date, event_place, citation, principal_name, principal, queried_person, persons: [{ id, ark, name, role, gender, age, birth_date, facts, indexed_fields }], relationships, relationship_facts, record_fields, dgs_number, film_number, fhl_film_number, digital_film_number, image_number, image_number_note?, privacy_warning, image_ark, image_url, url, transport }',
            '  Batch mode (2..50 args): { ok, batch: true, requested, succeeded, failed, results: [{ target, ok: true, result } | { target, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  if (parsed.positionals.length > FAMILYSEARCH_MAX_BATCH_SIZE) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Too many record targets (${parsed.positionals.length}). Maximum batch size is ${FAMILYSEARCH_MAX_BATCH_SIZE}.`,
      { exitCode: 2 }
    );
  }

  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');

  if (parsed.positionals.length === 1) {
    const singleTarget = parseRecordTarget(parsed.positionals[0] as string);
    const transport = resolveAuthenticatedTransport({
      requestedMode: mode,
      cdpUrl,
      ctx,
      overrides,
      trackSecret,
    });
    const result = await transport.getRecord(singleTarget.ark);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatRecordLines(result).join('\n')) };
  }

  let parsedTargets: ParsedRecordBatchTarget[];
  if (!continueOnError) {
    parsedTargets = parsed.positionals.map((raw) => {
      const parsedTarget = parseRecordTarget(raw);
      return { ok: true, target: parsedTarget.ark, ark: parsedTarget.ark };
    });
  } else {
    let hasValidTarget = false;
    let firstParseError: unknown;
    parsedTargets = parsed.positionals.map((raw): ParsedRecordBatchTarget => {
      try {
        const parsedTarget = parseRecordTarget(raw);
        hasValidTarget = true;
        return { ok: true, target: parsedTarget.ark, ark: parsedTarget.ark };
      } catch (err: unknown) {
        if (firstParseError === undefined) {
          firstParseError = err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          target: formatFailedRecordTarget(raw),
          errorCode: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        };
      }
    });
    if (!hasValidTarget) {
      throw firstParseError;
    }
  }

  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  const batchItems: FsRecordBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const entry of parsedTargets) {
      if (!entry.ok) {
        batchItems.push({
          target: entry.target,
          ok: false,
          error_code: entry.errorCode,
          message: entry.message,
        });
        failed += 1;
        continue;
      }
      try {
        const result = await transport.getRecord(entry.ark);
        batchItems.push({ target: entry.target, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: entry.target,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsRecordBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: parsedTargets.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Record batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatRecordLines(item.result));
    } else {
      lines.push('', `Record ${item.target}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatCatalogDetailLines(result: FsCatalogDetailResult): string[] {
  const lines: string[] = [`Catalog item [${result.id}]: ${result.title}`];
  if (result.author) lines.push(`Author: ${result.author}`);
  if (result.format) lines.push(`Format: ${result.format}`);
  if (result.inclusive_dates) lines.push(`Dates: ${result.inclusive_dates}`);
  if (result.available_online !== null) {
    lines.push(`Available online: ${result.available_online ? 'yes' : 'no'}`);
  }
  if (result.online_urls.length > 0) lines.push(`Online URLs: ${result.online_urls.join(', ')}`);
  if (result.dgs_numbers.length > 0) lines.push(`DGS numbers: ${result.dgs_numbers.join(', ')}`);
  if (result.film_numbers.length > 0) lines.push(`Film numbers: ${result.film_numbers.join(', ')}`);
  if (result.repositories.length > 0) lines.push(`Repositories: ${result.repositories.join('; ')}`);
  for (const film of result.films) {
    const parts = [
      film.dgs_number ? `DGS ${film.dgs_number}` : null,
      film.film_number ? `Film ${film.film_number}` : null,
      film.digital_film_rights ? `Rights: ${film.digital_film_rights}` : null,
      film.items,
      film.volume,
      film.note,
    ].filter(Boolean);
    if (parts.length > 0) {
      lines.push(`- ${parts.join(' | ')}`);
    }
  }
  lines.push(`URL: ${result.url}`);
  return lines;
}

export async function runCatalogSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, CATALOG_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch catalog [<ID>] [--id ID_OR_URL] [--query|--keyword TEXT] [--title TITLE] [--subject SUBJECT] [--place PLACE] [--surname NAME] [--author NAME] [--film-number FILM] [--dgs DGS] [--wiki] [--limit N] [--offset N] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'Search the FamilySearch Catalog or Research Wiki (--wiki), or inspect one catalog item by --id (or a bare numeric catalog ID).',
          options: CATALOG_OPTIONS,
          notes: [
            'Query, title, subject, film/DGS reverse lookup, pagination, and online-availability notes:',
            '  --title filters Catalog v2 by title (+title:"...", for example, --place "Sangamon, Illinois" --title "History") and handles leading English articles such as "The ..." without zero-hit keyword tokenization.',
            '  --subject filters Catalog v2 by subject heading (+subject:"...", for example, --place "Sangamon, Illinois" --subject "Land and property") and can be combined with --title and --query / --keyword (+keywords:"...").',
            '  --film-number and --dgs reverse-lookup catalog items by legacy FHL microfilm number or digital film (DGS) number via +film_number:"..." in Catalog v2 (for example, --film-number 803226 or --dgs 005165796). --dgs normalizes leading zeros and strips compound waypoint suffixes.',
            '  --offset <N> paginates Catalog v2 (offset=<N>) and Research Wiki (--wiki, sroffset=<N>) search results.',
            '  Catalog v2 tokenizes leading English articles (The, A, An) in --query as required keywords and does not stem singular keywords in --query or --title (for example, "will" vs "wills" or "obituary" vs "obituaries"); 0-hit searches emit retry hints in warnings[] (including plural --title and --subject suggestions).',
            '  Catalog --place matches strict place authority headings and --title matches strict catalog title phrases (which often insert bracketed locality qualifiers); 0-hit catalog searches with --place or --title emit an actionable hint advising a broader place name, a single broad word in --title, or switching to --keyword.',
            '  Catalog search resolves available_online from explicit availability fields, film/DGS metadata, or repositoryCalls ("Online" -> true; physical repositories without "Online" -> false; absent -> null).',
            '  Catalog --id exposes online_urls[] extracted from digital-book RSLINK/note links and URL metadata, returns available_online: false for CD-Rom or physical-only items with zero online_urls and zero digital films when notes indicate on-site Family History Library access only, and never downgrades a film note with a valid DGS number to available_online: false without an explicit film-level offline/microfilm-only marker (conflicting item-level "N" + DGS resolves to null).',
            '  Catalog available_online: true only indicates digital images exist in FamilySearch Catalog; /service/search/catalog/item/<ID> frequently omits per-user film viewing rights (returning digital_film_rights: null or "UNREST" even on FamilySearch Center, affiliate library, or partner-restricted reels). Verify viewing rights with `kinloom familysearch film --dgs <DGS>` before downloading raw DAS frames.',
            'JSON output shapes (--json):',
            '  Search mode (default or --wiki; returns items[], unlike search which returns hits[]): { ok: true, mode, query_summary, total, offset, returned, total_is_corpus_estimate, items: [{ id, kind, title, author, place, inclusive_dates, url, summary, available_online, repositories, dgs_numbers, film_numbers, score }], warnings, hint?, web_url, transport }',
            '  Detail mode (--id <ID>): { ok: true, mode: "catalog_item", id, title, author, format, inclusive_dates, available_online, online_urls, subjects, notes, repositories, dgs_numbers, film_numbers, films: [{ dgs_number, film_number, note, items, volume, inclusive_dates, digital_film_rights, available_online, location }], url, transport }',
          ],
        })
      ),
    };
  }

  const queryFlag = getStringOption(parsed, 'query')?.trim();
  const keywordAlias = getStringOption(parsed, 'keyword')?.trim();
  if (queryFlag !== undefined && keywordAlias !== undefined && queryFlag !== keywordAlias) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Conflicting catalog queries: '--query' ('${queryFlag}') and '--keyword' ('${keywordAlias}') must match when both are provided.`,
      { exitCode: 2 }
    );
  }
  const title = getStringOption(parsed, 'title')?.trim() || undefined;
  const subject = getStringOption(parsed, 'subject')?.trim() || undefined;
  const place = getStringOption(parsed, 'place')?.trim() || undefined;
  const surname = getStringOption(parsed, 'surname')?.trim() || undefined;
  const author = getStringOption(parsed, 'author')?.trim() || undefined;
  const wiki = getBooleanOption(parsed, 'wiki');
  const offset = getNumberOption(parsed, 'offset');
  const filmNumber = normalizeCatalogFilmNumber(getStringOption(parsed, 'filmNumber'));
  const dgs = normalizeSearchDgs(getStringOption(parsed, 'dgs'));
  const trimmedPositionals = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const singleBareNumericPositional =
    trimmedPositionals.length === 1 && /^\d+$/.test(trimmedPositionals[0] ?? '')
      ? trimmedPositionals[0]
      : undefined;
  const hasCatalogSearchFilters = Boolean(
    queryFlag ||
      keywordAlias ||
      title ||
      subject ||
      place ||
      surname ||
      author ||
      filmNumber ||
      dgs ||
      wiki ||
      offset !== undefined
  );
  const catalogIdRaw =
    getStringOption(parsed, 'id')?.trim() ||
    (!hasCatalogSearchFilters ? singleBareNumericPositional : undefined);
  const mode = (getStringOption(parsed, 'mode') ?? 'auto') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const hasExplicitCdp = Boolean(cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim());
  const hasSessionOrToken =
    Boolean(ctx.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN']?.trim()) ||
    loadSession(ctx.env) !== null ||
    hasExplicitCdp;

  if (catalogIdRaw !== undefined) {
    if (wiki) {
      throw new CliValidationError('Cannot combine --id with --wiki.');
    }
    if (offset !== undefined) {
      throw new CliValidationError('Cannot combine --id with --offset.');
    }
    if (filmNumber !== undefined || dgs !== undefined) {
      throw new CliValidationError('Cannot combine --id with --film-number or --dgs.');
    }
    const safeId = parseCatalogIdTarget(catalogIdRaw);
    let detail: FsCatalogDetailResult;
    if (mode === 'auto' && !hasSessionOrToken) {
      const env = resolveFamilySearchEnv(undefined, ctx.env);
      detail = await runPublicCatalogItemFetch(safeId, env, ctx, overrides?.random);
    } else {
      const transport = resolveAuthenticatedTransport({
        requestedMode: mode,
        cdpUrl,
        ctx,
        overrides,
        trackSecret,
      });
      detail = await transport.getCatalogItem(safeId);
    }
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, detail) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatCatalogDetailLines(detail).join('\n')) };
  }

  if (wiki && (filmNumber !== undefined || dgs !== undefined)) {
    throw new CliValidationError(
      'Options --film-number and --dgs are only supported for Catalog searches, not --wiki.'
    );
  }

  const positionalText = trimmedPositionals.join(' ');
  const queryOpt = queryFlag || keywordAlias || undefined;
  const query = [queryOpt, positionalText].filter(Boolean).join(' ').trim() || undefined;
  const params: FsCatalogParams = {
    query,
    title,
    subject,
    place,
    surname,
    author,
    filmNumber,
    dgs,
    wiki,
    offset,
    limit: getNumberOption(parsed, 'limit') as number,
  };

  if (
    !params.query &&
    !params.title &&
    !params.subject &&
    !params.place &&
    !params.surname &&
    !params.author &&
    !params.filmNumber &&
    !params.dgs
  ) {
    throw new CliValidationError(
      'Missing catalog search criteria. Provide --id or at least one of --query (--keyword), --title, --subject, --place, --surname, --author, --film-number, or --dgs.'
    );
  }

  let result: Awaited<ReturnType<FamilySearchTransport['searchCatalog']>>;

  if (mode === 'auto' && !hasSessionOrToken) {
    const env = resolveFamilySearchEnv(undefined, ctx.env);
    result = await runPublicCatalogFetch(params, env, ctx, overrides?.random);
  } else {
    const transport = resolveAuthenticatedTransport({
      requestedMode: mode,
      cdpUrl,
      ctx,
      overrides,
      trackSecret,
    });
    result = await transport.searchCatalog(params);
  }

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const offsetSuffix = result.offset > 0 ? `, offset ${result.offset}` : '';
  const lines: string[] = [
    result.total_is_corpus_estimate
      ? `FamilySearch ${result.mode}: showing ${result.returned} relevance-ranked result(s) (corpus total: ${result.total}${offsetSuffix})`
      : `FamilySearch ${result.mode}: ${result.total} result(s) (showing ${result.items.length}${offsetSuffix})`,
  ];
  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  if (result.hint) {
    lines.push(`Hint: ${result.hint}`);
  }
  for (const item of result.items) {
    const repoText = item.repositories.length > 0 ? item.repositories.join(', ') : null;
    const onlineText =
      item.available_online === true ? 'online' : item.available_online === false ? 'offline' : null;
    const meta = [item.place, item.inclusive_dates, item.author, onlineText, repoText]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- [${item.id}] ${item.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${item.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

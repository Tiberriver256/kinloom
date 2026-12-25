import { CliValidationError } from '../../../../errors.js';
import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
} from '../../runtime/args.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  buildUnknownOptionError,
  CATALOG_OPTIONS,
  CATALOG_SPEC,
  FILM_OPTIONS,
  FILM_SPEC,
  parseFamilySearchArgs,
  RECORD_OPTIONS,
  RECORD_SPEC,
  SEARCH_OPTIONS,
  SEARCH_SPEC,
} from './commandArgs.js';
import {
  isFatalBatchError,
  parseOptionalYear,
  resolveAuthenticatedTransport,
  withTransportSession,
} from './commandRuntime.js';
import { parseFilmTarget } from './dasFilm.js';
import { parseArkOrUrl, parseRecordTarget } from './identifiers.js';
import { parseCatalogIdTarget } from './marcCatalog.js';
import { runPublicCatalogFetch, runPublicCatalogItemFetch } from './publicCatalog.js';
import {
  assertValidRecordsSearchParams,
  normalizeCatalogFilmNumber,
  normalizeSearchDgs,
  normalizeSearchEventType,
  validateCollectionId,
} from './searchQuery.js';
import { loadSession, redactFamilySearchSecrets, resolveFamilySearchEnv } from './session.js';
import {
  FAMILYSEARCH_MAX_BATCH_SIZE,
  FamilySearchError,
  type FamilySearchErrorCode,
  type FamilySearchOverrides,
  type FamilySearchResolveMode,
  type FamilySearchSearchScope,
  type FamilySearchTransport,
  type FsCatalogDetailResult,
  type FsCatalogParams,
  type FsFilmResult,
  type FsRecordBatchItem,
  type FsRecordBatchResult,
  type FsRecordResult,
  type FsSearchParams,
} from './types.js';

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

import { CliValidationError } from '../../../../errors.js';
import {
  getBooleanOption,
  getNumberOption,
  getStringOption,
  parseCommandArgsOrHelp,
} from '../../runtime/args.js';
import { cachedJsonCall } from '../../runtime/cache.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  FREEBMD_SEARCH_SPEC,
  FREEREG_SEARCH_SPEC,
  LINCOLNSHIRE_SEARCH_SPEC,
  NRO_SEARCH_SPEC,
  renderFreebmdSearchHelp,
  renderFreeregSearchHelp,
  renderLincolnshireSearchHelp,
  renderNroSearchHelp,
  renderTnaGetHelp,
  renderTnaSearchHelp,
  renderUrlHelp,
  TNA_GET_SPEC,
  TNA_SEARCH_SPEC,
  URL_SPEC,
} from './cliSpecs.js';
import {
  ALLOWED_TNA_HOSTS,
  buildDiscoveryQuery,
  collectionDepartment,
  DISCOVERY_DETAIL,
  DISCOVERY_SEARCH,
  DISCOVERY_WEB,
  type DiscoveryHit,
  FREEREG_BASE,
  FREEREG_RECORD_TYPES,
  type FreeregCachePayload,
  GENUKI_PARISHES,
  getCacheDir,
  isFreeregCachePayload,
  mapDiscoveryDetail,
  mapDiscoveryHit,
  matchesCollection,
  normalizeDateFrom,
  normalizeDateTo,
  resolveChapmanCode,
  resolveTtlHours,
  validateIaid,
} from './domain.js';
import {
  FREEBMD_SEARCH,
  type FreebmdCachePayload,
  isFreebmdCachePayload,
  isLincolnshireSearchPayload,
  isNroSearchPayload,
  LINCOLNSHIRE_HOME,
  LINCOLNSHIRE_SCAN_ORDER_URL,
  type LincolnshireSearchPayload,
  NRO_BROWSE,
  type NroSearchPayload,
  normalizeFreebmdType,
  parseFreebmdYear,
} from './openArchivesDomain.js';
import {
  fetchFreebmdSearch,
  fetchFreeregSearch,
  fetchLincolnshireSearch,
  fetchNroSearch,
  getJson,
} from './transport.js';

export async function runTnaSearch(
  argv: readonly string[],
  ctx: RecordCommandContext,
  groupName: string
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, TNA_SEARCH_SPEC, () => renderTnaSearchHelp(groupName), ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const resolvedQuery = parsed.positionals[0] ?? getStringOption(parsed, 'queryOpt');
  if (!resolvedQuery?.trim()) {
    throw new CliValidationError('Provide QUERY as a positional argument or via --query.');
  }

  const heldBy = getStringOption(parsed, 'heldBy');
  const collection = getStringOption(parsed, 'collection');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page');
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  const q = buildDiscoveryQuery(resolvedQuery, heldBy, collection);
  const df = normalizeDateFrom(getStringOption(parsed, 'dateFrom'));
  const dt = normalizeDateTo(getStringOption(parsed, 'dateTo'));
  if (df && dt && df > dt) {
    throw new CliValidationError('--start-date must not be later than --end-date.');
  }

  const params: Record<string, string | number> = {
    'sps.searchQuery': q,
    rows: Math.min(Math.max(limit, 1), 100),
  };
  const dept = collectionDepartment(collection);
  if (dept) {
    params['sps.departments'] = dept;
  }
  if (df) {
    params['sps.dateFrom'] = df;
  }
  if (dt) {
    params['sps.dateTo'] = dt;
  }
  if (page !== undefined) {
    params['sps.page'] = page;
  }

  const { value: data, cacheHit } = await cachedJsonCall<Record<string, unknown>>({
    cacheDir: getCacheDir(ctx),
    kind: 'discovery_search',
    payload: params,
    ttlHours,
    refresh,
    fetch: () => getJson(ctx, DISCOVERY_SEARCH, params, ALLOWED_TNA_HOSTS, 'Discovery search'),
    cacheable: (r) => Array.isArray(r['records']) && (r['records'].length > 0 || Number(r['count'] ?? 0) > 0),
    validateCached: isPlainRecord,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  const rawRecords = Array.isArray(data['records']) ? data['records'] : [];
  let records: DiscoveryHit[] = rawRecords
    .filter((item): item is Record<string, unknown> => isPlainRecord(item))
    .map(mapDiscoveryHit);

  if (collection) {
    records = records.filter((rec) => matchesCollection(rec, collection));
  }
  records = records.slice(0, limit);
  const total = typeof data['count'] === 'number' ? data['count'] : records.length;

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(
        ctx.io,
        {
          query: q,
          collection: collection ?? null,
          start_date: df,
          end_date: dt,
          total,
          returned: records.length,
          records,
          cache_hit: cacheHit,
        },
        1
      ),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [`${total} hit(s) for "${q}"; showing ${records.length}:${marker}`];
  for (const rec of records) {
    const places = rec.places.join(', ');
    lines.push(`${rec.id}  ${rec.reference}  ${rec.covering_dates}`);
    lines.push(`  ${rec.title}`);
    if (places) {
      lines.push(`  Places: ${places}`);
    }
    lines.push(`  ${rec.record_url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export async function runTnaGet(
  argv: readonly string[],
  ctx: RecordCommandContext,
  groupName: string
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, TNA_GET_SPEC, () => renderTnaGetHelp(groupName), ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const iaid = validateIaid(parsed.positionals[0] ?? '');
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);
  const url = `${DISCOVERY_DETAIL}/${iaid}`;

  const { value: raw, cacheHit } = await cachedJsonCall<Record<string, unknown>>({
    cacheDir: getCacheDir(ctx),
    kind: 'discovery_detail',
    payload: { id: iaid },
    ttlHours,
    refresh,
    fetch: () => getJson(ctx, url, undefined, ALLOWED_TNA_HOSTS, 'Discovery detail'),
    cacheable: (r) => Boolean(r['id'] || r['citableReference'] || r['referencePart']),
    validateCached: isPlainRecord,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  const detail = mapDiscoveryDetail(raw);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { ...detail, cache_hit: cacheHit }, 1),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `${detail.id ?? ''}  ${detail.citable_reference ?? ''}  ${detail.covering_dates ?? ''}${marker}`,
  ];
  if (detail.description) {
    lines.push(`  ${detail.description}`);
  }
  if (detail.held_by.length > 0) {
    lines.push(`  Held by: ${detail.held_by.join('; ')}`);
  }
  lines.push(`  Digitised: ${String(detail.digitised)}  Legal status: ${detail.legal_status ?? 'n/a'}`);
  lines.push(`  ${detail.record_url}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export async function runFreeregSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, FREEREG_SEARCH_SPEC, renderFreeregSearchHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const surname = getStringOption(parsed, 'surname') ?? '';
  const given = getStringOption(parsed, 'given');
  const county = getStringOption(parsed, 'county') ?? 'NTT';
  const fromYear = getStringOption(parsed, 'fromYear');
  const toYear = getStringOption(parsed, 'toYear');
  const rawRecordType = (getStringOption(parsed, 'recordType') ?? 'all').toLowerCase();
  if (!(rawRecordType in FREEREG_RECORD_TYPES)) {
    throw new CliValidationError(
      `Invalid value '${rawRecordType}' for '--record-type'. Expected one of: all, baptism, marriage, burial.`
    );
  }
  const placeContains = getStringOption(parsed, 'placeContains');
  const limit = getNumberOption(parsed, 'limit');
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  const chapman = resolveChapmanCode(county);
  const formData: Record<string, string> = {
    utf8: '✓',
    'search_query[last_name]': surname,
    'search_query[chapman_codes][]': chapman,
    commit: 'Search',
  };
  if (given) {
    formData['search_query[first_name]'] = given;
  }
  if (fromYear) {
    formData['search_query[start_year]'] = fromYear;
  }
  if (toYear) {
    formData['search_query[end_year]'] = toYear;
  }
  const rtCode = FREEREG_RECORD_TYPES[rawRecordType];
  if (rtCode) {
    formData['search_query[record_type]'] = rtCode;
  }

  const queryPayload = {
    surname: surname.trim().toLowerCase(),
    given: (given ?? '').trim().toLowerCase(),
    county: chapman,
    from_year: (fromYear ?? '').trim(),
    to_year: (toYear ?? '').trim(),
    record_type: rawRecordType,
  };

  const { value: cachedData, cacheHit } = await cachedJsonCall<FreeregCachePayload>({
    cacheDir: getCacheDir(ctx),
    kind: 'freereg_search',
    payload: queryPayload,
    ttlHours,
    refresh,
    fetch: () => fetchFreeregSearch(ctx, formData),
    cacheable: (r) => r.records.length > 0,
    validateCached: isFreeregCachePayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  let records = [...cachedData.records];
  if (placeContains) {
    const needle = placeContains.toLowerCase();
    records = records.filter((rec) => rec.register.toLowerCase().includes(needle));
  }
  if (limit !== undefined) {
    records = records.slice(0, limit);
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(
        ctx.io,
        {
          surname,
          county: chapman,
          returned: records.length,
          records,
          cache_hit: cacheHit,
        },
        1
      ),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [`${records.length} FreeREG hit(s) for ${surname} (${chapman}):${marker}`];
  for (const rec of records) {
    lines.push(`${rec.event_date}  ${rec.record_type}  ${rec.persons}`);
    lines.push(`  ${rec.register}  (${rec.county})`);
    if (rec.transcript_url) {
      lines.push(`  ${rec.transcript_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export async function runFreebmdSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, FREEBMD_SEARCH_SPEC, renderFreebmdSearchHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const surname = (getStringOption(parsed, 'surname') ?? '').trim();
  if (!surname) {
    throw new CliValidationError('Provide a non-empty value for --surname.');
  }
  const type = normalizeFreebmdType(getStringOption(parsed, 'type'));
  const given = getStringOption(parsed, 'given')?.trim() || undefined;
  const district = getStringOption(parsed, 'district')?.trim() || undefined;
  const startYear = parseFreebmdYear(getStringOption(parsed, 'startYear'), '--start-year');
  const endYear = parseFreebmdYear(getStringOption(parsed, 'endYear'), '--end-year');
  if (startYear !== null && endYear !== null && startYear > endYear) {
    throw new CliValidationError('--start-year must not be later than --end-year.');
  }

  const limit = getNumberOption(parsed, 'limit');
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  const queryPayload = {
    type,
    surname: surname.toLowerCase(),
    given: (given ?? '').toLowerCase(),
    district: (district ?? '').toLowerCase(),
    start_year: startYear ?? '',
    end_year: endYear ?? '',
  };

  const { value: cachedData, cacheHit } = await cachedJsonCall<FreebmdCachePayload>({
    cacheDir: getCacheDir(ctx),
    kind: 'freebmd_search',
    payload: queryPayload,
    ttlHours,
    refresh,
    fetch: () => fetchFreebmdSearch(ctx, { type, surname, given, district, startYear, endYear }),
    cacheable: (r) => r.records.length > 0,
    validateCached: isFreebmdCachePayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  let records = [...cachedData.records];
  if (limit !== undefined) {
    records = records.slice(0, limit);
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(
        ctx.io,
        {
          type,
          surname,
          given: given ?? null,
          district: district ?? null,
          start_year: startYear,
          end_year: endYear,
          returned: records.length,
          records,
          cache_hit: cacheHit,
        },
        1
      ),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [`${records.length} FreeBMD ${type} hit(s) for ${surname}:${marker}`];
  for (const rec of records) {
    const extraSuffix = rec.extra ? ` [${rec.extra}]` : '';
    lines.push(
      `${rec.quarter} ${rec.year}  ${rec.event_type}  ${rec.surname}, ${rec.given}${extraSuffix}  ${rec.district}  Vol ${rec.volume} p.${rec.page}`
    );
    if (rec.info_url) {
      lines.push(`  ${rec.info_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export async function runNroSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, NRO_SEARCH_SPEC, renderNroSearchHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const resolvedQuery = (parsed.positionals[0] ?? getStringOption(parsed, 'queryOpt') ?? '').trim();
  if (!resolvedQuery) {
    throw new CliValidationError('Provide QUERY as a positional argument or via --query.');
  }

  const page = getNumberOption(parsed, 'page');
  const level = getStringOption(parsed, 'level')?.trim() || undefined;
  const limit = getNumberOption(parsed, 'limit') ?? 15;
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  const queryPayload = {
    query: resolvedQuery.toLowerCase(),
    page: page ?? 1,
  };

  const { value: cachedData, cacheHit } = await cachedJsonCall<NroSearchPayload>({
    cacheDir: getCacheDir(ctx),
    kind: 'nro_search',
    payload: queryPayload,
    ttlHours,
    refresh,
    fetch: () => fetchNroSearch(ctx, { query: resolvedQuery, page }),
    cacheable: (r) => r.records.length > 0,
    validateCached: isNroSearchPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  let records = [...cachedData.records];
  if (level) {
    const needle = level.toLowerCase();
    records = records.filter((rec) => rec.level_description.toLowerCase().includes(needle));
  }
  records = records.slice(0, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(
        ctx.io,
        {
          query: resolvedQuery,
          page: page ?? 1,
          level: level ?? null,
          total: cachedData.total,
          returned: records.length,
          records,
          cache_hit: cacheHit,
        },
        1
      ),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `${cachedData.total} Norfolk Record Office hit(s) for "${resolvedQuery}"; showing ${records.length}:${marker}`,
  ];
  for (const rec of records) {
    const meta = [rec.reference_code, rec.level_description, rec.dates]
      .filter((v) => v.length > 0)
      .join('  ');
    lines.push(meta ? `${meta}  ${rec.title}` : rec.title);
    if (rec.scope_and_content) {
      lines.push(`  ${rec.scope_and_content}`);
    }
    if (rec.creation_details) {
      lines.push(`  Creator: ${rec.creation_details}`);
    }
    if (rec.record_url) {
      lines.push(`  ${rec.record_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export async function runLincolnshireSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, LINCOLNSHIRE_SEARCH_SPEC, renderLincolnshireSearchHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const resolvedQuery = (parsed.positionals[0] ?? getStringOption(parsed, 'queryOpt') ?? '').trim();
  if (!resolvedQuery) {
    throw new CliValidationError('Provide QUERY as a positional argument or via --query.');
  }

  const limit = getNumberOption(parsed, 'limit') ?? 20;
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  const { value: cachedData, cacheHit } = await cachedJsonCall<LincolnshireSearchPayload>({
    cacheDir: getCacheDir(ctx),
    kind: 'lincolnshire_search',
    payload: { query: resolvedQuery.toLowerCase() },
    ttlHours,
    refresh,
    fetch: () => fetchLincolnshireSearch(ctx, resolvedQuery),
    cacheable: (r) => r.records.length > 0,
    validateCached: isLincolnshireSearchPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  const records = cachedData.records.slice(0, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(
        ctx.io,
        {
          query: resolvedQuery,
          total: cachedData.total,
          returned: records.length,
          offline_scan_note: cachedData.offline_scan_note,
          scan_order_url: cachedData.scan_order_url,
          records,
          cache_hit: cacheHit,
        },
        1
      ),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `${cachedData.total} Lincolnshire Archives hit(s) for "${resolvedQuery}"; showing ${records.length}:${marker}`,
    `  Note: ${cachedData.offline_scan_note}`,
    `  Scan ordering: ${cachedData.scan_order_url}`,
  ];
  for (const rec of records) {
    const header = [rec.reference, rec.alt_reference, rec.date].filter((v) => v.length > 0).join('  ');
    lines.push(header ? `${header}  ${rec.title}` : rec.title);
    if (rec.record_url) {
      lines.push(`  ${rec.record_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export function runUrl(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const argResult = parseCommandArgsOrHelp(argv, URL_SPEC, renderUrlHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const discoveryQuery = getStringOption(parsed, 'discoveryQuery');
  const freereg = getBooleanOption(parsed, 'freereg');
  const freebmd = getBooleanOption(parsed, 'freebmd');
  const nroQuery = getStringOption(parsed, 'nroQuery');
  const lincolnshire = getBooleanOption(parsed, 'lincolnshire');
  const nottsProvided = parsed.provided.has('nottsQuery');
  const nottsQuery = getStringOption(parsed, 'nottsQuery');
  const bhoQuery = getStringOption(parsed, 'bhoQuery');
  const genuki = getStringOption(parsed, 'genuki');

  const lines: string[] = [];
  if (discoveryQuery) {
    lines.push(
      `https://discovery.nationalarchives.gov.uk/results/r?_q=${encodeURIComponent(discoveryQuery)}&_p=100`
    );
  }
  if (freereg) {
    lines.push(`${FREEREG_BASE}/`);
  }
  if (freebmd) {
    lines.push(FREEBMD_SEARCH);
  }
  if (nroQuery) {
    lines.push(`${NRO_BROWSE}?${new URLSearchParams({ query: nroQuery }).toString()}`);
  }
  if (lincolnshire) {
    lines.push(LINCOLNSHIRE_HOME);
    lines.push(`  (offline scan ordering: ${LINCOLNSHIRE_SCAN_ORDER_URL})`);
  }
  if (nottsProvided) {
    lines.push('https://nawcat.nottinghamshire.gov.uk/CalmView/');
    lines.push(
      `  (browser-only: HTTPS to nawcat timed out after 45s in automated checks; search in CalmView for: ${nottsQuery || 'Lincoln'})`
    );
  }
  if (bhoQuery) {
    lines.push(
      `https://www.british-history.ac.uk/search?${new URLSearchParams({ query: bhoQuery }).toString()}`
    );
  }
  if (genuki && GENUKI_PARISHES[genuki]) {
    lines.push(GENUKI_PARISHES[genuki]);
  }
  if (lines.length === 0) {
    lines.push(
      DISCOVERY_WEB.replace(/\/$/, ''),
      `${FREEREG_BASE}/`,
      FREEBMD_SEARCH,
      NRO_BROWSE,
      LINCOLNSHIRE_HOME,
      'https://www.british-history.ac.uk/',
      GENUKI_PARISHES['nottinghamshire'] ?? ''
    );
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

import { CliValidationError } from '../../../../errors.js';
import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  parseCommandArgs,
} from '../../runtime/args.js';
import { cachedJsonCall } from '../../runtime/cache.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';
import { EMIGRANTS_OPTIONS, EMIGRANTS_SPEC } from './cliSpecs.js';
import {
  ALLOWED_EMIGRANT_HOSTS,
  EMIGRANT_MEMBERSHIP_URL,
  EMIGRANT_PAID_ACCESS_NOTE,
  EMIGRANT_REGISTER_ORIGIN,
  EMIGRANT_REGISTRIES,
  EMIGRANT_REGISTRY_ALIASES,
  EMIGRANT_SEARCH_API_URL,
  getCacheDir,
  resolveTtlHours,
} from './domain.js';
import { checkNotChallenged, requestWithRetry } from './transport.js';

export interface EmigrantRecord {
  readonly id: string;
  readonly registry: string;
  readonly registry_label: string;
  readonly last_name: string;
  readonly first_names: string;
  readonly date_of_birth?: string;
  readonly date_of_departure?: string;
  readonly issued_date?: string;
  readonly destination?: string;
  readonly destination_country?: string;
  readonly home_region?: string;
  readonly birthplace?: string;
  readonly detail_url: string;
}

export interface EmigrantSearchResult {
  readonly total: number;
  readonly registry_counts: Record<string, number>;
  readonly records: EmigrantRecord[];
  readonly paid_membership_required_for_full_view: true;
  readonly access_note: string;
  readonly membership_url: string;
  readonly portal_url: string;
}

const KNOWN_REGISTRY_KEYS = new Set(Object.keys(EMIGRANT_REGISTRIES));
const EMIGRANT_DETAIL_HREF_RE =
  /^\/?(passenger_list|passport_list|australian_finns|new_zealand_finns|leitzinger_naturalizations|russian_finnish_persecution_victims|martyrology_of_ingrian_finns|kaski_finns|reference_database)\/([A-Za-z0-9_-]+)/i;

function optionalField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string' && typeof value !== 'number') {
    return undefined;
  }
  const trimmed = collapseWhitespace(String(value));
  return trimmed.length > 0 ? trimmed : undefined;
}

function registryLabel(registry: string): string {
  return EMIGRANT_REGISTRIES[registry] ?? registry;
}

export function buildEmigrantDetailUrl(registry: string, id: string): string {
  return `${EMIGRANT_REGISTER_ORIGIN}/${encodeURIComponent(registry)}/${encodeURIComponent(id)}`;
}

export function isEmigrantSearchResult(value: unknown): value is EmigrantSearchResult {
  return (
    isPlainRecord(value) &&
    Array.isArray(value['records']) &&
    isPlainRecord(value['registry_counts']) &&
    typeof value['access_note'] === 'string'
  );
}

export function parseEmigrantSearchJson(raw: unknown): EmigrantSearchResult {
  if (!isPlainRecord(raw)) {
    throw new RecordRuntimeError('Emigrant Register returned an unexpected non-object JSON payload.');
  }

  const entries = Object.entries(raw);
  const hasKnownRegistry = entries.some(([key, val]) => KNOWN_REGISTRY_KEYS.has(key) && Array.isArray(val));
  if (!hasKnownRegistry) {
    throw new RecordRuntimeError(
      'Emigrant Register JSON payload did not contain any recognized emigrant registry lists.'
    );
  }

  const records: EmigrantRecord[] = [];
  const registryCounts: Record<string, number> = {};

  for (const [registry, list] of entries) {
    if (!Array.isArray(list)) {
      continue;
    }
    let count = 0;
    for (const item of list) {
      if (!isPlainRecord(item)) {
        continue;
      }
      const id = optionalField(item, 'id');
      const lastName = optionalField(item, 'last_name') ?? '';
      const firstNames = optionalField(item, 'first_names') ?? '';
      if (!id && !lastName && !firstNames) {
        continue;
      }
      const recordId = id ?? `${registry}-${count + 1}`;
      const dateOfBirth = optionalField(item, 'date_of_birth');
      const dateOfDeparture = optionalField(item, 'date_of_departure');
      const issuedDate = optionalField(item, 'issued_date');
      const destination = optionalField(item, 'destination');
      const destinationCountry = optionalField(item, 'destination_country');
      const homeRegion = optionalField(item, 'home_region');
      const birthplace = optionalField(item, 'birthplace');

      records.push({
        id: recordId,
        registry,
        registry_label: registryLabel(registry),
        last_name: lastName,
        first_names: firstNames,
        ...(dateOfBirth !== undefined ? { date_of_birth: dateOfBirth } : {}),
        ...(dateOfDeparture !== undefined ? { date_of_departure: dateOfDeparture } : {}),
        ...(issuedDate !== undefined ? { issued_date: issuedDate } : {}),
        ...(destination !== undefined ? { destination } : {}),
        ...(destinationCountry !== undefined ? { destination_country: destinationCountry } : {}),
        ...(homeRegion !== undefined ? { home_region: homeRegion } : {}),
        ...(birthplace !== undefined ? { birthplace } : {}),
        detail_url: buildEmigrantDetailUrl(registry, recordId),
      });
      count += 1;
    }
    registryCounts[registry] = count;
  }

  return {
    total: records.length,
    registry_counts: registryCounts,
    records,
    paid_membership_required_for_full_view: true,
    access_note: EMIGRANT_PAID_ACCESS_NOTE,
    membership_url: EMIGRANT_MEMBERSHIP_URL,
    portal_url: `${EMIGRANT_REGISTER_ORIGIN}/`,
  };
}

export function parseEmigrantSearchHtml(html: string): EmigrantSearchResult {
  const lower = html.toLowerCase();
  const looksLikeRegister =
    lower.includes('siirtolaisrekisteri') ||
    lower.includes('siirtolaisuusinstituutti') ||
    lower.includes('passenger_list') ||
    lower.includes('passport_list') ||
    lower.includes('emigrant');
  if (!looksLikeRegister) {
    throw new RecordRuntimeError('Emigrant Register returned unrecognized HTML instead of search results.');
  }

  const $ = loadHtml(html);
  const records: EmigrantRecord[] = [];
  const registryCounts: Record<string, number> = {};
  const seen = new Set<string>();

  $('a[href]').each((_idx, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    const match = EMIGRANT_DETAIL_HREF_RE.exec(href);
    if (!match?.[1] || !match[2]) {
      return;
    }
    const registry = match[1].toLowerCase();
    const id = match[2];
    const key = `${registry}:${id}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);

    const row = $(el).closest('tr, li, article, div');
    const cells = row
      .find('td')
      .toArray()
      .map((cell) => collapseWhitespace($(cell).text()))
      .filter((t) => t.length > 0);
    let lastName = '';
    let firstNames = '';
    const [firstCell, secondCell] = cells;
    if (firstCell !== undefined && secondCell !== undefined) {
      lastName = firstCell;
      firstNames = secondCell;
    } else {
      const text = collapseWhitespace($(el).text());
      const parts = text.split(' ').filter((p) => p.length > 0);
      const trailing = parts.length >= 2 ? parts.pop() : undefined;
      if (trailing !== undefined) {
        firstNames = parts.join(' ');
        lastName = trailing;
      } else {
        lastName = text;
      }
    }

    records.push({
      id,
      registry,
      registry_label: registryLabel(registry),
      last_name: lastName,
      first_names: firstNames,
      detail_url: buildEmigrantDetailUrl(registry, id),
    });
    registryCounts[registry] = (registryCounts[registry] ?? 0) + 1;
  });

  return {
    total: records.length,
    registry_counts: registryCounts,
    records,
    paid_membership_required_for_full_view: true,
    access_note: EMIGRANT_PAID_ACCESS_NOTE,
    membership_url: EMIGRANT_MEMBERSHIP_URL,
    portal_url: `${EMIGRANT_REGISTER_ORIGIN}/`,
  };
}

export function parseEmigrantSearchResponse(bodyText: string, contentType: string): EmigrantSearchResult {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    throw new RecordRuntimeError('Emigrant Register returned an empty response body.');
  }
  const ct = contentType.toLowerCase();
  if (ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err: unknown) {
      throw new RecordRuntimeError(
        `Emigrant Register returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return parseEmigrantSearchJson(parsed);
  }
  return parseEmigrantSearchHtml(bodyText);
}

async function fetchCachedEmigrantSearch(
  ctx: RecordCommandContext,
  queryParams: Readonly<Record<string, string>>,
  refresh: boolean,
  ttlHours: number
): Promise<{ readonly value: EmigrantSearchResult; readonly cacheHit: boolean }> {
  return cachedJsonCall<EmigrantSearchResult>({
    cacheDir: getCacheDir(ctx),
    kind: 'emigrant_search',
    payload: { ...queryParams },
    ttlHours,
    refresh,
    fetch: async () => {
      const url = new URL(EMIGRANT_SEARCH_API_URL);
      for (const [k, v] of Object.entries(queryParams)) {
        url.searchParams.set(k, v);
      }
      const resp = await requestWithRetry(ctx, {
        method: 'GET',
        url: url.toString(),
        allowedHosts: ALLOWED_EMIGRANT_HOSTS,
        label: 'Emigrant Register',
        headers: { Accept: 'application/json, text/html;q=0.9' },
      });
      const text = resp.bytes.toString('utf8');
      checkNotChallenged(resp.headers, text, 'Emigrant Register');
      return parseEmigrantSearchResponse(text, resp.headers.get('content-type') ?? '');
    },
    cacheable: (r) => Array.isArray(r.records) && typeof r.access_note === 'string',
    validateCached: isEmigrantSearchResult,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });
}

export async function runEmigrants(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, EMIGRANTS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom fi-archives emigrants [options]',
          summary:
            'Search the Migration Institute of Finland Emigrant Register (free basic search; paid membership required for full record details).',
          options: EMIGRANTS_OPTIONS,
          notes: [
            'Examples:',
            '  kinloom fi-archives emigrants --surname Virtanen --given Matti --json',
            '  kinloom fi-archives emigrants --surname Mäkinen --registry passports --limit 20',
            `Full record view membership info: ${EMIGRANT_MEMBERSHIP_URL}`,
          ],
        })
      ),
    };
  }

  const limit = getNumberOption(parsed, 'limit') ?? 30;
  if (limit < 1 || limit > 500) {
    throw new CliValidationError('--limit must be between 1 and 500.');
  }

  const rawRegistry = (getStringOption(parsed, 'registry') ?? 'all').trim().toLowerCase();
  const registryFilter = EMIGRANT_REGISTRY_ALIASES[rawRegistry];
  if (!registryFilter) {
    const valid = Object.keys(EMIGRANT_REGISTRIES).join(', ');
    throw new CliValidationError(
      `Unsupported --registry '${rawRegistry}'; use all, passports, passengers, or one of: ${valid}.`
    );
  }

  const queryParams: Record<string, string> = {};
  const surname = (getStringOption(parsed, 'surname') ?? '').trim();
  const given = (getStringOption(parsed, 'given') ?? '').trim();
  const quickSearch = (getStringOption(parsed, 'query') ?? '').trim();
  const birthDate = (getStringOption(parsed, 'birthDate') ?? '').trim();
  const destinationCountry = (getStringOption(parsed, 'destinationCountry') ?? '').trim();
  const destination = (getStringOption(parsed, 'destination') ?? '').trim();
  const homeRegion = (getStringOption(parsed, 'homeRegion') ?? '').trim();
  const departureDate = (getStringOption(parsed, 'departureDate') ?? '').trim();

  if (surname) queryParams['last_name'] = surname;
  if (given) queryParams['first_names'] = given;
  if (quickSearch) queryParams['quick_search'] = quickSearch;
  if (birthDate) queryParams['date_of_birth'] = birthDate;
  if (destinationCountry) queryParams['destination_country'] = destinationCountry;
  if (destination) queryParams['destination'] = destination;
  if (homeRegion) queryParams['home_region'] = homeRegion;
  if (departureDate) queryParams['date_of_departure'] = departureDate;

  if (Object.keys(queryParams).length === 0) {
    throw new CliValidationError(
      'Provide at least one filter (--surname, --given, --query, --birth-date, --destination-country, --destination, --home-region, or --departure-date).'
    );
  }

  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);
  const { value: result, cacheHit } = await fetchCachedEmigrantSearch(ctx, queryParams, refresh, ttlHours);

  const filtered =
    registryFilter === 'all'
      ? result.records
      : result.records.filter((rec) => rec.registry === registryFilter);
  const shown = filtered.slice(0, limit);

  if (getBooleanOption(parsed, 'asJson')) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query_params: queryParams,
        registry_filter: registryFilter,
        total: filtered.length,
        returned: shown.length,
        registry_counts: result.registry_counts,
        records: shown,
        paid_membership_required_for_full_view: true,
        access_note: result.access_note,
        membership_url: result.membership_url,
        portal_url: result.portal_url,
        cache_hit: cacheHit,
      }),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `Migration Institute of Finland Emigrant Register (${registryFilter}): ${filtered.length} match(es), showing ${shown.length}:${marker}`,
  ];
  for (const rec of shown) {
    const fullName = [rec.first_names, rec.last_name].filter((s) => s.length > 0).join(' ') || '(unnamed)';
    const extras: string[] = [];
    if (rec.date_of_birth) extras.push(`born ${rec.date_of_birth}`);
    if (rec.date_of_departure) extras.push(`departed ${rec.date_of_departure}`);
    if (rec.issued_date) extras.push(`issued ${rec.issued_date}`);
    if (rec.home_region) extras.push(`from ${rec.home_region}`);
    if (rec.destination) extras.push(`dest ${rec.destination}`);
    if (rec.destination_country) extras.push(rec.destination_country);
    const suffix = extras.length > 0 ? ` | ${extras.join(', ')}` : '';
    lines.push(`- [${rec.registry_label}] ${fullName} (id=${rec.id})${suffix}`);
    lines.push(`  ${rec.detail_url}`);
  }
  lines.push(`Note: ${result.access_note}`);
  lines.push(`Membership info: ${result.membership_url}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

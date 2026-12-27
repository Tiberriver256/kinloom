import { CliValidationError } from '../../../../errors.js';
import {
  getBooleanOption,
  getNumberOption,
  getStringOption,
  parseCommandArgsOrHelp,
} from '../../runtime/args.js';
import { CacheHitTracker } from '../../runtime/cache.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  CHECK_PARSE_SPEC,
  DIRECTORY_PARSE_SPEC,
  FULLTEXT_PARSE_SPEC,
  renderCheckHelp,
  renderDirectoryHelp,
  renderFulltextHelp,
  renderSearchHelp,
  renderUrlsHelp,
  SEARCH_PARSE_SPEC,
  URLS_PARSE_SPEC,
} from './cliSpecs.js';
import {
  buildIaYearbookQuery,
  buildTexasYearbookQuery,
  buildYearbookUrls,
  evaluateYearbookCandidate,
  resolveJurisdiction,
  resolveYearBounds,
} from './domain.js';
import { filterDirectoryEntries, filterFulltextHits } from './parsers.js';
import {
  cachedAncestorHuntIndex,
  cachedAncestorHuntStateDirectory,
  cachedIaYearbookFulltext,
  cachedIaYearbookSearch,
  cachedTexasYearbookSearch,
  getYearbooksCacheDir,
  resolveYearbooksTtlHours,
} from './transport.js';
import {
  DEFAULT_IA_FULLTEXT_COLLECTION,
  type YearbookRole,
  type YearbookSearchHit,
  type YearbookSearchSourceOption,
  type YearbookUrlResource,
} from './types.js';

function parseSearchSourceOption(value: string | undefined): YearbookSearchSourceOption {
  if (value === 'ia' || value === 'texas') {
    return value;
  }
  return 'all';
}

function parseRoleOption(value: string | undefined): YearbookRole {
  if (value === 'college' || value === 'faculty') {
    return value;
  }
  return 'student';
}

export async function runDirectory(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, DIRECTORY_PARSE_SPEC, renderDirectoryHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const rawState = getStringOption(parsed, 'state');
  const city = getStringOption(parsed, 'city');
  const school = getStringOption(parsed, 'school');
  const limit = getNumberOption(parsed, 'limit') ?? 50;
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveYearbooksTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);
  const cacheDir = getYearbooksCacheDir(ctx);

  if (!rawState?.trim()) {
    const { value: indexData, cacheHit } = await cachedAncestorHuntIndex(ctx, {
      cacheDir,
      ttlHours,
      refresh,
    });
    const needle = (school ?? city ?? '').trim().toLowerCase();
    const filtered = needle
      ? indexData.states.filter(
          (item) =>
            item.label.toLowerCase().includes(needle) ||
            (item.state_code?.toLowerCase().includes(needle) ?? false) ||
            item.url.toLowerCase().includes(needle)
        )
      : [...indexData.states];
    const shown = filtered.slice(0, limit);

    const payload = {
      source_url: indexData.source_url,
      total_states: indexData.states.length,
      total_matched: filtered.length,
      returned: shown.length,
      states: shown,
      cache_hit: cacheHit,
    };

    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload), cacheHit };
    }

    const marker = cacheHit ? ' [cache]' : '';
    const lines: string[] = [
      `The Ancestor Hunt yearbook directories (${shown.length} of ${filtered.length} states/provinces)${marker}`,
      `Source: ${indexData.source_url}`,
    ];
    for (const item of shown) {
      const codePrefix = item.state_code ? `[${item.state_code}] ` : '';
      lines.push(`- ${codePrefix}${item.label} | ${item.url}`);
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
  }

  const jurisdiction = resolveJurisdiction(rawState);
  const { value: stateData, cacheHit } = await cachedAncestorHuntStateDirectory(ctx, {
    cacheDir,
    jurisdiction,
    ttlHours,
    refresh,
  });
  const filtered = filterDirectoryEntries(stateData.entries, { city, school });
  const shown = filtered.slice(0, limit);

  const payload = {
    source_url: stateData.source_url,
    state: stateData.state_code,
    state_name: stateData.state_name,
    filters: {
      ...(city?.trim() ? { city: city.trim() } : {}),
      ...(school?.trim() ? { school: school.trim() } : {}),
    },
    total_indexed: stateData.entries.length,
    total_matched: filtered.length,
    returned: shown.length,
    entries: shown,
    cache_hit: cacheHit,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload), cacheHit };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `${stateData.state_name} (${stateData.state_code}) yearbooks directory: showing ${shown.length} of ${filtered.length} matching links (${stateData.entries.length} indexed)${marker}`,
    `Source: ${stateData.source_url}`,
  ];
  if (shown.length === 0) {
    lines.push('No matching yearbook links found for the provided filters.');
  } else {
    for (const entry of shown) {
      const cityTag = entry.city ? `${entry.city} — ` : '';
      lines.push(`- ${cityTag}${entry.label} [${entry.archive}]`);
      lines.push(`  ${entry.url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export async function runSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, SEARCH_PARSE_SPEC, renderSearchHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const queryText = parsed.positionals.join(' ').trim();
  const school = getStringOption(parsed, 'school')?.trim() || undefined;
  const city = getStringOption(parsed, 'city')?.trim() || undefined;
  const rawState = getStringOption(parsed, 'state')?.trim() || undefined;
  const jurisdiction = rawState ? resolveJurisdiction(rawState) : undefined;

  if (!queryText && !school && !city && !jurisdiction) {
    throw new CliValidationError(
      'Provide a search query or at least one of --school, --city, or --state. Run `kinloom yearbooks search --help`.'
    );
  }

  const source = parseSearchSourceOption(getStringOption(parsed, 'source'));
  const rows = getNumberOption(parsed, 'rows') ?? 20;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveYearbooksTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);
  const cacheDir = getYearbooksCacheDir(ctx);

  const bounds = resolveYearBounds({
    yearFrom: getNumberOption(parsed, 'yearFrom'),
    yearTo: getNumberOption(parsed, 'yearTo'),
    birthYear: getNumberOption(parsed, 'birthYear'),
  });

  const queryIa = source === 'ia' || source === 'all';
  const queryTexas = source === 'texas' || (source === 'all' && jurisdiction?.code === 'TX');

  const cacheTracker = new CacheHitTracker();
  const hits: YearbookSearchHit[] = [];
  const sourcesQueried: string[] = [];
  const sourceQueries: Record<string, string> = {};
  const totals: Record<string, number> = {};
  const notes: string[] = [];

  if (queryIa) {
    const iaQuery = buildIaYearbookQuery({
      query: queryText || undefined,
      school,
      city,
      state: jurisdiction,
      yearFrom: bounds.yearFrom,
      yearTo: bounds.yearTo,
    });
    const { value: iaData, cacheHit } = await cachedIaYearbookSearch(ctx, {
      cacheDir,
      query: iaQuery,
      rows,
      page,
      ttlHours,
      refresh,
    });
    cacheTracker.note(cacheHit);
    sourcesQueried.push('internet-archive');
    sourceQueries['internet_archive'] = iaQuery;
    totals['internet_archive'] = iaData.total;
    if (jurisdiction) {
      const kept = iaData.hits.filter((hit) => !hit.state || hit.state === jurisdiction.code);
      const excludedCount = iaData.hits.length - kept.length;
      if (excludedCount > 0) {
        notes.push(
          `Excluded ${excludedCount} Internet Archive hit(s) whose parsed location did not match ${jurisdiction.code}.`
        );
      }
      hits.push(...kept);
    } else {
      hits.push(...iaData.hits);
    }
  }

  if (queryTexas) {
    const txQuery = buildTexasYearbookQuery({
      query: queryText || undefined,
      school,
      city,
    });
    const { value: txData, cacheHit } = await cachedTexasYearbookSearch(ctx, {
      cacheDir,
      query: txQuery,
      page,
      yearFrom: bounds.yearFrom,
      yearTo: bounds.yearTo,
      ttlHours,
      refresh,
    });
    cacheTracker.note(cacheHit);
    sourcesQueried.push('portal-to-texas-history');
    sourceQueries['portal_to_texas_history'] = txQuery;
    totals['portal_to_texas_history'] = txData.total;
    hits.push(...txData.hits.slice(0, rows));
  }

  if (jurisdiction?.code === 'NC') {
    notes.push(
      'DigitalNC (lib.digitalnc.org) is WAF-protected and is not scraped; run `kinloom yearbooks urls --state NC` or `kinloom yearbooks directory --state NC` for browser links.'
    );
  }

  const allCached = cacheTracker.allHits() ?? false;
  const payload = {
    sources_queried: sourcesQueried,
    queries: sourceQueries,
    totals,
    returned: hits.length,
    ...(bounds.expectedGraduationYear !== undefined
      ? {
          expected_graduation_year: bounds.expectedGraduationYear,
          attendance_window: bounds.attendanceWindow,
        }
      : {}),
    ...(bounds.yearFrom !== undefined ? { year_from: bounds.yearFrom } : {}),
    ...(bounds.yearTo !== undefined ? { year_to: bounds.yearTo } : {}),
    hits,
    ...(notes.length > 0 ? { notes } : {}),
    cache_hit: allCached,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload), cacheHit: allCached };
  }

  const marker = allCached ? ' [cache]' : '';
  const lines: string[] = [
    `Yearbooks search (${sourcesQueried.join(', ')}): ${hits.length} hit(s) returned${marker}`,
  ];
  if (bounds.expectedGraduationYear !== undefined && bounds.attendanceWindow) {
    lines.push(
      `Expected high-school window: ${bounds.attendanceWindow.from}-${bounds.attendanceWindow.to} (expected_graduation_year: ${bounds.expectedGraduationYear})`
    );
  }
  for (const hit of hits) {
    const yearStr = hit.year || 'n.d.';
    const locationStr = hit.location ? ` [${hit.location}]` : '';
    const creatorStr = hit.creator ? ` | ${hit.creator}` : '';
    lines.push(`- [${hit.source}] ${hit.title} (${yearStr})${locationStr}${creatorStr}`);
    lines.push(`  ${hit.id} | ${hit.url}`);
    if (hit.followup_hint) {
      lines.push(`  Next: ${hit.followup_hint}`);
    }
  }
  if (hits.length === 0) {
    lines.push(
      'No yearbook records matched. Try broader school/city terms or `kinloom yearbooks directory`.'
    );
  }
  for (const note of notes) {
    lines.push(`Note: ${note}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit: allCached };
}

export async function runFulltext(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, FULLTEXT_PARSE_SPEC, renderFulltextHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const userQuery = parsed.positionals.join(' ').trim();
  if (!userQuery) {
    throw new CliValidationError('Provide a non-empty full-text search query.');
  }

  const school = getStringOption(parsed, 'school')?.trim() || undefined;
  const city = getStringOption(parsed, 'city')?.trim() || undefined;
  const rawState = getStringOption(parsed, 'state')?.trim() || undefined;
  const jurisdiction = rawState ? resolveJurisdiction(rawState) : undefined;
  const collection = getStringOption(parsed, 'collection')?.trim() || DEFAULT_IA_FULLTEXT_COLLECTION;
  if (!/^[A-Za-z0-9_.-]+$/.test(collection)) {
    throw new CliValidationError(
      `Invalid Internet Archive collection '${collection}'. Use letters, digits, hyphens, dots, or underscores.`
    );
  }
  const rows = getNumberOption(parsed, 'rows') ?? 15;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveYearbooksTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);
  const cacheDir = getYearbooksCacheDir(ctx);

  const bounds = resolveYearBounds({
    yearFrom: getNumberOption(parsed, 'yearFrom'),
    yearTo: getNumberOption(parsed, 'yearTo'),
    birthYear: getNumberOption(parsed, 'birthYear'),
  });

  const hasLocalFilters = Boolean(
    school || city || jurisdiction || bounds.yearFrom !== undefined || bounds.yearTo !== undefined
  );
  const fetchRows = hasLocalFilters ? Math.min(100, Math.max(rows * 3, 50)) : rows;

  const { value: data, cacheHit } = await cachedIaYearbookFulltext(ctx, {
    cacheDir,
    userQuery,
    collection,
    rows: fetchRows,
    page,
    ttlHours,
    refresh,
  });

  const matchedHits = filterFulltextHits(data.hits, {
    school,
    city,
    state: jurisdiction,
    yearFrom: bounds.yearFrom,
    yearTo: bounds.yearTo,
  });
  const shownHits = matchedHits.slice(0, rows);

  const payload = {
    query: data.query,
    collection: data.collection,
    metadata_filter: data.metadata_filter,
    total: data.total,
    returned: shownHits.length,
    page: data.page,
    rows,
    ...(hasLocalFilters
      ? {
          local_filters: {
            ...(school ? { school } : {}),
            ...(city ? { city } : {}),
            ...(jurisdiction ? { state: jurisdiction.code } : {}),
            ...(bounds.yearFrom !== undefined ? { year_from: bounds.yearFrom } : {}),
            ...(bounds.yearTo !== undefined ? { year_to: bounds.yearTo } : {}),
          },
        }
      : {}),
    ...(bounds.expectedGraduationYear !== undefined
      ? {
          expected_graduation_year: bounds.expectedGraduationYear,
          attendance_window: bounds.attendanceWindow,
        }
      : {}),
    hits: shownHits,
    cache_hit: cacheHit,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload), cacheHit };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `${data.total} yearbook full-text OCR match(es) for '${data.query}' in collection '${data.collection}' (showing ${shownHits.length})${marker}`,
  ];
  if (bounds.expectedGraduationYear !== undefined && bounds.attendanceWindow) {
    lines.push(
      `Expected high-school window: ${bounds.attendanceWindow.from}-${bounds.attendanceWindow.to} (expected_graduation_year: ${bounds.expectedGraduationYear})`
    );
  }
  for (const hit of shownHits) {
    const yearStr = hit.year || 'n.d.';
    const locationStr = hit.location ? ` [${hit.location}]` : '';
    lines.push(`- ${hit.identifier} | ${hit.title} (${yearStr})${locationStr} | ${hit.url}`);
    if (hit.snippet) {
      lines.push(`  OCR: ${hit.snippet}`);
    }
    lines.push(`  Inspect: ${hit.lookup_hint}  |  ${hit.page_hint}`);
  }
  if (shownHits.length === 0) {
    lines.push('No OCR full-text matches found in Internet Archive yearbooks.');
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export function runCheck(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const argResult = parseCommandArgsOrHelp(argv, CHECK_PARSE_SPEC, renderCheckHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const birthYear = getNumberOption(parsed, 'birthYear') ?? 0;
  const year = getNumberOption(parsed, 'year') ?? 0;
  const role = parseRoleOption(getStringOption(parsed, 'role'));
  const failOnConflict = getBooleanOption(parsed, 'failOnConflict');
  const asJson = getBooleanOption(parsed, 'asJson');

  const result = evaluateYearbookCandidate({
    birthYear,
    year,
    expectedState: getStringOption(parsed, 'expectedState'),
    expectedCity: getStringOption(parsed, 'expectedCity'),
    expectedCounty: getStringOption(parsed, 'expectedCounty'),
    candidateState: getStringOption(parsed, 'candidateState'),
    candidateCity: getStringOption(parsed, 'candidateCity'),
    candidateCounty: getStringOption(parsed, 'candidateCounty'),
    school: getStringOption(parsed, 'school'),
    role,
  });

  const exitCode = failOnConflict && result.verdict === 'CONFLICT' ? 1 : 0;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines: string[] = [
    `Verdict: ${result.verdict} (role: ${result.role})`,
    `Age in ${result.yearbook_year}: ${result.age_in_year} (born ${result.birth_year})`,
    `Implied class standing: ${result.implied_class_standing}`,
    `Expected high-school window: ${result.expected_high_school_window.from}-${result.expected_high_school_window.to} (expected graduation: ${result.expected_graduation_year})`,
  ];
  if (result.school) {
    lines.push(`Candidate school: ${result.school}`);
  }
  if (result.findings.length === 0) {
    lines.push('Findings: none (age and supplied geography are consistent).');
  } else {
    lines.push('Findings:');
    for (const finding of result.findings) {
      lines.push(`- [${finding.severity.toUpperCase()}] ${finding.code}: ${finding.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatUrlGroup(heading: string, items: readonly YearbookUrlResource[]): string[] {
  const lines: string[] = [`${heading}:`];
  for (const item of items) {
    const tag = item.highlighted ? ' [highlighted]' : '';
    lines.push(`- ${item.name}${tag}`);
    lines.push(`  ${item.url}`);
    lines.push(`  ${item.note}`);
  }
  return lines;
}

export function runUrls(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const argResult = parseCommandArgsOrHelp(argv, URLS_PARSE_SPEC, renderUrlsHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const asJson = getBooleanOption(parsed, 'asJson');
  const result = buildYearbookUrls({
    school: getStringOption(parsed, 'school'),
    city: getStringOption(parsed, 'city'),
    state: getStringOption(parsed, 'state'),
    name: getStringOption(parsed, 'name'),
    yearFrom: getNumberOption(parsed, 'yearFrom'),
    yearTo: getNumberOption(parsed, 'yearTo'),
  });

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const sections: string[] = [
    ...formatUrlGroup('National Open-Access Archives & Indexes', result.national_open_access),
    '',
    ...formatUrlGroup('State & Regional Open Archives', result.state_regional_open_access),
    '',
    ...formatUrlGroup('Open-Source Dataset (Code & Research)', result.open_source_datasets),
    '',
    ...formatUrlGroup('Commercial / Closed Platforms (Separate Category)', result.commercial_closed_note),
  ];
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, sections.join('\n')) };
}

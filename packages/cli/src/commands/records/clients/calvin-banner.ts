import { CliValidationError } from '../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
  resolveSubcommandAlias,
} from '../runtime/args.js';
import { assertSafeUrl, DEFAULT_USER_AGENT, httpRequest, type UrlSecurityPolicy } from '../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../runtime/parse.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const CALVIN_BANNER_INDEX_URL = 'https://www.calvin.edu/hh/Banner/Banner.htm';
export const CALVIN_BANNER_CANONICAL_URL = 'https://library.calvin.edu/hh/genealogy/announcements-banner';
export const CALVIN_BANNER_ALLOWED_HOSTS = ['www.calvin.edu', 'calvin.edu', 'library.calvin.edu'] as const;

export const CALVIN_BANNER_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: CALVIN_BANNER_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

const HTTP_RETRY_DEFAULTS = {
  maxAttempts: 3,
  baseBackoffMs: 250,
  maxRetryAfterMs: 5_000,
  timeoutMs: 15_000,
  rejectAntiBotChallenge: true,
} as const;

export interface CalvinBannerPdfEntry {
  readonly label: string;
  readonly url: string;
  readonly year_start: number;
  readonly year_end: number;
  readonly surname_start: string;
  readonly surname_end: string;
  readonly full_alphabet: boolean;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  list: 'index',
  match: 'match-pdfs',
  pdfs: 'match-pdfs',
};

const INDEX_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'year',
    kind: 'string',
    flags: ['--year', '-y'],
    metavar: 'YYYY',
    help: 'Filter PDFs covering year.',
  },
  {
    key: 'from',
    kind: 'string',
    flags: ['--from'],
    metavar: 'YYYY',
    help: 'Filter PDFs overlapping >= YYYY.',
  },
  { key: 'to', kind: 'string', flags: ['--to'], metavar: 'YYYY', help: 'Filter PDFs overlapping <= YYYY.' },
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname', '-s'],
    metavar: 'NAME',
    help: 'Filter PDFs covering an exact surname.',
  },
  {
    key: 'letter',
    kind: 'string',
    flags: ['--letter', '-l'],
    metavar: 'PREFIX',
    help: 'Filter PDFs overlapping a surname letter or prefix (e.g. H or Sch).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 200,
    default: 50,
    metavar: 'N',
    help: 'Maximum PDF entries to return (1..200, default: 50).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const MATCH_PDFS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname', '-s'],
    metavar: 'NAME',
    help: 'Surname to match against Banner index letter ranges.',
  },
  {
    key: 'year',
    kind: 'string',
    flags: ['--year', '-y'],
    metavar: 'YYYY',
    help: '4-digit year to match against Banner index year spans.',
  },
  { key: 'from', kind: 'string', flags: ['--from'], metavar: 'YYYY', help: 'Optional start year (YYYY).' },
  { key: 'to', kind: 'string', flags: ['--to'], metavar: 'YYYY', help: 'Optional end year (YYYY).' },
  {
    key: 'allYears',
    kind: 'boolean',
    flags: ['--all-years'],
    help: 'Match all indexed years for the surname.',
  },
  {
    key: 'urlsOnly',
    kind: 'boolean',
    flags: ['--urls-only'],
    help: 'Print one matched PDF URL per line (ready to pipe into kinloom records pdf-grep).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 200,
    default: 50,
    metavar: 'N',
    help: 'Maximum matched PDFs to return (1..200, default: 50).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const INDEX_SPEC: CommandParseSpec = { options: INDEX_OPTIONS, allowPositionals: false };
const MATCH_PDFS_SPEC: CommandParseSpec = { options: MATCH_PDFS_OPTIONS, allowPositionals: true };

export function renderCalvinBannerRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom calvin-banner <command> [options]',
    summary:
      'List and deterministically match Calvin University Heritage Hall "The Banner" obituary and marriage index PDFs.',
    subcommands: [
      {
        name: 'index',
        summary: 'List and filter indexed Banner PDFs by year range and surname letter range.',
      },
      {
        name: 'match-pdfs',
        summary: 'Select exact Banner PDF URLs covering a surname and year for kinloom records pdf-grep.',
      },
    ],
  });
}

export function normalizeBannerSurnameKey(raw: string): string {
  const folded = raw
    .replace(/[øØ]/g, 'o')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe')
    .replace(/ß/g, 'ss')
    .replace(/[đĐ]/g, 'd')
    .replace(/[łŁ]/g, 'l')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  return folded;
}

export function surnameMatchesBannerRange(surname: string, rangeStart: string, rangeEnd: string): boolean {
  const key = normalizeBannerSurnameKey(surname);
  const start = normalizeBannerSurnameKey(rangeStart);
  const end = normalizeBannerSurnameKey(rangeEnd);
  if (!key || !start || !end || start > end) {
    return false;
  }
  const upperSlice = key.slice(0, end.length);
  return key >= start && upperSlice <= end;
}

export function prefixOverlapsBannerRange(prefix: string, rangeStart: string, rangeEnd: string): boolean {
  const p = normalizeBannerSurnameKey(prefix);
  const start = normalizeBannerSurnameKey(rangeStart);
  const end = normalizeBannerSurnameKey(rangeEnd);
  if (!p || !start || !end || start > end) {
    return false;
  }
  const startPrefix = start.slice(0, p.length);
  const pEndSlice = p.slice(0, end.length);
  return startPrefix <= p && pEndSlice <= end;
}

function parseYearOption(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected 4-digit YYYY).`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 1800 || parsed > 2100) {
    throw new CliValidationError(`Invalid ${flag} year '${raw}' (expected 1800..2100).`);
  }
  return parsed;
}

function parseBannerLabelMetadata(candidateText: string): {
  readonly yearStart: number;
  readonly yearEnd: number;
  readonly surnameStart: string;
  readonly surnameEnd: string;
  readonly fullAlphabet: boolean;
} | null {
  const cleaned = candidateText
    .replace(/\.pdf$/i, '')
    .replace(/\bpdf\b/gi, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const yearMatch = /\b(1[89]\d{2}|20\d{2})(?:\s*[-–—]\s*(1[89]\d{2}|20\d{2}))?\b/.exec(cleaned);
  if (!yearMatch?.[1]) {
    return null;
  }
  const y1 = Number.parseInt(yearMatch[1], 10);
  const y2 = yearMatch[2] ? Number.parseInt(yearMatch[2], 10) : y1;
  const yearStart = Math.min(y1, y2);
  const yearEnd = Math.max(y1, y2);

  const afterYear = cleaned.slice(yearMatch.index + yearMatch[0].length).trim();
  const rangeMatch = /\b([A-Za-z]{1,8})\s*[-–—]\s*([A-Za-z]{1,8})\b/.exec(afterYear);
  if (rangeMatch?.[1] && rangeMatch[2]) {
    const startNorm = normalizeBannerSurnameKey(rangeMatch[1]);
    const endNorm = normalizeBannerSurnameKey(rangeMatch[2]);
    if (startNorm && endNorm && startNorm <= endNorm) {
      return {
        yearStart,
        yearEnd,
        surnameStart: rangeMatch[1],
        surnameEnd: rangeMatch[2],
        fullAlphabet: startNorm === 'a' && endNorm === 'z',
      };
    }
  }

  return {
    yearStart,
    yearEnd,
    surnameStart: 'A',
    surnameEnd: 'Z',
    fullAlphabet: true,
  };
}

function decodeBasenameSafe(pathname: string): string {
  const rawBase = pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(rawBase);
  } catch {
    return rawBase;
  }
}

export function parseCalvinBannerIndexHtml(
  html: string,
  baseUrl: string = CALVIN_BANNER_INDEX_URL
): readonly CalvinBannerPdfEntry[] {
  if (!html.trim()) {
    throw new RecordRuntimeError('Calvin Heritage Hall Banner index returned an empty response body.');
  }

  const $ = loadHtml(html);
  const seenUrls = new Set<string>();
  const entries: CalvinBannerPdfEntry[] = [];

  $('a[href]').each((_idx, el) => {
    const rawHref = $(el).attr('href')?.trim() ?? '';
    if (!rawHref || rawHref.startsWith('#') || /^(?:javascript|mailto|tel|data):/i.test(rawHref)) {
      return;
    }

    let resolved: URL;
    try {
      resolved = assertSafeUrl(new URL(rawHref, baseUrl).toString(), CALVIN_BANNER_URL_POLICY);
    } catch {
      return;
    }

    const linkText = collapseWhitespace($(el).text());
    const pathnameLower = resolved.pathname.toLowerCase();
    const isDirectPdf = pathnameLower.endsWith('.pdf');
    const isLibGuidesDownload =
      pathnameLower.endsWith('/ld.php') &&
      resolved.searchParams.has('content_id') &&
      (/\bpdf\b/i.test(linkText) || /\b(?:1[89]\d{2}|20\d{2})\b/.test(linkText));

    if (!isDirectPdf && !isLibGuidesDownload) {
      return;
    }

    const canonicalUrl = resolved.toString();
    if (seenUrls.has(canonicalUrl)) {
      return;
    }

    const fileBasename = isDirectPdf ? decodeBasenameSafe(resolved.pathname) : '';
    const meta = parseBannerLabelMetadata(linkText) ?? parseBannerLabelMetadata(fileBasename);
    if (!meta) {
      return;
    }

    seenUrls.add(canonicalUrl);
    const label = linkText || fileBasename || `${meta.yearStart}-${meta.yearEnd}`;

    entries.push({
      label,
      url: canonicalUrl,
      year_start: meta.yearStart,
      year_end: meta.yearEnd,
      surname_start: meta.surnameStart,
      surname_end: meta.surnameEnd,
      full_alphabet: meta.fullAlphabet,
    });
  });

  if (entries.length === 0) {
    const bodyText = collapseWhitespace($.root().text());
    if (!/the\s+banner|heritage\s+hall|calvin/i.test(bodyText)) {
      throw new RecordRuntimeError(
        'Calvin Heritage Hall Banner index returned an unrecognized HTML response.'
      );
    }
  }

  entries.sort(
    (a, b) =>
      a.year_start - b.year_start ||
      a.year_end - b.year_end ||
      normalizeBannerSurnameKey(a.surname_start).localeCompare(normalizeBannerSurnameKey(b.surname_start)) ||
      normalizeBannerSurnameKey(a.surname_end).localeCompare(normalizeBannerSurnameKey(b.surname_end)) ||
      a.url.localeCompare(b.url)
  );

  return entries;
}

export function filterBannerEntries(
  entries: readonly CalvinBannerPdfEntry[],
  filters: {
    readonly fromYear?: number | undefined;
    readonly toYear?: number | undefined;
    readonly surname?: string | undefined;
    readonly letter?: string | undefined;
    readonly limit?: number | undefined;
  }
): readonly CalvinBannerPdfEntry[] {
  const filtered = entries.filter((entry) => {
    if (filters.fromYear !== undefined && entry.year_end < filters.fromYear) {
      return false;
    }
    if (filters.toYear !== undefined && entry.year_start > filters.toYear) {
      return false;
    }
    if (filters.surname !== undefined) {
      if (
        !entry.full_alphabet &&
        !surnameMatchesBannerRange(filters.surname, entry.surname_start, entry.surname_end)
      ) {
        return false;
      }
    }
    if (filters.letter !== undefined) {
      if (
        !entry.full_alphabet &&
        !prefixOverlapsBannerRange(filters.letter, entry.surname_start, entry.surname_end)
      ) {
        return false;
      }
    }
    return true;
  });

  return filters.limit !== undefined ? filtered.slice(0, filters.limit) : filtered;
}

async function fetchCalvinBannerIndex(
  ctx: RecordCommandContext
): Promise<{ readonly sourceUrl: string; readonly entries: readonly CalvinBannerPdfEntry[] }> {
  const resp = await httpRequest(CALVIN_BANNER_INDEX_URL, {
    ...HTTP_RETRY_DEFAULTS,
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html' },
    urlPolicy: CALVIN_BANNER_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const entries = parseCalvinBannerIndexHtml(resp.bytes.toString('utf8'), resp.url);
  return { sourceUrl: resp.url, entries };
}

function resolveYearWindow(options: {
  readonly year?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}): { readonly fromYear: number | undefined; readonly toYear: number | undefined } {
  const singleYear = parseYearOption(options.year, '--year');
  const fromYear = parseYearOption(options.from, '--from') ?? singleYear;
  const toYear = parseYearOption(options.to, '--to') ?? singleYear;
  if (fromYear !== undefined && toYear !== undefined && fromYear > toYear) {
    throw new CliValidationError(`Invalid year range: --from (${fromYear}) must be <= --to (${toYear}).`);
  }
  return { fromYear, toYear };
}

function validateSurnameInput(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!normalizeBannerSurnameKey(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${raw}' (must contain alphabetic characters).`);
  }
  return trimmed;
}

async function runBannerIndex(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, INDEX_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom calvin-banner index [--year YYYY] [--from YYYY] [--to YYYY] [--surname NAME] [--letter PREFIX] [--limit N] [--json]',
          summary: 'List and filter Calvin Heritage Hall "The Banner" indexed PDFs.',
          options: INDEX_OPTIONS,
        })
      ),
    };
  }

  const { fromYear, toYear } = resolveYearWindow({
    year: getStringOption(parsed, 'year'),
    from: getStringOption(parsed, 'from'),
    to: getStringOption(parsed, 'to'),
  });
  const surname = validateSurnameInput(getStringOption(parsed, 'surname'), '--surname');
  const letter = validateSurnameInput(getStringOption(parsed, 'letter'), '--letter');
  const limit = Number(getNumberOption(parsed, 'limit'));
  const asJson = getBooleanOption(parsed, 'asJson');

  const { sourceUrl, entries } = await fetchCalvinBannerIndex(ctx);
  const matched = filterBannerEntries(entries, { fromYear, toYear, surname, letter, limit });

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'calvin-banner',
        index_url: CALVIN_BANNER_INDEX_URL,
        resolved_url: sourceUrl,
        total_indexed: entries.length,
        count: matched.length,
        filters: {
          from_year: fromYear ?? null,
          to_year: toYear ?? null,
          surname: surname ?? null,
          letter: letter ?? null,
        },
        pdfs: matched,
      }),
    };
  }

  const lines: string[] = [
    `Calvin Heritage Hall "The Banner" Index: ${matched.length} of ${entries.length} PDF(s)`,
  ];
  for (const item of matched) {
    const alpha = item.full_alphabet ? 'A-Z' : `${item.surname_start}-${item.surname_end}`;
    lines.push(`- ${item.year_start}-${item.year_end} [${alpha}] ${item.label}`);
    lines.push(`  ${item.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runBannerMatchPdfs(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, MATCH_PDFS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom calvin-banner match-pdfs --surname <NAME> --year <YYYY> [--from YYYY] [--to YYYY] [--all-years] [--urls-only] [--json]',
          summary:
            'Deterministically select exact Banner index PDF URLs covering a surname and year for kinloom records pdf-grep.',
          options: MATCH_PDFS_OPTIONS,
        })
      ),
    };
  }

  const rawSurname = getStringOption(parsed, 'surname') ?? parsed.positionals[0];
  const surname = validateSurnameInput(rawSurname, '--surname');
  if (!surname) {
    throw new CliValidationError(
      'Missing required --surname. Example: kinloom calvin-banner match-pdfs --surname Mercer --year 1950'
    );
  }

  const allYears = getBooleanOption(parsed, 'allYears');
  const { fromYear, toYear } = resolveYearWindow({
    year: getStringOption(parsed, 'year'),
    from: getStringOption(parsed, 'from'),
    to: getStringOption(parsed, 'to'),
  });

  if (!allYears && fromYear === undefined && toYear === undefined) {
    throw new CliValidationError(
      'Missing required --year (or pass --from/--to or --all-years). Example: kinloom calvin-banner match-pdfs --surname Mercer --year 1950'
    );
  }

  const urlsOnly = getBooleanOption(parsed, 'urlsOnly');
  const limit = Number(getNumberOption(parsed, 'limit'));
  const asJson = getBooleanOption(parsed, 'asJson');

  const { sourceUrl, entries } = await fetchCalvinBannerIndex(ctx);
  const matches = filterBannerEntries(entries, {
    fromYear: allYears ? undefined : fromYear,
    toYear: allYears ? undefined : toYear,
    surname,
    limit,
  });

  const pdfGrepCommands = matches.map(
    (entry) => `kinloom records pdf-grep ${JSON.stringify(entry.url)} -i --pattern ${JSON.stringify(surname)}`
  );

  if (urlsOnly) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(ctx.io, matches.map((m) => m.url).join('\n')),
    };
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'calvin-banner',
        index_url: CALVIN_BANNER_INDEX_URL,
        resolved_url: sourceUrl,
        surname,
        normalized_surname: normalizeBannerSurnameKey(surname),
        from_year: allYears ? null : (fromYear ?? null),
        to_year: allYears ? null : (toYear ?? null),
        count: matches.length,
        matches,
        pdf_grep_commands: pdfGrepCommands,
      }),
    };
  }

  const yearLabel = allYears
    ? 'all years'
    : fromYear === toYear && fromYear !== undefined
      ? String(fromYear)
      : `${fromYear ?? '..'}-${toYear ?? '..'}`;
  const lines: string[] = [
    `Calvin Banner PDF matches for "${surname}" (${yearLabel}): ${matches.length} PDF(s)`,
  ];
  for (const item of matches) {
    const alpha = item.full_alphabet ? 'A-Z' : `${item.surname_start}-${item.surname_end}`;
    lines.push(`- ${item.year_start}-${item.year_end} [${alpha}] ${item.label}`);
    lines.push(`  ${item.url}`);
  }
  if (pdfGrepCommands.length > 0) {
    lines.push(`Next step: ${pdfGrepCommands[0]}`);
  } else if (entries.length > 0) {
    const minYear = entries[0]?.year_start;
    const maxYear = Math.max(...entries.map((e) => e.year_end));
    lines.push(`No matching Banner PDF found (indexed span: ${minYear}-${maxYear}).`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runCalvinBannerCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderCalvinBannerRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'index':
        return await runBannerIndex(rest, ctx);
      case 'match-pdfs':
        return await runBannerMatchPdfs(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom calvin-banner --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};

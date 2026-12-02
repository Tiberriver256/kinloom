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
import { DEFAULT_USER_AGENT, httpRequest, type UrlSecurityPolicy } from '../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../runtime/parse.js';
import { detectBotChallengeHtml, handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';
import { ADVANCED_SEARCH, IA_URL_POLICY, itemUrl } from './archiveOrg/types.js';

const PUBLIC_HTTPS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  blockPrivateIps: true,
};

export interface ObituaryPageMetadata {
  readonly url: string;
  readonly title: string | null;
  readonly person_name: string | null;
  readonly birth_date: string | null;
  readonly death_date: string | null;
  readonly excerpt: string | null;
  readonly image_urls: readonly string[];
}

export interface ObituarySearchHit {
  readonly identifier: string;
  readonly title: string;
  readonly date: string | null;
  readonly creator: string | null;
  readonly url: string;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  fetch: 'inspect',
  parse: 'inspect',
  url: 'urls',
};

const INSPECT_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Person name or obituary query.',
  },
  { key: 'year', kind: 'string', flags: ['--year'], metavar: 'YYYY', help: 'Optional 4-digit year filter.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum open memorial texts to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const URLS_OPTIONS: readonly OptionSpec[] = [
  { key: 'city', kind: 'string', flags: ['--city'], metavar: 'CITY', help: 'Optional city.' },
  { key: 'state', kind: 'string', flags: ['--state'], metavar: 'STATE', help: 'Optional state.' },
  { key: 'year', kind: 'string', flags: ['--year'], metavar: 'YYYY', help: 'Optional death year.' },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const INSPECT_SPEC: CommandParseSpec = {
  options: INSPECT_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: '<url>',
};
const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const URLS_SPEC: CommandParseSpec = {
  options: URLS_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  positionalLabel: '<name>',
};

export function renderObituariesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom obituaries <command> [options]',
    summary: 'Inspect open public funeral-home memorial pages and search public obituary texts.',
    subcommands: [
      {
        name: 'inspect',
        summary:
          'Extract title, dates, excerpt, and portrait URLs from a public memorial URL (aliases: fetch, parse).',
      },
      { name: 'search', summary: 'Search open public obituary and memorial texts on Internet Archive.' },
      {
        name: 'urls',
        summary:
          'Build offline public obituary search links across funeral-home and newspaper portals (alias: url).',
      },
    ],
  });
}

function collectJsonLdNodes(value: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonLdNodes(item, out);
    }
    return;
  }
  if (!isPlainRecord(value)) {
    return;
  }
  out.push(value);
  if (Array.isArray(value['@graph'])) {
    collectJsonLdNodes(value['@graph'], out);
  }
  if (isPlainRecord(value['mainEntity'])) {
    collectJsonLdNodes(value['mainEntity'], out);
  }
}

function extractImageUrlsFromJsonLd(rawImage: unknown, baseUrl: string, images: Set<string>): void {
  if (typeof rawImage === 'string' && rawImage.trim()) {
    try {
      images.add(new URL(rawImage.trim(), baseUrl).toString());
    } catch {
      // Ignore malformed relative URLs.
    }
    return;
  }
  if (Array.isArray(rawImage)) {
    for (const item of rawImage) {
      extractImageUrlsFromJsonLd(item, baseUrl, images);
    }
    return;
  }
  if (isPlainRecord(rawImage) && typeof rawImage['url'] === 'string') {
    extractImageUrlsFromJsonLd(rawImage['url'], baseUrl, images);
  }
}

export function parseObituaryPageHtml(html: string, pageUrl: string): ObituaryPageMetadata {
  const $ = loadHtml(html);
  const images = new Set<string>();

  let personName: string | null = null;
  let birthDate: string | null = null;
  let deathDate: string | null = null;
  let ldDescription: string | null = null;

  $('script[type="application/ld+json"]').each((_idx, el) => {
    const raw = $(el).text().trim();
    if (!raw) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return;
    }
    const nodes: Record<string, unknown>[] = [];
    collectJsonLdNodes(parsed, nodes);
    for (const node of nodes) {
      const nodeType = String(node['@type'] ?? '').toLowerCase();
      if (nodeType.includes('person')) {
        if (!personName && typeof node['name'] === 'string' && node['name'].trim()) {
          personName = collapseWhitespace(node['name']);
        }
        if (!birthDate && typeof node['birthDate'] === 'string' && node['birthDate'].trim()) {
          birthDate = node['birthDate'].trim();
        }
        if (!deathDate && typeof node['deathDate'] === 'string' && node['deathDate'].trim()) {
          deathDate = node['deathDate'].trim();
        }
      }
      if (!ldDescription && typeof node['description'] === 'string' && node['description'].trim()) {
        ldDescription = collapseWhitespace(node['description']);
      }
      extractImageUrlsFromJsonLd(node['image'], pageUrl, images);
    }
  });

  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() || null;
  const ogDesc = $('meta[property="og:description"]').attr('content')?.trim() || null;
  const metaDesc = $('meta[name="description"]').attr('content')?.trim() || null;
  const h1Text = collapseWhitespace($('h1').first().text()) || null;
  const htmlTitle = collapseWhitespace($('title').first().text()) || null;

  $('meta[property="og:image"], meta[name="twitter:image"]').each((_idx, el) => {
    const content = $(el).attr('content')?.trim();
    if (content) {
      try {
        images.add(new URL(content, pageUrl).toString());
      } catch {
        // Ignore invalid image URL.
      }
    }
  });

  const title = ogTitle ?? h1Text ?? htmlTitle;
  const bodyPara =
    collapseWhitespace($('article p, main p, .obituary-text, .obituary-body, p').first().text()) || null;
  const rawExcerpt = ldDescription ?? ogDesc ?? metaDesc ?? bodyPara;
  const excerpt =
    rawExcerpt && rawExcerpt.length > 500 ? `${rawExcerpt.slice(0, 497).trimEnd()}...` : rawExcerpt;

  if (!birthDate && !deathDate) {
    const lifespanMatch = /\b(\d{4})\s*[-–—]\s*(\d{4})\b/.exec(`${title ?? ''} ${excerpt ?? ''}`);
    if (lifespanMatch) {
      birthDate = lifespanMatch[1] ?? null;
      deathDate = lifespanMatch[2] ?? null;
    }
  }

  return {
    url: pageUrl,
    title,
    person_name: personName ?? h1Text,
    birth_date: birthDate,
    death_date: deathDate,
    excerpt,
    image_urls: [...images],
  };
}

export function parseObituarySearchPayload(payload: unknown): {
  readonly total: number;
  readonly results: readonly ObituarySearchHit[];
} {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['response'])) {
    throw new RecordRuntimeError('Unexpected Internet Archive obituary search response.');
  }
  const resp = payload['response'];
  const total = typeof resp['numFound'] === 'number' ? resp['numFound'] : 0;
  const docs = Array.isArray(resp['docs']) ? resp['docs'] : [];
  const results: ObituarySearchHit[] = [];
  for (const raw of docs) {
    if (!isPlainRecord(raw) || typeof raw['identifier'] !== 'string' || !raw['identifier'].trim()) {
      continue;
    }
    const identifier = raw['identifier'].trim();
    results.push({
      identifier,
      title: typeof raw['title'] === 'string' && raw['title'].trim() ? raw['title'].trim() : '(untitled)',
      date: typeof raw['date'] === 'string' && raw['date'].trim() ? raw['date'].trim().slice(0, 10) : null,
      creator: typeof raw['creator'] === 'string' && raw['creator'].trim() ? raw['creator'].trim() : null,
      url: itemUrl(identifier),
    });
  }
  return { total, results };
}

async function runInspect(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, INSPECT_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom obituaries inspect <url> [--json]',
          summary: 'Extract structured metadata and portrait URLs from an open public memorial page.',
          options: INSPECT_OPTIONS,
        })
      ),
    };
  }
  const rawUrl = (parsed.positionals[0] ?? '').trim();
  const asJson = getBooleanOption(parsed, 'asJson');

  const resp = await httpRequest(rawUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html' },
    urlPolicy: PUBLIC_HTTPS_POLICY,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  const html = resp.bytes.toString('utf8');
  if (detectBotChallengeHtml(html)) {
    throw new RecordRuntimeError(
      `Memorial page presented an anti-bot or CAPTCHA challenge; Kinloom will not bypass it. Open manually in a browser: ${rawUrl}`
    );
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Memorial page returned HTTP ${resp.status} for ${rawUrl}`);
  }

  const meta = parseObituaryPageHtml(html, resp.url);
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, meta) };
  }

  const lines: string[] = [
    `Title: ${meta.title ?? '(unknown)'}`,
    `Person: ${meta.person_name ?? '(unknown)'}`,
    `Dates: ${meta.birth_date ?? '?'} .. ${meta.death_date ?? '?'}`,
    `URL: ${meta.url}`,
  ];
  if (meta.excerpt) {
    lines.push(`Excerpt: ${meta.excerpt}`);
  }
  for (const img of meta.image_urls) {
    lines.push(`Image: ${img}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runSearch(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom obituaries search [QUERY...] [--query Q] [--year YYYY] [--limit N] [--json]',
          summary: 'Search open public obituary and memorial texts on Internet Archive.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }
  const parts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    parts.unshift(queryOpt);
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError(
      'Missing obituary search query. Example: kinloom obituaries search "Arthur Alder"'
    );
  }
  const year = getStringOption(parsed, 'year')?.trim();
  if (year && !/^\d{4}$/.test(year)) {
    throw new CliValidationError(`Invalid --year value '${year}' (expected 4-digit YYYY).`);
  }
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const safeQ = query.replace(/"/g, '\\"');
  const luceneParts = ['mediatype:texts', '(obituary OR "in memoriam" OR memorial)', `("${safeQ}")`];
  if (year) {
    luceneParts.push(`year:${year}`);
  }
  const params = new URLSearchParams({
    q: luceneParts.join(' AND '),
    output: 'json',
    rows: String(limit),
  });
  for (const field of ['identifier', 'title', 'date', 'creator']) {
    params.append('fl[]', field);
  }

  const resp = await httpRequest(`${ADVANCED_SEARCH}?${params.toString()}`, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: IA_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  let payload: unknown;
  try {
    payload = JSON.parse(resp.bytes.toString('utf8')) as unknown;
  } catch {
    throw new RecordRuntimeError('Internet Archive returned non-JSON payload for obituary search.');
  }
  const { total, results } = parseObituarySearchPayload(payload);

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, { query, total, results }) };
  }
  const lines: string[] = [`Open Obituary & Memorial Texts: ${total} found (showing ${results.length})`];
  for (const hit of results) {
    const meta = [hit.creator, hit.date].filter(Boolean).join(' | ');
    lines.push(`- ${hit.identifier} | ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function runUrls(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const parsed = parseCommandArgs(argv, URLS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom obituaries urls <NAME> [--city CITY] [--state STATE] [--year YYYY] [--json]',
          summary: 'Build offline public search URLs for obituary and memorial portals.',
          options: URLS_OPTIONS,
        })
      ),
    };
  }
  const name = parsed.positionals.join(' ').trim();
  const city = getStringOption(parsed, 'city')?.trim();
  const state = getStringOption(parsed, 'state')?.trim();
  const year = getStringOption(parsed, 'year')?.trim();
  const asJson = getBooleanOption(parsed, 'asJson');
  const fullTerms = [name, city, state, year].filter(Boolean).join(' ');

  const urls = {
    internet_archive: `https://archive.org/search?${new URLSearchParams({ query: `${fullTerms} obituary` }).toString()}`,
    chronicling_america: `https://www.loc.gov/collections/chronicling-america/?${new URLSearchParams({ q: fullTerms }).toString()}`,
    legacy: `https://www.legacy.com/search?${new URLSearchParams({ keyword: fullTerms }).toString()}`,
    dignity_memorial: `https://www.dignitymemorial.com/obituaries?${new URLSearchParams({ q: fullTerms }).toString()}`,
    heritage_life_story: `https://www.heritagelifestory.com/obituaries?${new URLSearchParams({ search: name }).toString()}`,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, { name, query: fullTerms, urls }) };
  }
  const lines = [
    `Internet Archive: ${urls.internet_archive}`,
    `Chronicling America: ${urls.chronicling_america}`,
    `Legacy: ${urls.legacy}`,
    `Dignity Memorial: ${urls.dignity_memorial}`,
    `Heritage Life Story: ${urls.heritage_life_story}`,
  ];
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runObituariesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderObituariesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'inspect':
        return await runInspect(rest, ctx);
      case 'search':
        return await runSearch(rest, ctx);
      case 'urls':
        return runUrls(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom obituaries --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};

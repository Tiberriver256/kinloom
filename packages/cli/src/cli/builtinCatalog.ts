import {
  AUDIT_HELP,
  CONTEXT_HELP,
  DATES_HELP,
  DESIGN_AUDIT_HELP,
  INTEGRATE_HELP,
  MEDIA_HELP,
  MIGRATE_HELP,
  MIGRATION_GAPS_HELP,
  PATCH_HELP,
  PRONOUNCE_HELP,
  QUERY_HELP,
  SCREENSHOTS_HELP,
  STATUS_HELP,
  SYNC_HELP,
  TELEMETRY_HELP,
  VERIFY_HELP,
  VERIFY_LIVE_HELP,
} from '../commands/ops/help.js';
import { formatRecordsDiscoveryHelp } from '../commands/records/dispatch.js';
import { formatRecordCommandsHelp } from '../commands/records/help.js';
import { STORIES_HELP } from '../commands/stories.js';
import { STYLE_AUDIT_HELP } from './styleAuditCommand.js';
import { WELCOME_GUIDE_HELP } from './welcomeGuideCommand.js';

export type BuiltInCommandCategory = 'lifecycle' | 'ops' | 'meta';

export interface BuiltInCliCommandMeta {
  readonly name: string;
  readonly category: BuiltInCommandCategory;
  readonly summary: string;
  readonly help: string;
}

export const BUILTIN_CLI_COMMAND_SPECS = [
  {
    name: 'doctor',
    category: 'lifecycle',
    summary: 'Inspect Node, Cloudflare Wrangler auth, and GitHub private-repo readiness',
    help: `Usage: kinloom doctor [options]

Options:
  --mode <mode>   Target mode: cloudflare (default) or static
  --json          Output structured JSON for AI coding agents
  -h, --help      Show this help message`,
  },
  {
    name: 'setup',
    category: 'lifecycle',
    summary: 'Idempotent under-2-minute setup for Cloudflare Workers or Static GitHub Pages',
    help: `Usage: kinloom setup --mode <cloudflare|static> --family <name> [options]

Options:
  --mode <mode>          Deployment mode: cloudflare or static (required)
  --family <name>        Primary family surname or lineage name (required)
  --title <title>        Display title for the archive site
  --admin-email <email>  Admin email for Cloudflare mode
  --accent <hex>         6-digit hex theme accent color
  --non-interactive      Run non-interactively (for AI coding agents)
  --dry-run              Preview steps without provisioning or writing files
  --skip-deploy          Provision resources and secrets without running wrangler deploy
  --allow-public-repo    Override the private-repository safety guard
  -h, --help             Show this help message`,
  },
  {
    name: 'init',
    category: 'lifecycle',
    summary: 'Scaffold a thin private family archive repository',
    help: `Usage: kinloom init <dir> --family <name> --title <title> [options]

Options:
  --family <name>     Primary family surname or lineage name (required)
  --title <title>     Display title for the archive site (required)
  --accent <hex>      6-digit hex theme accent color (default: #7A4612)
  --force             Overwrite existing files
  -h, --help          Show this help message`,
  },
  {
    name: 'brandkit',
    category: 'lifecycle',
    summary: 'Generate all-device favicons, PWA icons, manifest, service worker, and Open Graph image',
    help: `Usage: kinloom brandkit [options]

Options:
  --config <path>      Path to kinloom.config.yaml (default: auto-detect ./kinloom.config.yaml if present)
  --no-config          Ignore ./kinloom.config.yaml and use generic Kinloom defaults
  --out <dir>          Output directory for brandkit assets (default: public)
  --title <text>       Override OG card & manifest title
  --subtitle <text>    Override OG card subtitle
  --metadata <text>    Override OG card monospace metadata line
  --accent <hex>       Override 6-digit hex accent color (e.g. #2F5245)
  --surface <theme>    Card/icon surface theme: 'parchment' or 'navy' (default: parchment)
  --mark <svg-path>    Custom SVG mark file to embed instead of default KinloomMark
  --vignette <imgPath> Optional archival vignette image for split-layout OG card
  --base-url <path>    Optional deployment base path (default: /, e.g. /kinloom/)
  --print-head         Print ready-to-paste HTML <head> meta & icon tags
  --no-force           Skip files that already exist
  -h, --help           Show this help message`,
  },
  {
    name: 'prerender-static',
    category: 'lifecycle',
    summary: 'Pre-render per-route static HTML shells and 1200x630 Open Graph PNG cards into dist/',
    help: `Usage: kinloom prerender-static [options]

Options:
  --dist <dir>               Built static dist directory containing index.html (default: dist)
  --data <dir>               YAML data directory (default: auto-detect dist/data/archive.json or ./data)
  --config <path>            Path to kinloom.config.yaml (default: auto-detect ./kinloom.config.yaml or <data>/kinloom.config.yaml)
  --base-url <path>          Deployment base path (default: VITE_BASE_PATH, site.canonicalUrl path, or /)
  --canonical-origin <url>   Public origin for absolute og:url and og:image tags (default: VITE_CANONICAL_ORIGIN or site.canonicalUrl)
  --reference-year <year>    Reference year for living-person cutoff evaluation
  --json                     Emit structured JSON output
  -h, --help                 Show this help message`,
  },
  {
    name: 'slice-gedcom',
    category: 'lifecycle',
    summary: 'Slice a combined GEDCOM export into deterministic YAML files',
    help: `Usage: kinloom slice-gedcom --input <file.ged> --out <data-dir> --root <xref-or-name> [options]

Options:
  --input <path>               Source GEDCOM file path (required)
  --out <dir>                  Output directory for YAML files (required)
  --root <xref-or-name>        Root person xref (@I1@) or full name (required)
  --surname <name>             Ancestor surname filter (repeatable or comma-separated)
  --branch <id>                Branch identifier stamped on output people
  --include-upstream-spouses   Expand ancestors of married-in spouses
  --no-ancestor-siblings       Exclude sibling sets of direct ancestors
  --no-descendant-spouses      Exclude spouses of descendants
  --no-normalize-maiden        Keep original GEDCOM surnames instead of maiden primary
  --reference-year <year>      Reference year for 100-year living cutoff
  -h, --help                   Show this help message`,
  },
  {
    name: 'seed',
    category: 'lifecycle',
    summary: 'Load local YAML + config and submit an idempotent seed batch',
    help: `Usage: kinloom seed --data <data-dir> --config <kinloom.config.yaml> --site <url> [options]

Options:
  --data <dir>         Directory containing people.yaml, events.yaml, etc. (required)
  --config <path>      Path to kinloom.config.yaml (required)
  --site <url>         Target Kinloom server URL (required unless --dry-run)
  --token <secret>     Bearer token (defaults to KINLOOM_TOKEN)
  --batch-id <id>      Explicit batch identifier (default: content-hashed)
  --chunk-size <N>     Max patches per POST /api/batches request (default: 25)
  --kind <kind>        Changeset kind: addition|story|research|fix|chore (default: chore)
  --title <text>       Changeset title (5-120 chars; default: clamped seed title)
  --notes <text>       Optional changeset notes
  -m, --message <text> Conventional changeset message ("<kind>: <title>")
  --summary <text>     Deprecated alias for -m/--message
  --include-in-digest  Include seed batch in the weekly family digest (default: false)
  --no-digest          Exclude seed batch from the weekly family digest (default)
  --dry-run            Validate YAML, run compileArchive locally, and skip HTTP
  --json               Emit structured JSON output
  -h, --help           Show this help message`,
  },
  {
    name: 'submit-batch',
    category: 'lifecycle',
    summary: 'Validate and submit a typed BatchSubmission JSON/YAML file',
    help: `Usage: kinloom submit-batch --file <patch_spec.json|yaml> --site <url> [options]

Options:
  --file <path>        BatchSubmission JSON or YAML file (or first positional arg)
  --site <url>         Target Kinloom server URL (required unless --dry-run)
  --token <secret>     Bearer token (defaults to KINLOOM_TOKEN)
  --kind <kind>        Override changeset kind: addition|story|research|fix|chore
  --title <text>       Override changeset title (5-120 chars)
  --notes <text>       Override optional changeset notes
  -m, --message <text> Supply or override conventional summary ("<kind>: <title>")
  --summary <text>     Deprecated alias for -m/--message
  --no-digest          Exclude batch from the weekly family digest
  --dry-run            Validate envelope and per-entity payloads without HTTP
  --json               Emit structured JSON output
  -h, --help           Show this help message`,
  },
  {
    name: 'export-yaml',
    category: 'lifecycle',
    summary: 'Export deterministic YAML snapshot with ETag/304 support',
    help: `Usage: kinloom export-yaml --site <url> --out <data-dir> [options]

Options:
  --site <url>         Target Kinloom server URL (required)
  --out <dir>          Output directory for deterministic YAML files (required)
  --token <secret>     Bearer token (defaults to KINLOOM_TOKEN)
  --state-file <path>  Revision state file (default: <out>/.last-backup-revision)
  -h, --help           Show this help message`,
  },
  {
    name: 'upload-media',
    category: 'lifecycle',
    summary: 'Validate and upload a media scan or recording via multipart POST',
    help: `Usage: kinloom upload-media --file <path> --metadata <json|@file> -m "<kind>: <title>" --site <url> [options]

Options:
  --file <path>          Local media file to upload (required)
  --metadata <json>      Media metadata JSON string or @file path (required)
  -m, --message <text>   Conventional changeset message ("<kind>: <title>", e.g. "addition: Portrait of Ada")
  --kind <kind>          Changeset kind: addition|story|research|fix|chore (paired with --title)
  --title <text>         Changeset title (5-120 chars, paired with --kind)
  --notes <text>         Optional changeset notes
  --summary <text>       Deprecated alias for -m/--message
  --no-digest            Exclude upload from the weekly family digest
  --site <url>           Target Kinloom server URL (required unless --dry-run)
  --token <secret>       Bearer token (defaults to KINLOOM_TOKEN)
  --mime <type>          Override detected MIME type
  --allow-audio-video    Allow MP4/WebM/MP3/M4A/OGG/WAV uploads
  --max-bytes <n>        Override maximum allowed file size in bytes
  --dry-run              Validate file and metadata locally without HTTP
  --json                 Emit structured JSON output
  -h, --help             Show this help message`,
  },
  {
    name: 'reconcile',
    category: 'lifecycle',
    summary: 'Compare cached GET /api/bundle against full compileArchive',
    help: `Usage: kinloom reconcile --site <url> --config <kinloom.config.yaml> [options]

Options:
  --site <url>         Target Kinloom server URL (required)
  --config <path>      Path to kinloom.config.yaml (required)
  --token <secret>     Bearer token (defaults to KINLOOM_TOKEN)
  --mode <mode>        Override build mode ('private' or 'public')
  -h, --help           Show this help message`,
  },
  {
    name: 'context',
    category: 'ops',
    summary:
      'Dump privacy-fenced YAML context, relatives, leads, or a single-shot --audit bundle for a person',
    help: CONTEXT_HELP,
  },
  {
    name: 'query',
    category: 'ops',
    summary: 'Schema-aware YAML queries, kinship traversal, and fast --grep search across data/*.yaml',
    help: QUERY_HELP,
  },
  {
    name: 'integrate',
    category: 'ops',
    summary: 'Validate and merge one or more person research packages into local YAML',
    help: INTEGRATE_HELP,
  },
  {
    name: 'patch',
    category: 'ops',
    summary: 'Transactionally apply a multi-entity JSON/YAML patch with --allow-living guard',
    help: PATCH_HELP,
  },
  {
    name: 'audit',
    category: 'ops',
    summary: 'Run 6-check package audits (plus plugin checks) for one person or a staged batch',
    help: AUDIT_HELP,
  },
  {
    name: 'verify',
    category: 'ops',
    summary: 'Run full-archive invariant checks over local data/*.yaml files',
    help: VERIFY_HELP,
  },
  {
    name: 'verify-live',
    category: 'ops',
    summary: 'Verify live deployments (401 gate, plugins, living privacy, browser/PWA, D1 cleanup)',
    help: VERIFY_LIVE_HELP,
  },
  {
    name: 'media',
    category: 'ops',
    summary: 'Audit portrait/media hygiene, deduplicate records, and optimize scan images',
    help: MEDIA_HELP,
  },
  {
    name: 'status',
    category: 'ops',
    summary: 'Report archive totals and the deceased biography queue',
    help: STATUS_HELP,
  },
  {
    name: 'sync',
    category: 'ops',
    summary: 'Diff and sync local YAML + R2 media to a live Cloudflare archive',
    help: SYNC_HELP,
  },
  {
    name: 'migrate',
    category: 'ops',
    summary: 'Idempotently inspect and apply pending Cloudflare D1 SQL migrations',
    help: MIGRATE_HELP,
  },
  {
    name: 'migration-gaps',
    category: 'ops',
    summary: 'Detect unexplained geographic jumps with bounded inferred date windows',
    help: MIGRATION_GAPS_HELP,
  },
  {
    name: 'dates',
    category: 'ops',
    summary: 'Compute Gregorian weekdays, diffs, ages, and Julian/Swedish calendar conversions',
    help: DATES_HELP,
  },
  {
    name: 'pronounce',
    category: 'ops',
    summary: 'Look up verified Wikimedia IPA/audio and audit pronunciation lexicons',
    help: PRONOUNCE_HELP,
  },
  {
    name: 'telemetry',
    category: 'ops',
    summary: 'Report local CLI latency, cache hit rate, and failure summary',
    help: TELEMETRY_HELP,
  },
  {
    name: 'screenshots',
    category: 'ops',
    summary: 'Export UI review screenshots, component states, and HTML contact sheet',
    help: SCREENSHOTS_HELP,
  },
  {
    name: 'welcome-guide',
    category: 'ops',
    summary: 'Generate and verify offline Family Welcome Guide HTML and printable PDF',
    help: WELCOME_GUIDE_HELP,
  },
  {
    name: 'style-audit',
    category: 'ops',
    summary: 'Audit docs and biographies against Kinloom editorial and technical writing standards',
    help: STYLE_AUDIT_HELP,
  },
  {
    name: 'design-audit',
    category: 'ops',
    summary: 'Run deterministic UI/UX design audits (APCA, WCAG 2.2, DTCG tokens, SARIF 2.1.0)',
    help: DESIGN_AUDIT_HELP,
  },
  {
    name: 'stories',
    category: 'ops',
    summary: 'Author, validate, build, publish, and list interactive Specialty Stories',
    help: STORIES_HELP,
  },
  {
    name: 'records',
    category: 'ops',
    summary: 'List or invoke federal, state, international, and media/OCR record commands',
    help: formatRecordsDiscoveryHelp(),
  },
  {
    name: 'guide',
    category: 'ops',
    summary: 'Read, export, edit, and diff bundled research, design, editorial, and writing guides',
    help: `Usage: kinloom guide [list | export | edit | diff | <topic>] [options]

Read, export, edit, and diff embedded Kinloom standards, archival, OCR, and workflow guides.
Local Markdown overrides in .kinloom/guides/ take precedence over bundled defaults.

Subcommands:
  kinloom guide [list] [--category <cat>] [--json]        List all 57 embedded guides by category
  kinloom guide <topic> [--builtin] [--dir <path>]        Read a guide (uses local override if present)
  kinloom guide export <topic|--standards|--all> [opts]   Export editable Markdown copies to .kinloom/guides/
  kinloom guide edit <topic> [--out <dir>] [--print-path] Create/open a local editable copy of a guide
  kinloom guide diff <topic> [--dir <path>] [--json]      Compare a local override against the bundled default

Standards guides:
  kinloom guide design-standards                          Paper & Ink design system & 12-metric UX rubric
  kinloom guide editorial-style                           116 institutional editorial & archival copy standards
  kinloom guide tech-writing                              112 Kinloom technical writing rules across 4 pillars

Options:
  --builtin     Bypass local .kinloom/guides/ override and show the bundled default
  --standards   With export: write all 3 standards guides + starter .kinloom/style-audit.json
  --force       With export: overwrite existing local guide files
  -h, --help    Show this help message`,
  },
  {
    name: 'help',
    category: 'meta',
    summary: 'Show full help or research guide for any command',
    help: 'Usage: kinloom help [command]\n\nShow full help or research guide for any command.',
  },
] as const satisfies readonly BuiltInCliCommandMeta[];

export type BuiltInCliCommandName = (typeof BUILTIN_CLI_COMMAND_SPECS)[number]['name'];
export type BuiltInExecutableCommandName = Exclude<BuiltInCliCommandName, 'help'>;

export const CORE_CLI_COMMANDS: ReadonlySet<string> = new Set(
  BUILTIN_CLI_COMMAND_SPECS.map((spec) => spec.name)
);

const COMMAND_HELP_MAP: Record<string, string> = {};
for (const spec of BUILTIN_CLI_COMMAND_SPECS) {
  if (spec.category !== 'meta') {
    COMMAND_HELP_MAP[spec.name] = spec.help;
  }
}

export const COMMAND_HELP: Readonly<Record<string, string>> = Object.freeze(COMMAND_HELP_MAP);

function formatCategorySection(heading: string, category: Exclude<BuiltInCommandCategory, 'meta'>): string {
  const rows = BUILTIN_CLI_COMMAND_SPECS.filter((spec) => spec.category === category).map(
    (spec) => `  ${spec.name.padEnd(19)}${spec.summary}`
  );
  return `${heading}:\n${rows.join('\n')}`;
}

export const ROOT_HELP = `Usage: kinloom <command> [options]

${formatCategorySection('Archive lifecycle', 'lifecycle')}

${formatCategorySection('Research & archive ops', 'ops')}

${formatRecordCommandsHelp()}

Global options:
  -V, -v, --version  Show the installed @kinloom/cli version (supports --json)
  -h, --help         Show help for kinloom or a specific command
  help <command>     Show full help or research guide for any command
  <command> --guide  Show the embedded workflow guide for any supported command

Environment variables:
  KINLOOM_TOKEN               Bearer token used when --token is omitted
  KINLOOM_ANCESTRY_FACTS_DIR  Optional external facts JSON directory for \`kinloom context\`
  KINLOOM_PRONOUNCE_CACHE_DIR Override pronunciation lookup cache dir (~/.cache/kinloom-pronounce)
  KINLOOM_TELEMETRY_FILE      Override JSONL telemetry path (~/.cache/kinloom-telemetry/calls.jsonl)

Exit codes:
  0  Success
  1  Runtime, HTTP, audit, or reconciliation drift error
  2  CLI usage or boundary validation error
  3  Optimistic concurrency conflict (HTTP 409)`;

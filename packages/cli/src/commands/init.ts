import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseKinloomConfig, serializeKinloomConfigYaml } from '@kinloom/core';
import { CliValidationError } from '../errors.js';
import { runBrandkitCommand } from './brandkit.js';
import { ARCHIVE_YAML_FILE_NAMES } from './dataFiles.js';
import { STATIC_AUTO_UPDATE_WORKFLOW_YAML } from './update.js';

export interface InitCommandOptions {
  targetDir: string;
  family: string;
  title: string;
  accent?: string | undefined;
  force?: boolean;
}

export interface InitCommandResult {
  targetDir: string;
  created: string[];
  skipped: string[];
}

function trimEdgeChar(value: string, ch: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === ch) {
    start += 1;
  }
  while (end > start && value[end - 1] === ch) {
    end -= 1;
  }
  return value.slice(start, end);
}

function slugifyIdentifier(raw: string): string {
  const slug = trimEdgeChar(
    raw
      .normalize('NFKD')
      .replaceAll(/[\u0300-\u036F]/g, '')
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-'),
    '-'
  );
  return slug || 'primary';
}

function toGedcomSourceName(family: string): string {
  const upper = trimEdgeChar(
    family
      .normalize('NFKD')
      .replaceAll(/[\u0300-\u036F]/g, '')
      .toUpperCase()
      .replaceAll(/[^A-Z0-9]+/g, '_'),
    '_'
  );
  return upper ? `${upper}_ARCHIVE` : 'KINLOOM_ARCHIVE';
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

const BACKUP_WORKFLOW_YAML = `name: Nightly Archive Backup

on:
  workflow_dispatch:
  schedule:
    - cron: "0 6 * * *"

permissions:
  contents: write

jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: "24"
      - name: Export deterministic YAML snapshot
        env:
          KINLOOM_TOKEN: \${{ secrets.KINLOOM_BACKUP_TOKEN }}
        run: |
          npx -y @kinloom/cli@latest export-yaml \\
            --site "\${{ vars.KINLOOM_SITE_URL }}" \\
            --out data \\
            --state-file data/.last-backup-revision
      - name: Commit backup when revision advanced
        run: |
          if [ -z "$(git status --porcelain data)" ]; then
            echo "No archive changes since last backup."
            exit 0
          fi
          REV="$(cat data/.last-backup-revision)"
          git config user.name "kinloom-backup[bot]"
          git config user.email "kinloom-backup[bot]@users.noreply.github.com"
          git add data
          git commit -m "chore(backup): sync archive snapshot r\${REV}"
          git push
`;

const RECONCILE_WORKFLOW_YAML = `name: Reconcile Archive Bundle

on:
  workflow_dispatch:
  schedule:
    - cron: "0 7 * * 0"

jobs:
  reconcile:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: "24"
      - name: Verify cached bundle matches full archive compilation
        env:
          KINLOOM_TOKEN: \${{ secrets.KINLOOM_BACKUP_TOKEN }}
        run: |
          npx -y @kinloom/cli@latest reconcile \\
            --site "\${{ vars.KINLOOM_SITE_URL }}" \\
            --config kinloom.config.yaml
`;

const EXTENSIONS_README_MD = `# Private Archive Extensions

Place family-specific UI or server plugins in this directory so custom storytelling
modules stay isolated from public \`@kinloom/ui\` and \`@kinloom/server\`.

## Registering a \`KinloomUiPlugin\` (Example: Video Story)

\`\`\`tsx
import type { KinloomUiPlugin } from '@kinloom/ui';

export const videoStoryPlugin: KinloomUiPlugin = {
  id: 'family-video-stories',
  name: 'Family Video Stories',
  routes: [
    {
      path: '/stories/homestead-film',
      navLabel: 'Stories',
      component: () => (
        <section>
          <h1>Homestead Oral History</h1>
          <video controls preload="metadata" src="/media/example-story.mp4" />
        </section>
      ),
    },
  ],
  slots: {
    personDetail: ({ person }) =>
      person.id === 'per_example_ancestor' ? (
        <a href="/stories/homestead-film">Watch oral-history video story</a>
      ) : null,
  },
  mediaRenderers: [
    {
      match: (media) => media.kind === 'video_story',
      render: ({ media, src }) => (
        <figure>
          <video controls preload="metadata" poster={media.poster_url ?? undefined} src={src} />
          <figcaption>{media.caption}</figcaption>
        </figure>
      ),
    },
  ],
};
\`\`\`

Pass \`plugins={[videoStoryPlugin]}\` into \`<KinloomApp />\` in your private site entrypoint.

## Registering CLI \`auditChecks\` and \`verifyChecks\` (\`extensions/<name>/cli.mjs\`)

\`\`\`js
/** @type {import('@kinloom/cli').KinloomCliPlugin} */
export default {
  id: 'site-quality-checks',
  name: 'Site Quality Checks',
  auditChecks: [
    {
      id: 'require-custom-note',
      name: 'Custom Note Check',
      run: ({ patch }) => ({
        errors: [],
        warnings: patch.notes ? [] : ['Staged patch is missing a custom research note.'],
      }),
    },
  ],
  verifyChecks: [
    {
      id: 'require-places',
      name: 'Place Count Check',
      run: ({ places }) => ({
        errors: places.length > 0 ? [] : ['Archive must define at least one place.'],
        warnings: [],
      }),
    },
  ],
};
\`\`\`

## Optional Cloudflare Workers Observability (Off by Default)

Kinloom disables structured request logging, \`X-Request-Id\`, and \`Server-Timing\` by default.
To opt in for your Cloudflare Worker deployment:

1. Uncomment the \`observability\` block in \`wrangler.jsonc\`.
2. Register \`createWorkersObservabilityPlugin()\` in your Worker entrypoint (for example \`src/worker.ts\`):

\`\`\`ts
import { createCloudflareWorker } from '@kinloom/worker';
// Uncomment to enable privacy-safe JSON request logs, X-Request-Id, and Server-Timing headers:
// import { createWorkersObservabilityPlugin } from '@kinloom/worker';

export default createCloudflareWorker({
  siteConfig,
  plugins: [
    // createWorkersObservabilityPlugin(),
  ],
});
\`\`\`

## Vite Configuration (Single React Instance)

When building a private site app with Vite, include \`resolve.dedupe\` in \`vite.config.ts\` so \`@kinloom/ui\` and your site share one React and Router instance:

\`\`\`ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
});
\`\`\`
`;

const GITIGNORE_CONTENT = `node_modules/
dist/
.wrangler/
.env
.env.*
*.local
raw-gedcom/
`;

function renderArchiveAgentsMd(title: string): string {
  return `# Agent Instructions for ${title}

Keep living-person records private and run archive verification before publishing changes to \`data/*.yaml\`.

## CLI-First Archive Policy

Use \`./node_modules/.bin/kinloom\` (\`@kinloom/cli\`) instead of raw \`curl\` or ad-hoc HTTP scripts whenever a Kinloom command covers the target archive or task. Run \`./node_modules/.bin/kinloom records --help\` to list every federal, state, international, and OCR connector, or \`./node_modules/.bin/kinloom records <source> --help\` for source-specific flags and rate limits.

## Built-In Archive Research CLIs

- \`./node_modules/.bin/kinloom records archive-org\` (alias \`ia\`): Search Internet Archive collections, grep cached OCR, and download pages.
- \`./node_modules/.bin/kinloom records books\`: Search Internet Archive digitized books, run search-inside OCR queries, and read leaf OCR text.
- \`./node_modules/.bin/kinloom records nara\`: Search, inspect, and download National Archives Catalog, 1950 Census, and AAD/NUMIDENT records.
- \`./node_modules/.bin/kinloom records military\`: Search U.S. military service, casualty, pension, and VA gravesite records.
- \`./node_modules/.bin/kinloom records familysearch\` (alias \`fs\`): Search and inspect FamilySearch historical records and tree profiles.
- \`./node_modules/.bin/kinloom records chronam\`: Search Library of Congress Chronicling America newspapers, Sanborn maps, and prints.
- \`./node_modules/.bin/kinloom records yearbooks\` (alias \`yb\`): Search open-access U.S. and Canadian school yearbooks with GPS conflation checks.
- \`./node_modules/.bin/kinloom records obituaries\`: Search historical newspaper and obituary indexes.
- \`./node_modules/.bin/kinloom records wikimedia\`: Search and download public-domain Wikimedia Commons media and metadata.
- \`./node_modules/.bin/kinloom records pdf-grep\` (plus \`ocr\` and \`prep-scan\`): Search PDF text, run OCR, and inspect or crop high-resolution scans.

## Fast Local CLI Cheatsheet

- \`./node_modules/.bin/kinloom context <id> --audit\`: Inspect one deceased profile with YAML locations, siblings, chronology math, media paths, privacy scan, and style audit.
- \`./node_modules/.bin/kinloom query --grep "<pattern>" -i\`: Search raw local \`data/*.yaml\` files by regex (supports \`--files\`, \`--limit\`, and \`--json\`).
- \`./node_modules/.bin/kinloom style-audit --profile biography\`: Audit archival dates, GPS terminology, and prose rules on biography YAML files (skips verbatim quotes by default).
- \`./node_modules/.bin/kinloom prep-scan info <scan>\`: Inspect high-resolution scan dimensions and create zoomed strips (\`crop\`, \`sheet-strip\`, \`grid\`, \`pdf-pages\`).
- \`./node_modules/.bin/kinloom verify\`: Validate citation integrity, coordinates, dual-mode compilation, and living-person privacy invariants.
`;
}

function renderWranglerJsonc(branchId: string): string {
  return `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "${branchId}-archive",
  "main": "src/worker.ts",
  "compatibility_date": "2026-03-24",
  "assets": {
    "directory": "./dist",
    "binding": "ASSETS",
    "run_worker_first": true
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "${branchId}-archive-db",
      "database_id": "REPLACE_WITH_D1_DATABASE_ID",
      "migrations_dir": "node_modules/@kinloom/worker/migrations"
    }
  ],
  "r2_buckets": [
    {
      "binding": "MEDIA_BUCKET",
      "bucket_name": "${branchId}-archive-media"
    }
  ],
  "vars": {
    "ARCHIVE_MODE": "private"
  },
  // Hourly cron trigger for automatic maintenance-window self-updates and scheduled plugins (e.g. weekly digest).
  // Exits immediately outside the UTC maintenance window configured in /admin when no scheduled plugin is active.
  "triggers": {
    "crons": ["0 * * * *"]
  },
  // Email delivery for magic-link sign-in:
  // Recommended (works on Workers Free & Paid): set "npx wrangler secret put RESEND_API_KEY" and EMAIL_FROM in vars.
  // Alternative (Workers Paid for arbitrary recipients): uncomment the Cloudflare Email Service SEND_EMAIL binding below.
  // "send_email": [
  //   {
  //     "name": "SEND_EMAIL"
  //   }
  // ],
  // Optional Cloudflare Workers Observability (off by default).
  // Uncomment to collect structured JSON logs from createWorkersObservabilityPlugin().
  // "observability": {
  //   "enabled": true,
  //   "head_sampling_rate": 1
  // }
}
`;
}

const BIOME_JSON = `${JSON.stringify(
  {
    $schema: './node_modules/@biomejs/biome/configuration_schema.json',
    vcs: {
      enabled: true,
      clientKind: 'git',
      useIgnoreFile: true,
    },
    formatter: {
      enabled: true,
      indentStyle: 'space',
      indentWidth: 2,
      lineWidth: 110,
    },
    javascript: {
      formatter: {
        quoteStyle: 'single',
        semicolons: 'always',
        trailingCommas: 'es5',
      },
    },
    css: {
      parser: {
        cssModules: true,
      },
    },
    linter: {
      enabled: true,
      rules: {
        preset: 'recommended',
        style: {
          useImportType: 'error',
          useNodejsImportProtocol: 'error',
        },
      },
    },
  },
  null,
  2
)}\n`;

export async function runInitCommand(options: InitCommandOptions): Promise<InitCommandResult> {
  const targetDir = options.targetDir.trim();
  const family = options.family.trim();
  const title = options.title.trim();
  const accent = options.accent?.trim() || '#7A4612';

  if (!targetDir) {
    throw new CliValidationError('Target directory is required for `kinloom init`.');
  }
  if (!family) {
    throw new CliValidationError('`--family` must be a non-empty family name.');
  }
  if (!title) {
    throw new CliValidationError('`--title` must be a non-empty site title.');
  }

  const branchId = slugifyIdentifier(family);
  let config: ReturnType<typeof parseKinloomConfig>;
  try {
    config = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title,
        familyName: family,
        gedcomSourceName: toGedcomSourceName(family),
        description: `Archival family history explorer for the ${family} lineage.`,
      },
      theme: {
        accent,
      },
      defaultBranchId: branchId,
      branches: [
        {
          id: branchId,
          label: `${family} Line`,
          surnames: [family],
          lineageGroups: ['pivot_ancestor', 'ancestor', 'descendant'],
          supportsDirectMode: true,
        },
      ],
      lineageSections: [
        {
          id: 'direct-ancestors',
          title: 'Direct Ancestors',
          lineageGroups: ['pivot_ancestor', 'ancestor'],
          branchId,
        },
        {
          id: 'descendants',
          title: 'Descendants',
          lineageGroups: ['descendant'],
          branchId,
        },
      ],
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliValidationError(`Invalid kinloom.config.yaml options: ${message}`);
  }

  const resolvedDir = path.resolve(targetDir);
  const filesToWrite: Array<[string, string]> = [
    ['kinloom.config.yaml', serializeKinloomConfigYaml(config)],
    ['wrangler.jsonc', renderWranglerJsonc(branchId)],
    ...ARCHIVE_YAML_FILE_NAMES.map((name): [string, string] => [path.join('data', name), '[]\n']),
    [path.join('.github', 'workflows', 'backup.yml'), BACKUP_WORKFLOW_YAML],
    [path.join('.github', 'workflows', 'reconcile.yml'), RECONCILE_WORKFLOW_YAML],
    [path.join('.github', 'workflows', 'kinloom-auto-update.yml'), STATIC_AUTO_UPDATE_WORKFLOW_YAML],
    [path.join('extensions', 'README.md'), EXTENSIONS_README_MD],
    ['AGENTS.md', renderArchiveAgentsMd(title)],
    ['biome.json', BIOME_JSON],
    ['.gitignore', GITIGNORE_CONTENT],
  ];

  const created: string[] = [];
  const skipped: string[] = [];

  for (const [relativePath, content] of filesToWrite) {
    const fullPath = path.join(resolvedDir, relativePath);
    if (!options.force && (await fileExists(fullPath))) {
      skipped.push(relativePath);
      continue;
    }
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf8');
    created.push(relativePath);
  }

  // Scaffold default all-device brandkit assets into public/
  const brandkit = await runBrandkitCommand({
    configPath: path.join(resolvedDir, 'kinloom.config.yaml'),
    outDir: path.join(resolvedDir, 'public'),
    force: Boolean(options.force),
    cwd: resolvedDir,
  });
  for (const asset of brandkit.files) {
    const rel = path.join('public', asset.fileName);
    if (asset.skipped) {
      skipped.push(rel);
    } else {
      created.push(rel);
    }
  }

  return {
    targetDir: resolvedDir,
    created,
    skipped,
  };
}

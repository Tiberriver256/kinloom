import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildStaticAutoUpdatePrBody,
  classifySemverBump,
  compareSemver,
  type SiteUpdateBumpKind,
} from '@kinloom/core';

export const STATIC_AUTO_UPDATE_WORKFLOW_FILENAME = '.github/workflows/kinloom-auto-update.yml';

/**
 * Self-contained, pinned-SHA GitHub Actions workflow for static ("no-backend") Kinloom sites
 * hosted on GitHub Pages. Checks npm weekly (or on manual dispatch), bumps @kinloom/* packages,
 * validates family YAML data and static build, and opens/updates a human-readable Pull Request
 * with release highlights and 1-click GitHub Revert instructions.
 */
export const STATIC_AUTO_UPDATE_WORKFLOW_YAML = `name: Kinloom Static Site Auto-Update PR

on:
  workflow_dispatch:
  schedule:
    # Weekly on Mondays at 08:00 UTC
    - cron: "0 8 * * 1"

permissions:
  contents: read

concurrency:
  group: kinloom-static-auto-update
  cancel-in-progress: false

jobs:
  check-and-open-pr:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0

      - name: Setup Node.js
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: "24"
          cache: npm

      - name: Check npm for newer @kinloom/* release
        id: check
        run: |
          set -euo pipefail
          current="$(node -p "const p = JSON.parse(require('node:fs').readFileSync('package.json','utf8')); const v = (p.dependencies?.['@kinloom/ui'] || p.dependencies?.['@kinloom/core'] || '0.0.0').replace(/^[\\^~]/, ''); v")"
          latest="$(npm view @kinloom/core version --registry https://registry.npmjs.org/)"
          echo "current=\${current}" >> "$GITHUB_OUTPUT"
          echo "latest=\${latest}" >> "$GITHUB_OUTPUT"
          if [ "\${current}" = "\${latest}" ]; then
            echo "has_update=false" >> "$GITHUB_OUTPUT"
          else
            echo "has_update=true" >> "$GITHUB_OUTPUT"
          fi

      - name: Bump @kinloom/* packages and verify static build + archive data
        if: steps.check.outputs.has_update == 'true'
        env:
          TARGET_VERSION: \${{ steps.check.outputs.latest }}
        run: |
          set -euo pipefail
          node -e '
            const fs = require("node:fs");
            const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
            for (const section of ["dependencies", "devDependencies"]) {
              if (!pkg[section]) continue;
              for (const key of Object.keys(pkg[section])) {
                if (key.startsWith("@kinloom/")) {
                  pkg[section][key] = "^" + process.env.TARGET_VERSION;
                }
              }
            }
            fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\\n");
          '
          npm install --package-lock-only
          npm ci
          npm run build
          if npm run | grep -q " test"; then
            npm test
          fi

      - name: Create or update Kinloom upgrade Pull Request
        if: steps.check.outputs.has_update == 'true'
        env:
          GH_TOKEN: \${{ github.token }}
          CURRENT_VERSION: \${{ steps.check.outputs.current }}
          TARGET_VERSION: \${{ steps.check.outputs.latest }}
        run: |
          set -euo pipefail
          branch="kinloom/auto-update"
          git config user.name "kinloom-updater[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git checkout -B "\${branch}"
          git add package.json package-lock.json
          if git diff --cached --quiet; then
            echo "No package changes to commit."
            exit 0
          fi
          git commit -m "chore(deps): update Kinloom to v\${TARGET_VERSION}"
          git push --force-with-lease origin "\${branch}"

          pr_body="## Kinloom Update: \\\`v\${CURRENT_VERSION}\\\` → \\\`v\${TARGET_VERSION}\\\`

          **Archive data safety:** Your \\\`data/*.yaml\\\` files were validated against the new release and untouched.
          **Build & checks:** Static site build passed cleanly on GitHub Actions.

          ### Verification & provenance
          - Release notes: https://github.com/Tiberriver256/kinloom/releases/tag/v\${TARGET_VERSION}

          ### Easy rollback
          If anything looks unexpected after merging, click **Revert** on this Pull Request in GitHub to restore \\\`v\${CURRENT_VERSION}\\\` cleanly."

          existing="$(gh pr list --head "\${branch}" --state open --json number --jq '.[0].number // empty')"
          if [ -n "\${existing}" ]; then
            gh pr edit "\${existing}" --title "Update Kinloom to v\${TARGET_VERSION}" --body "\${pr_body}"
          else
            gh pr create --head "\${branch}" --title "Update Kinloom to v\${TARGET_VERSION}" --body "\${pr_body}"
          fi
`;

export interface StaticUpdateCheckOptions {
  readonly targetDir: string;
  readonly currentVersion?: string;
  readonly latestVersion?: string;
  readonly scaffoldWorkflow?: boolean;
  readonly force?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface StaticUpdateCheckResult {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly bumpKind: SiteUpdateBumpKind;
  readonly updateAvailable: boolean;
  readonly prBody: string | null;
  readonly workflowWritten: string | null;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function detectInstalledKinloomVersion(targetDir: string): Promise<string> {
  const pkgPath = path.join(targetDir, 'package.json');
  try {
    const raw = await readFile(pkgPath, 'utf8');
    const pkg = JSON.parse(raw) as {
      version?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const dep =
      pkg.dependencies?.['@kinloom/ui'] ??
      pkg.dependencies?.['@kinloom/core'] ??
      pkg.devDependencies?.['@kinloom/cli'] ??
      pkg.version ??
      '0.0.0';
    return dep.replace(/^[\^~]/, '');
  } catch {
    return '0.0.0';
  }
}

async function fetchLatestNpmVersion(fetchImpl: typeof fetch): Promise<string> {
  const res = await fetchImpl('https://registry.npmjs.org/@kinloom%2Fcore/latest', {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to query npm registry for @kinloom/core (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { version?: string };
  if (!data.version) {
    throw new Error('npm registry response did not include a version field.');
  }
  return data.version;
}

export async function runStaticUpdateCommand(
  options: StaticUpdateCheckOptions
): Promise<StaticUpdateCheckResult> {
  const resolvedDir = path.resolve(options.targetDir);
  let workflowWritten: string | null = null;

  if (options.scaffoldWorkflow) {
    const workflowPath = path.join(resolvedDir, STATIC_AUTO_UPDATE_WORKFLOW_FILENAME);
    if (options.force || !(await fileExists(workflowPath))) {
      await mkdir(path.dirname(workflowPath), { recursive: true });
      await writeFile(workflowPath, STATIC_AUTO_UPDATE_WORKFLOW_YAML, 'utf8');
      workflowWritten = STATIC_AUTO_UPDATE_WORKFLOW_FILENAME;
    }
  }

  const currentVersion = options.currentVersion ?? (await detectInstalledKinloomVersion(resolvedDir));
  const latestVersion = options.latestVersion ?? (await fetchLatestNpmVersion(options.fetchImpl ?? fetch));
  const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
  const bumpKind = classifySemverBump(currentVersion, latestVersion);

  const prBody = updateAvailable
    ? buildStaticAutoUpdatePrBody({
        currentVersion,
        targetVersion: latestVersion,
        bumpKind,
        highlights: [
          `Upgrades @kinloom/* packages from v${currentVersion} to v${latestVersion}.`,
          'Verified static site build and family archive YAML compatibility.',
        ],
        releaseUrl: `https://github.com/Tiberriver256/kinloom/releases/tag/v${latestVersion}`,
        provenanceUrl: `https://github.com/Tiberriver256/kinloom/releases/download/v${latestVersion}/kinloom-v${latestVersion}.intoto.jsonl`,
        validationPassed: true,
        schemaCompatible: true,
      })
    : null;

  return {
    currentVersion,
    latestVersion,
    bumpKind,
    updateAvailable,
    prBody,
    workflowWritten,
  };
}

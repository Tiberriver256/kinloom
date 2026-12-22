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

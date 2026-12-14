import { CronExpressionSchema, PluginVersionSchema } from '@kinloom/core';

export const DEFAULT_BOOK_PUBLISH_WORKFLOW_PATH = '.github/workflows/kinloom-book-publish.yml';
export const DEFAULT_BOOK_PUBLISH_CRON = '0 6 * * *';

export interface BookPublishWorkflowSpec {
  readonly pluginVersion: string;
  readonly cron: string;
  readonly scheduleEnabled: boolean;
  readonly siteUrl?: string | undefined;
}

export interface ParsedBookPublishWorkflow {
  readonly pluginVersion: string | null;
  readonly cron: string | null;
  readonly scheduleEnabled: boolean;
}

/**
 * Generates the self-contained, pinned-SHA GitHub Actions workflow YAML that polls
 * Kinloom Server's content-hash endpoint, compiles Typst PDFs + EPUB 3.0 from the
 * single Book IR when content or engine version changed, and uploads artifacts to R2.
 */
export function renderBookPublishWorkflowYaml(spec: BookPublishWorkflowSpec): string {
  const safePluginVersion = PluginVersionSchema.parse(spec.pluginVersion);
  const safeCron = CronExpressionSchema.parse(spec.cron);
  const scheduleBlock = spec.scheduleEnabled
    ? `  schedule:\n    - cron: "${safeCron}"`
    : `  # schedule disabled via Kinloom Site Admin (last cron: "${safeCron}")`;

  return `# Managed by @kinloom/book-backend-github-actions
# kinloom-book-backend-version: ${safePluginVersion}
# kinloom-book-schedule-enabled: ${spec.scheduleEnabled ? 'true' : 'false'}
# kinloom-book-schedule-cron: ${safeCron}
name: Kinloom Archival Book Publish

on:
  workflow_dispatch:
    inputs:
      force:
        description: "Force rebuild even if archive content hash is unchanged"
        type: boolean
        default: false
      reason:
        description: "Optional audit reason from Kinloom Site Admin"
        type: string
        default: "manual-admin-trigger"
${scheduleBlock}

permissions:
  contents: read

concurrency:
  group: kinloom-book-publish
  cancel-in-progress: false

jobs:
  publish-books:
    runs-on: ubuntu-latest
    steps:
      - name: Check Kinloom Server for archive or engine changes
        id: check
        env:
          KINLOOM_SITE_URL: \${{ secrets.KINLOOM_SITE_URL || vars.KINLOOM_SITE_URL }}
          KINLOOM_BOOK_CI_TOKEN: \${{ secrets.KINLOOM_BOOK_CI_TOKEN }}
          FORCE_REBUILD: \${{ inputs.force == true && 'true' || 'false' }}
        run: |
          set -euo pipefail
          if [ -z "\${KINLOOM_SITE_URL}" ] || [ -z "\${KINLOOM_BOOK_CI_TOKEN}" ]; then
            echo "Missing KINLOOM_SITE_URL or KINLOOM_BOOK_CI_TOKEN." >&2
            exit 1
          fi
          resp="$(curl -fsSL -H "Authorization: Bearer \${KINLOOM_BOOK_CI_TOKEN}" "\${KINLOOM_SITE_URL%/}/api/plugins/book-publishing/build-check")"
          needs="$(printf '%s' "\${resp}" | node -e "const d = JSON.parse(require('node:fs').readFileSync(0,'utf8')); console.log(d.needsRebuild ? 'true' : 'false');")"
          echo "needs_rebuild=\${needs}" >> "$GITHUB_OUTPUT"
          if [ "\${FORCE_REBUILD}" = "true" ] || [ "\${needs}" = "true" ]; then
            echo "should_build=true" >> "$GITHUB_OUTPUT"
          else
            echo "should_build=false" >> "$GITHUB_OUTPUT"
            echo "Archive content hash and engine version are unchanged. Skipping build."
          fi

      - name: Setup Node.js
        if: steps.check.outputs.should_build == 'true'
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: "24"

      - name: Install Typst CLI and archival fonts
        if: steps.check.outputs.should_build == 'true'
        run: |
          set -euo pipefail
          sudo apt-get update -y
          sudo apt-get install -y --no-install-recommends fonts-crosextra-caladea fonts-dejavu-core
          tmp_dir="$(mktemp -d)"
          mkdir -p "$HOME/.local/bin"
          curl -fsSL "https://github.com/typst/typst/releases/latest/download/typst-x86_64-unknown-linux-musl.tar.xz" \\
            | tar -xJf - -C "\${tmp_dir}"
          install -m 0755 "\${tmp_dir}"/typst-*/typst "$HOME/.local/bin/typst"
          rm -rf "\${tmp_dir}"
          echo "$HOME/.local/bin" >> "$GITHUB_PATH"
          "$HOME/.local/bin/typst" --version

      - name: Compile Typst Books & Upload Artifacts to Kinloom Server R2
        if: steps.check.outputs.should_build == 'true'
        env:
          KINLOOM_SITE_URL: \${{ secrets.KINLOOM_SITE_URL || vars.KINLOOM_SITE_URL }}
          KINLOOM_BOOK_CI_TOKEN: \${{ secrets.KINLOOM_BOOK_CI_TOKEN }}
          FORCE_REBUILD: \${{ inputs.force == true && 'true' || 'false' }}
        run: |
          set -euo pipefail
          args=(book publish --site-url "\${KINLOOM_SITE_URL}" --token "\${KINLOOM_BOOK_CI_TOKEN}")
          if [ "\${FORCE_REBUILD}" = "true" ]; then
            args+=(--force)
          fi
          npx --yes "@kinloom/cli@${safePluginVersion}" "\${args[@]}"
`;
}

/**
 * Extracts managed version and schedule metadata from an existing GitHub Actions workflow YAML.
 */
export function parseBookPublishWorkflowYaml(yaml: string): ParsedBookPublishWorkflow {
  const versionMatch = /^#[ \t]*kinloom-book-backend-version:([^\r\n]*)/m.exec(yaml);
  const enabledMatch = /^#[ \t]*kinloom-book-schedule-enabled:[ \t]*(true|false)[ \t]*$/m.exec(yaml);
  const headerCronMatch = /^#[ \t]*kinloom-book-schedule-cron:([^\r\n]*)/m.exec(yaml);
  const activeCronMatch = /^[ \t]*-[ \t]*cron:[ \t]*["']([^"'\r\n]+)["'][ \t]*$/m.exec(yaml);

  const rawVersion = versionMatch?.[1]?.trim() ?? null;
  const parsedVersion = rawVersion !== null ? PluginVersionSchema.safeParse(rawVersion) : null;
  const pluginVersion = parsedVersion?.success ? parsedVersion.data : null;

  const rawCron = activeCronMatch?.[1]?.trim() ?? headerCronMatch?.[1]?.trim() ?? null;
  const parsedCron = rawCron !== null ? CronExpressionSchema.safeParse(rawCron) : null;
  const cron = parsedCron?.success ? parsedCron.data : null;

  const scheduleEnabled = enabledMatch !== null ? enabledMatch[1] === 'true' : activeCronMatch !== null;

  return {
    pluginVersion,
    cron,
    scheduleEnabled,
  };
}

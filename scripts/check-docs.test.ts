import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAdminConfigParity,
  checkAdminRunbookParity,
  checkCliFlagParity,
  checkCliInventoryParity,
  checkCompanionGuideDrift,
  checkDocInventoryParity,
  checkDocsHubCoverage,
  checkFeedDocsParity,
  checkMarkdownLinks,
  checkPluginRegistryParity,
  checkSecurityAndAccessDocsParity,
  checkServerPluginHookParity,
  checkSiteUpdateDocsDrift,
  checkSyntheticEmailDomains,
  checkUiPluginSlotParity,
  collectArchitectureRuleIds,
  collectBuildSitemapXmlOptionKeys,
  collectCheckedDocFiles,
  collectCheckGates,
  collectCliBookSubcommands,
  collectCliEmbeddedGuides,
  collectCliFlagInventory,
  collectCliRecordCommands,
  collectCoreD1Migrations,
  collectCoreMajorVersion,
  collectCorePackageExports,
  collectParameterizedDynamicOgRoutes,
  collectPluginRegistries,
  collectPluginSdkExports,
  collectPrerenderStaticJsonKeys,
  collectSecurityHeaderPolicies,
  collectSeoRuntimeExports,
  collectServerPluginContractMembers,
  collectSiteConfigSchemaInventory,
  collectUiPluginSlotNames,
  collectUserRoles,
  collectVerifyHelpSpec,
  collectVitestProjects,
  collectWorkerEnvProperties,
  collectWorkspaceInventory,
  extractHeadingSlugs,
  extractTypecheckSnippets,
  hasOgPreviewRouteRegistered,
  runDocsCheck,
  slugifyHeading,
  typecheckDocSnippets,
} from './check-docs.mjs';

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-check-docs-test-'));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/check-docs.mjs', () => {
  it('slugifies headings with GitHub-compatible duplicate suffixes and ignores fenced code blocks', () => {
    expect(slugifyHeading('1. Server plugins (`@kinloom/server` and `@kinloom/core`)')).toBe(
      '1-server-plugins-kinloomserver-and-kinloomcore'
    );
    expect(slugifyHeading('Overview & Setup')).toBe('overview--setup');

    const md = [
      '# Title',
      '## Setup',
      '```md',
      '## Fake Heading Inside Fence',
      '```',
      '## Setup',
      '## `plugin_migrations` table',
    ].join('\n');

    const slugs = extractHeadingSlugs(md);
    expect(slugs.has('title')).toBe(true);
    expect(slugs.has('setup')).toBe(true);
    expect(slugs.has('setup-1')).toBe(true);
    expect(slugs.has('plugin_migrations-table')).toBe(true);
    expect(slugs.has('fake-heading-inside-fence')).toBe(false);
  });

  it('validates relative file links and heading anchors while ignoring fenced and inline code', () => {
    const repoDir = createTempRepo({
      'README.md': [
        '# Home',
        'See [Guide](docs/guide.md#usage) and [Local](#home).',
        'Inline `[ignored](docs/does-not-exist.md)` stays ignored.',
        '```md',
        '[fenced-ignored](docs/missing-in-fence.md#nope)',
        '```',
        'External [site](https://example.org/docs) is skipped.',
      ].join('\n'),
      'docs/guide.md': ['# Guide', '## Usage', 'Back to [README](../README.md#home).'].join('\n'),
    });

    const violations = checkMarkdownLinks(repoDir, ['README.md', 'docs/guide.md']);
    expect(violations).toEqual([]);
  });

  it('flags broken relative file links and missing heading anchors with accurate line numbers', () => {
    const repoDir = createTempRepo({
      'README.md': [
        '# Home',
        'Bad file: [Missing](docs/missing.md)',
        'Bad anchor: [Guide](docs/guide.md#nonexistent-anchor)',
      ].join('\n'),
      'docs/guide.md': '# Guide\n## Real Section\n',
    });

    const violations = checkMarkdownLinks(repoDir, ['README.md', 'docs/guide.md']);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({
      rule: 'broken-relative-link',
      file: 'README.md',
      line: 2,
    });
    expect(violations[1]).toMatchObject({
      rule: 'broken-heading-anchor',
      file: 'README.md',
      line: 3,
    });
  });

  it('allows synthetic email domains and rejects real email domains in docs', () => {
    const repoDir = createTempRepo({
      'docs/ok.md': [
        'Allowed: steward@archive.example',
        'Allowed: steward@archive.example.test',
        'Allowed: demo@example.com',
        'Allowed: demo@example.org',
        'Allowed: 12345+bot@users.noreply.github.com',
        'Package scope @kinloom/core is not an email.',
      ].join('\n'),
      'docs/bad.md': ['Line one', 'Contact person@real-company.net for access.'].join('\n'),
    });

    expect(checkSyntheticEmailDomains(repoDir, ['docs/ok.md'])).toEqual([]);
    const bad = checkSyntheticEmailDomains(repoDir, ['docs/bad.md']);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({
      rule: 'non-synthetic-email-domain',
      file: 'docs/bad.md',
      line: 2,
    });
  });

  it('extracts ts and tsx kinloom-check fenced blocks with accurate start lines', () => {
    const md = [
      '# Example',
      '```ts',
      'const ignored = 1;',
      '```',
      '```ts kinloom-check',
      'export const a: number = 1;',
      '```',
      '```tsx kinloom-check',
      'export const view = () => null;',
      '```',
    ].join('\n');

    const snippets = extractTypecheckSnippets(md, 'docs/developers/sample.md');
    expect(snippets).toHaveLength(2);
    expect(snippets[0]).toEqual({
      file: 'docs/developers/sample.md',
      startLine: 6,
      lang: 'ts',
      code: 'export const a: number = 1;',
    });
    expect(snippets[1]).toEqual({
      file: 'docs/developers/sample.md',
      startLine: 9,
      lang: 'tsx',
      code: 'export const view = () => null;',
    });
  });

  it('passes full docs check and compiles live docs/developers kinloom-check snippets', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const result = runDocsCheck({ rootDir: repoRoot, typecheckSnippets: true });
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.snippetCount).toBeGreaterThanOrEqual(4);
  });

  it('reports TypeScript errors mapped back to the originating markdown line', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const badRelPath = path.join('node_modules', '.cache', `bad-snippet-${process.pid}.md`);
    const badAbsPath = path.join(repoRoot, badRelPath);
    fs.mkdirSync(path.dirname(badAbsPath), { recursive: true });
    fs.writeFileSync(
      badAbsPath,
      ['# Broken Snippet', '', '```ts kinloom-check', 'const count: number = "not-a-number";', '```'].join(
        '\n'
      ),
      'utf8'
    );

    try {
      const result = typecheckDocSnippets(repoRoot, [badRelPath]);
      expect(result.snippetCount).toBe(1);
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0]).toMatchObject({
        rule: 'snippet-typecheck',
        file: badRelPath,
        line: 4,
      });
      expect(result.violations[0].message).toContain('TS2322');
    } finally {
      fs.rmSync(badAbsPath, { force: true });
    }
  });

  it('collects workspace, check-gate, and Vitest project inventories and passes when core docs match', () => {
    const repoDir = createTempRepo({
      'package.json': JSON.stringify({
        workspaces: ['packages/*', 'apps/*'],
        scripts: {
          check: 'npm run check:arch && npm run lint && npm test && npm run check:prose',
        },
      }),
      'packages/core/package.json': JSON.stringify({ name: '@kinloom/core' }),
      'apps/docs/package.json': JSON.stringify({ name: '@kinloom/docs' }),
      'vitest.config.ts': [
        'export default defineConfig({',
        '  test: {',
        '    projects: [',
        "      { test: { name: 'node' } },",
        "      { test: { name: 'ui-jsdom' } },",
        '    ],',
        '  },',
        '});',
      ].join('\n'),
      'README.md':
        'Workspaces: `@kinloom/core`, `apps/docs`. Gates: `check:arch`, `lint`, `test`, `check:prose`.',
      'CONTRIBUTING.md':
        'Workspaces: `packages/core`, `@kinloom/docs`. Gates: `npm run check:arch`, `npm run lint`, `npm test`, `npm run check:prose`.',
      'AGENTS.md':
        'Workspaces: `packages/core`, `apps/docs`. Gates: `npm run check:arch`, `npm run lint`, `npm test`, `npm run check:prose`.',
      'docs/developers/architecture.md':
        'Workspaces: `@kinloom/core`, `@kinloom/docs`. Gates: `check:arch`, `lint`, `test`, `check:prose`. Projects: `node`, `ui-jsdom`.',
    });

    expect(collectWorkspaceInventory(repoDir)).toEqual([
      { relDir: 'apps/docs', name: '@kinloom/docs' },
      { relDir: 'packages/core', name: '@kinloom/core' },
    ]);
    expect(collectCheckGates(repoDir)).toEqual(['check:arch', 'lint', 'test', 'check:prose']);
    expect(collectVitestProjects(repoDir)).toEqual(['node', 'ui-jsdom']);
    expect(checkDocInventoryParity(repoDir)).toEqual([]);
  });

  it('flags missing workspace names, omitted check gates, and omitted Vitest projects with file paths', () => {
    const repoDir = createTempRepo({
      'package.json': JSON.stringify({
        workspaces: ['packages/*'],
        scripts: {
          check: 'npm run check:arch && npm test && npm run check:user-guide',
        },
      }),
      'packages/core/package.json': JSON.stringify({ name: '@kinloom/core' }),
      'packages/book-backend-static/package.json': JSON.stringify({
        name: '@kinloom/book-backend-static',
      }),
      'vitest.config.ts': [
        'export default defineConfig({',
        '  test: {',
        '    projects: [',
        "      { test: { name: 'node' } },",
        "      { test: { name: 'typst-pdf' } },",
        '    ],',
        '  },',
        '});',
      ].join('\n'),
      'README.md': 'Only `@kinloom/core`. Gates: `check:arch`, `test`.',
      'CONTRIBUTING.md':
        'Workspaces: `@kinloom/core`, `@kinloom/book-backend-static`. Gates: `npm run check:arch`, `npm test`, `npm run check:user-guide`.',
      'AGENTS.md':
        'Workspaces: `packages/core`, `packages/book-backend-static`. Gates: `npm run check:arch`, `npm test`, `npm run check:user-guide`.',
      'docs/developers/architecture.md':
        'Workspaces: `@kinloom/core`, `@kinloom/book-backend-static`. Gates: `check:arch`, `test`, `check:user-guide`. Projects: `node`.',
    });

    const violations = checkDocInventoryParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-workspace-doc',
        file: 'README.md',
        line: 1,
        message:
          "Core doc 'README.md' does not document workspace '@kinloom/book-backend-static' (packages/book-backend-static).",
      },
      {
        rule: 'missing-check-gate-doc',
        file: 'README.md',
        line: 1,
        message: "Core doc 'README.md' does not document npm run check gate 'check:user-guide'.",
      },
      {
        rule: 'missing-vitest-project-doc',
        file: 'docs/developers/architecture.md',
        line: 1,
        message: "Core doc 'docs/developers/architecture.md' does not document Vitest project 'typst-pdf'.",
      },
    ]);
  });

  it('passes docs hub coverage when every top-level docs/*.md guide is linked and ignores docs/plans/', () => {
    const repoDir = createTempRepo({
      'docs/README.md': [
        '# Docs hub',
        '- [Weekly Digest](weekly-digest.md)',
        '- [Onboarding](./onboarding-ux.md#role-tailored-journeys)',
      ].join('\n'),
      'docs/weekly-digest.md': '# Weekly Digest\n',
      'docs/onboarding-ux.md': '# Onboarding\n## Role-Tailored Journeys\n',
      'docs/plans/archived-plan.md': '# Archived Plan\n',
    });

    expect(checkDocsHubCoverage(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('fails docs hub coverage when an active top-level docs/*.md guide is missing from docs/README.md', () => {
    const repoDir = createTempRepo({
      'docs/README.md': ['# Docs hub', '- [Weekly Digest](weekly-digest.md)'].join('\n'),
      'docs/weekly-digest.md': '# Weekly Digest\n',
      'docs/unlisted-guide.md': '# Unlisted Guide\n',
      'docs/plans/archived-plan.md': '# Archived Plan\n',
    });

    const violations = checkDocsHubCoverage(repoDir);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      rule: 'unindexed-doc-guide',
      file: 'docs/README.md',
      line: 1,
    });
    expect(violations[0].message).toContain('docs/unlisted-guide.md');

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual(
      expect.objectContaining({
        rule: 'unindexed-doc-guide',
        file: 'docs/README.md',
      })
    );
  });

  it('passes companion-guide drift guard on accurate docs/guide/*.md and ignores historical docs outside docs/guide/', () => {
    const repoDir = createTempRepo({
      'docs/guide/protecting-living-relatives.md': [
        '# Protecting living relatives',
        'If both birth and death dates are blank, Kinloom defaults that undated Person to deceased.',
        'Always set Living status to Living person explicitly for undated living relatives.',
      ].join('\n'),
      'docs/guide/resolving-conflicting-memories.md': [
        '# Resolving conflicting memories',
        'Select Edit on a Person Profile, or select Edit Page on a Place Profile.',
        'Temporary guests can select Sign in for lasting access.',
        '```md',
        'Sign in to edit and Edit Page inside a fenced block are ignored.',
        '```',
      ].join('\n'),
      'docs/ux-audit-wave-50.md': [
        '# Historical UX audit',
        'Previous UI used Sign in to edit and Edit Page, and blank dates default to living.',
      ].join('\n'),
    });

    expect(checkCompanionGuideDrift(repoDir)).toEqual([]);
  });

  it('flags reintroduced stale UI labels and inverted blank-date privacy claims in docs/guide/*.md', () => {
    const repoDir = createTempRepo({
      'docs/guide/protecting-living-relatives.md': [
        '# Protecting living relatives',
        'Because Kinloom conservatively treats undated people as potentially living, an ancestor may hide.',
        'Blank dates default to living in public views.',
      ].join('\n'),
      'docs/guide/resolving-conflicting-memories.md': [
        '# Resolving conflicting memories',
        'You will not see the Edit Page button on a Person Profile.',
        'Select Sign in to edit in the top navigation bar.',
      ].join('\n'),
      'docs/guide/importing-and-exporting-gedcom.md': [
        '# GEDCOM',
        'In the profile header, select Export GEDCOM.',
      ].join('\n'),
    });

    const violations = checkCompanionGuideDrift(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'companion-guide-stale-ui-label',
        file: 'docs/guide/importing-and-exporting-gedcom.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'companion-guide-privacy-drift',
        file: 'docs/guide/protecting-living-relatives.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'companion-guide-privacy-drift',
        file: 'docs/guide/protecting-living-relatives.md',
        line: 3,
      }),
      expect.objectContaining({
        rule: 'companion-guide-stale-ui-label',
        file: 'docs/guide/resolving-conflicting-memories.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'companion-guide-stale-ui-label',
        file: 'docs/guide/resolving-conflicting-memories.md',
        line: 3,
      }),
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'companion-guide-privacy-drift' }),
        expect.objectContaining({ rule: 'companion-guide-stale-ui-label' }),
      ])
    );
  });

  it('passes site-update drift guard on accurate docs and ignores fences, inline code, links, unrelated Confirm Restore, and historical docs', () => {
    const repoDir = createTempRepo({
      'README.md': 'Automatic updates use pre-update version checkpoints and two-step Restore v1.6.9.',
      'docs/README.md':
        '| [Automatic updates](admin/automatic-updates.md) | Reference | Pre-update version checkpoints and rollback. |',
      'docs/admin/automatic-updates.md': [
        '# Automatic updates',
        'Go to **Updates & Rollback** > **Version Checkpoints & Rollback** and select **Restore v1.6.9**.',
        'Keep **Record a version checkpoint before updating** and **Always record a version checkpoint before updating** checked.',
        'Pass optional `--flag` data snapshot without bridging across inline code.',
        'Select **Confirm Restore** to recover a deleted person from Trash.',
        'Inline code like `Safety Checkpoints & Rollback` and `optional data snapshot` is ignored.',
        'Link destinations like [Updates](./pre-update-backup-checkpoints.md) and https://example.com/optional-data-snapshot are ignored.',
        '```md',
        'Safety Checkpoints & Rollback and Optional (with data snapshot) inside a backtick fence are ignored.',
        '```',
        '~~~md',
        'Save a backup checkpoint before updating and data-snapshot rollback inside a tilde fence are ignored.',
        '~~~',
      ].join('\n'),
      'docs/plans/v1.6.9-checkpoints.md': [
        '# Historical plan',
        'Replaced Safety Checkpoints & Rollback and Optional (with data snapshot).',
      ].join('\n'),
      'docs/architecture-scorecard.md': [
        '# Historical scorecard',
        'Pre-update backup checkpoints and Confirm Restore v1.0.0.',
      ].join('\n'),
      'docs/ux-audit-wave-50.md': [
        '# Historical UX audit',
        'Old UI showed Safety Checkpoints & Rollback and Confirm Restore v1.0.0.',
      ].join('\n'),
    });

    expect(checkSiteUpdateDocsDrift(repoDir)).toEqual([]);
    expect(checkSiteUpdateDocsDrift()).toEqual([]);
  });

  it('flags every stale site-update UI label and removed data-snapshot claim independently with exact counts and line numbers across checked docs', () => {
    const repoDir = createTempRepo({
      'README.md': 'Uses pre-update backup checkpoints for safety.',
      'docs/admin/automatic-updates.md': [
        '# Automatic updates',
        'Open **Safety Checkpoints & Rollback**.',
        'Keep **Save a backup checkpoint before updating** checked.',
        'Keep **Always create a data backup checkpoint before updating** checked.',
        'Select **Confirm Restore v1.6.9**.',
        'Leave **Also restore family archive data** unchecked.',
        'Use **Export** or Cloudflare D1 Time Travel for data recovery.',
        'Supports an optional local archive-data snapshot.',
        'Supports Optional (with data snapshot) recovery.',
        'Rollback restores archive data to the checkpoint revision snapshot.',
        'Run data-snapshot rollback after a failed edit.',
        'Saves a local rollback snapshot of core structured archive records.',
      ].join('\n'),
    });

    const violations = checkSiteUpdateDocsDrift(repoDir);
    expect(violations).toHaveLength(12);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'README.md',
        line: 1,
        message: expect.stringContaining('pre-update version checkpoint'),
      }),
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'docs/admin/automatic-updates.md',
        line: 2,
        message: expect.stringContaining('Version Checkpoints & Rollback'),
      }),
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'docs/admin/automatic-updates.md',
        line: 3,
        message: expect.stringContaining('Record a version checkpoint before updating'),
      }),
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'docs/admin/automatic-updates.md',
        line: 4,
        message: expect.stringContaining('Always record a version checkpoint before updating'),
      }),
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'docs/admin/automatic-updates.md',
        line: 5,
        message: expect.stringContaining('Confirm Restore v…'),
      }),
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'docs/admin/automatic-updates.md',
        line: 6,
        message: expect.stringContaining('Also restore family archive data'),
      }),
      expect.objectContaining({
        rule: 'site-update-stale-ui-label',
        file: 'docs/admin/automatic-updates.md',
        line: 7,
        message: expect.stringContaining("Nonexistent Admin UI 'Export' button"),
      }),
      expect.objectContaining({
        rule: 'site-update-data-rollback-drift',
        file: 'docs/admin/automatic-updates.md',
        line: 8,
        message: expect.stringContaining('optional archive-data snapshot'),
      }),
      expect.objectContaining({
        rule: 'site-update-data-rollback-drift',
        file: 'docs/admin/automatic-updates.md',
        line: 9,
        message: expect.stringContaining('Optional (with data snapshot)'),
      }),
      expect.objectContaining({
        rule: 'site-update-data-rollback-drift',
        file: 'docs/admin/automatic-updates.md',
        line: 10,
        message: expect.stringContaining('restores archive data to a checkpoint snapshot'),
      }),
      expect.objectContaining({
        rule: 'site-update-data-rollback-drift',
        file: 'docs/admin/automatic-updates.md',
        line: 11,
        message: expect.stringContaining('archive-data snapshot rollback'),
      }),
      expect.objectContaining({
        rule: 'site-update-data-rollback-drift',
        file: 'docs/admin/automatic-updates.md',
        line: 12,
        message: expect.stringContaining('local rollback snapshot of archive records'),
      }),
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(
      result.violations.filter(
        (v) => v.rule === 'site-update-stale-ui-label' || v.rule === 'site-update-data-rollback-drift'
      )
    ).toHaveLength(12);
  });

  it('collects core exports, plugin-sdk subpaths, and architecture rule IDs and passes when documented', () => {
    const repoDir = createTempRepo({
      'packages/core/package.json': JSON.stringify({
        name: '@kinloom/core',
        exports: {
          '.': { import: './dist/index.js' },
          './plugin-sdk': { import: './dist/plugin-sdk.js' },
          './schemas': { import: './dist/schemas/index.js' },
          './schemas/bundle-lazy': { import: './dist/schemas/bundleLazy.js' },
        },
      }),
      'packages/server/package.json': JSON.stringify({
        name: '@kinloom/server',
        exports: {
          '.': { import: './dist/index.js' },
          './plugin-sdk': { import: './dist/plugin-sdk.js' },
        },
      }),
      'packages/ui/package.json': JSON.stringify({
        name: '@kinloom/ui',
        exports: {
          '.': { import: './dist/index.js' },
          './plugin-sdk': { import: './dist/plugin-sdk.js' },
        },
      }),
      'scripts/check-architecture.mjs': [
        "addViolation('no-server-core-plugin-import', file, 1, 'msg');",
        "addViolation('tracked-ui-lazy-import', file, 2, 'msg');",
        'const CODE_ESCAPE_RULES = [',
        "  ['no-explicit-any', /any/g, 'Disallowed any'],",
        '];',
      ].join('\n'),
      'docs/developers/core-sdk-reference.md':
        'Entrypoints: `@kinloom/core`, `@kinloom/core/plugin-sdk`, `@kinloom/core/schemas`, `@kinloom/core/schemas/bundle-lazy`.',
      'docs/developers/plugin-api-reference.md':
        'SDKs: `@kinloom/core/plugin-sdk`, `@kinloom/server/plugin-sdk`, `@kinloom/ui/plugin-sdk`.',
      'docs/developers/architecture.md':
        'Rules: `no-server-core-plugin-import`, `tracked-ui-lazy-import`, `no-explicit-any`.',
    });

    expect(collectCorePackageExports(repoDir)).toEqual([
      { subpath: '.', specifier: '@kinloom/core' },
      { subpath: './plugin-sdk', specifier: '@kinloom/core/plugin-sdk' },
      { subpath: './schemas', specifier: '@kinloom/core/schemas' },
      { subpath: './schemas/bundle-lazy', specifier: '@kinloom/core/schemas/bundle-lazy' },
    ]);
    expect(collectPluginSdkExports(repoDir)).toEqual([
      '@kinloom/core/plugin-sdk',
      '@kinloom/server/plugin-sdk',
      '@kinloom/ui/plugin-sdk',
    ]);
    expect(collectArchitectureRuleIds(repoDir)).toEqual([
      'no-explicit-any',
      'no-server-core-plugin-import',
      'tracked-ui-lazy-import',
    ]);
    expect(checkDocInventoryParity(repoDir)).toEqual([]);
  });

  it('flags undocumented core exports, plugin-sdk subpaths, and architecture rules with actionable rule IDs', () => {
    const repoDir = createTempRepo({
      'packages/core/package.json': JSON.stringify({
        name: '@kinloom/core',
        exports: {
          '.': { import: './dist/index.js' },
          './plugin-sdk': { import: './dist/plugin-sdk.js' },
          './schemas': { import: './dist/schemas/index.js' },
          './schemas/bundle-lazy': { import: './dist/schemas/bundleLazy.js' },
        },
      }),
      'packages/server/package.json': JSON.stringify({
        name: '@kinloom/server',
        exports: {
          './plugin-sdk': { import: './dist/plugin-sdk.js' },
        },
      }),
      'packages/ui/package.json': JSON.stringify({
        name: '@kinloom/ui',
        exports: {
          './plugin-sdk': { import: './dist/plugin-sdk.js' },
        },
      }),
      'scripts/check-architecture.mjs': [
        "addViolation('no-server-core-plugin-import', file, 1, 'msg');",
        "addViolation('tracked-ui-lazy-import', file, 2, 'msg');",
        'const COMMENT_ESCAPE_RULES = [',
        "  ['no-ts-ignore', /@ts-ignore/g, 'Disallowed'],",
        '];',
      ].join('\n'),
      // Notice: mentions @kinloom/core/schemas/bundle-lazy but omits @kinloom/core/schemas and @kinloom/core/plugin-sdk
      'docs/developers/core-sdk-reference.md':
        'Entrypoints: `@kinloom/core` and `@kinloom/core/schemas/bundle-lazy`.',
      'docs/developers/plugin-api-reference.md':
        'SDKs: `@kinloom/core/plugin-sdk` and `@kinloom/server/plugin-sdk`.',
      'docs/developers/architecture.md': 'Rules: `no-server-core-plugin-import`.',
    });

    const violations = checkDocInventoryParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-core-export-doc',
        file: 'docs/developers/core-sdk-reference.md',
        line: 1,
        message:
          "Core doc 'docs/developers/core-sdk-reference.md' does not document @kinloom/core export '@kinloom/core/plugin-sdk' ('./plugin-sdk').",
      },
      {
        rule: 'missing-core-export-doc',
        file: 'docs/developers/core-sdk-reference.md',
        line: 1,
        message:
          "Core doc 'docs/developers/core-sdk-reference.md' does not document @kinloom/core export '@kinloom/core/schemas' ('./schemas').",
      },
      {
        rule: 'missing-plugin-sdk-doc',
        file: 'docs/developers/plugin-api-reference.md',
        line: 1,
        message:
          "Core doc 'docs/developers/plugin-api-reference.md' does not document Plugin SDK subpath '@kinloom/ui/plugin-sdk'.",
      },
      {
        rule: 'missing-architecture-rule-doc',
        file: 'docs/developers/architecture.md',
        line: 1,
        message:
          "Core doc 'docs/developers/architecture.md' does not document architecture rule 'no-ts-ignore'.",
      },
      {
        rule: 'missing-architecture-rule-doc',
        file: 'docs/developers/architecture.md',
        line: 1,
        message:
          "Core doc 'docs/developers/architecture.md' does not document architecture rule 'tracked-ui-lazy-import'.",
      },
    ]);
  });

  it('extracts plugin registries from source files and passes parity when plugin-api-reference.md matches', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/pluginRouting.ts': [
        'export const RESERVED_SERVER_ROUTE_PREFIXES: readonly string[] = [',
        "  '/api/health',",
        "  '/api/bootstrap',",
        "  '/robots.txt',",
        '];',
      ].join('\n'),
      'packages/server/src/http/pluginMigrations.ts': [
        'export const FORBIDDEN_PLUGIN_CORE_TABLES: ReadonlySet<string> = new Set([',
        "  'entities',",
        "  'revision_batches',",
        ']);',
      ].join('\n'),
      'packages/ui/src/plugins/validatePlugins.ts': [
        'export const RESERVED_UI_ROUTE_PATHS: readonly string[] = [',
        "  '/',",
        "  '/research',",
        "  '/ai-assistants',",
        '];',
      ].join('\n'),
      'docs/developers/plugin-api-reference.md': [
        '# Plugin API reference',
        '',
        '### Reserved server route prefixes',
        'Collisions with `RESERVED_SERVER_ROUTE_PREFIXES`: `/api/health`, `/api/bootstrap`, and `/robots.txt`.',
        '',
        '### SQL namespace and scope guard rules',
        'Rejects all 2 core tables in `FORBIDDEN_PLUGIN_CORE_TABLES`: `entities` and `revision_batches`.',
        '',
        '## UI plugin contracts (`@kinloom/ui`)',
        'Rejects collisions with `RESERVED_UI_ROUTE_PATHS` (`/`, `/research`, `/ai-assistants`).',
      ].join('\n'),
    });

    expect(collectPluginRegistries(repoDir)).toEqual({
      RESERVED_SERVER_ROUTE_PREFIXES: ['/api/health', '/api/bootstrap', '/robots.txt'],
      FORBIDDEN_PLUGIN_CORE_TABLES: ['entities', 'revision_batches'],
      RESERVED_UI_ROUTE_PATHS: ['/', '/research', '/ai-assistants'],
    });
    expect(checkPluginRegistryParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('flags missing entries, obsolete entries, and stale counts in plugin-api-reference.md', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/pluginRouting.ts': [
        'export const RESERVED_SERVER_ROUTE_PREFIXES: readonly string[] = [',
        "  '/api/health',",
        "  '/api/bootstrap',",
        '];',
      ].join('\n'),
      'packages/server/src/http/pluginMigrations.ts': [
        'export const FORBIDDEN_PLUGIN_CORE_TABLES: ReadonlySet<string> = new Set([',
        "  'entities',",
        "  'revision_batches',",
        ']);',
      ].join('\n'),
      'packages/ui/src/plugins/validatePlugins.ts': [
        'export const RESERVED_UI_ROUTE_PATHS: readonly string[] = [',
        "  '/',",
        "  '/research',",
        '];',
      ].join('\n'),
      'docs/developers/plugin-api-reference.md': [
        '# Plugin API reference',
        '',
        'Collisions with `RESERVED_SERVER_ROUTE_PREFIXES`: `/api/health` and `/api/legacy`.',
        'Rejects all 17 core tables in `FORBIDDEN_PLUGIN_CORE_TABLES`: `entities`.',
        'Rejects collisions with `RESERVED_UI_ROUTE_PATHS` (`/`).',
      ].join('\n'),
    });

    const violations = checkPluginRegistryParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-plugin-registry-entry',
        file: 'docs/developers/plugin-api-reference.md',
        line: 3,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' is missing '/api/bootstrap' from 'RESERVED_SERVER_ROUTE_PREFIXES' (packages/server/src/http/pluginRouting.ts).",
      },
      {
        rule: 'obsolete-plugin-registry-entry',
        file: 'docs/developers/plugin-api-reference.md',
        line: 3,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' lists obsolete entry '/api/legacy' not present in 'RESERVED_SERVER_ROUTE_PREFIXES' (packages/server/src/http/pluginRouting.ts).",
      },
      {
        rule: 'stale-plugin-registry-count',
        file: 'docs/developers/plugin-api-reference.md',
        line: 4,
        message:
          "Stated count for 'FORBIDDEN_PLUGIN_CORE_TABLES' is 17, but 'packages/server/src/http/pluginMigrations.ts' defines 2 entries.",
      },
      {
        rule: 'missing-plugin-registry-entry',
        file: 'docs/developers/plugin-api-reference.md',
        line: 4,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' is missing 'revision_batches' from 'FORBIDDEN_PLUGIN_CORE_TABLES' (packages/server/src/http/pluginMigrations.ts).",
      },
      {
        rule: 'missing-plugin-registry-entry',
        file: 'docs/developers/plugin-api-reference.md',
        line: 5,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' is missing '/research' from 'RESERVED_UI_ROUTE_PATHS' (packages/ui/src/plugins/validatePlugins.ts).",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(5);
  });

  it('extracts live plugin registries from the repository and passes parity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const registries = collectPluginRegistries(repoRoot);
    expect(registries.RESERVED_SERVER_ROUTE_PREFIXES.length).toBeGreaterThanOrEqual(35);
    expect(registries.RESERVED_SERVER_ROUTE_PREFIXES).toContain('/api/bootstrap');
    expect(registries.FORBIDDEN_PLUGIN_CORE_TABLES.length).toBeGreaterThanOrEqual(23);
    expect(registries.FORBIDDEN_PLUGIN_CORE_TABLES).toContain('revision_batches');
    expect(registries.RESERVED_UI_ROUTE_PATHS.length).toBeGreaterThanOrEqual(14);
    expect(registries.RESERVED_UI_ROUTE_PATHS).toContain('/ai-assistants');
    expect(checkPluginRegistryParity(repoRoot)).toEqual([]);
  });

  it('collects CLI command, guide, and book subcommand inventories (ignoring comments) and passes parity when docs match', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/commands/records/registry.ts': [
        'export const RECORD_COMMAND_SPECS: readonly RecordCommandSpec[] = [',
        "  // { kind: 'native', command: 'commented-out' },",
        "  /* { kind: 'guide-only', command: 'block-commented' }, */",
        "  { kind: 'native', command: 'nara', aliases: [] },",
        "  { kind: 'native', command: 'grpl', aliases: [] },",
        '];',
      ].join('\n'),
      'packages/cli/src/guides/index.ts': [
        'export const EMBEDDED_GUIDES: readonly EmbeddedGuide[] = [',
        '  // COMMENTED_GUIDE,',
        '  /* ANOTHER_COMMENTED_GUIDE, */',
        '  NARA_GUIDE,',
        '  GRPL_GUIDE,',
        '  OCR_GUIDE,',
        '];',
      ].join('\n'),
      'packages/cli/src/plugins/bookPublishing.ts': [
        'function createBookCommand() {',
        '  return {',
        '    async run(args) {',
        '      const [subcommand] = args;',
        '      switch (subcommand) {',
        "        // case 'commented':",
        "        case 'build':",
        '          return 0;',
        "        case 'quote':",
        '          return 0;',
        "        case 'publish':",
        '          return 0;',
        '        default:',
        '          return 1;',
        '      }',
        '    },',
        '  };',
        '}',
      ].join('\n'),
      'README.md':
        '| `packages/cli` | `@kinloom/cli` | CLI with 2 archival/OCR/audio commands, and 3 embedded guides (`kinloom guide`). |',
      'docs/README.md': '# Docs\n- [Book Publishing](book-publishing.md)\n',
      'docs/book-publishing.md': [
        '# Book publishing',
        'Once registered, the `kinloom book` command provides three subcommands: `build`, `quote`, and `publish`.',
      ].join('\n'),
    });

    expect(collectCliRecordCommands(repoDir)).toEqual(['nara', 'grpl']);
    expect(collectCliEmbeddedGuides(repoDir)).toEqual(['NARA_GUIDE', 'GRPL_GUIDE', 'OCR_GUIDE']);
    expect(collectCliBookSubcommands(repoDir)).toEqual(['build', 'quote', 'publish']);
    expect(checkCliInventoryParity(repoDir)).toEqual([]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('flags stale README CLI counts and stale or mismatched kinloom book subcommands in docs/book-publishing.md', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/commands/records/registry.ts': [
        'export const RECORD_COMMAND_SPECS = [',
        "  { kind: 'native', command: 'nara' },",
        "  { kind: 'native', command: 'grpl' },",
        '];',
      ].join('\n'),
      'packages/cli/src/guides/index.ts': [
        'export const EMBEDDED_GUIDES = [',
        '  NARA_GUIDE,',
        '  GRPL_GUIDE,',
        '  OCR_GUIDE,',
        '];',
      ].join('\n'),
      'packages/cli/src/plugins/bookPublishing.ts': [
        'function createBookCommand() {',
        '  switch (subcommand) {',
        "    case 'build':",
        '      return 0;',
        "    case 'quote':",
        '      return 0;',
        "    case 'submit':",
        '      return 0;',
        "    case 'status':",
        '      return 0;',
        "    case 'publish':",
        '      return 0;',
        '    default:',
        '      return 1;',
        '  }',
        '}',
      ].join('\n'),
      'README.md': [
        '# Kinloom',
        'CLI covers 1 archival/OCR/audio commands, and 2 embedded guides (`kinloom guide`).',
      ].join('\n'),
      'docs/README.md': '# Docs\n- [Book Publishing](book-publishing.md)\n',
      'docs/book-publishing.md': [
        '# Book publishing',
        'Once registered, the `kinloom book` command provides four subcommands: `build`, `quote`, `submit`, `status`, and `legacy`.',
      ].join('\n'),
    });

    const violations = checkCliInventoryParity(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'stale-cli-command-count',
        file: 'README.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'stale-cli-guide-count',
        file: 'README.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'stale-book-subcommand-count',
        file: 'docs/book-publishing.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'missing-book-subcommand',
        file: 'docs/book-publishing.md',
        line: 2,
      }),
      expect.objectContaining({
        rule: 'obsolete-book-subcommand',
        file: 'docs/book-publishing.md',
        line: 2,
      }),
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(5);
  });

  it('parses numeral counts in docs/book-publishing.md and skips CLI parity checks when CLI sources are absent', () => {
    const minimalRepo = createTempRepo({
      'README.md': '# Minimal repo without CLI sources\n',
    });
    expect(checkCliInventoryParity(minimalRepo)).toEqual([]);

    const numeralRepo = createTempRepo({
      'packages/cli/src/plugins/bookPublishing.ts': [
        'function createBookCommand() {',
        '  switch (subcommand) {',
        "    case 'build':",
        "    case 'publish':",
        '      return 0;',
        '  }',
        '}',
      ].join('\n'),
      'docs/book-publishing.md': 'The `kinloom book` command provides 2 subcommands: `build` and `publish`.',
    });
    expect(checkCliInventoryParity(numeralRepo)).toEqual([]);
  });

  it('extracts live CLI inventories from the repository and passes parity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const recordCommands = collectCliRecordCommands(repoRoot);
    const embeddedGuides = collectCliEmbeddedGuides(repoRoot);
    const bookSubcommands = collectCliBookSubcommands(repoRoot);

    expect(recordCommands).toHaveLength(50);
    expect(recordCommands).toContain('grpl');
    expect(embeddedGuides).toHaveLength(57);
    expect(embeddedGuides).toContain('GRPL_GUIDE');
    expect(bookSubcommands).toEqual(['build', 'quote', 'submit', 'status', 'publish']);
    expect(checkCliInventoryParity(repoRoot)).toEqual([]);
  });

  it('passes admin runbook parity when sync commands, verify checks, and D1 migrations match', () => {
    const repoDir = createTempRepo({
      'packages/worker/migrations/0001_initial.sql': 'CREATE TABLE entities (id TEXT);',
      'packages/worker/migrations/0002_pronunciations.sql': 'CREATE TABLE pronunciations (id TEXT);',
      'packages/worker/migrations/0003_latest_index.sql': 'CREATE INDEX idx_latest ON entities(id);',
      'packages/cli/src/commands/ops/help.ts': [
        'export const VERIFY_HELP = `Usage: kinloom verify [options]',
        '',
        'Run full-archive invariants:',
        '  1. Citation integrity',
        '  2. Place coordinates',
        '  3. Tree hygiene',
        '',
        'Options:',
        '  --strict-hygiene          Fail on hygiene warnings',
        '  --strict-pronunciation    Fail on pronunciation warnings',
        '  --strict                  Enable all strict checks',
        '`;',
      ].join('\n'),
      'docs/admin/operations.md': [
        '# Operations',
        '',
        '```bash',
        'npx kinloom sync --dry-run --sync-missing-media',
        'npx kinloom sync \\',
        '    --sync-missing-media \\',
        '    --verify-live \\',
        '    -m "chore: Sync archival updates"',
        'npx kinloom sync --kind research --title "Added 1880 census records"',
        '```',
        '',
        'Bare prose reference `npx kinloom sync` exits with code 3 on conflict.',
        'Inline dry-run `npx kinloom sync --dry-run` is allowed.',
        '',
        '### Full-archive verification (`kinloom verify`)',
        '',
        'Run `kinloom verify` to check all 3 archive invariants locally:',
        '',
        '1. Citation integrity.',
        '2. Place coordinates.',
        '3. Tree hygiene.',
        '',
        'Pass `--strict`, `--strict-hygiene`, or `--strict-pronunciation`.',
      ].join('\n'),
      'docs/admin/installation.md': [
        '# Installation',
        '',
        '1. Test all 3 core migrations (`0001_initial.sql` through `0003_latest_index.sql`):',
        '',
        '```text',
        'Pending core migrations: 3 (0001_initial.sql .. 0003_latest_index.sql)',
        '```',
        '',
        'Upload scans with `npx kinloom sync --sync-missing-media -m "addition: Upload initial scans"`.',
      ].join('\n'),
      'docs/admin/automatic-updates.md': [
        '# Automatic updates',
        'Uses D1 migrations `0009_site_updates.sql` and `0010_site_update_runtime.sql`.',
      ].join('\n'),
    });

    expect(collectCoreD1Migrations(repoDir)).toEqual([
      '0001_initial.sql',
      '0002_pronunciations.sql',
      '0003_latest_index.sql',
    ]);
    expect(collectVerifyHelpSpec(repoDir)).toEqual({
      invariantCount: 3,
      strictFlags: ['--strict-hygiene', '--strict-pronunciation'],
    });
    expect(checkAdminRunbookParity(repoDir)).toEqual([]);
  });

  it('flags invalid live kinloom sync flags, missing verify invariants/strict flags, and stale D1 migrations', () => {
    const repoDir = createTempRepo({
      'packages/worker/migrations/0001_initial.sql': 'CREATE TABLE entities (id TEXT);',
      'packages/worker/migrations/0002_pronunciations.sql': 'CREATE TABLE pronunciations (id TEXT);',
      'packages/worker/migrations/0003_latest_index.sql': 'CREATE INDEX idx_latest ON entities(id);',
      'packages/cli/src/commands/ops/help.ts': [
        'export const VERIFY_HELP = `Usage: kinloom verify [options]',
        '',
        'Run full-archive invariants:',
        '  1. Citation integrity',
        '  2. Place coordinates',
        '  3. Tree hygiene',
        '',
        'Options:',
        '  --strict-hygiene          Fail on hygiene warnings',
        '  --strict-pronunciation    Fail on pronunciation warnings',
        '  --strict-brandkit         Fail on brandkit drift',
        '  --strict                  Enable all strict checks',
        '`;',
      ].join('\n'),
      'docs/admin/operations.md': [
        '# Operations',
        '',
        '```bash',
        'npx kinloom sync --dry-run --sync-missing-media',
        'npx kinloom sync \\',
        '    --sync-missing-media \\',
        '    --summary "Sync archival updates"',
        'npx kinloom sync -m "Unprefixed sync summary"',
        'npx kinloom sync --kind invalidkind --title "Bad kind example"',
        '```',
        '',
        '### Full-archive verification (`kinloom verify`)',
        '',
        'Run `kinloom verify` to check all two archive invariants locally:',
        '',
        '1. Citation integrity.',
        '2. Place coordinates.',
        '',
        'Pass `--strict` or `--strict-hygiene`.',
      ].join('\n'),
      'docs/admin/installation.md': [
        '# Installation',
        '',
        '1. Test all 2 core migrations (`0001_initial.sql` through `0002_pronunciations.sql`):',
        '',
        '```text',
        'Pending core migrations: 2 (0001_initial.sql .. 0002_pronunciations.sql)',
        '```',
        '',
        'Upload scans with `npx kinloom sync --sync-missing-media --verify-live`.',
      ].join('\n'),
    });

    const violations = checkAdminRunbookParity(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'admin-sync-invalid-changeset',
        file: 'docs/admin/installation.md',
        line: 9,
      }),
      expect.objectContaining({
        rule: 'admin-sync-invalid-changeset',
        file: 'docs/admin/operations.md',
        line: 5,
      }),
      expect.objectContaining({
        rule: 'admin-sync-invalid-changeset',
        file: 'docs/admin/operations.md',
        line: 8,
      }),
      expect.objectContaining({
        rule: 'admin-sync-invalid-changeset',
        file: 'docs/admin/operations.md',
        line: 9,
      }),
      expect.objectContaining({
        rule: 'admin-verify-invariant-count',
        file: 'docs/admin/operations.md',
        line: 14,
      }),
      expect.objectContaining({
        rule: 'admin-verify-invariant-count',
        file: 'docs/admin/operations.md',
        line: 12,
      }),
      expect.objectContaining({
        rule: 'admin-verify-missing-strict-flag',
        file: 'docs/admin/operations.md',
        line: 12,
        message: expect.stringContaining('--strict-pronunciation'),
      }),
      expect.objectContaining({
        rule: 'admin-verify-missing-strict-flag',
        file: 'docs/admin/operations.md',
        line: 12,
        message: expect.stringContaining('--strict-brandkit'),
      }),
      expect.objectContaining({
        rule: 'admin-d1-migration-count',
        file: 'docs/admin/installation.md',
        line: 3,
      }),
      expect.objectContaining({
        rule: 'admin-d1-migration-latest',
        file: 'docs/admin/installation.md',
        line: 3,
      }),
      expect.objectContaining({
        rule: 'admin-d1-migration-count',
        file: 'docs/admin/installation.md',
        line: 6,
      }),
      expect.objectContaining({
        rule: 'admin-d1-migration-latest',
        file: 'docs/admin/installation.md',
        line: 6,
      }),
    ]);
  });

  it('passes admin runbook parity on the live repository', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const migrations = collectCoreD1Migrations(repoRoot);
    expect(migrations.length).toBeGreaterThanOrEqual(24);
    expect(migrations[0]).toBe('0001_initial.sql');
    expect(migrations[migrations.length - 1]).toBe('0024_person_privacy_and_revision_index.sql');

    const verifySpec = collectVerifyHelpSpec(repoRoot);
    expect(verifySpec).not.toBeNull();
    expect(verifySpec?.invariantCount).toBe(16);
    expect(verifySpec?.strictFlags).toEqual([
      '--strict-hygiene',
      '--strict-pronunciation',
      '--strict-external-media',
      '--strict-tracked-media',
      '--strict-brandkit',
      '--strict-extension-css',
      '--strict-portrait-media',
    ]);
    expect(checkAdminRunbookParity(repoRoot)).toEqual([]);
  });

  it('extracts server plugin contract members and passes parity when plugin-api-reference.md documents all members', () => {
    const repoDir = createTempRepo({
      'packages/core/src/contracts.ts': [
        'export interface KinloomServerPluginRoute {',
        '  method: string;',
        '  pathPrefix: string;',
        '  minRole: PluginRouteMinRole;',
        '  readonly csrfExempt?: boolean;',
        '  handle(ctx: KinloomServerPluginContext): Promise<Response>;',
        '}',
        '',
        'export interface KinloomServerPlugin {',
        '  readonly id: string;',
        '  readonly routes?: readonly KinloomServerPluginRoute[];',
        '  onRevisionCommitted?(event: {',
        '    revisions: readonly RevisionRecord[];',
        '    headRevisionId: RevisionId;',
        '  }): Promise<void>;',
        '  onScheduled?(ctx: KinloomServerPluginScheduledContext): Promise<void>;',
        '  onUserDeleted?(event: KinloomServerPluginUserDeletedEvent): Promise<void>;',
        '  onPluginVersionUpdated?(event: KinloomServerPluginVersionUpdatedEvent): Promise<void>;',
        '}',
      ].join('\n'),
      'packages/server/src/http/pluginLifecycle.ts': [
        'export interface KinloomServerPlugin extends CoreKinloomServerPlugin {',
        '  /** Optional OG preview hook. */',
        '  resolveOgContent?(ctx: PluginOgResolveContext): ResolvedPluginOgContent | null;',
        '  listPublicSitemapRoutes?(ctx: PluginSitemapRoutesContext): PluginSitemapRoutesResult | null;',
        '}',
      ].join('\n'),
      'docs/developers/plugin-api-reference.md': [
        '# Plugin API reference',
        'Route options: `method`, `pathPrefix`, `minRole`, `csrfExempt`, `handle`.',
        'Plugin members: `id`, `routes`, `onRevisionCommitted`, `onScheduled`, `onUserDeleted`, `onPluginVersionUpdated`, `resolveOgContent`, `listPublicSitemapRoutes`.',
      ].join('\n'),
    });

    expect(collectServerPluginContractMembers(repoDir)).toEqual([
      {
        interfaceName: 'KinloomServerPlugin',
        sourceFile: 'packages/core/src/contracts.ts',
        members: [
          'id',
          'routes',
          'onRevisionCommitted',
          'onScheduled',
          'onUserDeleted',
          'onPluginVersionUpdated',
        ],
      },
      {
        interfaceName: 'KinloomServerPlugin',
        sourceFile: 'packages/server/src/http/pluginLifecycle.ts',
        members: ['resolveOgContent', 'listPublicSitemapRoutes'],
      },
      {
        interfaceName: 'KinloomServerPluginRoute',
        sourceFile: 'packages/core/src/contracts.ts',
        members: ['method', 'pathPrefix', 'minRole', 'csrfExempt', 'handle'],
      },
    ]);
    expect(checkServerPluginHookParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('flags undocumented server plugin hooks and route options in plugin-api-reference.md', () => {
    const repoDir = createTempRepo({
      'packages/core/src/contracts.ts': [
        'export interface KinloomServerPluginRoute {',
        '  method: string;',
        '  readonly csrfExempt?: boolean;',
        '}',
        'export interface KinloomServerPlugin {',
        '  readonly id: string;',
        '  onScheduled?(ctx: KinloomServerPluginScheduledContext): Promise<void>;',
        '}',
      ].join('\n'),
      'packages/server/src/http/pluginLifecycle.ts': [
        'export interface KinloomServerPlugin extends CoreKinloomServerPlugin {',
        '  resolveOgContent?(ctx: PluginOgResolveContext): ResolvedPluginOgContent | null;',
        '}',
      ].join('\n'),
      'docs/developers/plugin-api-reference.md': [
        '# Plugin API reference',
        'Documents `id` and `method` only.',
      ].join('\n'),
    });

    const violations = checkServerPluginHookParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-server-plugin-hook-member',
        file: 'docs/developers/plugin-api-reference.md',
        line: 1,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' does not document 'KinloomServerPlugin.onScheduled' (defined in packages/core/src/contracts.ts).",
      },
      {
        rule: 'missing-server-plugin-hook-member',
        file: 'docs/developers/plugin-api-reference.md',
        line: 1,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' does not document 'KinloomServerPlugin.resolveOgContent' (defined in packages/server/src/http/pluginLifecycle.ts).",
      },
      {
        rule: 'missing-server-plugin-hook-member',
        file: 'docs/developers/plugin-api-reference.md',
        line: 1,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' does not document 'KinloomServerPluginRoute.csrfExempt' (defined in packages/core/src/contracts.ts).",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(3);
  });

  it('extracts live server plugin contract members from the repository and passes parity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const contracts = collectServerPluginContractMembers(repoRoot);
    const corePlugin = contracts.find(
      (c) => c.interfaceName === 'KinloomServerPlugin' && c.sourceFile === 'packages/core/src/contracts.ts'
    );
    const serverPlugin = contracts.find(
      (c) =>
        c.interfaceName === 'KinloomServerPlugin' &&
        c.sourceFile === 'packages/server/src/http/pluginLifecycle.ts'
    );
    const routeContract = contracts.find((c) => c.interfaceName === 'KinloomServerPluginRoute');

    expect(corePlugin?.members).toEqual(
      expect.arrayContaining(['onScheduled', 'onUserDeleted', 'onPluginVersionUpdated'])
    );
    expect(serverPlugin?.members).toEqual(
      expect.arrayContaining(['resolveOgContent', 'listPublicSitemapRoutes'])
    );
    expect(routeContract?.members).toContain('csrfExempt');
    expect(checkServerPluginHookParity(repoRoot)).toEqual([]);
  });

  it('includes SECURITY.md in collectCheckedDocFiles and checks its relative links', () => {
    const repoDir = createTempRepo({
      'README.md': '# Home\n',
      'SECURITY.md': ['# Security', 'Broken link: [Missing](docs/missing.md)'].join('\n'),
    });

    expect(collectCheckedDocFiles(repoDir)).toContain('SECURITY.md');
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual(
      expect.objectContaining({
        rule: 'broken-relative-link',
        file: 'SECURITY.md',
        line: 2,
      })
    );
  });

  it('passes security and access doc parity when roles, CSP headers, and canonical OG PNG routes match (allowing explicit legacy .svg redirects)', () => {
    const repoDir = createTempRepo({
      'packages/core/src/schemas/revisions.ts':
        "export const UserRoleSchema = z.enum(['admin', 'editor', 'viewer']);\n",
      'packages/server/src/http/securityHeaders.ts': [
        'const BASE_CSP_DIRECTIVES = [',
        "  ['object-src', \"'self'\"],",
        '] as const;',
        'export const MEDIA_CONTENT_SECURITY_POLICY = "default-src \'none\'; sandbox";',
        "export const PDF_MEDIA_CONTENT_SECURITY_POLICY = \"default-src 'none'; frame-ancestors 'self'\";",
        "headers.set('x-frame-options', allowSameOriginPdfFrame ? 'SAMEORIGIN' : 'DENY');",
      ].join('\n'),
      'docs/admin/access-and-privacy.md': [
        '# Access control',
        'Roles: `viewer`, `editor`, `admin`.',
        "- **Application CSP:** `object-src 'self'`",
      ].join('\n'),
      'SECURITY.md': [
        '# Security policy',
        'Open Graph cards (`/og/person/:id.png`; legacy `/og/*.svg` paths issue a `301` redirect on public archives).',
        'Roles: enrolled `viewer`, `editor`, and `admin` accounts.',
        "CSP: `object-src 'self'`, media `default-src 'none'; sandbox`, PDF `default-src 'none'; frame-ancestors 'self'` with `X-Frame-Options: SAMEORIGIN`.",
      ].join('\n'),
      'docs/README.md': '# Docs\n- [Observability](observability.md)\n',
      'docs/observability.md': ['# Observability', 'Templates include `/og/person/:id.png`.'].join('\n'),
    });

    expect(collectUserRoles(repoDir)).toEqual(['admin', 'editor', 'viewer']);
    expect(collectSecurityHeaderPolicies(repoDir)).toEqual({
      applicationCsp: "object-src 'self'",
      objectSrc: "'self'",
      mediaCsp: "default-src 'none'; sandbox",
      pdfMediaCsp: "default-src 'none'; frame-ancestors 'self'",
      pdfFrameOptions: 'SAMEORIGIN',
    });
    expect(checkSecurityAndAccessDocsParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('passes Application CSP parity when docs/admin/access-and-privacy.md matches multiline BASE_CSP_DIRECTIVES including https://tiles.openfreemap.org', () => {
    const expectedAppCsp =
      "default-src 'self'; font-src 'self' data: https://tiles.openfreemap.org https://www.openhistoricalmap.org; connect-src 'self' https://tiles.openfreemap.org https://www.openhistoricalmap.org; object-src 'self'";
    const repoDir = createTempRepo({
      'packages/core/src/schemas/revisions.ts':
        "export const UserRoleSchema = z.enum(['admin', 'editor', 'viewer']);\n",
      'packages/server/src/http/securityHeaders.ts': [
        'const BASE_CSP_DIRECTIVES = [',
        "  ['default-src', \"'self'\"],",
        '  [',
        "    'font-src',",
        '    "\'self\' data: https://tiles.openfreemap.org https://www.openhistoricalmap.org",',
        '  ],',
        '  [',
        "    'connect-src',",
        '    "\'self\' https://tiles.openfreemap.org https://www.openhistoricalmap.org",',
        '  ],',
        '  // Comment with [brackets] should be ignored',
        "  ['object-src', \"'self'\"],",
        '] as const;',
        'export const MEDIA_CONTENT_SECURITY_POLICY = "default-src \'none\'; sandbox";',
        "export const PDF_MEDIA_CONTENT_SECURITY_POLICY = \"default-src 'none'; frame-ancestors 'self'\";",
        "headers.set('x-frame-options', allowSameOriginPdfFrame ? 'SAMEORIGIN' : 'DENY');",
      ].join('\n'),
      'docs/admin/access-and-privacy.md': [
        '# Access control',
        'Roles: `viewer`, `editor`, `admin`.',
        `- **Application CSP:** \`${expectedAppCsp}\``,
      ].join('\n'),
      'SECURITY.md': [
        '# Security policy',
        'Roles: `viewer`, `editor`, `admin`.',
        "CSP: `object-src 'self'`, media `default-src 'none'; sandbox`, PDF `default-src 'none'; frame-ancestors 'self'` with `X-Frame-Options: SAMEORIGIN`.",
      ].join('\n'),
    });

    expect(collectSecurityHeaderPolicies(repoDir)?.applicationCsp).toBe(expectedAppCsp);
    expect(checkSecurityAndAccessDocsParity(repoDir)).toEqual([]);
  });

  it('flags docs/admin/access-and-privacy.md when Application CSP omits https://tiles.openfreemap.org', () => {
    const repoDir = createTempRepo({
      'packages/core/src/schemas/revisions.ts':
        "export const UserRoleSchema = z.enum(['admin', 'editor', 'viewer']);\n",
      'packages/server/src/http/securityHeaders.ts': [
        'const BASE_CSP_DIRECTIVES = [',
        "  ['default-src', \"'self'\"],",
        '  [',
        "    'font-src',",
        '    "\'self\' data: https://tiles.openfreemap.org https://www.openhistoricalmap.org",',
        '  ],',
        '  [',
        "    'connect-src',",
        '    "\'self\' https://tiles.openfreemap.org https://www.openhistoricalmap.org",',
        '  ],',
        "  ['object-src', \"'self'\"],",
        '] as const;',
        'export const MEDIA_CONTENT_SECURITY_POLICY = "default-src \'none\'; sandbox";',
        "export const PDF_MEDIA_CONTENT_SECURITY_POLICY = \"default-src 'none'; frame-ancestors 'self'\";",
        "headers.set('x-frame-options', allowSameOriginPdfFrame ? 'SAMEORIGIN' : 'DENY');",
      ].join('\n'),
      'docs/admin/access-and-privacy.md': [
        '# Access control',
        'Roles: `viewer`, `editor`, `admin`.',
        "- **Application CSP:** `default-src 'self'; font-src 'self' data: https://www.openhistoricalmap.org; connect-src 'self' https://www.openhistoricalmap.org; object-src 'self'`",
      ].join('\n'),
      'SECURITY.md': [
        '# Security policy',
        'Roles: `viewer`, `editor`, `admin`.',
        "CSP: `object-src 'self'`, media `default-src 'none'; sandbox`, PDF `default-src 'none'; frame-ancestors 'self'` with `X-Frame-Options: SAMEORIGIN`.",
      ].join('\n'),
    });

    const violations = checkSecurityAndAccessDocsParity(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'stale-security-header-doc',
        file: 'docs/admin/access-and-privacy.md',
        line: 3,
      }),
    ]);
  });

  it('flags omitted viewer role, stale object-src none or missing PDF CSP, and unqualified /og/person/:id.svg claims', () => {
    const repoDir = createTempRepo({
      'packages/core/src/schemas/revisions.ts':
        "export const UserRoleSchema = z.enum(['admin', 'editor', 'viewer']);\n",
      'packages/server/src/http/securityHeaders.ts': [
        'const BASE_CSP_DIRECTIVES = [',
        "  ['object-src', \"'self'\"],",
        '] as const;',
        'export const MEDIA_CONTENT_SECURITY_POLICY = "default-src \'none\'; sandbox";',
        "export const PDF_MEDIA_CONTENT_SECURITY_POLICY = \"default-src 'none'; frame-ancestors 'self'\";",
        "headers.set('x-frame-options', allowSameOriginPdfFrame ? 'SAMEORIGIN' : 'DENY');",
      ].join('\n'),
      'docs/admin/access-and-privacy.md': [
        '# Access control',
        'Roles: `invite_viewer`, `editor`, and `admin`.',
      ].join('\n'),
      'SECURITY.md': [
        '# Security policy',
        'Open Graph cards (`/og/person/:id.svg`) enforce privacy.',
        'Roles: invited viewers, `editor`, and `admin`.',
        "CSP: `object-src 'none'` and media `default-src 'none'; sandbox` with `X-Frame-Options: DENY`.",
      ].join('\n'),
      'docs/observability.md': [
        '# Observability',
        'Normalized route templates include `/og/person/:id.svg`.',
      ].join('\n'),
    });

    const violations = checkSecurityAndAccessDocsParity(repoDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: 'missing-user-role-doc',
          file: 'docs/admin/access-and-privacy.md',
        }),
        expect.objectContaining({
          rule: 'missing-user-role-doc',
          file: 'SECURITY.md',
        }),
        expect.objectContaining({
          rule: 'stale-security-header-doc',
          file: 'SECURITY.md',
          line: 1,
        }),
        expect.objectContaining({
          rule: 'stale-security-header-doc',
          file: 'SECURITY.md',
          line: 4,
        }),
        expect.objectContaining({
          rule: 'stale-og-svg-route',
          file: 'SECURITY.md',
          line: 2,
        }),
        expect.objectContaining({
          rule: 'stale-og-svg-route',
          file: 'docs/observability.md',
          line: 2,
        }),
      ])
    );

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations.length).toBeGreaterThanOrEqual(7);
  });

  it('passes SECURITY.md major-version parity when supported versions match packages/core/package.json and ignores templates/starter/package.json', () => {
    const repoDir = createTempRepo({
      'packages/core/package.json': JSON.stringify({ name: '@kinloom/core', version: '1.2.0' }),
      'templates/starter/package.json': JSON.stringify({ name: 'kinloom-starter', version: '0.1.0' }),
      'SECURITY.md': [
        '# Security policy',
        '',
        '## Supported versions',
        '',
        'Kinloom publishes security fixes on the current `1.x` release line from `main`. Earlier `1.x` and `0.x` releases do not receive backports.',
        '',
        '| Version | Supported |',
        '| --- | --- |',
        '| Latest `1.x` (`main`) | Yes |',
        '| Earlier `1.x` releases | No |',
        '| `0.x` releases | No |',
      ].join('\n'),
    });

    expect(collectCoreMajorVersion(repoDir)).toBe(1);
    expect(checkSecurityAndAccessDocsParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
  });

  it('flags SECURITY.md when supported versions advertise an outdated major release line', () => {
    const repoDir = createTempRepo({
      'packages/core/package.json': JSON.stringify({ name: '@kinloom/core', version: '2.0.0' }),
      'SECURITY.md': [
        '# Security policy',
        '',
        '## Supported versions',
        '',
        'Kinloom publishes security fixes on the current `1.x` release line from `main`.',
        '',
        '| Version | Supported |',
        '| --- | --- |',
        '| Latest `1.x` (`main`) | Yes |',
        '| Earlier `1.x` releases | No |',
      ].join('\n'),
    });

    expect(collectCoreMajorVersion(repoDir)).toBe(2);
    const violations = checkSecurityAndAccessDocsParity(repoDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: 'stale-security-supported-version',
          file: 'SECURITY.md',
          line: 5,
        }),
        expect.objectContaining({
          rule: 'stale-security-supported-version',
          file: 'SECURITY.md',
          line: 9,
        }),
        expect.objectContaining({
          rule: 'stale-security-supported-version',
          file: 'SECURITY.md',
          line: 3,
        }),
      ])
    );

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
  });

  it('passes GET /api/og/preview doc parity when router registers createOgPreviewRouteHandler and all three docs cover it', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/router.ts': [
        'const routeHandlers = [',
        '  createOgPreviewRouteHandler({ mode }),',
        '];',
      ].join('\n'),
      'SECURITY.md': '# Security policy\n\nSigned-out previews use `GET /api/og/preview`.\n',
      'docs/admin/access-and-privacy.md':
        '# Access control\n\n`GET /api/og/preview` enforces a fail-closed zero-oracle boundary.\n',
      'docs/onboarding-ux.md': '# Onboarding UX\n\nDirect private links call `GET /api/og/preview`.\n',
      'docs/README.md': '# Docs\n- [Onboarding](onboarding-ux.md)\n',
    });

    expect(hasOgPreviewRouteRegistered(repoDir)).toBe(true);
    expect(checkSecurityAndAccessDocsParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
  });

  it('flags missing GET /api/og/preview documentation when router registers createOgPreviewRouteHandler', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/router.ts': [
        'const routeHandlers = [',
        '  createOgPreviewRouteHandler({ mode }),',
        '];',
      ].join('\n'),
      'SECURITY.md': '# Security policy\n\nNo preview endpoint documented here.\n',
      'docs/admin/access-and-privacy.md': '# Access control\n\nNo preview endpoint documented here.\n',
      'docs/onboarding-ux.md': '# Onboarding UX\n\nOnly invite preview is documented here.\n',
      'docs/README.md': '# Docs\n- [Onboarding](onboarding-ux.md)\n',
    });

    expect(hasOgPreviewRouteRegistered(repoDir)).toBe(true);
    const violations = checkSecurityAndAccessDocsParity(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'missing-og-preview-doc',
        file: 'SECURITY.md',
        line: 1,
      }),
      expect.objectContaining({
        rule: 'missing-og-preview-doc',
        file: 'docs/admin/access-and-privacy.md',
        line: 1,
      }),
      expect.objectContaining({
        rule: 'missing-og-preview-doc',
        file: 'docs/onboarding-ux.md',
        line: 1,
      }),
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
  });

  it('skips GET /api/og/preview doc parity when router does not register createOgPreviewRouteHandler', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/router.ts': [
        '// createOgPreviewRouteHandler({ mode })',
        'const routeHandlers = [];',
      ].join('\n'),
      'SECURITY.md': '# Security policy\n',
    });

    expect(hasOgPreviewRouteRegistered(repoDir)).toBe(false);
    expect(checkSecurityAndAccessDocsParity(repoDir)).toEqual([]);
  });

  it('passes live security and access doc parity on the repository', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    expect(collectCheckedDocFiles(repoRoot)).toContain('SECURITY.md');
    expect(collectCoreMajorVersion(repoRoot)).toBeGreaterThanOrEqual(1);
    expect(hasOgPreviewRouteRegistered(repoRoot)).toBe(true);
    expect(collectUserRoles(repoRoot)).toEqual(['admin', 'editor', 'viewer']);
    expect(collectSecurityHeaderPolicies(repoRoot)).toEqual({
      applicationCsp:
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com https://tiles.openfreemap.org https://www.openhistoricalmap.org https://*.openhistoricalmap.org; connect-src 'self' https://tiles.openfreemap.org https://www.openhistoricalmap.org https://*.openhistoricalmap.org; media-src 'self' blob:; worker-src 'self' blob:; object-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com",
      objectSrc: "'self'",
      mediaCsp: "default-src 'none'; sandbox",
      pdfMediaCsp: "default-src 'none'; frame-ancestors 'self'",
      pdfFrameOptions: 'SAMEORIGIN',
    });
    expect(checkSecurityAndAccessDocsParity(repoRoot)).toEqual([]);
  });

  it('passes admin configuration parity when schema keys, boolean defaults, and worker env vars match', () => {
    const repoDir = createTempRepo({
      'packages/core/src/schemas/config.ts': [
        "import { z } from 'zod';",
        'export const SiteBrandConfigSchema = z.object({',
        '  showFooterCredit: z.boolean().default(false),',
        '  dynamicOg: z.boolean().default(true),',
        '});',
        'export const BookConfigSchema = z.object({',
        '  strategy: z.string().optional(),',
        '});',
        'export const KinloomSiteConfigSchema = z.object({',
        '  schemaVersion: z.literal(1).default(1),',
        '  brand: SiteBrandConfigSchema.optional(),',
        '  focalPersonId: z.string().min(1).optional(),',
        '  branches: z.array(z.string()).default([]),',
        '  book: BookConfigSchema.optional(),',
        '});',
      ].join('\n'),
      'packages/worker/src/types.ts': [
        'export interface KinloomWorkerEnv {',
        '  DB: D1Database;',
        '  RESEND_API_KEY?: string;',
        '  BOOK_GITHUB_OWNER?: string;',
        '}',
      ].join('\n'),
      'docs/admin/configuration.md': [
        '# Configure a Kinloom archive',
        '',
        '## `kinloom.config.yaml` reference',
        '',
        '| Key | Type | Required or default | Description |',
        '| --- | --- | --- | --- |',
        '| `schemaVersion` | `1` | Default `1` | Schema version. |',
        '| `brand.showFooterCredit` | `boolean` | Default `false` | Controls footer credit. |',
        '| `brand.dynamicOg` | `boolean` | Default `true` | Enables dynamic OG cards. |',
        '| `focalPersonId` | `string` | Optional | Default focal person ID. |',
        '| `branches[]` | `string[]` | Default `[]` | Lineage branches. |',
        '| `book.strategy` | `string` | Optional | Book sequencing strategy. |',
        '',
        '## Cloudflare Worker bindings and environment variables',
        '',
        '| Variable | Kind | Required or default | Description |',
        '| --- | --- | --- | --- |',
        '| `DB` | D1 Database | Yes | Primary archive database. |',
        '| `RESEND_API_KEY` | Secret | Optional | Resend API key. |',
        '| `BOOK_GITHUB_OWNER` | Var | Optional | GitHub owner for book builds. |',
      ].join('\n'),
    });

    expect(collectSiteConfigSchemaInventory(repoDir)).toEqual([
      { key: 'schemaVersion', booleanDefault: undefined },
      { key: 'brand.showFooterCredit', booleanDefault: false },
      { key: 'brand.dynamicOg', booleanDefault: true },
      { key: 'focalPersonId', booleanDefault: undefined },
      { key: 'branches', booleanDefault: undefined },
      { key: 'book.strategy', booleanDefault: undefined },
    ]);
    expect(collectWorkerEnvProperties(repoDir)).toEqual(['DB', 'RESEND_API_KEY', 'BOOK_GITHUB_OWNER']);
    expect(checkAdminConfigParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('flags missing schema keys, missing worker env vars, and inverted boolean defaults in admin config docs', () => {
    const repoDir = createTempRepo({
      'packages/core/src/schemas/config.ts': [
        "import { z } from 'zod';",
        'export const SiteBrandConfigSchema = z.object({',
        '  showFooterCredit: z.boolean().default(false),',
        '  dynamicOg: z.boolean().default(true),',
        '});',
        'export const BookConfigSchema = z.object({',
        '  strategy: z.string().optional(),',
        '});',
        'export const KinloomSiteConfigSchema = z.object({',
        '  brand: SiteBrandConfigSchema.optional(),',
        '  focalPersonId: z.string().min(1).optional(),',
        '  book: BookConfigSchema.optional(),',
        '});',
      ].join('\n'),
      'packages/worker/src/types.ts': [
        'export interface KinloomWorkerEnv {',
        '  DB: D1Database;',
        '  RESEND_API_KEY?: string;',
        '  BOOK_CI_PUBLISH_TOKEN?: string;',
        '}',
      ].join('\n'),
      'docs/admin/configuration.md': [
        '# Configure a Kinloom archive',
        '',
        '## `kinloom.config.yaml` reference',
        '',
        '| Key | Type | Required or default | Description |',
        '| --- | --- | --- | --- |',
        '| `brand.showFooterCredit` | `boolean` | Default `true` | Inverted false default. |',
        '| `brand.dynamicOg` | `boolean` | Default `false` | Inverted true default. |',
        '',
        '## Cloudflare Worker bindings and environment variables',
        '',
        '| Variable | Kind | Required or default | Description |',
        '| --- | --- | --- | --- |',
        '| `DB` | D1 Database | Yes | Primary archive database. |',
      ].join('\n'),
    });

    const violations = checkAdminConfigParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'mismatched-config-default-doc',
        file: 'docs/admin/configuration.md',
        line: 7,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' documents 'brand.showFooterCredit' with 'Default `true`', but 'packages/core/src/schemas/config.ts' defaults it to 'false'.",
      },
      {
        rule: 'mismatched-config-default-doc',
        file: 'docs/admin/configuration.md',
        line: 8,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' documents 'brand.dynamicOg' with 'Default `false`', but 'packages/core/src/schemas/config.ts' defaults it to 'true'.",
      },
      {
        rule: 'missing-site-config-key-doc',
        file: 'docs/admin/configuration.md',
        line: 3,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' does not document KinloomSiteConfigSchema key 'focalPersonId' (packages/core/src/schemas/config.ts).",
      },
      {
        rule: 'missing-site-config-key-doc',
        file: 'docs/admin/configuration.md',
        line: 3,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' does not document KinloomSiteConfigSchema key 'book.strategy' (packages/core/src/schemas/config.ts).",
      },
      {
        rule: 'missing-worker-env-doc',
        file: 'docs/admin/configuration.md',
        line: 10,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' does not document KinloomWorkerEnv property 'RESEND_API_KEY' (packages/worker/src/types.ts).",
      },
      {
        rule: 'missing-worker-env-doc',
        file: 'docs/admin/configuration.md',
        line: 10,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' does not document KinloomWorkerEnv property 'BOOK_CI_PUBLISH_TOKEN' (packages/worker/src/types.ts).",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(6);
  });

  it('verifies live admin configuration reference parity against KinloomSiteConfigSchema and KinloomWorkerEnv', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const schemaEntries = collectSiteConfigSchemaInventory(repoRoot);
    const workerEnvProps = collectWorkerEnvProperties(repoRoot);
    expect(schemaEntries.find((entry) => entry.key === 'brand.showFooterCredit')).toEqual({
      key: 'brand.showFooterCredit',
      booleanDefault: false,
    });
    expect(schemaEntries.map((entry) => entry.key)).toEqual(
      expect.arrayContaining(['focalPersonId', 'book.strategy', 'book.volumes'])
    );
    expect(workerEnvProps).toEqual(
      expect.arrayContaining([
        'RESEND_API_KEY',
        'RESEND_WEBHOOK_SECRET',
        'BOOK_CI_PUBLISH_TOKEN',
        'BOOK_GITHUB_WORKFLOW_FILE',
      ])
    );
    expect(checkAdminConfigParity(repoRoot)).toEqual([]);
  });

  it('collects parameterized dynamic Open Graph routes and passes when documented in brand.dynamicOg', () => {
    const repoDir = createTempRepo({
      'packages/core/src/lightboxDeepLink.ts':
        "export const LIGHTBOX_CALLOUT_QUERY_PARAM = 'callout' as const;\n",
      'packages/server/src/http/routes/og/ogPathAndCache.ts': [
        'export function computeNormalizedOgQueryHash(kind: string, siteConfig: unknown, searchParams?: URLSearchParams): string | null {',
        '  if (!searchParams) return null;',
        '  const entries: Array<readonly [string, string]> = [];',
        "  if (kind === 'tree') {",
        "    entries.push(['anchor', 'a']);",
        "    entries.push(['branch', 'b']);",
        "    entries.push(['focus', 'f']);",
        "    entries.push(['surface', 'fan']);",
        "  } else if (kind === 'evidence') {",
        "    entries.push(['page', '1']);",
        "    entries.push(['read', 'r']);",
        "    entries.push(['tab', 't']);",
        "  } else if (kind === 'media') {",
        "    entries.push([LIGHTBOX_CALLOUT_QUERY_PARAM, 'c']);",
        "  } else if (kind === 'podcast') {",
        "    entries.push(['audio', 'ep1']);",
        "    entries.push(['t', '30']);",
        '  }',
        '  return entries.length > 0 ? "q-1" : null;',
        '}',
      ].join('\n'),
      'docs/admin/configuration.md': [
        '# Configure a Kinloom archive',
        '',
        '## `kinloom.config.yaml` reference',
        '',
        '| Key | Type | Required or default | Description |',
        '| --- | --- | --- | --- |',
        '| `brand.dynamicOg` | `boolean` | Default `false` | Parameterized cards include `/og/tree.png?surface=fan&anchor=&focus=&branch=`, `/og/evidence.png?read=&page=`, `/og/evidence.png?tab=`, `/og/media/:id.png?callout=`, and `/og/podcast.png?audio=&t=`. |',
      ].join('\n'),
    });

    expect(collectParameterizedDynamicOgRoutes(repoDir)).toEqual([
      { kind: 'tree', routePath: '/og/tree.png', params: ['anchor', 'branch', 'focus', 'surface'] },
      { kind: 'evidence', routePath: '/og/evidence.png', params: ['page', 'read', 'tab'] },
      { kind: 'media', routePath: '/og/media/:id.png', params: ['callout'] },
      { kind: 'podcast', routePath: '/og/podcast.png', params: ['audio', 't'] },
    ]);
    expect(checkAdminConfigParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('flags omitted parameterized dynamic Open Graph routes or query params in docs/admin/configuration.md', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/routes/og/ogPathAndCache.ts': [
        'export function computeNormalizedOgQueryHash(kind: string, siteConfig: unknown, searchParams?: URLSearchParams): string | null {',
        '  if (!searchParams) return null;',
        '  const entries: Array<readonly [string, string]> = [];',
        "  if (kind === 'tree') {",
        "    entries.push(['anchor', 'a']);",
        "    entries.push(['branch', 'b']);",
        "    entries.push(['focus', 'f']);",
        "    entries.push(['surface', 'fan']);",
        "  } else if (kind === 'evidence') {",
        "    entries.push(['page', '1']);",
        "    entries.push(['read', 'r']);",
        "  } else if (kind === 'podcast') {",
        "    entries.push(['audio', 'ep1']);",
        "    entries.push(['t', '30']);",
        '  }',
        '  return entries.length > 0 ? "q-1" : null;',
        '}',
      ].join('\n'),
      'docs/admin/configuration.md': [
        '# Configure a Kinloom archive',
        '',
        '## `kinloom.config.yaml` reference',
        '',
        '| Key | Type | Required or default | Description |',
        '| --- | --- | --- | --- |',
        '| `brand.dynamicOg` | `boolean` | Default `false` | Parameterized cards include `/og/tree.png?surface=fan&anchor=&focus=&branch=` and `/og/evidence.png?read=`. |',
      ].join('\n'),
    });

    const violations = checkAdminConfigParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-dynamic-og-route-doc',
        file: 'docs/admin/configuration.md',
        line: 7,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' is missing parameterized dynamic Open Graph route documentation for '/og/evidence.png?page=&read=' (missing query param(s): page; source: packages/server/src/http/routes/og/ogPathAndCache.ts).",
      },
      {
        rule: 'missing-dynamic-og-route-doc',
        file: 'docs/admin/configuration.md',
        line: 7,
        message:
          "Admin configuration reference 'docs/admin/configuration.md' is missing parameterized dynamic Open Graph route documentation for '/og/podcast.png?audio=&t=' (missing query param(s): audio, t; source: packages/server/src/http/routes/og/ogPathAndCache.ts).",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(2);
  });

  it('verifies live parameterized dynamic Open Graph route parity against ogPathAndCache.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const routes = collectParameterizedDynamicOgRoutes(repoRoot);
    expect(routes.map((route) => route.routePath)).toEqual(
      expect.arrayContaining([
        '/og/tree.png',
        '/og/map.png',
        '/og/kinship.png',
        '/og/time.png',
        '/og/evidence.png',
        '/og/media/:id.png',
        '/og/books.png',
        '/og/podcast.png',
      ])
    );
    expect(checkAdminConfigParity(repoRoot)).toEqual([]);
  });

  it('collects SEO runtime exports and prerender-static --json fields and passes when documented', () => {
    const repoDir = createTempRepo({
      'packages/core/src/seo.ts': [
        'export const DEFAULT_PUBLIC_SITEMAP_ROUTES = ["/"];',
        'export type SeoRouteDescriptor = { kind: "site" };',
        'export interface BuildSitemapXmlOptions { canonicalOrigin: string; }',
        '/* export function ignoredInComment() {} */',
        'export function buildSitemapXml() { return ""; }',
        'export async function resolveSeoCanonicalOrigin() { return null; }',
      ].join('\n'),
      'packages/cli/src/commands/prerenderStatic.ts': [
        'export interface PrerenderStaticCommandResult {',
        '  readonly htmlFilesWritten: number;',
        '  readonly storyRoutesWritten: number;',
        '  readonly recipeRoutesWritten: number;',
        '  readonly sitemapWritten: boolean;',
        '  readonly robotsWritten: boolean;',
        '}',
      ].join('\n'),
      'docs/developers/core-sdk-reference.md':
        'SEO: `DEFAULT_PUBLIC_SITEMAP_ROUTES`, `buildSitemapXml`, `resolveSeoCanonicalOrigin`.',
      'docs/admin/operations.md': [
        '| Field | Type | Description |',
        '| --- | --- | --- |',
        '| `htmlFilesWritten` | `number` | Total HTML shells. |',
        '| `storyRoutesWritten` | `number` | Story routes. |',
        '| `recipeRoutesWritten` | `number` | Recipe routes. |',
        '| `sitemapWritten` | `boolean` | Sitemap written. |',
        '| `robotsWritten` | `boolean` | Robots written. |',
      ].join('\n'),
    });

    expect(collectSeoRuntimeExports(repoDir)).toEqual([
      'DEFAULT_PUBLIC_SITEMAP_ROUTES',
      'buildSitemapXml',
      'resolveSeoCanonicalOrigin',
    ]);
    expect(collectPrerenderStaticJsonKeys(repoDir)).toEqual([
      'htmlFilesWritten',
      'recipeRoutesWritten',
      'robotsWritten',
      'sitemapWritten',
      'storyRoutesWritten',
    ]);
    expect(checkDocInventoryParity(repoDir)).toEqual([]);
  });

  it('flags missing SEO runtime exports and omitted prerender-static --json table rows (even if mentioned in prose)', () => {
    const repoDir = createTempRepo({
      'packages/core/src/seo.ts': [
        'export const DEFAULT_PUBLIC_SITEMAP_ROUTES = ["/"];',
        'export function buildSitemapXml() { return ""; }',
        'export function buildArticleJsonLd() { return null; }',
      ].join('\n'),
      'packages/cli/src/commands/prerenderStatic.ts': [
        'export interface PrerenderStaticCommandResult {',
        '  readonly storyRoutesWritten: number;',
        '  readonly recipeRoutesWritten: number;',
        '  readonly sitemapWritten: boolean;',
        '  readonly robotsWritten: boolean;',
        '}',
      ].join('\n'),
      'docs/developers/core-sdk-reference.md': 'SEO: `DEFAULT_PUBLIC_SITEMAP_ROUTES`, `buildSitemapXml`.',
      'docs/admin/operations.md': [
        'Prose mentions `recipeRoutesWritten` and `robotsWritten`, but the table omits them.',
        '',
        '| Field | Type | Description |',
        '| --- | --- | --- |',
        '| `storyRoutesWritten` | `number` | Story routes. |',
        '| `sitemapWritten` | `boolean` | Sitemap written. |',
      ].join('\n'),
    });

    const violations = checkDocInventoryParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-seo-export-doc',
        file: 'docs/developers/core-sdk-reference.md',
        line: 1,
        message:
          "Core doc 'docs/developers/core-sdk-reference.md' does not document @kinloom/core SEO export 'buildArticleJsonLd' (packages/core/src/seo.ts).",
      },
      {
        rule: 'missing-prerender-json-key-doc',
        file: 'docs/admin/operations.md',
        line: 1,
        message:
          "Core doc 'docs/admin/operations.md' does not document kinloom prerender-static --json field 'recipeRoutesWritten' in its result table (packages/cli/src/commands/prerenderStatic.ts).",
      },
      {
        rule: 'missing-prerender-json-key-doc',
        file: 'docs/admin/operations.md',
        line: 1,
        message:
          "Core doc 'docs/admin/operations.md' does not document kinloom prerender-static --json field 'robotsWritten' in its result table (packages/cli/src/commands/prerenderStatic.ts).",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'missing-seo-export-doc' }),
        expect.objectContaining({ rule: 'missing-prerender-json-key-doc' }),
      ])
    );
  });

  it('extracts live SEO exports and prerender --json fields from the repository and passes parity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const seoExports = collectSeoRuntimeExports(repoRoot);
    const prerenderKeys = collectPrerenderStaticJsonKeys(repoRoot);
    expect(seoExports.length).toBeGreaterThanOrEqual(16);
    expect(seoExports).toContain('DEFAULT_PUBLIC_SITEMAP_ROUTES');
    expect(seoExports).toContain('buildRouteJsonLd');
    expect(seoExports).toContain('buildArticleJsonLd');
    expect(prerenderKeys.length).toBeGreaterThanOrEqual(17);
    expect(prerenderKeys).toContain('storyRoutesWritten');
    expect(prerenderKeys).toContain('recipeRoutesWritten');
    expect(prerenderKeys).toContain('readingRoutesWritten');
    expect(prerenderKeys).toContain('sitemapWritten');
    expect(prerenderKeys).toContain('robotsWritten');
    expect(prerenderKeys).toContain('calendarFeedWritten');
    expect(prerenderKeys).toContain('podcastFeedWritten');
    expect(checkDocInventoryParity(repoRoot)).toEqual([]);
  });

  it('discovers docs/admin kinloom-check snippets while excluding docs/plans/', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const repoDir = createTempRepo({
      'docs/admin/configuration.md': [
        '# Admin config',
        '```ts kinloom-check',
        'export const ok: number = 1;',
        '```',
      ].join('\n'),
      'docs/plans/historical-plan.md': [
        '# Historical plan',
        '```ts kinloom-check',
        'export const broken: number = "not-a-number";',
        '```',
      ].join('\n'),
    });
    const tscBin = path.join(
      repoRoot,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
    );
    const tempBinDir = path.join(repoDir, 'node_modules', '.bin');
    fs.mkdirSync(tempBinDir, { recursive: true });
    fs.symlinkSync(tscBin, path.join(tempBinDir, path.basename(tscBin)));
    fs.symlinkSync(
      path.join(repoRoot, 'node_modules', '@types'),
      path.join(repoDir, 'node_modules', '@types'),
      'dir'
    );

    const result = typecheckDocSnippets(repoDir);
    expect(result.snippetCount).toBe(1);
    expect(result.violations).toEqual([]);
  });

  it('flags stale CLI command and guide counts in CONTRIBUTING.md when present', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/commands/records/registry.ts': [
        'export const RECORD_COMMAND_SPECS = [',
        "  { kind: 'native', command: 'nara' },",
        "  { kind: 'native', command: 'grpl' },",
        '];',
      ].join('\n'),
      'packages/cli/src/guides/index.ts': [
        'export const EMBEDDED_GUIDES = [',
        '  NARA_GUIDE,',
        '  GRPL_GUIDE,',
        '  OCR_GUIDE,',
        '];',
      ].join('\n'),
      'README.md':
        '| `packages/cli` | `@kinloom/cli` | CLI with 2 archival/OCR/audio commands, and 3 embedded guides. |',
      'CONTRIBUTING.md':
        '| `packages/cli` | `@kinloom/cli` | CLI with 1 archival/OCR/audio commands, and 2 embedded guides. |',
    });

    const violations = checkCliInventoryParity(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'stale-cli-command-count',
        file: 'CONTRIBUTING.md',
        line: 1,
      }),
      expect.objectContaining({
        rule: 'stale-cli-guide-count',
        file: 'CONTRIBUTING.md',
        line: 1,
      }),
    ]);
  });

  it('collects KinloomUiPluginSlots members and passes when docs and slot counts match', () => {
    const repoDir = createTempRepo({
      'packages/ui/src/plugins/types.ts': [
        'export interface KinloomUiPluginSlots {',
        '  readonly indexHero?: KinloomUiPluginSlotRenderer;',
        '  readonly topBarAccountPreferences?: KinloomUiPluginSlotRenderer;',
        '  readonly adminSettings?: KinloomUiPluginSlotRenderer;',
        '}',
      ].join('\n'),
      'docs/README.md':
        '| [API](developers/plugin-api-reference.md) | Reference | Covers all 3 UI slots. |\n',
      'docs/developers/plugin-api-reference.md': [
        '# Plugin API reference',
        'Maps each of the 3 slot names:',
        '### All 3 named UI slots',
        '`indexHero`, `topBarAccountPreferences`, `adminSettings`.',
      ].join('\n'),
      'docs/developers/plugin-authoring.md': [
        '# Plugin authoring',
        'All 3 slots in `KinloomUiPluginSlots`: `indexHero`, `topBarAccountPreferences`, `adminSettings`.',
        'A sample plugin wires 2 UI slots and uses 1 plugin slot.',
        '````md',
        '```ts',
        '// Example snippet inside a 4-backtick fence',
        '```',
        'All 99 UI slots inside a nested 4-backtick fence should be ignored.',
        '````',
      ].join('\n'),
    });

    expect(collectUiPluginSlotNames(repoDir)).toEqual([
      'indexHero',
      'topBarAccountPreferences',
      'adminSettings',
    ]);
    expect(checkUiPluginSlotParity(repoDir)).toEqual([]);
    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('flags missing KinloomUiPluginSlots members and stale UI slot counts across developer docs', () => {
    const repoDir = createTempRepo({
      'packages/ui/src/plugins/types.ts': [
        'export interface KinloomUiPluginSlots {',
        '  readonly indexHero?: KinloomUiPluginSlotRenderer;',
        '  readonly topBarAccountPreferences?: KinloomUiPluginSlotRenderer;',
        '  readonly adminSettings?: KinloomUiPluginSlotRenderer;',
        '}',
      ].join('\n'),
      'docs/README.md':
        '| [API](developers/plugin-api-reference.md) | Reference | Covers all 2 UI slots. |\n',
      'docs/developers/plugin-api-reference.md': [
        '# Plugin API reference',
        'Maps each of the 2 slot names:',
        '### All 2 named UI slots',
        '`indexHero`, `adminSettings`.',
      ].join('\n'),
      'docs/developers/plugin-authoring.md': [
        '# Plugin authoring',
        'All 2 slots in `KinloomUiPluginSlots`: `indexHero`, `adminSettings`.',
      ].join('\n'),
    });

    const violations = checkUiPluginSlotParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'missing-ui-plugin-slot-member',
        file: 'docs/developers/plugin-api-reference.md',
        line: 1,
        message:
          "Canonical plugin doc 'docs/developers/plugin-api-reference.md' does not document 'KinloomUiPluginSlots.topBarAccountPreferences' (defined in packages/ui/src/plugins/types.ts).",
      },
      {
        rule: 'missing-ui-plugin-slot-member',
        file: 'docs/developers/plugin-authoring.md',
        line: 1,
        message:
          "Canonical plugin doc 'docs/developers/plugin-authoring.md' does not document 'KinloomUiPluginSlots.topBarAccountPreferences' (defined in packages/ui/src/plugins/types.ts).",
      },
      {
        rule: 'stale-ui-plugin-slot-count',
        file: 'docs/README.md',
        line: 1,
        message:
          "Stated UI plugin slot count in 'docs/README.md' is 2, but 'packages/ui/src/plugins/types.ts' defines 3 slots in KinloomUiPluginSlots.",
      },
      {
        rule: 'stale-ui-plugin-slot-count',
        file: 'docs/developers/plugin-api-reference.md',
        line: 2,
        message:
          "Stated UI plugin slot count in 'docs/developers/plugin-api-reference.md' is 2, but 'packages/ui/src/plugins/types.ts' defines 3 slots in KinloomUiPluginSlots.",
      },
      {
        rule: 'stale-ui-plugin-slot-count',
        file: 'docs/developers/plugin-api-reference.md',
        line: 3,
        message:
          "Stated UI plugin slot count in 'docs/developers/plugin-api-reference.md' is 2, but 'packages/ui/src/plugins/types.ts' defines 3 slots in KinloomUiPluginSlots.",
      },
      {
        rule: 'stale-ui-plugin-slot-count',
        file: 'docs/developers/plugin-authoring.md',
        line: 2,
        message:
          "Stated UI plugin slot count in 'docs/developers/plugin-authoring.md' is 2, but 'packages/ui/src/plugins/types.ts' defines 3 slots in KinloomUiPluginSlots.",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'missing-ui-plugin-slot-member' }),
        expect.objectContaining({ rule: 'stale-ui-plugin-slot-count' }),
      ])
    );
  });

  it('extracts live KinloomUiPluginSlots members from the repository and passes parity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const slotNames = collectUiPluginSlotNames(repoRoot);
    expect(slotNames).toHaveLength(14);
    expect(slotNames).toContain('topBarAccountPreferences');
    expect(slotNames).toContain('adminSettings');
    expect(slotNames).toContain('indexWidgets');
    expect(checkUiPluginSlotParity(repoRoot)).toEqual([]);
  });

  it('collects live safeParseArgs option keys and passes CLI flag parity when docs match', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/cli/liveAndUtilityCommands.ts': [
        'export async function runVerifyLive(rest: readonly string[]) {',
        '  const { values } = safeParseArgs({',
        '    args: rest,',
        '    allowPositionals: false,',
        '    options: {',
        "      url: { type: 'string' },",
        "      'with-temp-auth': { type: 'boolean', default: false },",
        "      json: { type: 'boolean', default: false },",
        '    },',
        '  });',
        '  return values;',
        '}',
      ].join('\n'),
      'packages/cli/src/plugins/syntheticProbe.ts': [
        'function parseProbeCommandArgs(args: readonly string[]): { readonly url: string } {',
        '  const { values } = safeParseArgs({',
        '    args,',
        '    allowPositionals: false,',
        '    options: {',
        "      url: { type: 'string' },",
        "      repo: { type: 'string' },",
        "      'with-temp-auth': { type: 'boolean', default: false },",
        "      json: { type: 'boolean', default: false },",
        '    },',
        '  });',
        '  return { url: values.url ?? "" };',
        '}',
      ].join('\n'),
      'packages/cli/src/cli/screenshotsCommand.ts': [
        'export async function runScreenshots(rest: readonly string[]) {',
        '  const { values } = safeParseArgs({',
        '    args: rest,',
        '    allowPositionals: false,',
        '    options: {',
        "      url: { type: 'string' },",
        "      repo: { type: 'string' },",
        "      'with-temp-auth': { type: 'boolean', default: false },",
        "      'full-page': { type: 'boolean', default: false },",
        "      'no-full-page': { type: 'boolean', default: false },",
        '    },',
        '  });',
        '  return values;',
        '}',
      ].join('\n'),
      'templates/starter/AGENTS.md': [
        '# Starter Playbook',
        '6. Run `npx kinloom verify-live --url <deployed_url> --json`.',
      ].join('\n'),
      'docs/observability.md': [
        '# Observability',
        '### Synthetic probe options and CLI flags',
        '| Option / CLI flag | Default | Description |',
        '| --- | --- | --- |',
        '| `targetUrl` / `--url` | `KINLOOM_PROBE_URL` | Base URL. |',
        '| `--repo` | cwd | Repo root. |',
        '| `--with-temp-auth` | `false` | Temp auth. |',
        '| `--json` | `false` | JSON output. |',
      ].join('\n'),
      'docs/ui-screenshots.md': [
        '# UI Screenshots',
        '## CLI options',
        '| Option | Default | Purpose |',
        '| --- | --- | --- |',
        '| `--url <baseUrl>` | Required unless `--with-temp-auth` is set | Target URL. |',
        '| `--repo <dir>` | cwd | Repo root. |',
        '| `--with-temp-auth` | `false` | Temp auth. |',
        '| `--full-page` / `--no-full-page` | `--full-page` | Full page toggle. |',
      ].join('\n'),
    });

    expect(collectCliFlagInventory(repoDir)).toEqual({
      verifyLive: ['url', 'with-temp-auth', 'json'],
      probe: ['url', 'repo', 'with-temp-auth', 'json'],
      screenshots: ['url', 'repo', 'with-temp-auth', 'full-page', 'no-full-page'],
    });
    expect(checkCliFlagParity(repoDir)).toEqual([]);
  });

  it('flags unknown starter verify-live flags and missing probe or screenshots table flags', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/cli/liveAndUtilityCommands.ts': [
        'export async function runVerifyLive(rest: readonly string[]) {',
        '  const { values } = safeParseArgs({',
        '    args: rest,',
        '    allowPositionals: false,',
        '    options: {',
        "      url: { type: 'string' },",
        "      json: { type: 'boolean', default: false },",
        '    },',
        '  });',
        '  return values;',
        '}',
      ].join('\n'),
      'packages/cli/src/plugins/syntheticProbe.ts': [
        'function parseProbeCommandArgs(args: readonly string[]): { readonly url: string } {',
        '  const { values } = safeParseArgs({',
        '    args,',
        '    allowPositionals: false,',
        '    options: {',
        "      url: { type: 'string' },",
        "      repo: { type: 'string' },",
        "      'timeout-ms': { type: 'string' },",
        '    },',
        '  });',
        '  return { url: values.url ?? "" };',
        '}',
      ].join('\n'),
      'packages/cli/src/cli/screenshotsCommand.ts': [
        'export async function runScreenshots(rest: readonly string[]) {',
        '  const { values } = safeParseArgs({',
        '    args: rest,',
        '    allowPositionals: false,',
        '    options: {',
        "      url: { type: 'string' },",
        "      repo: { type: 'string' },",
        "      'with-temp-auth': { type: 'boolean', default: false },",
        '    },',
        '  });',
        '  return values;',
        '}',
      ].join('\n'),
      'templates/starter/AGENTS.md': [
        '# Starter Playbook',
        '6. Run `npx kinloom verify-live --site <deployed_url>`.',
      ].join('\n'),
      'docs/observability.md': [
        '# Observability',
        '### Synthetic probe options and CLI flags',
        '| Option / CLI flag | Default | Description |',
        '| --- | --- | --- |',
        '| `targetUrl` / `--url` | `KINLOOM_PROBE_URL` | Base URL. |',
      ].join('\n'),
      'docs/ui-screenshots.md': [
        '# UI Screenshots',
        '## CLI options',
        '| Option | Default | Purpose |',
        '| --- | --- | --- |',
        '| `--url <baseUrl>` | Required | Target URL. |',
      ].join('\n'),
    });

    const violations = checkCliFlagParity(repoDir);
    expect(violations).toEqual([
      {
        rule: 'unknown-cli-flag-doc',
        file: 'templates/starter/AGENTS.md',
        line: 2,
        message:
          "Starter playbook 'templates/starter/AGENTS.md' passes unknown flag '--site' to 'kinloom verify-live' (packages/cli/src/cli/liveAndUtilityCommands.ts).",
      },
      {
        rule: 'missing-cli-flag-doc',
        file: 'docs/observability.md',
        line: 2,
        message:
          "Guide 'docs/observability.md' does not document 'kinloom probe' flag '--repo' (packages/cli/src/plugins/syntheticProbe.ts).",
      },
      {
        rule: 'missing-cli-flag-doc',
        file: 'docs/observability.md',
        line: 2,
        message:
          "Guide 'docs/observability.md' does not document 'kinloom probe' flag '--timeout-ms' (packages/cli/src/plugins/syntheticProbe.ts).",
      },
      {
        rule: 'missing-cli-flag-doc',
        file: 'docs/ui-screenshots.md',
        line: 2,
        message:
          "Guide 'docs/ui-screenshots.md' does not document 'kinloom screenshots' flag '--repo' (packages/cli/src/cli/screenshotsCommand.ts).",
      },
      {
        rule: 'missing-cli-flag-doc',
        file: 'docs/ui-screenshots.md',
        line: 2,
        message:
          "Guide 'docs/ui-screenshots.md' does not document 'kinloom screenshots' flag '--with-temp-auth' (packages/cli/src/cli/screenshotsCommand.ts).",
      },
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'unknown-cli-flag-doc', file: 'templates/starter/AGENTS.md' }),
        expect.objectContaining({ rule: 'missing-cli-flag-doc', file: 'docs/observability.md' }),
        expect.objectContaining({ rule: 'missing-cli-flag-doc', file: 'docs/ui-screenshots.md' }),
      ])
    );
  });

  it('verifies live CLI flag parity across starter playbook, observability probe table, and screenshots table', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const inventory = collectCliFlagInventory(repoRoot);
    expect(inventory.verifyLive).toEqual([
      'repo',
      'url',
      'token',
      'with-temp-auth',
      'expect-plugins',
      'browser',
      'check-pwa',
      'timeout-ms',
      'json',
    ]);
    expect(inventory.probe).toHaveLength(17);
    expect(inventory.probe).toEqual(
      expect.arrayContaining(['repo', 'with-temp-auth', 'plugins', 'expect-plugins', 'timeout-ms', 'json'])
    );
    expect(inventory.screenshots).toHaveLength(19);
    expect(inventory.screenshots).toEqual(expect.arrayContaining(['url', 'repo', 'with-temp-auth']));
    expect(checkCliFlagParity(repoRoot)).toEqual([]);
  });

  it('passes source-derived feed docs parity when access-and-privacy.md and podcast-feeds.md match source outputs and routes', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/commands/prerenderStatic.ts': [
        "const sitemapPath = path.join(distDir, 'sitemap.xml');",
        "const calendarPath = path.join(distDir, 'calendar.ics');",
        "const podcastPath = path.join(distDir, 'podcast.xml');",
      ].join('\n'),
      'packages/ui/src/KinloomApp.tsx': '<Route path="/podcast" element={<PodcastPage />} />\n',
      'packages/core/src/seo.ts': 'export function buildPodcastSeriesJsonLd() { return null; }\n',
      'docs/admin/access-and-privacy.md': [
        '# Access and privacy',
        'Static builds emit `calendar.ics` and `podcast.xml`.',
      ].join('\n'),
      'docs/podcast-feeds.md': [
        '# Podcast feeds',
        'Documents `/podcast`, `buildPodcastSeriesJsonLd`, and `podcast.xml`.',
      ].join('\n'),
    });

    expect(checkFeedDocsParity(repoDir)).toEqual([]);
    const repoRoot = path.resolve(import.meta.dirname, '..');
    expect(checkFeedDocsParity(repoRoot)).toEqual([]);
  });

  it('flags missing source-derived static feed outputs, /podcast route, or JSON-LD builder in docs', () => {
    const repoDir = createTempRepo({
      'packages/cli/src/commands/prerenderStatic.ts': [
        "const calendarPath = path.join(distDir, 'calendar.ics');",
        "const podcastPath = path.join(distDir, 'podcast.xml');",
      ].join('\n'),
      'packages/ui/src/KinloomApp.tsx': '<Route path="/podcast" element={<PodcastPage />} />\n',
      'packages/core/src/seo.ts': 'export function buildPodcastSeriesJsonLd() { return null; }\n',
      'docs/admin/access-and-privacy.md': '# Access and privacy\nOnly mentions `/api/calendar/*`.\n',
      'docs/podcast-feeds.md': '# Podcast feeds\nOnly mentions `/api/podcast/*`.\n',
    });

    const violations = checkFeedDocsParity(repoDir);
    expect(violations).toEqual([
      expect.objectContaining({
        rule: 'missing-feed-doc-artifact',
        file: 'docs/admin/access-and-privacy.md',
        message: expect.stringContaining('calendar.ics'),
      }),
      expect.objectContaining({
        rule: 'missing-feed-doc-artifact',
        file: 'docs/admin/access-and-privacy.md',
        message: expect.stringContaining('podcast.xml'),
      }),
      expect.objectContaining({
        rule: 'missing-podcast-doc-feature',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('podcast.xml'),
      }),
      expect.objectContaining({
        rule: 'missing-podcast-doc-feature',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('/podcast'),
      }),
      expect.objectContaining({
        rule: 'missing-podcast-doc-feature',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('buildPodcastSeriesJsonLd'),
      }),
    ]);

    const result = runDocsCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'missing-feed-doc-artifact' }),
        expect.objectContaining({ rule: 'missing-podcast-doc-feature' }),
      ])
    );
  });

  it('passes parity for includePodcastRoute, prerendered DigitalDocument/PodcastSeries JSON-LD, and static podcast outputs', () => {
    const repoDir = createTempRepo({
      'packages/core/src/seo.ts': [
        'export interface BuildSitemapXmlOptions {',
        '  readonly canonicalOrigin: string;',
        '  readonly includePodcastRoute?: boolean;',
        '}',
        'export function buildSitemapXml() { return ""; }',
        'export function buildPodcastSeriesJsonLd() { return null; }',
      ].join('\n'),
      'packages/cli/src/commands/prerenderStatic.ts': [
        'export interface PrerenderStaticCommandResult {',
        '  readonly secondaryRoutesWritten: number;',
        '}',
        "const htmlPath = path.join(distDir, 'podcast', 'index.html');",
        "const ogPath = path.join(distDir, 'og', 'podcast.png');",
        'const jsonLd = buildRouteJsonLd({ readingDocument: doc, podcastEpisodes });',
      ].join('\n'),
      'docs/README.md': '[Podcast feeds](./podcast-feeds.md)\n',
      'docs/developers/core-sdk-reference.md':
        '`buildSitemapXml` (`includePodcastRoute`) and `buildPodcastSeriesJsonLd`.',
      'docs/admin/operations.md': [
        'Emits `DigitalDocument` and `PodcastSeries` on static `dist/podcast/index.html`.',
        '',
        '| Field | Type | Description |',
        '| --- | --- | --- |',
        '| `secondaryRoutesWritten` | `number` | Includes conditional `/podcast`. |',
      ].join('\n'),
      'docs/admin/installation.md': 'Emits conditional `dist/podcast/index.html` and `dist/og/podcast.png`.',
      'docs/podcast-feeds.md':
        'Uses `ShareInviteModal`, `buildNarrativeAudioTargetPath`, `buildPlainUrl`, `buildPodcastSeriesJsonLd`, `dist/podcast/index.html`, and `dist/og/podcast.png`.',
      'docs/plans/historical-podcast-plan.md':
        'Historical plan mentioning `buildNarrativeAudioShareUrl` and `buildPodcastShowcaseUrl`.',
    });

    expect(collectBuildSitemapXmlOptionKeys(repoDir)).toEqual(['canonicalOrigin', 'includePodcastRoute']);
    expect(checkDocInventoryParity(repoDir)).toEqual([]);
    expect(checkFeedDocsParity(repoDir)).toEqual([]);
    expect(runDocsCheck({ rootDir: repoDir }).ok).toBe(true);
  });

  it('flags drift for missing includePodcastRoute, DigitalDocument/PodcastSeries JSON-LD, static podcast outputs, and removed sharing helpers', () => {
    const repoDir = createTempRepo({
      'packages/core/src/seo.ts': [
        'export interface BuildSitemapXmlOptions {',
        '  readonly canonicalOrigin: string;',
        '  readonly includePodcastRoute?: boolean;',
        '}',
        'export function buildSitemapXml() { return ""; }',
      ].join('\n'),
      'packages/cli/src/commands/prerenderStatic.ts': [
        'export interface PrerenderStaticCommandResult {',
        '  readonly secondaryRoutesWritten: number;',
        '}',
        "const htmlPath = path.join(distDir, 'podcast', 'index.html');",
        "const ogPath = path.join(distDir, 'og', 'podcast.png');",
        'const jsonLd = buildRouteJsonLd({ readingDocument: doc, podcastEpisodes });',
      ].join('\n'),
      'docs/developers/core-sdk-reference.md': '`buildSitemapXml` builds an XML urlset.',
      'docs/admin/operations.md': [
        'Emits `WebSite` JSON-LD.',
        '',
        '| Field | Type | Description |',
        '| --- | --- | --- |',
        '| `secondaryRoutesWritten` | `number` | Top-level view shells. |',
      ].join('\n'),
      'docs/admin/installation.md': 'Emits `dist/index.html` and `dist/og/site.png`.',
      'docs/podcast-feeds.md': 'Uses `buildNarrativeAudioShareUrl` and `buildPodcastShowcaseUrl`.',
    });

    const inventoryViolations = checkDocInventoryParity(repoDir);
    expect(inventoryViolations).toEqual([
      expect.objectContaining({
        rule: 'missing-seo-option-doc',
        file: 'docs/developers/core-sdk-reference.md',
        message: expect.stringContaining('includePodcastRoute'),
      }),
      expect.objectContaining({
        rule: 'missing-prerender-jsonld-doc',
        file: 'docs/admin/operations.md',
        message: expect.stringContaining('DigitalDocument'),
      }),
      expect.objectContaining({
        rule: 'missing-prerender-jsonld-doc',
        file: 'docs/admin/operations.md',
        message: expect.stringContaining('PodcastSeries'),
      }),
      expect.objectContaining({
        rule: 'missing-prerender-jsonld-doc',
        file: 'docs/admin/operations.md',
        message: expect.stringContaining('dist/podcast/index.html'),
      }),
    ]);

    const feedViolations = checkFeedDocsParity(repoDir);
    expect(feedViolations).toEqual([
      expect.objectContaining({
        rule: 'missing-prerender-doc-artifact',
        file: 'docs/admin/installation.md',
        message: expect.stringContaining('dist/og/podcast.png'),
      }),
      expect.objectContaining({
        rule: 'missing-prerender-doc-artifact',
        file: 'docs/admin/installation.md',
        message: expect.stringContaining('dist/podcast/index.html'),
      }),
      expect.objectContaining({
        rule: 'missing-podcast-doc-feature',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('dist/og/podcast.png'),
      }),
      expect.objectContaining({
        rule: 'missing-podcast-doc-feature',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('dist/podcast/index.html'),
      }),
      expect.objectContaining({
        rule: 'stale-podcast-doc-helper',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('buildNarrativeAudioShareUrl'),
      }),
      expect.objectContaining({
        rule: 'stale-podcast-doc-helper',
        file: 'docs/podcast-feeds.md',
        message: expect.stringContaining('buildPodcastShowcaseUrl'),
      }),
    ]);
  });
});

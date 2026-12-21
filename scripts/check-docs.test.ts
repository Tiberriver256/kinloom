import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkDocInventoryParity,
  checkDocsHubCoverage,
  checkMarkdownLinks,
  checkPluginRegistryParity,
  checkSyntheticEmailDomains,
  collectCheckGates,
  collectPluginRegistries,
  collectVitestProjects,
  collectWorkspaceInventory,
  extractHeadingSlugs,
  extractTypecheckSnippets,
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

  it('extracts plugin registries from source files and passes parity when plugin-api-reference.md matches', () => {
    const repoDir = createTempRepo({
      'packages/server/src/http/router.ts': [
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
      'packages/server/src/http/router.ts': [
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
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' is missing '/api/bootstrap' from 'RESERVED_SERVER_ROUTE_PREFIXES' (packages/server/src/http/router.ts).",
      },
      {
        rule: 'obsolete-plugin-registry-entry',
        file: 'docs/developers/plugin-api-reference.md',
        line: 3,
        message:
          "Canonical plugin reference 'docs/developers/plugin-api-reference.md' lists obsolete entry '/api/legacy' not present in 'RESERVED_SERVER_ROUTE_PREFIXES' (packages/server/src/http/router.ts).",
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

  it('extracts all live plugin registry counts from the repository', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const registries = collectPluginRegistries(repoRoot);
    expect(registries.RESERVED_SERVER_ROUTE_PREFIXES).toHaveLength(35);
    expect(registries.FORBIDDEN_PLUGIN_CORE_TABLES).toHaveLength(23);
    expect(registries.RESERVED_UI_ROUTE_PATHS).toHaveLength(14);
    expect(checkPluginRegistryParity(repoRoot)).toEqual([]);
  });
});

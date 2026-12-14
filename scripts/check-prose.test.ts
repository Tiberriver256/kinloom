import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';
import { collectCheckedDocFiles } from './check-docs.mjs';
import {
  collectActiveDocFiles,
  collectActiveUiFiles,
  lintMarkdownProse,
  lintUiSourceProse,
  runProseCheck,
} from './check-prose.mjs';

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-check-prose-test-'));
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

describe('scripts/check-prose.mjs', () => {
  it('flags minimizing words, non-inclusive language, GPS terminology, input-neutral UI verbs, and anthropomorphism', () => {
    const md = [
      '# Family Archive Guide',
      'Simply run the command to easily import records.',
      'Add the domain to the whitelist and run a sanity check for the elderly.',
      'Attach a primary source or secondary source to each event.',
      'Click on Save or tap on Edit, then type into the notes field.',
      'Kinloom thinks this person is living and the privacy filter decides to redact them.',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/guide/sample.md');
    const byRule = new Map<string, typeof violations>();
    for (const v of violations) {
      const list = byRule.get(v.rule) ?? [];
      list.push(v);
      byRule.set(v.rule, list);
    }

    expect(byRule.get('kinloom/minimizing-words')?.map((v) => v.match.toLowerCase())).toEqual([
      'simply',
      'easily',
    ]);
    expect(byRule.get('kinloom/inclusive-language')?.map((v) => v.match.toLowerCase())).toEqual([
      'whitelist',
      'sanity check',
      'the elderly',
    ]);
    expect(byRule.get('kinloom/inclusive-language')?.every((v) => v.severity === 'error')).toBe(true);
    expect(byRule.get('kinloom/genealogy-terminology')?.map((v) => v.match.toLowerCase())).toEqual([
      'primary source',
      'secondary source',
    ]);
    expect(byRule.get('kinloom/input-neutral-ui')?.map((v) => v.match.toLowerCase())).toEqual([
      'click on',
      'tap on',
      'type into',
    ]);
    expect(byRule.get('kinloom/anthropomorphism')?.map((v) => v.match.toLowerCase())).toEqual([
      'kinloom thinks',
      'the privacy filter decides',
    ]);
  });

  it('ignores fenced code blocks, inline code spans, link destination URLs, and vale off/on regions', () => {
    const md = [
      '# Archival Export Mechanics',
      'Use `whitelist`, `simply`, `click on`, and `primary source` as literal code tokens.',
      'Read the [Migration Guide](docs/guide/quick-start.md#overview) or https://example.com/simply-click-on.',
      '```ts',
      '// Simply click on whitelist primary source; Kinloom thinks.',
      '## Overview',
      '| Col A |  |',
      '```',
      '~~~md',
      '## Introduction',
      '~~~',
      '<!-- vale off -->',
      'Simply click on the whitelist for primary sources.',
      '<!-- vale on -->',
      'Select **Export** and enter the archive identifier.',
    ].join('\n');

    expect(lintMarkdownProse(md, 'docs/guide/clean.md')).toEqual([]);
  });

  it('detects empty Markdown table cells while allowing inline code and escaped pipes', () => {
    const md = [
      '# Field Reference',
      '| Field | Default | Description |',
      '| --- | --- | --- |',
      '| `id` | None | Unique record identifier. |',
      '| `notes` |   | Optional notes field. |',
      '| `expr` | `a | b` | Pipe inside inline code is not empty. |',
      '| `sep` | a \\| b | Escaped pipe is not empty. |',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/developers/table.md');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      rule: 'kinloom/empty-table-cell',
      file: 'docs/developers/table.md',
      line: 5,
    });
  });

  it('flags banned generic headings and accepts topic-anchored headings', () => {
    const md = [
      '# Archive Compiler',
      '## Overview',
      '## Introduction',
      '## Known limitations',
      '## Archive compiler YAML schema validation',
      '## Known limitations of GEDCOM 5.5.1 shared notes',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/developers/compiler.md');
    expect(violations).toHaveLength(3);
    expect(violations.map((v) => ({ rule: v.rule, line: v.line }))).toEqual([
      { rule: 'kinloom/generic-heading', line: 2 },
      { rule: 'kinloom/generic-heading', line: 3 },
      { rule: 'kinloom/generic-heading', line: 4 },
    ]);
  });

  it('scopes active docs to top-level docs and active docs/ subdirectories only', () => {
    const repoDir = createTempRepo({
      'README.md': '# Kinloom\n',
      'CONTRIBUTING.md': '# Contributing\n',
      'ROADMAP.md': '# Roadmap\n',
      'AGENTS.md': '# Agents\n',
      'docs/README.md': '# Docs\n',
      'docs/adr/0001-yaml.md': '# ADR 1\n',
      'docs/admin/self-hosting.md': '# Self-hosting\n',
      'docs/developers/plugins.md': '# Plugins\n',
      'docs/guide/dates.md': '# Dates\n',
      'docs/archive/legacy-draft.md': '# Legacy\nSimply ignore me.\n',
      'docs/plans/2026-scratch.md': '# Scratch\nSimply ignore me.\n',
    });

    const activeFiles = collectActiveDocFiles(repoDir);
    expect(activeFiles).toEqual([
      'README.md',
      'CONTRIBUTING.md',
      'ROADMAP.md',
      'AGENTS.md',
      'docs/README.md',
      'docs/adr/0001-yaml.md',
      'docs/admin/self-hosting.md',
      'docs/developers/plugins.md',
      'docs/guide/dates.md',
    ]);

    const result = runProseCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('supports --report-only exit code 0 and strict exit code 1 via CLI', () => {
    const repoDir = createTempRepo({
      'bad.md': '# Sample\nSimply click on the whitelist.\n',
      'good.md': '# Sample\nSelect **Continue** to save the allowlist.\n',
    });
    const scriptPath = path.resolve(import.meta.dirname, 'check-prose.mjs');
    const badFile = path.join(repoDir, 'bad.md');
    const goodFile = path.join(repoDir, 'good.md');

    const strictFail = spawnSync(process.execPath, [scriptPath, badFile], { encoding: 'utf8' });
    expect(strictFail.status).toBe(1);
    expect(strictFail.stderr).toContain('Prose check FAILED');

    const reportOnly = spawnSync(process.execPath, [scriptPath, '--report-only', badFile], {
      encoding: 'utf8',
    });
    expect(reportOnly.status).toBe(0);
    expect(reportOnly.stdout).toContain('Prose check REPORT');

    const cleanPass = spawnSync(process.execPath, [scriptPath, goodFile], { encoding: 'utf8' });
    expect(cleanPass.status).toBe(0);
    expect(cleanPass.stdout).toContain('Prose check PASSED');
  });

  it('extracts JSX text, copy attributes, and string literals via AST while ignoring schema keys, imports, class names, and disable comments', () => {
    const tsx = [
      "import { something } from './reading-room/quick-helper.js';",
      'export interface RecordSchema { has_primary_source: boolean; kind: "archival_media" | "person_dossier"; }',
      'const COPY = {',
      "  nav: { sources: 'Reading Room' },",
      "  summary: 'Upload archival media for this person dossier.',",
      "  note: 'Pick a quick note or just paste the link.',",
      '};',
      'export function Sample({ has_primary_source }: { has_primary_source: boolean }) {',
      '  const cls = cx(styles, "quick-action reading-room-btn");',
      '  const url = "/reading-room/quick-start";',
      '  // check-prose-disable-next-line',
      '  const allowedProperNoun = "Cloudflare Quick Actions";',
      '  return (',
      '    <section className="quick-panel" data-testid="primary_source_card" aria-label="Quick navigation shortcuts">',
      '      <button title="Click to zoom archival portrait" placeholder="Browse primary sources">',
      '        Open Reading Room and tap to inspect',
      '      </button>',
      '      <span>{has_primary_source ? "Cited" : "Family memory"}</span>',
      '      <p>{`View ${' + 'COPY.summary} and ${' + 'allowedProperNoun} at ${' + 'url}`}</p>',
      '    </section>',
      '  );',
      '}',
    ].join('\n');

    const violations = lintUiSourceProse(tsx, 'packages/ui/src/Sample.tsx');
    const matches = violations.map((v) => ({ rule: v.rule, match: v.match.toLowerCase(), line: v.line }));

    expect(matches).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/ubiquitous-language', match: 'reading room', line: 4 },
        { rule: 'kinloom/ubiquitous-language', match: 'archival media', line: 5 },
        { rule: 'kinloom/ubiquitous-language', match: 'person dossier', line: 5 },
        { rule: 'kinloom/minimizing-words', match: 'quick', line: 6 },
        { rule: 'kinloom/minimizing-words', match: 'just', line: 6 },
        { rule: 'kinloom/minimizing-words', match: 'quick', line: 14 },
        { rule: 'kinloom/input-neutral-ui', match: 'click to', line: 15 },
        { rule: 'kinloom/genealogy-terminology', match: 'primary sources', line: 15 },
        { rule: 'kinloom/ubiquitous-language', match: 'reading room', line: 16 },
        { rule: 'kinloom/input-neutral-ui', match: 'tap to', line: 16 },
      ])
    );

    // Ensure schema identifiers, imports, CSS class names, URL paths, and disabled lines produce zero false positives
    expect(violations.some((v) => v.line === 1)).toBe(false);
    expect(violations.some((v) => v.line === 2)).toBe(false);
    expect(violations.some((v) => v.line === 8)).toBe(false);
    expect(violations.some((v) => v.line === 9)).toBe(false);
    expect(violations.some((v) => v.line === 10)).toBe(false);
    expect(violations.some((v) => v.line === 12)).toBe(false);
    expect(violations.some((v) => v.line === 18)).toBe(false);
  });

  it('collects non-test UI source files under packages/ui/src/ and excludes test/spec/declaration files', () => {
    const repoDir = createTempRepo({
      'README.md': '# Kinloom\n',
      'packages/ui/src/App.tsx': 'export const App = () => <main>Sources</main>;\n',
      'packages/ui/src/App.test.tsx': 'export const bad = "Reading Room primary source";\n',
      'packages/ui/src/helper.spec.ts': 'export const bad = "Reading Room";\n',
      'packages/ui/src/types.d.ts': 'export type Legacy = "Reading Room";\n',
      'packages/ui/src/lib/copy.ts': 'export const LABEL = "Photos & Documents";\n',
    });

    expect(collectActiveUiFiles(repoDir)).toEqual(['packages/ui/src/App.tsx', 'packages/ui/src/lib/copy.ts']);

    const result = runProseCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.checkedFiles).toEqual([
      'README.md',
      'packages/ui/src/App.tsx',
      'packages/ui/src/lib/copy.ts',
    ]);
  });

  it('flags expanded GPS phrases, deprecated synonyms, mismatched admin tabs, and bare Click/Tap/one-click', () => {
    const md = [
      '# Entry Copy Audit',
      'Attach primary records, a primary citation, primary evidence, or secondary records.',
      'Open the pedigree diagram, pedigree view, pedigree roll, or generation roll.',
      'Visit Media Gallery, Recent Changes, Updates & Rollback, or Invites & Access.',
      'Click Save, Tap Continue, or use a one-click link.',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/guide/audit.md');
    const byRule = new Map<string, string[]>();
    for (const v of violations) {
      const list = byRule.get(v.rule) ?? [];
      list.push(v.match);
      byRule.set(v.rule, list);
    }

    expect(byRule.get('kinloom/genealogy-terminology')).toEqual([
      'primary records',
      'primary citation',
      'primary evidence',
      'secondary records',
    ]);
    expect(byRule.get('kinloom/ubiquitous-language')).toEqual([
      'pedigree diagram',
      'pedigree view',
      'pedigree roll',
      'generation roll',
      'Media Gallery',
      'Recent Changes',
      'Updates & Rollback',
      'Invites & Access',
    ]);
    expect(byRule.get('kinloom/input-neutral-ui')).toEqual(['one-click', 'Click', 'Tap']);
  });

  it('flags UI-scoped backend jargon in UI source while allowing it in developer markdown docs and non-copy code', () => {
    const devDoc = [
      '# Architecture Notes',
      'Kinloom stores records in D1 and media in R2 using optimistic concurrency.',
      'Health probes monitor storage backends, read_backup and write_batch tokens with klm_ prefixes.',
      'No GitHub write tokens are stored on the server; Rollback restores checkpoints.',
    ].join('\n');
    expect(lintMarkdownProse(devDoc, 'docs/developers/arch.md')).toEqual([]);

    const uiTsx = [
      'export function AdminCopy({ scope, status }: { scope: string; status: string }) {',
      '  const isBackup = scope === "read_backup" || scope === "write_batch";',
      '  const isRollback = status === "rollback";',
      '  const rev = "Revision r2 saved";',
      '  const privacyNote = "We exclude living relatives from public feeds.";',
      '  // check-prose-disable-next-line',
      '  const rawSnippet = "Bearer <klm_example>";',
      '  return (',
      '    <div>',
      '      <p>Check D1, R2, and plugin health probes across storage backends.</p>',
      '      <p>Kinloom uses optimistic concurrency and supports Rollback without GitHub write tokens.</p>',
      '      <p>Create a klm_ token with read_backup or write_batch scope.</p>',
      '      <p>See where each living relative stood in this year.</p>',
      '      <span>{isBackup ? rev : isRollback ? privacyNote : rawSnippet}</span>',
      '    </div>',
      '  );',
      '}',
    ].join('\n');

    const violations = lintUiSourceProse(uiTsx, 'packages/ui/src/AdminCopy.tsx');
    expect(violations.every((v) => v.rule === 'kinloom/ui-jargon')).toBe(true);
    expect(violations.map((v) => v.match)).toEqual([
      'D1',
      'R2',
      'health probes',
      'storage backends',
      'optimistic concurrency',
      'GitHub write tokens',
      'Rollback',
      'read_backup',
      'write_batch',
      'klm_',
      'living relative',
    ]);

    // Verify false-positive exclusions: code enum comparisons, lowercase r2, plural living relatives, disabled line
    expect(violations.some((v) => v.line <= 7)).toBe(false);
  });

  it('flags CLI commands, @kinloom/* packages, create*Plugin() calls, and banned UI jargon in UI source without flagging developer Markdown docs', () => {
    const uiSource = [
      "import { createOpenFinancePlugin } from '@kinloom/server';",
      'export function BadPluginPanel() {',
      '  return (',
      '    <section>',
      '      <h2>Specialty Stories</h2>',
      '      <p>Run kinloom stories publish to add items.</p>',
      '      <p>Register <code>createOpenFinancePlugin()</code> in <code>@kinloom/server</code>.</p>',
      '      <span>Bundle Revision</span>',
      '      <span>server-instance counter</span>',
      '      <span>Zero-baseline share</span>',
      '      <span>Primary CTA</span>',
      '    </section>',
      '  );',
      '}',
    ].join('\n');

    const uiViolations = lintUiSourceProse(uiSource, 'packages/ui/src/plugins/BadPluginPanel.tsx');
    const uiMatches = uiViolations.map((v) => ({ rule: v.rule, match: v.match }));

    expect(uiMatches).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/ui-ubiquitous-language', match: 'Specialty Stories' },
        { rule: 'kinloom/ui-cli-command', match: 'kinloom stories publish' },
        { rule: 'kinloom/ui-plugin-factory', match: 'createOpenFinancePlugin()' },
        { rule: 'kinloom/ui-package-name', match: '@kinloom/server' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'Bundle Revision' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'server-instance' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'Zero-baseline' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'Primary CTA' },
      ])
    );
    // Import statement on line 1 must not trigger @kinloom/server false positive
    expect(uiViolations.some((v) => v.line === 1)).toBe(false);

    // Developer docs may legitimately reference CLI commands, package names, and plugin factories
    const developerDoc = [
      '# Plugin Registration Guide',
      'Register createOpenFinancePlugin() from @kinloom/server and run kinloom stories publish.',
    ].join('\n');
    expect(lintMarkdownProse(developerDoc, 'docs/developers/plugins.md')).toEqual([]);
  });
});

describe('scripts/check-docs.mjs collectCheckedDocFiles', () => {
  it('includes ROADMAP.md and AGENTS.md when present while staying backward-compatible when absent', () => {
    const minimalRepo = createTempRepo({
      'README.md': '# Kinloom\n',
      'CONTRIBUTING.md': '# Contributing\n',
      'docs/guide/start.md': '# Start\n',
    });
    expect(collectCheckedDocFiles(minimalRepo)).toEqual([
      'README.md',
      'CONTRIBUTING.md',
      'docs/guide/start.md',
    ]);

    const fullRepo = createTempRepo({
      'README.md': '# Kinloom\n',
      'CONTRIBUTING.md': '# Contributing\n',
      'ROADMAP.md': '# Roadmap\n',
      'AGENTS.md': '# Agents\n',
      'docs/guide/start.md': '# Start\n',
    });
    expect(collectCheckedDocFiles(fullRepo)).toEqual([
      'README.md',
      'CONTRIBUTING.md',
      'ROADMAP.md',
      'AGENTS.md',
      'docs/guide/start.md',
    ]);
  });
});

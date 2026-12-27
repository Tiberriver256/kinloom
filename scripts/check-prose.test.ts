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
  maskInlineCode,
  runProseCheck,
} from './check-prose.mjs';
import { splitSentences } from './prose-rules.mjs';
import { checkValeSync, syncValeStyles } from './sync-vale.mjs';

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

  it('flags hyphenated and space-separated primary-source and secondary-source compounds in Markdown and UI source', () => {
    const md = [
      '# Evidence Notes',
      'Verify each claim with primary-source citations and primary-sources ledgers.',
      'Avoid labeling a book as a secondary-source or secondary-sources artifact.',
      'Use original source, derivative source, and authored source classifications instead.',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/guide/gps.md');
    expect(violations.map((v) => ({ rule: v.rule, line: v.line, match: v.match.toLowerCase() }))).toEqual([
      { rule: 'kinloom/genealogy-terminology', line: 2, match: 'primary-source' },
      { rule: 'kinloom/genealogy-terminology', line: 2, match: 'primary-sources' },
      { rule: 'kinloom/genealogy-terminology', line: 3, match: 'secondary-source' },
      { rule: 'kinloom/genealogy-terminology', line: 3, match: 'secondary-sources' },
    ]);

    const uiViolations = lintUiSourceProse(
      'export const Badge = () => <span>Cited primary-source and secondary-source notes</span>;',
      'packages/ui/src/Badge.tsx'
    );
    expect(uiViolations.map((v) => ({ rule: v.rule, match: v.match.toLowerCase() }))).toEqual([
      { rule: 'kinloom/genealogy-terminology', match: 'primary-source' },
      { rule: 'kinloom/genealogy-terminology', match: 'secondary-source' },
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

  it('does not merge words across inline backtick spans while still flagging real click/tap phrases', () => {
    const md = [
      '# Admin Role Controls',
      'Admins can click `Demote to Editor` on their own row.',
      'Or tap `Confirm` to finish.',
      'Real click on, click to, tap on, and tap to phrases must still fail.',
    ].join('\n');

    expect(maskInlineCode('Admins can click `Demote to Editor` on their own row.')).toBe(
      'Admins can click § on their own row.'
    );

    const violations = lintMarkdownProse(md, 'docs/admin/roles.md');
    expect(violations.map((v) => ({ rule: v.rule, line: v.line, match: v.match.toLowerCase() }))).toEqual([
      { rule: 'kinloom/input-neutral-ui', line: 4, match: 'click on' },
      { rule: 'kinloom/input-neutral-ui', line: 4, match: 'click to' },
      { rule: 'kinloom/input-neutral-ui', line: 4, match: 'tap on' },
      { rule: 'kinloom/input-neutral-ui', line: 4, match: 'tap to' },
    ]);
  });

  it('allows double-tap on gestures while flagging double-click and standalone tap on', () => {
    const md = [
      '# Zoom a Scan',
      'On single images, use double-tap on phones for 225%.',
      'Do not double-click or tap on a button when select works everywhere.',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/guide/zoom.md');
    expect(violations.map((v) => ({ rule: v.rule, line: v.line, match: v.match.toLowerCase() }))).toEqual([
      { rule: 'kinloom/input-neutral-ui', line: 3, match: 'tap on' },
      { rule: 'kinloom/input-neutral-ui', line: 3, match: 'double-click' },
    ]);

    const uiViolations = lintUiSourceProse(
      'export const Hint = () => <p>Double-click a wedge to center.</p>;',
      'packages/ui/src/Hint.tsx'
    );
    expect(uiViolations.map((v) => ({ rule: v.rule, match: v.match.toLowerCase() }))).toEqual([
      { rule: 'kinloom/input-neutral-ui', match: 'double-click' },
    ]);
  });

  it('flags singular and plural deprecated ubiquitous-language terms in Markdown prose', () => {
    const md = [
      '# Archive Navigation',
      'Open the reading room or browse multiple reading rooms.',
      'Inspect a person dossier, several person dossiers, a place dossier, and sampled place dossiers.',
    ].join('\n');

    const violations = lintMarkdownProse(md, 'docs/guide/sample.md');
    expect(
      violations.map((v) => ({ rule: v.rule, match: v.match.toLowerCase(), message: v.message }))
    ).toEqual([
      {
        rule: 'kinloom/ubiquitous-language',
        match: 'reading room',
        message: "Use canonical Kinloom term 'Source Reader' instead of 'reading room'.",
      },
      {
        rule: 'kinloom/ubiquitous-language',
        match: 'reading rooms',
        message: "Use canonical Kinloom term 'Source Reader' instead of 'reading rooms'.",
      },
      {
        rule: 'kinloom/ubiquitous-language',
        match: 'person dossier',
        message: "Use canonical Kinloom term 'Person Profile' instead of 'person dossier'.",
      },
      {
        rule: 'kinloom/ubiquitous-language',
        match: 'person dossiers',
        message: "Use canonical Kinloom term 'Person Profile' instead of 'person dossiers'.",
      },
      {
        rule: 'kinloom/ubiquitous-language',
        match: 'place dossier',
        message: "Use canonical Kinloom term 'Place Profile' instead of 'place dossier'.",
      },
      {
        rule: 'kinloom/ubiquitous-language',
        match: 'place dossiers',
        message: "Use canonical Kinloom term 'Place Profile' instead of 'place dossiers'.",
      },
    ]);
  });

  it('collects the same Markdown files as collectCheckedDocFiles including top-level, brand, benchmark, starter, and plan docs', () => {
    const repoDir = createTempRepo({
      'README.md': '# Kinloom\n',
      'CONTRIBUTING.md': '# Contributing\n',
      'ROADMAP.md': '# Roadmap\n',
      'AGENTS.md': '# Agents\n',
      'SUPPORT.md': '# Support\n',
      'SECURITY.md': '# Security\n',
      'DESIGN.md': '# Design\n',
      'brand/BRAND.md': '# Brand\n',
      'benchmarks/README.md': '# Benchmarks\n',
      'docs/README.md': '# Docs\n',
      'docs/ubiquitous-language.md': '# Ubiquitous language\n',
      'docs/adr/0001-yaml.md': '# ADR 1\n',
      'docs/admin/self-hosting.md': '# Self-hosting\n',
      'docs/developers/plugins.md': '# Plugins\n',
      'docs/guide/dates.md': '# Dates\n',
      'docs/plans/2026-plan.md': '# Plan\nSimply flag me.\n',
      'templates/starter/AGENTS.md': '# Starter Agents\n',
      'templates/starter/CLAUDE.md': '# Starter Claude\n',
      'templates/starter/README.md': '# Starter Readme\n',
    });

    const activeFiles = collectActiveDocFiles(repoDir);
    const checkedFiles = collectCheckedDocFiles(repoDir);
    expect(activeFiles).toEqual(checkedFiles);
    expect(activeFiles).toContain('SUPPORT.md');
    expect(activeFiles).toContain('SECURITY.md');
    expect(activeFiles).toContain('DESIGN.md');
    expect(activeFiles).toContain('brand/BRAND.md');
    expect(activeFiles).toContain('benchmarks/README.md');
    expect(activeFiles).toContain('docs/ubiquitous-language.md');
    expect(activeFiles).toContain('docs/plans/2026-plan.md');
    expect(activeFiles).toContain('templates/starter/AGENTS.md');
    expect(activeFiles).toContain('templates/starter/CLAUDE.md');
    expect(activeFiles).toContain('templates/starter/README.md');

    const result = runProseCheck({ rootDir: repoDir });
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      expect.objectContaining({
        rule: 'kinloom/minimizing-words',
        file: 'docs/plans/2026-plan.md',
        line: 2,
      }),
    ]);

    // Repository root parity: collectActiveDocFiles matches collectCheckedDocFiles exactly
    const repoRoot = path.resolve(import.meta.dirname, '..');
    expect(collectActiveDocFiles(repoRoot)).toEqual(collectCheckedDocFiles(repoRoot));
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

  it('flags subscription token, rotation, revocation, and hosting jargon in UI copy without false positives on admin/AI token setup', () => {
    const jargonUi = [
      'export function BadSubscriptionModal() {',
      '  return (',
      '    <section>',
      '      <p>Keep your private token safe and rotate it if shared.</p>',
      '      <p>Invite links do not issue personal calendar feed tokens or a feed token.</p>',
      '      <button>Rotate Feed Link</button>',
      '      <p>Unable to rotate your calendar link. Previous links have been revoked.</p>',
      '      <p>Site administrators can revoke it anytime and links can be revoked.</p>',
      '      <p>Available on server-hosted archives, not static sites or static archive export, with no server request.</p>',
      '    </section>',
      '  );',
      '}',
    ].join('\n');

    const violations = lintUiSourceProse(jargonUi, 'packages/ui/src/components/BadSubscriptionModal.tsx');
    const matches = violations.map((v) => ({ rule: v.rule, match: v.match.toLowerCase() }));

    expect(matches).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/ui-ubiquitous-language', match: 'private token' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'rotate it' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'feed tokens' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'feed token' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'rotate feed link' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'rotate your' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'have been revoked' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'can revoke' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'can be revoked' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'server-hosted' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'static sites' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'static archive export' },
        { rule: 'kinloom/ui-ubiquitous-language', match: 'no server request' },
      ])
    );

    const allowedAdminAndPlainUi = [
      'export function CleanSubscriptionAndAdminCopy() {',
      '  return (',
      '    <section>',
      '      <p>This archive saves calendar files directly to your device.</p>',
      '      <p>Keep your personal subscription link private, and create a new link if you share it by mistake.</p>',
      '      <button>Create New Link</button>',
      '      <p>New calendar link created. Your previous calendar link no longer works.</p>',
      '      <p>Configure scoped Agent Tokens and connect with a read-only klm_ token or Bearer token.</p>',
      '    </section>',
      '  );',
      '}',
    ].join('\n');

    expect(
      lintUiSourceProse(
        allowedAdminAndPlainUi,
        'packages/ui/src/components/CleanSubscriptionAndAdminCopy.tsx'
      )
    ).toEqual([]);
  });

  it('flags sentences over 30 words as non-blocking advisories in docs/guide/*.md while leaving admin docs and README ungated', () => {
    const over30 =
      'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven twenty-eight twenty-nine thirty thirty-one.';
    const exactly30 =
      'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven twenty-eight twenty-nine thirty.';

    const guideMd = ['# Family Guide', '', over30, '', exactly30].join('\n');
    const guideViolations = lintMarkdownProse(guideMd, 'docs/guide/example.md');
    expect(guideViolations).toHaveLength(1);
    expect(guideViolations[0]).toMatchObject({
      rule: 'kinloom/sentence-length',
      severity: 'warning',
      file: 'docs/guide/example.md',
      line: 3,
    });

    expect(lintMarkdownProse(guideMd, 'docs/admin/operations.md')).toEqual([]);
    expect(lintMarkdownProse(guideMd, 'README.md')).toEqual([]);

    const repoDir = createTempRepo({
      'docs/guide/long.md': guideMd,
    });
    const result = runProseCheck({ rootDir: repoDir });
    expect(result.ok).toBe(true);
    expect(result.counts.advisory).toBe(1);
    expect(result.advisories).toHaveLength(1);
  });

  it('exempts fenced code blocks, tables, headings, inline code spans, link destinations, and check-prose-disable regions from docs/guide sentence limits', () => {
    const thirtyFiveWords =
      'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven twenty-eight twenty-nine thirty thirty-one thirty-two thirty-three thirty-four thirty-five.';

    const md = [
      `# ${thirtyFiveWords}`,
      '',
      '## Table exemption',
      '',
      '| Column A | Column B |',
      '| --- | --- |',
      `| Value | ${thirtyFiveWords} |`,
      '',
      '```yaml',
      `# ${thirtyFiveWords}`,
      '```',
      '',
      '<!-- check-prose-disable -->',
      thirtyFiveWords,
      '<!-- check-prose-enable -->',
      '',
      `<!-- ${thirtyFiveWords} -->`,
      '',
      '<!--',
      thirtyFiveWords,
      '-->',
      '',
      'Use `kinloom import --input a.ged --out data --root "Sidney Jones" --verify --strict --extra-flag-one --extra-flag-two --extra-flag-three --extra-flag-four` and read [the family guide](https://archive.example.com/very/long/path/with/many/segments/that/should/never/count/as/prose/words.html) today.',
    ].join('\n');

    expect(lintMarkdownProse(md, 'docs/guide/exemptions.md')).toEqual([]);
  });
});

describe('scripts/check-docs.mjs collectCheckedDocFiles', () => {
  it('includes root, brand, benchmark, and starter docs when present while staying backward-compatible when absent', () => {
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
      'SUPPORT.md': '# Support\n',
      'SECURITY.md': '# Security\n',
      'DESIGN.md': '# Design\n',
      'brand/BRAND.md': '# Brand\n',
      'benchmarks/README.md': '# Benchmarks\n',
      'docs/guide/start.md': '# Start\n',
      'templates/starter/README.md': '# Starter Readme\n',
      'templates/starter/AGENTS.md': '# Starter Agents\n',
      'templates/starter/CLAUDE.md': '# Starter Claude\n',
    });
    expect(collectCheckedDocFiles(fullRepo)).toEqual([
      'README.md',
      'CONTRIBUTING.md',
      'ROADMAP.md',
      'AGENTS.md',
      'SUPPORT.md',
      'SECURITY.md',
      'DESIGN.md',
      'brand/BRAND.md',
      'benchmarks/README.md',
      'docs/guide/start.md',
      'templates/starter/AGENTS.md',
      'templates/starter/CLAUDE.md',
      'templates/starter/README.md',
    ]);
  });
});

describe('scripts/sync-vale.mjs and .vale.ini parity', () => {
  it('syncs all eight Vale rules and detects drifted, missing, or unexpected rule files', () => {
    const repoDir = createTempRepo({});

    const beforeSync = checkValeSync(repoDir);
    expect(beforeSync.ok).toBe(false);
    expect(beforeSync.diffs).toHaveLength(8);

    const synced = syncValeStyles(repoDir);
    expect(synced.ruleCount).toBe(8);
    expect(synced.writtenFiles).toEqual([
      'Anthropomorphism.yml',
      'EmptyTableCell.yml',
      'GenealogyTerminology.yml',
      'GenericHeading.yml',
      'InclusiveLanguage.yml',
      'InputNeutralUI.yml',
      'MinimizingWords.yml',
      'UbiquitousLanguage.yml',
    ]);

    expect(checkValeSync(repoDir)).toEqual({ ok: true, ruleCount: 8, diffs: [] });

    // Stale edit is detected
    const ubiquitousPath = path.join(repoDir, '.vale/styles/Kinloom/UbiquitousLanguage.yml');
    const ubiquitousYaml = fs.readFileSync(ubiquitousPath, 'utf8');
    expect(ubiquitousYaml).toContain("'reading rooms?': Source Reader");
    expect(ubiquitousYaml).toContain("'person dossiers?': Person Profile");
    expect(ubiquitousYaml).toContain("'place dossiers?': Place Profile");

    const genealogyPath = path.join(repoDir, '.vale/styles/Kinloom/GenealogyTerminology.yml');
    const genealogyYaml = fs.readFileSync(genealogyPath, 'utf8');
    expect(genealogyYaml).toContain("'primary[- ]sources?': original source (or primary information)");
    expect(genealogyYaml).toContain(
      "'secondary[- ]sources?': derivative source or authored work (or secondary information)"
    );

    const inputNeutralPath = path.join(repoDir, '.vale/styles/Kinloom/InputNeutralUI.yml');
    const originalYaml = fs.readFileSync(inputNeutralPath, 'utf8');
    expect(originalYaml).toContain('exceptions:\n  - double-tap\n');
    expect(originalYaml).not.toContain('- double-click');
    expect(originalYaml).toContain('click to: select');
    expect(originalYaml).toContain('tap to: select');
    expect(originalYaml).toContain('double-click: select');
    fs.writeFileSync(inputNeutralPath, `${originalYaml}\n# stale\n`, 'utf8');

    const afterDrift = checkValeSync(repoDir);
    expect(afterDrift.ok).toBe(false);
    expect(afterDrift.diffs).toEqual([
      '.vale/styles/Kinloom/InputNeutralUI.yml is out of sync with scripts/prose-rules.mjs.',
    ]);

    // Unexpected extra rule file is detected and removed on next sync
    fs.writeFileSync(inputNeutralPath, originalYaml, 'utf8');
    const extraPath = path.join(repoDir, '.vale/styles/Kinloom/OrphanRule.yml');
    fs.writeFileSync(extraPath, 'extends: existence\n', 'utf8');
    const afterExtra = checkValeSync(repoDir);
    expect(afterExtra.ok).toBe(false);
    expect(afterExtra.diffs).toEqual([
      '.vale/styles/Kinloom/OrphanRule.yml is not defined in scripts/prose-rules.mjs.',
    ]);

    syncValeStyles(repoDir);
    expect(fs.existsSync(extraPath)).toBe(false);
    expect(checkValeSync(repoDir).ok).toBe(true);
  });

  it('keeps repository .vale.ini (md + mdx) and .vale/styles/Kinloom/*.yml in sync via CLI --check', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const valeIni = fs.readFileSync(path.join(repoRoot, '.vale.ini'), 'utf8');
    expect(valeIni).toContain('[*.{md,mdx}]');
    expect(valeIni).toContain('BasedOnStyles = Kinloom');

    const scriptPath = path.resolve(import.meta.dirname, 'sync-vale.mjs');
    const cliCheck = spawnSync(process.execPath, [scriptPath, '--check'], { encoding: 'utf8' });
    expect(cliCheck.status).toBe(0);
    expect(cliCheck.stdout).toContain('PASS [vale-sync]');
  });

  it('flags bare static archive and static archives in UI copy', () => {
    const violations = lintUiSourceProse(
      `export const copy = {
        a: 'This static archive works offline.',
        b: 'Public static archives hide private feeds.',
      };`,
      'packages/ui/src/SampleCopy.ts'
    );
    const uiViolations = violations.filter((v) => v.rule === 'kinloom/ui-ubiquitous-language');
    expect(uiViolations.map((v) => v.match.toLowerCase())).toEqual(['static archive', 'static archives']);
  });

  it('flags standalone click, one-click, single click, and tap in UI copy while allowing double-tap and Markdown developer docs', () => {
    const uiSource = [
      'export const FEEDBACK = {',
      "  detail: 'Tap',",
      "  steps: ['Click', 'Copy with a single click.', 'Use one-click apply or restore in one click.'],",
      '};',
      'export function SampleControls({ onClick }: { onClick: () => void }) {',
      '  return (',
      '    <section className="click-target tap-zone">',
      '      <button type="button" onClick={onClick} aria-label="Click or drag to pan">',
      '        Tap any name token or double-tap to zoom.',
      '      </button>',
      '      {/* check-prose-disable-next-line */}',
      '      <span>Click allowed when explicitly disabled.</span>',
      '    </section>',
      '  );',
      '}',
    ].join('\n');

    const uiViolations = lintUiSourceProse(uiSource, 'packages/ui/src/SampleControls.tsx');
    expect(uiViolations.map((v) => ({ rule: v.rule, line: v.line, match: v.match.toLowerCase() }))).toEqual([
      { rule: 'kinloom/ui-input-neutral-ui', line: 2, match: 'tap' },
      { rule: 'kinloom/ui-input-neutral-ui', line: 3, match: 'click' },
      { rule: 'kinloom/ui-input-neutral-ui', line: 3, match: 'single click' },
      { rule: 'kinloom/ui-input-neutral-ui', line: 3, match: 'one-click' },
      { rule: 'kinloom/ui-input-neutral-ui', line: 3, match: 'one click' },
      { rule: 'kinloom/ui-input-neutral-ui', line: 8, match: 'click' },
      { rule: 'kinloom/ui-input-neutral-ui', line: 9, match: 'tap' },
    ]);

    // Existing Markdown developer docs may still reference standalone click/tap outside banned multi-word phrases
    const developerDoc = [
      '# Pointer Handling',
      'Handlers respond to a single click, one-click shortcut, or tap event, plus double-tap zoom.',
    ].join('\n');
    expect(lintMarkdownProse(developerDoc, 'docs/developers/pointer.md')).toEqual([]);
  });

  it('honors MDX {/* vale off */} and {/* check-prose-disable */} comment regions', () => {
    const mdx = [
      '# Sample guide',
      '',
      '{/* vale off */}',
      'Simply click on the primary source.',
      '{/* vale on */}',
      '',
      '{/* check-prose-disable */}',
      'You can easily tap on this button.',
      '{/* check-prose-enable */}',
      '',
      'Just click on the link outside the region.',
    ].join('\n');
    const violations = lintMarkdownProse(mdx, 'apps/docs/content/docs/exploring/sample.mdx');
    expect(violations.map((v) => v.line)).toEqual([11, 11]);
  });

  it('splits sentences without breaking on Est., U.S., decimals, or numbered labels', () => {
    expect(
      splitSentences(
        'Born Est. 1842 in the U.S. Census. Export GEDCOM 7.0 or v2.1.3 files. Use 1. First and 2. Second labels.'
      )
    ).toEqual([
      'Born Est 1842 in the US Census.',
      'Export GEDCOM num or version files.',
      'Use 1 First and 2 Second labels.',
    ]);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runStyleAudit, STYLE_AUDIT_HELP } from '../../cli/styleAuditCommand.js';
import type { CliDispatchContext } from '../../cli/types.js';
import { CliValidationError, EXIT_ERROR, EXIT_OK } from '../../errors.js';
import {
  buildStyleAuditSarif,
  checkMarkdownLinks,
  checkSyntheticEmailDomains,
  discoverStyleAuditFiles,
  extractHeadingSlugs,
  extractMarkdownLinks,
  extractYamlProseFields,
  formatStyleAuditHuman,
  initValeConfig,
  lintMarkdownProse,
  lintYamlBiographyProse,
  loadStyleAuditConfig,
  maskVerbatimQuotes,
  maskVerbatimQuotesInLines,
  runStyleAuditEngine,
  slugifyHeading,
} from './shared/styleAuditCore.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-style-audit-'));
  tempDirs.push(dir);
  return dir;
}

function writeFile(rootDir: string, relPath: string, content: string): string {
  const abs = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}

function createMockCtx(cwd: string): {
  ctx: CliDispatchContext;
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx: CliDispatchContext = {
    cwd,
    io: {
      stdout: (msg: string) => stdout.push(msg),
      stderr: (msg: string) => stderr.push(msg),
    },
  };
  return { ctx, stdout, stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('style-audit prose rules', () => {
  it('flags genealogy terminology, minimizing words, inclusive language, input-neutral UI, and anthropomorphism in Markdown', () => {
    const md = [
      '# Archive Guide',
      '',
      'Consult the primary source and secondary sources before editing.',
      'You can simply click on the button, tap on the menu, or type into the search box.',
      'For details, click here.',
      'Avoid whitelist, whitelisted, blacklist, blacklisting, sanity check, the elderly, senior citizens, master/slave, and wheelchair-bound.',
      'Kinloom thinks this record is valid, and the privacy filter decides what to hide.',
      'It is obviously quick and trivial to easily just finish.',
    ].join('\n');

    const findings = lintMarkdownProse(md, 'docs/guide.md', { profile: 'docs' });
    const rules = new Set(findings.map((f) => f.rule));

    expect(rules.has('kinloom/genealogy-terminology')).toBe(true);
    expect(rules.has('kinloom/minimizing-words')).toBe(true);
    expect(rules.has('kinloom/inclusive-language')).toBe(true);
    expect(rules.has('kinloom/input-neutral-ui')).toBe(true);
    expect(rules.has('kinloom/anthropomorphism')).toBe(true);

    const inclusiveMatches = findings
      .filter((f) => f.rule === 'kinloom/inclusive-language')
      .map((f) => f.match.toLowerCase());
    expect(inclusiveMatches).toEqual(
      expect.arrayContaining([
        'whitelist',
        'whitelisted',
        'blacklist',
        'blacklisting',
        'sanity check',
        'the elderly',
        'senior citizens',
        'master/slave',
        'wheelchair-bound',
      ])
    );
    expect(
      findings.filter((f) => f.rule === 'kinloom/inclusive-language').every((f) => f.severity === 'error')
    ).toBe(true);
  });

  it('flags archival dates and ubiquitous language in biography/all profiles but not docs profile', () => {
    const md = [
      'Born in 44 B.C. and died in 14 A.D., circa. 1840 or ca. 1850.',
      'Review the manuscript scan for living individuals using the phonetic guide, phonetic respelling, and Collateral Relative notes.',
    ].join('\n');

    const bioFindings = lintMarkdownProse(md, 'bio.md', { profile: 'biography' });
    expect(bioFindings.filter((f) => f.rule === 'kinloom/archival-dates').map((f) => f.match)).toEqual([
      'B.C.',
      'A.D.',
      'circa.',
      'ca.',
    ]);
    expect(bioFindings.filter((f) => f.rule === 'kinloom/ubiquitous-language').map((f) => f.match)).toEqual([
      'manuscript scan',
      'living individuals',
      'phonetic guide',
      'phonetic respelling',
      'Collateral Relative',
    ]);

    const docsFindings = lintMarkdownProse(md, 'bio.md', { profile: 'docs' });
    expect(docsFindings.filter((f) => f.rule === 'kinloom/archival-dates')).toHaveLength(0);
    expect(docsFindings.filter((f) => f.rule === 'kinloom/ubiquitous-language')).toHaveLength(0);

    const cleanBio = lintMarkdownProse(
      'Born in 44 BCE, died in 14 CE, c. 1840 or about 1850. Source media for living people.',
      'clean.md',
      { profile: 'biography' }
    );
    expect(cleanBio).toHaveLength(0);
  });

  it('flags empty table cells and generic headings in docs/all profiles', () => {
    const md = [
      '## Overview',
      '',
      '### Introduction',
      '',
      '## Known limitations',
      '',
      '| Name | Notes | Code |',
      '| :--- | :--- | :--- |',
      '| Jane |  | `a|b` |',
      '| John | Escaped \\| pipe | ``x|y`` |',
    ].join('\n');

    const findings = lintMarkdownProse(md, 'docs/table.md', { profile: 'docs' });
    const genericHeadings = findings.filter((f) => f.rule === 'kinloom/generic-heading');
    expect(genericHeadings).toHaveLength(3);
    expect(genericHeadings.map((f) => f.match)).toEqual([
      '## Overview',
      '### Introduction',
      '## Known limitations',
    ]);

    const emptyCells = findings.filter((f) => f.rule === 'kinloom/empty-table-cell');
    expect(emptyCells).toHaveLength(1);
    expect(emptyCells[0]?.line).toBe(9);
    expect(emptyCells[0]?.message).toContain('column 2');
  });

  it('ignores fenced code blocks, inline code spans, link destinations, bare URLs, and vale off/on regions', () => {
    const md = [
      '# Clean Guide',
      '',
      'Use `simply`, ``whitelist``, and [Start Guide](quick-start.md#overview) or [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)\\)x) or https://example.com/whitelist/simply.',
      'Unclosed `backtick and unclosed [link](broken are handled safely.',
      'Inline ```triple``` backticks on one line are not a fence open.',
      '',
      '```ts',
      '// simply click on whitelist primary source',
      'not-a-close',
      '```',
      '',
      '~~~markdown',
      '## Overview',
      'Kinloom thinks this is trivial.',
      '~~~',
      '',
      '<!-- vale off -->',
      'Simply click on the whitelist here.',
      '<!-- vale on -->',
      '',
      'Normal text after ignore region is clean.',
    ].join('\n');

    const findings = lintMarkdownProse(md, 'docs/clean.md', { profile: 'all' });
    expect(findings).toHaveLength(0);
  });
});

describe('YAML biography prose scanning', () => {
  it('extracts prose fields with field-path attribution and accurate line numbers', () => {
    const yaml = [
      'people:',
      '  - id: p1',
      '    slug: jane-doe',
      '    bio: |',
      '      Jane lived c. 1840.',
      '      According to a primary source, she was born circa. 1810.',
      '    notes: "Review the manuscript scan for the elderly relative."',
      '    url: https://example.com/whitelist',
    ].join('\n');

    const extracted = extractYamlProseFields(yaml);
    expect(extracted.errors).toHaveLength(0);
    expect(extracted.fields.map((f) => f.fieldPath)).toEqual(['people[0].bio', 'people[0].notes']);

    const findings = lintYamlBiographyProse(yaml, 'data/people.yaml', { profile: 'biography' });
    expect(findings.length).toBeGreaterThanOrEqual(4);

    const primarySource = findings.find((f) => f.rule === 'kinloom/genealogy-terminology');
    expect(primarySource?.fieldPath).toBe('people[0].bio');
    expect(primarySource?.line).toBe(6);

    const circa = findings.find((f) => f.rule === 'kinloom/archival-dates');
    expect(circa?.fieldPath).toBe('people[0].bio');
    expect(circa?.line).toBe(6);

    const manuscriptScan = findings.find((f) => f.rule === 'kinloom/ubiquitous-language');
    expect(manuscriptScan?.fieldPath).toBe('people[0].notes');
    expect(manuscriptScan?.line).toBe(7);

    const elderly = findings.find((f) => f.rule === 'kinloom/inclusive-language');
    expect(elderly?.fieldPath).toBe('people[0].notes');
    expect(elderly?.line).toBe(7);
  });

  it('ignores fenced code blocks inside YAML block scalars and reports parse errors gracefully', () => {
    const yamlWithCode = [
      'stories:',
      '  - id: s1',
      '    body: |',
      '      ```',
      '      whitelist circa. primary source',
      '      ```',
      '      Clean archival text.',
    ].join('\n');

    expect(lintYamlBiographyProse(yamlWithCode, 'data/stories.yaml', { profile: 'biography' })).toHaveLength(
      0
    );

    const badYaml = 'people:\n  - bio: [unclosed\n';
    const errFindings = lintYamlBiographyProse(badYaml, 'data/bad.yaml');
    expect(errFindings).toHaveLength(1);
    expect(errFindings[0]?.rule).toBe('kinloom/yaml-parse-error');
    expect(errFindings[0]?.severity).toBe('error');
  });
});

describe('file discovery, links, anchors, and email checks', () => {
  it('auto-discovers active docs excluding ux-audit-wave-*.md and YAML biography files by profile', () => {
    const root = createTempDir();
    writeFile(root, 'README.md', '# Repo\n');
    writeFile(root, 'AGENTS.md', '# Agents\n');
    writeFile(root, 'docs/guide/getting-started.md', '# Getting Started\n');
    writeFile(root, 'docs/ux-audit-wave-12.md', '# Wave 12\n');
    writeFile(root, 'data/people.yaml', 'people: []\n');
    writeFile(root, 'data/narratives.yaml', 'narratives: []\n');
    writeFile(root, 'node_modules/pkg/README.md', '# Ignored\n');

    const docsFiles = discoverStyleAuditFiles(root, { profile: 'docs' });
    expect(docsFiles).toEqual(['README.md', 'AGENTS.md', 'docs/guide/getting-started.md']);

    const bioFiles = discoverStyleAuditFiles(root, { profile: 'biography' });
    expect(bioFiles).toEqual(['data/people.yaml', 'data/narratives.yaml']);

    const allFiles = discoverStyleAuditFiles(root, { profile: 'all' });
    expect(allFiles).toEqual([
      'README.md',
      'AGENTS.md',
      'docs/guide/getting-started.md',
      'data/people.yaml',
      'data/narratives.yaml',
    ]);

    const dirExplicit = discoverStyleAuditFiles(root, { profile: 'all', paths: ['docs', 'data'] });
    expect(dirExplicit).toEqual([
      'docs/guide/getting-started.md',
      'docs/ux-audit-wave-12.md',
      'data/narratives.yaml',
      'data/people.yaml',
    ]);

    const externalFile = writeFile(createTempDir(), 'outside.md', '# Outside\n');
    const outsideExplicit = discoverStyleAuditFiles(root, { profile: 'all', paths: [externalFile] });
    expect(outsideExplicit).toEqual([externalFile.replaceAll(path.sep, '/')]);
  });

  it('verifies relative Markdown links, GitHub-compatible heading anchors, and synthetic email domains', () => {
    const root = createTempDir();
    writeFile(root, 'README.md', '# Top Readme\n');
    writeFile(
      root,
      'docs/target.md',
      [
        '# Archive <span>Setup</span> & `CLI`',
        '',
        '## Details',
        '',
        '## Details',
        '',
        '## !!!',
        '',
        '```md',
        '## Ignored Heading',
        '```',
      ].join('\n')
    );
    writeFile(
      root,
      'docs/index.md',
      [
        '# Index',
        '',
        'Valid link: [Target](./target.md#archive-setup--cli "title")',
        'Same-file anchor: [Self](#index)',
        'Root-relative link: [Root](/README.md)',
        'Duplicate heading link: [Second](./target.md#details-1)',
        'External ignored: [Web](https://example.com) and [Proto](//cdn.example.com/a.js) and [Mail](mailto:user@example.com)',
        'Balanced parens: [Parens](https://en.wikipedia.org/wiki/A_(b)\\)c)',
        'Empty and malformed: [Empty]() and [Unclosed](./target.md and [Bare] text',
        'Broken file: [Missing](./nope.md)',
        'Broken anchor: [Bad Anchor](./target.md#missing-section)',
        'Invalid percent encoding: [Pct](./%E0%A4%A.md)',
        '',
        '```md',
        '[Ignored in code](./does-not-exist.md)',
        '```',
        '',
        '[ref-ok]: <./target.md#details>',
        '[ref-bad]: ./also-missing.md',
        '',
        'Allowed email: maintainer@example.com and bot@users.noreply.github.com and ops@archive.example',
        'Disallowed email: real.person@realdomain.net',
      ].join('\n')
    );

    expect(slugifyHeading('Archive <span>Setup</span> & `CLI`')).toBe('archive-setup--cli');
    expect(slugifyHeading('Unclosed <tag heading')).toBe('unclosed-tag-heading');
    expect(extractHeadingSlugs(fs.readFileSync(path.join(root, 'docs/target.md'), 'utf8'))).toEqual(
      new Set(['archive-setup--cli', 'details', 'details-1'])
    );
    expect(
      extractMarkdownLinks(fs.readFileSync(path.join(root, 'docs/index.md'), 'utf8')).length
    ).toBeGreaterThan(5);

    const linkFindings = checkMarkdownLinks(root, [
      'docs/index.md',
      'docs/target.md',
      'data/people.yaml',
      'docs/nonexistent.md',
    ]);
    expect(linkFindings.map((f) => f.rule)).toEqual([
      'kinloom/broken-relative-link',
      'kinloom/broken-heading-anchor',
      'kinloom/broken-relative-link',
      'kinloom/broken-relative-link',
    ]);

    const disabledLinks = checkMarkdownLinks(
      root,
      ['docs/index.md'],
      new Set(['kinloom/broken-relative-link', 'kinloom/broken-heading-anchor'])
    );
    expect(disabledLinks).toHaveLength(0);

    const emailFindings = checkSyntheticEmailDomains(root, [
      'docs/index.md',
      'data/people.yaml',
      'docs/nonexistent.md',
    ]);
    expect(emailFindings).toHaveLength(1);
    expect(emailFindings[0]?.rule).toBe('kinloom/non-synthetic-email-domain');
    expect(emailFindings[0]?.match).toBe('real.person@realdomain.net');

    expect(
      checkSyntheticEmailDomains(root, ['docs/index.md'], new Set(['kinloom/non-synthetic-email-domain']))
    ).toHaveLength(0);
  });
});

describe('custom config, SARIF 2.1.0, human formatting, and init-vale', () => {
  it('loads .kinloom/style-audit.json for disabledRules, acceptTerms, forbidTerms, and profile', () => {
    const root = createTempDir();
    writeFile(
      root,
      '.kinloom/style-audit.json',
      JSON.stringify({
        profile: 'docs',
        disabledRules: ['kinloom/minimizing-words'],
        acceptTerms: ['primary source', 'allowed-custom', '## overview'],
        forbidTerms: [
          {
            term: 'legacy-term',
            message: "Replace 'legacy-term' with 'modern-term'.",
            severity: 'error',
          },
          {
            term: 'allowed-custom',
            message: 'Suppressed by acceptTerms.',
          },
          {
            term: 'C++',
            message: 'Prefer Rust or TypeScript.',
          },
        ],
      })
    );
    writeFile(
      root,
      'README.md',
      '## Overview\n\nYou can simply cite a primary source, use allowed-custom, avoid legacy-term, and skip C++.\n'
    );

    const result = runStyleAuditEngine({ rootDir: root });
    expect(result.profile).toBe('docs');
    expect(result.configPath).toBe(path.join(root, '.kinloom', 'style-audit.json'));
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((f) => ({ rule: f.rule, severity: f.severity, match: f.match }))).toEqual([
      { rule: 'kinloom/custom-forbid-term', severity: 'error', match: 'legacy-term' },
      { rule: 'kinloom/custom-forbid-term', severity: 'warning', match: 'C++' },
    ]);

    const inlineCfgResult = runStyleAuditEngine({
      rootDir: root,
      config: {
        disabledRules: [
          'kinloom/generic-heading',
          'kinloom/minimizing-words',
          'kinloom/genealogy-terminology',
        ],
      },
    });
    expect(inlineCfgResult.ok).toBe(true);
  });

  it('rejects missing explicit config, invalid JSON, non-object JSON, and invalid profile in config', () => {
    const root = createTempDir();
    expect(() => loadStyleAuditConfig(root, 'missing.json')).toThrow(/not found/);

    writeFile(root, 'bad.json', '{not json');
    expect(() => loadStyleAuditConfig(root, 'bad.json')).toThrow(/Invalid JSON/);

    writeFile(root, 'array.json', '[]');
    expect(() => loadStyleAuditConfig(root, 'array.json')).toThrow(/must be a JSON object/);

    writeFile(root, 'bad-profile.json', JSON.stringify({ profile: 'unknown' }));
    expect(() => loadStyleAuditConfig(root, 'bad-profile.json')).toThrow(/Invalid profile/);
  });

  it('emits valid OASIS SARIF 2.1.0 and grouped human output', () => {
    const root = createTempDir();
    writeFile(root, 'data/people.yaml', 'people:\n  - bio: "Use whitelist and circa. 1850."\n');

    const result = runStyleAuditEngine({ rootDir: root, profile: 'biography' });
    expect(result.ok).toBe(false);
    expect(result.counts).toEqual({ error: 1, warning: 1, total: 2 });

    const sarif = buildStyleAuditSarif(result);
    expect(sarif.$schema).toBe('https://json.schemastore.org/sarif-2.1.0.json');
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs).toHaveLength(1);
    expect(sarif.runs[0].tool.driver.name).toBe('kinloom/style-audit');
    expect(sarif.runs[0].tool.driver.rules).toHaveLength(2);
    expect(sarif.runs[0].results).toHaveLength(2);
    expect(sarif.runs[0].results[0]?.locations[0].logicalLocations?.[0].fullyQualifiedName).toBe(
      'people[0].bio'
    );
    expect(sarif.runs[0].results[0]?.partialFingerprints.primaryLocationLineHash).toHaveLength(32);

    const humanFail = formatStyleAuditHuman(result, false);
    expect(humanFail).toContain('Style audit FAILED');
    expect(humanFail).toContain('data/people.yaml (2):');
    expect(humanFail).toContain('(people[0].bio)');

    const humanReport = formatStyleAuditHuman(result, true);
    expect(humanReport).toContain('Style audit REPORT');

    const cleanResult = runStyleAuditEngine({ rootDir: createTempDir() });
    expect(formatStyleAuditHuman(cleanResult)).toContain('Style audit PASSED');
  });

  it('scaffolds Vale config files with initValeConfig and respects force flag', () => {
    const outDir = createTempDir();
    const first = initValeConfig(outDir);
    expect(first.ok).toBe(true);
    expect(first.written).toHaveLength(8);
    expect(first.skipped).toHaveLength(0);
    expect(fs.existsSync(path.join(outDir, '.vale.ini'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, '.vale/styles/Kinloom/GenealogyTerminology.yml'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, '.vale/styles/config/vocabularies/Kinloom/accept.txt'))).toBe(
      true
    );
    expect(fs.existsSync(path.join(outDir, '.vale/styles/config/vocabularies/Kinloom/reject.txt'))).toBe(
      true
    );

    const second = initValeConfig(outDir, { force: false });
    expect(second.written).toHaveLength(0);
    expect(second.skipped).toHaveLength(8);

    const third = initValeConfig(outDir, { force: true });
    expect(third.written).toHaveLength(8);
    expect(third.skipped).toHaveLength(0);
  });
});

describe('CLI runStyleAudit command', () => {
  it('renders help text for --help, trailing --help, and init-vale --help', async () => {
    const cwd = createTempDir();
    const first = createMockCtx(cwd);
    expect(await runStyleAudit(['--help'], first.ctx)).toBe(EXIT_OK);
    expect(first.stdout.join('\n')).toBe(STYLE_AUDIT_HELP);

    const trailing = createMockCtx(cwd);
    expect(await runStyleAudit(['--profile', 'docs', '-h'], trailing.ctx)).toBe(EXIT_OK);
    expect(trailing.stdout.join('\n')).toBe(STYLE_AUDIT_HELP);

    const second = createMockCtx(cwd);
    expect(await runStyleAudit(['init-vale', '-h'], second.ctx)).toBe(EXIT_OK);
    expect(second.stdout.join('\n')).toBe(STYLE_AUDIT_HELP);
  });

  it('supports default scan, --repo, --config, --json, --sarif, --report-only, --check-links, --check-emails, and --paths', async () => {
    const cwd = createTempDir();
    writeFile(
      cwd,
      'docs/sample.md',
      ['# Sample Guide', '', 'Simply check [Missing](./missing.md) or contact ops@realdomain.net.'].join('\n')
    );

    const failRun = createMockCtx(cwd);
    const failCode = await runStyleAudit(
      ['docs/sample.md', '--profile', 'docs', '--check-links', '--check-emails', '--json'],
      failRun.ctx
    );
    expect(failCode).toBe(EXIT_ERROR);
    const parsedJson = JSON.parse(failRun.stdout.join('\n')) as {
      ok: boolean;
      counts: { total: number };
      findings: Array<{ rule: string }>;
    };
    expect(parsedJson.ok).toBe(false);
    expect(parsedJson.findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining([
        'kinloom/minimizing-words',
        'kinloom/broken-relative-link',
        'kinloom/non-synthetic-email-domain',
      ])
    );

    const reportOnlyRun = createMockCtx(cwd);
    const reportCode = await runStyleAudit(
      ['--paths', 'docs/sample.md', '--repo', cwd, '--sarif', '--report-only'],
      reportOnlyRun.ctx
    );
    expect(reportCode).toBe(EXIT_OK);
    const parsedSarif = JSON.parse(reportOnlyRun.stdout.join('\n')) as { version: string; runs: unknown[] };
    expect(parsedSarif.version).toBe('2.1.0');
    expect(parsedSarif.runs).toHaveLength(1);
  });

  it('runs init-vale subcommand in human, skip, force, and JSON modes', async () => {
    const cwd = createTempDir();
    const outSub = path.join(cwd, 'vale-out');

    const first = createMockCtx(cwd);
    expect(await runStyleAudit(['init-vale', '--out', outSub], first.ctx)).toBe(EXIT_OK);
    expect(first.stdout.join('\n')).toContain('Vale configuration initialized');

    const skippedHuman = createMockCtx(cwd);
    expect(await runStyleAudit(['init-vale', '--out', outSub], skippedHuman.ctx)).toBe(EXIT_OK);
    expect(skippedHuman.stdout.join('\n')).toContain('Skipped (8');

    const second = createMockCtx(cwd);
    expect(await runStyleAudit(['init-vale', '--out', outSub, '--json'], second.ctx)).toBe(EXIT_OK);
    const parsed = JSON.parse(second.stdout.join('\n')) as { skipped: string[]; written: string[] };
    expect(parsed.written).toHaveLength(0);
    expect(parsed.skipped).toHaveLength(8);

    const defaultOut = createMockCtx(cwd);
    expect(await runStyleAudit(['init-vale', '--force'], defaultOut.ctx)).toBe(EXIT_OK);
    expect(fs.existsSync(path.join(cwd, '.vale.ini'))).toBe(true);
  });

  it('throws CliValidationError on invalid profile, conflicting --json/--sarif, or missing config', async () => {
    const cwd = createTempDir();

    await expect(runStyleAudit(['--profile', 'invalid'], createMockCtx(cwd).ctx)).rejects.toThrow(
      CliValidationError
    );
    await expect(runStyleAudit(['--json', '--sarif'], createMockCtx(cwd).ctx)).rejects.toThrow(
      CliValidationError
    );
    await expect(runStyleAudit(['--config', 'nonexistent.json'], createMockCtx(cwd).ctx)).rejects.toThrow(
      CliValidationError
    );
  });

  it('reports missing explicit file path with non-zero exit code', async () => {
    const cwd = createTempDir();
    const run = createMockCtx(cwd);
    const code = await runStyleAudit(['does-not-exist.md'], run.ctx);
    expect(code).toBe(EXIT_ERROR);
    expect(run.stdout.join('\n')).toContain('kinloom/missing-file');
  });
});

describe('quote-aware style-audit', () => {
  it('masks verbatim quotes while preserving exact line lengths and column offsets', () => {
    const lines = [
      "The gravestone reads 'Died Nov. 6 A.D. / 1831.' beside A.D. 1840.",
      '> Died Nov. 6 A.D. 1831.',
      "John's diary notes A.D. 1831.",
      'See `quote"` and A.D. 1831 and `end"`.',
    ];
    const masked = maskVerbatimQuotesInLines(lines);
    expect(masked).toHaveLength(lines.length);
    for (let i = 0; i < lines.length; i += 1) {
      expect(masked[i]?.length).toBe(lines[i]?.length);
    }
    expect(masked[0]).toBe('The gravestone reads                            beside A.D. 1840.');
    expect(masked[1]).toBe(' '.repeat(lines[1]?.length ?? 0));
    expect(masked[2]).toBe("John's diary notes A.D. 1831.");
    expect(masked[3]).toBe('See `quote"` and A.D. 1831 and `end"`.');

    expect(maskVerbatimQuotes('She wrote "A.D. 1831" clearly.')).toBe('She wrote             clearly.');
  });

  it('skips gravestone inscription in straight single quotes by default and flags it with includeQuotes', () => {
    const root = createTempDir();
    writeFile(
      root,
      'data/people.yaml',
      [
        'people:',
        '  - id: p-sidney',
        '    name: Sidney Jones',
        '    bio: |',
        "      The stone reads 'Died Nov. 6 A.D. / 1831.' in the churchyard.",
      ].join('\n')
    );

    const defaultResult = runStyleAuditEngine({ rootDir: root, profile: 'biography' });
    expect(defaultResult.ok).toBe(true);
    expect(defaultResult.findings).toHaveLength(0);

    const includeQuotesResult = runStyleAuditEngine({
      rootDir: root,
      profile: 'biography',
      includeQuotes: true,
    });
    expect(includeQuotesResult.ok).toBe(false);
    expect(includeQuotesResult.findings).toEqual([
      expect.objectContaining({
        rule: 'kinloom/archival-dates',
        severity: 'warning',
        file: 'data/people.yaml',
        fieldPath: 'people[0].bio',
        line: 5,
        column: 30,
        match: 'A.D.',
      }),
    ]);
  });

  it('does not confuse English contractions and possessives with single-quoted spans', () => {
    const md = [
      "John's diary mentions A.D. 1831 and father's ca. 1820 record.",
      "We don't alter parents' entries from 44 B.C. or we're wrong at 5 o'clock.",
    ].join('\n');

    const findings = lintMarkdownProse(md, 'docs/notes.md', { profile: 'biography' });
    expect(
      findings.map((f) => ({
        rule: f.rule,
        line: f.line,
        column: f.column,
        match: f.match,
      }))
    ).toEqual([
      { rule: 'kinloom/archival-dates', line: 1, column: 23, match: 'A.D.' },
      { rule: 'kinloom/archival-dates', line: 1, column: 46, match: 'ca.' },
      { rule: 'kinloom/archival-dates', line: 2, column: 41, match: 'B.C.' },
    ]);
  });

  it('skips archival-dates, inclusive-language, genealogy-terminology, and ubiquitous-language across double, curly, and blockquote spans by default and flags them with includeQuotes', () => {
    const md = [
      '# Archival Transcriptions',
      '',
      'Letter quote: "The primary source lists the elderly resident in A.D. 1831 with a manuscript scan."',
      'Curly double: “The secondary source names living individuals ca. 1820 on the blacklist.”',
      'Curly single: ‘John’s primary source mentions circa. 1810, the elderly, and a collateral relative.’',
      '',
      '> Died Nov. 6 A.D. 1831. Primary source for the elderly and living individuals.',
    ].join('\n');

    const defaultFindings = lintMarkdownProse(md, 'docs/transcripts.md', { profile: 'all' });
    expect(defaultFindings).toHaveLength(0);

    const includedFindings = lintMarkdownProse(md, 'docs/transcripts.md', {
      profile: 'all',
      includeQuotes: true,
    });
    const rules = new Set(includedFindings.map((f) => f.rule));
    expect(rules).toEqual(
      new Set([
        'kinloom/genealogy-terminology',
        'kinloom/inclusive-language',
        'kinloom/archival-dates',
        'kinloom/ubiquitous-language',
      ])
    );

    const line3 = includedFindings.filter((f) => f.line === 3).map((f) => ({ rule: f.rule, match: f.match }));
    expect(line3).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/genealogy-terminology', match: 'primary source' },
        { rule: 'kinloom/inclusive-language', match: 'the elderly' },
        { rule: 'kinloom/archival-dates', match: 'A.D.' },
        { rule: 'kinloom/ubiquitous-language', match: 'manuscript scan' },
      ])
    );

    const line5 = includedFindings.filter((f) => f.line === 5).map((f) => ({ rule: f.rule, match: f.match }));
    expect(line5).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/genealogy-terminology', match: 'primary source' },
        { rule: 'kinloom/archival-dates', match: 'circa.' },
        { rule: 'kinloom/inclusive-language', match: 'the elderly' },
        { rule: 'kinloom/ubiquitous-language', match: 'collateral relative' },
      ])
    );

    const line7 = includedFindings.filter((f) => f.line === 7).map((f) => ({ rule: f.rule, match: f.match }));
    expect(line7).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/archival-dates', match: 'A.D.' },
        { rule: 'kinloom/genealogy-terminology', match: 'Primary source' },
        { rule: 'kinloom/inclusive-language', match: 'the elderly' },
        { rule: 'kinloom/ubiquitous-language', match: 'living individuals' },
      ])
    );
  });

  it('continues enforcing non-quote-exempt rules inside quotes and blockquotes by default', () => {
    const md = [
      'A note says "simply click on the button because Kinloom thinks it is legacy-term."',
      '> Easily tap on the legacy-term link.',
    ].join('\n');

    const findings = lintMarkdownProse(md, 'docs/ui.md', {
      profile: 'all',
      config: {
        forbidTerms: [{ term: 'legacy-term', message: 'Avoid legacy-term.', severity: 'warning' }],
      },
    });
    expect(findings.map((f) => ({ rule: f.rule, line: f.line, match: f.match }))).toEqual(
      expect.arrayContaining([
        { rule: 'kinloom/minimizing-words', line: 1, match: 'simply' },
        { rule: 'kinloom/input-neutral-ui', line: 1, match: 'click on' },
        { rule: 'kinloom/anthropomorphism', line: 1, match: 'Kinloom thinks' },
        { rule: 'kinloom/custom-forbid-term', line: 1, match: 'legacy-term' },
        { rule: 'kinloom/minimizing-words', line: 2, match: 'Easily' },
        { rule: 'kinloom/input-neutral-ui', line: 2, match: 'tap on' },
        { rule: 'kinloom/custom-forbid-term', line: 2, match: 'legacy-term' },
      ])
    );
  });

  it('handles multi-line quoted inscriptions in YAML body_md block scalars and Markdown paragraphs', () => {
    const yaml = [
      'narratives:',
      '  - id: n-zhang',
      '    title: Zhang Wei Marker',
      '    body_md: |',
      '      The marker reads:',
      "      'Died Nov. 6 A.D.",
      "      1831.'",
      '      His cousin died A.D. 1842.',
    ].join('\n');

    const defaultYaml = lintYamlBiographyProse(yaml, 'data/narratives.yaml', { profile: 'biography' });
    expect(defaultYaml).toEqual([
      expect.objectContaining({
        rule: 'kinloom/archival-dates',
        fieldPath: 'narratives[0].body_md',
        line: 8,
        column: 17,
        match: 'A.D.',
      }),
    ]);

    const includedYaml = lintYamlBiographyProse(yaml, 'data/narratives.yaml', {
      profile: 'biography',
      includeQuotes: true,
    });
    expect(includedYaml.map((f) => ({ line: f.line, column: f.column, match: f.match }))).toEqual([
      { line: 6, column: 14, match: 'A.D.' },
      { line: 8, column: 17, match: 'A.D.' },
    ]);

    const md = [
      "The plaque for Abraham Lincoln reads 'Died Nov. 6 A.D.",
      "1831.' and notes ca. 1840 after the quote.",
    ].join('\n');

    const defaultMd = lintMarkdownProse(md, 'docs/plaque.md', { profile: 'biography' });
    expect(defaultMd).toEqual([
      expect.objectContaining({
        rule: 'kinloom/archival-dates',
        line: 2,
        column: 18,
        match: 'ca.',
      }),
    ]);

    const includedMd = lintMarkdownProse(md, 'docs/plaque.md', {
      profile: 'biography',
      includeQuotes: true,
    });
    expect(includedMd.map((f) => ({ line: f.line, column: f.column, match: f.match }))).toEqual([
      { line: 1, column: 51, match: 'A.D.' },
      { line: 2, column: 18, match: 'ca.' },
    ]);
  });

  it('does not silence subsequent prose on unclosed quotes, stray apostrophes, or quotes inside code/links', () => {
    const md = [
      "In the '90s, Zhang Wei recorded A.D. 1831 in a notebook.",
      '',
      'A stray "unclosed quote before ca. 1820.',
      '',
      'Later paragraph after blank line still flags A.D. 1845 and "another unclosed.',
      '',
      'Inline code `a"` and [link](https://archive.example/q="1") do not hide A.D. 1860 before `b"`.',
    ].join('\n');

    const findings = lintMarkdownProse(md, 'docs/unclosed.md', { profile: 'biography' });
    expect(
      findings
        .filter((f) => f.rule === 'kinloom/archival-dates')
        .map((f) => ({ line: f.line, column: f.column, match: f.match }))
    ).toEqual([
      { line: 1, column: 33, match: 'A.D.' },
      { line: 3, column: 32, match: 'ca.' },
      { line: 5, column: 46, match: 'A.D.' },
      { line: 7, column: 72, match: 'A.D.' },
    ]);
  });

  it('supports --include-quotes CLI flag end-to-end and includeQuotes in .kinloom/style-audit.json', async () => {
    const cwd = createTempDir();
    writeFile(
      cwd,
      'data/people.yaml',
      [
        'people:',
        '  - id: p-alex',
        '    name: Alex Garcia',
        '    bio: |',
        "      Gravestone inscription: 'Died Nov. 6 A.D. / 1831.'",
      ].join('\n')
    );

    const defaultRun = createMockCtx(cwd);
    const defaultCode = await runStyleAudit(
      ['data/people.yaml', '--profile', 'biography', '--json'],
      defaultRun.ctx
    );
    expect(defaultCode).toBe(EXIT_OK);
    const defaultJson = JSON.parse(defaultRun.stdout.join('\n')) as {
      ok: boolean;
      findings: unknown[];
    };
    expect(defaultJson.ok).toBe(true);
    expect(defaultJson.findings).toHaveLength(0);

    const includeRun = createMockCtx(cwd);
    const includeCode = await runStyleAudit(
      ['data/people.yaml', '--profile', 'biography', '--include-quotes', '--json'],
      includeRun.ctx
    );
    expect(includeCode).toBe(EXIT_ERROR);
    const includeJson = JSON.parse(includeRun.stdout.join('\n')) as {
      ok: boolean;
      findings: Array<{ rule: string; line: number; column?: number; match: string; fieldPath?: string }>;
    };
    expect(includeJson.ok).toBe(false);
    expect(includeJson.findings).toEqual([
      expect.objectContaining({
        rule: 'kinloom/archival-dates',
        line: 5,
        column: 38,
        match: 'A.D.',
        fieldPath: 'people[0].bio',
      }),
    ]);

    writeFile(cwd, '.kinloom/style-audit.json', JSON.stringify({ includeQuotes: true }));
    const configRun = createMockCtx(cwd);
    const configCode = await runStyleAudit(
      ['data/people.yaml', '--profile', 'biography', '--json'],
      configRun.ctx
    );
    expect(configCode).toBe(EXIT_ERROR);
    const configJson = JSON.parse(configRun.stdout.join('\n')) as {
      ok: boolean;
      findings: Array<{ rule: string; match: string }>;
    };
    expect(configJson.ok).toBe(false);
    expect(configJson.findings).toHaveLength(1);
    expect(configJson.findings[0]?.rule).toBe('kinloom/archival-dates');

    const loaded = loadStyleAuditConfig(cwd);
    expect(loaded.config.includeQuotes).toBe(true);
    expect(STYLE_AUDIT_HELP).toContain('--include-quotes');
  });

  it('covers quote masking, config edge cases, directory skipping, absolute paths, and SARIF deduplication', () => {
    // Surrogate pairs, nested curly quotes, invalid opens/closes, and fenced code blocks in maskVerbatimQuotesInLines
    const quoteLines = [
      "'A.D. 1831' starts at index 0.",
      '🌲"A.D. 1831"🌲 and foo"A.D. 1832"bar and \'bad \' A.D. 1833 and ‘bad ’ A.D. 1834.',
      '“Outer “nested A.D. 1835” end” and ‘outer ‘nested A.D. 1836’ end’.',
      '```md',
      '``',
      '"A.D. 1837" inside fence stays intact.',
      '```',
      'After fence: A.D. 1838.',
    ];
    const masked = maskVerbatimQuotesInLines(quoteLines);
    expect(masked[0]).toBe('            starts at index 0.');
    expect(masked[1]).not.toContain('A.D. 1831');
    expect(masked[1]).toContain('A.D. 1832');
    expect(masked[1]).toContain('A.D. 1833');
    expect(masked[1]).toContain('A.D. 1834');
    expect(masked[2]).not.toContain('A.D. 1835');
    expect(masked[2]).not.toContain('A.D. 1836');
    expect(masked[5]).toBe('"A.D. 1837" inside fence stays intact.');
    expect(masked[7]).toBe('After fence: A.D. 1838.');

    // Mismatched inline code ticks in Markdown table and unclosed angle-bracket ref links
    const tableAndLinks = [
      '| Col 1 | Col 2 |',
      '| --- | --- |',
      '| `open ``mid` | ok |',
      '[unclosed]: <./target.md',
      '[empty]: ',
    ].join('\n');
    expect(lintMarkdownProse(tableAndLinks, 'docs/table-edge.md', { profile: 'docs' })).toEqual([]);
    expect(extractMarkdownLinks(tableAndLinks)).toEqual([{ line: 4, target: '<./target.md' }]);

    // Malformed forbidTerms entries, skipped dirs inside explicit dir, .yml files, duplicate paths, and absolute link/email checks
    const root = createTempDir();
    writeFile(
      root,
      '.kinloom/style-audit.json',
      JSON.stringify({
        forbidTerms: [
          null,
          'not-an-object',
          { term: '   ', message: 'blank term ignored' },
          { term: 'old-word', message: 'Avoid old-word.' },
        ],
      })
    );
    const mdAbs = writeFile(
      root,
      'docs/abs.md',
      '# Guide\n\nSee [Target](./dest.md?v=1#heading) and avoid old-word and ops@realdomain.net.\n'
    );
    writeFile(root, 'docs/dest.md', '# Heading\n');
    writeFile(root, 'docs/node_modules/ignored.md', 'Simply ignore.\n');
    writeFile(root, 'data/extra.yml', 'people:\n  - bio: "Use ca. 1850."\n');

    const discovered = discoverStyleAuditFiles(root, {
      profile: 'all',
      paths: ['docs', 'docs/abs.md', 'data', '.'],
    });
    expect(discovered).toContain('docs/abs.md');
    expect(discovered).toContain('data/extra.yml');
    expect(discovered.some((p) => p.includes('node_modules'))).toBe(false);

    expect(checkMarkdownLinks(root, [mdAbs])).toEqual([]);
    expect(checkSyntheticEmailDomains(root, [mdAbs])).toHaveLength(1);

    const engineRes = runStyleAuditEngine({
      rootDir: root,
      paths: [mdAbs],
      checkLinks: true,
      checkEmails: true,
    });
    expect(engineRes.findings.some((f) => f.rule === 'kinloom/custom-forbid-term')).toBe(true);

    // SARIF with duplicate rules, unknown rule description fallback, and missing column
    const sarif = buildStyleAuditSarif({
      ok: false,
      profile: 'all',
      checkedFiles: ['docs/abs.md'],
      counts: { error: 0, warning: 2, total: 2 },
      findings: [
        {
          rule: 'custom/unknown-rule',
          severity: 'warning',
          file: 'docs/abs.md',
          line: 3,
          match: 'x',
          message: 'First hit without column.',
        },
        {
          rule: 'custom/unknown-rule',
          severity: 'warning',
          file: 'docs/abs.md',
          line: 4,
          column: 2,
          match: 'y',
          message: 'Second hit with same rule.',
        },
      ],
    });
    expect(sarif.runs[0].tool.driver.rules).toHaveLength(1);
    expect(sarif.runs[0].tool.driver.rules[0]?.shortDescription.text).toBe('custom/unknown-rule');
    expect(sarif.runs[0].results[0]?.locations[0].physicalLocation.region.startColumn).toBeUndefined();
  });
});

describe('biography meta-researcher-chatter lint rules', () => {
  it('flags the synthetic motivating sentence and every archival filing, bare-ID, and researcher-meta pattern in biography profile', () => {
    const yaml = [
      'people:',
      '  - id: per_alden_mercer',
      '    full_name: Alden Mercer',
      '    summary: >',
      '      Six newly uncovered National Archives Record Group 24 Navy muster rolls replace earlier guesswork with Alden’s exact wartime service trail.',
      '    extensions:',
      '      biography: |',
      '        Cataloged under RG 24, RG24, NAID 1234567, NAID: 7654321, and ark:/61903/1:1:ABCD-123.',
      '        Pulled from NARA AAD, NARA Catalog, NARA St. Louis, and an NPRC file request or NPRC request.',
      '        Listed in ED 42-15, Enumeration District 42, Sheet 4B, Dwelling 12, Sample Line 19, and a non-sample line.',
      '        Filed on Form P87 covering Item 32a, Items 33b, and OCR-misindexed transcripts.',
      '        Raw leaked IDs: src_1950_census, per_alden_mercer, evt_service_1943, and med_muster_scan.',
      '        Newly rescued census files, newly uncovered Navy muster rolls, and newly discovered rolls replaced prior guesswork.',
      '        Documented a negative search, negative searches, an honest negative, and a positive-control audit.',
      '        Rejected an unverified compiled online tree and an unsourced Ancestry tree.',
      '        Followed the Genealogical Proof Standard with GPS Analysis, GPS Proof, and GPS Summary.',
      '        Added Open Research Gaps, Source Conflicts Resolved, Candidate Exclusions, homonym disambiguation, and the VA Nationwide Gravesite Locator.',
    ].join('\n');

    const findings = lintYamlBiographyProse(yaml, 'data/people.yaml', { profile: 'biography' });

    const filingMatches = findings
      .filter((f) => f.rule === 'kinloom/archival-filing-chatter')
      .map((f) => f.match);
    expect(filingMatches).toEqual([
      'Record Group 24',
      'NAID 1234567',
      'NAID: 7654321',
      'ark:/61903/1:1:ABCD-123',
      'RG 24',
      'RG24',
      'NARA AAD',
      'NARA Catalog',
      'NARA St. Louis',
      'NPRC file request',
      'NPRC request',
      'ED 42-15',
      'Enumeration District 42',
      'Sheet 4B',
      'Dwelling 12',
      'Sample Line 19',
      'non-sample line',
      'Form P87',
      'Item 32a',
      'Items 33b',
      'OCR-misindexed',
    ]);

    const leakedIdMatches = findings
      .filter((f) => f.rule === 'kinloom/leaked-internal-id')
      .map((f) => f.match);
    expect(leakedIdMatches).toEqual([
      'src_1950_census',
      'per_alden_mercer',
      'evt_service_1943',
      'med_muster_scan',
    ]);

    const metaMatches = findings
      .filter((f) => f.rule === 'kinloom/researcher-meta-chatter')
      .map((f) => f.match);
    expect(metaMatches).toEqual([
      'newly uncovered National Archives Record',
      'replace earlier guesswork',
      'Newly rescued census',
      'newly uncovered Navy muster rolls',
      'newly discovered rolls',
      'replaced prior guesswork',
      'negative search',
      'negative searches',
      'honest negative',
      'positive-control audit',
      'unverified compiled online tree',
      'unsourced Ancestry tree',
      'Genealogical Proof Standard',
      'GPS Analysis',
      'GPS Proof',
      'GPS Summary',
      'Open Research Gaps',
      'Source Conflicts Resolved',
      'Candidate Exclusions',
      'homonym disambiguation',
      'VA Nationwide Gravesite Locator',
    ]);

    expect(findings.every((f) => f.severity === 'warning')).toBe(true);

    // Non-biography profiles ('docs' and 'all') do not fire biography meta-chatter rules
    expect(lintYamlBiographyProse(yaml, 'data/people.yaml', { profile: 'docs' })).toEqual([]);
    expect(lintYamlBiographyProse(yaml, 'data/people.yaml', { profile: 'all' })).toEqual([]);
  });

  it('exempts inline footnotes, kind: research_note narratives, extensions.research_notes, and clean historical prose', () => {
    const peopleYaml = [
      'people:',
      '  - id: per_clara_vance',
      '    full_name: Clara Vance',
      '    summary: >',
      '      Clara Vance served as a telegraph operator in 1944 (Service No. 123 45 67) and received mail at Post Office Box 13.[^src_1950_census]',
      '    extensions:',
      '      biography: |',
      '        The 1950 census recorded Clara Vance in Cedar Valley with a series-field connection to the National Archives.[^src_1950_census|med_census_scan]',
      '        Uncle Ed 1912-1990 farmed nearby after returning from the Pacific.',
      '      research_notes: |',
      '        Record Group 24, RG 24, NAID 1234567, ark:/61903/1:1:ABCD-123, ED 42-15, Sheet 4B, src_1950_census.',
      '        Six newly uncovered Navy muster rolls replace earlier guesswork after a negative search and GPS Analysis.',
      '      research_note:',
      '        summary: "NPRC file request for Form P87, Items 33b, per_clara_vance, and Candidate Exclusions."',
    ].join('\n');

    expect(lintYamlBiographyProse(peopleYaml, 'data/people.yaml', { profile: 'biography' })).toEqual([]);

    const narrativesYaml = [
      'narratives:',
      '  - id: nar_clara_research',
      '    kind: research_note',
      '    title: Service Verification',
      '    summary: "GPS Proof Summary covering Record Group 24, NAID 1234567, ED 42-15, and src_1950_census."',
      '    body_md: |',
      '      NARA St. Louis and NPRC request logs document a negative search and honest negative on Form P87.',
      '      Open Research Gaps and Source Conflicts Resolved explain why we rejected an unsourced Ancestry tree.',
      '  - id: nar_clara_bio',
      '    kind: biography',
      '    title: Clara Vance',
      '    summary: "Clara Vance lived in Cedar Valley according to the 1950 census.[^src_1950_census]"',
      '    body_md: |',
      '      Clara Vance wrote letters from Post Office Box 13.[^src_1950_census]',
      '      Her naval muster entry is filed in Record Group 24.',
    ].join('\n');

    const narrativeFindings = lintYamlBiographyProse(narrativesYaml, 'data/narratives.yaml', {
      profile: 'biography',
    });
    expect(narrativeFindings).toEqual([
      expect.objectContaining({
        rule: 'kinloom/archival-filing-chatter',
        fieldPath: 'narratives[1].body_md',
        match: 'Record Group 24',
      }),
    ]);

    // Still applies existing GPS terminology rules inside kind: research_note while exempting chatter rules
    const researchNoteWithGpsError = [
      'narratives:',
      '  - id: nar_clara_gps_check',
      '    kind: research_note',
      '    body_md: |',
      '      Record Group 24 primary source note with NAID 99999 and src_1950_census.',
    ].join('\n');
    expect(
      lintYamlBiographyProse(researchNoteWithGpsError, 'data/narratives.yaml', { profile: 'biography' }).map(
        (f) => ({ rule: f.rule, match: f.match })
      )
    ).toEqual([{ rule: 'kinloom/genealogy-terminology', match: 'primary source' }]);

    // Markdown prose respects proseScope: research-note and inline footnote masking
    const md = [
      'Recorded in the 1950 census.[^src_1950_census]',
      'Record Group 24 and src_1950_census appeared in raw prose.',
    ].join('\n');
    expect(
      lintMarkdownProse(md, 'bio.md', { profile: 'biography' }).map((f) => ({ rule: f.rule, match: f.match }))
    ).toEqual([
      { rule: 'kinloom/archival-filing-chatter', match: 'Record Group 24' },
      { rule: 'kinloom/leaked-internal-id', match: 'src_1950_census' },
    ]);
    expect(lintMarkdownProse(md, 'notes.md', { profile: 'biography', proseScope: 'research-note' })).toEqual(
      []
    );
    expect(lintMarkdownProse(md, 'docs/guide.md', { profile: 'docs' })).toEqual([]);
    expect(lintMarkdownProse(md, 'docs/guide.md', { profile: 'all' })).toEqual([]);
  });

  it('emits SARIF descriptions for the biography meta-chatter rules and honors disabledRules', () => {
    const root = createTempDir();
    writeFile(
      root,
      'data/people.yaml',
      [
        'people:',
        '  - id: per_alden_mercer',
        '    summary: "Record Group 24 and src_1950_census replace earlier guesswork."',
      ].join('\n')
    );

    const res = runStyleAuditEngine({ rootDir: root, profile: 'biography' });
    expect(res.ok).toBe(false);
    expect(res.counts).toEqual({ error: 0, warning: 3, total: 3 });

    const sarif = buildStyleAuditSarif(res);
    const ruleIds = sarif.runs[0].tool.driver.rules.map((r) => r.id);
    expect(ruleIds).toEqual([
      'kinloom/archival-filing-chatter',
      'kinloom/leaked-internal-id',
      'kinloom/researcher-meta-chatter',
    ]);
    for (const rule of sarif.runs[0].tool.driver.rules) {
      expect(rule.shortDescription.text).not.toBe(rule.id);
    }

    const disabledRes = runStyleAuditEngine({
      rootDir: root,
      profile: 'biography',
      config: {
        disabledRules: [
          'kinloom/archival-filing-chatter',
          'kinloom/leaked-internal-id',
          'kinloom/researcher-meta-chatter',
        ],
      },
    });
    expect(disabledRes.ok).toBe(true);
  });

  it('flags Markdown inline backticks in public biography prose only and exempts research notes and docs', () => {
    const peopleYaml = [
      'people:',
      '  - id: per_john_smith',
      '    full_name: John Smith',
      '    summary: "Stone inscribed `Gone Home` in Riverdale."',
      '    bio: "Spelled ``Smyth`` in the 1850 register."',
      '    caption: "Portrait labeled `J. Smith 1850`."',
      '    extensions:',
      '      biography: |',
      '        The ledger recorded `Riverdale Mill` with an unclosed `tick.',
      '      research_notes: |',
      '        Verify `kinloom check --strict` and ``src_1850_census`` before merging.',
      '      research_note:',
      '        summary: "Compare `Smyth` spelling against `Smith` in Riverdale index."',
    ].join('\n');

    const peopleFindings = lintYamlBiographyProse(peopleYaml, 'data/people.yaml', { profile: 'biography' });
    expect(
      peopleFindings.map((f) => ({
        rule: f.rule,
        severity: f.severity,
        fieldPath: f.fieldPath,
        match: f.match,
      }))
    ).toEqual([
      {
        rule: 'kinloom/inline-code-in-biography',
        severity: 'warning',
        fieldPath: 'people[0].summary',
        match: '`Gone Home`',
      },
      {
        rule: 'kinloom/inline-code-in-biography',
        severity: 'warning',
        fieldPath: 'people[0].bio',
        match: '``Smyth``',
      },
      {
        rule: 'kinloom/inline-code-in-biography',
        severity: 'warning',
        fieldPath: 'people[0].caption',
        match: '`J. Smith 1850`',
      },
      {
        rule: 'kinloom/inline-code-in-biography',
        severity: 'warning',
        fieldPath: 'people[0].extensions.biography',
        match: '`Riverdale Mill`',
      },
    ]);
    expect(peopleFindings[0]?.message).toContain('monospace <code>');
    expect(peopleFindings[0]?.message).toContain('quotation marks');
    expect(peopleFindings[0]?.message).toContain('italics');

    const narrativesYaml = [
      'narratives:',
      '  - id: nar_john_research',
      '    kind: research_note',
      '    body_md: |',
      '      Run `kinloom sync` to verify `Riverdale` entries.',
      '  - id: nar_john_bio',
      '    kind: biography',
      '    body_md: |',
      '      John Smith carved `1850` onto the barn beam in Riverdale.',
    ].join('\n');

    const narrativeFindings = lintYamlBiographyProse(narrativesYaml, 'data/narratives.yaml', {
      profile: 'biography',
    });
    expect(narrativeFindings).toEqual([
      expect.objectContaining({
        rule: 'kinloom/inline-code-in-biography',
        severity: 'warning',
        fieldPath: 'narratives[1].body_md',
        match: '`1850`',
      }),
    ]);

    // Exempt in docs profile, all profile, and research-note Markdown scope
    const docsMd = 'Use `--profile docs` and `kinloom style-audit` for repository docs.';
    expect(lintMarkdownProse(docsMd, 'docs/cli.md', { profile: 'docs' })).toEqual([]);
    expect(lintMarkdownProse(docsMd, 'docs/cli.md', { profile: 'all' })).toEqual([]);
    expect(
      lintMarkdownProse(docsMd, 'notes.md', { profile: 'biography', proseScope: 'research-note' })
    ).toEqual([]);
    expect(lintYamlBiographyProse(peopleYaml, 'data/people.yaml', { profile: 'docs' })).toEqual([]);
    expect(lintYamlBiographyProse(peopleYaml, 'data/people.yaml', { profile: 'all' })).toEqual([]);

    // SARIF rule description, disabledRules, and acceptTerms support
    const root = createTempDir();
    writeFile(root, 'data/people.yaml', 'people:\n  - bio: "Marked `Riverdale` on the trunk."\n');
    const res = runStyleAuditEngine({ rootDir: root, profile: 'biography' });
    expect(res.ok).toBe(false);
    const sarif = buildStyleAuditSarif(res);
    const inlineRule = sarif.runs[0].tool.driver.rules.find(
      (r) => r.id === 'kinloom/inline-code-in-biography'
    );
    expect(inlineRule?.shortDescription.text).toContain('inline backticks');
    expect(inlineRule?.shortDescription.text).not.toBe('kinloom/inline-code-in-biography');

    expect(
      runStyleAuditEngine({
        rootDir: root,
        profile: 'biography',
        config: { disabledRules: ['kinloom/inline-code-in-biography'] },
      }).ok
    ).toBe(true);
    expect(
      runStyleAuditEngine({
        rootDir: root,
        profile: 'biography',
        config: { acceptTerms: ['`Riverdale`'] },
      }).ok
    ).toBe(true);
  });
});

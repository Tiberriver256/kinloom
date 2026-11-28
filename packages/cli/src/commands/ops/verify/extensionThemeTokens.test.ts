import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseKinloomConfigYaml,
  serializeEventsYaml,
  serializeKinloomConfigYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli.js';
import { EXIT_ERROR, EXIT_OK } from '../../../errors.js';
import { runVerifyCommand } from '../verify.js';
import { checkExtensionThemeTokens, scanCssForHardcodedColors } from './extensionThemeTokens.js';
import type { VerifyCommandResult } from './types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createCaptureIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (chunk: string) => stdout.push(chunk),
      stderr: (chunk: string) => stderr.push(chunk),
    },
  };
}

async function createMinimalValidRepo(): Promise<string> {
  const repoDir = await makeTempDir('kinloom-verify-ext-css-');
  const dataDir = path.join(repoDir, 'data');
  const mediaDir = path.join(repoDir, 'media');
  await mkdir(dataDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });

  const siteConfig = parseKinloomConfigYaml(`schemaVersion: 1
site:
  title: Alder Family Archive
  familyName: Alder
  gedcomSourceName: ALDER_ARCHIVE
  footerCredit: Alder Family
privacy:
  referenceYear: 2026
  livingCutoffYears: 101
pronunciations:
  Henry Alder:
    phonetic: HEN-ree AWL-der
    ipa: /ˈhɛn.ri ˈɔːl.dər/
    audio_url: /media/pronunciation-henry.wav
    source_url: https://en.wiktionary.org/wiki/Alder
  Oakville:
    phonetic: OHK-vil
    ipa: /ˈoʊk.vɪl/
    audio_url: /media/pronunciation-oakville.wav
    source_url: https://en.wikipedia.org/wiki/Oakville
`);

  await writeFile(path.join(mediaDir, 'henry-portrait.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  await Promise.all([
    writeFile(path.join(repoDir, 'kinloom.config.yaml'), serializeKinloomConfigYaml(siteConfig), 'utf8'),
    writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml(
        [
          {
            id: 'per_henry',
            slug: 'henry-alder',
            full_name: 'Henry Alder',
            given_name: 'Henry',
            surname: 'Alder',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'ancestor',
            birth_edtf: '1850-05-01',
            death_edtf: '1920-08-12',
            portrait_url: '/media/henry-portrait.jpg',
          },
        ],
        { sortById: true }
      ),
      'utf8'
    ),
    writeFile(
      path.join(dataDir, 'places.yaml'),
      serializePlacesYaml(
        [
          {
            id: 'plc_oakville',
            slug: 'oakville',
            name: 'Oakville',
            full_name: 'Oakville, Michigan, USA',
            place_type: 'town',
            parent_id: null,
            lat: 42.96,
            lng: -85.67,
          },
        ],
        { sortById: true }
      ),
      'utf8'
    ),
    writeFile(
      path.join(dataDir, 'sources.yaml'),
      serializeSourcesYaml(
        [
          {
            id: 'src_census',
            citation: '1900 US Federal Census, Oakville.',
            source_type: 'census',
          },
        ],
        { sortById: true }
      ),
      'utf8'
    ),
    writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8'),
    writeFile(
      path.join(dataDir, 'events.yaml'),
      serializeEventsYaml(
        [
          {
            id: 'evt_henry_birth',
            title: 'Birth of Henry Alder',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '1850-05-01',
            place_id: 'plc_oakville',
            summary: 'Born in Oakville.',
            participants: [{ person_id: 'per_henry', role: 'principal' }],
            sources: [{ source_id: 'src_census', confidence: 'high' }],
          },
        ],
        { sortById: true }
      ),
      'utf8'
    ),
    writeFile(
      path.join(dataDir, 'media.yaml'),
      serializeMediaYaml(
        [
          {
            id: 'med_henry_portrait',
            kind: 'portrait',
            person_id: 'per_henry',
            file: '/media/henry-portrait.jpg',
            caption: 'Portrait of Henry Alder.',
            date_edtf: '1890',
          },
        ],
        { sortById: true }
      ),
      'utf8'
    ),
    writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml(
        [
          {
            id: 'nar_henry',
            slug: 'henry-alder',
            kind: 'biography',
            subject_person_id: 'per_henry',
            title: 'Henry Alder',
            body_md: 'Henry lived in Oakville [src:src_census] and appears in [med:med_henry_portrait].',
            person_ids: ['per_henry'],
            place_ids: ['plc_oakville'],
            event_ids: ['evt_henry_birth'],
            source_ids: ['src_census'],
          },
        ],
        { sortById: true }
      ),
      'utf8'
    ),
  ]);

  return repoDir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('scanCssForHardcodedColors', () => {
  it('returns zero hits for clean token-only stylesheets', () => {
    const css = [
      '.story-card {',
      '  background: var(--bg-primary);',
      '  color: var(--text-primary);',
      '  border: 1px solid var(--border-subtle);',
      '  box-shadow: 0 2px 8px var(--surface-card);',
      '  outline-color: transparent;',
      '  fill: currentColor;',
      '}',
    ].join('\n');
    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/styles.css')).toEqual([]);
  });

  it('detects 3, 4, 6, and 8 digit hex literals in declarations, custom properties, and gradients', () => {
    const css = [
      ':root {',
      '  --panel-bg: #1a1a1a;',
      '}',
      '.story {',
      '  color: #fff;',
      '  outline-color: #0f8c;',
      '  border: 1px solid #aabbcc88;',
      '  background: linear-gradient(#111, #222222);',
      '  caret-color: #ABC',
      '}',
      '.unterminated { color: #def',
    ].join('\n');

    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/styles.css')).toEqual([
      { file: 'extensions/sample-story/styles.css', line: 2, literal: '#1a1a1a' },
      { file: 'extensions/sample-story/styles.css', line: 5, literal: '#fff' },
      { file: 'extensions/sample-story/styles.css', line: 6, literal: '#0f8c' },
      { file: 'extensions/sample-story/styles.css', line: 7, literal: '#aabbcc88' },
      { file: 'extensions/sample-story/styles.css', line: 8, literal: '#111' },
      { file: 'extensions/sample-story/styles.css', line: 8, literal: '#222222' },
      { file: 'extensions/sample-story/styles.css', line: 9, literal: '#ABC' },
      { file: 'extensions/sample-story/styles.css', line: 11, literal: '#def' },
    ]);
  });

  it('detects all 8 CSS color functions including uppercase, nested parens, comments, and strings', () => {
    const css = [
      '.palette {',
      '  --c1: rgb(12, 34, 56);',
      '  --c2: RGBA(0, 0, 0, 0.5);',
      '  --c3: hsl(120, 40%, 50%);',
      '  --c4: hsla(200, 30%, 40%, 0.8);',
      '  --c5: oklch(calc(0.5 + 0.1) 0.12 240 / 80%);',
      '  --c6: oklab(59% 0.1 0.1);',
      '  --c7: lch(52% 40 280);',
      '  --c8: lab(50% 20 -30 /* note */);',
      '  --c9: rgb(1, 2, 3 /* "ignored)" */);',
      '}',
    ].join('\n');

    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/palette.css')).toEqual([
      { file: 'extensions/sample-story/palette.css', line: 2, literal: 'rgb(12, 34, 56)' },
      { file: 'extensions/sample-story/palette.css', line: 3, literal: 'RGBA(0, 0, 0, 0.5)' },
      { file: 'extensions/sample-story/palette.css', line: 4, literal: 'hsl(120, 40%, 50%)' },
      { file: 'extensions/sample-story/palette.css', line: 5, literal: 'hsla(200, 30%, 40%, 0.8)' },
      {
        file: 'extensions/sample-story/palette.css',
        line: 6,
        literal: 'oklch(calc(0.5 + 0.1) 0.12 240 / 80%)',
      },
      { file: 'extensions/sample-story/palette.css', line: 7, literal: 'oklab(59% 0.1 0.1)' },
      { file: 'extensions/sample-story/palette.css', line: 8, literal: 'lch(52% 40 280)' },
      { file: 'extensions/sample-story/palette.css', line: 9, literal: 'lab(50% 20 -30 /* note */)' },
      { file: 'extensions/sample-story/palette.css', line: 10, literal: 'rgb(1, 2, 3 /* "ignored)" */)' },
    ]);
  });

  it('allows fallback color literals inside var(...) including nested var(...) calls', () => {
    const css = [
      '.card {',
      '  color: var(--text-primary, #fff);',
      '  background: var(--bg-overlay, rgba(0, 0, 0, 0.5));',
      '  border-color: var(--a, var(--b, oklch(0.5 0.1 200)));',
      '  content: var(--label, "fallback ) #000");',
      '  --multi: var(--x,\n    /* comment ) */ #123456\n  );',
      '}',
    ].join('\n');
    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/styles.css')).toEqual([]);
  });

  it('respects kinloom-allow-color opt-out comments while flagging unannotated lines', () => {
    const css = [
      '.stage {',
      '  background: #000000; /* kinloom-allow-color */',
      '  /* KINLOOM-ALLOW-COLOR: lightbox backdrop */ color: rgba(255, 255, 255, 0.9);',
      '  border-color: #123456; /* kinloom-allow-color-nope */',
      '  outline-color: #abcdef;',
      '  /* multi-line',
      '     kinloom-allow-color */ background-color: #222222;',
      '}',
    ].join('\n');

    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/stage.css')).toEqual([
      { file: 'extensions/sample-story/stage.css', line: 4, literal: '#123456' },
      { file: 'extensions/sample-story/stage.css', line: 5, literal: '#abcdef' },
    ]);
  });

  it('skips comments, strings, url(), ID selectors, non-hex hashes, and non-color functions with accurate CRLF line numbers', () => {
    const css = [
      '/* header comment with #111111',
      '   and rgba(1, 2, 3, 0.5) */',
      '#cafe {',
      '  content: "#fff \\"#222\\" \\\n#333 \\\r\n#444";',
      "  --quote: 'rgb(1, 2, 3)';",
      '  filter: url(#fade);',
      '  background-image: URL("data:image/svg+xml,%23fff)ok");',
      '  --not-color: collab(1);',
      '  --not-hex-len: #12345;',
      '  --not-hex-ident: #cafe-1;',
      '  --flagged: #654321;',
      '}',
      '#bed:hover {',
      '  color: var(--text-primary);',
      '}',
      '@media (min-width: 600px) {',
      '  #abc {',
      '    color: var(--text-primary);',
      '  }',
      '}',
      '.wrap {',
      '  #bed {',
      '    color: var(--text-primary);',
      '  }',
      '  .a:hover #bed[data-x="1"] /* note */ {',
      '    color: var(--text-primary);',
      '  }',
      '  .a:hover #fed:not(.x) {',
      '    color: var(--text-primary);',
      '  }',
      '}',
      '/* unterminated trailing comment #999999',
    ].join('\r\n');

    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/crlf.css')).toEqual([
      { file: 'extensions/sample-story/crlf.css', line: 13, literal: '#654321' },
    ]);
  });

  it('handles unmatched closing braces and parens gracefully without throwing', () => {
    const css = '} ) .card { color: #123; }';
    expect(scanCssForHardcodedColors(css, 'extensions/sample-story/malformed.css')).toEqual([
      { file: 'extensions/sample-story/malformed.css', line: 1, literal: '#123' },
    ]);
  });
});

describe('checkExtensionThemeTokens', () => {
  it('returns ok with zero files when extensions/ is absent or not a directory', async () => {
    const missingRepo = await makeTempDir('kinloom-ext-missing-');
    expect(checkExtensionThemeTokens(missingRepo)).toEqual({
      ok: true,
      filesScanned: 0,
      hits: [],
    });

    const fileRepo = await makeTempDir('kinloom-ext-file-');
    await writeFile(path.join(fileRepo, 'extensions'), 'not a directory', 'utf8');
    expect(checkExtensionThemeTokens(fileRepo)).toEqual({
      ok: true,
      filesScanned: 0,
      hits: [],
    });
  });

  it('recursively scans extensions/**/*.css in sorted POSIX order and skips vendor, node_modules, dist, and .git', async () => {
    const repoDir = await makeTempDir('kinloom-ext-walk-');
    await mkdir(path.join(repoDir, 'extensions', 'beta-story'), { recursive: true });
    await mkdir(path.join(repoDir, 'extensions', 'alpha-story', 'sub'), { recursive: true });
    await mkdir(path.join(repoDir, 'extensions', 'vendor', 'lib'), { recursive: true });
    await mkdir(path.join(repoDir, 'extensions', 'node_modules', 'pkg'), { recursive: true });
    await mkdir(path.join(repoDir, 'extensions', 'dist'), { recursive: true });
    await mkdir(path.join(repoDir, 'extensions', '.git'), { recursive: true });

    await writeFile(
      path.join(repoDir, 'extensions', 'beta-story', 'styles.css'),
      '.b { color: #222; }\n',
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'extensions', 'alpha-story', 'sub', 'Theme.CSS'),
      '.a { background: rgb(1, 2, 3); }\n',
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'extensions', 'alpha-story', 'script.ts'),
      'export const color = "#ffffff";\n',
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'extensions', 'vendor', 'lib', 'third-party.css'),
      '.v { color: #ff0000; }\n',
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'extensions', 'node_modules', 'pkg', 'index.css'),
      '.nm { color: #00ff00; }\n',
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'extensions', 'dist', 'bundle.css'),
      '.d { color: #0000ff; }\n',
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'extensions', '.git', 'ignored.css'),
      '.g { color: #123456; }\n',
      'utf8'
    );

    expect(checkExtensionThemeTokens(repoDir)).toEqual({
      ok: false,
      filesScanned: 2,
      hits: [
        { file: 'extensions/alpha-story/sub/Theme.CSS', line: 1, literal: 'rgb(1, 2, 3)' },
        { file: 'extensions/beta-story/styles.css', line: 1, literal: '#222' },
      ],
    });
  });
});

describe('kinloom verify CLI integration for extension theme tokens', () => {
  it('warns by default (exit 0), renders text check 12, and fails under --strict-extension-css and --strict', async () => {
    const repoDir = await createMinimalValidRepo();

    const cleanCap = createCaptureIo();
    expect(await runCli(['verify', '--repo', repoDir, '--strict', '--json'], { io: cleanCap.io })).toBe(
      EXIT_OK
    );
    const parsedClean = JSON.parse(cleanCap.stdout.join('\n')) as VerifyCommandResult;
    expect(parsedClean.ok).toBe(true);
    expect(parsedClean.strictExtensionCss).toBe(true);
    expect(parsedClean.checks.extensionThemeTokens).toEqual({
      ok: true,
      filesScanned: 0,
      hits: [],
    });

    await mkdir(path.join(repoDir, 'extensions', 'sample-story'), { recursive: true });
    await writeFile(
      path.join(repoDir, 'extensions', 'sample-story', 'styles.css'),
      [
        '.story-panel {',
        '  background: var(--surface-card);',
        '  color: #1f2937;',
        '  border-color: rgba(10, 20, 30, 0.4);',
        '  box-shadow: 0 0 0 1px #000; /* kinloom-allow-color */',
        '}',
      ].join('\n'),
      'utf8'
    );

    const warnJsonCap = createCaptureIo();
    expect(await runCli(['verify', '--repo', repoDir, '--json'], { io: warnJsonCap.io })).toBe(EXIT_OK);
    const parsedWarn = JSON.parse(warnJsonCap.stdout.join('\n')) as VerifyCommandResult;
    expect(parsedWarn.ok).toBe(true);
    expect(parsedWarn.strictExtensionCss).toBe(false);
    expect(parsedWarn.checks.extensionThemeTokens).toEqual({
      ok: false,
      filesScanned: 1,
      hits: [
        { file: 'extensions/sample-story/styles.css', line: 3, literal: '#1f2937' },
        { file: 'extensions/sample-story/styles.css', line: 4, literal: 'rgba(10, 20, 30, 0.4)' },
      ],
    });
    expect(parsedWarn.warnings.filter((w) => w.startsWith('[extension-theme-tokens]'))).toHaveLength(2);
    expect(parsedWarn.errors).toEqual([]);

    const warnText = await runVerifyCommand({ repoDir });
    expect(warnText.ok).toBe(true);
    expect(warnText.rendered).toContain('12. Extension theme tokens: WARN | files=1 hits=2');

    const strictCssCap = createCaptureIo();
    expect(
      await runCli(['verify', '--repo', repoDir, '--strict-extension-css', '--json'], {
        io: strictCssCap.io,
      })
    ).toBe(EXIT_ERROR);
    const parsedStrictCss = JSON.parse(strictCssCap.stdout.join('\n')) as VerifyCommandResult;
    expect(parsedStrictCss.ok).toBe(false);
    expect(parsedStrictCss.strictExtensionCss).toBe(true);
    expect(parsedStrictCss.errors).toHaveLength(2);
    expect(parsedStrictCss.errors.every((e) => e.startsWith('extension-theme-tokens:'))).toBe(true);

    const strictAllCap = createCaptureIo();
    expect(await runCli(['verify', '--repo', repoDir, '--strict'], { io: strictAllCap.io })).toBe(EXIT_ERROR);
    expect(strictAllCap.stdout.join('\n')).toContain('12. Extension theme tokens: FAIL | files=1 hits=2');
  });
});

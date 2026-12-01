import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CliValidationError } from '../errors.js';
import { EMBEDDED_GUIDES, resolveEmbeddedGuide } from './index.js';
import {
  DEFAULT_LOCAL_GUIDES_DIR,
  DEFAULT_STYLE_CONFIG_FILENAME,
  diffLocalGuide,
  ensureEditableLocalGuide,
  exportGuidesToDirectory,
  getLocalGuidePath,
  hasLocalGuideOverride,
  resolveGuideWithLocalOverride,
  type StyleAuditStarterConfig,
} from './localOverrides.js';

const tempDirs: string[] = [];

function createTempWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kinloom-local-guides-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('local editable guide workspace', () => {
  it('resolves safe local guide and subguide paths and rejects path traversal or invalid topics', () => {
    const cwd = createTempWorkspace();

    expect(DEFAULT_LOCAL_GUIDES_DIR).toBe('.kinloom/guides');
    expect(DEFAULT_STYLE_CONFIG_FILENAME).toBe('style-audit.json');

    expect(getLocalGuidePath('archive-org', cwd)).toBe(
      path.join(cwd, '.kinloom', 'guides', 'archive-org.md')
    );
    expect(getLocalGuidePath('Archive-Org', cwd)).toBe(
      path.join(cwd, '.kinloom', 'guides', 'archive-org.md')
    );
    expect(getLocalGuidePath('narrative-audio/script-rules', cwd)).toBe(
      path.join(cwd, '.kinloom', 'guides', 'narrative-audio', 'script-rules.md')
    );
    expect(getLocalGuidePath('nara', cwd, 'custom/guides')).toBe(
      path.join(cwd, 'custom', 'guides', 'nara.md')
    );

    const invalidTopics = [
      '',
      '   ',
      '..',
      '../secret',
      'nara/../secret',
      'nara/..',
      './nara',
      '/etc/passwd',
      'C:\\windows\\system32',
      'nara\\script',
      'nara/sub/extra',
      'nara/',
      '/nara',
      'nara//sub',
      'nara.md',
      'bad topic',
      'nara/bad$sub',
      'nara\0null',
    ];

    for (const invalid of invalidTopics) {
      expect(() => getLocalGuidePath(invalid, cwd), `topic '${invalid}'`).toThrow(CliValidationError);
    }

    expect(() => getLocalGuidePath('nara', cwd, '   ')).toThrow(CliValidationError);
  });

  it('detects local overrides across exact topics, aliases, subguides, and custom guides', () => {
    const cwd = createTempWorkspace();

    expect(hasLocalGuideOverride('archive-org', cwd)).toBe(false);
    expect(hasLocalGuideOverride('ia', cwd)).toBe(false);

    // A directory at the expected file path is not a valid file override.
    const dirCollision = getLocalGuidePath('nara', cwd);
    mkdirSync(dirCollision, { recursive: true });
    expect(hasLocalGuideOverride('nara', cwd)).toBe(false);

    // Canonical override satisfies both canonical command and alias lookup.
    const archivePath = getLocalGuidePath('archive-org', cwd);
    mkdirSync(path.dirname(archivePath), { recursive: true });
    writeFileSync(archivePath, '# Custom Archive.org\n', 'utf8');

    expect(hasLocalGuideOverride('archive-org', cwd)).toBe(true);
    expect(hasLocalGuideOverride('ia', cwd)).toBe(true);

    // Subguide override.
    const subPath = getLocalGuidePath('narrative-audio/script-rules', cwd);
    mkdirSync(path.dirname(subPath), { recursive: true });
    writeFileSync(subPath, '# Custom Script Rules\n', 'utf8');
    expect(hasLocalGuideOverride('narrative-audio/script-rules', cwd)).toBe(true);

    // Custom local-only plugin guide.
    const customPath = getLocalGuidePath('family-house-style', cwd);
    writeFileSync(customPath, '# Family House Style\n', 'utf8');
    expect(hasLocalGuideOverride('family-house-style', cwd)).toBe(true);
  });

  it('resolves local overrides by default, respects --builtin bypass, and supports footer toggling', () => {
    const cwd = createTempWorkspace();

    // No local override -> falls back to bundled guide.
    const builtinDefault = resolveGuideWithLocalOverride('ia', cwd);
    expect(builtinDefault).toBeDefined();
    expect(builtinDefault?.source).toBe('builtin');
    expect(builtinDefault?.guideId).toBe('archive-org');
    expect(builtinDefault?.localPath).toBeUndefined();
    expect(builtinDefault?.content).toContain('# Archive.org');
    expect(builtinDefault?.content).toContain('Aliases: kinloom ia');

    const builtinNoFooter = resolveGuideWithLocalOverride('archive-org', cwd, { includeFooter: false });
    expect(builtinNoFooter?.source).toBe('builtin');
    expect(builtinNoFooter?.content).not.toContain('Aliases: kinloom ia');

    // Unknown topic with no local file -> undefined.
    expect(resolveGuideWithLocalOverride('does-not-exist', cwd)).toBeUndefined();

    // Create canonical local override and resolve via alias 'ia'.
    const canonicalPath = getLocalGuidePath('archive-org', cwd);
    mkdirSync(path.dirname(canonicalPath), { recursive: true });
    writeFileSync(canonicalPath, '# Local Archive.org Workflow\n\nUse regional mirror.\n', 'utf8');

    const localViaAlias = resolveGuideWithLocalOverride('ia', cwd);
    expect(localViaAlias).toBeDefined();
    expect(localViaAlias?.source).toBe('local');
    expect(localViaAlias?.localPath).toBe(canonicalPath);
    expect(localViaAlias?.guideId).toBe('archive-org');
    expect(localViaAlias?.content).toContain('# Local Archive.org Workflow');
    expect(localViaAlias?.content).toContain(
      'Source: .kinloom/guides/archive-org.md (local override; pass --builtin to view the bundled default)'
    );

    const localNoFooter = resolveGuideWithLocalOverride('ia', cwd, { includeFooter: false });
    expect(localNoFooter?.source).toBe('local');
    expect(localNoFooter?.content).toBe('# Local Archive.org Workflow\n\nUse regional mirror.\n');

    // Bypass with builtin: true.
    const forcedBuiltin = resolveGuideWithLocalOverride('ia', cwd, { builtin: true });
    expect(forcedBuiltin?.source).toBe('builtin');
    expect(forcedBuiltin?.content).toContain('# Archive.org');
    expect(forcedBuiltin?.content).not.toContain('Use regional mirror.');

    // Subguide local override.
    const subPath = getLocalGuidePath('narrative-audio/script-rules', cwd);
    mkdirSync(path.dirname(subPath), { recursive: true });
    writeFileSync(subPath, '# Team Spoken Script Rules\n', 'utf8');

    const localSub = resolveGuideWithLocalOverride('narrative-audio/script-rules', cwd);
    expect(localSub?.source).toBe('local');
    expect(localSub?.guideId).toBe('narrative-audio');
    expect(localSub?.subguideKey).toBe('script-rules');
    expect(localSub?.content).toContain('# Team Spoken Script Rules');
    expect(localSub?.content).toContain('.kinloom/guides/narrative-audio/script-rules.md');

    // Subguide builtin bypass.
    const builtinSub = resolveGuideWithLocalOverride('narrative-audio/script-rules', cwd, {
      builtin: true,
    });
    expect(builtinSub?.source).toBe('builtin');
    expect(builtinSub?.subguideKey).toBe('script-rules');
    expect(builtinSub?.content).toContain('# Spoken-script rules');

    // Custom local-only guide (not in EMBEDDED_GUIDES).
    const customPath = getLocalGuidePath('plugin-conventions', cwd);
    writeFileSync(customPath, '# Plugin Conventions\n', 'utf8');
    const customLocal = resolveGuideWithLocalOverride('plugin-conventions', cwd);
    expect(customLocal?.source).toBe('local');
    expect(customLocal?.guideId).toBeUndefined();
    expect(customLocal?.content).toContain('# Plugin Conventions');
    expect(resolveGuideWithLocalOverride('plugin-conventions', cwd, { builtin: true })).toBeUndefined();
  });

  it('exports guides, subguides, and optional starter style-audit.json without overwriting unless forced', () => {
    const cwd = createTempWorkspace();
    const subset = EMBEDDED_GUIDES.filter(
      (g) => g.command === 'archive-org' || g.command === 'narrative-audio'
    );
    expect(subset).toHaveLength(2);

    const firstExport = exportGuidesToDirectory({
      guides: subset,
      cwd,
      includeStyleConfig: true,
    });

    const expectedArchive = path.join(cwd, '.kinloom', 'guides', 'archive-org.md');
    const expectedAudio = path.join(cwd, '.kinloom', 'guides', 'narrative-audio.md');
    const expectedSub = path.join(cwd, '.kinloom', 'guides', 'narrative-audio', 'script-rules.md');
    const expectedStyle = path.join(cwd, '.kinloom', DEFAULT_STYLE_CONFIG_FILENAME);

    expect(firstExport.outDir).toBe(path.join(cwd, '.kinloom', 'guides'));
    expect(firstExport.skipped).toEqual([]);
    expect(firstExport.written).toEqual([expectedArchive, expectedAudio, expectedSub, expectedStyle]);

    const parsedStyle = JSON.parse(readFileSync(expectedStyle, 'utf8')) as StyleAuditStarterConfig;
    expect(parsedStyle).toMatchObject({
      profile: 'default',
      disabledRules: [],
      acceptTerms: [],
      forbidTerms: [],
    });
    expect(typeof parsedStyle.description).toBe('string');

    // Customize one guide and the style config.
    writeFileSync(expectedArchive, '# My Custom Archive Guide\n', 'utf8');
    writeFileSync(
      expectedStyle,
      `${JSON.stringify({ profile: 'biographer', disabledRules: ['passive-voice'], acceptTerms: ['kin'], forbidTerms: ['folks'] }, null, 2)}\n`,
      'utf8'
    );

    // Re-export without force -> preserves existing files and records them in skipped.
    const secondExport = exportGuidesToDirectory({
      guides: subset,
      cwd,
      includeStyleConfig: true,
    });
    expect(secondExport.written).toEqual([]);
    expect(secondExport.skipped).toEqual([expectedArchive, expectedAudio, expectedSub, expectedStyle]);
    expect(readFileSync(expectedArchive, 'utf8')).toBe('# My Custom Archive Guide\n');
    expect(JSON.parse(readFileSync(expectedStyle, 'utf8')).profile).toBe('biographer');

    // Re-export with force: true -> overwrites all files.
    const forcedExport = exportGuidesToDirectory({
      guides: subset,
      cwd,
      force: true,
      includeStyleConfig: true,
    });
    expect(forcedExport.skipped).toEqual([]);
    expect(forcedExport.written).toEqual([expectedArchive, expectedAudio, expectedSub, expectedStyle]);
    expect(readFileSync(expectedArchive, 'utf8')).toContain('# Archive.org');
    expect(JSON.parse(readFileSync(expectedStyle, 'utf8')).profile).toBe('default');
  });

  it('diffs local overrides against bundled defaults for missing, identical, and modified states', () => {
    const cwd = createTempWorkspace();

    // Missing state (tested via alias 'ia').
    const missing = diffLocalGuide('ia', cwd);
    expect(missing).toEqual({
      status: 'missing',
      localPath: path.join(cwd, '.kinloom', 'guides', 'archive-org.md'),
      addedLines: 0,
      removedLines: 0,
      preview: [],
    });

    // Exported guide should immediately diff as identical (even with CRLF line endings).
    const ensured = ensureEditableLocalGuide('ia', cwd);
    expect(ensured.created).toBe(true);
    expect(ensured.localPath).toBe(path.join(cwd, '.kinloom', 'guides', 'archive-org.md'));

    const identical = diffLocalGuide('ia', cwd);
    expect(identical.status).toBe('identical');
    expect(identical.addedLines).toBe(0);
    expect(identical.removedLines).toBe(0);
    expect(identical.preview).toEqual([]);

    const crlfCopy = readFileSync(ensured.localPath, 'utf8').replace(/\n/g, '\r\n');
    writeFileSync(ensured.localPath, crlfCopy, 'utf8');
    expect(diffLocalGuide('archive-org', cwd).status).toBe('identical');

    // Modify local file in the middle (keeping matching prefix and suffix) plus end edits.
    const bundledArchive = resolveEmbeddedGuide('archive-org');
    expect(bundledArchive).toBeDefined();
    const lines = bundledArchive!.content.split('\n');
    const modifiedLines = [
      lines[0]!,
      'Inserted middle guidance line.',
      ...lines.slice(2, -1),
      'Replaced trailing line.',
      'Appended extra line.',
    ];
    writeFileSync(ensured.localPath, `${modifiedLines.join('\n')}\n`, 'utf8');

    const modified = diffLocalGuide('archive-org', cwd);
    expect(modified.status).toBe('modified');
    expect(modified.localPath).toBe(ensured.localPath);
    expect(modified.removedLines).toBe(2);
    expect(modified.addedLines).toBe(3);
    expect(modified.preview).toContain('+ Inserted middle guidance line.');
    expect(modified.preview).toContain('+ Replaced trailing line.');
    expect(modified.preview).toContain('+ Appended extra line.');

    // Empty local file removes all bundled lines.
    writeFileSync(ensured.localPath, '', 'utf8');
    const emptied = diffLocalGuide('archive-org', cwd);
    expect(emptied.status).toBe('modified');
    expect(emptied.addedLines).toBe(0);
    expect(emptied.removedLines).toBeGreaterThan(0);

    // Very large modification caps preview lines cleanly and exercises large-diff fallback.
    const hugeLocal = Array.from({ length: 2500 }, (_, idx) => `Custom added line ${idx + 1}`).join('\n');
    writeFileSync(ensured.localPath, `${hugeLocal}\n`, 'utf8');
    const truncated = diffLocalGuide('archive-org', cwd);
    expect(truncated.status).toBe('modified');
    expect(truncated.addedLines).toBe(2500);
    expect(truncated.preview.at(-1)).toMatch(/more diff lines omitted/);

    // Subguide diff works cleanly for pure additions.
    const subEnsured = ensureEditableLocalGuide('narrative-audio/script-rules', cwd);
    expect(diffLocalGuide('narrative-audio/script-rules', cwd).status).toBe('identical');
    writeFileSync(
      subEnsured.localPath,
      `${readFileSync(subEnsured.localPath, 'utf8')}Extra local rule.\n`,
      'utf8'
    );
    const subDiff = diffLocalGuide('narrative-audio/script-rules', cwd);
    expect(subDiff.status).toBe('modified');
    expect(subDiff.addedLines).toBe(1);
    expect(subDiff.removedLines).toBe(0);
    expect(subDiff.preview).toEqual(['+ Extra local rule.']);

    // Unknown bundled topic and path traversal throw CliValidationError.
    expect(() => diffLocalGuide('unknown-topic', cwd)).toThrow(CliValidationError);
    expect(() => diffLocalGuide('../evil', cwd)).toThrow(CliValidationError);
  });

  it('ensures an editable local guide without ever overwriting existing customizations', () => {
    const cwd = createTempWorkspace();

    const created = ensureEditableLocalGuide('nara', cwd);
    expect(created.created).toBe(true);
    expect(created.localPath).toBe(path.join(cwd, '.kinloom', 'guides', 'nara.md'));
    expect(readFileSync(created.localPath, 'utf8')).toContain('NARA');

    // User edits the file; a second ensureEditableLocalGuide call must preserve edits.
    writeFileSync(created.localPath, '# My Bespoke NARA Notes\n', 'utf8');
    const existing = ensureEditableLocalGuide('nara', cwd);
    expect(existing.created).toBe(false);
    expect(existing.localPath).toBe(created.localPath);
    expect(readFileSync(created.localPath, 'utf8')).toBe('# My Bespoke NARA Notes\n');

    // Existing custom local-only guide is also returned with created: false.
    const customPath = getLocalGuidePath('custom-plugin', cwd);
    writeFileSync(customPath, '# Custom Plugin Guide\n', 'utf8');
    expect(ensureEditableLocalGuide('custom-plugin', cwd)).toEqual({
      localPath: customPath,
      created: false,
    });

    // Unknown guide with no local file throws CliValidationError.
    expect(() => ensureEditableLocalGuide('nonexistent-guide', cwd)).toThrow(CliValidationError);
    expect(() => ensureEditableLocalGuide('../escape', cwd)).toThrow(CliValidationError);
  });
});

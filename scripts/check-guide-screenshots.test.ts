import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isDemoBuildStale, SCREENSHOT_MANIFEST } from '../apps/docs/scripts/capture-guide-screenshots.mjs';
import { deriveMockVersions } from '../apps/docs/scripts/phase4-capture-specs.mjs';
import { evaluateScreenshotStaleness, UI_PATH_SCREENSHOT_RULES } from './check-guide-screenshots.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('check-guide-screenshots mapping and staleness logic', () => {
  it('maps all 53 User Guide screenshot IDs bidirectionally with SCREENSHOT_MANIFEST', () => {
    const manifestIds = new Set(SCREENSHOT_MANIFEST.map((entry) => entry.id));
    expect(manifestIds.size).toBe(53);

    const mappedIds = new Set<string>();
    for (const rule of UI_PATH_SCREENSHOT_RULES) {
      for (const id of rule.ids) {
        mappedIds.add(id);
      }
    }

    const unmappedManifestIds = [...manifestIds].filter((id) => !mappedIds.has(id));
    const unknownMappedIds = [...mappedIds].filter((id) => !manifestIds.has(id));

    expect(unmappedManifestIds).toEqual([]);
    expect(unknownMappedIds).toEqual([]);
  });

  it('evaluates every affected screenshot independently instead of exiting early when one PNG changes', () => {
    const result = evaluateScreenshotStaleness({
      changedFiles: [
        'packages/ui/src/pages/map/MapView.tsx',
        'packages/ui/src/pages/tree/TreeCanvas.tsx',
        'apps/docs/public/images/migration-map.png',
      ],
    });

    expect(result.status).toBe('fail');
    expect(result.affectedIds).toEqual(['family-tree', 'migration-map']);
    expect(result.updatedIds).toEqual(['migration-map']);
    expect(result.missingIds).toEqual(['family-tree']);
    expect(result.suggestedCommand).toBe('npm run docs:screenshots -- --only=family-tree');
  });

  it('passes when all affected screenshots are refreshed in the pull request', () => {
    const result = evaluateScreenshotStaleness({
      changedFiles: [
        'packages/ui/src/pages/map/MapView.tsx',
        'packages/ui/src/pages/tree/TreeCanvas.tsx',
        'apps/docs/public/images/migration-map.png',
        'apps/docs/public/images/family-tree.png',
      ],
    });

    expect(result.status).toBe('pass');
    expect(result.missingIds).toEqual([]);
  });

  it('ignores test-only UI changes', () => {
    const result = evaluateScreenshotStaleness({
      changedFiles: [
        'packages/ui/src/pages/MapPage.test.tsx',
        'packages/ui/src/components/tree/__tests__/layout.spec.ts',
      ],
    });

    expect(result.status).toBe('pass');
    expect(result.affectedIds).toEqual([]);
  });

  it('allows explicit non-visual UI refactor opt-out via PR label or description marker', () => {
    const byLabel = evaluateScreenshotStaleness({
      changedFiles: ['packages/ui/src/pages/MapPage.tsx'],
      labels: ['skip-screenshot-check'],
    });
    expect(byLabel.status).toBe('opted-out');
    expect(byLabel.optOutReason).toContain('skip-screenshot-check');

    const byBody = evaluateScreenshotStaleness({
      changedFiles: ['packages/ui/src/pages/MapPage.tsx'],
      prBody: 'Internal refactor only.\n\n[skip-screenshot-check]',
    });
    expect(byBody.status).toBe('opted-out');
    expect(byBody.optOutReason).toContain('[skip-screenshot-check]');
  });
});

describe('capture script build staleness and dynamic versions', () => {
  it('detects when packages/ui/src or examples/demo is newer than examples/demo/dist/index.html', () => {
    const root = makeTempDir('kinloom-demo-stale-');
    const uiSrcDir = path.join(root, 'packages', 'ui', 'src');
    const demoDir = path.join(root, 'examples', 'demo');
    const demoDistDir = path.join(demoDir, 'dist');
    const distIndex = path.join(demoDistDir, 'index.html');

    fs.mkdirSync(uiSrcDir, { recursive: true });
    fs.mkdirSync(demoDistDir, { recursive: true });

    // Missing dist index is stale
    expect(isDemoBuildStale({ demoDistIndexPath: distIndex, uiSrcDir, demoDir })).toBe(true);

    const uiFile = path.join(uiSrcDir, 'Button.tsx');
    const demoFile = path.join(demoDir, 'index.html');
    fs.writeFileSync(uiFile, 'export const a = 1;', 'utf8');
    fs.writeFileSync(demoFile, '<html></html>', 'utf8');
    fs.writeFileSync(distIndex, '<html>built</html>', 'utf8');

    const tOld = new Date('2026-04-01T00:00:00Z');
    const tBuilt = new Date('2026-04-02T00:00:00Z');
    const tNew = new Date('2026-04-03T00:00:00Z');

    fs.utimesSync(uiFile, tOld, tOld);
    fs.utimesSync(demoFile, tOld, tOld);
    fs.utimesSync(distIndex, tBuilt, tBuilt);
    expect(isDemoBuildStale({ demoDistIndexPath: distIndex, uiSrcDir, demoDir })).toBe(false);

    // Newer UI file triggers rebuild
    fs.utimesSync(uiFile, tNew, tNew);
    expect(isDemoBuildStale({ demoDistIndexPath: distIndex, uiSrcDir, demoDir })).toBe(true);

    // Reset UI file, touch demo source file -> triggers rebuild
    fs.utimesSync(uiFile, tOld, tOld);
    fs.utimesSync(demoFile, tNew, tNew);
    expect(isDemoBuildStale({ demoDistIndexPath: distIndex, uiSrcDir, demoDir })).toBe(true);
  });

  it('derives next and previous minor versions from workspace semver', () => {
    expect(deriveMockVersions('1.2.0')).toEqual({
      currentVersion: '1.2.0',
      nextMinorVersion: '1.3.0',
      previousMinorVersion: '1.1.0',
    });
    expect(deriveMockVersions('2.0.4')).toEqual({
      currentVersion: '2.0.4',
      nextMinorVersion: '2.1.0',
      previousMinorVersion: '1.0.0',
    });
  });
});

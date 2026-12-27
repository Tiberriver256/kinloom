import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '../../../..');
const TOKENS_CSS_PATH = join(REPO_ROOT, 'packages/tokens/kinloom.css');
const UI_SRC_DIR = join(REPO_ROOT, 'packages/ui/src');

function collectModuleCssFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectModuleCssFiles(fullPath, out);
    } else if (entry.name.endsWith('.module.css')) {
      out.push(fullPath);
    }
  }
  return out.sort();
}

describe('semantic geometry tokens & CSS module hygiene (#100)', () => {
  it('defines canonical radius, control height, and border width tokens in packages/tokens/kinloom.css', () => {
    const css = readFileSync(TOKENS_CSS_PATH, 'utf8');
    const requiredTokens = [
      '--radius-control: 4px;',
      '--radius-pill: 9999px;',
      '--radius-sheet: 12px;',
      '--control-height-min-pointer: 24px;',
      '--control-height-sm: 32px;',
      '--control-height-md: 36px;',
      '--control-height-touch: 44px;',
      '--border-width-thin: 1px;',
      '--border-width-emphasis: 2px;',
    ];

    for (const tokenDecl of requiredTokens) {
      expect(css, `Expected ${tokenDecl} in packages/tokens/kinloom.css`).toContain(tokenDecl);
    }
  });

  it('has zero hardcoded pixel border-radius literals in packages/ui/src/**/*.module.css', () => {
    const files = collectModuleCssFiles(UI_SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        const match = line.match(/border-(?:(?:top|bottom)-(?:left|right)-)?radius\s*:\s*([^;]+);/);
        if (match?.[1] && /\b\d+(?:\.\d+)?px\b/.test(match[1])) {
          violations.push(`${relative(REPO_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations, 'Hardcoded pixel border-radius literals found').toEqual([]);
  });

  it('has zero fractional border or outline widths in packages/ui/src/**/*.module.css', () => {
    const files = collectModuleCssFiles(UI_SRC_DIR);
    const violations: string[] = [];

    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/(?:border|outline)[^:]*:\s*[^;]*\b\d+\.\d+px\b/.test(line)) {
          violations.push(`${relative(REPO_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations, 'Fractional border/outline widths found').toEqual([]);
  });

  it('has zero raw hex color literals in packages/ui/src/**/*.module.css', () => {
    const files = collectModuleCssFiles(UI_SRC_DIR);
    const violations: string[] = [];

    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/#[0-9a-fA-F]{3,8}\b/.test(line)) {
          violations.push(`${relative(REPO_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations, 'Raw hex color literals found').toEqual([]);
  });

  it('unifies modal, floating-bar, and form control surfaces onto --radius-control', () => {
    const expectedControlRadiusFiles = [
      'packages/ui/src/styles/Controls.module.css',
      'packages/ui/src/styles/Overlays.module.css',
      'packages/ui/src/components/CanvasSurfacePrimitives.module.css',
      'packages/ui/src/components/GlobalSearchModal.module.css',
      'packages/ui/src/components/ExplorerTopBar.module.css',
      'packages/ui/src/components/tree/TreeToolbar.module.css',
      'packages/ui/src/pages/IndexPage.module.css',
      'packages/ui/src/pages/PlacesIndexPage.module.css',
      'packages/ui/src/pages/MapPage.module.css',
      'packages/ui/src/pages/TreePage.module.css',
      'packages/ui/src/pages/KinshipPage.module.css',
    ];

    for (const relPath of expectedControlRadiusFiles) {
      const css = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(css, `Expected ${relPath} to consume var(--radius-control)`).toContain('var(--radius-control)');
    }
  });

  it('enforces var(--control-height-min-pointer) across desktop pointer controls without inflating dock height or breaking chip baselines', () => {
    const controlsCss = readFileSync(join(REPO_ROOT, 'packages/ui/src/styles/Controls.module.css'), 'utf8');
    const personCss = readFileSync(join(REPO_ROOT, 'packages/ui/src/pages/PersonPage.module.css'), 'utf8');
    const dockCss = readFileSync(
      join(REPO_ROOT, 'packages/ui/src/plugins/narrativeAudioPlugin.module.css'),
      'utf8'
    );
    const primitivesCss = readFileSync(
      join(REPO_ROOT, 'packages/ui/src/components/ArchivalPrimitives.module.css'),
      'utf8'
    );

    const controlsBeforeMobile = controlsCss.split('@media (max-width: 768px)')[0] ?? '';
    expect(controlsBeforeMobile).toMatch(
      /\.pill-btn,\s*:global\(\.ink-link-btn\),[\s\S]*?:global\(\.pronunciation-variant-btn\)[\s\S]*?\{[^}]*min-height:\s*var\(--control-height-min-pointer\);/
    );
    expect(controlsBeforeMobile).toMatch(
      /:global\(\.person-family-chip\)\s*\{[^}]*min-height:\s*var\(--control-height-min-pointer\);[^}]*align-items:\s*baseline;/
    );

    expect(personCss).toMatch(
      /\.person-family-disclosure-toggle\s*\{[^}]*min-height:\s*var\(--control-height-min-pointer\);/
    );
    const personMobileCss = personCss.split('@media (max-width: 768px)')[1] ?? '';
    expect(personMobileCss).toMatch(
      /\.person-family-disclosure-toggle\s*\{[^}]*min-height:\s*var\(--control-height-touch\);/
    );
    expect(personMobileCss).not.toMatch(/\.person-family-disclosure-toggle\s*\{[^}]*flex-wrap:\s*nowrap;/);
    expect(personMobileCss).not.toMatch(
      /\.person-family-disclosure-title\s*\{[^}]*text-overflow:\s*ellipsis;/
    );
    expect(personCss).toMatch(
      /\.person-family-chip\s*\{[^}]*align-items:\s*baseline;[^}]*min-height:\s*var\(--control-height-min-pointer\);/
    );
    expect(personCss).not.toMatch(
      /\.person-family-disclosure-panel\s+\.person-family-chip\s*\{[^}]*padding:\s*0;/
    );

    const dockBeforeMobile = dockCss.split('@media (max-width: 768px)')[0] ?? '';
    expect(dockBeforeMobile).toMatch(/\.narrative-audio-dock-progress-wrap\s*\{[^}]*height:\s*4px;/);
    expect(dockBeforeMobile).not.toMatch(
      /\.narrative-audio-dock-progress-wrap\s*\{[^}]*min-height:\s*var\(--control-height-min-pointer\);/
    );
    expect(dockBeforeMobile).toMatch(
      /\.narrative-audio-dock-progress-wrap::before\s*\{[^}]*top:\s*calc\(4px - var\(--control-height-min-pointer\)\);[^}]*bottom:\s*0;/
    );
    expect(dockBeforeMobile).toMatch(
      /\.narrative-audio-dock-progress-wrap \.narrative-audio-scrub-input\s*\{[^}]*height:\s*var\(--control-height-min-pointer\);/
    );
    expect(dockBeforeMobile).toMatch(
      /\.narrative-audio-dock-link\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*min-height:\s*var\(--control-height-min-pointer\);[^}]*vertical-align:\s*baseline;/
    );

    expect(primitivesCss).toMatch(
      /\.archival-tag-remove\s*\{[^}]*min-inline-size:\s*var\(--control-height-min-pointer\);[^}]*min-block-size:\s*var\(--control-height-min-pointer\);/
    );
    expect(primitivesCss).not.toMatch(/\.archival-tag-remove\s*\{[^}]*\b20px\b/);
  });
});

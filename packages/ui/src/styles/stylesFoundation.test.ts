import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const STYLES_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(STYLES_DIR, '../../../..');

function readRepoFile(relPath: string): string {
  return readFileSync(join(REPO_ROOT, relPath), 'utf8');
}

describe('global CSS, typography, color-scheme, motion & overlay high-craft foundation', () => {
  it('defines metric-matched @font-face fallbacks, antialiased body smoothing, scrollbar-gutter, and select/option dark surfaces in base.css', () => {
    const baseCss = readRepoFile('packages/ui/src/styles/base.css');
    const tokensJson = readRepoFile('packages/tokens/kinloom.tokens.json');
    const kinloomCss = readRepoFile('packages/tokens/kinloom.css');

    expect(baseCss).toContain('font-family: "Newsreader Fallback"');
    expect(baseCss).toContain('font-family: "Kinloom UI Fallback"');
    expect(baseCss).toContain('font-family: "IBM Plex Mono Fallback"');
    expect(baseCss).toContain('size-adjust:');
    expect(baseCss).toContain('ascent-override:');
    expect(baseCss).toContain('descent-override:');
    expect(baseCss).toContain('line-gap-override: 0%;');

    expect(tokensJson).toContain('Newsreader Fallback');
    expect(tokensJson).toContain('Kinloom UI Fallback');
    expect(tokensJson).toContain('IBM Plex Mono Fallback');
    expect(kinloomCss).toContain('Newsreader Fallback');

    expect(baseCss).toContain('scrollbar-gutter: stable;');
    expect(baseCss).not.toContain('both-edges');
    expect(baseCss).toContain('color-scheme: light;');
    expect(baseCss).toContain('color-scheme: dark;');
    expect(baseCss).toContain('-webkit-font-smoothing: antialiased;');

    expect(baseCss).toContain('text-wrap: balance;');
    expect(baseCss).toContain('text-wrap: pretty;');
    expect(baseCss).toContain('select option');
    expect(baseCss).toContain('background-color: var(--surface-card);');
    expect(baseCss).toContain('touch-action: manipulation;');
  });

  it('aligns uppercase eyebrow and badge punctuation with OpenType case and cpsp features in archival.css, Controls.module.css, and Citations.module.css', () => {
    const archivalCss = readRepoFile('packages/ui/src/styles/archival.css');
    const controlsCss = readRepoFile('packages/ui/src/styles/Controls.module.css');
    const citationsCss = readRepoFile('packages/ui/src/styles/Citations.module.css');

    const caseCpspPattern = /font-feature-settings:\s*"case" 1,\s*"cpsp" 1;/;
    expect(archivalCss).toMatch(caseCpspPattern);
    expect(controlsCss).toMatch(caseCpspPattern);
    expect(citationsCss).toMatch(caseCpspPattern);
  });

  it('enforces zero transition: all, zero bare :focus, fine-pointer :hover guards, tactile :active scale, and non-spatial prefers-reduced-motion fades', () => {
    const ownedStyleFiles = [
      'packages/ui/src/styles/base.css',
      'packages/ui/src/styles/archival.css',
      'packages/ui/src/styles/Controls.module.css',
      'packages/ui/src/styles/Overlays.module.css',
      'packages/ui/src/styles/Layout.module.css',
      'packages/ui/src/styles/Citations.module.css',
      'packages/ui/src/styles/FolioMarginalia.module.css',
      'packages/ui/src/styles/print.css',
    ];

    for (const relPath of ownedStyleFiles) {
      const css = readRepoFile(relPath);
      expect(css, `${relPath} must not use transition: all`).not.toMatch(/transition\s*:\s*all\b/);
      expect(css, `${relPath} must not use bare :focus selector`).not.toMatch(/:focus(?!-visible|-within)\b/);
    }

    const controlsCss = readRepoFile('packages/ui/src/styles/Controls.module.css');
    expect(controlsCss).toContain('@media (hover: hover) and (pointer: fine)');
    expect(controlsCss).toContain('transform: scale(0.97);');
    expect(controlsCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(controlsCss).toContain('transform: none;');

    const baseCss = readRepoFile('packages/ui/src/styles/base.css');
    const reducedBlock = baseCss.slice(baseCss.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reducedBlock).toContain(
      'transition-property: opacity, color, background-color, border-color, outline-color, fill, stroke;'
    );
    expect(reducedBlock).not.toContain('transition-duration: 0.01ms');
  });

  it('positions desktop modals at ~43% optical center via collapsible 38:62 flex spacers and enforces overscroll-behavior: contain', () => {
    const overlaysCss = readRepoFile('packages/ui/src/styles/Overlays.module.css');
    expect(overlaysCss).toContain('@media (min-width: 769px) and (min-height: 720px)');
    expect(overlaysCss).toContain('flex: 38 1 0px;');
    expect(overlaysCss).toContain('flex: 62 1 0px;');
    expect(overlaysCss).toContain('overscroll-behavior: contain;');
    expect(overlaysCss).toContain('background-clip: padding-box;');
  });

  it('declares light, dark, and default fallback theme-color meta tags and variable Newsreader weight axis in demo and worker SPA index.html', () => {
    for (const htmlPath of ['examples/demo/index.html', 'scripts/worker-spa/index.html']) {
      const html = readRepoFile(htmlPath);
      expect(html).toContain('name="theme-color" content="#F5EFE2" media="(prefers-color-scheme: light)"');
      expect(html).toContain('name="theme-color" content="#171614" media="(prefers-color-scheme: dark)"');
      expect(html).toContain('<meta name="theme-color" content="#F5EFE2" />');
      expect(html).toContain('Newsreader:ital,opsz,wght@0,6..72,300..700;1,6..72,400&display=optional');
    }
  });

  it('implements progressive-enhancement craft rules (text-box trim, hanging-punctuation, dark-mode weight stepping, Display P3 focus, squircles, interpolate-size, fine-pointer overscroll, tap highlight, autofill, and pure-CSS table scroll shadows)', () => {
    const baseCss = readRepoFile('packages/ui/src/styles/base.css');

    expect(baseCss).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(baseCss).toContain('text-box: trim-both cap alphabetic;');
    expect(baseCss).toContain('hanging-punctuation: first;');
    expect(baseCss).toContain('font-weight: 380;');
    expect(baseCss).toContain('@supports (corner-shape: squircle)');
    expect(baseCss).toContain('corner-shape: squircle;');
    expect(baseCss).toContain('@media (color-gamut: p3)');
    expect(baseCss).toContain('--action-focus: oklch(');
    expect(baseCss).toContain('@supports (interpolate-size: allow-keywords)');
    expect(baseCss).toContain('interpolate-size: allow-keywords;');
    expect(baseCss).toContain('@media (pointer: fine)');
    expect(baseCss).toContain('overscroll-behavior: none;');
    expect(baseCss).toContain('-webkit-tap-highlight-color:');
    expect(baseCss).toContain(':autofill');
    expect(baseCss).toContain(':-webkit-autofill');
    expect(baseCss).toContain('background-attachment: local, local, scroll, scroll;');

    for (const tableCssPath of [
      'packages/ui/src/plugins/openFinance/OpenFinance.module.css',
      'packages/ui/src/plugins/observabilityStats/ObservabilityStats.module.css',
      'packages/ui/src/pages/admin/AdminNavShell.module.css',
      'packages/ui/src/pages/admin/SiteUpdatesSection.module.css',
      'packages/ui/src/pages/admin/SystemDiagnosticsSection.module.css',
      'packages/ui/src/components/wiki/WikiPanels.module.css',
    ]) {
      const tableCss = readRepoFile(tableCssPath);
      expect(tableCss, `${tableCssPath} must declare pure-CSS scroll shadows`).toContain(
        'background-attachment: local, local, scroll, scroll;'
      );
    }
  });
});

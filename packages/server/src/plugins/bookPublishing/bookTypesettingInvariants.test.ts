import fs from 'node:fs';
import path from 'node:path';
import {
  compileArchive,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { typographize } from './bookFormatting.js';
import { formatBranchLegendLabel } from './bookPlates.js';
import { buildBookInteriorCss } from './bookStyles.js';
import { compileArchivalBook } from './compiler.js';
import { computeInteriorGeometry } from './geometry.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const DEMO_DATA_DIR = path.join(REPO_ROOT, 'examples', 'demo', 'data');

function loadDemoBundle() {
  const read = (f: string) => fs.readFileSync(path.join(DEMO_DATA_DIR, f), 'utf8');
  const siteConfig = parseKinloomConfigYaml(read('kinloom.config.yaml'));
  const compiled = compileArchive({
    siteConfig,
    mode: 'private',
    people: parsePeopleYaml(read('people.yaml')),
    places: parsePlacesYaml(read('places.yaml')),
    sources: parseSourcesYaml(read('sources.yaml')),
    kinship: parseKinshipYaml(read('kinship.yaml')),
    events: parseEventsYaml(read('events.yaml')),
    media: parseMediaYaml(read('media.yaml')),
    narratives: parseNarrativesYaml(read('narratives.yaml')),
    generatedAt: '2026-11-30T12:00:00.000Z',
    referenceYear: 2026,
  });
  return { bundle: compiled.bundle, siteConfig };
}

describe('Bringhurst Classical Book Typesetting, Trim Geometry & Print CSS Invariants', () => {
  it('formats prose quotes, primes, coordinates, URLs/DOIs, en/em-dashes, and ellipses cleanly', () => {
    const raw =
      'At 5\' 10" near 39° 48\' 00" N, he wrote "Liberty & Union" (1861-1865, pp. 14-19) -- see https://doi.org/10.1000/182-99...';
    const out = typographize(raw);

    // Preserves height/coordinate straight primes and URLs intact
    expect(out).toContain(`5' 10"`);
    expect(out).toContain(`39° 48' 00" N`);
    expect(out).toContain('https://doi.org/10.1000/182-99');

    // Curly quotes, en-dashes on ranges, em-dash, and single U+2026 ellipsis
    expect(out).toContain('“Liberty & Union”');
    expect(out).toContain('1861–1865');
    expect(out).toContain('—');
    expect(out).toContain('…');
    expect(out).not.toContain('--');
    expect(out).not.toContain('...');
  });

  it('strips parenthetical year spans from SVG plate legends instead of slicing mid-year', () => {
    expect(formatBranchLegendLabel('Lincoln Line (1622–1985)', 24)).toBe('Lincoln Line');
    expect(formatBranchLegendLabel('Hanks & Johnston Line (1725–1861)', 24)).toBe('Hanks & Johnston Line');
    expect(
      formatBranchLegendLabel('Extraordinarily Long Colonial Virginia & Kentucky Lineage Branch', 22)
    ).toMatch(/…$/);
    expect(formatBranchLegendLabel('Lincoln Line (1622–1985)', 18).includes('(1622')).toBe(false);
  });

  it('enforces Bringhurst indent-or-margin exclusivity, asymmetric recto/verso gutters, and clean Place Index across 6x9 Trade & 8.5x11 Quarto', () => {
    const { bundle, siteConfig } = loadDemoBundle();

    for (const trimPreset of ['trade-6x9', 'quarto-8.5x11'] as const) {
      const geom = computeInteriorGeometry({
        trimPreset,
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        interiorPageCount: 112,
      });
      const css = buildBookInteriorCss(geom, false);

      // Nitpick #15: flush-left opening paragraph, 1.35em indent on consecutive paragraphs with margin-top: 0
      expect(css).toContain('.bio-para {\n      margin: 0;\n      text-indent: 0;');
      expect(css).toContain('.bio-para + .bio-para {\n      margin-top: 0;\n      text-indent: 1.35em;');
      expect(css).toContain('.bio-para-opening');

      // Asymmetric binding gutter > fore-edge margin mirrored across .is-recto and .is-verso
      const rectoMatch =
        /\.book-page\.is-recto\s*\{\s*padding:\s*([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in/.exec(css);
      const versoMatch =
        /\.book-page\.is-verso\s*\{\s*padding:\s*([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in/.exec(css);
      expect(rectoMatch).not.toBeNull();
      expect(versoMatch).not.toBeNull();
      const rectoOuter = Number(rectoMatch![2]);
      const rectoInner = Number(rectoMatch![4]);
      const versoInner = Number(versoMatch![2]);
      const versoOuter = Number(versoMatch![4]);
      expect(rectoInner).toBeGreaterThan(rectoOuter);
      expect(versoInner).toBe(rectoInner);
      expect(versoOuter).toBe(rectoOuter);

      const doc = compileArchivalBook({
        bundle,
        siteConfig,
        options: {
          trimPreset,
          generatedAtIso: '2026-11-30T12:00:00.000Z',
          referenceYear: 2026,
        },
      });

      // Even hardcover page count >= 24, display pages suppress running heads, TOC uses tabular folios
      expect(doc.pages.length % 2).toBe(0);
      expect(doc.pages.length).toBeGreaterThanOrEqual(24);
      for (const p of doc.pages) {
        if (
          p.kind === 'half-title' ||
          p.kind === 'frontispiece' ||
          p.kind === 'title' ||
          p.kind === 'copyright' ||
          p.kind === 'dedication' ||
          p.kind === 'chapter-opener' ||
          p.kind === 'colophon'
        ) {
          expect(p.suppressRunningHead).toBe(true);
        }
      }

      // Pedigree SVG legends contain zero sliced "(1622–198" artifacts
      expect(doc.interiorHtml).not.toContain('(1622–198…');
      expect(doc.interiorHtml).not.toContain('(1622–198<');

      // Place Index strips both ", United States" and ", USA" consistently
      const placeIndexPages = doc.pages.filter(
        (p) =>
          p.kind === 'index' && (p.heading.includes('Place') || p.htmlContent?.includes('Historic Places'))
      );
      expect(placeIndexPages.length).toBeGreaterThan(0);
      for (const idxPg of placeIndexPages) {
        expect(idxPg.htmlContent ?? '').not.toContain(', USA<');
        expect(idxPg.htmlContent ?? '').not.toContain(', United States<');
      }
    }
  });

  it('guarantees dark-mode-safe ink-on-paper custom properties and Bringhurst indentation in print.css', () => {
    const printCssPath = path.join(REPO_ROOT, 'packages/ui/src/styles/print.css');
    const printCss = fs.readFileSync(printCssPath, 'utf8');

    expect(printCss).toContain('@page :left');
    expect(printCss).toContain('@page :right');
    expect(printCss).toMatch(/:root\[data-theme=['"]dark['"]\]/);
    expect(printCss).toContain('--surface-canvas: #ffffff;');
    expect(printCss).toContain('--text-primary: #14171c;');
    expect(printCss).toContain('text-indent: 1.35em;');
    expect(printCss).toContain('margin-top: 0;');
    expect(printCss).not.toContain('transition: all');
  });
});

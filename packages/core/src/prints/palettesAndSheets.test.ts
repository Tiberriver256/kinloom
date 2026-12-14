import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';
import {
  ARCHIVAL_WALL_PRINT_PALETTES,
  ARCHIVAL_WALL_PRINT_PRESETS,
  ARCHIVAL_WALL_PRINT_SIZES,
  type ArchivalWallPrintPalette,
  type ArchivalWallPrintSize,
  buildEmbeddedFontFaceCss,
  type EmbeddedWallPrintFontFace,
  embedWallPrintFontsInSvg,
  getArchivalWallPrintPaletteTheme,
  preparePrintArchive,
  renderArchivalWallPrint,
} from './index.js';

function srgbToLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = srgbToLuminance(fg);
  const l2 = srgbToLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Archival Wall Prints — Multi-Palette Contrast, Sheet Sizes, & Cartographic Precision', () => {
  it('enforces WCAG AA (>= 4.5:1) contrast across Parchment, Nocturne, and Blueprint palette tokens and branch swatches', () => {
    for (const meta of ARCHIVAL_WALL_PRINT_PALETTES) {
      const theme = getArchivalWallPrintPaletteTheme(meta.id);
      const surfaces = [theme.plotBg, theme.cardBg, theme.panelBg];

      for (const bg of surfaces) {
        expect(contrastRatio(theme.ink, bg), `${meta.id} ink vs ${bg}`).toBeGreaterThanOrEqual(7.0);
        expect(
          contrastRatio(theme.inkSecondary, bg),
          `${meta.id} inkSecondary vs ${bg}`
        ).toBeGreaterThanOrEqual(5.5);
        expect(contrastRatio(theme.inkMuted, bg), `${meta.id} inkMuted vs ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.accent, bg), `${meta.id} accent vs ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.rubric, bg), `${meta.id} rubric vs ${bg}`).toBeGreaterThanOrEqual(4.5);
      }

      for (const [idx, swatch] of theme.branchSwatches.entries()) {
        expect(
          contrastRatio(swatch.main, theme.plotBg),
          `${meta.id} branch[${idx}] main vs plotBg`
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(swatch.main, theme.cardBg),
          `${meta.id} branch[${idx}] main vs cardBg`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('renders all 5 plates across all 3 palettes and all 6 sheet sizes (including 18x24 and A2) with true viewBox aspect ratios and passe-partout framing', () => {
    const demoPath = path.resolve(process.cwd(), 'examples/demo/public/data/archive.json');
    const demoBundle = JSON.parse(fs.readFileSync(demoPath, 'utf8')) as ArchiveBundle;
    const prepared = preparePrintArchive(demoBundle, {
      archiveTitle: 'The Lincoln & Todd Family Archive',
    });

    const allPalettes: readonly ArchivalWallPrintPalette[] = ['parchment', 'nocturne', 'blueprint'];
    const allSizes = Object.keys(ARCHIVAL_WALL_PRINT_SIZES) as ArchivalWallPrintSize[];

    for (const presetMeta of ARCHIVAL_WALL_PRINT_PRESETS) {
      for (const palette of allPalettes) {
        const res = renderArchivalWallPrint(demoBundle, {
          preset: presetMeta.id,
          palette,
          preparedArchive: prepared,
        });
        expect(res.palette).toBe(palette);
        expect(res.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
        expect(res.svg.trim().endsWith('</svg>')).toBe(true);
      }

      for (const size of allSizes) {
        const spec = ARCHIVAL_WALL_PRINT_SIZES[size];
        const res = renderArchivalWallPrint(demoBundle, {
          preset: presetMeta.id,
          size,
          preparedArchive: prepared,
        });

        expect(res.widthPx).toBe(spec.widthPx);
        expect(res.heightPx).toBe(spec.heightPx);
        expect(res.physicalSize).toBe(size);

        // Root SVG viewBox aspect ratio must always match output widthPx / heightPx (zero transparent letterboxing)
        const vbMatch = res.svg.match(/<svg\b[^>]*\bviewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/);
        expect(vbMatch).not.toBeNull();
        const vbW = Number(vbMatch?.[1]);
        const vbH = Number(vbMatch?.[2]);
        expect(Math.abs(vbW / vbH - spec.widthPx / spec.heightPx)).toBeLessThan(0.01);

        if (presetMeta.id === 'celestial-astrolabe') {
          expect(res.svg).toContain(`VECTOR ARCHIVAL EDITION · ${spec.widthPx} × ${spec.heightPx} PX`);
        }
      }
    }

    // Verify 44% top / 56% bottom classical museum passe-partout optical balance on cross-aspect mount
    const mattedAstrolabe = renderArchivalWallPrint(demoBundle, {
      preset: 'celestial-astrolabe',
      size: '24x36',
      palette: 'blueprint',
      preparedArchive: prepared,
    });
    const nestedMatch = mattedAstrolabe.svg.match(
      /<svg x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" viewBox="0 0 3000 3000">/
    );
    expect(nestedMatch).not.toBeNull();
    const openY = Number(nestedMatch?.[2]);
    const openH = Number(nestedMatch?.[4]);
    const bottomMargin = 3600 - (openY + openH);
    expect(openY).toBeGreaterThan(200);
    expect(bottomMargin).toBeGreaterThan(openY);
    expect(mattedAstrolabe.svg).toContain('PLATE III · THE LINCOLN &amp; TODD FAMILY ARCHIVE');
  });

  it('labels every North American corridor band on Lincoln Space–Time Tapestry (including INDIANA & ILLINOIS) and preserves focal lifespans & clean marginalia ellipses', () => {
    const demoPath = path.resolve(process.cwd(), 'examples/demo/public/data/archive.json');
    const demoBundle = JSON.parse(fs.readFileSync(demoPath, 'utf8')) as ArchiveBundle;
    const prepared = preparePrintArchive(demoBundle, {
      archiveTitle: 'The Lincoln & Todd Family Archive',
    });
    const tapestry = renderArchivalWallPrint(demoBundle, {
      preset: 'spacetime-tapestry',
      archiveTitle: 'The Lincoln & Todd Family Archive',
      preparedArchive: prepared,
    });

    const northAmericanBands = prepared.placeBands.filter((b) => b.centroid && b.centroid.lng < -50);
    expect(northAmericanBands.length).toBeGreaterThanOrEqual(7);
    for (const band of northAmericanBands) {
      expect(tapestry.svg, `Expected corridor map label for ${band.roman} (${band.title})`).toContain(
        `${band.roman}·`
      );
    }
    expect(tapestry.svg).toContain('·INDIANA');
    expect(tapestry.svg).toContain('·ILLINOIS');

    // Long hyphenated focal union names keep intact lifespans in TAPESTRY KEY & THREADS
    // and Canterbury Roll marginalia never emits four-dot "Jr.…" truncation
    const place: Place = {
      id: 'pl_1',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Michigan',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
      photo_url: null,
      photo_caption: null,
    };
    const people: Person[] = [
      {
        id: 'p_1',
        slug: 'catherine',
        full_name: 'Catherine Elizabeth van der Berg-Alder',
        given_name: 'Catherine',
        surname: 'Berg-Alder',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '1825~',
        death_edtf: '1883?',
        birth_year: 1825,
        death_year: 1883,
        portrait_url: null,
        thumb_url: null,
        event_count: 8,
        primary_place_id: 'pl_1',
      },
      {
        id: 'p_2',
        slug: 'hendrikus',
        full_name: 'Hendrikus Johannes VanderBilt-Oakwood',
        given_name: 'Hendrikus',
        surname: 'VanderBilt-Oakwood',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'spouse',
        birth_edtf: '1822',
        death_edtf: '1890',
        birth_year: 1822,
        death_year: 1890,
        portrait_url: null,
        thumb_url: null,
        event_count: 6,
        primary_place_id: 'pl_1',
      },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'ev_jr',
        title: 'Charter Recorded',
        scope: 'family',
        event_kind: 'point_event',
        category: 'family_milestone',
        edtf_date: '1855',
        place_id: 'pl_1',
        summary:
          'Following the township survey along Rush Creek, the deed was witnessed in court by Capt. Thomas Hendrickson Jr. on behalf of the entire Dutch settlement.',
        severity_rank: 5,
        participants: [{ person_id: 'p_1', role: 'principal' }],
        sources: [],
        display_date: '1855',
        year: 1855,
        time_min: 1855,
        time_max: 1855,
      },
    ];
    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: { people: 2, living_redacted: 0, events: 1, residence_spans: 0, places: 1, sources: 0 },
      },
      people,
      events,
      residence_spans: [],
      places: [place],
      place_ancestors: {},
      kinship: [{ from: 'p_1', to: 'p_2', relation: 'spouse' }],
      sources: [],
    };

    const tapLong = renderArchivalWallPrint(bundle, { preset: 'spacetime-tapestry' });
    expect(tapLong.svg).toContain('(c.\u00A01825–c.\u00A01883)');
    expect(tapLong.svg).toContain('(1822–1890)');

    const rollJr = renderArchivalWallPrint(bundle, { preset: 'canterbury-roll' });
    expect(rollJr.svg).not.toContain('.…');

    const emptyBlueprint = renderArchivalWallPrint(
      {
        ...bundle,
        meta: { ...bundle.meta, counts: { ...bundle.meta.counts, people: 0 } },
        people: [],
        kinship: [],
        events: [],
      },
      { preset: 'braided-lithograph', palette: 'blueprint' }
    );
    expect(emptyBlueprint.palette).toBe('blueprint');
    expect(emptyBlueprint.svg).toContain('#0D2B45');
  });

  it('injects embedded @font-face WOFF2 defs cleanly into exported SVGs without altering raw previews', () => {
    const sampleFonts: readonly EmbeddedWallPrintFontFace[] = [
      { family: 'Newsreader', weight: '400 700', style: 'normal', woff2Base64: 'd09GMgAB' },
      { family: 'Newsreader', weight: 400, style: 'italic', woff2Base64: 'd09GMgAC' },
      { family: 'IBM Plex Mono', weight: 600, woff2Base64: 'd09GMgAD' },
    ];

    const css = buildEmbeddedFontFaceCss(sampleFonts);
    expect(css).toContain(
      "@font-face{font-family:'Newsreader';font-style:normal;font-weight:400 700;font-display:block;src:url(data:font/woff2;base64,d09GMgAB) format('woff2');}"
    );
    expect(css).toContain("font-family:'Newsreader';font-style:italic;font-weight:400;");
    expect(css).toContain("font-family:'IBM Plex Mono';font-style:normal;font-weight:600;");

    const rawSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect /></svg>';
    const embedded = embedWallPrintFontsInSvg(rawSvg, sampleFonts);
    expect(embedded).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 100">\n {2}<defs><style>@font-face\{/
    );
    expect(embedded).not.toContain('<![CDATA[');
    expect(embedded).toContain('<rect /></svg>');

    // Edge cases: empty list, non-SVG string, invalid/empty entries, unsafe chars stripped
    expect(embedWallPrintFontsInSvg(rawSvg, [])).toBe(rawSvg);
    expect(embedWallPrintFontsInSvg('<div>not svg</div>', sampleFonts)).toBe('<div>not svg</div>');
    expect(embedWallPrintFontsInSvg(rawSvg, [{ family: '  ', weight: 400, woff2Base64: 'd09GMg==' }])).toBe(
      rawSvg
    );
    const sanitized = buildEmbeddedFontFaceCss([
      { family: "News&<reader>';{}", weight: 'abc', woff2Base64: 'd09GMg==!@#' },
    ]);
    expect(sanitized).toContain("font-family:'Newsreader';");
    expect(sanitized).not.toContain('&');
    expect(sanitized).toContain('font-weight:400;');
    expect(sanitized).toContain('data:font/woff2;base64,d09GMg==');
  });
});

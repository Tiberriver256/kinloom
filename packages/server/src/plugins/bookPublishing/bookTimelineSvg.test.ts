import { type Person, PersonSchema, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { renderBookTimelineSvg, resolveOverviewMilestoneCount } from './bookTimelineSvg.js';
import { BOOK_TRIM_PRESET_IDS, type BookTrimPresetId } from './types.js';

function makePerson(overrides: {
  id: string;
  full_name: string;
  given_name?: string;
  surname?: string;
  birth_edtf?: string;
  death_edtf?: string;
  branch?: string;
  lineage_group?: string;
}): Person {
  const parts = overrides.full_name.trim().split(/\s+/);
  const given = overrides.given_name ?? parts.slice(0, -1).join(' ') ?? overrides.full_name;
  const surname = overrides.surname ?? (parts.length > 1 ? (parts[parts.length - 1] ?? '') : '');
  const birthYearMatch = /(\d{4})/.exec(overrides.birth_edtf ?? '');
  const deathYearMatch = /(\d{4})/.exec(overrides.death_edtf ?? '');
  return PersonSchema.parse({
    id: overrides.id,
    slug: overrides.id,
    full_name: overrides.full_name,
    given_name: given || overrides.full_name,
    surname,
    birth_edtf: overrides.birth_edtf ?? '',
    death_edtf: overrides.death_edtf ?? '',
    birth_year: birthYearMatch?.[1] ? Number(birthYearMatch[1]) : null,
    death_year: deathYearMatch?.[1] ? Number(deathYearMatch[1]) : null,
    branch: overrides.branch,
    lineage_group: overrides.lineage_group ?? 'direct',
    event_count: 1,
    primary_place_id: null,
  });
}

const SAMPLE_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Gilman Family Archive',
    familyName: 'Gilman',
    gedcomSourceName: 'GILMAN_ARCHIVE',
  },
  branches: [
    {
      id: 'gilman',
      label: 'Gilman Colonial Line (1559–1881)',
      surnames: ['Gilman'],
      lineageGroups: ['gilman'],
    },
    {
      id: 'clark',
      label: 'Clark Hingham Line (1612–1790)',
      surnames: ['Clark'],
      lineageGroups: ['clark'],
    },
    {
      id: 'maverick',
      label: 'Maverick Maritime Line (1602–1820)',
      surnames: ['Maverick'],
      lineageGroups: ['maverick'],
    },
    {
      id: 'folsom',
      label: 'Folsom Exeter Line (1615–1845)',
      surnames: ['Folsom'],
      lineageGroups: ['folsom'],
    },
  ],
});

const NORDIC_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Fostrom & Shogren Archive',
    familyName: 'Fostrom',
    gedcomSourceName: 'FOSTROM_ARCHIVE',
  },
  branches: [
    {
      id: 'fostrom',
      label: 'Fostrom Homestead Line (1740–1965)',
      surnames: ['Fostrom', 'Nystrom'],
      lineageGroups: ['fostrom'],
    },
    {
      id: 'shogren',
      label: 'Shogren Västergötland Line (1760–1975)',
      surnames: ['Shogren', 'Sjogren'],
      lineageGroups: ['shogren'],
    },
  ],
});

function buildOverlappingCohort(count: number): readonly Person[] {
  const branches = ['gilman', 'clark', 'maverick', 'folsom'] as const;
  const surnames = ['Gilman', 'Clark', 'Maverick', 'Folsom'] as const;
  return Array.from({ length: count }, (_, idx) => {
    const branchIdx = idx % branches.length;
    const surname = surnames[branchIdx] ?? 'Gilman';
    const branch = branches[branchIdx] ?? 'gilman';
    const birthYear = 1805 + idx * 2;
    const deathYear = birthYear + 72;
    return makePerson({
      id: `p-${idx + 1}`,
      full_name: `Ancestor ${idx + 1} ${surname}`,
      given_name: `Ancestor ${idx + 1}`,
      surname,
      birth_edtf: String(birthYear),
      death_edtf: String(deathYear),
      branch,
      lineage_group: branch,
    });
  });
}

describe('resolveOverviewMilestoneCount', () => {
  it('returns trim-specific rectangular grid counts across all 6 presets and default', () => {
    expect(resolveOverviewMilestoneCount('quarto-8.5x11')).toBe(12);
    expect(resolveOverviewMilestoneCount('trade-6x9')).toBe(8);
    expect(resolveOverviewMilestoneCount('small-9x7-landscape')).toBe(6);
    expect(resolveOverviewMilestoneCount('us-letter-landscape')).toBe(9);
    expect(resolveOverviewMilestoneCount('a4-landscape')).toBe(9);
    expect(resolveOverviewMilestoneCount('photo-10x8-landscape')).toBe(9);
    expect(resolveOverviewMilestoneCount()).toBe(9);
  });
});

describe('renderBookTimelineSvg', () => {
  it('returns an empty string when people is empty or has zero dated lifespans', () => {
    expect(renderBookTimelineSvg([])).toBe('');
    const undated = [
      makePerson({ id: 'u-1', full_name: 'Undated Relative', birth_edtf: '', death_edtf: '' }),
    ];
    expect(renderBookTimelineSvg(undated, SAMPLE_SITE_CONFIG)).toBe('');
  });

  it('defaults to us-letter-landscape 668x238 for 100% backward compatibility when options are omitted', () => {
    const cohort = buildOverlappingCohort(14);
    const defaultSvg = renderBookTimelineSvg(cohort, SAMPLE_SITE_CONFIG);
    const explicitLandscapeSvg = renderBookTimelineSvg(cohort, SAMPLE_SITE_CONFIG, {
      trimPreset: 'us-letter-landscape',
    });

    expect(defaultSvg).toContain('viewBox="0 0 668 238"');
    expect(defaultSvg).toBe(explicitLandscapeSvg);
  });

  it('renders native 1:1 print-point viewBox dimensions across all 6 BOOK_TRIM_PRESET_IDS', () => {
    const expectedViewBoxes: Readonly<Record<BookTrimPresetId, string>> = {
      'quarto-8.5x11': '0 0 500 308',
      'trade-6x9': '0 0 330 224',
      'us-letter-landscape': '0 0 668 238',
      'a4-landscape': '0 0 718 220',
      'photo-10x8-landscape': '0 0 598 200',
      'small-9x7-landscape': '0 0 526 184',
    };

    const cohort = buildOverlappingCohort(16);
    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const svg = renderBookTimelineSvg(cohort, SAMPLE_SITE_CONFIG, { trimPreset: preset });
      expect(svg).toContain(`viewBox="${expectedViewBoxes[preset]}"`);
      expect(svg).toContain('class="book-timeline-svg"');
    }
  });

  it('expands track capacity to 19 concurrent bars on quarto-8.5x11 vs 12 on landscape and 10 on compact trims', () => {
    const denseCohort = buildOverlappingCohort(24);

    const quartoSvg = renderBookTimelineSvg(denseCohort, SAMPLE_SITE_CONFIG, {
      trimPreset: 'quarto-8.5x11',
    });
    const letterLandscapeSvg = renderBookTimelineSvg(denseCohort, SAMPLE_SITE_CONFIG, {
      trimPreset: 'us-letter-landscape',
    });
    const smallLandscapeSvg = renderBookTimelineSvg(denseCohort, SAMPLE_SITE_CONFIG, {
      trimPreset: 'small-9x7-landscape',
    });
    const photoLandscapeSvg = renderBookTimelineSvg(denseCohort, SAMPLE_SITE_CONFIG, {
      trimPreset: 'photo-10x8-landscape',
    });

    expect(quartoSvg).toContain('ALL 24 DATED LIVES · PEAK: 24 · 19 REPRESENTATIVE BARS SHOWN');
    expect(letterLandscapeSvg).toContain('ALL 24 DATED LIVES · PEAK: 24 · 12 REPRESENTATIVE BARS SHOWN');
    expect(smallLandscapeSvg).toContain('ALL 24 DATED LIVES · PEAK: 24 · 10 REPRESENTATIVE BARS SHOWN');
    expect(photoLandscapeSvg).toContain('ALL 24 DATED LIVES · PEAK: 24 · 10 REPRESENTATIVE BARS SHOWN');
  });

  it('optically centers small track counts inside the lane band while starting full cohorts flush at lanesTop', () => {
    const twoRelatives = [
      makePerson({
        id: 'p-a',
        full_name: 'Edward Gilman',
        birth_edtf: '1617',
        death_edtf: '1653',
        branch: 'gilman',
      }),
      makePerson({
        id: 'p-b',
        full_name: 'Mary Clark',
        birth_edtf: '1621',
        death_edtf: '1681',
        branch: 'clark',
      }),
    ];

    const sparseQuartoSvg = renderBookTimelineSvg(twoRelatives, SAMPLE_SITE_CONFIG, {
      trimPreset: 'quarto-8.5x11',
    });
    // Extract bar label y coordinates (`<text ... fill="#162133">`)
    const sparseBarLabelYs = [...sparseQuartoSvg.matchAll(/y="([\d.]+)"[^>]*fill="#162133"/g)].map((m) =>
      Number(m[1])
    );
    expect(sparseBarLabelYs).toHaveLength(2);
    // Quarto lane band is 44..254 (210pt). With 2 rows (29pt), lanesStart = 44 + round(181 * 0.42) = 120.
    for (const y of sparseBarLabelYs) {
      expect(y).toBeGreaterThan(105);
      expect(y).toBeLessThan(210);
    }

    const denseQuartoSvg = renderBookTimelineSvg(buildOverlappingCohort(24), SAMPLE_SITE_CONFIG, {
      trimPreset: 'quarto-8.5x11',
    });
    const denseBarLabelYs = [...denseQuartoSvg.matchAll(/y="([\d.]+)"[^>]*fill="#162133"/g)].map((m) =>
      Number(m[1])
    );
    expect(denseBarLabelYs).toHaveLength(19);
    expect(Math.min(...denseBarLabelYs)).toBeLessThan(56);
  });

  it('applies narrow-canvas (trade-6x9, width <= 380) legend, tick-step, concurrency, and label-bound guards', () => {
    const cohort = [
      ...buildOverlappingCohort(15),
      makePerson({
        id: 'p-wide',
        full_name: 'Bartholomew Montgomery Featherstonehaugh',
        birth_edtf: '1615',
        death_edtf: '1795',
        branch: 'gilman',
      }),
    ];

    const tradeSvg = renderBookTimelineSvg(cohort, SAMPLE_SITE_CONFIG, {
      trimPreset: 'trade-6x9',
    });

    expect(tradeSvg).toContain('viewBox="0 0 330 224"');
    // axisTop = 34 on trade-6x9
    expect(tradeSvg).toContain('<line x1="6" y1="34" x2="324" y2="34"');
    // Compact concurrency label fits inside 318pt plot width
    expect(tradeSvg).toMatch(/CONCURRENT LIVES \(16 DATED · PEAK: \d+ · 12 SHOWN\)/);
    expect(tradeSvg).not.toContain('CONCURRENT DOCUMENTED RELATIVES');

    // Legend uses proportional measured spacing with full untruncated branch labels and without parenthetical years
    expect(tradeSvg).toContain('>Gilman Colonial Line</text>');
    expect(tradeSvg).toContain('>Clark Hingham Line</text>');
    expect(tradeSvg).toContain('>Maverick Maritime Line</text>');
    expect(tradeSvg).toContain('>Folsom Exeter Line</text>');
    expect(tradeSvg).not.toContain('1559–1881');

    // Span is 1600..1925 (325 > 175), so narrow canvas uses 50-year ticks (no 1625/1675 tick labels)
    expect(tradeSvg).toContain('>1650</text>');
    expect(tradeSvg).toContain('>1700</text>');
    expect(tradeSvg).not.toContain('>1625</text>');

    // No halo rect outside the legend translate group has a negative x coordinate
    const haloRectXs = [
      ...tradeSvg.matchAll(/<rect x="(-?[\d.]+)" y="[\d.]+" width="[\d.]+" height="8\.[468]"/g),
    ].map((m) => Number(m[1]));
    expect(haloRectXs.length).toBeGreaterThan(0);
    for (const hx of haloRectXs) {
      expect(hx).toBeGreaterThanOrEqual(1);
    }
  });

  it('restores Nordic diacritics, selects archive-appropriate historical milestones, and disambiguates homonyms/mononyms/open ends', () => {
    const nordicPeople = [
      makePerson({
        id: 'n-1',
        full_name: 'Anders Sjogren (Skattegård Parish)',
        birth_edtf: '1762~',
        death_edtf: '1831',
        branch: 'shogren',
      }),
      makePerson({
        id: 'n-2',
        full_name: 'Anders Sjogren',
        birth_edtf: '1844',
        death_edtf: '1918',
        branch: 'shogren',
      }),
      makePerson({
        id: 'n-3',
        full_name: 'Maja',
        given_name: 'Maja',
        surname: '',
        birth_edtf: '1747',
        death_edtf: '1815',
        branch: 'fostrom',
      }),
      makePerson({
        id: 'n-4',
        full_name: 'Carl Nystrom',
        birth_edtf: '1912',
        death_edtf: '',
        branch: 'fostrom',
      }),
    ];

    const svg = renderBookTimelineSvg(nordicPeople, NORDIC_SITE_CONFIG, {
      trimPreset: 'quarto-8.5x11',
    });

    expect(svg).toContain('Anders Sjögren (1762)');
    expect(svg).toContain('Anders Sjögren (1844)');
    expect(svg).toContain('Maja (1747–1815)');
    expect(svg).toContain('Carl Nyström (b. 1912)');
    expect(svg).toContain('Nordic Emigration Peak');
    expect(svg).not.toContain('Skattegård Parish');
  });

  it('places right-edge labels cleanly to the left of their bar (never centered over the bar) and filters legend to rendered branches with volume-scoped footer', () => {
    const volumePeople = [
      makePerson({
        id: 'v-1',
        full_name: 'Arthur Gilman',
        birth_edtf: '1810',
        death_edtf: '1882',
        branch: 'gilman',
      }),
      makePerson({
        id: 'v-2',
        full_name: 'Clara Elizabeth Clark',
        birth_edtf: '1908',
        death_edtf: '1994',
        branch: 'clark',
      }),
      makePerson({
        id: 'v-3',
        full_name: 'Edward Thomas Gilman',
        birth_edtf: '1918',
        death_edtf: '1998',
        branch: 'gilman',
      }),
    ];

    const svg = renderBookTimelineSvg(volumePeople, SAMPLE_SITE_CONFIG, {
      trimPreset: 'quarto-8.5x11',
      scopeLabel: 'in this volume',
    });

    // Every rendered lifespan bar label uses left/right (never middle) and lies strictly outside its own bar [x1, x2]
    expect(svg).not.toMatch(/text-anchor="middle"[^>]*fill="#162133"/);
    const barGroups = [
      ...svg.matchAll(
        /<g>\s*<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="3\.8"[\s\S]*?<text x="([\d.]+)" y="[\d.]+" text-anchor="(start|end)"[^>]*>([^<]+)<\/text>\s*<\/g>/g
      ),
    ];
    expect(barGroups.length).toBe(3);
    for (const m of barGroups) {
      const x1 = Number(m[1]);
      const barW = Number(m[2]);
      const x2 = x1 + barW;
      const labelX = Number(m[3]);
      const anchor = m[4];
      if (anchor === 'end') {
        expect(labelX).toBeLessThanOrEqual(x1 - 4.5);
      } else {
        expect(labelX).toBeGreaterThanOrEqual(x2 + 4.5);
      }
    }

    // Late-era right-edge bars must place their label to the left (text-anchor="end")
    expect(svg).toMatch(/text-anchor="end"[^>]*>(?:Edward Thomas Gilman|Edward T\. Gilman|E\. T\. Gilman)/);

    // Volume-scoped footer count matches volumePeople (3)
    expect(svg).toContain('3 DATED LIVES IN THIS VOLUME · PEAK:');

    // Legend renders ONLY branches actually present in the chart (Gilman & Clark, NOT Maverick or Folsom)
    expect(svg).toContain('>Gilman Colonial Line</text>');
    expect(svg).toContain('>Clark Hingham Line</text>');
    expect(svg).not.toContain('Maverick Maritime Line');
    expect(svg).not.toContain('Folsom Exeter Line');
  });

  it('handles diacritics, ligatures, nobiliary particles, suffixes, duplicate IDs, long branch labels, and tight-canvas truncation', () => {
    const richSiteConfig = parseKinloomConfig({
      site: {
        title: 'Alder-Nordic Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_TIMELINE_EDGE',
      },
      featuredKinshipPairs: [{ fromId: 'edge-1', toId: 'edge-2', label: 'Founders' }],
      branches: [
        {
          id: 'b1',
          label: 'Extremely Verbose First Ancestral Settlement Lineage (1600–2028)',
          surnames: ['van der Laan', 'Högkull'],
          lineageGroups: ['direct'],
        },
        {
          id: 'b2',
          label: 'Secondary Extended Maritime Frontier Branch (1700–1990)',
          surnames: ['Østergaard'],
          lineageGroups: ['descendant_spouse'],
        },
        {
          id: 'b3',
          label: 'Tertiary Highland Agricultural Community Family (1750–2027)',
          surnames: ['Ælfric'],
          lineageGroups: ['descendant'],
        },
        {
          id: 'b4',
          label: 'Quaternary Southern Coastal Trading Line (1800–2026)',
          surnames: ['Œdipus'],
          lineageGroups: ['ancestor'],
        },
      ],
    });

    const edgePeople: Person[] = [
      // Duplicate ID (triggers allUniqueIds = false), death-only (no birth_edtf), Hogkull + initial join + surrogate pair
      makePerson({
        id: 'edge-1',
        full_name: 'A.B. Hogkull 🌿',
        birth_edtf: '',
        death_edtf: '1820~',
        branch: 'b1',
        lineage_group: 'direct',
      }),
      makePerson({
        id: 'edge-1',
        full_name: 'A.B. Hogkull 🌿',
        birth_edtf: '1765',
        death_edtf: '1825',
        branch: 'b1',
        lineage_group: 'direct',
      }),
      // Nobiliary particle preserved in compact & initialed fallback + suffix Jr.
      makePerson({
        id: 'edge-2',
        full_name: 'Willemina Elisabeth van der Laan Jr.',
        birth_edtf: '1930',
        death_edtf: '2027',
        branch: 'b1',
        lineage_group: 'descendant_spouse',
      }),
      // Wide non-ASCII capitals, ligatures Æ/Œ, narrow non-ASCII lowers, suffix III, middle initials
      makePerson({
        id: 'edge-3',
        full_name: 'Ælfric Östen Åke J. Østergaard III',
        birth_edtf: '1940',
        death_edtf: '2026',
        branch: 'b2',
        lineage_group: 'descendant',
      }),
      // Full-span bar leaving almost zero room on left or right -> triggers truncateLabelToPtWidth
      makePerson({
        id: 'edge-4',
        full_name: 'Œdipus Maximilian Christopher Bartholomew Featherstonehaugh-Montgomery',
        birth_edtf: '1770',
        death_edtf: '2020',
        branch: 'b3',
        lineage_group: 'descendant',
      }),
      // Late-era right-edge bar with middle given names and portrait_url
      {
        ...makePerson({
          id: 'edge-5',
          full_name: 'Eleanor Catherine Margaret Œdipus',
          birth_edtf: '1945',
          death_edtf: '2027',
          branch: 'b4',
          lineage_group: 'ancestor',
        }),
        portrait_url: '/media/p5.jpg',
      },
      // Close-span late-era bar forcing right-side compact/initialed or left-side compact/initialed
      makePerson({
        id: 'edge-6',
        full_name: 'Robert Todd "Bob" Lincoln',
        birth_edtf: '1950',
        death_edtf: '2026',
        branch: 'b4',
        lineage_group: 'other',
      }),
    ];

    const narrowSvg = renderBookTimelineSvg(edgePeople, richSiteConfig, {
      trimPreset: 'trade-6x9',
      scopeLabel: 'Vol. I',
    });
    expect(narrowSvg).toContain('Högkull');
    expect(narrowSvg).toContain('IN VOL.');
    expect(narrowSvg).toContain('…');

    const wideSvg = renderBookTimelineSvg(edgePeople, richSiteConfig, {
      trimPreset: 'a4-landscape',
    });
    expect(wideSvg).toContain('viewBox="0 0 718 220"');
    expect(wideSvg).toContain('Högkull');
  });

  it('handles saturated multi-bucket cohorts and duplicate person IDs deterministically', () => {
    const saturated = buildOverlappingCohort(140);
    const withDups: Person[] = [
      ...saturated,
      // Duplicate IDs across the same cohort exercise processedIds deduplication in the bucket heap
      saturated[0]!,
      saturated[5]!,
      saturated[12]!,
    ];

    const quartoSvg = renderBookTimelineSvg(withDups, SAMPLE_SITE_CONFIG, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(quartoSvg).toContain('viewBox="0 0 500 308"');
    expect(quartoSvg).toContain('REPRESENTATIVE BARS SHOWN');

    const narrowSvg = renderBookTimelineSvg(withDups, SAMPLE_SITE_CONFIG, {
      trimPreset: 'trade-6x9',
    });
    expect(narrowSvg).toContain('viewBox="0 0 330 224"');
    expect(narrowSvg).toContain('SHOWN');

    // Many non-overlapping short-lived people across 550 years grow laneCap (>16 bars per track)
    // and prefixCap (>64 selected bars) while exercising duplicate IDs across buckets.
    const wideNonOverlapping: Person[] = Array.from({ length: 260 }, (_, i) => {
      const start = 1400 + i * 2;
      const branch = i % 2 === 0 ? 'primary' : 'secondary';
      return makePerson({
        id: `p-seq-${i}`,
        full_name: `A${i} B`,
        birth_edtf: String(start),
        death_edtf: String(start + 1),
        branch,
      });
    });
    const wideWithDup = [...wideNonOverlapping, wideNonOverlapping[0]!, wideNonOverlapping[1]!];
    const wideSvg = renderBookTimelineSvg(wideWithDup, SAMPLE_SITE_CONFIG, {
      trimPreset: 'us-letter-landscape',
    });
    expect(wideSvg).toContain('<svg');
  });
});

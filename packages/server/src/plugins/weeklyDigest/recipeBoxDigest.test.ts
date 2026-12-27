import {
  buildLivingTextGuard,
  compileArchive,
  compileWeeklyDigest,
  parseKinloomConfig,
  type RawPerson,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { renderWeeklyDigestEmail } from './emailTemplate.js';

describe('Weekly Digest Recipe Box integration', () => {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'SYNTH_TEST',
    },
  });

  const deceased: RawPerson = {
    id: 'per_clara',
    slug: 'clara-alder',
    full_name: 'Clara Alder',
    given_name: 'Clara',
    surname: 'Alder',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'Alder',
    birth_edtf: '1892-03-14',
    death_edtf: '1974-11-02',
    portrait_url: null,
  };

  const living: RawPerson = {
    id: 'per_riley',
    slug: 'riley-alder',
    full_name: 'Riley Alder',
    given_name: 'Riley',
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    is_living: true,
    lineage_group: 'Alder',
    birth_edtf: '1992-05-01',
    death_edtf: '',
    portrait_url: null,
  };

  it('includes privacy-checked Recipe Box items in compiled digest and rendered HTML/text email', () => {
    const { bundle: publicBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      referenceYear: 2026,
      people: [deceased, living],
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
    });
    const livingGuard = buildLivingTextGuard({
      rawPeople: [deceased, living],
      privacy: siteConfig.privacy,
      referenceYear: 2026,
    });

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [deceased, living],
      rawEvents: [],
      rawNarratives: [],
      rawMedia: [],
      livingGuard,
      siteConfig,
      referenceYear: 2026,
      revisions: [],
      batchesById: {},
      windowStart: '2026-04-01T00:00:00Z',
      windowEnd: '2026-04-08T00:00:00Z',
      recentRecipes: [
        {
          id: 'rec_safe',
          slug: 'honey-oat-bread',
          title: 'Honey Oat Bread',
          summary: 'Baked for Sunday dinners; Riley Alder helped digitize the card.',
          course: 'bread',
          source_era: '1930s',
          attributed_person_id: 'per_clara',
          created_at: '2026-04-04T15:00:00Z',
        },
        {
          id: 'rec_living_title',
          slug: 'riley-alder-pie',
          title: "Riley Alder's Secret Pie",
          summary: 'Should be withheld fail-closed.',
          course: 'dessert',
          source_era: '2010s',
          attributed_person_id: 'per_riley',
          created_at: '2026-04-05T15:00:00Z',
        },
        {
          id: 'rec_outside_window',
          slug: 'old-soup',
          title: 'Old Winter Soup',
          summary: 'Outside window.',
          course: 'soup_salad',
          source_era: '1940s',
          attributed_person_id: 'per_clara',
          created_at: '2026-03-01T15:00:00Z',
        },
      ],
    });

    expect(digest.recipeBox).toHaveLength(1);
    expect(digest.recipeBox?.[0]?.title).toBe('Honey Oat Bread');
    expect(digest.recipeBox?.[0]?.attributedAncestorName).toBe('Clara Alder');
    expect(digest.recipeBox?.[0]?.summary).not.toContain('Riley Alder');
    expect(digest.totalSubstantiveItems).toBe(1);

    const rendered = renderWeeklyDigestEmail(digest, {
      siteOrigin: 'https://archive.example.org',
      siteTitle: 'Alder Family Archive',
      archiveMode: 'public',
    });

    expect(rendered.html).toContain('Recipe Box');
    expect(rendered.html).toContain('Honey Oat Bread');
    expect(rendered.html).toContain('https://archive.example.org/recipes/honey-oat-bread');
    expect(rendered.html).not.toContain('Riley Alder');
    expect(rendered.text).toContain('RECIPE BOX');
    expect(rendered.text).toContain('Honey Oat Bread');
    expect(rendered.text).not.toContain('Riley Alder');
  });

  it('covers empty title, living slug withholding, redacted summary/era, and tie-break sorting in Recipe Box', () => {
    const { bundle: publicBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      referenceYear: 2026,
      people: [deceased, living],
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
    });
    const livingGuard = buildLivingTextGuard({
      rawPeople: [deceased, living],
      privacy: siteConfig.privacy,
      referenceYear: 2026,
    });

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [deceased, living],
      rawEvents: [],
      rawNarratives: [],
      rawMedia: [],
      livingGuard,
      siteConfig,
      referenceYear: 2026,
      revisions: [],
      batchesById: {},
      windowStart: '2026-04-01T00:00:00Z',
      windowEnd: '2026-04-08T00:00:00Z',
      recentRecipes: [
        {
          id: 'rec_empty_title',
          slug: 'empty-title',
          title: '   ',
          summary: '',
          course: 'other',
          source_era: '',
          attributed_person_id: null,
          created_at: '2026-04-04T12:00:00Z',
        },
        {
          id: 'rec_living_slug',
          slug: 'riley-alder-biscuits',
          title: 'Sunday Biscuits',
          summary: 'Warm biscuits',
          course: 'bread',
          source_era: '1950s',
          attributed_person_id: null,
          created_at: '2026-04-04T12:00:00Z',
        },
        {
          id: 'rec_b',
          slug: 'plain-stew',
          title: 'Plain Stew',
          summary: '',
          course: 'main',
          source_era: '',
          attributed_person_id: 'per_riley',
          created_at: '2026-04-04T12:00:00Z',
        },
        {
          id: 'rec_a',
          slug: 'berry-jam',
          title: 'Berry Jam',
          summary: 'Summer preserves',
          course: 'preserve',
          source_era: '1960s',
          attributed_person_id: 'per_missing',
          created_at: '2026-04-04T12:00:00Z',
        },
      ],
    });

    expect(digest.recipeBox?.map((r) => r.id)).toEqual(['rec_a', 'rec_b']);
    expect(digest.recipeBox?.[0]?.attributedAncestorName).toBeNull();
    expect(digest.recipeBox?.[1]?.summary).toBeNull();
    expect(digest.recipeBox?.[1]?.sourceEra).toBeNull();

    const rendered = renderWeeklyDigestEmail(digest, {
      siteOrigin: 'https://archive.example.org',
      siteTitle: 'Alder Family Archive',
      archiveMode: 'public',
    });
    expect(rendered.html).toContain('Berry Jam');
    expect(rendered.html).toContain('Plain Stew');
    expect(rendered.text).toContain('Berry Jam');
    expect(rendered.text).toContain('Plain Stew');
  });
});

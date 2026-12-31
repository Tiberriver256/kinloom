import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import type { RawPerson } from '../schemas/entities.js';
import { buildLivingTextGuard, compileWeeklyDigest } from './compileWeeklyDigest.js';

describe('compileWeeklyDigest Recipe Box compilation', () => {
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

  it('compiles, sorts, scrubs, and privacy-gates recentRecipes across window and attribution branches', () => {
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
          id: 'rec_before_window',
          slug: 'old-stew',
          title: 'Old Stew',
          summary: 'Before window',
          course: 'main',
          source_era: '1920s',
          attributed_person_id: 'per_clara',
          created_at: '2026-03-20T12:00:00Z',
        },
        {
          id: 'rec_after_window',
          slug: 'future-stew',
          title: 'Future Stew',
          summary: 'After window',
          course: 'main',
          source_era: '1920s',
          attributed_person_id: null,
          created_at: '2026-04-20T12:00:00Z',
        },
        {
          id: 'rec_empty_title',
          slug: 'blank-title',
          title: '   ',
          summary: '',
          course: 'other',
          source_era: '',
          attributed_person_id: null,
          created_at: '2026-04-05T12:00:00Z',
        },
        {
          id: 'rec_living_title',
          slug: 'sunday-cake',
          title: "Riley Alder's Cake",
          summary: 'Withheld',
          course: 'dessert',
          source_era: '2010s',
          attributed_person_id: 'per_riley',
          created_at: '2026-04-06T12:00:00Z',
        },
        {
          id: 'rec_living_slug',
          slug: 'riley-alder-biscuits',
          title: 'Sunday Biscuits',
          summary: 'Withheld by slug',
          course: 'bread',
          source_era: '1950s',
          attributed_person_id: null,
          created_at: '2026-04-05T12:00:00Z',
        },
        {
          id: 'rec_b',
          slug: 'hearth-loaf',
          title: 'Hearth Loaf',
          summary: 'Digitized by Riley Alder.',
          course: 'bread',
          source_era: '1930s (Riley Alder note)',
          attributed_person_id: 'per_clara',
          created_at: '2026-04-04T12:00:00Z',
        },
        {
          id: 'rec_a',
          slug: 'plain-jam',
          title: 'Plain Jam',
          summary: '',
          course: 'preserve',
          source_era: '',
          attributed_person_id: 'per_riley',
          created_at: '2026-04-04T12:00:00Z',
        },
        {
          id: 'rec_c',
          slug: 'apple-cider',
          title: 'Apple Cider',
          summary: 'Pressed in autumn.',
          course: 'beverage',
          source_era: '1940s',
          attributed_person_id: 'per_unknown',
          created_at: '2026-04-07T12:00:00Z',
        },
      ],
    });

    expect(digest.recipeBox?.map((r) => r.id)).toEqual(['rec_c', 'rec_a', 'rec_b']);
    expect(digest.recipeBox?.[0]?.attributedAncestorName).toBeNull();
    expect(digest.recipeBox?.[1]?.attributedAncestorName).toBeNull();
    expect(digest.recipeBox?.[1]?.summary).toBeNull();
    expect(digest.recipeBox?.[1]?.sourceEra).toBeNull();
    expect(digest.recipeBox?.[2]?.attributedAncestorName).toBe('Clara Alder');
    expect(digest.recipeBox?.[2]?.summary).not.toContain('Riley Alder');
    expect(digest.recipeBox?.[2]?.sourceEra).not.toContain('Riley Alder');
  });

  it('compiles recentRecipes cleanly when archive has zero living people', () => {
    const { bundle: publicBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      referenceYear: 2026,
      people: [deceased],
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
    });
    const livingGuard = buildLivingTextGuard({
      rawPeople: [deceased],
      privacy: siteConfig.privacy,
      referenceYear: 2026,
    });

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [deceased],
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
          id: 'rec_1',
          slug: 'honey-bread',
          title: 'Honey Bread',
          summary: 'Warm loaf.',
          course: 'bread',
          source_era: '1930s',
          attributed_person_id: 'per_clara',
          created_at: '2026-04-03T12:00:00Z',
        },
      ],
    });

    expect(digest.recipeBox).toHaveLength(1);
    expect(digest.recipeBox?.[0]?.attributedAncestorName).toBe('Clara Alder');
  });

  it('blocks raw media storage keys and kinship edge IDs with regex metacharacters and >256 chunked patterns', () => {
    const manyMedia = Array.from({ length: 260 }, (_, idx) => ({
      id: `med_${idx}`,
      kind: 'document_scan' as const,
      file: idx === 259 ? 'media/scan(1)+[final].jpg' : `media/page_${idx}.jpg`,
      caption: `Page ${idx}`,
      person_id: 'per_clara',
    }));
    const { bundle: publicBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      referenceYear: 2026,
      people: [deceased],
      events: [],
      places: [],
      sources: [],
      media: manyMedia,
      narratives: [],
      kinship: [],
    });
    const livingGuard = buildLivingTextGuard({
      rawPeople: [deceased],
      privacy: siteConfig.privacy,
      referenceYear: 2026,
    });

    const digest = compileWeeklyDigest({
      publicBundle,
      rawPeople: [deceased],
      rawEvents: [],
      rawNarratives: [],
      rawMedia: manyMedia,
      livingGuard,
      siteConfig,
      referenceYear: 2026,
      revisions: [
        {
          revision_id: 10 as never,
          batch_id: null,
          entity_type: 'person',
          entity_id: 'per_clara',
          parent_revision_id: null,
          action: 'update',
          reverted_revision_id: null,
          author_id: 'steward@example.org',
          author_name: 'Steward',
          author_type: 'human',
          summary: 'Attached media/scan(1)+[final].jpg to biography',
          has_primary_source: true,
          change_kind: 'addition',
          include_in_digest: true,
          before_json: null,
          after_json: null,
          created_at: '2026-04-04T12:00:00Z',
        },
        {
          revision_id: 11 as never,
          batch_id: null,
          entity_type: 'kinship_edge',
          entity_id: 'kin[edge].1+2',
          parent_revision_id: null,
          action: 'create',
          reverted_revision_id: null,
          author_id: 'steward@example.org',
          author_name: 'Steward',
          author_type: 'human',
          summary: 'Linked kin[edge].1+2 record',
          has_primary_source: false,
          change_kind: 'addition',
          include_in_digest: true,
          before_json: null,
          after_json: { from: 'per_clara', to: 'per_clara', relation: 'spouse' },
          created_at: '2026-04-04T12:05:00Z',
        },
      ],
      batchesById: {},
      windowStart: '2026-04-01T00:00:00Z',
      windowEnd: '2026-04-08T00:00:00Z',
    });

    expect(digest.totalVisibleBullets).toBe(0);
    expect(digest.excluded_summary.privacy).toBeGreaterThanOrEqual(1);
  });
});

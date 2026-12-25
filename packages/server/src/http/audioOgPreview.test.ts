import {
  type KinloomSiteConfig,
  type Narrative,
  parseKinloomConfig,
  type RawPerson,
  type RevisionId,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { type OgEntityStore, resolveSafeAudioEpisodeForOg } from './ogContentResolvers.js';
import { resolveRouteHeadTagsBlock } from './ogHeadRewrite.js';
import { resolveOgPreviewTargetForPath, signOgPreviewKey } from './ogPreviewKey.js';
import { resolveDynamicOgCardSvg } from './routes/og/ogEntityCards.js';

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Five generations of the Alder family.',
    canonicalUrl: 'https://alder.example.com',
  },
  brand: { dynamicOg: true },
  branches: [{ id: 'alder', label: 'Alder' }],
  privacy: { livingCutoffYears: 101, referenceYear: 2026 },
});

const DECEASED_PERSON: RawPerson = {
  id: 'per_clara',
  slug: 'clara-alder',
  full_name: 'Clara Alder',
  given_name: 'Clara',
  surname: 'Alder',
  alt_names: [],
  sex: 'F',
  birth_edtf: '1884',
  death_edtf: '1962',
  is_living: false,
  lineage_group: 'ancestor',
  branch: 'alder',
  has_primary_source: true,
  portrait_url: null,
  thumb_url: null,
};

const LIVING_PERSON: RawPerson = {
  id: 'per_sidney',
  slug: 'sidney-jones',
  full_name: 'Sidney Jones',
  given_name: 'Sidney',
  surname: 'Jones',
  alt_names: [],
  sex: 'X',
  birth_edtf: '1990',
  death_edtf: '',
  is_living: true,
  lineage_group: 'ancestor',
  branch: 'alder',
  has_primary_source: false,
  portrait_url: null,
  thumb_url: null,
};

const DECEASED_NARRATIVE: Narrative = {
  id: 'nar_clara',
  slug: 'clara-alder-biography',
  title: 'Life of Clara Alder',
  kind: 'biography',
  body_md: 'Clara Alder grew up in Ohio and taught school for forty years.',
  person_ids: ['per_clara'],
  event_ids: [],
  place_ids: [],
  source_ids: [],
  extensions: {
    narrative_audio: {
      file: 'audio/clara-alder-biography.mp3',
      duration_seconds: 185,
      file_size_bytes: 2_960_000,
    },
  },
};

const LIVING_NARRATIVE: Narrative = {
  id: 'nar_sidney',
  slug: 'sidney-jones-story',
  title: 'Story of Sidney Jones',
  kind: 'family_story',
  body_md: 'A contemporary family interview with Sidney Jones.',
  person_ids: ['per_sidney'],
  event_ids: [],
  place_ids: [],
  source_ids: [],
  extensions: {
    narrative_audio: {
      file: 'audio/sidney-jones-story.mp3',
      duration_seconds: 120,
      file_size_bytes: 1_500_000,
    },
  },
};

function makeStoredRow(
  entity_type: StoredEntityRow['entity_type'],
  entity_id: string,
  data: Record<string, unknown>
): StoredEntityRow {
  const slug = typeof data['slug'] === 'string' ? data['slug'] : null;
  return {
    entity_type,
    entity_id,
    slug,
    data,
    has_primary_source: false,
    current_revision_id: 1 as RevisionId,
    updated_at: '2026-12-01T00:00:00Z',
    deleted_at: null,
  };
}

function makeEntityStore(): OgEntityStore {
  const rows: StoredEntityRow[] = [
    makeStoredRow('person', DECEASED_PERSON.id, DECEASED_PERSON),
    makeStoredRow('person', LIVING_PERSON.id, LIVING_PERSON),
    makeStoredRow('narrative', DECEASED_NARRATIVE.id, DECEASED_NARRATIVE),
    makeStoredRow('narrative', LIVING_NARRATIVE.id, LIVING_NARRATIVE),
  ];

  return {
    getEntity: async (entityType, entityId) =>
      rows.find((r) => r.entity_type === entityType && r.entity_id === entityId) ?? null,
    getEntityBySlug: async (entityType, slug) =>
      rows.find((r) => r.entity_type === entityType && r.slug === slug) ?? null,
    getLivingPersonIds: async () => new Set([LIVING_PERSON.id]),
    loadActiveSnapshot: async () => ({
      entities: rows,
      kinship: [],
      head_revision_id: 1 as RevisionId,
    }),
  };
}

describe('audio episode OG previews and signed ?og= keys', () => {
  it('resolves safe deceased audio episodes and fails closed for living-linked or missing episodes', async () => {
    const entityStore = makeEntityStore();

    const ok = await resolveSafeAudioEpisodeForOg({
      audioParam: 'clara-alder-biography',
      tParam: '134',
      entityStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(ok.status).toBe('ok');
    if (ok.status === 'ok') {
      expect(ok.episode.slug).toBe('clara-alder-biography');
      expect(ok.episode.title).toBe('Life of Clara Alder');
      expect(ok.episode.startSeconds).toBe(134);
      expect(ok.episode.durationSeconds).toBe(185);
    }

    const redacted = await resolveSafeAudioEpisodeForOg({
      audioParam: 'sidney-jones-story',
      tParam: '45',
      entityStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(redacted).toEqual({ status: 'redacted' });

    const missing = await resolveSafeAudioEpisodeForOg({
      audioParam: 'nonexistent-episode',
      tParam: '10',
      entityStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(missing).toEqual({ status: 'missing' });
  });

  it('resolves /podcast, /podcast?audio=, and /person/:slug?audio= OG preview targets and rejects living episodes', async () => {
    const entityStore = makeEntityStore();

    const podcastBase = await resolveOgPreviewTargetForPath({
      pathname: '/podcast',
      entityStore,
      siteConfig: SITE_CONFIG,
    });
    expect(podcastBase).toEqual({ status: 'eligible', target: { kind: 'podcast' } });

    const podcastEpisode = await resolveOgPreviewTargetForPath({
      pathname: '/podcast',
      searchParams: new URLSearchParams('audio=clara-alder-biography&t=134'),
      entityStore,
      siteConfig: SITE_CONFIG,
    });
    expect(podcastEpisode.status).toBe('eligible');
    if (podcastEpisode.status === 'eligible') {
      expect(podcastEpisode.target).toEqual({
        kind: 'podcast',
        audio: 'clara-alder-biography',
        t: 134,
      });
    }

    const personEpisode = await resolveOgPreviewTargetForPath({
      pathname: '/person/clara-alder',
      searchParams: new URLSearchParams('audio=clara-alder-biography&t=134'),
      entityStore,
      siteConfig: SITE_CONFIG,
    });
    expect(personEpisode.status).toBe('eligible');
    if (personEpisode.status === 'eligible') {
      expect(personEpisode.target).toEqual({
        kind: 'podcast',
        audio: 'clara-alder-biography',
        t: 134,
      });
    }

    const livingEpisode = await resolveOgPreviewTargetForPath({
      pathname: '/podcast',
      searchParams: new URLSearchParams('audio=sidney-jones-story&t=30'),
      entityStore,
      siteConfig: SITE_CONFIG,
    });
    expect(livingEpisode).toEqual({ status: 'living' });
  });

  it('rewrites HTML OG tags for private signed ?og= audio links and fails closed for living episodes', async () => {
    const entityStore = makeEntityStore();
    const secret = 'test-session-secret-for-audio-og';
    const signedKey = await signOgPreviewKey(
      { kind: 'podcast', audio: 'clara-alder-biography', t: 134 },
      secret
    );

    const headBlock = await resolveRouteHeadTagsBlock({
      url: new URL(
        `https://alder.example.com/person/clara-alder?audio=clara-alder-biography&t=134&og=${signedKey}`
      ),
      siteConfig: SITE_CONFIG,
      entityStore,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: secret,
    });

    expect(headBlock).toContain('Life of Clara Alder');
    expect(headBlock).toContain('Starts at 2:14');
    expect(headBlock).toContain(`/og/podcast.png?audio=clara-alder-biography&amp;t=134&amp;og=${signedKey}`);

    // Active /invite/:token?next=... should also rewrite episode OG metadata for private archives
    const inviteHeadBlock = await resolveRouteHeadTagsBlock({
      url: new URL(
        'https://alder.example.com/invite/inv_audio_30d?next=%2Fperson%2Fclara-alder%3Faudio%3Dclara-alder-biography%26t%3D134'
      ),
      siteConfig: SITE_CONFIG,
      entityStore,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: secret,
      previewInvite: async () => ({ status: 'active' }),
    });
    expect(inviteHeadBlock).toContain('Life of Clara Alder');
    expect(inviteHeadBlock).toContain('Starts at 2:14');
    expect(inviteHeadBlock).toContain(
      `/og/podcast.png?audio=clara-alder-biography&amp;t=134&amp;og=${signedKey}`
    );

    // Living-linked episode must fail closed to generic archive metadata even on public archive
    const redactedBlock = await resolveRouteHeadTagsBlock({
      url: new URL('https://alder.example.com/podcast?audio=sidney-jones-story&t=30'),
      siteConfig: SITE_CONFIG,
      entityStore,
      mode: 'public',
      principal: { kind: 'anonymous' },
    });
    expect(redactedBlock).not.toContain('Sidney Jones');
    expect(redactedBlock).not.toContain('sidney-jones-story');
    expect(redactedBlock).toContain('/og/site.png');
  });

  it('renders episode-specific podcast OG SVG cards and falls back cleanly for redacted episodes', async () => {
    const entityStore = makeEntityStore();

    const episodeCard = await resolveDynamicOgCardSvg({
      parsed: { kind: 'podcast', ext: 'png' },
      options: {
        pathname: '/og/podcast.png',
        headOnly: false,
        isSecure: true,
        siteConfig: SITE_CONFIG,
        repository: entityStore,
      },
      mode: 'public',
      origin: 'https://alder.example.com',
      effectiveSearchParams: new URLSearchParams('audio=clara-alder-biography&t=134'),
      prefetched: {},
    });
    expect(episodeCard.svg).toContain('Life of Clara Alder');
    expect(episodeCard.svg).toContain('STARTS AT 2:14');
    expect(episodeCard.svg).toContain('3:05');

    const livingFallbackCard = await resolveDynamicOgCardSvg({
      parsed: { kind: 'podcast', ext: 'png' },
      options: {
        pathname: '/og/podcast.png',
        headOnly: false,
        isSecure: true,
        siteConfig: SITE_CONFIG,
        repository: entityStore,
      },
      mode: 'public',
      origin: 'https://alder.example.com',
      effectiveSearchParams: new URLSearchParams('audio=sidney-jones-story&t=30'),
      prefetched: {},
    });
    expect(livingFallbackCard.svg).toContain('Family Podcast');
    expect(livingFallbackCard.svg).not.toContain('Sidney Jones');
  });

  it('uses targeted O(1) lookups without full table scans and scrubs unlinked living names', async () => {
    const narrativeWithUnlinkedLivingName: Narrative = {
      ...DECEASED_NARRATIVE,
      id: 'nar_clara_scrub',
      slug: 'clara-alder-letter',
      title: 'Life of Clara Alder and Sidney Jones',
      body_md: 'Clara Alder wrote letters later archived by Sidney Jones in Ohio.',
    };
    const rows: StoredEntityRow[] = [
      makeStoredRow('person', DECEASED_PERSON.id, DECEASED_PERSON),
      makeStoredRow('person', LIVING_PERSON.id, LIVING_PERSON),
      makeStoredRow('narrative', narrativeWithUnlinkedLivingName.id, narrativeWithUnlinkedLivingName),
    ];

    let batchCalls = 0;
    let scanCalls = 0;
    const o1Store: OgEntityStore = {
      getEntity: async (entityType, entityId) =>
        rows.find((r) => r.entity_type === entityType && r.entity_id === entityId) ?? null,
      getEntityBySlug: async (entityType, slug) =>
        rows.find((r) => r.entity_type === entityType && r.slug === slug) ?? null,
      getEntitiesBatch: async (keys) => {
        batchCalls += 1;
        const result = new Map<string, StoredEntityRow | null>();
        for (const key of keys) {
          const found =
            rows.find((r) => r.entity_type === key.entityType && r.entity_id === key.entityId) ?? null;
          result.set(`${key.entityType}:${key.entityId}`, found);
        }
        return result;
      },
      getLivingPersonIds: async () => new Set([LIVING_PERSON.id]),
      loadActiveEntitiesByTypes: async () => {
        scanCalls += 1;
        throw new Error('loadActiveEntitiesByTypes must not be called for single-episode OG lookup');
      },
      loadActiveSnapshot: async () => {
        scanCalls += 1;
        throw new Error('loadActiveSnapshot must not be called for single-episode OG lookup');
      },
    };

    const resolved = await resolveSafeAudioEpisodeForOg({
      audioParam: 'clara-alder-letter',
      tParam: '90',
      entityStore: o1Store,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });

    expect(scanCalls).toBe(0);
    expect(batchCalls).toBeGreaterThanOrEqual(1);
    expect(resolved.status).toBe('ok');
    if (resolved.status === 'ok') {
      expect(resolved.episode.title).toContain('Clara Alder');
      expect(resolved.episode.title).not.toContain('Sidney Jones');
      expect(resolved.episode.description).not.toContain('Sidney Jones');
      expect(resolved.episode.startSeconds).toBe(90);
    }
  });
});

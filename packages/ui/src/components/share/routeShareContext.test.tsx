// @vitest-environment jsdom
import type { ArchiveDataSource, Person, Place } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataProvider } from '../../context/ArchiveDataContext.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { resolveSharePageContext } from './routeShareContext.js';
import { TopBarShareModal } from './TopBarShareModal.js';

const testSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    subtitle: 'A family history archive',
    description: 'Synthetic test archive',
    baseUrl: '/',
    siteOrigin: 'https://archive.example.com',
    gedcomSourceName: 'ALDER_ARCHIVE',
  },
  branches: [
    { id: 'alder', label: 'Alder Line', color: '#8b4513', surnames: ['Alder'] },
    { id: 'mercer', label: 'Mercer Line', color: '#2b5876', surnames: ['Mercer'] },
  ],
  migrationEras: [],
  anchorYears: [{ year: 1880, label: '1880 Census' }],
  mapDefaults: {
    center: [-71.8, 42.1],
    zoom: 6,
    minSpanDeg: 1.5,
  },
  privacy: {
    livingCutoffYears: 110,
    stripLivingPortraits: false,
    privateModeShowsBirthDate: true,
  },
});

function buildTestFixtures() {
  const { bundle } = compileArchive({
    siteConfig: testSiteConfig,
    mode: 'private',
    people: [
      {
        id: 'per_elias',
        slug: 'elias-alder',
        full_name: 'Elias Alder',
        given_name: 'Elias',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1840',
        death_edtf: '1902',
        portrait_url: null,
      },
      {
        id: 'per_clara',
        slug: 'clara-mercer',
        full_name: 'Clara Mercer',
        given_name: 'Clara',
        surname: 'Mercer',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1844',
        death_edtf: '1910',
        portrait_url: null,
      },
      {
        id: 'per_sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'X',
        is_living: true,
        lineage_group: 'descendant',
        birth_edtf: '1988',
        death_edtf: '',
        portrait_url: null,
      },
      {
        id: 'per_redacted',
        slug: 'living-relative',
        full_name: 'Living',
        given_name: 'Living',
        surname: '',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'descendant',
        birth_edtf: '',
        death_edtf: '',
        portrait_url: null,
      },
    ],
    places: [
      {
        id: 'plc_oxford',
        slug: 'oxford-ma',
        full_name: 'Oxford, Massachusetts',
        name: 'Oxford',
        place_type: 'town',
        parent_id: null,
        lat: 42.1168,
        lng: -71.8648,
      },
    ],
    events: [
      {
        id: 'ev_census_1880',
        title: '1880 Census',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1880',
        summary: 'Recorded in Oxford.',
        place_id: 'plc_oxford',
        participants: [{ person_id: 'per_elias', role: 'principal' }],
        sources: [],
      },
    ],
    sources: [],
    kinship: [{ from: 'per_elias', to: 'per_clara', relation: 'spouse' }],
  });

  const peopleBySlug = new Map<string, Person>(bundle.people.map((p) => [p.slug, p]));
  const peopleById = new Map<string, Person>(bundle.people.map((p) => [p.id, p]));
  const placesBySlug = new Map<string, Place>(bundle.places.map((p) => [p.slug, p]));
  const placesById = new Map<string, Place>(bundle.places.map((p) => [p.id, p]));

  return { bundle, peopleBySlug, peopleById, placesBySlug, placesById };
}

describe('resolveSharePageContext', () => {
  it('resolves /person/:slug and /person/:id and fails closed for living or redacted people', () => {
    const { peopleBySlug, peopleById, placesBySlug } = buildTestFixtures();

    expect(
      resolveSharePageContext('page', '/person/elias-alder', '', peopleBySlug, placesBySlug, peopleById)
    ).toEqual({
      targetPath: '/person/elias-alder',
      pageTitle: 'Elias Alder',
      shareKind: 'person',
      isLiving: false,
    });

    expect(
      resolveSharePageContext('page', '/person/per_elias', '', peopleBySlug, placesBySlug, peopleById)
    ).toEqual({
      targetPath: '/person/per_elias',
      pageTitle: 'Elias Alder',
      shareKind: 'person',
      isLiving: false,
    });

    const livingById = resolveSharePageContext(
      'page',
      '/person/per_sidney',
      '?tab=timeline',
      peopleBySlug,
      placesBySlug,
      peopleById
    );
    expect(livingById).toEqual({
      targetPath: '/person/per_sidney?tab=timeline',
      shareKind: 'person',
      isLiving: true,
    });
    expect(livingById.pageTitle).toBeUndefined();

    const redactedBySlug = resolveSharePageContext(
      'page',
      '/person/living-relative',
      '',
      peopleBySlug,
      placesBySlug,
      peopleById
    );
    expect(redactedBySlug).toEqual({
      targetPath: '/person/living-relative',
      shareKind: 'person',
      isLiving: true,
    });
    expect(redactedBySlug.pageTitle).toBeUndefined();

    const redactedById = resolveSharePageContext(
      'page',
      '/person/per_redacted',
      '',
      peopleBySlug,
      placesBySlug,
      peopleById
    );
    expect(redactedById).toEqual({
      targetPath: '/person/per_redacted',
      shareKind: 'person',
      isLiving: true,
    });

    expect(
      resolveSharePageContext('page', '/person/%E0%A4%A', '', peopleBySlug, placesBySlug, peopleById)
    ).toEqual({
      targetPath: '/person/%E0%A4%A',
      isLiving: false,
    });
  });

  it('resolves /tree query params (focus, anchor, branch) and enforces living-person privacy', () => {
    const { bundle, peopleBySlug, peopleById, placesBySlug, placesById } = buildTestFixtures();
    const opts = { siteConfig: testSiteConfig };

    expect(
      resolveSharePageContext(
        'page',
        '/tree',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/tree',
      pageTitle: 'Alder Family Tree',
      shareKind: 'tree',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/tree',
        '?branch=mercer',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/tree?branch=mercer',
      pageTitle: 'Mercer Line Family Tree',
      shareKind: 'tree',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/tree',
        '?focus=elias-alder',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/tree?focus=elias-alder',
      pageTitle: `Elias Alder - ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`,
      shareKind: 'tree',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/tree',
        '?anchor=per_clara&surface=fan',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/tree?anchor=per_clara&surface=fan',
      pageTitle: `Clara Mercer - ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`,
      shareKind: 'tree',
      isLiving: false,
    });

    const livingFocus = resolveSharePageContext(
      'page',
      '/tree',
      '?focus=sidney-jones',
      peopleBySlug,
      placesBySlug,
      peopleById,
      bundle,
      placesById,
      opts
    );
    expect(livingFocus.isLiving).toBe(true);
    expect(livingFocus.shareKind).toBe('tree');
    expect(livingFocus.pageTitle).toBe('Alder Family Tree');
    expect(livingFocus.pageTitle).not.toContain('Sidney');

    const livingAnchorWithDeceasedFocus = resolveSharePageContext(
      'page',
      '/tree',
      '?focus=elias-alder&anchor=per_sidney',
      peopleBySlug,
      placesBySlug,
      peopleById,
      bundle,
      placesById,
      opts
    );
    expect(livingAnchorWithDeceasedFocus.isLiving).toBe(true);
    expect(livingAnchorWithDeceasedFocus.pageTitle).toBe('Alder Family Tree');

    const redactedAnchor = resolveSharePageContext(
      'page',
      '/tree',
      '?anchor=per_redacted&branch=mercer',
      peopleBySlug,
      placesBySlug,
      peopleById,
      bundle,
      placesById,
      opts
    );
    expect(redactedAnchor.isLiving).toBe(true);
    expect(redactedAnchor.pageTitle).toBe('Mercer Line Family Tree');
  });

  it('resolves /map query params (person, place) by slug or id and enforces living-person privacy', () => {
    const { bundle, peopleBySlug, peopleById, placesBySlug, placesById } = buildTestFixtures();
    const opts = { siteConfig: testSiteConfig };

    expect(
      resolveSharePageContext(
        'page',
        '/map',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/map',
      pageTitle: `Alder ${KINLOOM_VOCABULARY.map.title}`,
      shareKind: 'map',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/map',
        '?person=per_elias',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/map?person=per_elias',
      pageTitle: `Elias Alder — ${KINLOOM_VOCABULARY.map.title}`,
      shareKind: 'map',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/map',
        '?place=plc_oxford',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/map?place=plc_oxford',
      pageTitle: `Oxford, Massachusetts — ${KINLOOM_VOCABULARY.map.title}`,
      shareKind: 'map',
      isLiving: false,
    });

    const livingPersonMap = resolveSharePageContext(
      'page',
      '/map',
      '?person=sidney-jones&place=oxford-ma',
      peopleBySlug,
      placesBySlug,
      peopleById,
      bundle,
      placesById,
      opts
    );
    expect(livingPersonMap.isLiving).toBe(true);
    expect(livingPersonMap.shareKind).toBe('map');
    expect(livingPersonMap.pageTitle).toBe(`Alder ${KINLOOM_VOCABULARY.map.title}`);
    expect(livingPersonMap.pageTitle).not.toContain('Sidney');

    const redactedPersonMap = resolveSharePageContext(
      'page',
      '/map',
      '?person=per_redacted',
      peopleBySlug,
      placesBySlug,
      peopleById,
      bundle,
      placesById,
      opts
    );
    expect(redactedPersonMap.isLiving).toBe(true);
    expect(redactedPersonMap.pageTitle).toBe(`Alder ${KINLOOM_VOCABULARY.map.title}`);
  });

  it('resolves /time and /evidence with descriptive titles and typed ShareContentKind', () => {
    const { bundle, peopleBySlug, peopleById, placesBySlug, placesById } = buildTestFixtures();
    const opts = { siteConfig: testSiteConfig };

    expect(
      resolveSharePageContext(
        'page',
        '/time',
        '?year=1885',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/time?year=1885',
      pageTitle: 'Historical Snapshot 1885',
      shareKind: 'time',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/time',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        opts
      )
    ).toEqual({
      targetPath: '/time',
      pageTitle: 'Historical Snapshot 1880',
      shareKind: 'time',
      isLiving: false,
    });

    expect(resolveSharePageContext('page', '/time', '?year=invalid', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/time?year=invalid',
      pageTitle: 'Historical Snapshot',
      shareKind: 'time',
      isLiving: false,
    });

    expect(resolveSharePageContext('page', '/evidence', '?tab=sources', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/evidence?tab=sources',
      pageTitle: KINLOOM_VOCABULARY.evidence.heading,
      shareKind: 'evidence',
      isLiving: false,
    });
  });

  it('resolves /stories/:slug and /recipes/:slug from document title or readable slug fallback', () => {
    const { peopleBySlug, placesBySlug, peopleById, bundle, placesById } = buildTestFixtures();

    expect(
      resolveSharePageContext(
        'page',
        '/stories/the-homestead-fire',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        {
          siteConfig: testSiteConfig,
          documentTitle: 'The Homestead Fire of 1884 — Alder Family Archive',
        }
      )
    ).toEqual({
      targetPath: '/stories/the-homestead-fire',
      pageTitle: 'The Homestead Fire of 1884',
      shareKind: 'story',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/stories/the-homestead-fire',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        {
          siteConfig: testSiteConfig,
          documentTitle: 'Alder Family Archive',
        }
      )
    ).toEqual({
      targetPath: '/stories/the-homestead-fire',
      pageTitle: 'The Homestead Fire',
      shareKind: 'story',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/recipes/grandmas-apple-pie',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        {
          siteConfig: testSiteConfig,
          documentTitle: 'Grandma’s Apple Pie — Alder Family Archive',
        }
      )
    ).toEqual({
      targetPath: '/recipes/grandmas-apple-pie',
      pageTitle: 'Grandma’s Apple Pie',
      shareKind: 'recipe',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/recipes/oatmeal_raisin-cookies',
        '',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById,
        {
          siteConfig: testSiteConfig,
          documentTitle: 'Recipe Not Found — Alder Family Archive',
        }
      )
    ).toEqual({
      targetPath: '/recipes/oatmeal_raisin-cookies',
      pageTitle: 'Oatmeal Raisin Cookies',
      shareKind: 'recipe',
      isLiving: false,
    });

    expect(resolveSharePageContext('page', '/stories/%E0%A4%A', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/stories/%E0%A4%A',
      shareKind: 'story',
      isLiving: false,
    });

    expect(resolveSharePageContext('page', '/recipes/%E0%A4%A', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/recipes/%E0%A4%A',
      shareKind: 'recipe',
      isLiving: false,
    });
  });

  it('preserves existing /place/:slug, /kinship, /books, and archive mode behavior', () => {
    const { bundle, peopleBySlug, peopleById, placesBySlug, placesById } = buildTestFixtures();

    expect(resolveSharePageContext('archive', '/time', '?year=1885', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/',
      isLiving: false,
    });

    expect(resolveSharePageContext('page', '/place/oxford-ma', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/place/oxford-ma',
      pageTitle: 'Oxford, Massachusetts',
      shareKind: 'place',
      isLiving: false,
    });

    expect(
      resolveSharePageContext(
        'page',
        '/kinship',
        '?from=elias-alder&to=clara-mercer',
        peopleBySlug,
        placesBySlug,
        peopleById,
        bundle,
        placesById
      )
    ).toEqual({
      targetPath: '/kinship?from=elias-alder&to=clara-mercer',
      pageTitle: 'Elias Alder & Clara Mercer (Spouse)',
      shareKind: 'kinship',
      isLiving: false,
    });

    expect(resolveSharePageContext('page', '/books', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/books',
      pageTitle: 'Family Book',
      shareKind: 'book',
      isLiving: false,
    });
  });
});

describe('TopBarShareModal living-person privacy integration', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.title = '';
  });

  it('shows the private-archive privacy cue and skips mintOgPreviewKey on /person/:id for a living person', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const { bundle } = buildTestFixtures();
    const mintOgPreviewKey = vi.fn(async () => ({
      key: 'og_should_not_mint',
      query_param: 'og' as const,
    }));
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: async ({ next } = {}) => ({
        invite: {
          token: 'inv_living_id',
          label: 'Shared by Steward',
          created_by: 'steward@example.org',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: '2026-12-29T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://archive.example.com/invite/inv_living_id',
        share_url: `https://archive.example.com/invite/inv_living_id?next=${encodeURIComponent(next ?? '/')}`,
        reused: false,
      }),
      mintOgPreviewKey,
    };

    const editorSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'steward@example.org',
      displayName: 'Archive Steward',
      role: 'admin' as const,
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          dataSource={dataSource}
          siteConfig={testSiteConfig}
          initialBundle={bundle}
          session={editorSession}
        >
          <TopBarShareModal mode="page" pathname="/person/per_sidney" search="" onClose={() => {}} />
        </ArchiveDataProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const modal = document.body.querySelector('[data-testid="share-invite-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain(
      'Includes private details for living family — share only with trusted relatives.'
    );
    expect(modal?.textContent).not.toContain('Sidney Jones');
    expect(mintOgPreviewKey).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });
});

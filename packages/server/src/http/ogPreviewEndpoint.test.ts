import { type Place, parseKinloomConfig, type RawPerson } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { signOgPreviewKey } from './ogPreviewKey.js';
import { createKinloomServer } from './router.js';
import { createOgPreviewRouteHandler } from './routes/ogRoutes.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    canonicalUrl: 'https://archive.example.com',
  },
  privacy: {
    referenceYear: 2026,
    stripLivingPortraits: true,
    privateModeShowsBirthDate: false,
  },
  brand: {
    dynamicOg: true,
  },
});

const SESSION_SECRET = 'test-session-secret-0123456789abcdef';
const PREVIOUS_SESSION_SECRET = 'prev-session-secret-fedcba9876543210';

const DECEASED_PERSON: RawPerson = {
  id: 'per_arthur',
  slug: 'arthur-alder',
  given_name: 'Arthur',
  surname: 'Alder',
  full_name: 'Arthur Alder',
  alt_names: [],
  sex: 'M',
  lineage_group: 'alder',
  birth_edtf: '1898',
  death_edtf: '1974',
  is_living: false,
  portrait_url: null,
};

const LIVING_PERSON: RawPerson = {
  id: 'per_alex',
  slug: 'alex-garcia',
  given_name: 'Alex',
  surname: 'Garcia',
  full_name: 'Alex Garcia',
  alt_names: [],
  sex: 'U',
  lineage_group: 'alder',
  birth_edtf: '1992',
  death_edtf: '',
  is_living: true,
  portrait_url: null,
};

const SAFE_PLACE: Place = {
  id: 'pla_portland',
  slug: 'portland-oregon',
  name: 'Portland',
  full_name: 'Portland, Oregon',
  place_type: 'town',
  parent_id: null,
  lat: 45.5152,
  lng: -122.6784,
  summary: 'Historic shipwright port on the Willamette River.',
};

const LIVING_NAMED_PLACE: Place = {
  id: 'pla_alex_home',
  slug: 'alex-garcia-house',
  name: 'Alex Garcia House',
  full_name: 'Alex Garcia House, Oregon',
  place_type: 'town',
  parent_id: null,
  lat: 45.5,
  lng: -122.6,
  summary: 'Residence of Alex Garcia.',
};

async function createSeededServer(options?: {
  readonly mode?: 'private' | 'public';
  readonly previousSessionSecret?: string;
}) {
  const ports = createInMemoryServerPorts(SITE_CONFIG, { initialIso: '2026-06-15T00:00:00Z' });
  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
    nowIso: '2026-06-15T00:00:00Z',
    operations: [
      {
        entity_type: 'person',
        entity_id: DECEASED_PERSON.id,
        slug: DECEASED_PERSON.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed deceased person',
        has_primary_source: true,
        before_json: null,
        after_json: DECEASED_PERSON,
      },
      {
        entity_type: 'person',
        entity_id: LIVING_PERSON.id,
        slug: LIVING_PERSON.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed living person',
        has_primary_source: true,
        before_json: null,
        after_json: LIVING_PERSON,
      },
      {
        entity_type: 'place',
        entity_id: SAFE_PLACE.id,
        slug: SAFE_PLACE.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed safe place',
        has_primary_source: true,
        before_json: null,
        after_json: SAFE_PLACE,
      },
      {
        entity_type: 'place',
        entity_id: LIVING_NAMED_PLACE.id,
        slug: LIVING_NAMED_PLACE.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed living-named place',
        has_primary_source: true,
        before_json: null,
        after_json: LIVING_NAMED_PLACE,
      },
    ],
  });

  const server = createKinloomServer({
    siteConfig: SITE_CONFIG,
    ports,
    mode: options?.mode ?? 'private',
    sessionSecret: SESSION_SECRET,
    ...(options?.previousSessionSecret ? { previousSessionSecret: options.previousSessionSecret } : {}),
  });

  return { server, ports };
}

describe('GET /api/og/preview', () => {
  it('returns verified InvitePreviewDestination with relative authorized /og/*.png?og= imageUrl and strict privacy headers', async () => {
    const { server } = await createSeededServer();
    const personKey = await signOgPreviewKey({ kind: 'person', id: DECEASED_PERSON.id }, SESSION_SECRET);

    const res = await server.fetch(
      new Request(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(personKey)}`
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');

    const body = (await res.json()) as {
      destination: { kind: string; title: string; description?: string; imageUrl?: string } | null;
    };
    expect(body.destination).not.toBeNull();
    expect(body.destination?.kind).toBe('person');
    expect(body.destination?.title).toContain('Arthur Alder');
    expect(body.destination?.title).not.toContain('| Alder Family Archive');
    expect(body.destination?.description).toContain('Arthur Alder');
    expect(body.destination?.imageUrl).toBe(
      `/og/person/${encodeURIComponent(DECEASED_PERSON.id)}.png?og=${encodeURIComponent(personKey)}`
    );

    // Direct ?og= key must never grant session or archive data access
    const archiveRes = await server.fetch(
      new Request(`https://archive.example.com/api/bundle?og=${encodeURIComponent(personKey)}`)
    );
    expect([401, 403]).toContain(archiveRes.status);
  });

  it('supports secret rotation via previousSessionSecret', async () => {
    const { server } = await createSeededServer({ previousSessionSecret: PREVIOUS_SESSION_SECRET });
    const rotatedKey = await signOgPreviewKey({ kind: 'place', id: SAFE_PLACE.id }, PREVIOUS_SESSION_SECRET);

    const res = await server.fetch(
      new Request(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/place/portland-oregon')}&og=${encodeURIComponent(rotatedKey)}`
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const body = (await res.json()) as {
      destination: { kind: string; title: string; imageUrl?: string } | null;
    };
    expect(body.destination).toMatchObject({
      kind: 'place',
      title: 'Portland, Oregon',
      imageUrl: `/og/place/${encodeURIComponent(SAFE_PLACE.id)}.png?og=${encodeURIComponent(rotatedKey)}`,
    });
  });

  it('fails closed with uniform { destination: null } for living people, living-named places, tampered keys, missing keys, and invalid paths', async () => {
    const { server } = await createSeededServer();
    const deceasedKey = await signOgPreviewKey({ kind: 'person', id: DECEASED_PERSON.id }, SESSION_SECRET);
    const livingPersonKey = await signOgPreviewKey({ kind: 'person', id: LIVING_PERSON.id }, SESSION_SECRET);
    const livingPlaceKey = await signOgPreviewKey(
      { kind: 'place', id: LIVING_NAMED_PLACE.id },
      SESSION_SECRET
    );
    const tamperedKey = `${deceasedKey.slice(0, -1)}${deceasedKey.endsWith('a') ? 'b' : 'a'}`;

    const cases = [
      // Living person with valid key signed directly for them
      `/api/og/preview?path=${encodeURIComponent('/person/alex-garcia')}&og=${encodeURIComponent(livingPersonKey)}`,
      // Living person referenced in tree focus param
      `/api/og/preview?path=${encodeURIComponent('/tree?focus=alex-garcia')}&og=${encodeURIComponent(
        await signOgPreviewKey({ kind: 'tree', focus: LIVING_PERSON.id }, SESSION_SECRET)
      )}`,
      // Place naming a living person
      `/api/og/preview?path=${encodeURIComponent('/place/alex-garcia-house')}&og=${encodeURIComponent(livingPlaceKey)}`,
      // Tampered key on deceased person
      `/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(tamperedKey)}`,
      // Key minted for one entity used on another
      `/api/og/preview?path=${encodeURIComponent('/place/portland-oregon')}&og=${encodeURIComponent(deceasedKey)}`,
      // Missing entity
      `/api/og/preview?path=${encodeURIComponent('/person/missing-person')}&og=${encodeURIComponent(deceasedKey)}`,
      // Missing ?og= key
      `/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}`,
      // Missing path
      `/api/og/preview?og=${encodeURIComponent(deceasedKey)}`,
      // Root path
      `/api/og/preview?path=%2F&og=${encodeURIComponent(deceasedKey)}`,
      // External path
      `/api/og/preview?path=${encodeURIComponent('https://evil.example/person/arthur-alder')}&og=${encodeURIComponent(deceasedKey)}`,
    ];

    for (const reqPath of cases) {
      const res = await server.fetch(new Request(`https://archive.example.com${reqPath}`));
      expect(res.status, reqPath).toBe(200);
      expect(res.headers.get('cache-control'), reqPath).toBe('private, no-store');
      expect(res.headers.get('referrer-policy'), reqPath).toBe('no-referrer');
      const body = (await res.json()) as { destination: unknown };
      expect(body, reqPath).toEqual({ destination: null });
    }
  });

  it('returns { destination: null } in public mode and fails closed on store errors', async () => {
    const { server: publicServer } = await createSeededServer({ mode: 'public' });
    const key = await signOgPreviewKey({ kind: 'person', id: DECEASED_PERSON.id }, SESSION_SECRET);
    const pubRes = await publicServer.fetch(
      new Request(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(key)}`
      )
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('cache-control')).toBe('private, no-store');
    expect(pubRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await pubRes.json()).toEqual({ destination: null });

    const throwingHandler = createOgPreviewRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: {
        getEntity: async () => {
          throw new Error('store unavailable');
        },
      },
      clock: {
        now: () => new Date('2026-06-15T00:00:00Z'),
        nowIso: () => '2026-06-15T00:00:00Z',
        currentYear: () => 2026,
      },
      mode: 'private',
      sessionSecret: SESSION_SECRET,
    });

    const errRes = await throwingHandler({
      request: new Request('https://archive.example.com/api/og/preview'),
      url: new URL(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(key)}`
      ),
      pathname: '/api/og/preview',
      segments: ['api', 'og', 'preview'],
      method: 'GET',
      isSecure: true,
      auth: {
        principal: { kind: 'anonymous' },
        authMethod: 'none',
        bearerRejected: false,
        inviteToken: null,
      },
    });
    expect(errRes).not.toBeNull();
    expect(errRes?.status).toBe(200);
    expect(errRes?.headers.get('cache-control')).toBe('private, no-store');
    expect(errRes?.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await errRes?.json()).toEqual({ destination: null });
  });
});

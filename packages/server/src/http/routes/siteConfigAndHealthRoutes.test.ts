import { type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createOpenFinancePlugin, OPEN_FINANCE_PLUGIN_ID } from '../../plugins/openFinance.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { createKinloomServer } from '../router.js';
import { getSessionCookieName, signSessionToken } from '../session.js';
import { buildUnauthenticatedPrivateShellConfig } from './wikiRoutes.js';

const ORIGIN = 'https://hawthorne.archive.example';
const SESSION_SECRET = 'site-config-health-test-session-secret-32chars';

async function makeAdminCookie(email: string): Promise<string> {
  const clock = {
    now: () => new Date('2026-11-29T12:00:00Z'),
    nowIso: () => '2026-11-29T12:00:00.000Z',
    currentYear: () => 2026,
  };
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email, role: 'admin', display_name: 'Archive Steward' },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('GET/HEAD /api/health and GET /api/site-config routes', () => {
  it('serves GET/HEAD /api/health, privacy-redacted private /api/site-config, and full authenticated/public /api/site-config', async () => {
    const fullSiteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Hawthorne Family Archive',
        familyName: 'Hawthorne',
        gedcomSourceName: 'HAWTHORNE_ARCHIVE',
        description: 'Private archival explorer.',
      },
      theme: { accent: '#3B5998' },
      brand: { siteName: 'Hawthorne Crest', surface: 'parchment' },
      wiki: { allowTalk: true },
      plugins: ['open-finance'],
      defaultBranchId: 'hawthorne',
      branches: [
        {
          id: 'hawthorne',
          label: 'Hawthorne Line',
          surnames: ['Hawthorne'],
          lineageGroups: ['ancestor'],
          supportsDirectMode: true,
        },
      ],
    });

    // Also verify minimal config without optional theme/brand/wiki/plugins omits undefined keys
    const minimalRaw: KinloomSiteConfig = {
      schemaVersion: 1,
      site: fullSiteConfig.site,
      branches: fullSiteConfig.branches,
      lineageSections: [],
      featuredKinshipPairs: [],
      migrationEras: [],
      mapDefaults: fullSiteConfig.mapDefaults,
      privacy: fullSiteConfig.privacy,
    };
    const minimalShell = buildUnauthenticatedPrivateShellConfig(minimalRaw);
    expect(minimalShell.branches).toEqual([]);
    expect(minimalShell.theme).toBeUndefined();
    expect(minimalShell.brand).toBeUndefined();
    expect(minimalShell.wiki).toBeUndefined();
    expect(minimalShell.plugins).toBeUndefined();

    const ports = createInMemoryServerPorts(fullSiteConfig);
    await ports.repository.upsertUser({
      email: 'steward@hawthorne.archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: '2026-11-29T00:00:00Z',
      last_login_at: null,
    });

    const privateServer = createKinloomServer({
      siteConfig: fullSiteConfig,
      mode: 'private',
      ports: { ...ports, plugins: [createOpenFinancePlugin()] },
      sessionSecret: SESSION_SECRET,
    });

    // GET & HEAD /api/health work unauthenticated with no-store caching
    const getHealth = await privateServer.fetch(new Request(`${ORIGIN}/api/health`));
    expect(getHealth.status).toBe(200);
    expect(getHealth.headers.get('cache-control')).toBe('no-store');
    expect(await getHealth.json()).toEqual({
      ok: true,
      status: 'ok',
      version: KINLOOM_SERVER_VERSION,
    });

    const headHealth = await privateServer.fetch(new Request(`${ORIGIN}/api/health`, { method: 'HEAD' }));
    expect(headHealth.status).toBe(200);
    expect(headHealth.headers.get('cache-control')).toBe('no-store');
    expect(await headHealth.text()).toBe('');

    // Unauthenticated private GET /api/site-config returns redacted shell config + enabledServerPlugins
    const anonPrivate = await privateServer.fetch(new Request(`${ORIGIN}/api/site-config`));
    expect(anonPrivate.status).toBe(200);
    expect(anonPrivate.headers.get('cache-control')).toBe('private, no-store');
    const anonBody = (await anonPrivate.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      authenticated: boolean;
      enabledServerPlugins: string[];
    };
    expect(anonBody.mode).toBe('private');
    expect(anonBody.authenticated).toBe(false);
    expect(anonBody.siteConfig.site.title).toBe('Hawthorne Family Archive');
    expect(anonBody.siteConfig.theme?.accent).toBe('#3B5998');
    expect(anonBody.siteConfig.brand?.siteName).toBe('Hawthorne Crest');
    expect(anonBody.siteConfig.branches).toEqual([]);
    expect(anonBody.enabledServerPlugins).toEqual([OPEN_FINANCE_PLUGIN_ID]);

    // Authenticated private GET /api/site-config returns full branches
    const adminCookie = await makeAdminCookie('steward@hawthorne.archive.example');
    const authPrivate = await privateServer.fetch(
      new Request(`${ORIGIN}/api/site-config`, { headers: { cookie: adminCookie } })
    );
    expect(authPrivate.status).toBe(200);
    const authBody = (await authPrivate.json()) as {
      siteConfig: KinloomSiteConfig;
      authenticated: boolean;
    };
    expect(authBody.authenticated).toBe(true);
    expect(authBody.siteConfig.branches).toHaveLength(1);

    // Public archive exposes full siteConfig to anonymous visitors with cache-control: no-cache
    const publicServer = createKinloomServer({
      siteConfig: fullSiteConfig,
      mode: 'public',
      ports,
      sessionSecret: SESSION_SECRET,
    });
    const anonPublic = await publicServer.fetch(new Request(`${ORIGIN}/api/site-config`));
    expect(anonPublic.status).toBe(200);
    expect(anonPublic.headers.get('cache-control')).toBe('no-cache');
    const publicBody = (await anonPublic.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      authenticated: boolean;
    };
    expect(publicBody.mode).toBe('public');
    expect(publicBody.authenticated).toBe(false);
    expect(publicBody.siteConfig.branches).toHaveLength(1);

    // Also exercise filtered /api/revisions query parameters and 304 ETag export responses
    const revRes = await privateServer.fetch(
      new Request(
        `${ORIGIN}/api/revisions?entity_type=person&entity_id=per_1&batch_id=bat_1&author_type=human&cursor=10&limit=5`,
        { headers: { cookie: adminCookie } }
      )
    );
    expect(revRes.status).toBe(200);

    const yaml200 = await privateServer.fetch(
      new Request(`${ORIGIN}/api/export/yaml`, { headers: { cookie: adminCookie } })
    );
    expect(yaml200.status).toBe(200);
    const yamlEtag = yaml200.headers.get('etag') ?? '';
    const yaml304 = await privateServer.fetch(
      new Request(`${ORIGIN}/api/export/yaml`, {
        headers: { cookie: adminCookie, 'if-none-match': yamlEtag },
      })
    );
    expect(yaml304.status).toBe(304);

    const snap200 = await privateServer.fetch(
      new Request(`${ORIGIN}/api/export/snapshot`, { headers: { cookie: adminCookie } })
    );
    expect(snap200.status).toBe(200);
    const snapEtag = snap200.headers.get('etag') ?? '';
    const snap304 = await privateServer.fetch(
      new Request(`${ORIGIN}/api/export/snapshot`, {
        headers: { cookie: adminCookie, 'if-none-match': snapEtag },
      })
    );
    expect(snap304.status).toBe(304);
  });
});

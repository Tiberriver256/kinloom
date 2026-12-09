import { type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createOpenFinancePlugin, OPEN_FINANCE_PLUGIN_ID } from '../../plugins/openFinance.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { normalizeServerRouteTemplate } from '../pluginLifecycle.js';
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

  it('serves GET /api/bootstrap with privacy-safe shell for anonymous private callers and full hydrated payload for authorized callers', async () => {
    expect(normalizeServerRouteTemplate('/api/bootstrap')).toBe('/api/bootstrap');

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
      pronunciations: {
        Hawthorne: { phonetic: 'HAW-thorn' },
      },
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

    const ports = createInMemoryServerPorts(fullSiteConfig);
    await ports.repository.upsertUser({
      email: 'steward@hawthorne.archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: '2026-11-29T00:00:00Z',
      last_login_at: null,
    });
    const invite = await ports.repository.createInvite({
      token: 'inv_bootstrap_viewer',
      label: 'Family Reunion Guest',
      created_by: 'steward@hawthorne.archive.example',
      created_at: '2026-11-29T00:00:00Z',
      expires_at: null,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });

    const mockMcpPlugin = {
      id: 'kinloom-mcp-server',
      name: 'MCP Server',
      version: '1.0.0',
      getStatus: async () => ({ status: 'active' as const, summary: 'Active' }),
      getReadonlySettings: async () => ({ auth_mode: 'oauth' }),
    };

    const privateServer = createKinloomServer({
      siteConfig: fullSiteConfig,
      mode: 'private',
      ports: { ...ports, plugins: [createOpenFinancePlugin(), mockMcpPlugin] },
      sessionSecret: SESSION_SECRET,
    });

    // 1. Unauthenticated private caller receives redacted shell config, anonymous session,
    //    canReadArchive=false, and NO pronunciations or onboarding.
    const anonPrivate = await privateServer.fetch(new Request(`${ORIGIN}/api/bootstrap`));
    expect(anonPrivate.status).toBe(200);
    expect(anonPrivate.headers.get('cache-control')).toBe('private, no-store');
    expect(anonPrivate.headers.get('vary')).toBe('Cookie, Authorization');
    const anonPrivateBody = (await anonPrivate.json()) as Record<string, unknown>;
    expect(anonPrivateBody['mode']).toBe('private');
    expect(anonPrivateBody['authenticated']).toBe(false);
    expect(anonPrivateBody['enabledServerPlugins']).toEqual([OPEN_FINANCE_PLUGIN_ID, 'kinloom-mcp-server']);
    expect((anonPrivateBody['siteConfig'] as KinloomSiteConfig).branches).toEqual([]);
    expect((anonPrivateBody['siteConfig'] as KinloomSiteConfig).pronunciations).toBeUndefined();
    expect(anonPrivateBody['session']).toEqual({ authenticated: false, principal_kind: 'anonymous' });
    expect((anonPrivateBody['capabilities'] as { canReadArchive?: boolean }).canReadArchive).toBe(false);
    expect(anonPrivateBody['pronunciations']).toBeUndefined();
    expect(anonPrivateBody['onboarding']).toBeUndefined();

    // 2. Authenticated user on private archive receives full config, MCP capability,
    //    merged pronunciations, and onboarding session state.
    const adminCookie = await makeAdminCookie('steward@hawthorne.archive.example');
    const authPrivate = await privateServer.fetch(
      new Request(`${ORIGIN}/api/bootstrap`, { headers: { cookie: adminCookie } })
    );
    expect(authPrivate.status).toBe(200);
    expect(authPrivate.headers.get('cache-control')).toBe('private, no-store');
    expect(authPrivate.headers.get('vary')).toBe('Cookie, Authorization');
    const authPrivateBody = (await authPrivate.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      authenticated: boolean;
      session: { authenticated: boolean; principal_kind: string; email?: string; role?: string };
      capabilities: {
        canReadArchive?: boolean;
        canEdit: boolean;
        hasMcp?: boolean;
        mcpEndpointUrl?: string;
        mcpAuthMode?: string;
      };
      pronunciations: Record<string, { phonetic?: string }>;
      onboarding: { state: unknown; is_first_login: boolean; should_auto_open_tutorial_modal: boolean };
    };
    expect(authPrivateBody.mode).toBe('private');
    expect(authPrivateBody.authenticated).toBe(true);
    expect(authPrivateBody.siteConfig.branches).toHaveLength(1);
    expect(authPrivateBody.session).toMatchObject({
      authenticated: true,
      principal_kind: 'user',
      email: 'steward@hawthorne.archive.example',
      role: 'admin',
    });
    expect(authPrivateBody.capabilities.canReadArchive).toBe(true);
    expect(authPrivateBody.capabilities.canEdit).toBe(true);
    expect(authPrivateBody.capabilities.hasMcp).toBe(true);
    expect(authPrivateBody.capabilities.mcpEndpointUrl).toBe(`${ORIGIN}/mcp`);
    expect(authPrivateBody.capabilities.mcpAuthMode).toBe('oauth');
    expect(authPrivateBody.pronunciations['Hawthorne']?.phonetic).toBe('HAW-thorn');
    expect(authPrivateBody.onboarding).toBeDefined();
    expect(typeof authPrivateBody.onboarding.is_first_login).toBe('boolean');

    // 3. Invite viewer on private archive receives full config and pronunciations, omits onboarding.
    const inviteToken = await signSessionToken({
      secret: SESSION_SECRET,
      clock: {
        now: () => new Date('2026-11-29T12:00:00Z'),
        nowIso: () => '2026-11-29T12:00:00.000Z',
        currentYear: () => 2026,
      },
      ttlSeconds: 3600,
      payload: { kind: 'invite_viewer', invite_token: invite.token, label: invite.label },
    });
    const inviteCookie = `${getSessionCookieName(true)}=${inviteToken}`;
    const inviteRes = await privateServer.fetch(
      new Request(`${ORIGIN}/api/bootstrap`, { headers: { cookie: inviteCookie } })
    );
    expect(inviteRes.status).toBe(200);
    expect(inviteRes.headers.get('cache-control')).toBe('private, no-store');
    expect(inviteRes.headers.get('vary')).toBe('Cookie, Authorization');
    const inviteBody = (await inviteRes.json()) as Record<string, unknown>;
    expect(inviteBody['authenticated']).toBe(true);
    expect((inviteBody['siteConfig'] as KinloomSiteConfig).branches).toHaveLength(1);
    expect((inviteBody['capabilities'] as { canReadArchive?: boolean }).canReadArchive).toBe(true);
    expect(inviteBody['pronunciations']).toBeDefined();
    expect(inviteBody['onboarding']).toBeUndefined();

    // 4. Anonymous visitor on public archive receives full config, canReadArchive=true,
    //    and merged pronunciations, with no onboarding.
    const publicServer = createKinloomServer({
      siteConfig: fullSiteConfig,
      mode: 'public',
      ports,
      sessionSecret: SESSION_SECRET,
    });
    const anonPublic = await publicServer.fetch(new Request(`${ORIGIN}/api/bootstrap`));
    expect(anonPublic.status).toBe(200);
    expect(anonPublic.headers.get('cache-control')).toBe('no-store');
    expect(anonPublic.headers.get('vary')).toBe('Cookie, Authorization');
    const anonPublicBody = (await anonPublic.json()) as Record<string, unknown>;
    expect(anonPublicBody['mode']).toBe('public');
    expect(anonPublicBody['authenticated']).toBe(false);
    expect((anonPublicBody['siteConfig'] as KinloomSiteConfig).branches).toHaveLength(1);
    expect((anonPublicBody['capabilities'] as { canReadArchive?: boolean }).canReadArchive).toBe(true);
    expect(anonPublicBody['pronunciations']).toBeDefined();
    expect(anonPublicBody['onboarding']).toBeUndefined();
  });

  it('isolates failures in optional GET /api/bootstrap sub-fetches (MCP, pronunciations, onboarding) without returning 500', async () => {
    const fullSiteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Hawthorne Family Archive',
        familyName: 'Hawthorne',
        gedcomSourceName: 'HAWTHORNE_ARCHIVE',
        description: 'Private archival explorer.',
      },
      pronunciations: {
        Hawthorne: { phonetic: 'HAW-thorn' },
      },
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

    const ports = createInMemoryServerPorts(fullSiteConfig);
    await ports.repository.upsertUser({
      email: 'steward@hawthorne.archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: '2026-11-29T00:00:00Z',
      last_login_at: null,
    });
    const adminCookie = await makeAdminCookie('steward@hawthorne.archive.example');

    const failingPronunciationStore = {
      adapterKind: 'in-memory' as const,
      list: async () => {
        throw new Error('D1 transient read failure (pronunciations)');
      },
      upsert: ports.pronunciationLexiconStore.upsert.bind(ports.pronunciationLexiconStore),
      delete: ports.pronunciationLexiconStore.delete.bind(ports.pronunciationLexiconStore),
    };
    const failingOnboardingStore = {
      adapterKind: 'in-memory' as const,
      get: async () => {
        throw new Error('no such table: user_onboarding');
      },
      markFirstLoginIfUnset: ports.userOnboardingStore.markFirstLoginIfUnset.bind(ports.userOnboardingStore),
      patch: ports.userOnboardingStore.patch.bind(ports.userOnboardingStore),
    };

    // 1. All three optional sub-fetches reject -> 200 OK with core siteConfig/session/capabilities intact
    const allFailingServer = createKinloomServer({
      siteConfig: fullSiteConfig,
      mode: 'private',
      ports: {
        ...ports,
        pronunciationLexiconStore: failingPronunciationStore,
        userOnboardingStore: failingOnboardingStore,
        plugins: [
          createOpenFinancePlugin(),
          {
            id: 'kinloom-mcp-server',
            name: 'MCP Server',
            version: '1.0.0',
            getStatus: async () => {
              throw new Error('MCP status lookup failed');
            },
          },
        ],
      },
      sessionSecret: SESSION_SECRET,
    });

    const allFailRes = await allFailingServer.fetch(
      new Request(`${ORIGIN}/api/bootstrap`, { headers: { cookie: adminCookie } })
    );
    expect(allFailRes.status).toBe(200);
    expect(allFailRes.headers.get('cache-control')).toBe('private, no-store');
    expect(allFailRes.headers.get('vary')).toBe('Cookie, Authorization');
    const allFailBody = (await allFailRes.json()) as Record<string, unknown>;
    expect(allFailBody['authenticated']).toBe(true);
    expect((allFailBody['siteConfig'] as KinloomSiteConfig).branches).toHaveLength(1);
    expect(allFailBody['session']).toMatchObject({
      authenticated: true,
      principal_kind: 'user',
      email: 'steward@hawthorne.archive.example',
    });
    expect(
      (allFailBody['capabilities'] as { canReadArchive?: boolean; hasMcp?: boolean }).canReadArchive
    ).toBe(true);
    expect((allFailBody['capabilities'] as { hasMcp?: boolean }).hasMcp).toBeUndefined();
    expect(allFailBody['pronunciations']).toBeUndefined();
    expect(allFailBody['onboarding']).toBeUndefined();

    // 2. Partial failure (only onboarding fails) -> pronunciations and MCP capability still succeed
    const partialFailingServer = createKinloomServer({
      siteConfig: fullSiteConfig,
      mode: 'private',
      ports: {
        ...ports,
        userOnboardingStore: failingOnboardingStore,
        plugins: [
          {
            id: 'kinloom-mcp-server',
            name: 'MCP Server',
            version: '1.0.0',
            getStatus: async () => ({ status: 'active' as const, summary: 'Active' }),
            getReadonlySettings: async () => ({ auth_mode: 'oauth' }),
          },
        ],
      },
      sessionSecret: SESSION_SECRET,
    });

    const partialRes = await partialFailingServer.fetch(
      new Request(`${ORIGIN}/api/bootstrap`, { headers: { cookie: adminCookie } })
    );
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as {
      authenticated: boolean;
      capabilities: { hasMcp?: boolean; mcpAuthMode?: string };
      pronunciations?: Record<string, { phonetic?: string }>;
      onboarding?: unknown;
    };
    expect(partialBody.authenticated).toBe(true);
    expect(partialBody.capabilities.hasMcp).toBe(true);
    expect(partialBody.capabilities.mcpAuthMode).toBe('oauth');
    expect(partialBody.pronunciations?.['Hawthorne']?.phonetic).toBe('HAW-thorn');
    expect(partialBody.onboarding).toBeUndefined();
  });
});

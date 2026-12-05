import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { KinloomServerPlugin, ServerSecurityEvent } from '../http/pluginLifecycle.js';
import { createKinloomServer } from '../http/router.js';
import { getSessionCookieName, signSessionToken } from '../http/session.js';
import {
  createSyntheticEvent,
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
import { computePkceS256Challenge } from './mcpServer/mcpOAuth.js';
import { createMcpServerPlugin, MCP_SERVER_PLUGIN_ID } from './mcpServerPlugin.js';

const TEST_SESSION_SECRET = 'test-secret-at-least-16-chars';

async function makeServer(opts: {
  mode?: 'public' | 'private';
  defaultEnabled?: boolean;
  defaultAllowAnonymousPublicReads?: boolean;
  defaultMaxRequestsPerMinute?: number;
  extraPlugins?: readonly KinloomServerPlugin[];
}) {
  const siteConfig = createSyntheticSiteConfig();
  const ports = createInMemoryServerPorts(siteConfig, {
    initialIso: '2026-12-04T12:00:00.000Z',
  });
  const deceased = createSyntheticHistoricalPerson({
    id: 'P-DECEASED',
    slug: 'john-stout',
    full_name: 'John Stout',
    given_name: 'John',
    surname: 'Stout',
  });
  const deceasedDescendant = createSyntheticHistoricalPerson({
    id: 'P-DECEASED-CHILD',
    slug: 'thomas-stout',
    full_name: 'Thomas Stout',
    given_name: 'Thomas',
    surname: 'Stout',
    birth_edtf: '1905-03-10',
    death_edtf: '1975-08-21',
  });
  const living = createSyntheticLivingPerson({
    id: 'P-LIVING',
    slug: 'secret-living',
    full_name: 'Secret Living Relative',
    given_name: 'Secret',
    surname: 'Living',
  });
  const historicalEvent = createSyntheticEvent({
    id: 'E-HISTORICAL',
    title: 'John Stout Homestead Purchase',
    summary: 'John Stout purchased farmland in 1898.',
    participants: [{ person_id: deceased.id, role: 'principal' }],
  });
  const livingParticipantEvent = createSyntheticEvent({
    id: 'E-LIVING-MIXED',
    title: 'Private Family Gathering With Living Relative',
    summary: 'Secret Living Relative attended a gathering with John Stout.',
    participants: [
      { person_id: deceased.id, role: 'principal' },
      { person_id: living.id, role: 'participant' },
    ],
  });

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_type: 'human', author_id: 'admin@archive.example', author_name: 'Admin' },
    nowIso: '2026-12-04T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: deceased.id,
        slug: deceased.slug,
        expected_parent_revision_id: null,
        summary: 'Seed deceased ancestor',
        has_primary_source: true,
        before_json: null,
        after_json: deceased,
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: deceasedDescendant.id,
        slug: deceasedDescendant.slug,
        expected_parent_revision_id: null,
        summary: 'Seed second deceased ancestor',
        has_primary_source: true,
        before_json: null,
        after_json: deceasedDescendant,
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: living.id,
        slug: living.slug,
        expected_parent_revision_id: null,
        summary: 'Seed living relative',
        has_primary_source: false,
        before_json: null,
        after_json: living,
      },
      {
        action: 'create',
        entity_type: 'event',
        entity_id: historicalEvent.id,
        slug: null,
        expected_parent_revision_id: null,
        summary: 'Seed historical homestead event',
        has_primary_source: true,
        before_json: null,
        after_json: historicalEvent,
      },
      {
        action: 'create',
        entity_type: 'event',
        entity_id: livingParticipantEvent.id,
        slug: null,
        expected_parent_revision_id: null,
        summary: 'Seed living-participant gathering event',
        has_primary_source: false,
        before_json: null,
        after_json: livingParticipantEvent,
      },
      {
        action: 'create',
        entity_type: 'kinship_edge',
        entity_id: 'K-DECEASED-TO-LIVING',
        slug: null,
        expected_parent_revision_id: null,
        summary: 'Link deceased to living bridge',
        has_primary_source: false,
        before_json: null,
        after_json: {
          from: deceased.id,
          to: living.id,
          relation: 'parent',
        },
      },
      {
        action: 'create',
        entity_type: 'kinship_edge',
        entity_id: 'K-LIVING-TO-DECEASED-CHILD',
        slug: null,
        expected_parent_revision_id: null,
        summary: 'Link living bridge to second deceased person',
        has_primary_source: false,
        before_json: null,
        after_json: {
          from: living.id,
          to: deceasedDescendant.id,
          relation: 'parent',
        },
      },
    ],
  });

  const siblingPlugin: KinloomServerPlugin = {
    id: 'kinloom-recipes',
    name: 'Recipes',
    mcpTools: [
      {
        name: 'list_heirlooms',
        description: 'List heirloom family recipes',
        inputSchema: z.object({}),
        requiredScope: 'archive:read' as const,
        privacy: 'deceased_only' as const,
        readOnly: true,
        execute: async () => [{ title: 'Grandma Apple Pie' }],
      },
      {
        name: 'huge_payload',
        description: 'Returns a payload larger than 64 KB for truncation testing',
        inputSchema: z.object({}),
        requiredScope: 'archive:read' as const,
        privacy: 'deceased_only' as const,
        readOnly: true,
        execute: async () => ({ blob: 'A'.repeat(80 * 1024) }),
      },
    ],
  };

  const mcpPlugin = createMcpServerPlugin({
    defaultEnabled: opts.defaultEnabled,
    defaultAllowAnonymousPublicReads: opts.defaultAllowAnonymousPublicReads,
    defaultMaxRequestsPerMinute: opts.defaultMaxRequestsPerMinute,
  });

  const server = createKinloomServer({
    sessionSecret: TEST_SESSION_SECRET,
    mode: opts.mode ?? 'public',
    siteConfig,
    ports: {
      ...ports,
      plugins: [mcpPlugin, siblingPlugin, ...(opts.extraPlugins ?? [])],
    },
  });

  return { server, ports, mcpPlugin };
}

async function mintOAuthAccessToken(params: {
  server: ReturnType<typeof createKinloomServer>;
  ports: ReturnType<typeof createInMemoryServerPorts>;
  email: string;
  displayName: string;
}): Promise<string> {
  await params.ports.repository.upsertUser({
    email: params.email,
    display_name: params.displayName,
    role: 'editor',
    added_by: 'admin@archive.example',
    added_at: '2026-12-04T12:00:00.000Z',
    last_login_at: '2026-12-04T12:00:00.000Z',
  });

  const regRes = await params.server.fetch(
    new Request('https://archive.example/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Meta Muse',
        redirect_uris: ['https://muse.example/oauth/callback'],
      }),
    })
  );
  expect(regRes.status).toBe(201);
  const reg = (await regRes.json()) as { client_id: string };

  const verifier = 'pkce-verifier-random-string-at-least-43-characters-long-12345';
  const challenge = await computePkceS256Challenge(verifier);
  const authUrl = new URL('https://archive.example/oauth/authorize');
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', reg.client_id);
  authUrl.searchParams.set('redirect_uri', 'https://muse.example/oauth/callback');
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', 'mint-state');
  authUrl.searchParams.set('resource', 'https://archive.example/mcp');

  const sessionToken = await signSessionToken({
    secret: TEST_SESSION_SECRET,
    clock: params.ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: params.email,
      display_name: params.displayName,
      role: 'editor',
    },
  });
  const cookieHeader = `${getSessionCookieName(true)}=${sessionToken}`;

  const consentRes = await params.server.fetch(
    new Request(authUrl.toString(), { headers: { Cookie: cookieHeader } })
  );
  expect(consentRes.status).toBe(200);
  const consentHtml = await consentRes.text();
  const csrfMatch = /name="csrf_token" value="([^"]+)"/.exec(consentHtml);
  expect(csrfMatch?.[1]).toBeTruthy();

  const form = new FormData();
  form.set('csrf_token', csrfMatch?.[1] ?? '');
  form.set('decision', 'approve');
  const approveRes = await params.server.fetch(
    new Request('https://archive.example/oauth/authorize', {
      method: 'POST',
      headers: { Cookie: cookieHeader, Origin: 'https://archive.example' },
      body: form,
    })
  );
  expect(approveRes.status).toBe(302);
  const code = new URL(approveRes.headers.get('Location') ?? '').searchParams.get('code') ?? '';

  const tokenRes = await params.server.fetch(
    new Request('https://archive.example/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://muse.example/oauth/callback',
        client_id: reg.client_id,
        code_verifier: verifier,
        resource: 'https://archive.example/mcp',
      }),
    })
  );
  expect(tokenRes.status).toBe(200);
  const tokenJson = (await tokenRes.json()) as { access_token: string };
  return tokenJson.access_token;
}

describe('kinloom-mcp-server plugin', () => {
  it('returns 404 on /mcp and /.well-known/oauth-protected-resource when disabled by default', async () => {
    const { server } = await makeServer({ defaultEnabled: false });
    const res = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    );
    expect(res.status).toBe(404);

    const wk = await server.fetch(
      new Request('https://archive.example/.well-known/oauth-protected-resource')
    );
    expect(wk.status).toBe(404);
  });

  it('rejects cross-origin DNS rebinding with 403 and unauthenticated requests with 401', async () => {
    const { server } = await makeServer({ defaultEnabled: true, mode: 'private' });
    const crossOrigin = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    );
    expect(crossOrigin.status).toBe(403);

    const noAuth = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('WWW-Authenticate')).toContain('Bearer');
  });

  it('serves deterministic tools/list including sibling plugin tools, enforces living-person redaction, and returns 405 on GET /mcp', async () => {
    const { server } = await makeServer({
      defaultEnabled: true,
      defaultAllowAnonymousPublicReads: true,
      mode: 'public',
    });

    const getRes = await server.fetch(new Request('https://archive.example/mcp', { method: 'GET' }));
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('Allow')).toBe('POST');

    const listRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'MCP-Protocol-Version': '2026-07-28',
          'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    };
    const names = listBody.result.tools.map((t) => t.name);
    expect(names).toContain('archive_overview');
    expect(names).toContain('search_people');
    expect(names).toContain('recipes_list_heirlooms');
    expect([...names].sort()).toEqual(names);
    expect(listBody.result.tools.every((t) => t.annotations.readOnlyHint === true)).toBe(true);

    // Search people must return deceased John Stout and NEVER leak living person
    const searchRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'search_people', arguments: { query: 'Stout' } },
        }),
      })
    );
    const searchJson = (await searchRes.json()) as { result: { content: { text: string }[] } };
    const text = searchJson.result.content[0]?.text ?? '';
    expect(text).toContain('John Stout');
    expect(text).not.toContain('Secret Living Relative');

    // Direct lookup of living person must be refused
    const livingRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_person', arguments: { id_or_slug: 'P-LIVING' } },
        }),
      })
    );
    const livingJson = (await livingRes.json()) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    expect(livingJson.result.isError).toBe(true);
    expect(livingJson.result.content[0]?.text ?? '').not.toContain('Secret Living Relative');

    // Sibling plugin tool execution works seamlessly
    const siblingRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'recipes_list_heirlooms', arguments: {} },
        }),
      })
    );
    const siblingJson = (await siblingRes.json()) as { result: { content: { text: string }[] } };
    expect(siblingJson.result.content[0]?.text).toContain('Grandma Apple Pie');
  });

  it('rejects Mcp-Method and Mcp-Name header spoofing with 400 and exposes capabilities.hasMcp on /api/auth/me', async () => {
    const { server } = await makeServer({
      defaultEnabled: true,
      defaultAllowAnonymousPublicReads: true,
      mode: 'public',
    });
    const spoofedMethod = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(spoofedMethod.status).toBe(400);

    const spoofedName = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Mcp-Method': 'tools/call',
          'Mcp-Name': 'search_people',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'archive_overview', arguments: {} },
        }),
      })
    );
    expect(spoofedName.status).toBe(400);

    const meRes = await server.fetch(new Request('https://archive.example/api/auth/me'));
    const meJson = (await meRes.json()) as {
      capabilities: { hasMcp?: boolean; mcpEndpointUrl?: string };
    };
    expect(meJson.capabilities.hasMcp).toBe(true);
    expect(meJson.capabilities.mcpEndpointUrl).toBe('https://archive.example/mcp');
    expect((meJson.capabilities as { mcpAuthMode?: string }).mcpAuthMode).toBe('oauth');
    expect(MCP_SERVER_PLUGIN_ID).toBe('kinloom-mcp-server');
  });

  it('enforces living-bridge kinship refusal, living-participant event filtering, and revision redaction', async () => {
    const { server } = await makeServer({
      defaultEnabled: true,
      defaultAllowAnonymousPublicReads: true,
      mode: 'public',
    });

    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await server.fetch(
        new Request('https://archive.example/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    };

    // 1. Living-bridge get_kinship_path refusal
    const kinshipRes = await callTool(1, 'get_kinship_path', {
      from_person: 'P-DECEASED',
      to_person: 'P-DECEASED-CHILD',
    });
    expect(kinshipRes.result.isError).toBe(true);
    const kinshipText = kinshipRes.result.content[0]?.text ?? '';
    expect(kinshipText).toContain('living/redacted');
    expect(kinshipText).not.toContain('Secret Living Relative');

    // 2. Living-participant event excluded from search_events, get_event, and get_person
    const searchEventsRes = await callTool(2, 'search_events', { person_id: 'P-DECEASED' });
    const searchEventsText = searchEventsRes.result.content[0]?.text ?? '';
    expect(searchEventsText).toContain('E-HISTORICAL');
    expect(searchEventsText).not.toContain('E-LIVING-MIXED');

    const getLivingEventRes = await callTool(3, 'get_event', { id: 'E-LIVING-MIXED' });
    expect(getLivingEventRes.result.isError).toBe(true);
    expect(getLivingEventRes.result.content[0]?.text ?? '').not.toContain('Secret Living Relative');

    const getPersonRes = await callTool(4, 'get_person', { id_or_slug: 'P-DECEASED' });
    expect(getPersonRes.result.isError).toBeUndefined();
    const getPersonText = getPersonRes.result.content[0]?.text ?? '';
    expect(getPersonText).toContain('E-HISTORICAL');
    expect(getPersonText).not.toContain('E-LIVING-MIXED');

    // 3. list_recent_revisions redacts living person and living-participant event revisions
    const revisionsRes = await callTool(5, 'list_recent_revisions', { limit: 50 });
    const revisionsText = revisionsRes.result.content[0]?.text ?? '';
    expect(revisionsText).toContain('P-DECEASED');
    expect(revisionsText).toContain('E-HISTORICAL');
    expect(revisionsText).not.toContain('P-LIVING');
    expect(revisionsText).not.toContain('E-LIVING-MIXED');

    // Direct entity_id query for a living person returns empty revisions
    const livingEntityRevRes = await callTool(6, 'list_recent_revisions', { entity_id: 'P-LIVING' });
    const livingEntityRevPayload = JSON.parse(livingEntityRevRes.result.content[0]?.text ?? '{}') as {
      revisions: unknown[];
    };
    expect(livingEntityRevPayload.revisions).toEqual([]);
  });

  it('serves resources/read, prompts/get, 64 KB payload truncation, and rate-limit 429', async () => {
    const { server } = await makeServer({
      defaultEnabled: true,
      defaultAllowAnonymousPublicReads: true,
      defaultMaxRequestsPerMinute: 10,
      mode: 'public',
    });

    const postMcp = (id: number, method: string, params?: Record<string, unknown>) =>
      server.fetch(
        new Request('https://archive.example/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
        })
      );

    // resources/read for archive overview & recent revisions (redacted) & living person refusal
    const overviewRes = await postMcp(1, 'resources/read', { uri: 'kinloom://archive/overview' });
    expect(overviewRes.status).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      result: { contents: { uri: string; text: string }[] };
    };
    expect(overviewJson.result.contents[0]?.uri).toBe('kinloom://archive/overview');
    expect(overviewJson.result.contents[0]?.text).toContain('Alder Synthetic Family Archive');

    const revRes = await postMcp(2, 'resources/read', { uri: 'kinloom://revisions/recent' });
    expect(revRes.status).toBe(200);
    const revJson = (await revRes.json()) as { result: { contents: { text: string }[] } };
    const revText = revJson.result.contents[0]?.text ?? '';
    expect(revText).toContain('P-DECEASED');
    expect(revText).not.toContain('P-LIVING');
    expect(revText).not.toContain('E-LIVING-MIXED');

    const livingResourceRes = await postMcp(3, 'resources/read', { uri: 'kinloom://person/P-LIVING' });
    expect(livingResourceRes.status).toBe(200);
    const livingResourceJson = (await livingResourceRes.json()) as { error?: { code: number } };
    expect(livingResourceJson.error?.code).toBe(-32602);

    // prompts/get
    const promptRes = await postMcp(4, 'prompts/get', {
      name: 'verify_person_citations',
      arguments: { person_slug: 'john-stout' },
    });
    expect(promptRes.status).toBe(200);
    const promptJson = (await promptRes.json()) as {
      result: { messages: { role: string; content: { text: string } }[] };
    };
    expect(promptJson.result.messages[0]?.role).toBe('user');
    expect(promptJson.result.messages[0]?.content.text).toContain('john-stout');

    // 64 KB truncation
    const hugeRes = await postMcp(5, 'tools/call', { name: 'recipes_huge_payload', arguments: {} });
    expect(hugeRes.status).toBe(200);
    const hugeJson = (await hugeRes.json()) as { result: { content: { text: string }[] } };
    const hugePayload = JSON.parse(hugeJson.result.content[0]?.text ?? '{}') as {
      truncated?: boolean;
      max_bytes?: number;
    };
    expect(hugePayload.truncated).toBe(true);
    expect(hugePayload.max_bytes).toBe(65536);

    // Rate-limit 429 (maxRequestsPerMinute = 10 on 'ping')
    for (let i = 0; i < 10; i += 1) {
      const ok = await postMcp(10 + i, 'ping');
      expect(ok.status).toBe(200);
    }
    const limited = await postMcp(99, 'ping');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  });

  it('completes full built-in OAuth 2.1 + PKCE S256 + DCR flow, rejects deleted users and false-positive telemetry, and supports CORS', async () => {
    const securityEvents: ServerSecurityEvent[] = [];
    const securityObserver: KinloomServerPlugin = {
      id: 'test-security-observer',
      name: 'Security Observer',
      onSecurityEvent(event) {
        securityEvents.push(event);
      },
    };

    const { server, ports } = await makeServer({
      defaultEnabled: true,
      mode: 'private',
      extraPlugins: [securityObserver],
    });
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: MCP_SERVER_PLUGIN_ID,
      values: {
        enabled: true,
        builtin_oauth_enabled: true,
        allowed_origins: 'https://claude.ai',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });

    await ports.repository.upsertUser({
      email: 'family@archive.example',
      display_name: 'Aunt Clara',
      role: 'editor',
      added_by: 'admin@archive.example',
      added_at: '2026-12-04T12:00:00.000Z',
      last_login_at: '2026-12-04T12:00:00.000Z',
    });

    // 1. Discover RFC 9728 Protected Resource Metadata & RFC 8414 Auth Server Metadata
    const prmRes = await server.fetch(
      new Request('https://archive.example/.well-known/oauth-protected-resource')
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
    expect(prm.resource).toBe('https://archive.example/mcp');
    expect(prm.authorization_servers).toEqual(['https://archive.example']);

    const asmRes = await server.fetch(
      new Request('https://archive.example/.well-known/oauth-authorization-server')
    );
    expect(asmRes.status).toBe(200);
    const asm = (await asmRes.json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      client_id_metadata_document_supported: boolean;
    };
    expect(asm.authorization_endpoint).toBe('https://archive.example/oauth/authorize');
    expect(asm.token_endpoint).toBe('https://archive.example/oauth/token');
    expect(asm.client_id_metadata_document_supported).toBe(true);

    // 2. Cross-origin OPTIONS + POST on /oauth/register works for browser clients
    const regPreflight = await server.fetch(
      new Request(asm.registration_endpoint, {
        method: 'OPTIONS',
        headers: { Origin: 'https://claude.ai' },
      })
    );
    expect(regPreflight.status).toBe(204);
    expect(regPreflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const regRes = await server.fetch(
      new Request(asm.registration_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://claude.ai' },
        body: JSON.stringify({
          client_name: 'Meta Muse',
          redirect_uris: ['https://muse.example/oauth/callback'],
        }),
      })
    );
    expect(regRes.status).toBe(201);
    const reg = (await regRes.json()) as { client_id: string };
    expect(reg.client_id).toMatch(/^klm_client_/);

    // 3. Reject CIMD origin mismatch and bare domain spoofing on /oauth/authorize
    const verifier = 'pkce-verifier-random-string-at-least-43-characters-long-12345';
    const challenge = await computePkceS256Challenge(verifier);

    const spoofedCimdUrl = new URL(asm.authorization_endpoint);
    spoofedCimdUrl.searchParams.set('response_type', 'code');
    spoofedCimdUrl.searchParams.set('client_id', 'https://claude.ai/client.json');
    spoofedCimdUrl.searchParams.set('redirect_uri', 'https://evil.example/steal');
    spoofedCimdUrl.searchParams.set('code_challenge', challenge);
    spoofedCimdUrl.searchParams.set('code_challenge_method', 'S256');
    const spoofedCimdRes = await server.fetch(new Request(spoofedCimdUrl.toString()));
    expect(spoofedCimdRes.status).toBe(400);

    const spoofedBareUrl = new URL(asm.authorization_endpoint);
    spoofedBareUrl.searchParams.set('response_type', 'code');
    spoofedBareUrl.searchParams.set('client_id', 'claude.ai');
    spoofedBareUrl.searchParams.set('redirect_uri', 'https://evil.example/steal');
    spoofedBareUrl.searchParams.set('code_challenge', challenge);
    spoofedBareUrl.searchParams.set('code_challenge_method', 'S256');
    const spoofedBareRes = await server.fetch(new Request(spoofedBareUrl.toString()));
    expect(spoofedBareRes.status).toBe(400);

    // 4. Unauthenticated GET /oauth/authorize prompts to sign in
    const authUrl = new URL(asm.authorization_endpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', reg.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://muse.example/oauth/callback');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'xyz-state');
    authUrl.searchParams.set('resource', 'https://archive.example/mcp');

    const unauthRes = await server.fetch(new Request(authUrl.toString()));
    expect(unauthRes.status).toBe(200);
    expect(await unauthRes.text()).toContain('Sign in to');

    // 5. Signed-in user sees accessible consent screen with redirect host and approves
    const sessionToken = await signSessionToken({
      secret: TEST_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'family@archive.example',
        display_name: 'Aunt Clara',
        role: 'editor',
      },
    });
    const cookieHeader = `${getSessionCookieName(true)}=${sessionToken}`;

    const consentRes = await server.fetch(
      new Request(authUrl.toString(), { headers: { Cookie: cookieHeader } })
    );
    expect(consentRes.status).toBe(200);
    const consentHtml = await consentRes.text();
    expect(consentHtml).toContain('Connect Meta Muse');
    expect(consentHtml).toContain('muse.example');
    expect(consentHtml).toContain('role="note"');
    expect(consentHtml).toContain('prefers-color-scheme: dark');
    expect(consentHtml).toContain('#827A6A');
    expect(consentHtml).toContain('#8E8577');
    expect(consentHtml).toContain('100dvh');
    expect(consentHtml).toContain('min-height:44px');
    const csrfMatch = /name="csrf_token" value="([^"]+)"/.exec(consentHtml);
    expect(csrfMatch?.[1]).toBeTruthy();

    // Malformed POST /oauth/authorize body returns 400 invalid_request instead of 500
    const malformedAuthorizeRes = await server.fetch(
      new Request('https://archive.example/oauth/authorize', {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          Origin: 'https://archive.example',
          'Content-Type': 'multipart/form-data; boundary=broken',
        },
        body: 'not-valid-multipart-payload',
      })
    );
    expect(malformedAuthorizeRes.status).toBe(400);
    const malformedJson = (await malformedAuthorizeRes.json()) as { error: string };
    expect(malformedJson.error).toBe('invalid_request');

    const form = new FormData();
    form.set('csrf_token', csrfMatch?.[1] ?? '');
    form.set('decision', 'approve');
    const approveRes = await server.fetch(
      new Request('https://archive.example/oauth/authorize', {
        method: 'POST',
        headers: { Cookie: cookieHeader, Origin: 'https://archive.example' },
        body: form,
      })
    );
    expect(approveRes.status).toBe(302);
    const location = new URL(approveRes.headers.get('Location') ?? '');
    expect(location.origin).toBe('https://muse.example');
    expect(location.searchParams.get('state')).toBe('xyz-state');
    expect(location.searchParams.get('iss')).toBe('https://archive.example');
    const code = location.searchParams.get('code') ?? '';
    expect(code).toMatch(/^klm_code_/);

    // 6. Token endpoint requires client_id and redirect_uri unconditionally and supports cross-origin POST
    const missingClientRes = await server.fetch(
      new Request(asm.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://claude.ai' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
        }),
      })
    );
    expect(missingClientRes.status).toBe(400);

    const tokenRes = await server.fetch(
      new Request(asm.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://claude.ai' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'https://muse.example/oauth/callback',
          client_id: reg.client_id,
          code_verifier: verifier,
          resource: 'https://archive.example/mcp',
        }),
      })
    );
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as { access_token: string; token_type: string; scope: string };
    expect(tokenJson.token_type).toBe('Bearer');
    expect(tokenJson.scope).toBe('archive:read');
    expect(tokenJson.access_token).toMatch(/^klm_oauth_/);

    // 7. Cross-origin OPTIONS + POST /mcp with allowed Origin succeeds and emits zero false-positive agent_token.rejected
    const mcpPreflight = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'OPTIONS',
        headers: { Origin: 'https://claude.ai' },
      })
    );
    expect(mcpPreflight.status).toBe(204);
    expect(mcpPreflight.headers.get('Access-Control-Allow-Origin')).toBe('https://claude.ai');

    const mcpRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://claude.ai',
          Authorization: `Bearer ${tokenJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    );
    expect(mcpRes.status).toBe(200);
    expect(mcpRes.headers.get('Access-Control-Allow-Origin')).toBe('https://claude.ai');
    const mcpJson = (await mcpRes.json()) as { result: { tools: { name: string }[] } };
    expect(mcpJson.result.tools.map((t) => t.name)).toContain('search_people');
    expect(securityEvents.filter((e) => e.type === 'auth.agent_token.rejected')).toEqual([]);

    // 8. Replaying the same authorization code must fail
    const replayRes = await server.fetch(
      new Request(asm.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'https://muse.example/oauth/callback',
          client_id: reg.client_id,
          code_verifier: verifier,
        }),
      })
    );
    expect(replayRes.status).toBe(400);

    // 9. Deleted user revocation: removing the user immediately invalidates klm_oauth_ tokens
    await ports.repository.deleteUser('family@archive.example');
    const revokedRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      })
    );
    expect(revokedRes.status).toBe(401);
  });

  it('rejects deleted-user klm_oauth_ token cleanly via helper flow', async () => {
    const { server, ports } = await makeServer({ defaultEnabled: true, mode: 'private' });
    const accessToken = await mintOAuthAccessToken({
      server,
      ports,
      email: 'revoked@archive.example',
      displayName: 'Revoked Member',
    });

    const beforeDelete = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(beforeDelete.status).toBe(200);

    await ports.repository.deleteUser('revoked@archive.example');

    const afterDelete = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
      })
    );
    expect(afterDelete.status).toBe(401);
  });
});

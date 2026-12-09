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

  it('enforces revision privacy allowlist: blocks kinship_edge, stripped living media, and soft-deleted living person revisions', async () => {
    const { server, ports } = await makeServer({
      defaultEnabled: true,
      defaultAllowAnonymousPublicReads: true,
      mode: 'public',
    });

    const deletedLiving = createSyntheticLivingPerson({
      id: 'P-LIVING-DELETED',
      slug: 'deleted-living-relative',
      full_name: 'Deleted Living Relative',
      given_name: 'Deleted',
      surname: 'Living',
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_type: 'human', author_id: 'admin@archive.example', author_name: 'Admin' },
      nowIso: '2026-12-04T12:05:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'M-DECEASED-PHOTO',
          slug: null,
          expected_parent_revision_id: null,
          summary: 'Upload historical portrait of John Stout',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'M-DECEASED-PHOTO',
            kind: 'portrait',
            file: '/api/media/historical-john.jpg',
            caption: 'John Stout portrait circa 1900',
            person_id: 'P-DECEASED',
            person_ids: ['P-DECEASED'],
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'M-LIVING-PHOTO',
          slug: null,
          expected_parent_revision_id: null,
          summary: 'Upload private photo of Secret Living Relative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'M-LIVING-PHOTO',
            kind: 'family_photo',
            file: '/api/media/private-living.jpg',
            caption: 'Secret Living Relative photo',
            person_id: 'P-LIVING',
            person_ids: ['P-LIVING'],
          },
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: deletedLiving.id,
          slug: deletedLiving.slug,
          expected_parent_revision_id: null,
          summary: 'Create living relative before soft delete',
          has_primary_source: false,
          before_json: null,
          after_json: deletedLiving,
        },
      ],
    });

    const createdDeletedLiving = await ports.repository.getEntity('person', deletedLiving.id);
    expect(createdDeletedLiving).not.toBeNull();

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_type: 'human', author_id: 'admin@archive.example', author_name: 'Admin' },
      nowIso: '2026-12-04T12:06:00.000Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'person',
          entity_id: deletedLiving.id,
          slug: deletedLiving.slug,
          expected_parent_revision_id: createdDeletedLiving?.current_revision_id ?? null,
          summary: 'Soft-delete living relative record',
          has_primary_source: false,
          before_json: deletedLiving,
          after_json: null,
        },
      ],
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

    const listRes = await callTool(1, 'list_recent_revisions', { limit: 50 });
    const listPayload = JSON.parse(listRes.result.content[0]?.text ?? '{}') as {
      revisions: { entity_type: string; entity_id: string }[];
    };
    const returnedIds = listPayload.revisions.map((r) => r.entity_id);
    expect(returnedIds).toContain('P-DECEASED');
    expect(returnedIds).toContain('E-HISTORICAL');
    expect(returnedIds).toContain('M-DECEASED-PHOTO');
    expect(listPayload.revisions.some((r) => r.entity_type === 'kinship_edge')).toBe(false);
    expect(returnedIds).not.toContain('K-DECEASED-TO-LIVING');
    expect(returnedIds).not.toContain('K-LIVING-TO-DECEASED-CHILD');
    expect(returnedIds).not.toContain('M-LIVING-PHOTO');
    expect(returnedIds).not.toContain('P-LIVING-DELETED');
    expect(returnedIds).not.toContain('P-LIVING');
    expect(returnedIds).not.toContain('E-LIVING-MIXED');

    // Resource kinloom://revisions/recent enforces the same allowlist
    const resRead = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'resources/read',
          params: { uri: 'kinloom://revisions/recent' },
        }),
      })
    );
    expect(resRead.status).toBe(200);
    const resReadJson = (await resRead.json()) as { result: { contents: { text: string }[] } };
    const resText = resReadJson.result.contents[0]?.text ?? '';
    expect(resText).toContain('M-DECEASED-PHOTO');
    expect(resText).not.toContain('kinship_edge');
    expect(resText).not.toContain('M-LIVING-PHOTO');
    expect(resText).not.toContain('P-LIVING-DELETED');

    // Direct entity_id lookups for excluded entities return empty revisions immediately
    for (const blockedId of ['K-DECEASED-TO-LIVING', 'M-LIVING-PHOTO', 'P-LIVING-DELETED']) {
      const directRes = await callTool(3, 'list_recent_revisions', { entity_id: blockedId });
      const directPayload = JSON.parse(directRes.result.content[0]?.text ?? '{}') as {
        revisions: unknown[];
      };
      expect(directPayload.revisions).toEqual([]);
    }
  });

  it('covers core tools, resources, error branches, DELETE /mcp 405, and klm_ scoped agent token auth', async () => {
    const { server, ports } = await makeServer({
      defaultEnabled: true,
      mode: 'private',
    });

    const unsourcedPerson = createSyntheticHistoricalPerson({
      id: 'P-UNSOURCED',
      slug: 'unsourced-ancestor',
      full_name: 'Clara Unsourced',
      given_name: 'Clara',
      surname: 'Unsourced',
      has_primary_source: false,
    });
    const migrationEvent = createSyntheticEvent({
      id: 'E-MIGRATION',
      event_kind: 'point_event',
      category: 'migration',
      title: 'Stout Family Move to Hudsonville',
      summary: 'John Stout relocated to Hudsonville, Michigan in 1899.',
      place_id: 'PL-HUDSONVILLE',
      participants: [{ person_id: 'P-DECEASED', role: 'principal' }],
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_type: 'human', author_id: 'admin@archive.example', author_name: 'Admin' },
      nowIso: '2026-12-04T12:10:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'PL-HUDSONVILLE',
          slug: 'hudsonville-mi',
          expected_parent_revision_id: null,
          summary: 'Seed Hudsonville place',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'PL-HUDSONVILLE',
            slug: 'hudsonville-mi',
            name: 'Hudsonville',
            full_name: 'Hudsonville, Ottawa County, Michigan',
            place_type: 'town',
            parent_id: null,
            lat: 42.8709,
            lng: -85.865,
            summary: 'Historic farming community in western Michigan.',
          },
        },
        {
          action: 'create',
          entity_type: 'source',
          entity_id: 'S-CENSUS-1900',
          slug: null,
          expected_parent_revision_id: null,
          summary: 'Seed 1900 census source',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'S-CENSUS-1900',
            source_type: 'census',
            citation: '1900 U.S. Federal Census, Ottawa County, Michigan, household of John Stout.',
            author: 'U.S. Census Bureau',
            repository: 'National Archives',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'N-HOMESTEAD',
          slug: 'homestead-story',
          expected_parent_revision_id: null,
          summary: 'Seed homestead narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'N-HOMESTEAD',
            slug: 'homestead-story',
            title: 'The 1898 Homestead',
            body_md: 'John Stout settled the Ottawa County farm in 1898.',
          },
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: unsourcedPerson.id,
          slug: unsourcedPerson.slug,
          expected_parent_revision_id: null,
          summary: 'Seed unsourced deceased ancestor',
          has_primary_source: false,
          before_json: null,
          after_json: unsourcedPerson,
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: migrationEvent.id,
          slug: null,
          expected_parent_revision_id: null,
          summary: 'Seed migration event at Hudsonville',
          has_primary_source: true,
          before_json: null,
          after_json: migrationEvent,
        },
      ],
    });

    // Mint a real scoped klm_ agent token via /api/admin/agent-tokens
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: '2026-12-04T12:00:00.000Z',
      last_login_at: '2026-12-04T12:00:00.000Z',
    });
    const adminSession = await signSessionToken({
      secret: TEST_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'admin@archive.example',
        display_name: 'Archive Admin',
        role: 'admin',
      },
    });
    const adminCookie = `${getSessionCookieName(true)}=${adminSession}`;
    const tokRes = await server.fetch(
      new Request('https://archive.example/api/admin/agent-tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://archive.example',
          Cookie: adminCookie,
        },
        body: JSON.stringify({ label: 'MCP Reader Agent', scope: 'read_backup' }),
      })
    );
    expect(tokRes.status).toBe(201);
    const agentTok = (await tokRes.json()) as { plaintext_secret: string };
    expect(agentTok.plaintext_secret).toMatch(/^klm_/);

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${agentTok.plaintext_secret}`,
    };

    // DELETE /mcp returns 405 with Allow: POST
    const delRes = await server.fetch(new Request('https://archive.example/mcp', { method: 'DELETE' }));
    expect(delRes.status).toBe(405);
    expect(delRes.headers.get('Allow')).toBe('POST');

    const postMcp = (body: unknown) =>
      server.fetch(
        new Request('https://archive.example/mcp', {
          method: 'POST',
          headers: authHeaders,
          body: typeof body === 'string' ? body : JSON.stringify(body),
        })
      );

    // Lifecycle methods with klm_ token on private archive
    const initRes = await postMcp({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.serverInfo.name).toBe('Alder Synthetic Family Archive');

    const notifRes = await postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notifRes.status).toBe(202);

    const discoverRes = await postMcp({ jsonrpc: '2.0', id: 2, method: 'server/discover' });
    expect(discoverRes.status).toBe(200);

    const resListRes = await postMcp({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
    expect(resListRes.status).toBe(200);
    const resListJson = (await resListRes.json()) as { result: { resources: { uri: string }[] } };
    expect(resListJson.result.resources.map((r) => r.uri)).toContain('kinloom://archive/overview');

    const promptListRes = await postMcp({ jsonrpc: '2.0', id: 4, method: 'prompts/list' });
    expect(promptListRes.status).toBe(200);
    const promptListJson = (await promptListRes.json()) as { result: { prompts: { name: string }[] } };
    expect(promptListJson.result.prompts.map((p) => p.name)).toContain('verify_person_citations');

    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await postMcp({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result?: { isError?: boolean; content: { text: string }[] };
        error?: { code: number; message: string };
      };
    };

    // search_places
    const placesRes = await callTool(10, 'search_places', { query: 'Hudsonville' });
    const placesPayload = JSON.parse(placesRes.result?.content[0]?.text ?? '{}') as {
      items: { id: string; event_count: number }[];
    };
    expect(placesPayload.items).toHaveLength(1);
    expect(placesPayload.items[0]?.id).toBe('PL-HUDSONVILLE');
    expect(placesPayload.items[0]?.event_count).toBe(1);

    // search_sources + kinloom://source/<id> resource
    const sourcesRes = await callTool(11, 'search_sources', { query: 'Ottawa' });
    const sourcesPayload = JSON.parse(sourcesRes.result?.content[0]?.text ?? '{}') as {
      items: { id: string; resource_uri: string }[];
    };
    expect(sourcesPayload.items[0]?.id).toBe('S-CENSUS-1900');
    expect(sourcesPayload.items[0]?.resource_uri).toBe('kinloom://source/S-CENSUS-1900');

    const sourceResourceRes = await postMcp({
      jsonrpc: '2.0',
      id: 12,
      method: 'resources/read',
      params: { uri: 'kinloom://source/S-CENSUS-1900' },
    });
    expect(sourceResourceRes.status).toBe(200);
    const sourceResourceJson = (await sourceResourceRes.json()) as {
      result: { contents: { text: string }[] };
    };
    expect(sourceResourceJson.result.contents[0]?.text).toContain('National Archives');

    // get_narrative (by slug) + kinloom://narrative/<slug> resource
    const narrativeRes = await callTool(13, 'get_narrative', { id_or_slug: 'homestead-story' });
    expect(narrativeRes.result?.isError).toBeUndefined();
    expect(narrativeRes.result?.content[0]?.text).toContain('The 1898 Homestead');

    const narrativeResourceRes = await postMcp({
      jsonrpc: '2.0',
      id: 14,
      method: 'resources/read',
      params: { uri: 'kinloom://narrative/homestead-story' },
    });
    expect(narrativeResourceRes.status).toBe(200);
    const narrativeResourceJson = (await narrativeResourceRes.json()) as {
      result: { contents: { text: string }[] };
    };
    expect(narrativeResourceJson.result.contents[0]?.text).toContain('settled the Ottawa County farm');

    // get_evidence_gaps
    const gapsRes = await callTool(15, 'get_evidence_gaps', { limit: 10 });
    const gapsPayload = JSON.parse(gapsRes.result?.content[0]?.text ?? '{}') as {
      gaps: { id: string; reason: string }[];
      count: number;
    };
    expect(gapsPayload.gaps.map((g) => g.id)).toContain('P-UNSOURCED');
    expect(gapsPayload.gaps.map((g) => g.id)).not.toContain('P-LIVING');
    expect(gapsPayload.gaps.every((g) => g.reason === 'missing_primary_source')).toBe(true);

    // search_events with query + event_type + person_id + place_id filters + get_event success
    const filteredEventsRes = await callTool(16, 'search_events', {
      query: 'Hudsonville',
      event_type: 'migration',
      person_id: 'P-DECEASED',
      place_id: 'PL-HUDSONVILLE',
    });
    const filteredEventsPayload = JSON.parse(filteredEventsRes.result?.content[0]?.text ?? '{}') as {
      items: { id: string }[];
    };
    expect(filteredEventsPayload.items.map((e) => e.id)).toEqual(['E-MIGRATION']);

    const getEventRes = await callTool(17, 'get_event', { id: 'E-MIGRATION' });
    expect(getEventRes.result?.isError).toBeUndefined();
    expect(getEventRes.result?.content[0]?.text).toContain('Stout Family Move to Hudsonville');

    // Invalid JSON-RPC, unknown method, unknown tool, unknown resource, unknown prompt
    const malformedJsonRes = await postMcp('{not-valid-json');
    expect(malformedJsonRes.status).toBe(400);
    expect(((await malformedJsonRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const invalidRpcRes = await postMcp({ jsonrpc: '1.0', id: 20, method: 'ping' });
    expect(invalidRpcRes.status).toBe(400);
    expect(((await invalidRpcRes.json()) as { error: { code: number } }).error.code).toBe(-32600);

    const unknownMethodRes = await postMcp({ jsonrpc: '2.0', id: 21, method: 'unknown/method' });
    expect(unknownMethodRes.status).toBe(200);
    expect(((await unknownMethodRes.json()) as { error: { code: number } }).error.code).toBe(-32601);

    const unknownToolRes = await callTool(22, 'nonexistent_tool', {});
    expect(unknownToolRes.error?.code).toBe(-32601);

    const unknownResourceRes = await postMcp({
      jsonrpc: '2.0',
      id: 23,
      method: 'resources/read',
      params: { uri: 'kinloom://source/DOES-NOT-EXIST' },
    });
    expect(unknownResourceRes.status).toBe(200);
    expect(((await unknownResourceRes.json()) as { error: { code: number } }).error.code).toBe(-32602);

    const unknownPromptRes = await postMcp({
      jsonrpc: '2.0',
      id: 24,
      method: 'prompts/get',
      params: { name: 'nonexistent_prompt', arguments: {} },
    });
    expect(unknownPromptRes.status).toBe(200);
    expect(((await unknownPromptRes.json()) as { error: { code: number } }).error.code).toBe(-32602);
  });

  it('enforces living-person redaction for narratives, sources, and revisions on private-mode MCP endpoints', async () => {
    const { server, ports } = await makeServer({ mode: 'private', defaultEnabled: true });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_type: 'human', author_id: 'admin@archive.example', author_name: 'Admin' },
      nowIso: '2026-12-04T12:15:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'N-LIVING-SUBJECT',
          slug: 'secret-living-bio',
          expected_parent_revision_id: null,
          summary: 'Seed living-subject narrative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'N-LIVING-SUBJECT',
            slug: 'secret-living-bio',
            title: 'Biography of Secret Living Relative',
            body_md: 'Private biography of Secret Living Relative.',
            subject_person_id: 'P-LIVING',
            person_ids: [],
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'N-PROSE-MENTION',
          slug: 'stout-heirloom-notes',
          expected_parent_revision_id: null,
          summary: 'Seed historical narrative mentioning living relative in prose',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'N-PROSE-MENTION',
            slug: 'stout-heirloom-notes',
            title: 'John Stout Clock Held by Secret Living Relative',
            body_md: 'Originally owned by John Stout; now held by Secret Living Relative.',
            person_ids: ['P-DECEASED'],
          },
        },
        {
          action: 'create',
          entity_type: 'source',
          entity_id: 'S-LIVING-INTERVIEW',
          slug: null,
          expected_parent_revision_id: null,
          summary: 'Seed source mentioning living relative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'S-LIVING-INTERVIEW',
            source_type: 'authored',
            citation: 'Interview with Secret Living Relative about John Stout',
            author: 'Secret Living Relative',
            repository: 'Home archive of Secret Living Relative',
          },
        },
      ],
    });

    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: '2026-12-04T12:00:00.000Z',
      last_login_at: '2026-12-04T12:00:00.000Z',
    });
    const adminSession = await signSessionToken({
      secret: TEST_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'admin@archive.example',
        display_name: 'Archive Admin',
        role: 'admin',
      },
    });
    const tokRes = await server.fetch(
      new Request('https://archive.example/api/admin/agent-tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://archive.example',
          Cookie: `${getSessionCookieName(true)}=${adminSession}`,
        },
        body: JSON.stringify({ label: 'Private MCP Reader', scope: 'read_backup' }),
      })
    );
    expect(tokRes.status).toBe(201);
    const { plaintext_secret } = (await tokRes.json()) as { plaintext_secret: string };

    const postMcp = (body: unknown) =>
      server.fetch(
        new Request('https://archive.example/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${plaintext_secret}`,
          },
          body: JSON.stringify(body),
        })
      );

    // get_narrative rejects living-subject narrative
    const livingNarRes = await postMcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_narrative', arguments: { id_or_slug: 'N-LIVING-SUBJECT' } },
    });
    expect(livingNarRes.status).toBe(200);
    const livingNarJson = (await livingNarRes.json()) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    expect(livingNarJson.result.isError).toBe(true);
    expect(livingNarJson.result.content[0]?.text).not.toContain('Secret Living Relative');

    // kinloom://narrative/* returns JSON-RPC not-found error for living-subject narrative
    const livingNarResourceRes = await postMcp({
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: 'kinloom://narrative/secret-living-bio' },
    });
    expect(livingNarResourceRes.status).toBe(200);
    expect(((await livingNarResourceRes.json()) as { error: { code: number } }).error.code).toBe(-32602);

    // get_narrative scrubs living names on non-living narratives
    const proseNarRes = await postMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_narrative', arguments: { id_or_slug: 'stout-heirloom-notes' } },
    });
    expect(proseNarRes.status).toBe(200);
    const proseNarJson = (await proseNarRes.json()) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    expect(proseNarJson.result.isError).toBeUndefined();
    expect(proseNarJson.result.content[0]?.text).toContain('Living');
    expect(proseNarJson.result.content[0]?.text).not.toContain('Secret Living Relative');

    // search_sources does not match living name and scrubs living name on other queries
    const livingSrcSearchRes = await postMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'search_sources', arguments: { query: 'Secret Living Relative' } },
    });
    expect(livingSrcSearchRes.status).toBe(200);
    const livingSrcSearchJson = (await livingSrcSearchRes.json()) as {
      result: { content: { text: string }[] };
    };
    const livingSrcPayload = JSON.parse(livingSrcSearchJson.result.content[0]?.text ?? '{}') as {
      items: unknown[];
    };
    expect(livingSrcPayload.items).toEqual([]);

    const interviewSrcSearchRes = await postMcp({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'search_sources', arguments: { query: 'Interview' } },
    });
    expect(interviewSrcSearchRes.status).toBe(200);
    const interviewSrcText = (
      (await interviewSrcSearchRes.json()) as { result: { content: { text: string }[] } }
    ).result.content[0]?.text;
    expect(interviewSrcText).toContain('S-LIVING-INTERVIEW');
    expect(interviewSrcText).toContain('Living');
    expect(interviewSrcText).not.toContain('Secret Living Relative');

    // kinloom://source/* scrubs living name
    const srcResourceRes = await postMcp({
      jsonrpc: '2.0',
      id: 6,
      method: 'resources/read',
      params: { uri: 'kinloom://source/S-LIVING-INTERVIEW' },
    });
    expect(srcResourceRes.status).toBe(200);
    const srcResourceText = ((await srcResourceRes.json()) as { result: { contents: { text: string }[] } })
      .result.contents[0]?.text;
    expect(srcResourceText).toContain('Living');
    expect(srcResourceText).not.toContain('Secret Living Relative');

    // list_recent_revisions excludes living-subject narrative revisions
    const revisionsRes = await postMcp({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'list_recent_revisions', arguments: { limit: 20 } },
    });
    expect(revisionsRes.status).toBe(200);
    const revisionsPayload = JSON.parse(
      ((await revisionsRes.json()) as { result: { content: { text: string }[] } }).result.content[0]?.text ??
        '{}'
    ) as { revisions: Array<{ entity_id: string }> };
    const revEntityIds = revisionsPayload.revisions.map((r) => r.entity_id);
    expect(revEntityIds).toContain('N-PROSE-MENTION');
    expect(revEntityIds).not.toContain('N-LIVING-SUBJECT');
  });

  it('covers OAuth/MCP error branches, CORS preflight, settings modes, and status/readonly helpers', async () => {
    // 1. Plugin status, readonly settings, and onSettingsUpdated across auth modes
    const plugin = createMcpServerPlugin({ defaultEnabled: false });
    const settingsSiteConfig = createSyntheticSiteConfig();
    const settingsPorts = createInMemoryServerPorts(settingsSiteConfig);
    expect((await plugin.getStatus?.())?.status).toBe('disabled');
    expect(
      await plugin.getReadonlySettings?.({
        siteConfig: settingsSiteConfig,
        ports: settingsPorts,
        mode: 'public',
        values: { enabled: false, builtin_oauth_enabled: false, allow_anonymous_public_reads: true },
        configuredSecrets: {},
      })
    ).toMatchObject({ effective_scopes: 'disabled', auth_mode: 'public_anonymous' });
    expect(
      await plugin.getReadonlySettings?.({
        siteConfig: settingsSiteConfig,
        ports: settingsPorts,
        mode: 'private',
        values: {
          enabled: true,
          builtin_oauth_enabled: false,
          oauth_enabled: false,
          max_requests_per_minute: 30,
        },
        configuredSecrets: {},
      })
    ).toMatchObject({ auth_mode: 'bearer' });
    expect(
      await plugin.getReadonlySettings?.({
        siteConfig: settingsSiteConfig,
        ports: settingsPorts,
        mode: 'public',
        values: {
          enabled: true,
          builtin_oauth_enabled: false,
          oauth_enabled: true,
          oauth_issuer_url: 'https://idp.example.org',
          oauth_audience: 'https://archive.example/mcp',
        },
        configuredSecrets: {},
      })
    ).toMatchObject({ auth_mode: 'oauth', mcp_endpoint_url: 'https://archive.example/mcp' });

    plugin.onSettingsUpdated?.({
      values: { enabled: true, builtin_oauth_enabled: false, oauth_enabled: true, oauth_issuer_url: '' },
      configuredSecrets: {},
    });
    expect((await plugin.getStatus?.())?.detail).toContain('without issuer URL');

    plugin.onSettingsUpdated?.({
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: 'https://idp.example.org',
      },
      configuredSecrets: {},
    });
    expect((await plugin.getStatus?.())?.detail).toContain('https://idp.example.org');

    // 2. Disabled plugin returns 404 on OPTIONS /mcp, GET /mcp, OPTIONS /oauth/register, and well-known routes
    const disabled = await makeServer({ defaultEnabled: false, mode: 'private' });
    expect(
      (await disabled.server.fetch(new Request('https://archive.example/mcp', { method: 'OPTIONS' }))).status
    ).toBe(404);
    expect(
      (await disabled.server.fetch(new Request('https://archive.example/mcp', { method: 'GET' }))).status
    ).toBe(404);
    expect(
      (
        await disabled.server.fetch(
          new Request('https://archive.example/oauth/register', { method: 'OPTIONS' })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await disabled.server.fetch(
          new Request('https://archive.example/.well-known/oauth-authorization-server')
        )
      ).status
    ).toBe(404);
    expect(
      (await disabled.server.fetch(new Request('https://archive.example/oauth/register', { method: 'POST' })))
        .status
    ).toBe(404);
    expect(
      (await disabled.server.fetch(new Request('https://archive.example/oauth/authorize', { method: 'GET' })))
        .status
    ).toBe(404);
    expect(
      (
        await disabled.server.fetch(
          new Request('https://archive.example/oauth/authorize', { method: 'POST' })
        )
      ).status
    ).toBe(404);
    expect(
      (await disabled.server.fetch(new Request('https://archive.example/oauth/token', { method: 'POST' })))
        .status
    ).toBe(404);

    // 3. Enabled server: test OPTIONS forbidden origin, register/authorize/token validation errors, deny decision, JSON token body
    const { server, ports } = await makeServer({ defaultEnabled: true, mode: 'private' });
    await ports.repository.upsertUser({
      email: 'steward@example.org',
      display_name: 'Steward',
      role: 'editor',
      added_by: 'admin@archive.example',
      added_at: '2026-12-04T12:00:00.000Z',
      last_login_at: '2026-12-04T12:00:00.000Z',
    });
    const sessionToken = await signSessionToken({
      secret: TEST_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: { kind: 'user', email: 'steward@example.org', display_name: 'Steward', role: 'editor' },
    });
    const cookieHeader = `${getSessionCookieName(true)}=${sessionToken}`;

    // OPTIONS /mcp forbidden origin -> 403
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/mcp', {
            method: 'OPTIONS',
            headers: { Origin: 'https://evil.example.net' },
          })
        )
      ).status
    ).toBe(403);

    // POST /mcp with browser session cookie and no Bearer -> 401
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/mcp', {
            method: 'POST',
            headers: {
              Cookie: cookieHeader,
              Origin: 'https://archive.example',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
          })
        )
      ).status
    ).toBe(401);

    // POST /oauth/register error cases + default client_name
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{bad-json',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '[]',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }),
          })
        )
      ).status
    ).toBe(400);
    const defaultNameReg = await server.fetch(
      new Request('https://archive.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['https://client.example.org/cb'] }),
      })
    );
    expect(defaultNameReg.status).toBe(201);
    const regJson = (await defaultNameReg.json()) as { client_id: string; client_name: string };
    expect(regJson.client_name).toBe('AI Assistant');

    // GET /oauth/authorize error cases
    const verifier = 'synthetic-verifier-for-branch-coverage-123456789012345';
    const challenge = await computePkceS256Challenge(verifier);
    expect(
      (await server.fetch(new Request('https://archive.example/oauth/authorize?response_type=token'))).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(
            'https://archive.example/oauth/authorize?response_type=code&redirect_uri=http://evil.example/cb'
          )
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(
            'https://archive.example/oauth/authorize?response_type=code&redirect_uri=https://client.example.org/cb&code_challenge_method=plain'
          )
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example/oauth/authorize?response_type=code&client_id=${encodeURIComponent(regJson.client_id)}&redirect_uri=${encodeURIComponent('https://client.example.org/cb')}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&resource=${encodeURIComponent('https://wrong.example/mcp')}`
          )
        )
      ).status
    ).toBe(400);

    // POST /oauth/authorize unauthenticated -> 401, invalid CSRF -> 400, deny -> 302 with error=access_denied
    expect(
      (await server.fetch(new Request('https://archive.example/oauth/authorize', { method: 'POST' }))).status
    ).toBe(401);
    const badCsrfForm = new FormData();
    badCsrfForm.set('csrf_token', 'bad');
    badCsrfForm.set('decision', 'deny');
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/authorize', {
            method: 'POST',
            headers: { Cookie: cookieHeader, Origin: 'https://archive.example' },
            body: badCsrfForm,
          })
        )
      ).status
    ).toBe(400);

    const consentRes = await server.fetch(
      new Request(
        `https://archive.example/oauth/authorize?response_type=code&client_id=${encodeURIComponent(regJson.client_id)}&redirect_uri=${encodeURIComponent('https://client.example.org/cb')}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`,
        { headers: { Cookie: cookieHeader } }
      )
    );
    const consentHtml = await consentRes.text();
    const csrf = /name="csrf_token" value="([^"]+)"/.exec(consentHtml)?.[1] ?? '';
    const denyForm = new FormData();
    denyForm.set('csrf_token', csrf);
    denyForm.set('decision', 'deny');
    const denyRes = await server.fetch(
      new Request('https://archive.example/oauth/authorize', {
        method: 'POST',
        headers: { Cookie: cookieHeader, Origin: 'https://archive.example' },
        body: denyForm,
      })
    );
    expect(denyRes.status).toBe(302);
    expect(denyRes.headers.get('Location')).toContain('error=access_denied');

    // Approve and exercise POST /oauth/token JSON body + error branches
    const approveForm = new FormData();
    approveForm.set('csrf_token', csrf);
    approveForm.set('decision', 'approve');
    const approveRes = await server.fetch(
      new Request('https://archive.example/oauth/authorize', {
        method: 'POST',
        headers: { Cookie: cookieHeader, Origin: 'https://archive.example' },
        body: approveForm,
      })
    );
    const code = new URL(approveRes.headers.get('Location') ?? '').searchParams.get('code') ?? '';

    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{bad',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ grant_type: 'client_credentials' }),
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code,
              redirect_uri: 'https://client.example.org/cb',
              client_id: 'wrong-client',
              code_verifier: verifier,
            }),
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code,
              redirect_uri: 'https://client.example.org/cb',
              client_id: regJson.client_id,
              code_verifier: verifier,
              resource: 'https://wrong.example/mcp',
            }),
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request('https://archive.example/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code,
              redirect_uri: 'https://client.example.org/cb',
              client_id: regJson.client_id,
              code_verifier: 'wrong-verifier-value',
            }),
          })
        )
      ).status
    ).toBe(400);

    // Valid JSON token exchange + unsupported MCP-Protocol-Version header
    const validTokRes = await server.fetch(
      new Request('https://archive.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'https://client.example.org/cb',
          client_id: regJson.client_id,
          code_verifier: verifier,
        }),
      })
    );
    expect(validTokRes.status).toBe(200);
    const { access_token: accessToken } = (await validTokRes.json()) as { access_token: string };
    const badProtoRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'MCP-Protocol-Version': '1999-01-01',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(badProtoRes.status).toBe(400);

    // External OAuth active: well-known protected resource advertises external issuer & Bearer returns custom 401
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: MCP_SERVER_PLUGIN_ID,
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: 'https://idp.example.org',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-04T12:30:00.000Z',
    });
    const extServer = await makeServer({ defaultEnabled: true, mode: 'private' });
    await extServer.ports.pluginSettingsStore.savePluginSettings({
      pluginId: MCP_SERVER_PLUGIN_ID,
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: 'https://idp.example.org',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-04T12:30:00.000Z',
    });
    const extPrm = await extServer.server.fetch(
      new Request('https://archive.example/.well-known/oauth-protected-resource')
    );
    expect(extPrm.status).toBe(200);
    expect(((await extPrm.json()) as { authorization_servers: string[] }).authorization_servers).toEqual([
      'https://idp.example.org',
    ]);
    const extUnauth = await extServer.server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ext_token' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(extUnauth.status).toBe(401);
    expect(((await extUnauth.json()) as { error: string }).error).toContain('External OAuth');

    // Missing params for prompts/get, resources/read, tools/call, plus list_recent_revisions with entity_id
    for (const rpcBody of [
      { jsonrpc: '2.0', id: 10, method: 'prompts/get', params: { arguments: 'not-an-object' } },
      { jsonrpc: '2.0', id: 11, method: 'resources/read', params: {} },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: {} },
      {
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'list_recent_revisions', arguments: { entity_id: 'P-DECEASED' } },
      },
    ]) {
      const r = await server.fetch(
        new Request('https://archive.example/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(rpcBody),
        })
      );
      expect(r.status).toBe(200);
    }

    // Empty form-encoded token body and non-string JSON grant_type
    const emptyFormTok = await server.fetch(
      new Request('https://archive.example/oauth/token', {
        method: 'POST',
        body: '',
      })
    );
    expect(emptyFormTok.status).toBe(400);
    const badJsonGrant = await server.fetch(
      new Request('https://archive.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 123,
          code: 456,
          redirect_uri: 789,
          client_id: 0,
          code_verifier: 1,
        }),
      })
    );
    expect(badJsonGrant.status).toBe(400);
  });

  it('exercises OAuth error paths, OPTIONS/CORS, protocol validation, getStatus, and getReadonlySettings branches', async () => {
    // 1. Plugin disabled: OPTIONS, well-known, OAuth endpoints, getStatus, getReadonlySettings
    const disabledPlugin = createMcpServerPlugin({ defaultEnabled: false });
    const disabledStatus = await disabledPlugin.getStatus?.();
    expect(disabledStatus?.status).toBe('disabled');

    const { server: disabledServer } = await makeServer({ defaultEnabled: false });
    expect(
      (await disabledServer.fetch(new Request('https://archive.example.com/mcp', { method: 'OPTIONS' })))
        .status
    ).toBe(404);
    expect(
      (
        await disabledServer.fetch(
          new Request('https://archive.example.com/oauth/token', { method: 'OPTIONS' })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await disabledServer.fetch(
          new Request('https://archive.example.com/.well-known/oauth-authorization-server')
        )
      ).status
    ).toBe(404);
    expect(
      (
        await disabledServer.fetch(
          new Request('https://archive.example.com/oauth/register', { method: 'POST', body: '{}' })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await disabledServer.fetch(
          new Request('https://archive.example.com/oauth/authorize?response_type=code')
        )
      ).status
    ).toBe(404);
    expect(
      (
        await disabledServer.fetch(
          new Request('https://archive.example.com/oauth/authorize', { method: 'POST' })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await disabledServer.fetch(
          new Request('https://archive.example.com/oauth/token', { method: 'POST', body: '' })
        )
      ).status
    ).toBe(404);

    // 2. getReadonlySettings & getStatus combinations (auth modes + external OAuth)
    const { server, ports } = await makeServer({ defaultEnabled: true, mode: 'private' });
    const siteConfig = createSyntheticSiteConfig();
    const plugin = createMcpServerPlugin({ defaultEnabled: true });
    const roDisabled = await plugin.getReadonlySettings?.({
      siteConfig,
      ports,
      configuredSecrets: {},
      values: {
        enabled: false,
        builtin_oauth_enabled: false,
        allow_anonymous_public_reads: true,
        max_requests_per_minute: 120,
      },
      mode: 'public',
    });
    expect(roDisabled?.['effective_scopes']).toBe('disabled');
    expect(roDisabled?.['auth_mode']).toBe('public_anonymous');

    const roExternalOAuth = await plugin.getReadonlySettings?.({
      siteConfig,
      ports,
      configuredSecrets: {},
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: 'https://idp.example.com',
        oauth_audience: 'https://archive.example.com/custom-mcp',
      },
      mode: 'private',
    });
    expect(roExternalOAuth?.['auth_mode']).toBe('oauth');
    expect(roExternalOAuth?.['mcp_endpoint_url']).toBe('https://archive.example.com/custom-mcp');

    const roBearer = await plugin.getReadonlySettings?.({
      siteConfig,
      ports,
      configuredSecrets: {},
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        allow_anonymous_public_reads: false,
        oauth_enabled: false,
      },
      mode: 'private',
    });
    expect(roBearer?.['auth_mode']).toBe('bearer');

    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: MCP_SERVER_PLUGIN_ID,
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: '',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });
    const statusExternalNoIssuer = await plugin.getStatus?.({ ports, siteConfig, mode: 'private' });
    expect(statusExternalNoIssuer?.detail).toContain('external OAuth enabled without issuer URL');

    // Protected resource returns 404 when neither builtin nor external issuer is active
    expect(
      (await server.fetch(new Request('https://archive.example.com/.well-known/oauth-protected-resource')))
        .status
    ).toBe(404);

    // External OAuth with issuer active: check getStatus, protected-resource, and Bearer rejection message
    const extPlugin = createMcpServerPlugin({ defaultEnabled: true });
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: MCP_SERVER_PLUGIN_ID,
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: 'https://idp.example.com',
        oauth_audience: 'https://archive.example.com/mcp',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });
    const statusExternalWithIssuer = await extPlugin.getStatus?.({ ports, siteConfig, mode: 'private' });
    expect(statusExternalWithIssuer?.detail).toContain('https://idp.example.com');

    const { server: extServer, ports: extPorts } = await makeServer({ defaultEnabled: true });
    await extPorts.pluginSettingsStore.savePluginSettings({
      pluginId: MCP_SERVER_PLUGIN_ID,
      values: {
        enabled: true,
        builtin_oauth_enabled: false,
        oauth_enabled: true,
        oauth_issuer_url: 'https://idp.example.com',
        oauth_audience: 'https://archive.example.com/mcp',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });
    const extMetaRes = await extServer.fetch(
      new Request('https://archive.example.com/.well-known/oauth-protected-resource')
    );
    expect(extMetaRes.status).toBe(200);
    expect(((await extMetaRes.json()) as { authorization_servers: string[] }).authorization_servers).toEqual([
      'https://idp.example.com',
    ]);

    const extBearerReject = await extServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer not-a-klm-token',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(extBearerReject.status).toBe(401);
    expect(((await extBearerReject.json()) as { error: string }).error).toContain(
      'Built-in OAuth is disabled'
    );

    // 3. Built-in OAuth active: OPTIONS, DCR validation, Authorize GET/POST validation, Token validation
    const { server: oauthServer, ports: oauthPorts } = await makeServer({ defaultEnabled: true });
    await oauthPorts.pluginSettingsStore.savePluginSettings({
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

    // OPTIONS /oauth/token & /mcp
    const oauthOptsRes = await oauthServer.fetch(
      new Request('https://archive.example.com/oauth/token', { method: 'OPTIONS' })
    );
    expect(oauthOptsRes.status).toBe(204);

    const mcpOptsForbidden = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.org' },
      })
    );
    expect(mcpOptsForbidden.status).toBe(403);

    const mcpOptsAllowed = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'OPTIONS',
        headers: { Origin: 'https://claude.ai' },
      })
    );
    expect(mcpOptsAllowed.status).toBe(204);
    expect(mcpOptsAllowed.headers.get('Access-Control-Allow-Origin')).toBe('https://claude.ai');

    const mcpOptsNoOrigin = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', { method: 'OPTIONS' })
    );
    expect(mcpOptsNoOrigin.status).toBe(204);
    expect(mcpOptsNoOrigin.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // DCR /oauth/register error cases + default client name
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/register', {
            method: 'POST',
            body: '{bad-json',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/register', {
            method: 'POST',
            body: '[]',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/register', {
            method: 'POST',
            body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }),
          })
        )
      ).status
    ).toBe(400);

    const dcrDefaultRes = await oauthServer.fetch(
      new Request('https://archive.example.com/oauth/register', {
        method: 'POST',
        body: JSON.stringify({ redirect_uris: ['https://client.example.com/cb'] }),
      })
    );
    expect(dcrDefaultRes.status).toBe(201);
    const dcrClient = (await dcrDefaultRes.json()) as { client_id: string };

    // Authorize GET validation branches
    const verifier = 'branch-coverage-pkce-verifier-0123456789abcdef';
    const challenge = await computePkceS256Challenge(verifier);
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/authorize?response_type=token')
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request(
            'https://archive.example.com/oauth/authorize?response_type=code&redirect_uri=javascript:alert(1)'
          )
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request(
            'https://archive.example.com/oauth/authorize?response_type=code&redirect_uri=https://client.example.com/cb&code_challenge=abc&code_challenge_method=plain'
          )
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request(
            `https://archive.example.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(dcrClient.client_id)}&redirect_uri=https://client.example.com/cb&code_challenge=${challenge}&code_challenge_method=S256&resource=https://other.example.com/mcp`
          )
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request(
            `https://archive.example.com/oauth/authorize?response_type=code&client_id=klm_client_tampered&redirect_uri=https://client.example.com/cb&code_challenge=${challenge}&code_challenge_method=S256`
          )
        )
      ).status
    ).toBe(400);

    // Authorize POST validation: unauthenticated (401), invalid csrf (400), deny (302), approve (302)
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/authorize', { method: 'POST' })
        )
      ).status
    ).toBe(401);

    await oauthPorts.repository.upsertUser({
      email: 'steward@example.org',
      display_name: 'Steward',
      role: 'admin',
      added_by: 'admin@archive.example',
      added_at: '2026-12-04T12:00:00.000Z',
      last_login_at: '2026-12-04T12:00:00.000Z',
    });
    const sessionToken = await signSessionToken({
      secret: TEST_SESSION_SECRET,
      clock: oauthPorts.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@example.org',
        display_name: 'Steward',
        role: 'admin',
      },
    });
    const cookieHeader = `${getSessionCookieName(true)}=${sessionToken}`;

    const badCsrfForm = new URLSearchParams({ csrf_token: 'invalid', decision: 'approve' });
    const badCsrfRes = await oauthServer.fetch(
      new Request('https://archive.example.com/oauth/authorize', {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          Origin: 'https://archive.example.com',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: badCsrfForm.toString(),
      })
    );
    expect(badCsrfRes.status).toBe(400);

    // Get real consent form CSRF token
    const consentGetRes = await oauthServer.fetch(
      new Request(
        `https://archive.example.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(dcrClient.client_id)}&redirect_uri=https://client.example.com/cb&code_challenge=${challenge}&code_challenge_method=S256&state=xyz`,
        { headers: { Cookie: cookieHeader } }
      )
    );
    expect(consentGetRes.status).toBe(200);
    const consentHtml = await consentGetRes.text();
    const csrfMatch = /name="csrf_token"\s+value="([^"]+)"/.exec(consentHtml);
    const csrfToken = csrfMatch?.[1] ?? '';
    expect(csrfToken).toBeTruthy();

    // Deny decision -> 302 with error=access_denied
    const denyRes = await oauthServer.fetch(
      new Request('https://archive.example.com/oauth/authorize', {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          Origin: 'https://archive.example.com',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ csrf_token: csrfToken, decision: 'deny' }).toString(),
      })
    );
    expect(denyRes.status).toBe(302);
    expect(denyRes.headers.get('Location')).toContain('error=access_denied');

    // Approve decision -> 302 with code
    const approveRes = await oauthServer.fetch(
      new Request('https://archive.example.com/oauth/authorize', {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          Origin: 'https://archive.example.com',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ csrf_token: csrfToken, decision: 'approve' }).toString(),
      })
    );
    expect(approveRes.status).toBe(302);
    const approvedCode = new URL(approveRes.headers.get('Location') ?? '').searchParams.get('code') ?? '';
    expect(approvedCode).toBeTruthy();

    // Token endpoint error paths (JSON + form-encoded)
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{bad',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ grant_type: 'client_credentials' }),
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'authorization_code' }).toString(),
          })
        )
      ).status
    ).toBe(400);
    // Mismatched client_id
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code: approvedCode,
              redirect_uri: 'https://client.example.com/cb',
              client_id: 'wrong-client',
              code_verifier: verifier,
            }),
          })
        )
      ).status
    ).toBe(400);
    // Mismatched resource
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code: approvedCode,
              redirect_uri: 'https://client.example.com/cb',
              client_id: dcrClient.client_id,
              code_verifier: verifier,
              resource: 'https://other.example.com/mcp',
            }),
          })
        )
      ).status
    ).toBe(400);
    // Wrong PKCE verifier
    expect(
      (
        await oauthServer.fetch(
          new Request('https://archive.example.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'authorization_code',
              code: approvedCode,
              redirect_uri: 'https://client.example.com/cb',
              client_id: dcrClient.client_id,
              code_verifier: 'wrong-verifier-value',
            }),
          })
        )
      ).status
    ).toBe(400);
    // Successful JSON token exchange
    const tokenOkRes = await oauthServer.fetch(
      new Request('https://archive.example.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code: approvedCode,
          redirect_uri: 'https://client.example.com/cb',
          client_id: dcrClient.client_id,
          code_verifier: verifier,
        }),
      })
    );
    expect(tokenOkRes.status).toBe(200);
    const { access_token: accessToken } = (await tokenOkRes.json()) as { access_token: string };

    // Unsupported MCP-Protocol-Version, array JSON-RPC, prompts/get non-string arg, tools/call missing args
    const badProtoRes = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'MCP-Protocol-Version': '1999-01-01',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(badProtoRes.status).toBe(400);

    const arrayRpcRes = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: '[]',
      })
    );
    expect(arrayRpcRes.status).toBe(400);

    const badPromptRes = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'prompts/get',
          params: { name: 123, arguments: { a: 42 } },
        }),
      })
    );
    expect(badPromptRes.status).toBe(200);

    const badResourceRes = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'resources/read',
          params: { uri: 123 },
        }),
      })
    );
    expect(badResourceRes.status).toBe(200);

    const badToolRes = await oauthServer.fetch(
      new Request('https://archive.example.com/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 123 },
        }),
      })
    );
    expect(badToolRes.status).toBe(200);
  });
});

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { createKinloomServer } from '../http/router.js';
import { getSessionCookieName, signSessionToken } from '../http/session.js';
import {
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
import { computePkceS256Challenge } from './mcpServer/mcpOAuth.js';
import { createMcpServerPlugin, MCP_SERVER_PLUGIN_ID } from './mcpServerPlugin.js';

async function makeServer(opts: {
  mode?: 'public' | 'private';
  defaultEnabled?: boolean;
  defaultAllowAnonymousPublicReads?: boolean;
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
  const living = createSyntheticLivingPerson({
    id: 'P-LIVING',
    slug: 'secret-living',
    full_name: 'Secret Living Relative',
    given_name: 'Secret',
    surname: 'Living',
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
        entity_id: living.id,
        slug: living.slug,
        expected_parent_revision_id: null,
        summary: 'Seed living relative',
        has_primary_source: false,
        before_json: null,
        after_json: living,
      },
    ],
  });

  const siblingPlugin = {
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
    ],
  };

  const mcpPlugin = createMcpServerPlugin({
    defaultEnabled: opts.defaultEnabled,
    defaultAllowAnonymousPublicReads: opts.defaultAllowAnonymousPublicReads,
  });

  const server = createKinloomServer({
    sessionSecret: 'test-secret-at-least-16-chars',
    mode: opts.mode ?? 'public',
    siteConfig,
    ports: {
      ...ports,
      plugins: [mcpPlugin, siblingPlugin],
    },
  });

  return { server, ports, mcpPlugin };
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

  it('rejects Mcp-Method header spoofing with 400 and exposes capabilities.hasMcp on /api/auth/me', async () => {
    const { server } = await makeServer({
      defaultEnabled: true,
      defaultAllowAnonymousPublicReads: true,
      mode: 'public',
    });
    const spoofed = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    );
    expect(spoofed.status).toBe(400);

    const meRes = await server.fetch(new Request('https://archive.example/api/auth/me'));
    const meJson = (await meRes.json()) as {
      capabilities: { hasMcp?: boolean; mcpEndpointUrl?: string };
    };
    expect(meJson.capabilities.hasMcp).toBe(true);
    expect(meJson.capabilities.mcpEndpointUrl).toBe('https://archive.example/mcp');
    expect((meJson.capabilities as { mcpAuthMode?: string }).mcpAuthMode).toBe('oauth');
    expect(MCP_SERVER_PLUGIN_ID).toBe('kinloom-mcp-server');
  });

  it('completes full built-in OAuth 2.1 + PKCE S256 + DCR flow and authenticates POST /mcp', async () => {
    const { server, ports } = await makeServer({ defaultEnabled: true, mode: 'private' });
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

    // 2. Register stateless client via /oauth/register
    const regRes = await server.fetch(
      new Request(asm.registration_endpoint, {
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
    expect(reg.client_id).toMatch(/^klm_client_/);

    // 3. Unauthenticated GET /oauth/authorize prompts to sign in
    const verifier = 'pkce-verifier-random-string-at-least-43-characters-long-12345';
    const challenge = await computePkceS256Challenge(verifier);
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

    // 4. Signed-in user sees consent screen and approves
    const sessionToken = await signSessionToken({
      secret: 'test-secret-at-least-16-chars',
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
    const csrfMatch = /name="csrf_token" value="([^"]+)"/.exec(consentHtml);
    expect(csrfMatch?.[1]).toBeTruthy();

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

    // 5. Exchange code + PKCE verifier for Bearer access token
    const tokenRes = await server.fetch(
      new Request(asm.token_endpoint, {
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
    const tokenJson = (await tokenRes.json()) as { access_token: string; token_type: string; scope: string };
    expect(tokenJson.token_type).toBe('Bearer');
    expect(tokenJson.scope).toBe('archive:read');
    expect(tokenJson.access_token).toMatch(/^klm_oauth_/);

    // 6. Use OAuth Bearer token on private archive POST /mcp
    const mcpRes = await server.fetch(
      new Request('https://archive.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    );
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as { result: { tools: { name: string }[] } };
    expect(mcpJson.result.tools.map((t) => t.name)).toContain('search_people');

    // 7. Replaying the same authorization code must fail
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
  });
});

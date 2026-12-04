import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { createKinloomServer } from '../http/router.js';
import {
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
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
    expect((meJson.capabilities as { mcpAuthMode?: string }).mcpAuthMode).toBe('public_anonymous');
    expect(MCP_SERVER_PLUGIN_ID).toBe('kinloom-mcp-server');
  });
});

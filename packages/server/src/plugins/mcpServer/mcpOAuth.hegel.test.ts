import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { KinloomServerPlugin } from '../../http/pluginLifecycle.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import {
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../../testing/adapterContractSuite.js';
import { createMcpServerPlugin } from '../mcpServerPlugin.js';
import {
  computePkceS256Challenge,
  createStatelessDcrClient,
  isAllowedOAuthRedirectUri,
  resolveOAuthClientDisplay,
} from './mcpOAuth.js';

const HEGEL_UNIT_SETTINGS = {
  database: hegel.Database.disabled,
  derandomize: true,
  testCases: 60,
} as const;

const HEGEL_FLOW_SETTINGS = {
  database: hegel.Database.disabled,
  derandomize: true,
  testCases: 24,
} as const;

const SESSION_SECRET = 'hegel-oauth-test-session-secret-0123456789';
const ARCHIVE_ORIGIN = 'https://archive.example.com';
const CANONICAL_RESOURCE = `${ARCHIVE_ORIGIN}/mcp`;

const LABEL_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const PKCE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

const dnsLabelGen = gs
  .arrays(gs.sampledFrom(LABEL_CHARS.split('')), { minSize: 2, maxSize: 10 })
  .map((chars) => `a${chars.join('')}`);

const pathSegmentGen = gs
  .arrays(gs.sampledFrom(LABEL_CHARS.split('')), { minSize: 1, maxSize: 10 })
  .map((chars) => chars.join(''));

const portGen = gs.integers({ minValue: 1024, maxValue: 65000 });

const httpsRedirectUriGen = gs
  .record({
    sub: dnsLabelGen,
    sld: dnsLabelGen,
    tld: gs.sampledFrom(['example', 'test', 'org', 'net'] as const),
    hasPort: gs.booleans(),
    port: portGen,
    segments: gs.arrays(pathSegmentGen, { minSize: 1, maxSize: 3 }),
  })
  .map(({ sub, sld, tld, hasPort, port, segments }) => {
    const portPart = hasPort ? `:${port}` : '';
    return `https://${sub}.${sld}.${tld}${portPart}/${segments.join('/')}`;
  });

const loopbackHostGen = gs.sampledFrom(['localhost', '127.0.0.1', '[::1]'] as const);

const loopbackRedirectUriGen = gs
  .record({
    host: loopbackHostGen,
    hasPort: gs.booleans(),
    port: portGen,
    segments: gs.arrays(pathSegmentGen, { minSize: 1, maxSize: 2 }),
  })
  .map(({ host, hasPort, port, segments }) => {
    const portPart = hasPort ? `:${port}` : '';
    return `http://${host}${portPart}/${segments.join('/')}`;
  });

const validRedirectUriGen = gs.oneOf(httpsRedirectUriGen, loopbackRedirectUriGen);

const invalidRedirectUriGen = gs.oneOf(
  httpsRedirectUriGen.map((uri) => `${uri}#frag`),
  loopbackRedirectUriGen.map((uri) => `${uri}#section`),
  gs
    .record({ host: dnsLabelGen, seg: pathSegmentGen })
    .map(({ host, seg }) => `http://${host}.example.com/${seg}`),
  pathSegmentGen.map((seg) => `javascript:alert('${seg}')`),
  pathSegmentGen.map((seg) => `data:text/html,${seg}`),
  pathSegmentGen.map((seg) => `ftp://files.example.com/${seg}`),
  gs.sampledFrom(['', 'not-a-url', 'https://', 'http://', '/relative/callback'] as const)
);

const pkceVerifierGen = gs
  .arrays(gs.sampledFrom(PKCE_CHARS.split('')), { minSize: 43, maxSize: 72 })
  .map((chars) => chars.join(''));

const oauthStateGen = gs
  .arrays(gs.sampledFrom(LABEL_CHARS.split('')), { minSize: 4, maxSize: 24 })
  .map((chars) => chars.join(''));

const plainClientIdGen = gs.oneOf(
  gs.sampledFrom(['meta-muse', 'claude-desktop', 'grok-connector', 'chatgpt-client'] as const),
  gs
    .arrays(gs.sampledFrom(LABEL_CHARS.split('')), { minSize: 3, maxSize: 18 })
    .map((chars) => `client-${chars.join('')}`)
);

function buildValidCimdClientId(redirectUri: string, fallbackLabel: string): string {
  const parsed = new URL(redirectUri);
  if (parsed.protocol === 'https:') {
    return `${parsed.origin}/oauth/client.json`;
  }
  return `https://${fallbackLabel}.example.test/oauth/client.json`;
}

async function makeOAuthTestServer() {
  const siteConfig = createSyntheticSiteConfig();
  const ports = createInMemoryServerPorts(siteConfig, {
    initialIso: '2026-12-04T12:00:00.000Z',
  });

  const deceased = createSyntheticHistoricalPerson({
    id: 'P-DECEASED-HEGEL',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
  });
  const living = createSyntheticLivingPerson({
    id: 'P-LIVING-HEGEL',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
  });

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_type: 'human', author_id: 'steward@example.org', author_name: 'Archive Steward' },
    nowIso: '2026-12-04T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: deceased.id,
        slug: deceased.slug,
        expected_parent_revision_id: null,
        summary: 'Seed synthetic historical ancestor',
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
        summary: 'Seed synthetic living relative',
        has_primary_source: false,
        before_json: null,
        after_json: living,
      },
    ],
  });

  await ports.repository.upsertUser({
    email: 'steward@example.org',
    display_name: 'Archive Steward',
    role: 'editor',
    added_by: 'bootstrap',
    added_at: '2026-12-04T12:00:00.000Z',
    last_login_at: '2026-12-04T12:00:00.000Z',
  });

  const analyticsLikePlugin: KinloomServerPlugin = {
    id: 'synthetic-analytics-contrib',
    name: 'Synthetic Analytics',
    documentContributions: {
      csp: {
        scriptSrc: ['https://static.cloudflareinsights.com'],
        connectSrc: ['https://cloudflareinsights.com'],
      },
      bodyEndHtml: [
        '<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token":"synthetic"}\'></script>',
      ],
    },
  };

  const server = createKinloomServer({
    sessionSecret: SESSION_SECRET,
    mode: 'private',
    siteConfig,
    ports: {
      ...ports,
      assetHandler: {
        async fetch() {
          return new Response('<!doctype html><html><body><h1>Archive Home</h1></body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        },
      },
      plugins: [createMcpServerPlugin({ defaultEnabled: true }), analyticsLikePlugin],
    },
  });

  const sessionToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'steward@example.org',
      display_name: 'Archive Steward',
      role: 'editor',
    },
  });
  const cookieHeader = `${getSessionCookieName(true)}=${sessionToken}`;

  return { server, cookieHeader };
}

function assertStrictOAuthCsp(res: Response): void {
  const csp = res.headers.get('content-security-policy');
  expect(csp).not.toBeNull();
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'none'");
  expect(csp).toContain("style-src 'unsafe-inline'");
  expect(csp).toContain("img-src 'none'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain('form-action');
}

describe('mcpOAuth Hegel property-based invariants', () => {
  it('accepts all randomized HTTPS and RFC 8252 loopback redirect_uris and rejects fragments, non-loopback HTTP, and unsafe schemes', () => {
    hegel.test((tc) => {
      const validUri = tc.draw(validRedirectUriGen);
      const invalidUri = tc.draw(invalidRedirectUriGen);

      expect(isAllowedOAuthRedirectUri(validUri)).toBe(true);
      expect(isAllowedOAuthRedirectUri(invalidUri)).toBe(false);
    }, HEGEL_UNIT_SETTINGS);
  });

  it('validates DCR, CIMD, plain, tampered, spoofed, and mismatched client_ids consistently', async () => {
    await hegel.testAsync(async (tc) => {
      const secret = tc.draw(oauthStateGen).padEnd(24, 'x');
      const primaryRedirect = tc.draw(validRedirectUriGen);
      const otherRedirect = `${tc.draw(httpsRedirectUriGen)}/other`;
      const clientName = tc.draw(plainClientIdGen);

      const dcr = await createStatelessDcrClient({ clientName, redirectUris: [primaryRedirect] }, secret);

      const okDcr = await resolveOAuthClientDisplay(dcr.client_id, primaryRedirect, secret);
      expect(okDcr).toEqual({ valid: true, displayName: clientName });

      const mismatchDcr = await resolveOAuthClientDisplay(dcr.client_id, otherRedirect, secret);
      expect(mismatchDcr.valid).toBe(false);

      const dotIdx = dcr.client_id.lastIndexOf('.');
      const sigFirst = dcr.client_id[dotIdx + 1] ?? 'a';
      const flippedSigFirst = sigFirst === 'A' ? 'B' : 'A';
      const tamperedDcrId = `${dcr.client_id.slice(0, dotIdx + 1)}${flippedSigFirst}${dcr.client_id.slice(dotIdx + 2)}`;
      const tamperedDcr = await resolveOAuthClientDisplay(tamperedDcrId, primaryRedirect, secret);
      expect(tamperedDcr.valid).toBe(false);

      const cimdId = buildValidCimdClientId(primaryRedirect, tc.draw(dnsLabelGen));
      const cimdCheck = await resolveOAuthClientDisplay(cimdId, primaryRedirect, secret);
      expect(cimdCheck).toEqual({ valid: true, displayName: new URL(cimdId).hostname });

      const spoofedCimd = await resolveOAuthClientDisplay(
        'https://claude.ai/client.json',
        otherRedirect,
        secret
      );
      expect(spoofedCimd.valid).toBe(false);

      const spoofedDomainBare = await resolveOAuthClientDisplay('claude.ai', primaryRedirect, secret);
      expect(spoofedDomainBare.valid).toBe(false);

      const plainCheck = await resolveOAuthClientDisplay(clientName, primaryRedirect, secret);
      expect(plainCheck).toEqual({ valid: true, displayName: clientName });

      const emptyCheck = await resolveOAuthClientDisplay('   ', primaryRedirect, secret);
      expect(emptyCheck.valid).toBe(false);
    }, HEGEL_UNIT_SETTINGS);
  });

  it('preserves strict OAuth CSP without form-action on /oauth/authorize while keeping form-action on normal HTML routes', async () => {
    const { server, cookieHeader } = await makeOAuthTestServer();

    const homeRes = await server.fetch(new Request(`${ARCHIVE_ORIGIN}/`));
    expect(homeRes.status).toBe(200);
    expect(homeRes.headers.get('content-security-policy')).toContain(
      "form-action 'self' https://accounts.google.com"
    );

    await hegel.testAsync(async (tc) => {
      const redirectUri = tc.draw(validRedirectUriGen);
      const clientKind = tc.draw(gs.sampledFrom(['dcr', 'cimd', 'plain'] as const));
      const signedIn = tc.draw(gs.booleans());
      const state = tc.draw(oauthStateGen);
      const verifier = tc.draw(pkceVerifierGen);
      const challenge = await computePkceS256Challenge(verifier);

      let clientId: string;
      if (clientKind === 'dcr') {
        const regRes = await server.fetch(
          new Request(`${ARCHIVE_ORIGIN}/oauth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'Hegel Client', redirect_uris: [redirectUri] }),
          })
        );
        expect(regRes.status).toBe(201);
        const regJson = (await regRes.json()) as { client_id: string };
        clientId = regJson.client_id;
      } else if (clientKind === 'cimd') {
        clientId = buildValidCimdClientId(redirectUri, tc.draw(dnsLabelGen));
      } else {
        clientId = tc.draw(plainClientIdGen);
      }

      const authUrl = new URL(`${ARCHIVE_ORIGIN}/oauth/authorize`);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);

      const res = await server.fetch(
        new Request(authUrl.toString(), signedIn ? { headers: { Cookie: cookieHeader } } : undefined)
      );
      expect(res.status).toBe(200);
      assertStrictOAuthCsp(res);

      const body = await res.text();
      expect(body).not.toContain('cloudflareinsights.com');
      if (signedIn) {
        expect(body).toContain('Allow Read-Only Access');
      } else {
        expect(body).toContain('Sign in to');
      }
    }, HEGEL_FLOW_SETTINGS);
  });

  it('enforces stateful OAuth 2.1 + PKCE S256 + MCP invariants across randomized approve/deny flows', async () => {
    await hegel.testAsync(async (tc) => {
      const { server, cookieHeader } = await makeOAuthTestServer();
      const redirectUri = tc.draw(validRedirectUriGen);
      const clientKind = tc.draw(gs.sampledFrom(['dcr', 'cimd', 'plain'] as const));
      const decision = tc.draw(gs.sampledFrom(['approve', 'deny'] as const));
      const state = tc.draw(oauthStateGen);
      const verifier = tc.draw(pkceVerifierGen);
      const challenge = await computePkceS256Challenge(verifier);

      let clientId: string;
      if (clientKind === 'dcr') {
        const regRes = await server.fetch(
          new Request(`${ARCHIVE_ORIGIN}/oauth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'Hegel MCP Client', redirect_uris: [redirectUri] }),
          })
        );
        expect(regRes.status).toBe(201);
        const regJson = (await regRes.json()) as { client_id: string };
        clientId = regJson.client_id;
      } else if (clientKind === 'cimd') {
        clientId = buildValidCimdClientId(redirectUri, tc.draw(dnsLabelGen));
      } else {
        clientId = tc.draw(plainClientIdGen);
      }

      const authUrl = new URL(`${ARCHIVE_ORIGIN}/oauth/authorize`);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('resource', CANONICAL_RESOURCE);

      const getRes = await server.fetch(
        new Request(authUrl.toString(), { headers: { Cookie: cookieHeader } })
      );
      expect(getRes.status).toBe(200);
      assertStrictOAuthCsp(getRes);

      const consentHtml = await getRes.text();
      const csrfMatch = /name="csrf_token" value="([^"]+)"/.exec(consentHtml);
      expect(csrfMatch?.[1]).toBeTruthy();

      const formBody = new URLSearchParams({
        csrf_token: csrfMatch?.[1] ?? '',
        decision,
      });
      const postRes = await server.fetch(
        new Request(`${ARCHIVE_ORIGIN}/oauth/authorize`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader,
            Origin: ARCHIVE_ORIGIN,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formBody,
        })
      );
      expect(postRes.status).toBe(302);
      const locationHeader = postRes.headers.get('location');
      expect(locationHeader).not.toBeNull();
      const callbackUrl = new URL(locationHeader ?? '');
      const expectedBase = new URL(redirectUri);
      expect(callbackUrl.origin).toBe(expectedBase.origin);
      expect(callbackUrl.pathname).toBe(expectedBase.pathname);
      expect(callbackUrl.searchParams.get('iss')).toBe(ARCHIVE_ORIGIN);
      expect(callbackUrl.searchParams.get('state')).toBe(state);

      if (decision === 'deny') {
        expect(callbackUrl.searchParams.get('error')).toBe('access_denied');
        expect(callbackUrl.searchParams.get('code')).toBeNull();
        return;
      }

      const code = callbackUrl.searchParams.get('code') ?? '';
      expect(code).toMatch(/^klm_code_/);

      const postToken = (params: Record<string, string>) =>
        server.fetch(
          new Request(`${ARCHIVE_ORIGIN}/oauth/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(params),
          })
        );

      const wrongVerifierRes = await postToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: `${verifier}X`,
        resource: CANONICAL_RESOURCE,
      });
      expect(wrongVerifierRes.status).toBe(400);

      const wrongClientRes = await postToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: `${clientId}-wrong`,
        code_verifier: verifier,
        resource: CANONICAL_RESOURCE,
      });
      expect(wrongClientRes.status).toBe(400);

      const wrongRedirectRes = await postToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${redirectUri}/wrong`,
        client_id: clientId,
        code_verifier: verifier,
        resource: CANONICAL_RESOURCE,
      });
      expect(wrongRedirectRes.status).toBe(400);

      const wrongResourceRes = await postToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: 'https://other.example.com/mcp',
      });
      expect(wrongResourceRes.status).toBe(400);

      const tokenRes = await postToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: CANONICAL_RESOURCE,
      });
      expect(tokenRes.status).toBe(200);
      const tokenBody = (await tokenRes.json()) as {
        access_token: string;
        token_type: string;
        scope: string;
      };
      expect(tokenBody.token_type).toBe('Bearer');
      expect(tokenBody.scope).toBe('archive:read');
      expect(tokenBody.access_token).toMatch(/^klm_oauth_/);

      const replayRes = await postToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: CANONICAL_RESOURCE,
      });
      expect(replayRes.status).toBe(400);
      const replayBody = (await replayRes.json()) as { error: string };
      expect(replayBody.error).toBe('invalid_grant');

      const callMcp = (id: number, method: string, params?: Record<string, unknown>) =>
        server.fetch(
          new Request(CANONICAL_RESOURCE, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tokenBody.access_token}`,
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
          })
        );

      const initRes = await callMcp(1, 'initialize');
      expect(initRes.status).toBe(200);

      const toolsRes = await callMcp(2, 'tools/list');
      expect(toolsRes.status).toBe(200);
      const toolsJson = (await toolsRes.json()) as { result: { tools: Array<{ name: string }> } };
      expect(toolsJson.result.tools.map((tool) => tool.name)).toContain('search_people');

      const searchRes = await callMcp(3, 'tools/call', {
        name: 'search_people',
        arguments: { query: 'Jones' },
      });
      expect(searchRes.status).toBe(200);
      const searchJson = (await searchRes.json()) as { result: { content: Array<{ text: string }> } };
      const payloadText = searchJson.result.content[0]?.text ?? '';
      expect(payloadText).toContain('Sidney Jones');
      expect(payloadText).not.toContain('Alex Garcia');

      const livingSearchRes = await callMcp(4, 'tools/call', {
        name: 'search_people',
        arguments: { query: 'Garcia' },
      });
      expect(livingSearchRes.status).toBe(200);
      const livingJson = (await livingSearchRes.json()) as { result: { content: Array<{ text: string }> } };
      expect(livingJson.result.content[0]?.text ?? '').not.toContain('Alex Garcia');
    }, HEGEL_FLOW_SETTINGS);
  });
});

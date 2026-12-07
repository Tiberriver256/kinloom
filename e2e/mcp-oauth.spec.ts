import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MCP_SERVER_PLUGIN_ID, pkceChallengeFromVerifier } from '@kinloom/server';
import { expect, test } from '@playwright/test';
import {
  type MiniflarePluginHarness,
  startMiniflarePluginHarness,
} from './helpers/miniflarePluginHarness.js';

interface CallbackServer {
  readonly callbackUrl: string;
  readonly receivedUrls: URL[];
  close(): Promise<void>;
}

async function startCrossOriginCallbackServer(): Promise<CallbackServer> {
  const receivedUrls: URL[] = [];
  const server = http.createServer((req, res) => {
    const address = server.address() as AddressInfo;
    const fullUrl = new URL(req.url ?? '/', `http://localhost:${address.port}`);
    receivedUrls.push(fullUrl);
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      `<!doctype html><html><head><title>OAuth Callback</title></head><body><h1>Callback Received</h1><pre id="params">${fullUrl.search}</pre></body></html>`
    );
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  const callbackUrl = `http://localhost:${address.port}/callback`;

  return {
    callbackUrl,
    receivedUrls,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

test.describe('MCP OAuth 2.1 cross-origin Chromium E2E', () => {
  test.describe.configure({ mode: 'serial' });

  let harness: MiniflarePluginHarness;
  let callbackServer: CallbackServer;

  test.beforeAll(async () => {
    harness = await startMiniflarePluginHarness({
      mode: 'private',
      includeWebAnalytics: true,
      mcpServer: true,
    });
    callbackServer = await startCrossOriginCallbackServer();
  });

  test.afterAll(async () => {
    await Promise.all([callbackServer.close(), harness.close()]);
  });

  test('completes Cancel and Allow Read-Only Access cross-origin redirects with zero CSP violations, then queries /mcp with privacy enforcement', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const cspViolations: Array<{
      readonly documentURI: string;
      readonly violatedDirective: string;
      readonly effectiveDirective: string;
      readonly blockedURI: string;
    }> = [];

    await harness.signInAs(page, 'admin');
    await page.goto(`${harness.baseUrl}/admin?tab=plugins`);
    const mcpCard = page.getByTestId(`plugin-settings-card-${MCP_SERVER_PLUGIN_ID}`);
    await expect(mcpCard).toBeVisible();
    await mcpCard.locator('input[data-field-key="enabled"]').check();
    await mcpCard.locator('button[type="submit"]').click();
    await expect(
      mcpCard.getByRole('status'),
      `MCP settings save failed; server 5xx errors: ${JSON.stringify(harness.serverErrors)}`
    ).toContainText(/saved/i);
    expect(harness.serverErrors).toEqual([]);

    harness.rotateIsolate();
    await harness.signInAs(page, 'editor');

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    await page.exposeFunction(
      '__kinloomRecordCspViolation',
      (violation: {
        documentURI: string;
        violatedDirective: string;
        effectiveDirective: string;
        blockedURI: string;
      }) => {
        cspViolations.push(violation);
      }
    );
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        const record = Reflect.get(window, '__kinloomRecordCspViolation') as
          | ((v: {
              documentURI: string;
              violatedDirective: string;
              effectiveDirective: string;
              blockedURI: string;
            }) => void)
          | undefined;
        record?.({
          documentURI: event.documentURI,
          violatedDirective: event.violatedDirective,
          effectiveDirective: event.effectiveDirective,
          blockedURI: event.blockedURI,
        });
      });
    });

    const codeVerifier = 'kinloom-e2e-pkce-verifier-synthetic-0123456789abcdef';
    const codeChallenge = await pkceChallengeFromVerifier(codeVerifier);

    const buildAuthorizeUrl = (state: string): string => {
      const authUrl = new URL(`${harness.baseUrl}/oauth/authorize`);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', 'meta-muse');
      authUrl.searchParams.set('redirect_uri', callbackServer.callbackUrl);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);
      return authUrl.toString();
    };

    const clickAndAwaitCrossOriginCallback = async (buttonLabel: string): Promise<void> => {
      try {
        await Promise.all([
          page.waitForURL((url) => url.origin === new URL(callbackServer.callbackUrl).origin, {
            timeout: 5_000,
          }),
          page.getByRole('button', { name: buttonLabel }).click(),
        ]);
      } catch (err) {
        await page.waitForTimeout(100).catch(() => {});
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Clicking "${buttonLabel}" did not navigate to ${callbackServer.callbackUrl}: ${message}\nCSP violations: ${JSON.stringify(cspViolations)}\nConsole errors: ${JSON.stringify(consoleErrors)}`
        );
      }
    };

    const denyState = 'e2e-deny-state-101';
    const denyRes = await page.goto(buildAuthorizeUrl(denyState));
    expect(denyRes?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: /Connect meta-muse to .+\?/, level: 1 })).toBeVisible();

    await clickAndAwaitCrossOriginCallback('Cancel');

    const consentCsp = denyRes?.headers()['content-security-policy'] ?? '';
    expect(consentCsp).toContain("script-src 'none'");
    expect(consentCsp).not.toContain('form-action');

    const denyCallbackUrl = new URL(page.url());
    expect(denyCallbackUrl.pathname).toBe('/callback');
    expect(denyCallbackUrl.searchParams.get('error')).toBe('access_denied');
    expect(denyCallbackUrl.searchParams.get('iss')).toBe(harness.baseUrl);
    expect(denyCallbackUrl.searchParams.get('state')).toBe(denyState);
    expect(denyCallbackUrl.searchParams.get('code')).toBeNull();
    expect(cspViolations).toEqual([]);

    const approveState = 'e2e-approve-state-202';
    await page.goto(buildAuthorizeUrl(approveState));
    await expect(page.getByRole('heading', { name: /Connect meta-muse to .+\?/, level: 1 })).toBeVisible();

    await clickAndAwaitCrossOriginCallback('Allow Read-Only Access');

    const approveCallbackUrl = new URL(page.url());
    expect(approveCallbackUrl.pathname).toBe('/callback');
    expect(approveCallbackUrl.searchParams.get('iss')).toBe(harness.baseUrl);
    expect(approveCallbackUrl.searchParams.get('state')).toBe(approveState);
    const authCode = approveCallbackUrl.searchParams.get('code') ?? '';
    expect(authCode).toMatch(/^klm_code_/);

    expect(callbackServer.receivedUrls).toHaveLength(2);
    expect(cspViolations).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);

    const tokenRes = await fetch(`${harness.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: callbackServer.callbackUrl,
        client_id: 'meta-muse',
        code_verifier: codeVerifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      token_type: string;
      scope: string;
    };
    expect(tokenJson.token_type).toBe('Bearer');
    expect(tokenJson.scope).toBe('archive:read');
    expect(tokenJson.access_token).toMatch(/^klm_oauth_/);

    const callMcp = (id: number, method: string, params?: Record<string, unknown>) =>
      fetch(`${harness.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      });

    const initRes = await callMcp(1, 'initialize');
    expect(initRes.status).toBe(200);

    const listRes = await callMcp(2, 'tools/list');
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listJson.result.tools.map((t) => t.name)).toContain('search_people');

    const lincolnRes = await callMcp(3, 'tools/call', {
      name: 'search_people',
      arguments: { query: 'Lincoln' },
    });
    expect(lincolnRes.status).toBe(200);
    const lincolnJson = (await lincolnRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const lincolnText = lincolnJson.result.content[0]?.text ?? '';
    expect(lincolnText).toContain('Abraham Lincoln');
    expect(lincolnText).not.toContain('Jordan Mercer');

    const livingRes = await callMcp(4, 'tools/call', {
      name: 'search_people',
      arguments: { query: 'Mercer' },
    });
    expect(livingRes.status).toBe(200);
    const livingJson = (await livingRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(livingJson.result.content[0]?.text ?? '').not.toContain('Jordan Mercer');
  });
});

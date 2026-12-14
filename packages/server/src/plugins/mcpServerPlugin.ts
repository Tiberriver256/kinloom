import type {
  ArchiveBundle,
  KinloomServerPluginContext,
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginStatusContext,
  PluginSettingScalarValue,
  PluginSettingsSchema,
} from '@kinloom/core';
import type { KinloomServerPlugin } from '../http/pluginLifecycle.js';
import { BundleReadService } from '../services/bundleReadService.js';
import { KINLOOM_SERVER_VERSION } from '../version.js';
import {
  executeMcpTool,
  getMcpPrompt,
  listMcpPrompts,
  listMcpResources,
  listMcpTools,
  readMcpResource,
} from './mcpServer/mcpCatalog.js';
import {
  computePkceS256Challenge,
  createStatelessDcrClient,
  isAllowedOAuthRedirectUri,
  issueAuthorizationCode,
  issueOAuthAccessToken,
  OAUTH_ACCESS_TOKEN_PREFIX,
  renderOAuthConsentHtml,
  renderOAuthSignInRequiredHtml,
  resolveOAuthClientDisplay,
  signConsentCsrfToken,
  verifyAuthorizationCode,
  verifyConsentCsrfToken,
  verifyOAuthAccessToken,
} from './mcpServer/mcpOAuth.js';
import {
  capMcpToolPayload,
  isAllowedMcpOrigin,
  type JsonRpcRequest,
  jsonRpcError,
  jsonRpcSuccess,
  MCP_PROTOCOL_LATEST,
  McpSlidingWindowLimiter,
  negotiateMcpProtocolVersion,
  validateMcpRoutingHeaders,
} from './mcpServer/mcpProtocol.js';

export const MCP_SERVER_PLUGIN_ID = 'kinloom-mcp-server';

export interface McpServerPluginOptions {
  /** Defaults to false (strictly off-by-default until enabled by a site administrator). */
  readonly defaultEnabled?: boolean | undefined;
  /** Defaults to false even on public archives so anonymous scrapers cannot burn quotas. */
  readonly defaultAllowAnonymousPublicReads?: boolean | undefined;
  /** Defaults to true so built-in OAuth 2.1 sign-in works out of the box once MCP is enabled. */
  readonly defaultBuiltinOauthEnabled?: boolean | undefined;
  /** Default per-token/per-method request ceiling per minute. */
  readonly defaultMaxRequestsPerMinute?: number | undefined;
}

interface EffectiveMcpSettings {
  readonly enabled: boolean;
  readonly builtinOauthEnabled: boolean;
  readonly allowAnonymousPublicReads: boolean;
  readonly allowedOrigins: string;
  readonly maxRequestsPerMinute: number;
  readonly oauthEnabled: boolean;
  readonly oauthIssuerUrl: string;
  readonly oauthAudience: string;
}

function parseMcpSettings(
  values: Readonly<Record<string, PluginSettingScalarValue>> | null | undefined,
  options: McpServerPluginOptions
): EffectiveMcpSettings {
  const enabled =
    typeof values?.['enabled'] === 'boolean' ? values['enabled'] : Boolean(options.defaultEnabled);
  const builtinOauthEnabled =
    typeof values?.['builtin_oauth_enabled'] === 'boolean'
      ? values['builtin_oauth_enabled']
      : (options.defaultBuiltinOauthEnabled ?? true);
  const allowAnonymousPublicReads =
    typeof values?.['allow_anonymous_public_reads'] === 'boolean'
      ? values['allow_anonymous_public_reads']
      : Boolean(options.defaultAllowAnonymousPublicReads);
  const allowedOrigins = typeof values?.['allowed_origins'] === 'string' ? values['allowed_origins'] : '';
  const rawMax =
    typeof values?.['max_requests_per_minute'] === 'number' &&
    Number.isFinite(values['max_requests_per_minute'])
      ? Math.floor(values['max_requests_per_minute'])
      : (options.defaultMaxRequestsPerMinute ?? 60);
  const maxRequestsPerMinute = Math.max(10, Math.min(600, rawMax));
  const oauthEnabled = typeof values?.['oauth_enabled'] === 'boolean' ? values['oauth_enabled'] : false;
  const oauthIssuerUrl =
    typeof values?.['oauth_issuer_url'] === 'string' ? values['oauth_issuer_url'].trim() : '';
  const oauthAudience = typeof values?.['oauth_audience'] === 'string' ? values['oauth_audience'].trim() : '';
  return {
    enabled,
    builtinOauthEnabled,
    allowAnonymousPublicReads,
    allowedOrigins,
    maxRequestsPerMinute,
    oauthEnabled,
    oauthIssuerUrl,
    oauthAudience,
  };
}

function resolveEffectiveAuthMode(
  settings: EffectiveMcpSettings,
  mode: 'private' | 'public'
): 'oauth' | 'public_anonymous' | 'bearer' {
  if (mode === 'public' && settings.allowAnonymousPublicReads && !settings.builtinOauthEnabled) {
    return 'public_anonymous';
  }
  if (settings.builtinOauthEnabled || (settings.oauthEnabled && settings.oauthIssuerUrl)) {
    return 'oauth';
  }
  if (mode === 'public' && settings.allowAnonymousPublicReads) {
    return 'public_anonymous';
  }
  return 'bearer';
}

function buildMcpSettingsSchema(options: McpServerPluginOptions): PluginSettingsSchema {
  return {
    title: 'AI Assistants (Remote MCP)',
    description:
      'Allow family members and researchers to connect Claude, ChatGPT, Grok, Meta Muse, or Gemini CLI to read historical archive records. Living people stay private.',
    sections: [
      {
        id: 'runtime_status',
        title: 'Connection Status',
        description: 'Read-only summary of the active AI assistant endpoint and scopes.',
        fields: [
          {
            key: 'mcp_endpoint_url',
            label: 'Archive Connection Address',
            type: 'readonly',
            defaultValue: '/mcp',
          },
          {
            key: 'protocol_version',
            label: 'Protocol Baseline',
            type: 'readonly',
            defaultValue: `${MCP_PROTOCOL_LATEST} (2025 stateless compat)`,
          },
          {
            key: 'effective_scopes',
            label: 'Active Access Scope',
            type: 'readonly',
            defaultValue: 'archive:read (read-only; admin actions permanently blocked)',
          },
        ],
      },
      {
        id: 'mcp_access',
        title: 'Assistant Access Controls',
        description:
          'Turn remote AI assistant access on or off. When disabled, /mcp returns 404 and the footer guide link is hidden.',
        fields: [
          {
            key: 'enabled',
            label: 'Enable AI Assistant Connection (/mcp)',
            type: 'boolean',
            defaultValue: Boolean(options.defaultEnabled),
            helpText:
              'Off by default. When turned on, a quiet "Use with an AI assistant" link appears in the footer.',
          },
          {
            key: 'builtin_oauth_enabled',
            label: 'Enable Built-In OAuth 2.1 Sign-In (Recommended)',
            type: 'boolean',
            defaultValue: options.defaultBuiltinOauthEnabled ?? true,
            helpText:
              'Lets family members connect Meta Muse, Claude, ChatGPT, and Grok with their normal archive sign-in instead of pasting klm_ tokens.',
          },
          {
            key: 'allow_anonymous_public_reads',
            label: 'Allow Anonymous Read-Only Access on Public Archives',
            type: 'boolean',
            defaultValue: Boolean(options.defaultAllowAnonymousPublicReads),
            helpText:
              'Only applies when archive mode is public. Built-In OAuth 2.1 Sign-In takes precedence for auth_mode advertisement when enabled; turn off Built-In OAuth if you want public anonymous reads advertised as the primary mode. Private archives always require OAuth sign-in or a scoped klm_ token.',
          },
          {
            key: 'allowed_origins',
            label: 'Allowed Browser Origins (Optional)',
            type: 'string',
            defaultValue: '',
            helpText:
              'Comma-separated HTTPS origins permitted to call /mcp from a browser (leave blank for same-origin and desktop/cloud AI clients).',
          },
          {
            key: 'max_requests_per_minute',
            label: 'Rate Limit (Requests per Minute)',
            type: 'number',
            defaultValue: options.defaultMaxRequestsPerMinute ?? 60,
            min: 10,
            max: 600,
            helpText: 'Protects archive quotas from runaway automated loops.',
          },
        ],
      },
      {
        id: 'oauth_resource_server',
        title: 'External OAuth 2.1 Provider Override (Optional)',
        description:
          'Optional external Authorization Server override (e.g. Cloudflare Access or Authentik) instead of Kinloom’s built-in OAuth 2.1 sign-in.',
        fields: [
          {
            key: 'oauth_enabled',
            label: 'Use External OAuth 2.1 Authorization Server',
            type: 'boolean',
            defaultValue: false,
            helpText:
              'Overrides /.well-known/oauth-protected-resource to point to an external IdP and disables Kinloom’s built-in /oauth/* endpoints. Kinloom does not validate external IdP JWTs directly—external tokens must be validated by an upstream gateway or paired with scoped klm_ tokens.',
          },
          {
            key: 'oauth_issuer_url',
            label: 'External Authorization Server Issuer URL',
            type: 'url',
            defaultValue: '',
            helpText: 'HTTPS URL of your external OAuth 2.1 / CIMD-capable Authorization Server.',
          },
          {
            key: 'oauth_audience',
            label: 'Canonical Resource Audience Override (Optional)',
            type: 'string',
            defaultValue: '',
            helpText: 'Defaults to this archive’s canonical https://<origin>/mcp URL.',
          },
        ],
      },
    ],
  };
}

async function decodeCompiledBundle(body: string | ReadableStream<Uint8Array>): Promise<ArchiveBundle> {
  if (typeof body === 'string') {
    return JSON.parse(body) as ArchiveBundle;
  }
  const text = await new Response(body).text();
  return JSON.parse(text) as ArchiveBundle;
}

function parseJsonRpcRequest(raw: unknown): JsonRpcRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj['jsonrpc'] !== '2.0' || typeof obj['method'] !== 'string' || !obj['method'].trim()) {
    return null;
  }
  const id =
    typeof obj['id'] === 'string' || typeof obj['id'] === 'number' || obj['id'] === null
      ? obj['id']
      : undefined;
  const params =
    typeof obj['params'] === 'object' && obj['params'] !== null && !Array.isArray(obj['params'])
      ? (obj['params'] as Readonly<Record<string, unknown>>)
      : undefined;
  return { jsonrpc: '2.0', id, method: obj['method'].trim(), params };
}

function oauthJsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      ...(extraHeaders ?? {}),
    },
  });
}

function withMcpCorsHeaders(response: Response, originHeader: string | null): Response {
  const normalizedOrigin = originHeader?.trim();
  if (!normalizedOrigin) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', normalizedOrigin);
  headers.set('Vary', 'Origin');
  headers.set('Access-Control-Expose-Headers', 'MCP-Protocol-Version');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const OAUTH_HTML_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      // Omit form-action so browser redirects after POST /oauth/authorize can reach external AI client callbacks.
      'Content-Security-Policy': OAUTH_HTML_CONTENT_SECURITY_POLICY,
    },
  });
}

const MCP_SERVER_DOCS = {
  id: 'docs-mcp-server',
  title: 'AI Assistants (Remote MCP Server)',
  summary:
    'Stateless MCP 2026-07-28 Streamable HTTP endpoint (/mcp) with built-in OAuth 2.1 + PKCE sign-in, living-person privacy redaction, scoped Bearer tokens, and sibling plugin tool aggregation.',
  sections: [
    {
      id: 'privacy-and-auth',
      heading: 'Privacy & Security Boundaries',
      markdown:
        'Disabled by default (404). Supports built-in OAuth 2.1 + PKCE (S256) backed by Kinloom sign-in as well as scoped klm_ tokens, rejects browser cookies on /mcp, enforces Origin checks against DNS rebinding, blocks archive:admin permanently, and serves only privacy-compiled archival bundles.',
    },
  ],
} as const;

export function createMcpServerPlugin(options: McpServerPluginOptions = {}): KinloomServerPlugin {
  const limiter = new McpSlidingWindowLimiter();
  const usedAuthCodes = new Map<string, number>();
  let cachedSettings: { expiresAt: number; value: EffectiveMcpSettings } | null = null;

  async function loadEffectiveSettings(
    store: KinloomServerPluginContext['ports']['pluginSettingsStore']
  ): Promise<EffectiveMcpSettings> {
    const now = Date.now();
    if (cachedSettings && cachedSettings.expiresAt > now) {
      return cachedSettings.value;
    }
    const stored = store ? await store.getSettings(MCP_SERVER_PLUGIN_ID) : null;
    const parsed = parseMcpSettings(stored?.values, options);
    cachedSettings = { expiresAt: now + 10_000, value: parsed };
    return parsed;
  }

  async function resolveSigningKey(ctx: KinloomServerPluginContext): Promise<string | null> {
    if (typeof ctx.derivePluginSigningKey === 'function') {
      return ctx.derivePluginSigningKey('kinloom-mcp-oauth-v1');
    }
    return null;
  }

  function isBuiltinOAuthActive(settings: EffectiveMcpSettings): boolean {
    return (
      settings.enabled && settings.builtinOauthEnabled && !(settings.oauthEnabled && settings.oauthIssuerUrl)
    );
  }

  async function handleOAuthOptions(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!isBuiltinOAuthActive(settings)) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      },
    });
  }

  async function handleMcpOptions(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const originHeader = ctx.request.headers.get('Origin');
    if (!isAllowedMcpOrigin(originHeader, ctx.url.origin, settings.allowedOrigins)) {
      return new Response(JSON.stringify({ error: 'Forbidden origin for MCP endpoint.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
      'Access-Control-Expose-Headers': 'MCP-Protocol-Version',
      'Access-Control-Max-Age': '600',
    };
    const normalizedOrigin = originHeader?.trim();
    if (normalizedOrigin) {
      headers['Access-Control-Allow-Origin'] = normalizedOrigin;
      headers['Vary'] = 'Origin';
    }
    return new Response(null, { status: 204, headers });
  }

  async function handleWellKnownProtectedResource(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!settings.enabled) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    const useExternal = settings.oauthEnabled && Boolean(settings.oauthIssuerUrl);
    if (!useExternal && !settings.builtinOauthEnabled) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    const resource = settings.oauthAudience || `${ctx.url.origin}/mcp`;
    const authServer = useExternal ? settings.oauthIssuerUrl : ctx.url.origin;
    return oauthJsonResponse(
      {
        resource,
        authorization_servers: [authServer],
        scopes_supported: ['archive:read'],
        bearer_methods_supported: ['header'],
      },
      200,
      { 'Cache-Control': 'public, max-age=300' }
    );
  }

  async function handleWellKnownAuthServer(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!isBuiltinOAuthActive(settings)) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    const origin = ctx.url.origin;
    return oauthJsonResponse(
      {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: ['archive:read'],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
      },
      200,
      { 'Cache-Control': 'public, max-age=300' }
    );
  }

  async function handleOAuthRegister(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!isBuiltinOAuthActive(settings)) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    const signingKey = await resolveSigningKey(ctx);
    if (!signingKey) {
      return oauthJsonResponse({ error: 'server_error' }, 500);
    }
    let body: Record<string, unknown>;
    try {
      const parsed = await ctx.request.json();
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return oauthJsonResponse({ error: 'invalid_client_metadata' }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return oauthJsonResponse({ error: 'invalid_client_metadata' }, 400);
    }

    const rawUris = Array.isArray(body['redirect_uris']) ? body['redirect_uris'] : [];
    const redirectUris = rawUris.filter(
      (u): u is string => typeof u === 'string' && isAllowedOAuthRedirectUri(u)
    );
    if (redirectUris.length === 0) {
      return oauthJsonResponse(
        {
          error: 'invalid_redirect_uri',
          error_description: 'At least one valid HTTPS redirect_uri is required.',
        },
        400
      );
    }
    const clientName =
      typeof body['client_name'] === 'string' && body['client_name'].trim()
        ? body['client_name'].trim()
        : 'AI Assistant';

    const registered = await createStatelessDcrClient({ clientName, redirectUris }, signingKey);
    return oauthJsonResponse(registered, 201);
  }

  async function handleOAuthAuthorizeGet(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!isBuiltinOAuthActive(settings)) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    const signingKey = await resolveSigningKey(ctx);
    if (!signingKey) {
      return oauthJsonResponse({ error: 'server_error' }, 500);
    }

    const q = ctx.url.searchParams;
    const responseType = q.get('response_type') ?? '';
    const clientId = q.get('client_id') ?? '';
    const redirectUri = q.get('redirect_uri') ?? '';
    const codeChallenge = q.get('code_challenge') ?? '';
    const codeChallengeMethod = q.get('code_challenge_method') ?? '';
    const state = q.get('state') ?? '';
    const resource = q.get('resource') ?? '';

    if (responseType !== 'code') {
      return oauthJsonResponse({ error: 'unsupported_response_type' }, 400);
    }
    if (!isAllowedOAuthRedirectUri(redirectUri)) {
      return oauthJsonResponse({ error: 'invalid_request', error_description: 'Invalid redirect_uri.' }, 400);
    }
    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      return oauthJsonResponse(
        { error: 'invalid_request', error_description: 'PKCE S256 code_challenge is required.' },
        400
      );
    }
    const canonicalResource = settings.oauthAudience || `${ctx.url.origin}/mcp`;
    if (resource && resource.replace(/\/+$/, '') !== canonicalResource.replace(/\/+$/, '')) {
      return oauthJsonResponse(
        { error: 'invalid_target', error_description: 'Requested resource does not match this archive.' },
        400
      );
    }

    const clientCheck = await resolveOAuthClientDisplay(clientId, redirectUri, signingKey);
    if (!clientCheck.valid) {
      return oauthJsonResponse(
        { error: 'invalid_client', error_description: clientCheck.error ?? 'Invalid client.' },
        400
      );
    }

    const redirectHost = new URL(redirectUri).host;
    const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
    if (ctx.principal.kind !== 'user') {
      const hasGoogleAuth = Boolean(ctx.ports.authProvider && ctx.ports.authProvider.configured !== false);
      return htmlResponse(
        renderOAuthSignInRequiredHtml({
          archiveTitle,
          clientName: clientCheck.displayName,
          authorizeReturnPath: `${ctx.url.pathname}${ctx.url.search}`,
          hasGoogleAuth,
          redirectHost,
        })
      );
    }

    const csrfToken = await signConsentCsrfToken(
      {
        sub: ctx.principal.email,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        state,
      },
      signingKey
    );

    return htmlResponse(
      renderOAuthConsentHtml({
        archiveTitle,
        clientName: clientCheck.displayName,
        userName: ctx.principal.display_name || ctx.principal.email,
        userEmail: ctx.principal.email,
        csrfToken,
        redirectHost,
      })
    );
  }

  async function handleOAuthAuthorizePost(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!isBuiltinOAuthActive(settings)) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    if (ctx.principal.kind !== 'user') {
      return oauthJsonResponse({ error: 'access_denied', error_description: 'Sign-in required.' }, 401);
    }
    const signingKey = await resolveSigningKey(ctx);
    if (!signingKey) {
      return oauthJsonResponse({ error: 'server_error' }, 500);
    }

    let form: FormData;
    try {
      form = await ctx.request.formData();
    } catch {
      return oauthJsonResponse(
        { error: 'invalid_request', error_description: 'Malformed authorization form body.' },
        400
      );
    }
    const csrfRaw = String(form.get('csrf_token') ?? '');
    const decision = String(form.get('decision') ?? '');
    const consent = await verifyConsentCsrfToken(csrfRaw, ctx.principal.email, signingKey);
    if (!consent) {
      return oauthJsonResponse(
        { error: 'invalid_request', error_description: 'Expired or invalid authorization session.' },
        400
      );
    }

    const redirectUrl = new URL(consent.redirect_uri);
    redirectUrl.searchParams.set('iss', ctx.url.origin);
    if (consent.state) {
      redirectUrl.searchParams.set('state', consent.state);
    }

    if (decision !== 'approve') {
      redirectUrl.searchParams.set('error', 'access_denied');
      return Response.redirect(redirectUrl.toString(), 302);
    }

    const canonicalResource = settings.oauthAudience || `${ctx.url.origin}/mcp`;
    const code = await issueAuthorizationCode(
      {
        iss: ctx.url.origin,
        sub: ctx.principal.email,
        name: ctx.principal.display_name || ctx.principal.email,
        client_id: consent.client_id,
        redirect_uri: consent.redirect_uri,
        code_challenge: consent.code_challenge,
        aud: canonicalResource,
      },
      signingKey
    );
    redirectUrl.searchParams.set('code', code);
    return Response.redirect(redirectUrl.toString(), 302);
  }

  async function handleOAuthToken(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!isBuiltinOAuthActive(settings)) {
      return oauthJsonResponse({ error: 'Not Found' }, 404);
    }
    const signingKey = await resolveSigningKey(ctx);
    if (!signingKey) {
      return oauthJsonResponse({ error: 'server_error' }, 500);
    }

    let grantType = '';
    let code = '';
    let redirectUri = '';
    let clientId = '';
    let codeVerifier = '';
    let resource = '';

    const contentType = ctx.request.headers.get('Content-Type')?.toLowerCase() ?? '';
    if (contentType.includes('application/json')) {
      try {
        const json = (await ctx.request.json()) as Record<string, unknown>;
        grantType = typeof json['grant_type'] === 'string' ? json['grant_type'] : '';
        code = typeof json['code'] === 'string' ? json['code'] : '';
        redirectUri = typeof json['redirect_uri'] === 'string' ? json['redirect_uri'] : '';
        clientId = typeof json['client_id'] === 'string' ? json['client_id'] : '';
        codeVerifier = typeof json['code_verifier'] === 'string' ? json['code_verifier'] : '';
        resource = typeof json['resource'] === 'string' ? json['resource'] : '';
      } catch {
        return oauthJsonResponse({ error: 'invalid_request' }, 400);
      }
    } else {
      const text = await ctx.request.text();
      const params = new URLSearchParams(text);
      grantType = params.get('grant_type') ?? '';
      code = params.get('code') ?? '';
      redirectUri = params.get('redirect_uri') ?? '';
      clientId = params.get('client_id') ?? '';
      codeVerifier = params.get('code_verifier') ?? '';
      resource = params.get('resource') ?? '';
    }

    if (grantType !== 'authorization_code') {
      return oauthJsonResponse({ error: 'unsupported_grant_type' }, 400);
    }
    if (!code || !codeVerifier || !clientId || !redirectUri) {
      return oauthJsonResponse({ error: 'invalid_request' }, 400);
    }

    const nowMs = Date.now();
    for (const [jti, expMs] of usedAuthCodes.entries()) {
      if (expMs <= nowMs) {
        usedAuthCodes.delete(jti);
      }
    }

    const verified = await verifyAuthorizationCode(code, signingKey);
    if (!verified || usedAuthCodes.has(verified.jti)) {
      return oauthJsonResponse({ error: 'invalid_grant' }, 400);
    }
    if (verified.iss !== ctx.url.origin) {
      return oauthJsonResponse({ error: 'invalid_grant' }, 400);
    }
    if (verified.client_id !== clientId || verified.redirect_uri !== redirectUri) {
      return oauthJsonResponse({ error: 'invalid_grant' }, 400);
    }
    const canonicalResource = settings.oauthAudience || `${ctx.url.origin}/mcp`;
    if (resource && resource.replace(/\/+$/, '') !== canonicalResource.replace(/\/+$/, '')) {
      return oauthJsonResponse({ error: 'invalid_target' }, 400);
    }

    const expectedChallenge = await computePkceS256Challenge(codeVerifier);
    if (expectedChallenge !== verified.code_challenge) {
      return oauthJsonResponse(
        { error: 'invalid_grant', error_description: 'PKCE verification failed.' },
        400
      );
    }

    usedAuthCodes.set(verified.jti, verified.exp * 1000);
    while (usedAuthCodes.size > 1024) {
      const oldestKey = usedAuthCodes.keys().next().value;
      if (oldestKey === undefined) break;
      usedAuthCodes.delete(oldestKey);
    }

    const issued = await issueOAuthAccessToken(
      {
        iss: ctx.url.origin,
        sub: verified.sub,
        name: verified.name,
        aud: canonicalResource,
      },
      signingKey
    );

    return oauthJsonResponse({
      access_token: issued.accessToken,
      token_type: 'Bearer',
      expires_in: issued.expiresIn,
      scope: 'archive:read',
    });
  }

  async function handleMcpMethodNotAllowed(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    return new Response(JSON.stringify({ error: 'Method Not Allowed. Use POST /mcp.' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Allow: 'POST',
      },
    });
  }

  async function handleMcpPost(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    // 1. DNS Rebinding / Origin validation
    const originHeader = ctx.request.headers.get('Origin');
    if (!isAllowedMcpOrigin(originHeader, ctx.url.origin, settings.allowedOrigins)) {
      return new Response(JSON.stringify({ error: 'Forbidden origin for MCP endpoint.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    const respond = (res: Response): Response => withMcpCorsHeaders(res, originHeader);

    // 2. Reject browser cookie sessions — /mcp requires Bearer token (OAuth 2.1 or klm_ agent token)
    const authHeader = ctx.request.headers.get('Authorization')?.trim() ?? '';
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader);
    const bearerToken = bearerMatch?.[1] ?? null;
    const hasBearer = bearerToken !== null;
    const resourceMetadataUrl = `${ctx.url.origin}/.well-known/oauth-protected-resource`;
    const oauthAdvertised =
      settings.builtinOauthEnabled || (settings.oauthEnabled && Boolean(settings.oauthIssuerUrl));
    const wwwAuthenticate = oauthAdvertised
      ? `Bearer resource_metadata="${resourceMetadataUrl}", scope="archive:read"`
      : 'Bearer realm="kinloom-mcp"';

    if ((ctx.principal.kind === 'user' || ctx.principal.kind === 'invite_viewer') && !hasBearer) {
      return respond(
        new Response(
          JSON.stringify({
            error: 'Browser session cookies are not accepted on /mcp. Use Bearer authentication.',
          }),
          {
            status: 401,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'WWW-Authenticate': wwwAuthenticate,
            },
          }
        )
      );
    }

    const mode = ctx.mode ?? 'private';
    let actorKey = 'anonymous';
    let authenticated = false;

    // 2a. Check built-in OAuth 2.1 access token (`klm_oauth_...`)
    if (bearerToken?.startsWith(OAUTH_ACCESS_TOKEN_PREFIX) && isBuiltinOAuthActive(settings)) {
      const signingKey = await resolveSigningKey(ctx);
      const canonicalResource = settings.oauthAudience || `${ctx.url.origin}/mcp`;
      if (signingKey) {
        const oauthPayload = await verifyOAuthAccessToken(
          bearerToken,
          ctx.url.origin,
          canonicalResource,
          signingKey
        );
        if (oauthPayload) {
          const liveUser = await ctx.ports.repository.getUser(oauthPayload.sub);
          if (liveUser) {
            actorKey = `oauth:${oauthPayload.sub}`;
            authenticated = true;
          }
        }
      }
    }

    // 2b. Check Kinloom Scoped Agent Bearer Token (`klm_...`)
    if (!authenticated && ctx.principal.kind === 'agent') {
      actorKey = `agent:${ctx.principal.token_id}`;
      authenticated = true;
    }

    // 2c. Check optional public anonymous read-only opt-in
    if (!authenticated && mode === 'public' && settings.allowAnonymousPublicReads && !hasBearer) {
      actorKey = 'public:anonymous';
      authenticated = true;
    }

    if (!authenticated) {
      const errorMessage =
        settings.oauthEnabled && !isBuiltinOAuthActive(settings) && hasBearer
          ? 'Built-in OAuth is disabled while External OAuth is active. Validate external tokens at an upstream gateway or present a scoped klm_ agent token.'
          : 'Valid Bearer authentication required for /mcp.';
      return respond(
        new Response(JSON.stringify({ error: errorMessage }), {
          status: 401,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'WWW-Authenticate': wwwAuthenticate,
          },
        })
      );
    }

    // 3. Protocol version negotiation
    const protocolVersion = negotiateMcpProtocolVersion(ctx.request.headers.get('MCP-Protocol-Version'));
    if (!protocolVersion) {
      return respond(jsonRpcError(null, -32600, 'Unsupported MCP-Protocol-Version header.', 400));
    }

    // 4. Parse JSON-RPC body
    let rawBody: unknown;
    try {
      rawBody = await ctx.request.json();
    } catch {
      return respond(jsonRpcError(null, -32700, 'Invalid JSON body.', 400, protocolVersion));
    }
    const rpc = parseJsonRpcRequest(rawBody);
    if (!rpc) {
      return respond(jsonRpcError(null, -32600, 'Invalid JSON-RPC 2.0 request.', 400, protocolVersion));
    }

    // 5. Header/body consistency check (Mcp-Method / Mcp-Name)
    const headerMismatch = validateMcpRoutingHeaders(ctx.request, rpc);
    if (headerMismatch) {
      return respond(jsonRpcError(rpc.id, -32600, headerMismatch, 400, protocolVersion));
    }

    // 6. Rate limiting
    const rate = limiter.check(`${actorKey}:${rpc.method}`, Date.now(), settings.maxRequestsPerMinute);
    if (!rate.allowed) {
      return respond(
        jsonRpcError(rpc.id, -32000, 'Rate limit exceeded for MCP endpoint.', 429, protocolVersion, {
          'Retry-After': String(rate.retryAfterSeconds),
        })
      );
    }

    const siblingPlugins = (ctx.ports.plugins ?? []).filter((p) => p.id !== MCP_SERVER_PLUGIN_ID);

    // 7. Stateless JSON-RPC 2.0 method dispatch
    switch (rpc.method) {
      case 'initialize':
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
                prompts: { listChanged: false },
              },
              serverInfo: {
                name: ctx.siteConfig.site.title || 'Kinloom Family Archive',
                version: KINLOOM_SERVER_VERSION,
              },
            },
            protocolVersion
          )
        );

      case 'notifications/initialized':
        return respond(
          new Response(null, {
            status: 202,
            headers: { 'MCP-Protocol-Version': protocolVersion },
          })
        );

      case 'ping':
        return respond(jsonRpcSuccess(rpc.id, {}, protocolVersion));

      case 'server/discover':
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              protocolVersion,
              serverInfo: {
                name: ctx.siteConfig.site.title || 'Kinloom Family Archive',
                version: KINLOOM_SERVER_VERSION,
              },
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
                prompts: { listChanged: false },
              },
            },
            protocolVersion
          )
        );

      case 'tools/list':
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              tools: listMcpTools(siblingPlugins),
              _meta: { ttlMs: 300_000, cacheScope: 'server' },
            },
            protocolVersion
          )
        );

      case 'resources/list':
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              resources: listMcpResources(siblingPlugins),
              _meta: { ttlMs: 300_000, cacheScope: 'server' },
            },
            protocolVersion
          )
        );

      case 'prompts/list':
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              prompts: listMcpPrompts(siblingPlugins),
              _meta: { ttlMs: 300_000, cacheScope: 'server' },
            },
            protocolVersion
          )
        );

      case 'prompts/get': {
        const promptName = typeof rpc.params?.['name'] === 'string' ? rpc.params['name'] : '';
        const rawArgs =
          typeof rpc.params?.['arguments'] === 'object' && rpc.params['arguments'] !== null
            ? (rpc.params['arguments'] as Record<string, unknown>)
            : {};
        const stringArgs: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawArgs)) {
          if (typeof v === 'string') stringArgs[k] = v;
        }
        const prompt = getMcpPrompt(promptName, stringArgs, siblingPlugins);
        if (!prompt.found || !prompt.text) {
          return respond(
            jsonRpcError(rpc.id, -32602, `Unknown prompt '${promptName}'.`, 200, protocolVersion)
          );
        }
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              messages: [
                {
                  role: 'user',
                  content: { type: 'text', text: prompt.text },
                },
              ],
            },
            protocolVersion
          )
        );
      }

      case 'tools/call':
      case 'resources/read': {
        const bundleService = new BundleReadService({
          repository: ctx.ports.repository,
          bundleCache: ctx.ports.bundleCache,
          clock: ctx.ports.clock,
          siteConfig: ctx.siteConfig,
          mode,
        });
        const bundleRes = await bundleService.getBundle({ ifNoneMatch: null });
        if (bundleRes.status !== 'hit') {
          return respond(
            jsonRpcError(rpc.id, -32603, 'Compiled archive bundle unavailable.', 500, protocolVersion)
          );
        }
        // Bundle is raw in private mode and pre-filtered in public mode; mcpCatalog treats
        // execCtx.bundle as read-only and enforces living-person redaction with cloneInputs: true.
        let bundle: ArchiveBundle;
        if (bundleRes.object.parsedBundle !== undefined) {
          bundle = bundleRes.object.parsedBundle;
          if (typeof bundleRes.object.body !== 'string') {
            await bundleRes.object.body.cancel().catch(() => undefined);
          }
        } else {
          bundle = await decodeCompiledBundle(bundleRes.object.body);
        }
        const clockYear = new Date(ctx.ports.clock.nowIso()).getUTCFullYear();
        const referenceYear =
          ctx.siteConfig.privacy.referenceYear ??
          (Number.isFinite(clockYear) ? clockYear : new Date().getUTCFullYear());
        const execCtx = {
          bundle,
          siteConfig: ctx.siteConfig,
          mode,
          origin: ctx.url.origin,
          scope: 'archive:read' as const,
          referenceYear,
          siblingPlugins,
          listRevisions: async (params: {
            readonly entityId?: string | undefined;
            readonly limit: number;
          }) => {
            const revRes = await bundleService.listRevisions({
              ...(params.entityId ? { entity_id: params.entityId } : {}),
              limit: params.limit,
            });
            return revRes.items;
          },
        };

        if (rpc.method === 'resources/read') {
          const uri = typeof rpc.params?.['uri'] === 'string' ? rpc.params['uri'] : '';
          const res = await readMcpResource(uri, execCtx);
          if (!res.found || res.text === undefined) {
            return respond(
              jsonRpcError(rpc.id, -32602, `Resource '${uri}' not found.`, 200, protocolVersion)
            );
          }
          return respond(
            jsonRpcSuccess(
              rpc.id,
              {
                contents: [{ uri, mimeType: res.mimeType ?? 'application/json', text: res.text }],
                _meta: { ttlMs: 60_000, cacheScope: 'user' },
              },
              protocolVersion
            )
          );
        }

        const toolName = typeof rpc.params?.['name'] === 'string' ? rpc.params['name'] : '';
        const toolArgs = rpc.params?.['arguments'] ?? {};
        const result = await executeMcpTool(toolName, toolArgs, execCtx);
        if (!result.found) {
          return respond(jsonRpcError(rpc.id, -32601, `Unknown tool '${toolName}'.`, 200, protocolVersion));
        }
        const capped = capMcpToolPayload(result.payload);
        return respond(
          jsonRpcSuccess(
            rpc.id,
            {
              content: [{ type: 'text', text: capped.text }],
              ...(result.isError ? { isError: true } : {}),
            },
            protocolVersion
          )
        );
      }

      default:
        return respond(
          jsonRpcError(rpc.id, -32601, `Method '${rpc.method}' not found.`, 200, protocolVersion)
        );
    }
  }

  return {
    id: MCP_SERVER_PLUGIN_ID,
    name: 'AI Assistants (Remote MCP)',
    version: KINLOOM_SERVER_VERSION,
    documentation: MCP_SERVER_DOCS,
    settingsSchema: buildMcpSettingsSchema(options),
    async getStatus(ctx?: KinloomServerPluginStatusContext) {
      const settings = await loadEffectiveSettings(ctx?.ports.pluginSettingsStore);
      if (!settings.enabled) {
        return {
          status: 'disabled',
          detail: 'Remote AI assistant endpoint (/mcp) is disabled in settings.',
        };
      }
      if (settings.oauthEnabled && !settings.oauthIssuerUrl && !settings.builtinOauthEnabled) {
        return {
          status: 'active',
          detail: `Serving stateless MCP ${MCP_PROTOCOL_LATEST} on /mcp (external OAuth enabled without issuer URL; falling back to scoped klm_ tokens).`,
        };
      }
      if (settings.oauthEnabled && settings.oauthIssuerUrl) {
        return {
          status: 'active',
          detail: `Serving stateless MCP ${MCP_PROTOCOL_LATEST} on /mcp (external OAuth metadata advertised for ${settings.oauthIssuerUrl}; requires upstream validation or scoped klm_ tokens).`,
        };
      }
      return {
        status: 'active',
        detail: `Serving stateless MCP ${MCP_PROTOCOL_LATEST} on /mcp (read-only).`,
      };
    },
    async getReadonlySettings(ctx: KinloomServerPluginReadonlySettingsContext) {
      const settings = parseMcpSettings(ctx.values, options);
      const endpoint = settings.oauthAudience || '/mcp';
      const authMode = resolveEffectiveAuthMode(settings, ctx.mode);
      return {
        mcp_endpoint_url: endpoint,
        protocol_version: `${MCP_PROTOCOL_LATEST} (2025 stateless compat)`,
        effective_scopes: settings.enabled
          ? 'archive:read (read-only; admin actions permanently blocked)'
          : 'disabled',
        auth_mode: authMode,
      };
    },
    onSettingsUpdated(event) {
      cachedSettings = {
        expiresAt: Date.now() + 10_000,
        value: parseMcpSettings(event.values, options),
      };
    },
    routes: [
      {
        method: 'POST',
        pathPrefix: '/mcp',
        minRole: 'public',
        handle: handleMcpPost,
      },
      {
        method: 'OPTIONS',
        pathPrefix: '/mcp',
        minRole: 'public',
        handle: handleMcpOptions,
      },
      {
        method: 'GET',
        pathPrefix: '/mcp',
        minRole: 'public',
        handle: handleMcpMethodNotAllowed,
      },
      {
        method: 'DELETE',
        pathPrefix: '/mcp',
        minRole: 'public',
        handle: handleMcpMethodNotAllowed,
      },
      {
        method: 'GET',
        pathPrefix: '/.well-known/oauth-protected-resource',
        minRole: 'public',
        handle: handleWellKnownProtectedResource,
      },
      {
        method: 'GET',
        pathPrefix: '/.well-known/oauth-authorization-server',
        minRole: 'public',
        handle: handleWellKnownAuthServer,
      },
      {
        method: 'POST',
        pathPrefix: '/oauth/register',
        minRole: 'public',
        handle: handleOAuthRegister,
      },
      {
        method: 'OPTIONS',
        pathPrefix: '/oauth/register',
        minRole: 'public',
        handle: handleOAuthOptions,
      },
      {
        method: 'GET',
        pathPrefix: '/oauth/authorize',
        minRole: 'public',
        handle: handleOAuthAuthorizeGet,
      },
      {
        method: 'POST',
        pathPrefix: '/oauth/authorize',
        minRole: 'public',
        handle: handleOAuthAuthorizePost,
      },
      {
        method: 'POST',
        pathPrefix: '/oauth/token',
        minRole: 'public',
        handle: handleOAuthToken,
      },
      {
        method: 'OPTIONS',
        pathPrefix: '/oauth/token',
        minRole: 'public',
        handle: handleOAuthOptions,
      },
    ],
  };
}

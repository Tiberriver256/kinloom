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
  /** Default per-token/per-method request ceiling per minute. */
  readonly defaultMaxRequestsPerMinute?: number | undefined;
}

interface EffectiveMcpSettings {
  readonly enabled: boolean;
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
    allowAnonymousPublicReads,
    allowedOrigins,
    maxRequestsPerMinute,
    oauthEnabled,
    oauthIssuerUrl,
    oauthAudience,
  };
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
            key: 'allow_anonymous_public_reads',
            label: 'Allow Anonymous Read-Only Access on Public Archives',
            type: 'boolean',
            defaultValue: Boolean(options.defaultAllowAnonymousPublicReads),
            helpText:
              'Only applies when archive mode is public. Private archives always require a scoped Agent Token or OAuth 2.1 sign-in.',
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
        title: 'OAuth 2.1 Sign-In (ChatGPT, Claude, Grok & Meta Muse)',
        description:
          'Optional OAuth 2.1 Resource Server metadata (RFC 9728) for one-tap sign-in from consumer AI apps.',
        fields: [
          {
            key: 'oauth_enabled',
            label: 'Publish OAuth 2.1 Protected Resource Metadata',
            type: 'boolean',
            defaultValue: false,
            helpText:
              'Enables /.well-known/oauth-protected-resource so OAuth-capable clients discover your Authorization Server automatically.',
          },
          {
            key: 'oauth_issuer_url',
            label: 'Authorization Server Issuer URL',
            type: 'url',
            defaultValue: '',
            helpText: 'HTTPS URL of your OAuth 2.1 / CIMD-capable Authorization Server.',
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

const MCP_SERVER_DOCS = {
  id: 'docs-mcp-server',
  title: 'AI Assistants (Remote MCP Server)',
  summary:
    'Stateless MCP 2026-07-28 Streamable HTTP endpoint (/mcp) with living-person privacy redaction, scoped Bearer authentication, and sibling plugin tool aggregation.',
  sections: [
    {
      id: 'privacy-and-auth',
      heading: 'Privacy & Security Boundaries',
      markdown:
        'Disabled by default (404). Rejects browser cookies, enforces Origin checks against DNS rebinding, blocks archive:admin permanently, and serves only privacy-compiled archival bundles.',
    },
  ],
} as const;

export function createMcpServerPlugin(options: McpServerPluginOptions = {}): KinloomServerPlugin {
  const limiter = new McpSlidingWindowLimiter();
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

  async function handleWellKnown(ctx: KinloomServerPluginContext): Promise<Response> {
    const settings = await loadEffectiveSettings(ctx.ports.pluginSettingsStore);
    if (!settings.enabled || !settings.oauthEnabled || !settings.oauthIssuerUrl) {
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const resource = settings.oauthAudience || `${ctx.url.origin}/mcp`;
    return new Response(
      JSON.stringify({
        resource,
        authorization_servers: [settings.oauthIssuerUrl],
        scopes_supported: ['archive:read'],
        bearer_methods_supported: ['header'],
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
        },
      }
    );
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
    if (!isAllowedMcpOrigin(ctx.request.headers.get('Origin'), ctx.url.origin, settings.allowedOrigins)) {
      return new Response(JSON.stringify({ error: 'Forbidden origin for MCP endpoint.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    // 2. Reject browser cookie sessions — /mcp requires Bearer token (or explicit public anonymous opt-in)
    const authHeader = ctx.request.headers.get('Authorization')?.trim() ?? '';
    const hasBearer = /^Bearer\s+\S+/i.test(authHeader);
    const resourceMetadataUrl = `${ctx.url.origin}/.well-known/oauth-protected-resource`;
    const wwwAuthenticate = settings.oauthEnabled
      ? `Bearer resource_metadata="${resourceMetadataUrl}"`
      : 'Bearer realm="kinloom-mcp"';

    if ((ctx.principal.kind === 'user' || ctx.principal.kind === 'invite_viewer') && !hasBearer) {
      return new Response(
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
      );
    }

    const mode = ctx.mode ?? 'private';
    let actorKey = 'anonymous';
    if (ctx.principal.kind === 'agent') {
      actorKey = `agent:${ctx.principal.token_id}`;
    } else if (mode === 'public' && settings.allowAnonymousPublicReads && !hasBearer) {
      actorKey = 'public:anonymous';
    } else {
      return new Response(JSON.stringify({ error: 'Valid scoped Bearer token required for /mcp.' }), {
        status: 401,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'WWW-Authenticate': wwwAuthenticate,
        },
      });
    }

    // 3. Protocol version negotiation
    const protocolVersion = negotiateMcpProtocolVersion(ctx.request.headers.get('MCP-Protocol-Version'));
    if (!protocolVersion) {
      return jsonRpcError(null, -32600, 'Unsupported MCP-Protocol-Version header.', 400);
    }

    // 4. Parse JSON-RPC body
    let rawBody: unknown;
    try {
      rawBody = await ctx.request.json();
    } catch {
      return jsonRpcError(null, -32700, 'Invalid JSON body.', 400, protocolVersion);
    }
    const rpc = parseJsonRpcRequest(rawBody);
    if (!rpc) {
      return jsonRpcError(null, -32600, 'Invalid JSON-RPC 2.0 request.', 400, protocolVersion);
    }

    // 5. Header/body consistency check (Mcp-Method / Mcp-Name)
    const headerMismatch = validateMcpRoutingHeaders(ctx.request, rpc);
    if (headerMismatch) {
      return jsonRpcError(rpc.id, -32600, headerMismatch, 400, protocolVersion);
    }

    // 6. Rate limiting
    const rate = limiter.check(`${actorKey}:${rpc.method}`, Date.now(), settings.maxRequestsPerMinute);
    if (!rate.allowed) {
      return jsonRpcError(rpc.id, -32000, 'Rate limit exceeded for MCP endpoint.', 429, protocolVersion, {
        'Retry-After': String(rate.retryAfterSeconds),
      });
    }

    const siblingPlugins = (ctx.ports.plugins ?? []).filter((p) => p.id !== MCP_SERVER_PLUGIN_ID);

    // 7. Stateless JSON-RPC 2.0 method dispatch
    switch (rpc.method) {
      case 'initialize':
        return jsonRpcSuccess(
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
        );

      case 'notifications/initialized':
        return new Response(null, {
          status: 202,
          headers: { 'MCP-Protocol-Version': protocolVersion },
        });

      case 'ping':
        return jsonRpcSuccess(rpc.id, {}, protocolVersion);

      case 'server/discover':
        return jsonRpcSuccess(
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
        );

      case 'tools/list':
        return jsonRpcSuccess(
          rpc.id,
          {
            tools: listMcpTools(siblingPlugins),
            _meta: { ttlMs: 300_000, cacheScope: 'server' },
          },
          protocolVersion
        );

      case 'resources/list':
        return jsonRpcSuccess(
          rpc.id,
          {
            resources: listMcpResources(siblingPlugins),
            _meta: { ttlMs: 300_000, cacheScope: 'server' },
          },
          protocolVersion
        );

      case 'prompts/list':
        return jsonRpcSuccess(
          rpc.id,
          {
            prompts: listMcpPrompts(siblingPlugins),
            _meta: { ttlMs: 300_000, cacheScope: 'server' },
          },
          protocolVersion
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
          return jsonRpcError(rpc.id, -32602, `Unknown prompt '${promptName}'.`, 200, protocolVersion);
        }
        return jsonRpcSuccess(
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
        );
      }

      case 'tools/call':
      case 'resources/read': {
        const bundleService = new BundleReadService({
          repository: ctx.ports.repository,
          bundleCache: ctx.ports.bundleCache,
          clock: ctx.ports.clock,
          siteConfig: ctx.siteConfig,
        });
        const bundleRes = await bundleService.getBundle({ ifNoneMatch: null });
        if (bundleRes.status !== 'hit') {
          return jsonRpcError(rpc.id, -32603, 'Compiled archive bundle unavailable.', 500, protocolVersion);
        }
        const bundle = await decodeCompiledBundle(bundleRes.object.body);
        const execCtx = {
          bundle,
          siteConfig: ctx.siteConfig,
          mode,
          origin: ctx.url.origin,
          scope: 'archive:read' as const,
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
            return jsonRpcError(rpc.id, -32602, `Resource '${uri}' not found.`, 200, protocolVersion);
          }
          return jsonRpcSuccess(
            rpc.id,
            {
              contents: [{ uri, mimeType: res.mimeType ?? 'application/json', text: res.text }],
              _meta: { ttlMs: 60_000, cacheScope: 'user' },
            },
            protocolVersion
          );
        }

        const toolName = typeof rpc.params?.['name'] === 'string' ? rpc.params['name'] : '';
        const toolArgs = rpc.params?.['arguments'] ?? {};
        const result = await executeMcpTool(toolName, toolArgs, execCtx);
        if (!result.found) {
          return jsonRpcError(rpc.id, -32601, `Unknown tool '${toolName}'.`, 200, protocolVersion);
        }
        const capped = capMcpToolPayload(result.payload);
        return jsonRpcSuccess(
          rpc.id,
          {
            content: [{ type: 'text', text: capped.text }],
            ...(result.isError ? { isError: true } : {}),
          },
          protocolVersion
        );
      }

      default:
        return jsonRpcError(rpc.id, -32601, `Method '${rpc.method}' not found.`, 200, protocolVersion);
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
      return {
        status: 'active',
        detail: `Serving stateless MCP ${MCP_PROTOCOL_LATEST} on /mcp (read-only).`,
      };
    },
    async getReadonlySettings(ctx: KinloomServerPluginReadonlySettingsContext) {
      const settings = parseMcpSettings(ctx.values, options);
      const endpoint = settings.oauthAudience || '/mcp';
      const authMode =
        settings.oauthEnabled && settings.oauthIssuerUrl
          ? 'oauth'
          : ctx.mode === 'public' && settings.allowAnonymousPublicReads
            ? 'public_anonymous'
            : 'bearer';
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
        handle: handleWellKnown,
      },
    ],
  };
}

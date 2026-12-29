import {
  isPrivateOrReservedIpv4Octets,
  isPrivateOrReservedIpv6,
  type KinloomServerPluginReadonlySettingsContext,
  type KinloomServerPluginStatusContext,
  type PluginSettingScalarValue,
  type PluginSettingsSchema,
  parseIpv4Octets,
} from '@kinloom/core';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { isCloudflareBrowserQuickActionBinding } from './pdfEngine.js';
import type {
  BookPublishingRuntimeConfig,
  BookPublishingRuntimeContext,
  BookPublishingSecrets,
} from './runtimeContext.js';
import {
  BOOK_PUBLISHING_PLUGIN_ID,
  BookBindingStyleSchema,
  BookPaperStockSchema,
  BookPublisherEnvironmentSchema,
  BookPublisherProviderIdSchema,
  BookShippingLevelSchema,
  BookTrimPresetIdSchema,
} from './types.js';

const CONTAINER_ENDPOINT_URL_MAX_LENGTH = 256;

function stripTrailingChar(value: string, char: string): string {
  const targetCode = char.charCodeAt(0);
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === targetCode) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function validateContainerEndpointUrlSetting(value: PluginSettingScalarValue): string | null {
  if (value === null || typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > CONTAINER_ENDPOINT_URL_MAX_LENGTH) {
    return `Cloudflare Container Endpoint URL must be at most ${CONTAINER_ENDPOINT_URL_MAX_LENGTH} characters.`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Cloudflare Container Endpoint URL must be a valid absolute HTTPS URL.';
  }
  if (parsed.protocol !== 'https:') {
    return 'Cloudflare Container Endpoint URL must use the https:// protocol.';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'Cloudflare Container Endpoint URL must not include embedded credentials.';
  }
  if (parsed.search !== '' || parsed.hash !== '' || trimmed.includes('?') || trimmed.includes('#')) {
    return 'Cloudflare Container Endpoint URL must not include a query string or fragment.';
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const isBracketedIpv6 = rawHostname.startsWith('[') && rawHostname.endsWith(']');
  const bareHost = isBracketedIpv6 ? rawHostname.slice(1, -1) : stripTrailingChar(rawHostname, '.');
  if (!bareHost) {
    return 'Cloudflare Container Endpoint URL must include a valid public hostname.';
  }
  if (isBracketedIpv6 || bareHost.includes(':')) {
    return isPrivateOrReservedIpv6(bareHost)
      ? `Cloudflare Container Endpoint URL must not target a private, loopback, or reserved IPv6 address ('${bareHost}').`
      : null;
  }
  const ipv4Octets = parseIpv4Octets(bareHost);
  if (ipv4Octets) {
    return isPrivateOrReservedIpv4Octets(ipv4Octets)
      ? `Cloudflare Container Endpoint URL must not target a private, loopback, link-local, or reserved IPv4 address ('${bareHost}').`
      : null;
  }
  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.local') ||
    !bareHost.includes('.')
  ) {
    return `Cloudflare Container Endpoint URL must target a public multi-label hostname (rejected '${bareHost}').`;
  }
  return null;
}

export function buildBookPublishingSettingsSchema(
  initial: BookPublishingRuntimeConfig
): PluginSettingsSchema {
  return {
    title: 'Archival Book Publishing & POD',
    description:
      'Generate print-ready landscape hardcover interior and cover PDFs and submit print-on-demand jobs through Lulu Print API or the offline mock sandbox.',
    sections: [
      {
        id: 'runtime_status',
        title: 'Publishing Runtime Status',
        description: 'Read-only status of the active publisher adapter, PDF renderer, and stored secrets.',
        fields: [
          {
            key: 'active_publisher',
            label: 'Active Publisher Adapter',
            type: 'readonly',
            defaultValue: initial.publisherProvider === 'lulu' ? `lulu-${initial.environment}` : 'mock',
          },
          {
            key: 'pdf_renderer',
            label: 'Active PDF Renderer',
            type: 'readonly',
            defaultValue: 'unconfigured',
          },
          {
            key: 'configured_credentials',
            label: 'Configured Publisher Secrets',
            type: 'readonly',
            defaultValue: 'none stored',
          },
        ],
      },
      {
        id: 'publisher_config',
        title: 'Publisher & Prepress Defaults',
        description: 'Select the print-on-demand provider, sandbox/production mode, and default trim specs.',
        fields: [
          {
            key: 'publisher_provider',
            label: 'Publisher Provider',
            type: 'select',
            required: true,
            defaultValue: initial.publisherProvider,
            options: [
              { value: 'mock', label: 'Offline Mock Sandbox (Dry-Run)' },
              { value: 'lulu', label: 'Lulu Print API' },
            ],
          },
          {
            key: 'environment',
            label: 'Publisher Environment',
            type: 'select',
            required: true,
            defaultValue: initial.environment,
            options: [
              { value: 'sandbox', label: 'Sandbox (api.sandbox.lulu.com)' },
              { value: 'production', label: 'Production (api.lulu.com — Live Paid Orders)' },
            ],
          },
          {
            key: 'default_trim_preset',
            label: 'Default Trim Size',
            type: 'select',
            required: true,
            defaultValue: initial.defaultTrimPreset,
            options: [
              { value: 'us-letter-landscape', label: 'U.S. Letter Landscape (11 × 8.5\u00A0in.)' },
              { value: 'quarto-8.5x11', label: 'Heirloom Quarto (8.5 × 11\u00A0in.)' },
              { value: 'trade-6x9', label: 'U.S. Trade (6 × 9\u00A0in.)' },
              { value: 'a4-landscape', label: 'A4 Landscape (11.69 × 8.27\u00A0in.)' },
              { value: 'photo-10x8-landscape', label: 'Photo Landscape (10 × 8\u00A0in.)' },
              { value: 'small-9x7-landscape', label: 'Small Landscape (9 × 7\u00A0in.)' },
            ],
          },
          {
            key: 'default_binding',
            label: 'Default Hardcover Binding',
            type: 'select',
            required: true,
            defaultValue: initial.defaultBinding,
            options: [
              { value: 'hardcover-casewrap-glossy', label: 'Casewrap Glossy Hardcover' },
              { value: 'hardcover-casewrap-matte', label: 'Casewrap Matte Hardcover' },
            ],
          },
          {
            key: 'default_paper_stock',
            label: 'Default Interior Paper Stock',
            type: 'select',
            required: true,
            defaultValue: initial.defaultPaperStock,
            options: [
              { value: '80lb-coated-white-color', label: '80# Coated White Color (444 PPI)' },
              { value: '60lb-uncoated-white-color', label: '60# Uncoated White Color (380 PPI)' },
            ],
          },
          {
            key: 'default_shipping_level',
            label: 'Default Shipping Speed',
            type: 'select',
            required: true,
            defaultValue: initial.defaultShippingLevel,
            options: [
              { value: 'mail', label: 'Mail' },
              { value: 'ground', label: 'Ground' },
              { value: 'expedited', label: 'Expedited' },
              { value: 'express', label: 'Express' },
            ],
          },
          {
            key: 'contact_email',
            label: 'Publisher Contact Email',
            type: 'string',
            defaultValue: initial.contactEmail,
            placeholder: 'steward@archive.example',
            maxLength: 160,
            helpText: 'Email address receiving order validation and shipping notices from the publisher.',
            validate: (val) => {
              if (val === null || val === '') {
                return null;
              }
              if (typeof val !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim())) {
                return 'Publisher Contact Email must be a valid email address.';
              }
              return null;
            },
          },
          {
            key: 'include_heirloom_recipes',
            label: 'Include Family Kitchen Recipe Chapter (EPUB)',
            type: 'boolean',
            defaultValue: initial.includeHeirloomRecipes,
            helpText:
              'When enabled and Family Recipe Sharing is active, appends a privacy-checked "Family Kitchen" heirloom recipe chapter to compiled EPUB Family Books.',
          },
        ],
      },
      {
        id: 'publisher_credentials',
        title: 'Publisher Credentials (Write-Only)',
        description:
          'Credentials are stored isolated from non-secret settings, masked in Admin UI, and never returned in plain text.',
        fields: [
          {
            key: 'lulu_client_id',
            label: 'Lulu API Client ID',
            type: 'string',
            secret: true,
            placeholder: 'Enter Lulu API Client Key / ID',
            minLength: 4,
            maxLength: 512,
            helpText: 'Write-only OAuth2 client ID from developers.lulu.com.',
          },
          {
            key: 'lulu_client_secret',
            label: 'Lulu API Client Secret',
            type: 'string',
            secret: true,
            placeholder: 'Enter Lulu API Client Secret',
            minLength: 8,
            maxLength: 512,
            helpText: 'Write-only OAuth2 client secret from developers.lulu.com.',
          },
          {
            key: 'lulu_webhook_secret',
            label: 'Lulu Webhook Signing Secret',
            type: 'string',
            secret: true,
            placeholder: 'Enter Lulu Webhook HMAC Secret',
            minLength: 8,
            maxLength: 512,
            helpText: 'Write-only HMAC-SHA256 secret used to verify Lulu-HMAC-SHA256 webhook signatures.',
          },
          {
            key: 'cloudflare_account_id',
            label: 'Cloudflare Account ID (Browser Rendering)',
            type: 'string',
            defaultValue: initial.cloudflareAccountId,
            placeholder: '32-character Cloudflare Account ID',
            maxLength: 64,
            helpText:
              'Fallback when env.BROWSER (compatibility_date >= "2026-03-24") is not bound in wrangler.jsonc. Used with the Browser Rendering API token to render full museum-grade HTML/CSS hardcover PDFs.',
          },
          {
            key: 'cloudflare_browser_api_token',
            label: 'Cloudflare Browser Rendering API Token',
            type: 'string',
            secret: true,
            placeholder: 'Enter Cloudflare API Token (Browser Rendering - Edit)',
            minLength: 8,
            maxLength: 512,
            helpText:
              'Write-only Cloudflare API token with Browser Rendering permission (used when env.BROWSER is not bound in wrangler.jsonc).',
          },
        ],
      },
      {
        id: 'book_backend_config',
        title: 'Automated Publishing Backend & CI',
        description:
          'Configure the external Typst publishing backend (GitHub Actions, Cloudflare Container, or Static Pipeline) and CI upload credentials.',
        fields: [
          {
            key: 'book_ci_publish_token',
            label: 'Book CI Publish Token',
            type: 'string',
            secret: true,
            placeholder: 'Shared bearer token for CI build-check & R2 artifact publish',
            minLength: 8,
            maxLength: 512,
            helpText:
              'Write-only bearer token used by GitHub Actions or Cloudflare Container to poll /build-check and upload compiled PDFs/EPUBs.',
          },
          {
            key: 'github_owner',
            label: 'GitHub Repository Owner',
            type: 'string',
            defaultValue: '',
            placeholder: 'owner-or-org',
            maxLength: 100,
          },
          {
            key: 'github_repo',
            label: 'GitHub Repository Name',
            type: 'string',
            defaultValue: '',
            placeholder: 'my-family-archive',
            maxLength: 120,
          },
          {
            key: 'github_branch',
            label: 'GitHub Default Branch',
            type: 'string',
            defaultValue: 'main',
            placeholder: 'main',
            maxLength: 120,
          },
          {
            key: 'github_token',
            label: 'GitHub Automation Token',
            type: 'string',
            secret: true,
            placeholder: 'PAT or GitHub App token with actions:write & contents:write',
            minLength: 8,
            maxLength: 512,
          },
          {
            key: 'container_endpoint_url',
            label: 'Cloudflare Container Endpoint URL',
            type: 'url',
            allowedProtocols: ['https:'],
            defaultValue: '',
            placeholder: 'https://book-publisher.example.workers.dev',
            validate: (value) => validateContainerEndpointUrlSetting(value),
          },
          {
            key: 'container_auth_token',
            label: 'Cloudflare Container Auth Token',
            type: 'string',
            secret: true,
            placeholder: 'Bearer token for Cloudflare Container publishing service',
            minLength: 8,
            maxLength: 512,
          },
        ],
      },
    ],
  };
}

export function applySettingsValuesToConfig(
  values: Readonly<Record<string, PluginSettingScalarValue>>,
  fallback: BookPublishingRuntimeConfig
): BookPublishingRuntimeConfig {
  const providerParsed = BookPublisherProviderIdSchema.safeParse(values['publisher_provider']);
  const envParsed = BookPublisherEnvironmentSchema.safeParse(values['environment']);
  const trimParsed = BookTrimPresetIdSchema.safeParse(values['default_trim_preset']);
  const bindingParsed = BookBindingStyleSchema.safeParse(values['default_binding']);
  const paperParsed = BookPaperStockSchema.safeParse(values['default_paper_stock']);
  const shippingParsed = BookShippingLevelSchema.safeParse(values['default_shipping_level']);

  return {
    publisherProvider: providerParsed.success ? providerParsed.data : fallback.publisherProvider,
    environment: envParsed.success ? envParsed.data : fallback.environment,
    defaultTrimPreset: trimParsed.success ? trimParsed.data : fallback.defaultTrimPreset,
    defaultBinding: bindingParsed.success ? bindingParsed.data : fallback.defaultBinding,
    defaultPaperStock: paperParsed.success ? paperParsed.data : fallback.defaultPaperStock,
    defaultShippingLevel: shippingParsed.success ? shippingParsed.data : fallback.defaultShippingLevel,
    contactEmail:
      typeof values['contact_email'] === 'string' ? values['contact_email'].trim() : fallback.contactEmail,
    cloudflareAccountId:
      typeof values['cloudflare_account_id'] === 'string'
        ? values['cloudflare_account_id'].trim()
        : fallback.cloudflareAccountId,
    includeHeirloomRecipes:
      typeof values['include_heirloom_recipes'] === 'boolean'
        ? values['include_heirloom_recipes']
        : fallback.includeHeirloomRecipes,
  };
}

export function resolveActivePublisherLabel(config: BookPublishingRuntimeConfig): string {
  return config.publisherProvider === 'lulu' ? `lulu-${config.environment}` : 'mock';
}

export async function loadEffectiveConfigAndSecrets(
  runtime: BookPublishingRuntimeContext,
  ports: KinloomServerPorts
): Promise<{
  readonly config: BookPublishingRuntimeConfig;
  readonly secrets: BookPublishingSecrets;
}> {
  let config = runtime.runtimeConfig;
  let luluClientId: string | null = null;
  let luluClientSecret: string | null = null;
  let luluWebhookSecret: string | null = null;
  let cloudflareBrowserApiToken: string | null = null;

  if (ports.pluginSettingsStore) {
    try {
      const store = ports.pluginSettingsStore;
      const getSecretValue =
        typeof store.getSecretValue === 'function' ? store.getSecretValue.bind(store) : null;
      const [stored, secretValues] = await Promise.all([
        store.getSettings(BOOK_PUBLISHING_PLUGIN_ID),
        getSecretValue
          ? Promise.all([
              getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'lulu_client_id'),
              getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'lulu_client_secret'),
              getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'lulu_webhook_secret'),
              getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'cloudflare_browser_api_token'),
            ])
          : Promise.resolve<[string | null, string | null, string | null, string | null]>([
              null,
              null,
              null,
              null,
            ]),
      ]);
      if (stored) {
        config = applySettingsValuesToConfig(stored.values, runtime.runtimeConfig);
      }
      [luluClientId, luluClientSecret, luluWebhookSecret, cloudflareBrowserApiToken] = secretValues;
    } catch {
      // Fall back to in-memory runtime config if settings store is unavailable.
    }
  }

  return {
    config,
    secrets: { luluClientId, luluClientSecret, luluWebhookSecret, cloudflareBrowserApiToken },
  };
}

export async function getBookPublishingStatus(
  runtime: BookPublishingRuntimeContext,
  ctx?: KinloomServerPluginStatusContext
): Promise<{ readonly status: 'active'; readonly detail: string }> {
  let effective = runtime.runtimeConfig;
  let browserToken: string | null = null;
  if (ctx?.ports.pluginSettingsStore) {
    try {
      const store = ctx.ports.pluginSettingsStore;
      const [stored, secretVal] = await Promise.all([
        store.getSettings(BOOK_PUBLISHING_PLUGIN_ID),
        typeof store.getSecretValue === 'function'
          ? store.getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'cloudflare_browser_api_token')
          : Promise.resolve(null),
      ]);
      if (stored) {
        effective = applySettingsValuesToConfig(stored.values, runtime.initialConfig);
        runtime.runtimeConfig = effective;
      }
      browserToken = secretVal;
    } catch {
      // Keep in-memory fallback when settings store is unavailable.
    }
  }
  const activeRenderer = runtime.resolvePdfRenderer({
    config: effective,
    secrets: { cloudflareBrowserApiToken: browserToken },
    browserBinding: (ctx?.ports as KinloomServerPorts | undefined)?.browserBinding,
  });
  return {
    status: 'active',
    detail: `publisher=${resolveActivePublisherLabel(effective)}, renderer=${activeRenderer?.adapterKind ?? 'unconfigured'}`,
  };
}

export function getBookPublishingReadonlySettings(
  runtime: BookPublishingRuntimeContext,
  ctx: KinloomServerPluginReadonlySettingsContext
): Readonly<Record<string, PluginSettingScalarValue>> {
  const effective = applySettingsValuesToConfig(ctx.values, runtime.initialConfig);
  const configured: string[] = [];
  for (const key of [
    'lulu_client_id',
    'lulu_client_secret',
    'lulu_webhook_secret',
    'cloudflare_browser_api_token',
  ] as const) {
    if (ctx.configuredSecrets[key]) {
      configured.push(key);
    }
  }
  const browserBinding =
    runtime.options.browserBinding ?? (ctx.ports as KinloomServerPorts | undefined)?.browserBinding;
  const resolvedRendererKind =
    runtime.options.pdfRenderer?.adapterKind ??
    (isCloudflareBrowserQuickActionBinding(browserBinding)
      ? 'cloudflare-browser-binding'
      : effective.cloudflareAccountId.trim() && ctx.configuredSecrets['cloudflare_browser_api_token']
        ? 'cloudflare-browser-rendering'
        : 'unconfigured');
  if (resolvedRendererKind === 'cloudflare-browser-binding') {
    configured.push('env.BROWSER (native Worker binding)');
  }
  return {
    active_publisher: resolveActivePublisherLabel(effective),
    pdf_renderer: resolvedRendererKind,
    configured_credentials: configured.length > 0 ? configured.join(', ') : 'none stored',
  };
}

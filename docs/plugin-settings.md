# Declarative plugin settings schema

Kinloom (`Tiberriver256/kinloom`) plugins can declare a typed `settingsSchema` on `KinloomServerPlugin`. The server validates updates against the schema, persists non-secret values and write-only secrets in isolated D1 tables, and renders the configuration form automatically inside **Admin Settings** (`AdminSettingsShell`).

## Declare `settingsSchema` on a server plugin

Add `settingsSchema`, optional `getReadonlySettings`, and optional `onSettingsUpdated` to your `KinloomServerPlugin`. Use sentence case for field labels and section titles, omit top-level "General" or "Settings" headings, and drop the redundant word "settings" from section titles:

```ts
import type { PluginSettingsSchema } from '@kinloom/core';
import type { KinloomServerPlugin } from '@kinloom/server';

const publisherSchema: PluginSettingsSchema = {
  title: 'Archival publisher',
  description:
    'Configure publication endpoints and write-only credentials.',
  preserveKeys: ['last_published_revision'],
  sections: [
    {
      id: 'status',
      title: 'Runtime status',
      fields: [
        {
          key: 'adapter_mode',
          label: 'Storage adapter',
          type: 'readonly',
          defaultValue: 'unknown',
        },
      ],
    },
    {
      id: 'endpoint',
      title: 'Endpoint',
      fields: [
        {
          key: 'endpoint_url',
          label: 'Webhook URL',
          type: 'url',
          allowedProtocols: ['https:'],
          required: true,
          helpText: 'HTTPS endpoint for archive release notices.',
        },
        {
          key: 'max_retries',
          label: 'Maximum retries',
          type: 'number',
          defaultValue: 3,
          integer: true,
          min: 0,
          max: 10,
        },
        {
          key: 'enabled',
          label: 'Enable release notifications',
          type: 'boolean',
          defaultValue: true,
        },
        {
          key: 'format',
          label: 'Payload format',
          type: 'select',
          defaultValue: 'json',
          options: [
            { value: 'json', label: 'JSON' },
            { value: 'atom', label: 'Atom feed' },
          ],
        },
      ],
    },
    {
      id: 'credentials',
      title: 'Credentials',
      fields: [
        {
          key: 'api_key',
          label: 'Publisher API key',
          type: 'string',
          secret: true,
          minLength: 8,
          helpText: 'Write-only API key. Never echoed in plain text.',
        },
      ],
    },
  ],
};

export function createPublisherPlugin(): KinloomServerPlugin {
  return {
    id: 'example-publisher',
    name: 'Archival Publisher',
    version: '1.0.0',
    settingsSchema: publisherSchema,
    getReadonlySettings: ({ ports }) => ({
      adapter_mode: ports.repository.adapterKind ?? 'custom',
    }),
    onSettingsUpdated: ({ values, configuredSecrets }) => {
      // React to saved settings without exposing secret plaintext.
      void values;
      void configuredSecrets;
    },
  };
}
```

## Supported field types and validation options

All field types require `key` (matching `/^[a-zA-Z][a-zA-Z0-9_.-]*$/`, up to 64 characters) and `label` (up to 120 characters), and accept optional `description`, `helpText`, `placeholder`, and `required` (except `readonly`, which omits `placeholder` and `required`).

| Field `type` | Supported options | Default value allowed | Description |
| --- | --- | --- | --- |
| `string` | `secret`, `defaultValue`, `minLength`, `maxLength`, `pattern`, `patternMessage`, `allowlist`, `validate` | Yes (unless `secret: true`) | Single-line string input, or write-only secret when `secret: true`. |
| `text` | `secret`, `defaultValue`, `minLength`, `maxLength`, `pattern`, `patternMessage`, `allowlist`, `validate` | Yes (unless `secret: true`) | Multi-line text input, or write-only secret when `secret: true`. |
| `url` | `allowedProtocols` (defaults to `['https:', 'http:']`), `defaultValue`, `pattern`, `patternMessage`, `allowlist`, `validate` | Yes | Validated absolute URL restricted to allowed protocols. |
| `number` | `defaultValue`, `min`, `max`, `integer`, `step`, `validate` | Yes | Finite numeric input with optional integer and range bounds. |
| `boolean` | `defaultValue`, `validate` | Yes | Accessible on/off switch toggle. |
| `select` | `options: [{ value, label, description? }]`, `defaultValue`, `validate` | Yes (must exist in `options`) | Labeled dropdown selection from a non-empty option list. |
| `secret` | `minLength`, `maxLength`, `pattern`, `patternMessage`, `validate` | No | Dedicated write-only masked credential field. |
| `readonly` | `defaultValue` (overridden by `getReadonlySettings`) | Yes | Non-editable runtime or backend status value. |

## Write-only secret handling (`secret: true` and `type: 'secret'`)

> **Warning:** Write-only secrets are never echoed back to the browser or API callers. Declaring `defaultValue` on any field with `secret: true` or `type: 'secret'` throws a `RangeError` during server startup so credentials never ship in source code or serialized schemas.

Both `{ type: 'string', secret: true }` (or `{ type: 'text', secret: true }`) and `{ type: 'secret' }` enforce the same security invariants:

1. **Isolated storage:** `PluginSettingsStore` separates non-secret values (`plugin_settings` table in D1) from secrets (`plugin_setting_secrets` table in D1). Metadata queries select only `field_key` and `updated_at`, never `secret_value`.
2. **Never echoed on read:** `GET /api/admin/plugin-settings` and `PUT /api/admin/plugin-settings/:pluginId` return `{ configured: boolean, updated_at: string | null }` for every secret field. Plaintext secrets never appear in API responses, `/api/admin/system`, `/api/bundle`, public HTML, or observability logs.
3. **Preserved on partial updates:** Updating unrelated non-secret fields omits secret mutations, so stored secrets remain intact until an admin submits `{ action: 'set', value }` or `{ action: 'clear' }`.

## Preserving auxiliary keys (`preserveKeys`) and live UI sync

If your plugin also stores structured non-secret JSON keys in `plugin_settings.values_json` through a dedicated admin endpoint, list those keys in `settingsSchema.preserveKeys`. During declarative saves from **Admin Settings**, `validatePluginSettingsUpdate` carries every listed key forward untouched instead of dropping it, and `PluginSettingsService` passes preserved keys into `getReadonlySettings`.

Startup validation (`validatePluginSettingsSchemaDefinition`) throws a `RangeError` if any `preserveKeys` entry fails the field key pattern, is duplicated, or collides with a write-only secret field.

When an admin saves settings in `PluginSettingsSection` or a custom plugin panel, `KinloomPluginProvider` emits a `PluginSettingsSyncEvent` through `notifyPluginSettingsUpdated`. UI components can subscribe with `subscribePluginSettings(pluginId, listener)` to refresh immediately without a full page reload.

## Admin HTTP API contract

Both endpoints enforce CSRF origin validation (`enforceCsrfOrigin`) and administrator RBAC (`requireMinRole(..., 'admin')`). Unauthenticated requests receive HTTP `401`, and non-admin callers receive HTTP `403 ADMIN_REQUIRED`.

### `GET /api/admin/plugin-settings`

Returns sanitized snapshots for all registered server plugins that declare `settingsSchema`:

```json
{
  "plugins": [
    {
      "plugin_id": "kinloom-pronunciation",
      "plugin_name": "Pronunciation & TTS",
      "plugin_version": "0.105.0",
      "status": "active",
      "schema": {
        "title": "Pronunciation & TTS",
        "sections": [
          {
            "id": "provider",
            "title": "Provider",
            "fields": [
              {
                "key": "default_voice",
                "label": "Default voice",
                "type": "string"
              }
            ]
          }
        ]
      },
      "values": {
        "primary_backend": "gemini",
        "fallback_backend": "none",
        "default_voice": "Charon",
        "phoneme_mode": "ipa"
      },
      "secrets": {
        "gemini_api_key": {
          "configured": true,
          "updated_at": "2026-11-27T12:00:00.000Z"
        }
      },
      "readonly_values": {
        "active_generator": "gemini-tts",
        "lexicon_store": "d1",
        "configured_credentials": "gemini"
      },
      "updated_at": "2026-11-27T12:00:00.000Z",
      "updated_by": "steward@archive.example"
    }
  ]
}
```

### `PUT /api/admin/plugin-settings/:pluginId`

Accepts partial non-secret `values` and explicit write-only `secrets` mutations (`keep`, `set`, or `clear`):

```json
{
  "values": {
    "default_voice": "Kore",
    "phoneme_mode": "arpabet"
  },
  "secrets": {
    "gemini_api_key": {
      "action": "set",
      "value": "EXAMPLE_SECRET_KEY_VALUE"
    },
    "openai_api_key": {
      "action": "clear"
    }
  }
}
```

- Unknown plugin IDs or malformed payloads return HTTP `400` (`UNKNOWN_PLUGIN` or `VALIDATION_ERROR`).
- Missing persistence stores return HTTP `503 PLUGIN_SETTINGS_STORE_UNAVAILABLE`.
- Schema violations (unknown fields, read-only edits, secret keys sent inside `values`, constraint failures, or custom validator errors) return HTTP `422 VALIDATION_ERROR` with `error.details.field_errors`.

## Built-in reference plugins and D1 migration

Apply core migration `0004_plugin_settings.sql` via `npx kinloom migrate` (or `npx wrangler d1 migrations apply`) to create the `plugin_settings` and `plugin_setting_secrets` tables. Inspect these shipped plugins for complete `settingsSchema` examples:

- **AI Assistants (Remote MCP) (`createMcpServerPlugin`):** Off by default. Read-only endpoint, protocol baseline, and active scope summary plus toggles for `enabled`, `builtin_oauth_enabled`, `allow_anonymous_public_reads`, `allowed_origins`, `max_requests_per_minute`, and optional external OAuth 2.1 overrides. See [AI assistants (Remote MCP and browser WebMCP)](ai-assistants.md).
- **Cloudflare Workers Observability (`createWorkersObservabilityPlugin`):** Read-only runtime platform and binding status plus toggles for `Server-Timing`, `X-Request-Id`, and minimum structured log level. See [Observability and telemetry](observability.md).
- **Pronunciation & TTS (`createPronunciationPlugin`):** Read-only active TTS adapter status, backend and voice selectors, phoneme mode (`ipa`, `arpabet`, `plain`), and write-only provider API keys.
- **Open Finance & Donations (`createOpenFinancePlugin`):** Off by default. Read-only ledger totals, visibility toggles, currency selector, allowlisted donation URLs, and `preserveKeys` for cost ledger data. See [Open Finance & Donations](open-finance.md).
- **Archival Book Publishing (`createBookPublishingServerPlugin`):** Off by default. Read-only publisher and renderer status, provider and environment selectors, trim and paper defaults, and write-only Lulu and Cloudflare Browser credentials. See [Archival Book Publishing](book-publishing.md).

## Related topics

- [AI assistants (Remote MCP and browser WebMCP)](ai-assistants.md)
- [Kinloom plugin API reference](developers/plugin-api-reference.md)
- [Kinloom plugin authoring guide](developers/plugin-authoring.md)
- [Testing and publishing Kinloom plugins](developers/testing-and-publishing-plugins.md)
- [Archive configuration](admin/configuration.md)

## Troubleshooting

### `"Secret field '<key>' is write-only and must be updated via 'secrets'."`

Move the field from the `values` object to the `secrets` object using `{ "action": "set", "value": "<secret>" }` or `{ "action": "clear" }`.

### `"Plugin '<pluginId>' secret setting field '<key>' must not declare a defaultValue."`

Remove `defaultValue` from the secret field definition in `settingsSchema`. Secrets must be entered at runtime through **Admin Settings** or environment variables.

### `"Plugin '<pluginId>' preserveKeys entry '<key>' collides with a write-only secret field."`

Remove the secret key from `preserveKeys`. `preserveKeys` applies strictly to auxiliary non-secret keys stored in `plugin_settings.values_json`.

### `"503 PLUGIN_SETTINGS_STORE_UNAVAILABLE"`

Verify that `pluginSettingsStore` (such as `D1PluginSettingsStore`) is wired into `ports` and that migration `0004_plugin_settings.sql` has been applied to your D1 database.

# Open Finance and multi-platform donations plugin

Kinloom includes an optional, strictly off-by-default Open Finance plugin (`createOpenFinancePlugin`) in `@kinloom/server` (re-exported by `@kinloom/worker`) and `@kinloom/ui`. Archive administrators can publish a transparent operating cost ledger—covering domain registration, Cloudflare Workers/R2/D1, backup storage, research tooling, archival subscriptions, and optional one-time expenses—alongside strictly allowlisted external donation links.

## Default-off and zero-custody guarantees

- **Strictly off by default:** Unconfigured Kinloom archives render zero funding banners, zero external donation links, zero `/support` routes, and zero finance HTTP endpoints.
- **Zero coupling in `@kinloom/core`:** All open-finance schemas, URL allowlists, integer-cents cost math, HTTP routes, and UI components live strictly inside the optional plugin modules in `@kinloom/server` and `@kinloom/ui`.
- **Zero payment custody and zero third-party scripts:** The plugin never collects payment cards, never proxies payments, and never injects external scripts. Every donation link renders as a CSP-safe external `https://` anchor with `target="_blank" rel="noopener noreferrer"`.
- **Exact integer-cents math:** Every line item stores `amount_cents` as a non-negative integer so monthly, annual, and one-time rollups avoid floating-point drift.

## Supported donation platform allowlist

Every configured URL or handle is validated at startup, on admin writes, and again at the UI render boundary. Non-HTTPS schemes (`javascript:`, `data:`, `http:`), embedded credentials (`user:pass@`), custom ports, query parameters, hash fragments, path traversal, and non-allowlisted hosts are rejected with validation errors.

| Platform ID | Platform | Allowed hosts | Canonical URL pattern | Description |
| --- | --- | --- | --- | --- |
| `github_sponsors` | GitHub Sponsors | `github.com` | `https://github.com/sponsors/HANDLE` | Recurring or one-time sponsorship via GitHub. |
| `buy_me_a_coffee` | Buy Me a Coffee | `buymeacoffee.com`, `www.buymeacoffee.com` | `https://buymeacoffee.com/HANDLE` | One-time or membership support page. |
| `ko_fi` | Ko-fi | `ko-fi.com`, `www.ko-fi.com` | `https://ko-fi.com/HANDLE` | Tip jar and recurring archive supporter link. |
| `open_collective` | Open Collective | `opencollective.com`, `www.opencollective.com` | `https://opencollective.com/SLUG` | Transparent fiscal-host collective ledger. |
| `stripe` | Stripe Payment Link | `buy.stripe.com` | `https://buy.stripe.com/PAYMENT_LINK_ID` | Hosted Stripe checkout link with zero embedded script. |
| `paypal_me` | PayPal.me | `paypal.me`, `www.paypal.me` | `https://paypal.me/HANDLE` | Direct PayPal.me family contribution link. |

## Register the Open Finance plugin

### Server plugin (Live Wiki and Cloudflare Worker)

Import `createOpenFinancePlugin` from `@kinloom/worker` (or `@kinloom/server`) and register it in `plugins`:

```ts
import {
  createCloudflareWorker,
  createOpenFinancePlugin,
} from '@kinloom/worker';
import { siteConfig } from './siteConfig.js';

export default createCloudflareWorker({
  siteConfig,
  plugins: [
    createOpenFinancePlugin({
      config: {
        page_title: 'Alder Family Archive — Open Finance',
        nav_label: 'Support',
        supporter_message:
          'We publish our exact hosting and research costs so family members can see what keeps the archive online.',
        currency: 'USD',
        visibility: {
          show_support_page: true,
          show_in_nav: true,
          show_in_footer: true,
        },
        primary_platform: 'github_sponsors',
        platforms: [
          {
            platform: 'github_sponsors',
            handle: 'alder-archive',
            label: 'Sponsor on GitHub',
          },
          {
            platform: 'buy_me_a_coffee',
            handle: 'alderarchive',
            label: 'Buy Me a Coffee',
          },
        ],
        cost_items: [
          {
            id: 'domain',
            label: 'Domain Registration (.org)',
            category: 'domain',
            cadence: 'annual',
            amount_cents: 1200,
            vendor: 'Cloudflare Registrar',
          },
          {
            id: 'hosting',
            label: 'Cloudflare Workers + R2 + D1',
            category: 'hosting',
            cadence: 'monthly',
            amount_cents: 500,
            vendor: 'Cloudflare',
          },
        ],
        funding_goal: {
          enabled: true,
          period: 'annual',
          target_cents: 7200,
          received_cents: 3600,
          label: '2026 Archive Hosting Fund',
          as_of_date: '2026-11-01',
        },
      },
    }),
  ],
});
```

If you want to keep the plugin registered in code while turning it off, pass `{ enabled: false }` to return an inert instance with zero routes and zero `settingsSchema`.

### UI plugin (`@kinloom/ui`)

Pass `createOpenFinancePlugin()` in the `plugins` prop of `<KinloomApp />`:

```tsx
import { createOpenFinancePlugin, KinloomApp } from '@kinloom/ui';

export function App() {
  return (
    <KinloomApp
      siteConfig={siteConfig}
      dataSource={dataSource}
      plugins={[
        createOpenFinancePlugin({
          routePath: '/support',
        }),
      ]}
    />
  );
}
```

The `routePath` option defaults to `'/support'` and can also be set to `'/finance'`.

If you run a static archive without a backend (such as GitHub Pages), pass `liveSync: false` together with a declarative `config`:

```tsx
createOpenFinancePlugin({
  liveSync: false,
  config: {
    platforms: [{ platform: 'github_sponsors', handle: 'alder-archive' }],
    cost_items: [
      {
        id: 'domain',
        label: 'Domain (.org)',
        category: 'domain',
        cadence: 'annual',
        amount_cents: 1200,
      },
    ],
  },
});
```

## Admin editing and HTTP endpoints

When registered on `@kinloom/server`, the plugin exposes three HTTP routes and composes into `AdminSettingsShell` through both its interactive `OpenFinanceAdminPanel` and the [declarative plugin settings schema](plugin-settings.md):

| Endpoint | Minimum role | Description |
| --- | --- | --- |
| `GET /api/open-finance/summary` | `archive_read` (default; configurable to `public` or `viewer` via `publicEndpointMinRole`) | Returns the sanitized public ledger, exact monthly/annual/one-time totals, optional funding goal progress, visibility toggles, and ordered allowlisted platform links. |
| `GET /api/admin/open-finance/config` | `admin` | Returns the editable open-finance configuration and metadata for the Admin Settings editor. |
| `PUT /api/admin/open-finance/config` | `admin` (plus same-origin CSRF check) | Validates all platform URLs, integer-cent amounts, and funding goal bounds, then persists the configuration in `PluginSettingsStore` (`plugin_settings` table in D1; no extra migration required). |

Administrators can also edit platform URLs, visibility toggles, currency, and messaging through `PluginSettingsSection` (`PUT /api/admin/plugin-settings/kinloom-open-finance`), which shares the same persisted store and URL allowlist validator.

## Related topics

- [Declarative plugin settings schema](plugin-settings.md)
- [Manage access control and living-person privacy](admin/access-and-privacy.md)
- [Kinloom plugin authoring guide](developers/plugin-authoring.md)
- [Cloudflare Workers observability](observability.md)

## Troubleshooting

### Startup or Admin save rejects a donation URL

The allowlist validator rejects non-HTTPS schemes, query parameters, hash fragments, custom ports, and hosts outside the six supported platforms. Strip any tracking parameters (such as `?ref=...`) and enter the canonical `https://` URL matching the platform table above.

### `GET /api/open-finance/summary` returns `401` on a private archive

By default, `publicEndpointMinRole` is `'archive_read'`, which requires a viewer or member session on private archives. If you want unauthenticated visitors to view the support ledger, pass `publicEndpointMinRole: 'public'` in `createOpenFinancePlugin()` options.

### `PUT /api/admin/open-finance/config` returns `403` or `404`

A `404` response means `createOpenFinancePlugin()` is not registered or has `{ enabled: false }`. A `403` response indicates a non-admin session or a missing same-origin `Origin` header; inspect live Worker logs with `npx wrangler tail` to confirm the rejected route and status code.

<!-- kinloom-admin-doc
id: core-configuration
title: Configuration Reference
summary: Complete reference for .dev.vars vs. wrangler.jsonc separation, binding vs. database_name disambiguation, kinloom.config.yaml, KinloomWorkerEnv, Google OAuth, magic-link email, and plugins.
external_url: https://github.com/Tiberriver256/kinloom/blob/main/docs/admin/configuration.md
-->

# Configure a Kinloom archive

Kinloom (`Tiberriver256/kinloom`) separates archive metadata (`kinloom.config.yaml`), Cloudflare infrastructure bindings (`wrangler.jsonc`), and private credentials (`.dev.vars` locally and Cloudflare Wrangler secrets in production). This reference documents every configuration boundary, schema key, Worker binding, environment variable, sign-in provider, and optional built-in plugin.

<!-- kinloom-section id=env-vs-wrangler-separator kind=configuration keywords=env,dev-vars,secrets,wrangler,security,pwgen -->
## Separate local secrets from committed configuration

Never store passwords, API keys, or session secrets in `wrangler.jsonc` or `kinloom.config.yaml`. Keep each setting in its designated layer:

| Configuration layer | Committed to Git | Storage command or file | Description |
| --- | --- | --- | --- |
| Local development secrets | No (git-ignored) | `.dev.vars` (or `.env`) | Local values read by `npx wrangler dev` without touching Cloudflare. |
| Production Worker secrets | No (encrypted in Cloudflare) | `npx wrangler secret put NAME` | Encrypted runtime secrets such as `SESSION_SECRET`, `GOOGLE_CLIENT_SECRET`, and `GEMINI_API_KEY`. |
| Worker bindings and plain vars | Yes (private repo) | `wrangler.jsonc` | D1/R2/Assets bindings, `compatibility_date`, routes, and non-secret `vars` such as `ARCHIVE_MODE`. |
| Archive metadata and privacy | Yes (private repo) | `kinloom.config.yaml` | Family display title, theme colors, lineage branches, map defaults, and living-person cutoff rules. |

### Local `.dev.vars` template and safe secret characters

When generating secrets or passwords, restrict values to alphanumeric characters (`A-Za-z0-9`) using `openssl rand -hex 32` or `pwgen -s 32 1`. Unescaped spaces, quotes, or `#` symbols can break `.dev.vars` and `.env` parsing.

Create `.dev.vars` in your archive root using the horizontal separator below to keep required user settings separate from internal defaults:

```dotenv
# Required: 32+ alphanumeric characters used to sign session and OAuth cookies
SESSION_SECRET=SESSION_SECRET_VALUE

# Required: Archive owner email granted the admin role automatically on sign-in
BOOTSTRAP_ADMIN_EMAIL=ADMIN_EMAIL

# The values below this line do not need to be changed
# ---------------------------------------------------------------------------
# Default archive visibility ('private' requires sign-in; 'public' redacts living people)
ARCHIVE_MODE=private

# Default sender address used when SEND_EMAIL is bound
EMAIL_FROM=noreply@example.com
```

Replace the following:

- `SESSION_SECRET_VALUE`: A 32-character or longer random alphanumeric string generated with `openssl rand -hex 32`.
- `ADMIN_EMAIL`: The archive owner email address (for example, `alex@example.com`).

<!-- kinloom-section id=binding-vs-database-name kind=configuration keywords=binding,database_name,database_id,d1,r2,migrations -->
## Distinguish `binding` from `database_name` in `wrangler.jsonc`

Cloudflare Workers requires two distinct identifiers for each D1 database and R2 bucket. Renaming a `binding` breaks Kinloom at runtime, whereas `database_name` and `bucket_name` are your own Cloudflare resource names.

| Property | Must stay fixed | Example value | Description |
| --- | --- | --- | --- |
| `d1_databases[].binding` | Yes (`"DB"`) | `"DB"` | Runtime property Kinloom reads on `env.DB`. Do not rename this value. |
| `d1_databases[].database_name` | No (your choice) | `"alder-archive-db"` | Human-readable Cloudflare D1 database name passed to `npx wrangler d1` commands. |
| `d1_databases[].database_id` | No (assigned by Cloudflare) | `"00000000-0000-4000-8000-000000000000"` | Immutable UUID returned when you run `npx wrangler d1 create`. |
| `r2_buckets[].binding` | Yes (`"MEDIA_BUCKET"`) | `"MEDIA_BUCKET"` | Runtime property Kinloom reads on `env.MEDIA_BUCKET`. Do not rename this value. |
| `r2_buckets[].bucket_name` | No (your choice) | `"alder-archive-media"` | Cloudflare R2 bucket name created with `npx wrangler r2 bucket create`. |

Always pass `database_name` (not `binding`) when invoking `npx wrangler d1 migrations` commands directly so migrations never target the wrong database:

```bash
npx wrangler d1 migrations list D1_DATABASE_NAME --remote
npx wrangler d1 migrations apply D1_DATABASE_NAME --remote
```

<!-- kinloom-section id=kinloom-config-yaml kind=configuration keywords=config,yaml,schema,brand,privacy,wiki,map -->
## `kinloom.config.yaml` reference

Kinloom validates `kinloom.config.yaml` against `KinloomSiteConfigSchema` (`packages/core/src/schemas/config.ts`). Every supported key and default value appears in the tables below.

### Top-level and `site` keys

| Key | Type | Required or default | Description |
| --- | --- | --- | --- |
| `schemaVersion` | `1` | Default `1` | Configuration schema version literal. |
| `site.title` | `string` | Required | Public or private archive display title (for example, `"Alder Family Archive"`). |
| `site.familyName` | `string` | Required | Primary family surname or lineage label (for example, `"Alder"`). |
| `site.gedcomSourceName` | `string` (`^[A-Z0-9_]+$`) | Required | Uppercase GEDCOM `SOUR` identifier stamped on GEDCOM exports (for example, `"ALDER_ARCHIVE"`). |
| `site.description` | `string` | Optional | Short archive summary used in metadata and Open Graph descriptions. |
| `site.canonicalUrl` | `string` (`http://` or `https://` URL) | Optional | Public origin or base URL used to emit absolute Open Graph and Twitter card image URLs (for example, `"https://archive.example.com"`). |
| `site.footerCredit` | `string` | Default `"Built with Kinloom"` | Attribution text rendered in the page footer when `brand.showFooterCredit` is `true`. |
| `defaultBranchId` | `string` | Optional | Branch ID selected by default in tree and directory views. |
| `focalPersonId` | `string` | Optional | Default focal person ID used as the starting anchor for book lineage sequencing and wall-chart previews. |
| `featuredDocumentId` | `string` | Optional | Source or media ID highlighted on the archive home page. |
| `tutorials` | `SiteTutorialsConfig` | Optional | Optional interactive tutorial and onboarding guide configuration. |
| `plugins` | `string[]` | Optional | Explicit list of CLI plugin module paths or package specifiers to load alongside `extensions/*/cli.mjs`. |
| `extensions` | `Record<string, unknown>` | Optional | Archive-specific extension configuration passed through to custom plugins. |

### `theme` and `brand` keys

| Key | Type | Required or default | Description |
| --- | --- | --- | --- |
| `theme.accent` | 6-digit hex | Optional | Primary light-theme accent color (for example, `"#7A4612"`). |
| `theme.accentDark` | 6-digit hex | Optional | Optional dark-theme accent color override. |
| `brand.siteName` | `string` | Optional | Short site name for web manifest and Open Graph tags. |
| `brand.title` | `string` | Optional | Title override for generated brandkit icons, web manifest, and Open Graph cards. |
| `brand.subtitle` | `string` | Optional | Subtitle line on the generated Open Graph card. |
| `brand.metadataLine` | `string` | Optional | Monospace metadata line on the generated Open Graph card. |
| `brand.accent` | 6-digit hex | Optional | Accent override for brandkit card and icon rendering. |
| `brand.surface` | `'parchment' \| 'navy'` | Default `'parchment'` | Surface palette for generated brandkit cards and icons. |
| `brand.themeColorLight` | 6-digit hex | Default `'#F5EFE2'` | Light-mode browser `theme-color` meta value. |
| `brand.themeColorDark` | 6-digit hex | Default `'#171614'` | Dark-mode browser `theme-color` meta value. |
| `brand.ogImage` | `string` | Optional | Path or URL to the default Open Graph preview image. |
| `brand.ogImageAlt` | `string` | Optional | Accessible alt text for the default Open Graph image. |
| `brand.markSvg` | `string` | Optional | Path to a custom SVG mark embedded by `kinloom brandkit`. |
| `brand.vignetteImage` | `string` | Optional | Path to an archival vignette image for split-layout Open Graph cards. |
| `brand.showFooterCredit` | `boolean` | Default `false` | Controls whether `site.footerCredit` renders in the footer. |
| `brand.dynamicOg` | `boolean` | Default `false` | Enables on-demand `1200x630` PNG (and `.svg`) Open Graph cards across all 16 dynamic route kinds: `/og/site.png`, `/og/tree.png`, `/og/map.png`, `/og/kinship.png`, `/og/time.png`, `/og/evidence.png`, `/og/places.png`, `/og/stories.png`, `/og/recipes.png`, `/og/books.png`, `/og/podcast.png`, `/og/person/:id.png` (confirmed-deceased people with embedded portraits), `/og/place/:id.png`, `/og/story/:slug.png`, `/og/recipe/:slug.png`, and `/og/media/:id.png`, plus HTML `<head>` meta rewriting. Parameterized cards include `/og/tree.png?surface=fan&anchor=&focus=&branch=` (Ancestor Fan Chart and focused lineage cards, with living-person share guards on `anchor` and `focus`), `/og/map.png?era=&person=&place=&year=` (filtered migration map cards), `/og/kinship.png?from=&to=` (dual-portrait kinship comparisons), `/og/time.png?era=&year=` (era and year timeline cards), `/og/evidence.png?read=&page=` and `/og/evidence.png?tab=` (reading-page and tab-filtered evidence cards), `/og/media/:id.png?callout=` (callout-focused media cards), `/og/books.png?format=&volume=` (edition-specific book cards with cover art), and `/og/podcast.png?audio=&t=` (timestamped podcast episode cards). On Cloudflare Workers, pass `ogImageRasterizer: createResvgOgImageRasterizer()` from `@kinloom/worker/og-resvg` (otherwise dynamic routes fall back to `/og-default.png`). On `private` archives, `/og/site.png` remains public while unauthenticated requests to entity or view cards return HTTP `403` with `cache-control: private, no-store` and HTML `<head>` emits generic site metadata unless authorized by a signed `ogPreviewKey` token (`?og=v1.<sig>`, verified against `SESSION_SECRET` and `SESSION_SECRET_PREVIOUS`) for an eligible non-living target. |

### Lineage, map, and timeline keys

| Key | Type | Required or default | Description |
| --- | --- | --- | --- |
| `branches[]` | `BranchConfig[]` | Default `[]` | Lineage branch definitions (`id`, `label`, `description`, `surnames[]`, `lineageGroups[]`, `supportsDirectMode`). |
| `lineageSections[]` | `LineageSectionConfig[]` | Default `[]` | Grouped sections on the People Directory (`id`, `title`, `subtitle`, `lineageGroups[]`, `branchId`). |
| `featuredKinshipPairs[]` | `FeaturedKinshipPair[]` | Default `[]` | Preset relationship lookups on the Kinship page (`fromId`, `toId`, `label`, `note`). |
| `migrationEras[]` | `MigrationEraConfig[]` | Default `[]` | Named geographic and chronological eras on the Migration Map (`id`, `label`, coordinates, and year bounds). |
| `mapDefaults.centerLat` | `number` (`-90..90`) | Default `38.5` | Initial map center latitude. |
| `mapDefaults.centerLng` | `number` (`-180..180`) | Default `-96.0` | Initial map center longitude. |
| `mapDefaults.zoom` | `number` (`1..18`) | Default `4` | Initial map zoom level. |
| `mapDefaults.minSpanDeg` | `number` (`> 0`) | Default `1.2` | Minimum bounding-box span in degrees when fitting map pins. |
| `anchorYears[]` | `{ year: number, label: string }[]` | Optional | Historical anchor markers shown on the Time explorer. |
| `pronunciations` | `Record<string, Pronunciation>` | Optional | Shared name and place pronunciation lexicon entries. |

### `privacy` and `wiki` keys

| Key | Type | Required or default | Description |
| --- | --- | --- | --- |
| `privacy.livingCutoffYears` | `integer` (`1..150`) | Default `101` | Cutoff age in years used to treat undated-death records as deceased (`birthYear <= referenceYear - livingCutoffYears`). |
| `privacy.referenceYear` | `integer` (`1900..2200`) | Optional | Fixed reference year for deterministic privacy compilation (defaults to current UTC year at runtime). |
| `privacy.privateModeShowsBirthYear` | `boolean` | Default `true` | Shows birth year for living relatives on private archives when `privateModeShowsBirthDate` is `false`. |
| `privacy.privateModeShowsBirthDate` | `boolean` | Default `false` | Preserves full birth dates for living relatives on private archives (public builds and PDF/EPUB exports still exclude them). |
| `privacy.stripLivingPortraits` | `boolean` | Default `true` | Strips portraits and media counts from living person records and rejects living-linked uploads with `422 LIVING_MEDIA_FORBIDDEN`. Setting `false` on a private archive allows living-linked API/CLI uploads and portraits (the browser uploader still blocks living targets), while public builds and PDF/EPUB exports remain fail-closed. |
| `privacy.stripLivingResidenceSpans` | `boolean` | Default `true` | Omits residence spans linked to living people. |
| `privacy.markGedcomLivingConfidential` | `boolean` | Default `true` | Marks living people confidential when exporting GEDCOM. |
| `wiki.allowTalk` | `boolean` | Default `true` | Enables entity Talk discussion threads for signed-in editors. |
| `wiki.allowWatchlists` | `boolean` | Default `false` | Enables watchlist support when implemented by the archive UI. |
| `wiki.maxUploadBytes` | `integer` (`> 0`) | Default `15728640` (15 MiB) | Maximum upload size in bytes for standard image uploads. |

### `book` keys

| Key | Type | Required or default | Description |
| --- | --- | --- | --- |
| `book.strategy` | `'legacy-sections' \| 'progenitor' \| 'hourglass'` | Optional | Lineage sequencing strategy used when compiling book chapters. |
| `book.numbering` | `'sequential' \| 'ngsq-modified-register'` | Optional | Genealogical numbering system for compiled book entries. |
| `book.ledgerPath` | `string` | Optional | Relative path to the persistent book numbering ledger file. |
| `book.anchor` | `BookAnchorConfig` | Optional | Explicit anchor couple override (`primaryPersonId`, `partnerPersonId`) for progenitor or hourglass sequencing. |
| `book.modernQuickFinderPersonId` | `string` | Optional | Person ID used as the starting point for the modern descendant-to-ancestor lookup table. |
| `book.alliedLines` | `BookAlliedLinesConfig` | Optional | Allied lineage track configuration (`mode`: `'auto' \| 'explicit'`, default `'auto'`; `tracks[]` with `id`, `prefix`, `label`, `subtitle`, `rootPersonId`, `branchId`, `lineageGroups[]`). |
| `book.volumes` | `BookVolumesConfig` | Optional | Multi-volume page budget thresholds (`targetPagesPortrait`, `maxPagesPortrait`, `targetPagesLandscape`, `maxPagesLandscape`, `minContinuationPages`). |

<!-- kinloom-section id=worker-bindings-and-env kind=configuration keywords=wrangler,bindings,env,secrets,d1,r2,assets,browser,archive_mode -->
## Cloudflare Worker bindings and environment variables

`createCloudflareWorker` reads bindings, plain text vars, and Wrangler secrets from `KinloomWorkerEnv` (`packages/worker/src/types.ts`).

### Worker bindings in `wrangler.jsonc`

| Binding | Type | Required | Description |
| --- | --- | --- | --- |
| `DB` | D1 Database | Yes | Stores entities, kinship edges, revisions, users, invites, magic links, agent tokens, talk comments, and plugin tables. |
| `MEDIA_BUCKET` | R2 Bucket | Yes | Stores content-addressed media (`media/<sha256>.<ext>`), source scans, and the `compiled/archive.json` bundle cache. |
| `ASSETS` | Static Assets (`Fetcher`) | Recommended | Serves the built Vite SPA (`dist/`) with `run_worker_first: true` so the Worker enforces authentication and headers. |
| `BROWSER` | Cloudflare Browser Run | Optional | Renders book PDFs via `env.BROWSER.quickAction('pdf', ...)` when `compatibility_date >= "2026-03-24"`. |
| `SEND_EMAIL` | Cloudflare Email Service | Optional | Sends one-time magic-link sign-in, welcome, and invite emails through the built-in `CloudflareEmailSender`. |

### Core authentication and archive variables

| Variable | Kind | Required or default | Description |
| --- | --- | --- | --- |
| `SESSION_SECRET` | Secret | Required (min 16 chars; use 32+ bytes) | Signs HMAC session cookies, OAuth state cookies, and AES-256-GCM calendar feed tokens. |
| `SESSION_SECRET_PREVIOUS` | Secret | Optional | Previous session secret accepted during zero-downtime key rotation for existing encrypted `/api/calendar/milestones.ics` feed tokens. |
| `BOOTSTRAP_ADMIN_EMAIL` | Secret or var | Optional (recommended) | Email address granted the `admin` role automatically on sign-in. |
| `ARCHIVE_MODE` | Var | Default `'private'` (`'private'` or `'public'`) | Controls whether anonymous visitors read the redacted archive (`public`) or must authenticate (`private`). |
| `GOOGLE_CLIENT_ID` | Secret or var | Optional | Google OAuth 2.0 Web Client ID paired with `GOOGLE_CLIENT_SECRET`. |
| `GOOGLE_CLIENT_SECRET` | Secret | Optional | Google OAuth 2.0 Web Client Secret. |
| `EMAIL_FROM` | Var | Optional (`DEFAULT_EMAIL_FROM` fallback) | Verified sender email address used by `ResendEmailSender` and `CloudflareEmailSender` (for example, `noreply@example.com`). |
| `RESEND_API_KEY` | Secret | Optional | Resend API key enabling built-in `ResendEmailSender` for magic links, welcome and invite emails, and the Weekly Family Updates Email plugin (takes precedence over `SEND_EMAIL`). |
| `RESEND_WEBHOOK_SECRET` | Secret | Optional | Resend webhook signing secret used by the Weekly Family Updates Email plugin for bounce and complaint suppression. |
| `SITE_ORIGIN` | Var | Optional | Canonical HTTPS origin (for example, `https://archive.example.com`) used as fallback origin metadata. |

### Optional pronunciation, diagnostics, and auto-update variables

| Variable | Kind | Required or default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Secret | Optional | Enables on-demand pronunciation audio synthesis via `GeminiPronunciationAudioGenerator`. |
| `GEMINI_TTS_MODEL` | Var | Default `'gemini-3.8-flash-tts'` | Gemini TTS model ID for `GeminiPronunciationAudioGenerator`. |
| `GOOGLE_CLOUD_TTS_API_KEY` | Secret | Optional | API key for Google Cloud Chirp 3 HD pronunciation synthesis. |
| `GCP_PROJECT_ID` | Var | Optional | Google Cloud project ID paired with `GOOGLE_CLOUD_TTS_API_KEY`. |
| `CHIRP3_HD_VOICE` | Var | Optional | Voice name override for Chirp 3 HD pronunciation synthesis. |
| `CF_WEB_ANALYTICS_TOKEN` | Var | Optional | Token used when configuring Cloudflare Web Analytics via `createWorkersObservabilityPlugin`. |
| `KINLOOM_BUILD_SHA` | Var | Optional | Git commit SHA surfaced in `/admin` System Diagnostics (`GET /api/admin/system`). |
| `KINLOOM_BUILD_TIMESTAMP` | Var | Optional | ISO-8601 build timestamp surfaced in `/admin` System Diagnostics. |
| `KINLOOM_COMPATIBILITY_DATE` | Var | Optional | Workers `compatibility_date` surfaced in `/admin` System Diagnostics. |
| `KINLOOM_SITE_CONFIG_JSON` | Var | Optional | JSON runtime override for `siteConfig` in self-contained Worker update deployments. |
| `KINLOOM_RUNTIME_CONFIG_CACHE_TTL_MS` | Var | Default `'30000'` (30 s; `'0'` disables TTL) | Isolate-local cache TTL in milliseconds for persisted runtime site configuration reads from D1. |
| `KINLOOM_DEPLOY_HOOK_URL` | Secret or var | Optional | Webhook URL triggered by automatic updates when custom server plugins require a repository rebuild. |
| `CLOUDFLARE_ACCOUNT_ID` | Secret or var | Optional | Cloudflare account ID used by automated Worker self-updates. |
| `CLOUDFLARE_WORKER_SCRIPT_NAME` | Secret or var | Optional | Cloudflare Worker script name targeted by automated self-updates. |
| `CLOUDFLARE_WORKERS_API_TOKEN` | Secret | Optional | Scoped Cloudflare Account API token used by automated Worker self-updates. Grant **Developer Platform → Workers → `Editor`** (or **Individual Workers → `Editor`** scoped to your archive Worker; replaces legacy `Workers Scripts: Edit`) with no IP restriction because Workers run from Cloudflare's edge. See [Automatic updates](./automatic-updates.md#configure-a-cloudflare-workers-api-token-for-self-updates). |

### Optional book publishing variables

| Variable | Kind | Required or default | Description |
| --- | --- | --- | --- |
| `BOOK_CI_PUBLISH_TOKEN` | Secret | Optional | Shared bearer token authorizing CI workflows to publish compiled book artifacts to the Worker (overridden by Admin Plugin Secret `book_ci_publish_token`). |
| `BOOK_GITHUB_TOKEN` | Secret | Optional | GitHub token used to dispatch book publishing workflows (overridden by Admin Plugin Secret `github_token`). |
| `BOOK_GITHUB_OWNER` | Var | Optional | GitHub repository owner fallback for `bookBackendFactory` (overridden by Admin Plugin Setting `github_owner`). |
| `BOOK_GITHUB_REPO` | Var | Optional | GitHub repository name fallback for `bookBackendFactory` (overridden by Admin Plugin Setting `github_repo`). |
| `BOOK_GITHUB_BRANCH` | Var | Default `'main'` | Git branch fallback dispatched for book builds (overridden by Admin Plugin Setting `github_branch`). |
| `BOOK_GITHUB_WORKFLOW_FILE` | Var | Optional | GitHub Actions workflow path or filename fallback for book builds (bare filenames normalize to `.github/workflows/<filename>`). |

<!-- kinloom-section id=google-oauth-setup kind=configuration keywords=oauth,google,pkce,callback,auth -->
## Configure Google OAuth 2.0 (PKCE)

Kinloom implements the OAuth 2.0 Authorization Code flow with PKCE (`S256`) and a short-lived signed state cookie (`__Host-kinloom_oauth`, 10-minute TTL).

1. In Google Cloud Console, go to **APIs & Services** > **Credentials**.
2. Select **Create credentials** > **OAuth client ID**, then select **Web application**.
3. Under **Authorized JavaScript origins**, enter your archive origin and under **Authorized redirect URIs**, enter the exact callback URL:

```text
Origin:       https://ARCHIVE_DOMAIN
Redirect URI: https://ARCHIVE_DOMAIN/api/auth/google/callback
```

Replace `ARCHIVE_DOMAIN` with your deployed archive hostname (for example, `archive.example.com`).

4. Store the generated client credentials as Cloudflare Wrangler secrets:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

5. Redeploy with `npx wrangler deploy`, request `GET https://ARCHIVE_DOMAIN/api/auth/me`, and confirm `authProviders.google` is `true`.

Only Google accounts with `email_verified: true` can sign in. Accounts that are neither `BOOTSTRAP_ADMIN_EMAIL`, already enrolled in `users`, nor holding an active family invite cookie receive HTTP `403 INVITE_REQUIRED`.

<!-- kinloom-section id=magic-link-email kind=configuration keywords=email,magic-link,welcome-email,invite-email,send_email,cloudflare-email,resend -->
## Configure email delivery (magic links, welcome, and invite emails)

A configured `EmailSender` delivers one-time magic-link sign-in emails, new-member welcome emails from Site Administration, and direct family invite emails from Site Administration and the Share dialog (and, with `RESEND_API_KEY`, the Weekly Family Updates Email plugin). Magic links expire after 15 minutes, are single-use, and are rate-limited to 10 requests per hour per email address. Kinloom returns HTTP `202` for unenrolled email addresses to prevent email enumeration.

### Option 1: Built-in Resend (`RESEND_API_KEY`)

`@kinloom/worker` selects `ResendEmailSender` automatically when `RESEND_API_KEY` is configured, with no custom Worker code required. This works on both Cloudflare Workers Free and Workers Paid plans.

1. Verify your sending domain in Resend and create an API key with sending permission.
2. Store the API key as a Cloudflare Wrangler secret:

```bash
npx wrangler secret put RESEND_API_KEY
```

3. Set `EMAIL_FROM` in `wrangler.jsonc`:

```jsonc
{
  "vars": {
    "ARCHIVE_MODE": "private",
    "EMAIL_FROM": "FROM_EMAIL"
  }
}
```

Replace `FROM_EMAIL` with a verified sender address on your domain (for example, `noreply@example.com`).

4. Redeploy with `npx wrangler deploy`, request `GET https://ARCHIVE_DOMAIN/api/auth/me`, and confirm `authProviders.magicLink` is `true`.

### Option 2: Built-in Cloudflare Email Service (`SEND_EMAIL`)

When `RESEND_API_KEY` is unset, `@kinloom/worker` selects `CloudflareEmailSender` for a `send_email` binding named `SEND_EMAIL` in `wrangler.jsonc`.

> **Warning:** On the Cloudflare Workers Free plan, Cloudflare Email Service delivers mail only to verified destination addresses on your account and rejects other recipients with `E_RECIPIENT_PLAN_RESTRICTED` (surfaced as HTTP `502 EMAIL_RECIPIENT_NOT_ALLOWED`). Upgrade to Workers Paid to email arbitrary relatives, or use Option 1 above.

1. In the Cloudflare dashboard, enable Email Routing or Email Sending on your domain and verify your sending domain.
2. Add `send_email` and `EMAIL_FROM` to `wrangler.jsonc`:

```jsonc
{
  "send_email": [
    {
      "name": "SEND_EMAIL"
    }
  ],
  "vars": {
    "ARCHIVE_MODE": "private",
    "EMAIL_FROM": "FROM_EMAIL"
  }
}
```

Replace `FROM_EMAIL` with a verified sender address on your domain (for example, `noreply@example.com`).

3. Redeploy with `npx wrangler deploy`.

### Option 3: Custom `EmailSender` adapter

To integrate another email provider, implement the `EmailSender` interface from `@kinloom/core` and pass it into `createCloudflareWorker({ siteConfig, emailSender })`. An explicit `emailSender` option takes precedence over both `RESEND_API_KEY` and `SEND_EMAIL`.

When neither `options.emailSender`, `RESEND_API_KEY`, nor `SEND_EMAIL` is configured, `GET /api/auth/me` returns `authProviders.magicLink: false`, `GET /api/admin/system` reports `auth_methods.magic_link: false`, the sign-in gate hides the email form, and Site Administration and the Share dialog hide direct welcome and invite email controls.

<!-- kinloom-section id=dynamic-og-worker-rasterizer kind=configuration keywords=dynamicOg,og-resvg,wasm,resvg,open-graph,png,bundle-size,workers,self-update,variants,pwa,icons,favicon -->
## Enable dynamic Open Graph PNG cards on Cloudflare Workers

The default `@kinloom/worker` entrypoint and standard release artifact (`kinloom-worker-vX.Y.Z.mjs`) exclude `@resvg/resvg-wasm` (~2.4 MiB raw / ~0.91 MiB gzipped) and embedded TrueType fonts (~220 KiB raw / ~114 KiB gzipped) so archives with `brand.dynamicOg: false` stay lean (~0.26 MiB gzipped total). When `ogImageRasterizer` is omitted, `/og/*.png` routes fall back to `/og-default.png` and include the `x-kinloom-og-fallback: missing-rasterizer` response header.

To enable on-demand `1200x630` PNG rasterization on Cloudflare Workers, set `brand.dynamicOg: true` in `kinloom.config.yaml` and wire the opt-in `@kinloom/worker/og-resvg` subpath export in `src/worker.ts`:

```ts kinloom-check
import { parseKinloomConfig } from '@kinloom/core';
import { createCloudflareWorker } from '@kinloom/worker';
import { createResvgOgImageRasterizer } from '@kinloom/worker/og-resvg';

const siteConfig = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
  },
  brand: { dynamicOg: true },
});

export default createCloudflareWorker({
  siteConfig,
  ogImageRasterizer: createResvgOgImageRasterizer(),
});
```

`@kinloom/worker/og-resvg` statically imports `@resvg/resvg-wasm/index_bg.wasm` as a pre-compiled `WebAssembly.Module` for Wrangler and Miniflare (`workerd`) with zero Node.js filesystem dependencies. Each GitHub Release publishes both the `standard` (`kinloom-worker-vX.Y.Z.mjs`) and `dynamic-og` (`kinloom-worker-dynamic-og-vX.Y.Z.mjs` plus `kinloom-resvg-vX.Y.Z.wasm`) variants. During Admin Panel or scheduled self-updates, `CloudflareWorkersSelfUpdateAdapter` selects the `dynamic-og` variant automatically when `brand.dynamicOg: true` is active, refuses to downgrade to the standard variant if a release omits `dynamic-og` metadata, and switches back to the standard variant if `brand.dynamicOg` is later set to `false`.

The `dynamic-og` Worker bundle totals ~1.28 MiB gzipped (within the 3 MiB Cloudflare Workers Free Tier compressed upload limit). Public cards are cached by archive revision and brand hash in Cloudflare `caches.default` and R2 (`compiled/og/`), while uncached WASM rasterization can exceed the Free Tier 10 ms CPU limit, so Cloudflare Workers Paid is recommended when enabling `brand.dynamicOg: true`.

### Runtime PWA raster icon fallbacks

`createPublicPwaRouteHandler` and `buildPublicPwaRasterFallbackResponse` in `packages/server/src/http/routes/pwaRoutes.ts` also use `ogImageRasterizer` to rasterize missing `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/apple-touch-icon.png`, and `/favicon.ico` assets at runtime when they are absent from `ASSETS`. Generated icon bytes are cached under `pwa/v1/<kind>-<brandHash>.<format>` (through `ogImageCache`) and served unauthenticated even when `ARCHIVE_MODE=private`. When both `ASSETS` and `ogImageRasterizer` omit an icon (or rasterization fails), requests return HTTP `404` with `cache-control: no-store`.

<!-- kinloom-section id=static-prerender-config kind=configuration keywords=prerender-static,base-url,canonical-origin,github-pages,subpath,open-graph -->
## Configure static pre-rendering and GitHub Pages subpaths

Static GitHub Pages archives use `kinloom prerender-static` after `vite build` to rewrite route `<head>` tags (`<title>`, `<meta name="description">`, `<link rel="canonical">`, Open Graph, Twitter, RSS autodiscovery `<link rel="alternate" type="application/rss+xml">` links when a static podcast feed is emitted, and XSS-safe Schema.org `<script type="application/ld+json">` tags built via `buildRouteJsonLd`) and rasterize `1200x630` PNG preview cards under `dist/og/`. `buildRouteJsonLd` emits `Person` JSON-LD for confirmed-deceased people, `Place` JSON-LD for public places, `Article` JSON-LD for public stories, `Recipe` JSON-LD for public heirloom recipes, `Book` JSON-LD for `/books`, `PodcastSeries` JSON-LD for public `/podcast` routes with eligible non-living episodes, `DigitalDocument` JSON-LD for public reading documents, and `WebSite` JSON-LD for directory routes or any redacted record. Static pre-rendering also emits `dist/evidence/<source_id>/index.html` document reader shells (with `dist/og/evidence-<source_id>.png` cards) and, when `canonicalOrigin` is set, static `dist/calendar.ics` and `dist/podcast.xml` feeds (plus `dist/podcast/` artwork, chapters, and transcripts).

| Flag or variable | Default | Description |
| --- | --- | --- |
| `--dist <dir>` | `dist` | Built Vite output directory containing `index.html`. |
| `--data <dir>` | Auto-detect `dist/data/archive.json` or `./data` | YAML data directory compiled in `public` mode via `compileArchive` and `applyPrivacyFilter`. |
| `--config <path>` | Auto-detect `./kinloom.config.yaml` or `<data>/kinloom.config.yaml` | Archive configuration file supplying site title, brand colors, privacy cutoff, and optional `site.canonicalUrl`. |
| `--base-url <path>` / `VITE_BASE_PATH` | `site.canonicalUrl` path or `/` | Deployment base path normalized with leading and trailing slashes (for example, `/` or `/kinloom/`) without duplicate slashes. |
| `--canonical-origin <url>` / `VITE_CANONICAL_ORIGIN` | `site.canonicalUrl` origin | Public `http://` or `https://` origin used to emit absolute `<link rel="canonical">`, `og:url`, `og:image`, JSON-LD `url`, RSS autodiscovery links, `dist/sitemap.xml`, `dist/robots.txt`, `dist/calendar.ics`, and `dist/podcast.xml`. |
| `--reference-year <year>` | `privacy.referenceYear` or current UTC year | Reference year used to evaluate living-person cutoff rules. |
| `--json` | Off | Prints structured JSON counts (including `readingRoutesWritten`) and `sitemapWritten`, `robotsWritten`, `calendarFeedWritten`, and `podcastFeedWritten` flags for CI verification scripts. |

When `site.canonicalUrl` is set in `kinloom.config.yaml` (for example, `https://archive.example.com/kinloom`), `kinloom prerender-static` derives both the default origin and base path automatically unless overridden by `--canonical-origin`, `--base-url`, `VITE_CANONICAL_ORIGIN`, or `VITE_BASE_PATH`. Emitting `dist/sitemap.xml`, `dist/robots.txt`, `dist/calendar.ics`, and `dist/podcast.xml` requires a valid `http://` or `https://` `canonicalOrigin` (via `--canonical-origin`, `VITE_CANONICAL_ORIGIN`, or `site.canonicalUrl`); if omitted, `kinloom prerender-static` skips those files and reports `sitemapWritten: false`, `robotsWritten: false`, `calendarFeedWritten: false`, and `podcastFeedWritten: false` in `--json` output.

<!-- kinloom-section id=optional-plugins-and-settings kind=configuration keywords=plugins,observability,plugin-settings,open-finance,book-publishing,recipes,audio,pronunciation,mcp,webmcp,ai-assistants,weekly-digest -->
## Enable optional built-in plugins and runtime settings

Every optional Kinloom plugin is disabled by default so unconfigured archives expose zero extra routes, scripts, or UI controls. Register plugins in `createCloudflareWorker` and `<KinloomApp />`, then go to `/admin` > **Plugins & Publishing** to manage runtime settings and write-only API keys.

- **AI Assistants (Remote MCP and browser WebMCP):** Enable `createMcpServerPlugin()` (`kinloom-mcp-server`) for stateless read-only `/mcp` access with built-in OAuth 2.1, scoped `klm_` bearer tokens, and `/ai-assistants` setup instructions, and optionally register `createWebMcpPlugin()` (`kinloom-webmcp-ui`) for in-browser `document.modelContext` tools. See [AI assistants (Remote MCP and browser WebMCP)](../ai-assistants.md).
- **Workers Observability and Page Visit Stats:** Enable `createWorkersObservabilityPlugin()` and `createPageVisitStatsPlugin()` (`0005_page_visit_stats.sql`) for privacy-safe JSON request logs, `Server-Timing`, and aggregate visit counts. See [Cloudflare Workers observability](../observability.md).
- **Declarative Plugin Settings (`settingsSchema`):** Non-secret plugin settings persist in `plugin_settings`, while write-only secrets persist in `plugin_setting_secrets` (`0004_plugin_settings.sql`). See [Declarative plugin settings schema](../plugin-settings.md).
- **Open Finance and Donations:** Publish a hosting cost ledger and allowlisted donation links with `createOpenFinancePlugin()`. See [Open Finance plugin](../open-finance.md).
- **Hardcover Book Publishing:** Compile landscape hardcover interior and cover PDFs with `createBookPublishingServerPlugin()`, `createBookPublishingPlugin()`, and `createBookPublishingCliPlugin()`. Bind `"browser": { "binding": "BROWSER" }` with `compatibility_date >= "2026-03-24"` in `wrangler.jsonc`. See [Book publishing plugin](../book-publishing.md) and [Wire `bookBackendFactory` in a self-hosted Worker](../book-publishing.md#wire-bookbackendfactory-in-a-self-hosted-worker) for scheduled GitHub Actions builds in custom self-hosted Workers.
- **Weekly Family Updates:** Register `createWeeklyDigestPlugin()` from `@kinloom/server` (`kinloom-weekly-digest`) and `createWeeklyDigestPlugin()` from `@kinloom/ui` (`kinloom-weekly-digest-ui`) with an hourly cron trigger (`"crons": ["0 * * * *"]`) for opt-in weekly email summaries, member enrollment controls, and RFC 8058 one-click unsubscribe. See [Weekly Family Updates Email](../weekly-digest.md).
- **Family Recipes:** Enable `createRecipesServerPlugin()` and `createRecipesUiPlugin()` to add `/recipes` and ancestor-linked recipe cards, then run `npx kinloom migrate --remote --plugin-migrations ./migrations/plugins`.
- **Pronunciation Guide:** Register `createPronunciationPlugin()` to configure Gemini, OpenAI-compatible GPU speech, or Chirp 3 HD TTS backends in `/admin`. For self-hosted GPU TTS, see [Colab GPU TTS](../colab-gpu-tts.md).
- **Narrative Audio:** Register `createNarrativeAudioPlugin()` in `@kinloom/ui` to attach inline audio narration players generated with `npx kinloom narrative-audio`.

## Related topics

- [Install and deploy a Kinloom archive](./installation.md): Prerequisites, Cloudflare Free vs. Paid limits, 3-Step Quickstart, and post-installation verification.
- [Access control and living-person privacy](./access-and-privacy.md): Roles, invites, private vs. public modes, and privacy audits.
- [Operations, backups, and upgrades](./operations.md): Syncing YAML and media, automated backups, disaster recovery, and lockstep upgrades.
- [Troubleshooting and diagnostics](./troubleshooting.md): Reading `/admin` System Diagnostics and resolving HTTP and CLI errors.
- [AI assistants (Remote MCP and browser WebMCP)](../ai-assistants.md): Visitor setup at `/ai-assistants`, built-in OAuth 2.1, `klm_` bearer tokens, and browser WebMCP.

## Troubleshooting

Stream live Worker logs with `npx wrangler tail` to inspect authentication, binding, or email delivery errors in real time:

```bash
npx wrangler tail
```

- **"503 AUTH_PROVIDER_UNCONFIGURED"**: Either `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET` is missing. Set both with `npx wrangler secret put` and redeploy with `npx wrangler deploy`.
- **"400 INVALID_OAUTH_STATE"**: Sign-in started on one hostname (such as `*.workers.dev`) and returned on a custom domain, or more than 10 minutes elapsed. Confirm your Google Cloud Console redirect URI matches `https://archive.example.com/api/auth/google/callback` and retry sign-in.
- **"502 EMAIL_RECIPIENT_NOT_ALLOWED"** (`"E_RECIPIENT_PLAN_RESTRICTED"`): Your account is on the Cloudflare Workers Free plan, which restricts `SEND_EMAIL` to verified account addresses, or Resend rejected the recipient because your sending domain is unverified. Configure `RESEND_API_KEY` with a verified `EMAIL_FROM` domain (works on Cloudflare Workers Free), upgrade to Workers Paid for `SEND_EMAIL`, or configure a custom HTTP `EmailSender` adapter.
- **"503 EMAIL_SENDER_UNCONFIGURED"**: None of `RESEND_API_KEY` (with `EMAIL_FROM`), a `SEND_EMAIL` binding in `wrangler.jsonc`, or a custom `emailSender` in `src/worker.ts` is configured. Add one and redeploy.
- **"Cannot read properties of undefined (reading 'prepare')"**: The D1 `binding` in `wrangler.jsonc` was renamed from `"DB"`. Restore `"binding": "DB"` while keeping your custom `database_name`, then redeploy.

# Archival landscape hardcover book publishing (opt-in plugin)

Kinloom includes an optional, strictly **off-by-default** book publishing plugin across `@kinloom/server`, `@kinloom/ui`, and `@kinloom/cli`. It compiles a family archive into print-ready landscape hardcover interior and wraparound cover PDFs while enforcing living-person privacy redaction before rendering or uploading. Print-on-demand fulfillment runs through an adapter-agnostic `BookPublisherProvider` port with a built-in **Lulu Print API** adapter and a deterministic offline **Mock** adapter.

Default unconfigured Kinloom sites expose zero book publishing routes, zero print UI buttons, and zero book or publisher coupling inside `@kinloom/core`.

## Register the book publishing plugin

Enable the plugin independently across your server, Admin UI, and CLI entrypoints.

### Server plugin (`@kinloom/server`)

Register `createBookPublishingServerPlugin()` in your server `ports.plugins` array:

```ts
import {
  createBookPublishingServerPlugin,
  createKinloomServer,
} from '@kinloom/server';

const server = createKinloomServer({
  siteConfig,
  sessionSecret,
  ports: {
    ...ports,
    plugins: [
      createBookPublishingServerPlugin({
        defaultProvider: 'mock',
        defaultEnvironment: 'sandbox',
        defaultTrimPreset: 'us-letter-landscape',
        defaultBinding: 'hardcover-casewrap-glossy',
      }),
    ],
  },
});
```

If you want to keep the plugin registered in code while turning it off, pass `{ enabled: false }` to return an inert disabled plugin with zero routes and zero `settingsSchema`. Once you save Lulu credentials in Admin Plugin Settings, switch `defaultProvider` to `'lulu'`.

### Admin UI plugin (`@kinloom/ui`)

Register `createBookPublishingPlugin()` in the `plugins` prop of `<KinloomApp />`:

```tsx
import { createBookPublishingPlugin, KinloomApp } from '@kinloom/ui';

<KinloomApp
  dataSource={dataSource}
  siteConfig={siteConfig}
  plugins={[createBookPublishingPlugin()]}
/>;
```

Admin configuration and build controls render strictly inside `AdminSettingsShell` (`slots.adminSettings`) when `capabilities.canManageSite` is `true`. When `createBookPublishingPlugin()` is registered, the `/books` Family Book showcase route, top-bar/mobile/footer navigation link (`navMinRole: 'public'`), and homepage `IndexBookWidget` (`showIndexWidget: true`) are enabled by default. Restrict navigation visibility with `navMinRole`, hide the homepage strip with `showIndexWidget: false`, or pass `{ enabled: false }` to disable all routes and slots.

### CLI plugin (`@kinloom/cli`)

Enable `createBookPublishingCliPlugin()` through a site extension (`extensions/book-publishing/cli.mjs`) or the `plugins` array in `kinloom.config.yaml`:

```js
// extensions/book-publishing/cli.mjs
import { createBookPublishingCliPlugin } from '@kinloom/cli';

export default createBookPublishingCliPlugin();
```

## Run local CLI PDF export and print-on-demand commands

Once registered, the `kinloom book` command provides five subcommands: `build`, `quote`, `submit`, `status`, and `publish`.

Build print-ready landscape `interior.pdf`, `cover.pdf`, HTML previews, and `prepress-report.json`:

```bash
npx kinloom book build \
    --out ./dist-book \
    --trim us-letter-landscape \
    --binding hardcover-casewrap-glossy \
    --edition public
```

Estimate hardcover manufacturing, shipping, and tax costs with the offline mock or Lulu sandbox/production adapter:

```bash
npx kinloom book quote \
    --pages 120 \
    --qty 2 \
    --country US \
    --postal 62701 \
    --shipping ground \
    --provider mock
```

Validate generated PDFs and dry-run print-on-demand submission without placing an external order:

```bash
npx kinloom book submit \
    --dir ./dist-book \
    --address-file ./shipping.json \
    --dry-run
```

Submit to the Lulu sandbox (or pass `--production --confirm-production` for a live paid order):

```bash
npx kinloom book submit \
    --dir ./dist-book \
    --address-file ./shipping.json \
    --provider lulu \
    --sandbox \
    --interior-url https://archive.example.com/api/plugins/book-publishing/artifacts/ARTIFACT_TOKEN_INTERIOR \
    --cover-url https://archive.example.com/api/plugins/book-publishing/artifacts/ARTIFACT_TOKEN_COVER
```

Replace the following:

- `ARTIFACT_TOKEN_INTERIOR`: Signed capability token for the compiled interior PDF.
- `ARTIFACT_TOKEN_COVER`: Signed capability token for the compiled wraparound cover PDF.

Poll print job status and carrier tracking links (replace `PRINT_JOB_ID` with the ID returned by `kinloom book submit`):

```bash
npx kinloom book status \
    --job-id PRINT_JOB_ID \
    --provider lulu \
    --sandbox
```

### Swappable PDF renderers (`PdfRendererPort`)

If no explicit `options.pdfRenderer` override is passed, `createBookPublishingServerPlugin()` resolves the active PDF renderer in this order:

1. **Native Cloudflare Workers Browser Run Binding (`createCloudflareBrowserBindingPdfRenderer`, preferred on Workers):** Add `"browser": { "binding": "BROWSER" }` and set `compatibility_date >= "2026-03-24"` in `wrangler.jsonc`. `createCloudflareWorker` wires `env.BROWSER` automatically and calls `env.BROWSER.quickAction('pdf', ...)` directly with zero API token configuration, taking precedence over any stored REST credentials.
2. **Cloudflare Browser Rendering REST API (`createCloudflareBrowserPdfRenderer`):** Used as a fallback when `env.BROWSER` is not bound. Renders the HTML/CSS hardcover book via `POST /accounts/{accountId}/browser-rendering/pdf`. In **Site Administration**, go to **Plugin Settings** > **Archival Book Publishing** and enter **Cloudflare Account ID** (`cloudflare_account_id`) and write-only **Cloudflare Browser Rendering API Token** (`cloudflare_browser_api_token`).
3. **Playwright Chromium (`--renderer playwright` in CLI):** Renders print CSS `@page` HTML via local `playwright-core` when installed.
4. **Deterministic Pure-TS PDF Engine (`createDeterministicPdfRenderer`, CLI default or explicit `pdfRenderer` override):** Runs in Node CLI and isolated tests without a headless browser or native binary dependencies. It stamps exact PDF 1.4 `/MediaBox`, `/BleedBox`, and `/TrimBox` dictionaries.

For automated Typst PDF and EPUB compilation outside the synchronous request path, Kinloom also publishes three dedicated book-backend packages:

- **`@kinloom/book-backend-static`:** Build-time backend that renders Typst PDF and EPUB artifacts during the static site publish pipeline.
- **`@kinloom/book-backend-github-actions`:** Scheduled GitHub Actions backend that polls archive content hashes, compiles Typst PDFs and EPUBs, uploads artifacts to Cloudflare R2, and syncs workflow YAML on package updates.
- **`@kinloom/book-backend-cloudflare-container`:** Managed Cloudflare Containers backend that runs Typst inside a container with health checks, schedule controls, and image synchronization.

## Wire `bookBackendFactory` in a self-hosted Worker

`@kinloom/worker` declares `@kinloom/book-backend-github-actions` as an optional peer dependency so archives that do not use scheduled GitHub Actions book builds avoid bundling it. Prebuilt release bundles generated by `scripts/package-worker-release.mjs` wire `bookBackendFactory` automatically for both standard and `dynamic-og` variants. Custom self-hosted Worker entrypoints must install the optional peer dependency and pass `bookBackendFactory` explicitly through `SelfHostedWorkerOverrides`; omitting `bookBackendFactory` leaves scheduled GitHub Actions book builds inactive.

Install the optional peer dependency in your Worker project:

```bash
npm install @kinloom/book-backend-github-actions
```

### Standard and dynamic Open Graph Worker entrypoints

Pass `bookBackendFactory` to `createSelfHostedCloudflareWorker` from `@kinloom/worker/self-hosted` and return `createGitHubActionsBookBackend(...)` when both `github.owner` and `github.repo` are configured:

```ts
import { createGitHubActionsBookBackend } from '@kinloom/book-backend-github-actions';
import { createSelfHostedCloudflareWorker } from '@kinloom/worker/self-hosted';

export default createSelfHostedCloudflareWorker({
  bookBackendFactory: ({ github, fetchImpl }) => {
    if (!github.owner || !github.repo) {
      return null;
    }
    return createGitHubActionsBookBackend({
      owner: github.owner,
      repo: github.repo,
      branch: github.branch,
      ...(github.workflowPath ? { workflowPath: github.workflowPath } : {}),
      githubToken: github.githubToken,
      ciPublishTokenConfigured: github.ciPublishTokenConfigured,
      fetchImpl,
    });
  },
});
```

If your deployment renders dynamic Open Graph cards with `@kinloom/worker/self-hosted-dynamic-og`, `createSelfHostedDynamicOgCloudflareWorker` accepts the same `SelfHostedWorkerOverrides` object, so the identical `bookBackendFactory` callback works in both entrypoints.

### `SelfHostedBookBackendFactoryParams` contract and setting precedence

When the book publishing plugin is enabled, `@kinloom/worker` invokes `bookBackendFactory(params)` with `SelfHostedBookBackendFactoryParams` (`settings`, `secrets`, `env`, `github`, and `fetchImpl`). The `github` object (`SelfHostedBookBackendGitHubConfig`) merges Admin Plugin Settings over Worker environment variables in this order:

| `github` field | Admin Plugin Setting (higher priority) | Worker environment variable fallback | Default / normalization |
| --- | --- | --- | --- |
| `github.owner` | `github_owner` | `BOOK_GITHUB_OWNER` | `""` (return `null` when empty) |
| `github.repo` | `github_repo` | `BOOK_GITHUB_REPO` | `""` (return `null` when empty) |
| `github.branch` | `github_branch` | `BOOK_GITHUB_BRANCH` | `"main"` |
| `github.workflowPath` | — | `BOOK_GITHUB_WORKFLOW_FILE` | Omitted when unset; bare filenames normalize to `.github/workflows/<filename>` |
| `github.githubToken` | `github_token` (secret) | `BOOK_GITHUB_TOKEN` | `null` |
| `github.ciPublishTokenConfigured` | `book_ci_publish_token` (secret) | `BOOK_CI_PUBLISH_TOKEN` | `true` if either token is non-empty, otherwise `false` |

Forward `fetchImpl` from `SelfHostedBookBackendFactoryParams` to `createGitHubActionsBookBackend` so custom fetch adapters and test doubles work consistently across HTTP requests and `scheduled()` runs.

## Publish Kindle-ready multi-volume EPUB editions

Use `kinloom book publish` to build Portrait PDF, Landscape PDF, and Kindle-ready EPUB 3.0 editions from the same Book IR and upload them to R2. Small and medium archives publish as a single `book.epub` file. Larger archives split automatically into balanced volumes (`book-vol-01.epub`, `book-vol-02.epub`, and so on) so every volume fits under Amazon's 50 MB Send to Kindle app limit.

```bash
npx kinloom book publish \
    --repo ./my-family-archive \
    --media-dir ./my-family-archive/media \
    --out ./dist-book-publish \
    --formats portrait-pdf,landscape-pdf,epub \
    --epub-max-mb 45 \
    --epub-image-max-px 1000 \
    --epub-image-quality 75
```

### E-reader optimization and Kindle compatibility flags

- **`--epub-max-mb <number>` (default `45`):** Sets the maximum size per EPUB volume in MiB. The 45 MiB default stays safely below the 50 MB Send to Kindle app ceiling. Lower this flag (for example to `15`) if readers send files over email providers with smaller attachment caps.
- **`--epub-image-max-px <number>` (default `1000`):** Caps the longest edge of embedded EPUB photos and scans in pixels while leaving print PDF images untouched.
- **`--epub-image-quality <number>` (default `75`):** Sets baseline sRGB JPEG quality (`30` to `95`) for embedded EPUB raster images.
- **`--media-dir <dir>`:** Overrides the local media directory when compiling from `--repo`.

During EPUB packaging, Kinloom converts WebP and photographic PNG assets into baseline sRGB JPEG images flattened onto archival cream (`#FCF9F2`), strips EXIF metadata, deduplicates identical image hashes, rasterizes SVG charts into crisp PNG plates, and builds 1000 × 1600 JPEG shelf covers. Every endnote uses `<aside epub:type="footnote">` with bidirectional links for Kindle pop-up footnotes, and stylesheets use `currentColor` so text and plates stay readable in e-ink dark mode.

### Multi-volume splitting and `.zip` box-set downloads

When an archive splits into two or more EPUB volumes, Kinloom keeps spouse pairs together, rewrites cross-volume relative links into text references (such as `(Vol. 2, no. 42)`), writes EPUB 3 series metadata with Arabic volume numerals (`Vol. 1 of 3`), and runs a fail-closed package check before upload. It also packages an optional `epub-bundle` `.zip` archive (stored uncompressed with a plain-text `READ-ME.txt`) so desktop readers can save every volume at once.

On `/books`, Kinloom lists individual **Volume 1** through **Volume N** `.epub` download buttons first and places **Download All Volumes (.zip)** as a secondary button underneath. Readers must unzip the `.zip` file on a computer or in Files first because Send to Kindle rejects `.zip` uploads.

### Optional Family Kitchen recipe chapter (EPUB)

Hosted admin EPUB compilation supports an optional **Include Family Kitchen Recipe Chapter (EPUB)** setting (`include_heirloom_recipes`, default `false`). When enabled and **Family Recipe Sharing** is active, `loadHeirloomRecipesForBook()` loads up to `150` recipes (`MAX_COOKBOOK_RECIPES`) and appends a privacy-checked **Family Kitchen** chapter to compiled EPUB 3.0 Family Books (`memberCompileEpub.ts`). This setting applies to EPUB Family Book builds only and does not add a recipe chapter to hosted PDF Family Books.

## Configure Lulu Print API credentials

Lulu Print API provides a free sandbox at `https://api.sandbox.lulu.com` and production fulfillment at `https://api.lulu.com` using OAuth2 `client_credentials` authentication and `Lulu-HMAC-SHA256` webhook signing.

### Admin Plugin Settings (recommended for hosted sites)

`createBookPublishingServerPlugin()` declares a [declarative plugin settings schema](plugin-settings.md) rendered automatically in **Site Administration**:

- **Non-secret configuration:** `publisher_provider` (`mock` or `lulu`), `environment` (`sandbox` or `production`), `default_trim_preset`, `default_binding`, `default_paper_stock`, `default_shipping_level`, `contact_email`, `include_heirloom_recipes` (boolean, default `false`; appends up to `MAX_COOKBOOK_RECIPES` = `150` privacy-checked heirloom recipes as a **Family Kitchen** chapter to compiled EPUB Family Books when **Family Recipe Sharing** is active), and `cloudflare_account_id` (optional fallback when `env.BROWSER` is not bound).
- **Write-only masked secrets (`{ type: 'string', secret: true }`):** `lulu_client_id`, `lulu_client_secret`, `lulu_webhook_secret`, and `cloudflare_browser_api_token` (optional fallback when `env.BROWSER` is not bound).

All secrets are stored isolated in `plugin_setting_secrets`, masked in the Admin UI, preserved on partial saves, and never echoed in `GET /api/admin/plugin-settings`, diagnostics, or HTML responses.

### Environment variables for CLI commands

If you run `kinloom book quote`, `kinloom book submit`, or `kinloom book status` locally against Lulu, export your credentials before invoking the CLI:

```bash
export KINLOOM_LULU_CLIENT_ID="LULU_CLIENT_ID"
export KINLOOM_LULU_CLIENT_SECRET="LULU_CLIENT_SECRET"
export KINLOOM_LULU_WEBHOOK_SECRET="LULU_WEBHOOK_SECRET"
```

Replace the following:

- `LULU_CLIENT_ID`: Your Lulu API OAuth2 client key.
- `LULU_CLIENT_SECRET`: Your Lulu API OAuth2 client secret.
- `LULU_WEBHOOK_SECRET`: Your Lulu HMAC-SHA256 webhook signing secret.

## Prepress and hardcover geometry specifications

| Trim preset | Trim size (in) | Trim size (mm) | Full-bleed canvas (in) | Lulu Casewrap SKU (80# Glossy) | Description |
| --- | --- | --- | --- | --- | --- |
| `us-letter-landscape` | `11.00 × 8.50` | `279.40 × 215.90` | `11.25 × 8.75` (`810 × 630 pt`) | `1100X0850.FC.PRE.CW.080CW444.GXX` | Standard U.S. letter landscape hardcover. |
| `a4-landscape` | `11.69 × 8.27` | `297.00 × 210.00` | `11.94 × 8.52` (`859.68 × 613.44 pt`) | `1169X0827.FC.PRE.CW.080CW444.GXX` | International ISO A4 landscape hardcover. |
| `photo-10x8-landscape` | `10.00 × 8.00` | `254.00 × 203.20` | `10.25 × 8.25` (`738 × 594 pt`) | `1000X0800.FC.PRE.CW.080CW444.GXX` | Wide photo-book format for portrait-heavy archives. |
| `small-9x7-landscape` | `9.00 × 7.00` | `228.60 × 177.80` | `9.25 × 7.25` (`666 × 522 pt`) | `0900X0700.FC.PRE.CW.080CW444.GXX` | Compact landscape hardcover for single-branch volumes. |

- **Bleed and TrimBox:** `0.125 in` (`9 pt`) bleed on all four sides. Printer crop marks are omitted by default for print-on-demand compliance (`--proof-marks` is strictly for local home-printer proofing).
- **Safety margin and dynamic inside gutter:** `0.50 in` outer safety margin; inside binding gutter scales from `0.625 in` (24–150 pages) up to `1.000 in` (501–800 pages).
- **Even-page and minimum length enforcement:** Hardcover casewrap requires an even page count between `24` and `800`. Shorter books pad to 24 pages with ruled **Family Notes & Provenance Ledger** leaves, and odd page counts append one blank verso leaf. Books exceeding 800 pages fail fast with volume-splitting guidance (`--branch` or `--root-person`).
- **Wraparound cover and spine rules:** Reserves a `0.75 in` board wrap allowance on all four outer edges and verifies stepped Casewrap spine widths against `POST /cover-dimensions/`. Spine typography omits automatically below `80` pages (`0.375 in` minimum), and the lower-right back cover keeps an unobstructed `2.00 × 1.25 in` barcode safe zone.
- **300 DPI raster audit:** Embedded images below `300 DPI` emit warnings (`200–299 DPI` amber warning; `< 200 DPI` low-resolution warning with recommended shrunk frame dimensions, blocking under `--strict-prepress`).

## Living-person privacy and access guarantees

Every compilation (HTML preview, local PDF, server download, and print-on-demand submission) passes through `runBookPrivacyGate()`, backed by `applyPrivacyFilter`, `filterMediaForPrivacy`, and `filterNarrativesForPrivacy` from `@kinloom/core`:

1. **Default Public Redacted Edition (`edition: 'public'`):** Excludes every living person's profile and kinship edges, strips living portraits and private media, and scrubs living names from narratives, events, captions, place summaries, and dedications. It fails closed (`BOOK_PRIVACY_REVIEW_REQUIRED`) on unresolved living-name review flags unless explicitly acknowledged.
2. **Explicit Private Family Edition (`edition: 'private'`):** Blocked unless the operator explicitly passes `--edition private --include-living` in CLI or selects the warning checkbox in the Admin UI. Stamps `"Private Family Edition. Not for Public Distribution."` on the colophon, and `runBookPrivacyGate()` always strips living portraits and living-linked media with no override option.
3. **Expiring capability tokens for print-on-demand delivery:** Generated interior and cover PDFs serve only through HMAC-SHA256 signed, single-artifact, time-limited tokens (`/api/plugins/book-publishing/artifacts/:token`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`). Tokens revoke automatically once the publisher webhook reports `PRODUCTION_READY`, `IN_PRODUCTION`, `SHIPPED`, `REJECTED`, or `CANCELED`.
4. **Admin RBAC and CSRF:** All compile, quote, status, and print-job endpoints require an authenticated `admin` session with matching same-origin CSRF headers. Anonymous callers receive `401`, and non-admin roles or CSRF mismatches receive `403`. Inbound Lulu webhooks verify `Lulu-HMAC-SHA256` against raw request bytes before JSON parsing (`401` on invalid signature).

## Compile inline document strips into book exhibits

When a biography in `data/narratives.yaml` contains standalone `[[media:...]]` directives, `bookIrCompiler.ts` compiles each privacy-safe image strip into an explicit `BookIrInlineExhibit` anchored after its narrative block:

- **Privacy gating:** `resolveInlineMediaStrip()` runs against the Tier 1/Tier 2 privacy-filtered `mediaById` map and fails closed on non-images or media linked to any living person.
- **Exhibit layout selection:** The compiler computes each strip's effective aspect ratio from the source image dimensions (falling back to `0.78`) scaled by any crop box `w / h`, clamped to `[0.45, 6.0]`, and assigns one of three layouts:
  - `panoramic-strip` when the clamped aspect ratio is `>= 2.2`
  - `landscape-card` when the clamped aspect ratio is `>= 1.1` and `< 2.2`
  - `portrait-card` when the clamped aspect ratio is `< 1.1`
- **Placement and overrides:** Strips anchored within the first three narrative blocks place in `opener-main`; later strips place in `continuation`. The compiler passes the resolved caption through `captionOverride` and converts any callout or `@x,y,w,h` crop box into `cropInsetsOverride` via `bboxToBookCropInsets()`.
- **Proof-exhibit deduplication:** Each compiled strip's media ID is added to `explicitStripMediaIds` so duplicate directives for the same media item are skipped and `selectInlineBiographyProofMedia()` excludes those media IDs from automatic biography proof exhibits.
- **Narrow strip crops in Typst:** In `packages/server/src/plugins/bookPublishing/typstEmitter.ts`, `kin-tight-art` clamps both visible width and height fractions to `calc.max(0.04, ...)` so narrow census rows or handwritten signature strips down to `0.04` visible fraction render cleanly without clipping distortion.

## Family Book showcase, inline reader, and sharing

When prebuilt or member-accessible book editions are enabled, visitors can go to `/books` to browse and read ready editions directly in the browser:

- **Inline PDF preview modal:** Selecting **Read in browser** on any prebuilt or compiled interior PDF (or **Preview Cover** on a wraparound cover PDF) opens a lazy-loaded modal with a same-origin `<iframe>` backed by the server's `Content-Disposition: inline`, `X-Frame-Options: SAMEORIGIN`, and `frame-ancestors 'self'` headers. The modal includes an **Open in new tab** fallback and an explicit **Download PDF** action.
- **Cover preview and chapter outline:** Prebuilt artifact entries in `BookPublishedManifestSchema` accept optional privacy-safe same-origin relative `coverPreviewUrl` paths and `chapterSummaries` (`BookPublishedChapterOutlineEntry`) fields. Edition cards render the cover thumbnail inside an archival mat (falling back to a typographic monograph cover labeled for the edition's privacy tier when thumbnails are unavailable) alongside a collapsible chapter outline.
- **Kindle EPUB 3.0 downloads:** Single-volume archives show one primary **Download E-Book (EPUB)** button. Multi-volume archives list individual **Volume 1** through **Volume N** `.epub` buttons first (each under 50 MB for Send to Kindle and Apple Books), followed by a secondary **Download All Volumes (.zip)** button with unzip instructions.
- **Homepage discovery widget:** `IndexBookWidget` renders whenever PDF or EPUB editions are available, listing ready formats (Portrait PDF, Landscape Monograph, and Kindle EPUB 3.0) with an **Explore Family Book** link to `/books`.
- **Sharing, JSON-LD, and Open Graph previews:** Selecting **Share** in the `/books` header banner or top navigation bar opens the share dialog with **Family Book** as the page title. On public archives, `/books` emits Schema.org `Book` JSON-LD (`buildBookJsonLd`) with `workExample` entries for each public edition (private editions suppress manifest-derived fields fail-closed). With `brand.dynamicOg: true`, `/books` rewrites HTML `<head>` metadata to reference `/og/books.png`, which renders book cover art from `coverPreviewUrl` (with automatic vignette-free fallback) and supports `?format=&volume=` edition deep links (for example, `/og/books.png?format=epub&volume=1`); anonymous requests on private archives fall back to generic site metadata and `/og/books.png` returns `403` unless authorized by a signed `ogPreviewKey` token.
- **Public archive manifest edition gate (`isManifestAllowedForSiteMode`):** On public archives, prebuilt book routes fail closed unless `manifest.edition` equals `public`. Status routes withhold `manifest` (`null`) and `publishedContentHash` (`null`), and prebuilt artifact download routes return HTTP `404` (`PREBUILT_ARTIFACT_NOT_FOUND`) for `private` or untagged manifests until a `public` edition is published.

## Related topics

- [Declarative plugin settings schema](plugin-settings.md)
- [Manage access control and living-person privacy](admin/access-and-privacy.md)
- [Kinloom plugin authoring guide](developers/plugin-authoring.md)
- [Cloudflare Workers observability](observability.md)

## Troubleshooting

### Build fails with `BOOK_PRIVACY_REVIEW_REQUIRED`

The public edition detected unresolved living-name review flags in narratives, captions, or event summaries. Run `npx kinloom verify` to inspect each flagged passage, scrub or reword living relatives' names, and re-run `npx kinloom book build`.

### Prepress blocks with `< 200 DPI` image warnings under `--strict-prepress`

One or more embedded photos or scans fall below `200 DPI` at their layout frame size. Replace the affected asset with a higher-resolution scan, reduce the frame size using the dimensions listed in `prepress-report.json`, or omit `--strict-prepress` for a local draft proof.

### Print-on-demand endpoints return `401` or `403`

Confirm that you're signed in as an `admin` account and that requests include a matching same-origin `Origin` header. If inbound Lulu webhooks return `401`, verify that `lulu_webhook_secret` matches your Lulu dashboard signing secret and inspect live Worker logs with `npx wrangler tail`.

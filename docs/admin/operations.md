<!-- kinloom-admin-doc
id: core-operations
title: Operations, Backups, and Upgrades
summary: Syncing local YAML and media, verifying and reconciling bundles, D1 local-before-remote migrations, 3-2-1 backups, disaster recovery, Docker/NAS caveats, and upgrading Kinloom safely.
external_url: https://github.com/Tiberriver256/kinloom/blob/main/docs/admin/operations.md
-->

# Operate, back up, and upgrade a Kinloom archive

Use these runbooks for day-to-day archive synchronization, local-before-remote Cloudflare D1 migrations, 3-2-1 backups, disaster recovery, local Docker hosting caveats, and lockstep `@kinloom/*` upgrades for `Tiberriver256/kinloom` (the open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit).

<!-- kinloom-section id=d1-migrations kind=guide keywords=migrate,d1,local,remote,wrangler,state,schema -->
## Test D1 migrations locally before touching production

Always validate schema changes against a local SQLite database before running `--remote` migrations against your live family archive. `npx wrangler dev` writes local SQLite and R2 emulation state under `.wrangler/state`, which must remain listed in `.gitignore` so local test data is never committed.

Running `kinloom migrate --remote` or `wrangler d1 migrations apply DATABASE_NAME --remote` alters the live family archive permanently. Always pass your Cloudflare `database_name` (not the runtime `binding` such as `DB`) to `wrangler d1` commands, and apply `--remote` migrations immediately before `npx wrangler deploy` so new Worker code never deploys ahead of its schema.

1. Apply and test pending migrations against your local Wrangler database first:

```bash
npx kinloom migrate --local
```

If you run Wrangler migration commands directly instead of `kinloom migrate`, pass `DATABASE_NAME` explicitly:

```bash
npx wrangler d1 migrations apply DATABASE_NAME --local
```

2. Preview pending production migrations without writing to remote D1:

```bash
npx kinloom migrate --remote --dry-run
```

3. Apply pending migrations to production D1 and confirm zero unapplied migrations remain:

```bash
npx kinloom migrate --remote
npx wrangler d1 migrations list DATABASE_NAME --remote
```

Replace the following:

- `DATABASE_NAME`: Your Cloudflare D1 `database_name` from `wrangler.jsonc` (for example `kinloom-archive-db`).

4. Deploy your Worker build immediately after migrations succeed:

```bash
npm run build
npx wrangler deploy
```

<!-- kinloom-section id=sync-yaml-and-media kind=guide keywords=sync,dry-run,media,r2,verify-live,allow-deletes -->
## Sync local YAML and media to production

`kinloom sync` diffs your local `data/*.yaml` files and media directory against the live Cloudflare D1 and R2 archive. It mints short-lived temporary `read_backup` and `write_batch` tokens in D1 through Wrangler, submits chunked patches to `POST /api/batches`, uploads media to R2, refreshes the compiled bundle, and revokes the temporary tokens in a `finally` block.

1. Preview planned entity changes and media uploads without mutating remote D1 or R2:

```bash
npx kinloom sync --dry-run --sync-missing-media
```

2. Apply the sync, upload missing R2 media files referenced in `data/media.yaml`, and verify live `/api/bundle` and uploaded `/media/*` responses:

```bash
npx kinloom sync \
    --sync-missing-media \
    --verify-live \
    -m "chore: Sync archival updates"
```

3. Use targeted sync flags when working with large archives or specific media files:

| Flag | Default | Description |
| --- | --- | --- |
| `-m, --message "<kind>: <title>"` | Required for live sync | Prefixed changeset summary using one of the 5 valid change kinds (`addition`, `story`, `research`, `fix`, or `chore`). Required for non-dry-run syncs unless `--kind` and `--title` are passed. |
| `--kind <kind>` | None | Explicit changeset kind (`addition`, `story`, `research`, `fix`, or `chore`), paired with `--title`. |
| `--title <text>` | None | Changeset title (5-120 characters), paired with `--kind`. |
| `--notes <text>` | None | Optional supplemental changeset notes. |
| `--no-digest` | Off | Excludes synced batches from the weekly family digest. |
| `--types person,event,source` | All types | Restricts the sync to selected entity types in dependency order. |
| `--upload-media PATH` | None | Uploads specific local files (such as `media/scan-01.jpg`) to R2 in parallel. |
| `--chunk-size 25` | `25` | Sets maximum patches per `POST /api/batches` request. |
| `--concurrency 6` | `6` | Sets parallel R2 upload workers. |
| `--site-url https://archive.example.com` | From `wrangler.jsonc` | Overrides the site URL derived from `routes[0].pattern`. |
| `--include-living` / `--exclude-living` | Include (`--include-living`) | Includes living person records in diffing and patching by default; pass `--exclude-living` to skip them. |

### Why deletes require explicit opt-in

By default, `kinloom sync` never soft-deletes remote entities that are absent locally. This protects live web-edited records from accidental deletion when your local checkout is behind production.

- If you want to soft-delete one specific remote entity, pass `--delete narrative:nar_old`.
- If you have reviewed `--dry-run` output and confirmed that all remote-only records should be removed, pass `--allow-deletes`.

<!-- kinloom-section id=validation-and-reconciliation kind=guide keywords=verify,audit,reconcile,bundle,hygiene,verify-live,media,pwa,portrait -->
## Validate local YAML and reconcile the live bundle

Run local verification before every sync and run bundle reconciliation periodically against production.

### Full-archive verification (`kinloom verify`)

Run `kinloom verify` to check all 16 archive invariants locally:

```bash
npx kinloom verify
```

`kinloom verify` checks:

1. Narrative inline citation integrity (zero dangling `src_id` or `med_id` references).
2. Valid place coordinates (`-90..90`, `-180..180`, finite, no `(0, 0)` placeholders).
3. Zero Social Security number patterns across `data/*.yaml`.
4. Dual-mode (`private` and `public`) compilation with zero review flags, zero living leaks, and zero duplicate `residence_spans`.
5. Every file in `data/media.yaml` exists under `archive-media/` or `media/` with no duplicate normalized paths.
6. Public living-name scan across redacted narratives, events without living participants, media captions, and source citations.
7. Tree hygiene diagnostics (excess parents, parent-child chronology anomalies, child marriage, duplicate vital events, placeholder events; warns unless `--strict-hygiene` or `--strict` is set).
8. Pronunciation audit (fails on living leaks; warns on coverage or provenance gaps unless `--strict-pronunciation` or `--strict` is set).
9. External media and audio URL CSP check (flags non-local `audio_url`, `token_audio_urls`, `portrait_url`, or media asset URLs pointing to external hosts while ignoring `sources.yaml` citation URLs; warns unless `--strict-external-media` or `--strict` is set).
10. Tracked binary media check (flags `.mp3`, `.wav`, or `.mp4` files tracked in Git; warns unless `--strict-tracked-media` or `--strict` is set).
11. Brandkit manifest and asset check (warns when `public/site.webmanifest`, `public/favicon-light.svg`, or `public/sw.js` drifts from `kinloom.config.yaml`; fails with `--strict-brandkit` or `--strict`).
12. Extension stylesheet theme-token check (flags hardcoded non-token colors in `extensions/**/*.css` outside `var(...)` fallbacks and `/* kinloom-allow-color */` lines; warns unless `--strict-extension-css` or `--strict` is set).
13. Duplicate entity ID rejection across `data/people.yaml`, `data/places.yaml`, `data/sources.yaml`, `data/events.yaml`, `data/media.yaml`, and `data/narratives.yaml`.
14. Unknown top-level YAML key rejection across all six `data/*.yaml` entity collections against `@kinloom/core` schemas.
15. Portrait and media hygiene audit (fails on non-person `portrait_url`, wrong-person `portrait_url`, or disallowed living `portrait_url`; warns on headstone portraits with real photos available, non-person `family_photo` or `portrait` entries, and multi-person solo portraits unless `--strict-portrait-media` or `--strict` is set; allows a person's own headstone as fallback portrait).
16. Any registered site CLI plugin `verifyChecks`.

To fail CI or pre-sync checks with exit code `1` on warnings, pass `--strict` (which enables all seven individual strict flags plus plugin `strictFailures`), or pass individual strict flags: `--strict-hygiene`, `--strict-pronunciation`, `--strict-external-media`, `--strict-tracked-media`, `--strict-brandkit`, `--strict-extension-css`, and `--strict-portrait-media`.

### Staged research package audit (`kinloom audit`)

Before integrating staged research packages under `research/people/PERSON_ID/patch.json`, run:

```bash
npx kinloom audit --all-staged --pending-only --strict
```

`kinloom audit` runs chronology checks, living-person privacy and SSN scans, uncited prose checks, scan file magic-header checks, dry-run integration, pronunciation checks, cross-package overlap checks, and site plugin `auditChecks`.

### Live bundle reconciliation (`kinloom reconcile`)

Run `kinloom reconcile` to confirm that the cached R2 `compiled/archive.json` bundle served by `GET /api/bundle` matches a fresh full `compileArchive()` build from D1:

```bash
KINLOOM_TOKEN="$KINLOOM_BACKUP_TOKEN" npx kinloom reconcile \
    --site https://archive.example.com \
    --config kinloom.config.yaml
```

The output is similar to the following:

```text
Reconcile OK: remote bundle matches D1 snapshot at revision r412 (0 diffs).
```

Exit code `0` confirms the cached bundle and D1 snapshot match at the current head revision. Exit code `1` prints up to 20 field-level diffs so you can investigate or trigger a recompile.

### Live deployment verification (`kinloom verify-live`)

Run `kinloom verify-live` after deploying to validate a live Cloudflare archive end to end without writing manual `wrangler d1` SQL:

```bash
npx kinloom verify-live \
    --repo . \
    --expect-plugins kinloom-workers-observability,kinloom-pronunciation \
    --browser \
    --check-pwa
```

`kinloom verify-live` runs six checks:

1. **Anonymous privacy gate:** Confirms unauthenticated `GET /api/bundle` returns HTTP `401`.
2. **Authenticated synthetic probe and plugins:** Runs `probe --plugins` (HTML TTFB, security headers, cold and warm `/api/bundle` `304`, R2 media `206` Range, and every plugin listed in `--expect-plugins`).
3. **Live bundle living-person privacy audit:** Verifies `0` living portraits, `0` exact `YYYY-MM-DD` living birth dates, `0` living residence spans, and `0` living media or narratives.
4. **Headless browser smoke (`--browser`):** Redeems an ephemeral viewer invite, loads `/`, and confirms a visible `<h1>`, `0` `pageerror` events, and `0` failed `/assets/*` or `/api/*` requests.
5. **PWA and brandkit assets (`--check-pwa`):** Verifies `/site.webmanifest`, `/sw.js`, `/favicon-light.svg`, `/favicon-dark.svg`, every `icons[].src` entry in `/site.webmanifest` (such as `/icon-192.png`, `/icon-512.png`, and `/icon-maskable-512.png`), `/apple-touch-icon.png`, and `/favicon.ico` (HTTP `200`, valid image `Content-Type` without HTML fallback, and valid PNG or ICO binary signatures), and flags title or accent drift against local `kinloom.config.yaml` when present.
6. **Guaranteed ephemeral D1 cleanup:** Revokes every minted `tmp_cli_*` token and `tmp_inv_*` invite in `finally` and on `SIGINT`/`SIGTERM`, asserting `backupCount === 1` and `remainingTmpCount === 0`.

| Flag | Default | Description |
| --- | --- | --- |
| `--repo <dir>` | Current directory | Archive repository root for Wrangler config lookup. |
| `--url <url>` | From `wrangler` `routes[0].pattern` | Target archive URL override. |
| `--token <secret>` | None | Explicit bearer token (skips ephemeral D1 auth; mutually exclusive with `--with-temp-auth`). |
| `--with-temp-auth` | Auto when `--token` is omitted and Wrangler config exists | Requires ephemeral D1 auth and cleanup. |
| `--expect-plugins <csv>` | None | Comma-separated server plugin IDs required to be active and healthy. |
| `--browser` | Off | Runs headless Playwright smoke check against `/` using an ephemeral viewer invite. |
| `--check-pwa` | Off | Validates manifest, service worker, SVG favicons, binary PNG/ICO icons, and local brandkit parity. |
| `--timeout-ms <ms>` | `15000` | Per-request and per-check timeout in milliseconds (integer `>= 500`). |
| `--json` | Off | Emits a machine-readable JSON verification report. |

`kinloom verify-live` omits raw tokens, invite secrets, and session cookies from both text and JSON reports.

### Portrait and media hygiene audit (`kinloom media audit`)

Run `kinloom media audit` to inspect portrait assignments, mislabeled media items, and obituary descendant coverage across a local archive repository:

```bash
npx kinloom media audit --repo . --strict
```

| Flag | Default | Description |
| --- | --- | --- |
| `--repo <dir>` | Current directory | Archive repository root containing `data/*.yaml`. |
| `--strict` | Off | Exits non-zero on portrait and media hygiene warnings in addition to errors; `obituary_descendant_gap` advisories remain non-blocking. |
| `--json` | Off | Emits a structured JSON report. |

The audit classifies findings into seven categories:

- **Errors (always fail):** `non_person_portrait_url` (non-person `portrait_url`), `portrait_url_person_mismatch` (portrait URL assigned to the wrong person), and `living_portrait_assigned` (disallowed living `portrait_url`).
- **Warnings (fail with `--strict`):** `headstone_portrait_has_real_photo` (headstone portrait used when a real photo is available), `non_person_family_photo` (non-person item labeled `family_photo` or `portrait`), and `multi_person_solo_portrait` (multi-person photo tagged as a solo portrait).
- **Non-blocking advisory:** `obituary_descendant_gap` (modern obituary descendant coverage leads; stays non-blocking even with `--strict`).

Use sibling `kinloom media` subcommands for local media maintenance:

- **`kinloom media dedupe`:** Detects duplicate file paths in `data/media.yaml`, selects a deterministic canonical record per group (or honors repeatable `--prefer <media_id>`), merges metadata, and rewires narrative citations and extension refs (dry-run by default; pass `--apply` to write atomically).
- **`kinloom media optimize <input...> --out-dir <dir>`:** Auto-orients scans from EXIF, strips EXIF metadata, caps the longest edge (`--max-dim`, default `2000`), encodes clean sRGB JPEG (`--quality`, default `88`), computes before-and-after SHA-256 digests, and optionally skips duplicates already present in `--dedup-dir`.

### Static archive pre-rendering (`kinloom prerender-static`)

For static GitHub Pages deployments, run `npm run build` followed by `npx kinloom prerender-static` to clean stale pre-rendered outputs and generate per-route HTML files, `dist/404.html`, `dist/og/*.png` preview cards, `dist/sitemap.xml`, and `dist/robots.txt`:

```bash
VITE_BASE_PATH=/kinloom/ VITE_CANONICAL_ORIGIN=https://archive.example.com \
    npx kinloom prerender-static --dist dist --json
```

Verify these operational invariants before publishing `dist/`:

1. Confirm `skippedLivingPeople` matches your expected living count and zero living-person slugs or IDs appear in `dist/person/`, `dist/og/person/`, `dist/stories/`, `dist/og/story/`, or `dist/sitemap.xml`.
2. Confirm every generated HTML file contains absolute `<link rel="canonical">`, `og:url`, and `og:image` values matching your configured `canonicalOrigin` and `baseUrl` without duplicate slashes.
3. Confirm every generated HTML file contains an XSS-safe `<script type="application/ld+json">` tag from `buildRouteJsonLd` (`WebSite`, `Person`, `Place`, `Article`, `Recipe`, `Book`, `DigitalDocument`, or `PodcastSeries` on static `dist/podcast/index.html` and public server `/podcast` routes) with zero living-person names or attributions.
4. Confirm `dist/sitemap.xml` and `dist/robots.txt` exist when `canonicalOrigin` is set (`sitemapWritten: true`, `robotsWritten: true`), `dist/robots.txt` points `Sitemap:` to your canonical `sitemap.xml` URL, `calendarFeedWritten` and `podcastFeedWritten` reflect whether `dist/calendar.ics` and `dist/podcast.xml` were emitted, and `storyRoutesWritten` plus `recipeRoutesWritten` match your public story and recipe counts.
5. Confirm every PNG under `dist/og/` is `1200x630` and under `300 KB` (cards with oversized photos fall back to vignette-free SVG automatically and report the count in `vignetteFallbacks`).

`--json` prints the structured `PrerenderStaticCommandResult` object for CI assertions:

| Field | Type | Description |
| --- | --- | --- |
| `distDir` | `string` | Resolved output directory path written by the command. |
| `baseUrl` | `string` | Normalized deployment base path (for example, `/` or `/kinloom/`). |
| `canonicalOrigin` | `string \| null` | Validated `http://` or `https://` origin, or `null` when unconfigured. |
| `source` | `'bundle' \| 'yaml'` | Input source used (`dist/data/archive.json` bundle or raw YAML files). |
| `htmlFilesWritten` | `number` | Total HTML shells written (root, `404.html`, top-level views, entities, stories, recipes, and evidence reader shells). |
| `ogImagesWritten` | `number` | Total `1200x630` Open Graph PNG cards written under `dist/og/`. |
| `secondaryRoutesWritten` | `number` | Top-level view shells written (`/tree`, `/map`, `/kinship`, `/places`, `/time`, `/evidence`, `/stories`, and conditional `/books`, `/recipes`, `/podcast`). |
| `storyRoutesWritten` | `number` | Public `/stories/<slug>/index.html` shells written with `Article` JSON-LD. |
| `recipeRoutesWritten` | `number` | Public `/recipes/<slug>/index.html` shells written with `Recipe` JSON-LD. |
| `readingRoutesWritten` | `number` | Public `dist/evidence/<source_id>/index.html` document reader shells with `DigitalDocument` JSON-LD (and `dist/og/evidence-<source_id>.png` cards) written for source reader deep links. |
| `personRoutesWritten` | `number` | Confirmed-deceased `/person/<slug>/index.html` shells written with `Person` JSON-LD. |
| `placeRoutesWritten` | `number` | Non-living-only `/place/<slug>/index.html` shells written with `Place` JSON-LD. |
| `skippedLivingPeople` | `number` | Living or undated people excluded fail-closed from HTML, OG cards, JSON-LD, and sitemaps. |
| `vignetteFallbacks` | `number` | Open Graph cards that fell back to vignette-free SVG to stay under the `300 KB` budget. |
| `sitemapWritten` | `boolean` | `true` when `dist/sitemap.xml` was written (requires a valid `canonicalOrigin`). |
| `robotsWritten` | `boolean` | `true` when `dist/robots.txt` was written (requires a valid `canonicalOrigin`). |
| `calendarFeedWritten` | `boolean` | `true` when `dist/calendar.ics` was written (requires a valid `canonicalOrigin` and at least one deceased-only calendar milestone). |
| `podcastFeedWritten` | `boolean` | `true` when `dist/podcast.xml` and `dist/podcast/` assets were written (requires a valid `canonicalOrigin` and at least one eligible non-living episode). |

<!-- kinloom-section id=welcome-guide kind=guide keywords=welcome-guide,invite-url,qr,pdf,onboarding,no-qr,privacy -->
## Generate a printable family welcome guide

After building your archive (`npm run build`), run `npx kinloom welcome-guide` to generate a self-contained, 2-page Account Sign-Up Guide (offline HTML and printable US Letter PDF) with annotated screenshots for relatives. Generating the guide requires Playwright (`playwright-core`, `playwright`, or `@playwright/test`) with Chromium available locally.

1. Build your archive and generate a printable welcome handout with your site URL, a private family invite link encoded in an inline SVG QR code, and end-to-end verification:

```bash
npm run build
npx kinloom welcome-guide \
    --site-url https://archive.example.com \
    --invite-url "https://archive.example.com/?invite=EXAMPLE_INVITE_TOKEN" \
    --steward "Alex Garcia" \
    --check
```

2. To generate an offline welcome handout without a QR code card, pass `--no-qr` alongside `--check`:

```bash
npx kinloom welcome-guide \
    --site-url https://archive.example.com \
    --no-qr \
    --check
```

### Welcome guide CLI options

| Flag | Default | Description |
| --- | --- | --- |
| `--repo <dir>` | `.` | Archive repository directory. |
| `--dist <dir>` | `<repo>/dist` | Built SPA `dist` directory (falls back to `<repo>/examples/demo/dist` when present). |
| `--out <dir>` | `dist-welcome-guide` | Output directory for the generated HTML, PDF, report, and optional screenshots. |
| `--site-url <url>` | `site.canonicalUrl` from `kinloom.config.yaml` | Display archive URL linked in the guide header (also used for the QR code when `--invite-url` is omitted). |
| `--invite-url <url>` | None | Private family invitation URL linked in the header and encoded in the inline SVG QR code. Must use `http://` or `https://` with no embedded credentials. |
| `--no-qr` | Off (`false`) | Omits the inline SVG QR code card from the guide header. |
| `--steward <name>` | None | Steward contact name printed in the help footer. |
| `--keep-screenshots` | Off (`false`) | Saves individual annotated step PNGs under `<out>/screenshots/`. |
| `--timeout-ms <ms>` | `15000` | Per-step Playwright wait timeout in milliseconds. |
| `--check` | Off (`false`) | Verifies every sign-up control, live submit, confirmation page, privacy guard, and 2-page PDF integrity. |
| `--json` | Off (`false`) | Prints the structured JSON verification report to stdout. |

### Output artifacts and privacy guard

`kinloom welcome-guide` writes the following artifacts under `dist-welcome-guide` (or your `--out` directory):

- `family-welcome-guide.html`: 100% offline single-file HTML with embedded base64 PNG screenshots, zero `<script>` tags, and zero external asset URLs.
- `family-welcome-guide.pdf`: 2-page printable US Letter PDF rendered from the offline HTML.
- `<out>/screenshots/*.png`: Optional individual annotated step PNGs written only when `--keep-screenshots` is passed.
- `welcome-guide-report.json`: Structured verification report with step counts, byte sizes, page count, and privacy checks.

Before writing HTML or PDF files, the command runs a living-person privacy guard across all visible rendered text (including `--invite-url`). If any living person's name from the archive appears in `--invite-url` or rendered guide text, generation fails closed without writing `family-welcome-guide.html` or `family-welcome-guide.pdf` and records the matched names in `livingLeaks`. To keep private credentials out of logs and CI artifacts, `welcome-guide-report.json` records only `inviteUrlEmbedded` and `qrCodeEmbedded` booleans and never writes raw invite URLs or tokens.

<!-- kinloom-section id=automated-backups kind=guide keywords=backup,export-yaml,github-actions,d1-export,r2,rclone,time-travel -->
## Configure a 3-2-1 backup strategy

> **Danger:** A Cloudflare D1 SQL dump contains **only** relational metadata, revision history, Talk comments, member accounts, invites, and plugin tables. It does **not** include uploaded scans, photographs, or oral-history audio stored in your R2 `MEDIA_BUCKET`, and it does not replace deterministic Git-tracked YAML files. Back up all three layers independently—D1 SQL exports, R2 media buckets, and `data/*.yaml` archival exports—following a **3-2-1 backup strategy** (three total copies, across at least two distinct storage media, with at least one offsite cold copy).

### Nightly YAML archival exports (GitHub Actions)

`kinloom init` scaffolds `.github/workflows/backup.yml` (runs daily at `06:00 UTC`) and `.github/workflows/reconcile.yml` (runs weekly on Sundays at `07:00 UTC`).

1. In the Admin Panel (`/admin`), go to **Agent & Backup Tokens** and mint a token with the `read_backup` scope.
2. In your private GitHub repository, go to **Settings** > **Secrets and variables** > **Actions**:
   - Add repository secret `KINLOOM_BACKUP_TOKEN` set to the `klm_` token value.
   - Add repository variable `KINLOOM_SITE_URL` set to `https://archive.example.com`.
3. In your repository, go to **Actions** > **Nightly Archive Backup** and select **Run workflow** once to confirm it writes `data/*.yaml` and `data/.last-backup-revision`.

`kinloom export-yaml --state-file data/.last-backup-revision` sends `If-None-Match` so unchanged nights return HTTP `304 Not Modified` with zero noisy commits.

### Periodic D1 SQL snapshots and operational limits

Export a full D1 SQL snapshot on a regular cadence into encrypted offline storage:

```bash
npx wrangler d1 export DATABASE_NAME \
    --remote \
    --output "kinloom-archive-$(date -u +%Y%m%d).sql"
```

Replace the following:

- `DATABASE_NAME`: Your Cloudflare D1 `database_name` from `wrangler.jsonc` (for example `kinloom-archive-db`).

Plan your backup schedule around all three operational limits of Cloudflare D1 Time Travel and `wrangler d1 export`:

1. **Retention window limit:** Cloudflare D1 Time Travel (`npx wrangler d1 time-travel restore`) retains point-in-time recovery for only **7 days** on the Cloudflare Workers Free plan and **30 days** on the Workers Paid plan inside Cloudflare. Time Travel is not a substitute for off-platform backups.
2. **Request-blocking export lock:** `npx wrangler d1 export DATABASE_NAME --remote --output=backup.sql` **blocks other database requests while running**. Schedule SQL exports during off-peak family hours so editors and readers do not hit timeouts.
3. **Virtual table exclusion:** `npx wrangler d1 export` is **unsupported on databases using virtual tables** (such as SQLite FTS5 virtual tables). If a custom plugin introduces virtual tables, rely on YAML exports plus application-level exports for those tables.

### R2 media bucket backups

Keep an independent copy of `MEDIA_BUCKET` (excluding the rebuildable `compiled/archive.json` cache) using Cloudflare R2 cross-bucket replication or an S3-compatible sync tool such as `rclone`:

```bash
rclone sync r2:BUCKET_NAME/media ./backups/kinloom-media/media
rclone sync r2:BUCKET_NAME/sources ./backups/kinloom-media/sources
```

Replace the following:

- `BUCKET_NAME`: Your Cloudflare R2 `bucket_name` from `wrangler.jsonc` (for example `kinloom-archive-media`).

<!-- kinloom-section id=disaster-recovery kind=guide keywords=restore,recovery,disaster,seed,d1,r2,probe,caution -->
## Execute disaster recovery and restore

Follow this runbook to rebuild an archive from scratch into a fresh D1 database and R2 bucket.

1. Provision fresh Cloudflare resources and update `database_name`, `database_id`, and `bucket_name` in `wrangler.jsonc`:

```bash
npx wrangler d1 create kinloom-archive-db-restored
npx wrangler r2 bucket create kinloom-archive-media-restored
```

2. Re-apply Worker secrets (use only `A-Za-z0-9` or base64 characters without unescaped spaces):

```bash
openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
printf '%s' 'alex@example.com' | npx wrangler secret put BOOTSTRAP_ADMIN_EMAIL
```

If your archive uses Google OAuth, Gemini, or custom email adapters, re-apply `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, or your email API secrets as well.

3. Apply schema migrations to the new database (include `--plugin-migrations ./migrations/plugins` if you manage custom plugin SQL migrations):

```bash
npx kinloom migrate --remote
```

4. Restore database records using one of these two paths:
   - **Full-fidelity restore from a D1 SQL export** (preserves revision history, Talk comments, users, steward reviews, and plugin tables):

```bash
npx wrangler d1 execute kinloom-archive-db-restored \
    --remote \
    --file=./kinloom-archive-20261127.sql
```

   - **Clean entity restore from Git YAML backups** (rebuilds entities and kinship from `data/*.yaml`): deploy the Worker first (`npm run build && npx wrangler deploy`), sign in as `BOOTSTRAP_ADMIN_EMAIL`, mint a `write_batch` token, and run:

```bash
npx kinloom seed \
    --data ./data \
    --config kinloom.config.yaml \
    --site https://archive.example.com \
    --token "$KINLOOM_TOKEN"
```

5. Restore R2 media objects. If restoring from local `archive-media/` or `media/`, run `npx kinloom sync --sync-missing-media --verify-live -m "chore: Restore archive media"`. If restoring from an R2 backup mirror, copy `media/` and `sources/` back into `kinloom-archive-media-restored` with `rclone sync`.

6. Deploy and verify end-to-end health:

```bash
npm run build
npx wrangler deploy
KINLOOM_TOKEN="$KINLOOM_BACKUP_TOKEN" npx kinloom reconcile \
    --site https://archive.example.com \
    --config kinloom.config.yaml
```

In the Admin Panel (`/admin`), go to **Core Application Settings & Diagnostics** and confirm that `repository`, `bundle_cache`, and `media_store` each report `pass`.

### Clean-slate local state resets

All destructive reset commands below are commented out by default so an accidental copy-paste cannot wipe local or container archive data. Uncomment a single line only after confirming you have verified backups.

```bash
# rm -rf .wrangler/state # CAUTION! Deletes all local Wrangler D1 and R2 state
# docker compose down -v # CAUTION! Deletes all local Docker volumes and database data
```

<!-- kinloom-section id=docker-nas-caveats kind=guide keywords=docker,nas,smb,nfs,uid,gid,self-hosting,node -->
## Self-host outside Cloudflare with Docker or a NAS

If you run `@kinloom/server` in a local container or homelab server alongside or instead of Cloudflare Workers, follow three strict host-environment rules to prevent SQLite corruption and permission lockouts:

1. **Use official Docker Engine only:** Install official Docker Engine and run `docker compose` (with a space). Do not use Ubuntu's distro-packaged `docker.io` or legacy standalone `docker-compose` v1 binaries, which ship outdated Compose parsers and storage drivers.
2. **Map host UID and GID explicitly:** Run `id -u` and `id -g` on your host machine and pass matching `PUID` / `PGID` (or `user: "UID:GID"`) values in your container configuration so uploaded media and SQLite write-ahead log (`-wal`) files remain owned by your host user.
3. **Never place SQLite database directories on SMB or NFS shares:** Network file systems (SMB/CIFS and NFS mounts on Synology, TrueNAS, or Unraid) do not reliably enforce POSIX byte-range file locking. Keep SQLite database files on local SSD or NVMe storage, and reserve NAS shares for off-database media backups and encrypted SQL dumps.

<!-- kinloom-section id=upgrade-kinloom kind=guide keywords=upgrade,changelog,versions,migrate,deploy,diagnostics -->
## Upgrade `@kinloom/*` packages safely

All `@kinloom/*` workspace packages release in lockstep. For automated Admin Panel or GitHub Pages updates, see [Automatic updates, Admin Panel upgrades, and rollback](./automatic-updates.md). When upgrading manually from the CLI:

1. In the Admin Panel (`/admin`), go to **Changelogs & What's New** (`GET /api/admin/changelogs`), or review GitHub releases, for any `breaking` or `security` entries affecting your enabled plugins.
2. Update `@kinloom/core`, `@kinloom/server`, `@kinloom/worker`, `@kinloom/ui`, `@kinloom/tokens`, and `@kinloom/cli` to the exact same target version in `package.json`, then run `npm install`.
3. Test migrations locally first, preview remote migrations, and apply them before deploying:

```bash
npx kinloom migrate --local
npx kinloom migrate --remote --dry-run
npx kinloom migrate --remote
```

If your archive manages custom plugin SQL migrations, include `--plugin-migrations ./migrations/plugins`.

4. Rebuild and deploy:

```bash
npm run build
npx wrangler deploy
```

5. In the Admin Panel (`/admin`), go to **Core Application Settings & Diagnostics** and confirm that `core_version`, `server_version`, `worker_version`, and `ui_version` match your target release, `schema_migration_level` shows the latest migration, all health checks report `pass`, and `recent_errors` shows zero new failures. Run `npx kinloom reconcile` to confirm bundle parity.

### Format internal archive upgrade logs

If your family archive tracks custom plugin or theme upgrades in an internal `UPGRADE.md` runbook, list version sections in reverse chronological order (`### Upgrade to X.Y` newest-first) with stable headings, explicit `Affects:` metadata, required intermediate upgrade stops, and unified bug-and-fix entries (update an existing bug note with its fixed patch version rather than splitting the bug and its fix into separate notes).

## Related topics

- [Install and deploy a Kinloom archive](./installation.md)
- [Configure a Kinloom archive](./configuration.md)
- [Manage access control and living-person privacy](./access-and-privacy.md)
- [Automatic updates, Admin Panel upgrades, and rollback](./automatic-updates.md)
- [Troubleshoot a Kinloom archive](./troubleshooting.md)
- [Cloudflare Workers observability](../observability.md)

## Troubleshooting

For full error runbooks and live edge log streaming with `npx wrangler tail`, see [Troubleshoot a Kinloom archive](./troubleshooting.md).

### "500 INTERNAL_ERROR" after deploying an upgrade

- **Symptom:** Requests fail with `"500 INTERNAL_ERROR"` or missing table errors immediately after `npx wrangler deploy`.
- **Cause:** Worker code deployed ahead of pending D1 schema migrations.
- **Resolution:** Run `npx kinloom migrate --remote --dry-run`, apply pending migrations with `npx kinloom migrate --remote`, and confirm zero unapplied migrations remain using `npx wrangler d1 migrations list DATABASE_NAME --remote`.

### "409 OPTIMISTIC_CONFLICT" during `kinloom sync` (exit code `3`)

- **Symptom:** `npx kinloom sync` exits with code `3` and reports `"409 OPTIMISTIC_CONFLICT"`.
- **Cause:** A web editor or another batch modified an entity after your local diff computed `expected_parent_revision_id`.
- **Resolution:** Pull the latest remote state with `npx kinloom export-yaml` and re-run `npx kinloom sync --dry-run` before applying your patch.

### "database is locked" or export timeouts during `wrangler d1 export`

- **Symptom:** Readers or editors experience timeouts while a scheduled SQL backup runs, or a local Docker container logs `"SQLITE_BUSY: database is locked"`.
- **Cause:** `wrangler d1 export --remote` blocks concurrent D1 requests while exporting, or a local SQLite directory is mounted on an SMB/NFS network share.
- **Resolution:** Move scheduled `wrangler d1 export` jobs to off-peak hours on Cloudflare, and move local container SQLite directories onto local SSD/NVMe storage. Stream live Worker logs with `npx wrangler tail` to confirm normal request latency after the export finishes.

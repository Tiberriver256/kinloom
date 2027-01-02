<!-- kinloom-admin-doc
id: core-setup
title: Installation and Deployment
summary: Plain-language Cloudflare Workers/D1/R2 architecture, Free vs. Paid limits, prerequisites, 3-Step Quickstart, post-installation verification, and local development.
external_url: https://github.com/Tiberriver256/kinloom/blob/main/docs/admin/installation.md
-->

# Install and deploy a Kinloom archive

Kinloom (`Tiberriver256/kinloom`) is an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit built with TypeScript, React, and Cloudflare Workers, D1, and R2. This guide walks you through hosting a private family archive on Cloudflare from prerequisites through live verification.

If you prefer an automated setup using the starter template (`templates/starter/`), run `npx kinloom doctor` followed by `npx kinloom setup --mode cloudflare --family "Alder" --admin-email "alex@example.com"`. For complete tables of every configuration key, Worker binding, and secret, see [Configuration reference](./configuration.md).

<!-- kinloom-section id=cloudflare-architecture kind=setup keywords=architecture,workers,d1,r2,mermaid,cloudflare -->
## How Kinloom runs on Cloudflare

Kinloom runs across three managed Cloudflare services, so you do not need to maintain a home server:

- **Cloudflare Workers** runs the Kinloom web application and API endpoints close to your family members.
- **Cloudflare D1** stores structured family-tree records, revisions, user accounts, and invites in a serverless SQLite database.
- **Cloudflare R2** stores uploaded scans, PDFs, oral-history audio files, and the compiled archive cache.

Your home computer does not need to remain turned on after `npx wrangler deploy` finishes. Once deployed, Cloudflare serves the archive continuously over HTTPS, while your private Git repository keeps a local-first YAML backup of your family history.

```mermaid
flowchart LR
    accTitle: Kinloom Cloudflare self-hosting architecture
    accDescr: Family browsers connect over HTTPS to a Cloudflare Worker, which reads and writes structured records in Cloudflare D1 and media files in Cloudflare R2. An administrator deploys updates from a local machine using npx wrangler.

    Browser([Family browser over HTTPS]) --> Worker[Cloudflare Worker: Kinloom app and API]
    Worker --> D1[(Cloudflare D1: SQLite records and auth)]
    Worker --> R2[(Cloudflare R2: scans, audio, and bundle cache)]
    Admin([Administrator terminal: npx wrangler]) -. Deploys code and migrations .-> Worker
    Admin -. Applies SQL schema .-> D1
    Admin -. Syncs local YAML and media .-> R2
```

<!-- kinloom-section id=cloudflare-plans kind=setup keywords=pricing,free,paid,limits,d1,r2,workers -->
## Cloudflare Free and Workers Paid plan limits

Small family archives fit within Cloudflare's Free plan, while larger archives with active family editing or magic-link email delivery to arbitrary addresses benefit from the Workers Paid plan ($5/month base).

> **Warning:** On the Cloudflare Free plan, hitting D1 daily read or write row limits causes database queries to fail outright rather than billing overages. If your family edits or browses the archive heavily, upgrade to the Workers Paid plan before inviting relatives.

| Service limit | Cloudflare Free | Workers Paid ($5/month base) | Description |
| --- | --- | --- | --- |
| Worker bundle size (compressed) | 3 MiB | 10 MiB | Maximum compressed JavaScript bundle size deployed to Workers. |
| D1 database storage cap | 500 MB per database | 10 GB per database | Maximum SQLite database size for entities, revisions, and user accounts. |
| D1 Time Travel retention | 7 days | 30 days | Point-in-time recovery window inside Cloudflare D1. |
| R2 object storage | 10 GB/month free | 10 GB/month free, then metered | Object storage for scans, portraits, and audio with zero egress fees. |
| Cloudflare Email Service (`SEND_EMAIL`) | Verified account addresses only | Arbitrary family email addresses | Recipients permitted for built-in magic-link sign-in emails. |

Check current allowances and overage rates on Cloudflare's live pricing pages before deploying:

- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)

<!-- kinloom-section id=prerequisites kind=setup keywords=node,npm,wrangler,cloudflare,offline,git,tesseract,poppler -->
## Check prerequisites before Step 1

Install and verify these tools before starting the deployment procedure:

- **Node.js 24 or later** and **npm**: Verify your version with `node -v`.
- **Git**: Track your private archive repository and deterministic YAML backups.
- **A Cloudflare account**: Enable Workers, D1, and R2 in the Cloudflare dashboard.
- **Project-local Wrangler CLI**: Kinloom pins `wrangler` in `devDependencies`. Always run commands with `npx wrangler` rather than installing a global `wrangler` binary that can drift out of sync.
- **Optional local media utilities**: Install `tesseract-ocr`, `poppler-utils` (`pdftoppm` and `pdfinfo`), and `ffmpeg` if you run local document OCR or audio workflows.

If you want to preview Kinloom offline before signing in to Cloudflare, `npm run build`, `npx wrangler dev`, and `npx wrangler deploy --dry-run` all run locally without `npx wrangler login`. Authenticate only when you are ready to provision cloud resources:

```bash
npx wrangler login
npx wrangler whoami
```

Keep your family archive in a **private Git repository** separate from the public `Tiberriver256/kinloom` repository. Never commit family YAML files, GEDCOM exports, or personal scans to a public repository.

<!-- kinloom-section id=quickstart-step-1 kind=setup keywords=init,scaffold,quickstart,step-1 -->
## Step 1: Scaffold the archive repository

Create a new private archive directory with `npx @kinloom/cli init`, then install dependencies.

```bash
npx @kinloom/cli init alder-family-archive \
    --family "Alder" \
    --title "Alder Family Archive" \
    --accent "#7A4612"
cd alder-family-archive
npm install
```

The command scaffolds a thin archive repository containing:

- `kinloom.config.yaml`: Site metadata, theme accent colors, branches, lineage sections, map defaults, and privacy rules.
- `wrangler.jsonc`: Cloudflare Worker entrypoint (`src/worker.ts`), static SPA `ASSETS` binding (`run_worker_first: true`), `DB` (D1) binding, `MEDIA_BUCKET` (R2) binding, and `ARCHIVE_MODE: "private"`.
- `data/*.yaml`: Empty starter YAML collections (`people.yaml`, `events.yaml`, `places.yaml`, `sources.yaml`, `kinship.yaml`, `media.yaml`, and `narratives.yaml`).
- `public/`: Starter favicons, app icons, web manifest, service worker, and Open Graph card generated by `kinloom brandkit`.
- `.github/workflows/backup.yml` and `.github/workflows/reconcile.yml`: Nightly YAML snapshot and weekly bundle reconciliation workflows.
- `extensions/README.md`, `biome.json`, and `.gitignore`: Extension guidance, formatting config, and ignore rules keeping `.env`, `.dev.vars`, `.wrangler/`, `dist/`, and `raw-gedcom/` out of Git.

Keep every `@kinloom/*` package (`@kinloom/core`, `@kinloom/server`, `@kinloom/worker`, `@kinloom/ui`, `@kinloom/tokens`, and `@kinloom/cli`) pinned to the same version.

<!-- kinloom-section id=quickstart-step-2 kind=setup keywords=d1,r2,wrangler,bindings,secrets,jurisdiction,step-2 -->
## Step 2: Provision Cloudflare D1 and R2 and populate configuration

Create the D1 SQLite database and R2 media bucket, record their identifiers in `wrangler.jsonc`, and upload the required Worker secrets.

> **Warning:** If you require European Union or regional data residency, pass `--jurisdiction eu` or a `--location` hint when creating the D1 database. Cloudflare D1 jurisdictions cannot be added or changed after database creation.

### Create the D1 database and R2 bucket

Run `npx wrangler d1 create` to provision your database:

```bash
npx wrangler d1 create D1_DATABASE_NAME
```

The output is similar to the following:

```text
Successfully created DB 'alder-archive-db' in region WNAM
Created your new D1 database.

{
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "alder-archive-db",
      "database_id": "00000000-0000-4000-8000-000000000000"
    }
  ]
}
```

Next, create the R2 bucket for scans, portraits, oral-history audio, and the `compiled/archive.json` cache:

```bash
npx wrangler r2 bucket create R2_BUCKET_NAME
```

### Populate `wrangler.jsonc` and Worker secrets

Open `wrangler.jsonc` and paste your `D1_DATABASE_NAME`, `D1_DATABASE_ID`, and `R2_BUCKET_NAME`. Keep `binding` set to `"DB"` and `"MEDIA_BUCKET"`, and keep `migrations_dir` set to `"node_modules/@kinloom/worker/migrations"`:

```jsonc
{
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "D1_DATABASE_NAME",
      "database_id": "D1_DATABASE_ID",
      "migrations_dir": "node_modules/@kinloom/worker/migrations"
    }
  ],
  "r2_buckets": [
    {
      "binding": "MEDIA_BUCKET",
      "bucket_name": "R2_BUCKET_NAME"
    }
  ]
}
```

Replace the following:

- `D1_DATABASE_NAME`: Your Cloudflare D1 database name (for example, `alder-archive-db`).
- `D1_DATABASE_ID`: The UUID printed by `npx wrangler d1 create`.
- `R2_BUCKET_NAME`: Your Cloudflare R2 bucket name (for example, `alder-archive-media`).

Confirm your Worker entrypoint (`src/worker.ts`) exports `createCloudflareWorker`:

```ts
import { createCloudflareWorker } from '@kinloom/worker';
import { siteConfig } from './siteConfig.js';

export default createCloudflareWorker({
  siteConfig,
});
```

Set the two required Cloudflare Worker secrets before your first deploy. Generate `SESSION_SECRET` with safe alphanumeric characters (`A-Za-z0-9`, at least 32 characters; Kinloom enforces a 16-character minimum at startup) and set `BOOTSTRAP_ADMIN_EMAIL` to your administrator email address:

```bash
openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET
printf '%s' 'alex@example.com' | npx wrangler secret put BOOTSTRAP_ADMIN_EMAIL
```

Configure at least one sign-in method (Google OAuth 2.0 or magic-link email) in [Configuration reference](./configuration.md) before signing in to production.

<!-- kinloom-section id=quickstart-step-3 kind=setup keywords=migrate,deploy,d1,sql,step-3 -->
## Step 3: Apply migrations and deploy

Test migrations locally first, then apply them to your remote D1 database right before deploying the Worker so new code never deploys ahead of its schema.

> **Warning:** Passing `--remote` modifies your live production D1 database permanently. Always run `--local` and `--remote --dry-run` before applying remote migrations.

1. Test all 24 core migrations (`0001_initial.sql` through `0024_person_privacy_and_revision_index.sql`) against your local Wrangler SQLite state:

```bash
npx kinloom migrate --local
```

2. Preview pending migrations against your remote D1 database without writing changes:

```bash
npx kinloom migrate --remote --dry-run
```

The output is similar to the following:

```text
Target: remote (alder-archive-db)
Pending core migrations: 24 (0001_initial.sql .. 0024_person_privacy_and_revision_index.sql)
Dry run complete. No changes were written.
```

3. Apply all pending remote migrations idempotently:

```bash
npx kinloom migrate --remote
```

If you enable database-backed plugins (such as Family Recipes), apply their namespaced SQL files from `./migrations/plugins`:

```bash
npx kinloom migrate --remote \
    --plugin-migrations ./migrations/plugins
```

4. Build the React SPA into `dist/` and deploy the Worker:

```bash
npm run build
npx wrangler deploy
```

The output is similar to the following:

```text
Total Upload: 1240.50 KiB / gzip: 342.10 KiB
Uploaded alder-archive (2.41 sec)
Deployed alder-archive triggers (0.85 sec)
  https://alder-archive.example.workers.dev
```

<!-- kinloom-section id=post-install-verification kind=setup keywords=verify,checklist,post-install,r2,privacy,backup -->
## Post-installation verification checklist

Run these five checks immediately after your first deployment to confirm authentication, storage, privacy redaction, and backups work as expected:

1. **Claim the administrator account and check diagnostics:** Sign in to your deployed archive using `BOOTSTRAP_ADMIN_EMAIL`, go to `/admin`, and select **Refresh** in **Core Application Settings & Diagnostics**. Confirm `repository`, `bundle_cache`, and `media_store` report `pass` and `schema_migration_level` is current.
2. **Confirm zero pending D1 migrations:** Run `npx kinloom migrate --remote --dry-run` and confirm zero pending migrations remain.
3. **Verify R2 media storage:** Open a confirmed-deceased ancestor profile (such as `Sidney Jones`), upload one sample document or scan, reload the page, and confirm the image loads over HTTPS from `/media/*`.
4. **Verify unauthenticated privacy enforcement:** Open a private browser window without signing in and go to `https://archive.example.com`. If `ARCHIVE_MODE` is `"private"`, confirm the archive requires sign-in. If `ARCHIVE_MODE` is `"public"`, confirm living relatives render as `Living` with no birth months, days, or portraits.
5. **Enable automated off-platform backups:** Mint a `read_backup` agent token in `/admin` under **Agent & Backup Tokens**, store it as `KINLOOM_BACKUP_TOKEN` in GitHub Actions secrets, set `KINLOOM_SITE_URL`, and run the **Nightly Archive Backup** workflow once to confirm `data/*.yaml` commits cleanly.

<!-- kinloom-section id=seed-and-custom-domain kind=setup keywords=seed,gedcom,custom-domain,vite,local-dev -->
## Seed records, attach a custom domain, and run locally

### Seed YAML or GEDCOM records

Sign in to `/admin`, mint an agent token with the `write_batch` scope, and export it as `KINLOOM_TOKEN`. If you are importing an existing GEDCOM export, slice it into deterministic `data/*.yaml` files first (store raw `.ged` files inside `raw-gedcom/`, which `.gitignore` excludes):

```bash
npx kinloom slice-gedcom \
    --input ./raw-gedcom/family.ged \
    --out ./data \
    --root "@I1@" \
    --branch alder
```

Preview the seed batch against your live archive, then submit it:

```bash
npx kinloom seed \
    --data ./data \
    --config kinloom.config.yaml \
    --site https://archive.example.com \
    --dry-run
npx kinloom seed \
    --data ./data \
    --config kinloom.config.yaml \
    --site https://archive.example.com \
    --token "$KINLOOM_TOKEN"
```

If you have local scans under `archive-media/` or `media/`, upload them into R2 with `npx kinloom sync --sync-missing-media --verify-live -m "addition: Upload initial archive media"`.

### Attach a custom domain and deduplicate React

If your hostname already has a DNS CNAME record, use a Worker Route or remove the CNAME before configuring a Custom Domain. To attach a new subdomain in `wrangler.jsonc`, add a `routes` entry and redeploy with `npx wrangler deploy`:

```jsonc
{
  "routes": [
    {
      "pattern": "archive.example.com",
      "custom_domain": true
    }
  ]
}
```

In `vite.config.ts`, include `resolve.dedupe` so `@kinloom/ui` and your site share one React and React Router instance:

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
});
```

### Run locally without touching production

Create a git-ignored `.dev.vars` file in your archive root (see [Local secrets and environment separator](./configuration.md#separate-local-secrets-from-committed-configuration)), apply local migrations, and start Wrangler locally. Local SQLite and R2 state writes under `.wrangler/state` (git-ignored):

```bash
npx kinloom migrate --local
npm run build
npx wrangler dev
```

On `http://localhost`, Kinloom uses `kinloom_session` and `kinloom_oauth` cookies instead of `__Host-` prefixed HTTPS cookies so local sign-in works without TLS.

<!-- kinloom-section id=static-github-pages-deploy kind=setup keywords=static,github-pages,prerender-static,open-graph,subpath,404 -->
## Deploy a static archive to GitHub Pages with pre-rendered HTML and Open Graph cards

Public-domain or read-only Kinloom archives can deploy as static bundles on GitHub Pages without Cloudflare Workers. Run `npx kinloom setup --mode static --family "Alder"` to scaffold `.github/workflows/deploy-pages.yml`, which builds the Vite bundle and runs `npx kinloom prerender-static --dist dist` before uploading `dist/`.

`kinloom prerender-static` cleans stale pre-rendered outputs inside `dist/` (removing `person/`, `place/`, `tree/`, `map/`, `kinship/`, `places/`, `time/`, `evidence/`, `og/`, `podcast/`, `sitemap.xml`, `robots.txt`, `calendar.ics`, and `podcast.xml`, and cleaning only pre-rendered HTML files inside shared asset directories `books/`, `stories/`, and `recipes/` so compiled assets such as `books/manifest.json` and `stories/*.story.json` stay intact). It then reads `dist/index.html`, compiles public archive data through `applyPrivacyFilter`, injects canonical `<link>` tags, RSS autodiscovery links, and XSS-safe Schema.org JSON-LD into every route `<head>`, and emits HTTP `200` SPA shells, `1200x630` PNG Open Graph cards, static feeds, and crawler files:

- Top-level shells: `dist/index.html`, `dist/404.html`, `/tree`, `/map`, `/kinship`, `/places`, `/time`, `/evidence`, `/stories`, plus conditional `/books` with `Book` JSON-LD (when book publishing is configured or `dist/books/manifest.json` exists), conditional `/recipes` (when `kinloom-recipes` is enabled or static recipes are discovered), and conditional `dist/podcast/index.html` (`/podcast`) with `PodcastSeries` JSON-LD (when eligible public episodes exist, even without `canonicalOrigin`).
- Public entity shells: `dist/person/<slug>/index.html` with `Person` JSON-LD (confirmed-deceased people only) and `dist/place/<slug>/index.html` with `Place` JSON-LD (living-only places excluded).
- Public story, recipe, and evidence reader shells: `dist/stories/<slug>/index.html` with `Article` JSON-LD, `dist/recipes/<slug>/index.html` with `Recipe` JSON-LD, and `dist/evidence/<source_id>/index.html` document reader shells with `DigitalDocument` JSON-LD (living-linked stories and sources are omitted; living recipe attributions are redacted fail-closed).
- Open Graph PNG cards under `dist/og/` (`site.png`, `tree.png`, `map.png`, `kinship.png`, `places.png`, `time.png`, `evidence.png`, `stories.png`, conditional `books.png`, `recipes.png`, and `dist/og/podcast.png` when eligible public episodes exist even without `canonicalOrigin`, `person/<slug>.png`, `place/<slug>.png`, `story/<slug>.png` using non-living beat cover vignettes with deceased subject portrait fallback, `recipe/<slug>.png`, and `evidence-<source_id>.png`), each kept under 300 KB with automatic fallback to vignette-free SVG when a photo exceeds the size budget.
- Static feeds and crawler metadata files: `dist/sitemap.xml`, `dist/robots.txt`, `dist/calendar.ics` (when deceased-only milestones exist), and `dist/podcast.xml` plus podcast assets (`dist/podcast/artwork.png`, `dist/podcast/chapters/<episodeId>.json`, and `dist/podcast/transcripts/<episodeId>.(vtt|txt)`) when a valid `http://` or `https://` `canonicalOrigin` is configured.

Living people are excluded fail-closed and produce zero HTML or PNG files. For repository subpath deployments (such as `https://archive.example.com/kinloom/`), pass `--base-url` and `--canonical-origin` (or set `VITE_BASE_PATH` and `VITE_CANONICAL_ORIGIN` repository variables in GitHub Actions):

```bash
npm run build
npx kinloom prerender-static \
    --dist dist \
    --base-url /kinloom/ \
    --canonical-origin https://archive.example.com
```

## Related topics

- [Configuration reference](./configuration.md): Complete `kinloom.config.yaml`, `.dev.vars`, `wrangler.jsonc`, OAuth, and email configuration.
- [Access control and living-person privacy](./access-and-privacy.md): Roles, invites, private vs. public modes, and emergency lockdown procedures.
- [Operations, backups, and upgrades](./operations.md): Syncing YAML and media, 3-2-1 backups, D1 Time Travel limits, and lockstep upgrades.
- [Troubleshooting and diagnostics](./troubleshooting.md): System Diagnostics panel, runtime HTTP error fixes, and redacted bug reports.

## Troubleshooting

Use `npx wrangler tail` to stream live Worker logs while reproducing deployment or sign-in errors:

```bash
npx wrangler tail
```

- **"A database with that name already exists"**: Another D1 database in your Cloudflare account uses that name. Run `npx wrangler d1 list` to inspect existing databases, then choose a unique `D1_DATABASE_NAME` or paste the existing `database_id` into `wrangler.jsonc`.
- **"Could not find D1 database with id ..."**: The `database_id` in `wrangler.jsonc` does not match a database in your active Cloudflare account. Run `npx wrangler whoami` and `npx wrangler d1 list`, then copy the exact UUID into `wrangler.jsonc`.
- **"Error: No such table: entities"**: Core D1 migrations have not been applied to the active target. Run `npx kinloom migrate --local` for local dev or `npx kinloom migrate --remote` before `npx wrangler deploy`.
- **"SESSION_SECRET must be at least 16 characters"**: The `SESSION_SECRET` secret is missing or too short. Generate a 32-byte hex string with `openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET` and redeploy.
- **"The uploaded script exceeds the size limit"**: Your compressed Worker bundle exceeds the 3 MiB Cloudflare Free plan limit. Remove unused plugins or upgrade to the Workers Paid plan (10 MiB limit).

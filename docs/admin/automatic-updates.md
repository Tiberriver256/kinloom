<!-- kinloom-admin-doc
id: core-automatic-updates
title: Automatic Updates and Rollback
summary: Admin Panel updates with zero GitHub write-back, TUF-inspired release verification, pre-update version checkpoints, additive migrations, rollback, and static GitHub Pages auto-PR updates.
external_url: https://github.com/Tiberriver256/kinloom/blob/main/docs/admin/automatic-updates.md
-->

# Automatic updates, Admin Panel upgrades, and rollback

Kinloom (`Tiberriver256/kinloom`, the open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit) designs updates to be **boring, reversible, and safe for family archive data**. A live Kinloom server never holds GitHub write tokens and never pushes code back to GitHub.

## Compare live server and static site update modes

| Deployment mode | How updates run | GitHub write token on live server | Rollback path | Description |
| --- | --- | --- | --- | --- |
| **Live server** (Cloudflare Workers + D1/R2 or Node) | From the Admin Panel (**Updates & Rollback**) or on a scheduled auto-update policy | Never (reads signed release metadata over HTTPS only) | Automatic rollback on health-probe failure, plus two-step inline **Restore v…** confirmation from any saved version checkpoint | Full-stack deployment backed by `SiteUpdateService` and D1/R2 checkpoints. |
| **Static site** (GitHub Pages without backend) | Weekly GitHub Actions workflow (`.github/workflows/kinloom-auto-update.yml`) opens a verified Pull Request | None (no live backend) | Select **Revert** on the merged Pull Request in GitHub (`data/*.yaml` stays untouched) | Static bundle rebuilt by GitHub Actions on branch `kinloom/auto-update`. |

## How live server updates run in the Admin Panel

Every update applied from the Admin Panel or scheduled policy runs through a six-stage pipeline in `SiteUpdateService` (`packages/server/src/services/siteUpdateService.ts`), backed in production by `D1SiteUpdateAdapter` (`packages/worker/src/adapters/d1SiteUpdateStore.ts`) wired into `createCloudflareWorker`.

1. **Preflight checks:** Verifies database and storage health, R2 pre-update checkpoint storage, zero GitHub write-back posture, and release metadata.
2. **TUF-inspired release verification (`verifyReleaseSafety`):**
   - Rejects non-HTTPS or non-allowlisted release and provenance origins (SSRF and MITM protection).
   - Enforces strictly monotonic SemVer upgrades on apply (blocks downgrade attacks).
   - Enforces release metadata freshness (blocks freeze attacks).
   - Validates SHA-256 digests and SLSA v1 provenance (`*.intoto.jsonl`) across Worker scripts, WASM modules, bundled D1 migrations (`kinloom-migrations-vX.Y.Z.json`), and SPA asset bundles (`kinloom-spa-assets-vX.Y.Z.json`).
3. **Automatic pre-update version checkpoint:** Saves a checkpoint record in `site_update_checkpoints` (created by D1 migrations `0009_site_updates.sql` and `0010_site_update_runtime.sql`) and writes version metadata JSON into R2 at `backups/updates/CHECKPOINT_ID.json` capturing the installed version, target version, head revision ID, entity count, schema migration level, and Worker version metadata before any change runs.
4. **Additive expand-and-contract migrations:** Schema updates remain backward-compatible (`CREATE TABLE IF NOT EXISTS` and additive columns) so rolling back application code never breaks your database. Before parsing JSON or executing SQL from bundled D1 migrations (`kinloom-migrations-vX.Y.Z.json`), `CloudflareWorkersSelfUpdateAdapter` fails closed unless `provenance_url` is present and allowlisted, the downloaded bytes match `migrations_sha256` when provided, and SLSA v1 provenance attestation succeeds. If verification or a migration fails, the update halts before swapping the runtime.
5. **Apply release:** Switches the runtime to the verified target version through the host's `SiteUpdatePort` adapter (or `siteUpdateDeployHook` on Cloudflare Workers). On Cloudflare Workers, `CloudflareWorkersSelfUpdateAdapter` selects between two signed release variants recorded in `kinloom-release-manifest-vX.Y.Z.json`:
   - **Standard (`kinloom-worker-vX.Y.Z.mjs`, ~0.26 MiB gzipped):** Selected when `brand.dynamicOg` is `false`, uploading a single ESM module with zero WASM bytes.
   - **Dynamic-OG (`kinloom-worker-dynamic-og-vX.Y.Z.mjs` + `kinloom-resvg-vX.Y.Z.wasm`, ~1.28 MiB gzipped):** Selected when `brand.dynamicOg: true` is active. Verifies SHA-256 digests and SLSA provenance for both modules before uploading a multi-module `FormData` payload (`application/javascript+module` and `application/wasm`) to Cloudflare Workers `/versions`. If a target release manifest omits `dynamic-og` metadata, self-update fails closed instead of silently stripping `ogImageRasterizer`. Turning `brand.dynamicOg` back to `false` returns subsequent self-updates to the standard variant. Both variants fit within the 3 MiB Free Tier compressed upload limit; uncached WASM rasterization can exceed the Free Tier 10 ms CPU limit, so Cloudflare Workers Paid is recommended for `dynamic-og` archives.
   - **SPA asset bundles (`kinloom-spa-assets-vX.Y.Z.json`):** When a release includes SPA assets, a missing `spa_assets_sha256` fails closed and halts the update, and `spa_assets_sha256` is verified in `expectedProvenanceDigests` against the SLSA v1 provenance attestation before uploading. During release packaging, `scripts/package-worker-release.mjs` (`buildDefaultReleaseRasterIcons` and `mergeDefaultReleaseRasterIcons`) bundles five default raster icons (`/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/apple-touch-icon.png`, and `/favicon.ico`) into `kinloom-spa-assets-vX.Y.Z.json` whenever the built SPA omits them, while preserving custom icons already present in the built SPA.
6. **Post-update health check and automatic rollback:** Verifies API, bundle, and auth health immediately after apply. If the probe fails and **Automatically roll back if the post-update health check fails** is turned on (enabled by default), Kinloom restores the previous version from the pre-update checkpoint and records every step in `site_update_runs`.

### Admin update API endpoints

All update endpoints require an authenticated `admin` session (enforced by `requireMinRole` and `enforceCsrfOrigin` in `packages/server/src/http/routes/adminRoutes.ts`):

| Endpoint | HTTP method | Description |
| --- | --- | --- |
| `/api/admin/updates` | `GET` | Returns current version, active policy, preflight checks, checkpoints, and recent runs. |
| `/api/admin/updates/check` | `POST` | Polls the configured release feed for a newer compatible release. |
| `/api/admin/updates/policy` | `PUT` | Saves the automatic update cadence, channel, and auto-rollback settings. |
| `/api/admin/updates/apply` | `POST` | Runs the six-stage verification, checkpoint, migration, and apply pipeline. |
| `/api/admin/updates/rollback` | `POST` | Restores a previous Kinloom application version from a saved version checkpoint. On Cloudflare Workers, `restore_data_snapshot` is ignored and rollback only promotes the recorded `workerVersionId`, leaving archive database rows intact. |

### Configure automatic update policies

In the Admin Panel (`/admin`), go to **Updates & Rollback** and choose one of three update cadences:

- **Patch updates only (recommended default):** Installs bug fixes and security patches automatically during your maintenance window.
- **Minor & patch updates:** Installs new features and patches automatically; major upgrades always wait for explicit administrator review and confirmation.
- **Manual updates only:** Polls the release feed and notifies you in the Admin Panel without installing automatically.

Ensure `wrangler.jsonc` includes an hourly cron trigger (`"triggers": { "crons": ["0 * * * *"] }`, scaffolded by `kinloom init`). The `scheduled()` handler exits immediately outside the configured `maintenance_window_utc` (default `03:00-05:00`), so any maintenance window chosen in `/admin` fires on schedule.

### Configure a Cloudflare Workers API token for self-updates

To let `CloudflareWorkersSelfUpdateAdapter` apply releases and rollbacks directly from the Admin Panel without a custom deploy hook, create an Account API Token in the Cloudflare dashboard and store it as a Wrangler secret:

1. In the Cloudflare dashboard, go to **Manage Account** → **Account API Tokens** and select **Create Token** → **Create Custom Token**.
2. Grant the **Developer Platform → Workers → `Editor`** role (or **Individual Workers → `Editor`** scoped to your archive Worker). This role replaces Cloudflare's legacy `Workers Scripts: Edit` permission.
3. Leave **Client IP Address Filtering** empty with no IP restriction, because your Worker invokes the Cloudflare API from Cloudflare's edge network rather than a fixed static IP address.
4. Set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_SCRIPT_NAME`, and `CLOUDFLARE_WORKERS_API_TOKEN` on your Worker (see [Configure a Kinloom archive](./configuration.md#cloudflare-worker-bindings-and-environment-variables)):

```bash
npx wrangler secret put CLOUDFLARE_ACCOUNT_ID
npx wrangler secret put CLOUDFLARE_WORKER_SCRIPT_NAME
npx wrangler secret put CLOUDFLARE_WORKERS_API_TOKEN
```

### Roll back from a version checkpoint

In the Admin Panel (`/admin`), go to **Updates & Rollback** > **Version Checkpoints & Rollback**. Keep **Record a version checkpoint before updating** (on each apply) and **Always record a version checkpoint before updating** (under **Automatic Update Policy**) checked so every update saves a rollback target. Each checkpoint row provides a **Restore vX.Y.Z** action with a two-step inline confirmation (**Restore vX.Y.Z** → **Restore vX.Y.Z**):

- **Application version only:** Rollback restores the Kinloom application version to the recorded release while leaving archive database rows and recent family edits intact.
- **Archive data recovery:** Checkpoints do not snapshot or overwrite D1 archive tables. To restore family archive data, use off-site backups, D1 SQL exports (`wrangler d1 export`), YAML archive exports (`kinloom export-yaml`), or Cloudflare D1 Time Travel (see [Operate, back up, and upgrade a Kinloom archive](./operations.md)).

### Verify health after an update or rollback

After any update or rollback completes, confirm both schema and bundle parity from your archive directory:

```bash
npx wrangler d1 migrations list DATABASE_NAME --remote
KINLOOM_TOKEN="$KINLOOM_BACKUP_TOKEN" npx kinloom reconcile \
    --site https://archive.example.com \
    --config kinloom.config.yaml
```

Replace the following:

- `DATABASE_NAME`: Your Cloudflare D1 `database_name` from `wrangler.jsonc` (for example `kinloom-archive-db`).

Confirm that `wrangler d1 migrations list` reports zero unapplied migrations and `kinloom reconcile` prints `Reconcile OK`.

## Configure static GitHub Pages auto-update Pull Requests

Static sites hosted on GitHub Pages without a backend receive updates through a pinned-SHA GitHub Actions workflow. Scaffold it with `kinloom init`, or add it to an existing repository with `kinloom setup --mode static`.

- **Workflow file:** `.github/workflows/kinloom-auto-update.yml`
- **Schedule:** Runs weekly on Mondays at `08:00 UTC` and on manual `workflow_dispatch`.
- **Behavior:** Checks the npm registry for newer `@kinloom/*` releases, bumps `package.json` and `package-lock.json`, runs `npm ci`, `npm run build`, and `npm test` (when defined), and opens or updates a single Pull Request on branch `kinloom/auto-update`.
- **Rollback:** If anything looks unexpected after merging, go to the merged Pull Request in GitHub and select **Revert**. Your `data/*.yaml` files remain untouched.

## Related topics

- [Install and deploy a Kinloom archive](./installation.md)
- [Configure a Kinloom archive](./configuration.md)
- [Operate, back up, and upgrade a Kinloom archive](./operations.md)
- [Manage access control and living-person privacy](./access-and-privacy.md)
- [Troubleshoot a Kinloom archive](./troubleshooting.md)

## Troubleshooting

For full error runbooks and live edge log streaming with `npx wrangler tail`, see [Troubleshoot a Kinloom archive](./troubleshooting.md).

### "Live in-panel updates are not enabled" on `POST /api/admin/updates/apply`

- **Symptom:** Selecting **Update to vX.Y.Z** in **Updates & Rollback** fails with `"Live in-panel updates are not enabled"`.
- **Cause:** Your Cloudflare Worker host does not have self-update credentials (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_SCRIPT_NAME`, and `CLOUDFLARE_WORKERS_API_TOKEN`) or `siteUpdateDeployHook` configured, or the instance runs in a read-only static mode where `supportsLiveApply` is `false`.
- **Resolution:** Configure the Cloudflare Workers API token credentials above or `siteUpdateDeployHook` in your Worker entry file (see [Configure a Kinloom archive](./configuration.md)), or upgrade manually via CLI using the steps in [Operate, back up, and upgrade a Kinloom archive](./operations.md).

### "403 ADMIN_REQUIRED" on `/api/admin/updates`

- **Symptom:** Calling any `/api/admin/updates` endpoint fails with HTTP `403 ADMIN_REQUIRED`.
- **Cause:** The active session belongs to an `editor`, `invite_viewer`, or `agent` bearer token rather than an `admin` user.
- **Resolution:** Sign in with an enrolled `admin` account (or `BOOTSTRAP_ADMIN_EMAIL`) over your canonical HTTPS custom domain (`https://archive.example.com`).

### Post-update health probe triggered automatic rollback

- **Symptom:** The run banner at the top of **Updates & Rollback** (`SiteUpdateRunBanner`) shows a completed run that rolled back to the prior version after apply.
- **Cause:** The post-update probe detected an API, bundle, or auth failure on the new release.
- **Resolution:** Stream live Worker logs with `npx wrangler tail`, inspect `recent_errors` in `/admin` **Core Application Settings & Diagnostics**, and confirm migrations `0009_site_updates.sql` and `0010_site_update_runtime.sql` are applied with `npx kinloom migrate --remote --dry-run`.

# Automatic updates, Admin Panel upgrades, and rollback

Kinloom is built for family archive stewards who hobby in tech. Updates are designed to be **boring, reversible, and safe for your family data**, without ever requiring a live server to hold GitHub write tokens or push code back to GitHub.

## Two deployment modes, one safety model

| Deployment mode | How updates run | GitHub write token on live server? | Rollback path |
| --- | --- | --- | --- |
| **Live server** (Cloudflare Workers + D1/R2 or Node) | Directly from the **Admin Panel** (`/admin` → **Updates & Rollback**) or on a scheduled auto-update policy | **Never** — reads signed release metadata over HTTPS only | Automatic rollback if post-update health check fails, plus 1-click **Restore** from any saved checkpoint |
| **Static site** ("no backend" on GitHub Pages) | Automated weekly GitHub Actions workflow (`.github/workflows/kinloom-auto-update.yml`) opens a verified Pull Request | Not applicable (no live backend) | Click **Revert** on the merged Pull Request in GitHub (`data/*.yaml` stays untouched) |

## Live server updates (Admin Panel)

Every update applied from the Admin Panel or automatic policy runs through a 6-stage pipeline implemented in `SiteUpdateService` (`packages/server/src/services/siteUpdateService.ts`), backed in production by `D1SiteUpdateAdapter` (`packages/worker/src/adapters/d1SiteUpdateStore.ts`) wired into `createCloudflareWorker`:

1. **Preflight checks:** Verifies database and storage health, backup readiness, zero GitHub write-back posture, and release metadata.
2. **TUF-inspired release verification (`verifyReleaseSafety`):**
   - Rejects non-HTTPS or non-allowlisted release/provenance origins (SSRF/MITM protection).
   - Enforces strictly monotonic SemVer upgrades on apply (blocks rollback attacks).
   - Enforces release metadata freshness (blocks freeze attacks).
   - Validates SHA-256 digests and SLSA v1 provenance (`*.intoto.jsonl`).
3. **Automatic pre-update safety checkpoint:** Saves a checkpoint record (`site_update_checkpoints` in D1 migration `0009_site_updates.sql`) and writes a JSON snapshot into R2 (`backups/updates/<checkpoint_id>.json`) capturing the installed version, target version, head revision ID, entity count, schema migration level, and D1 Time Travel bookmark before any change runs.
4. **Additive expand-and-contract migrations:** Schema updates are strictly backward-compatible (`CREATE TABLE IF NOT EXISTS` / additive columns) so rolling back application code never breaks your database. If a migration fails, the update halts safely before swapping the runtime.
5. **Apply release:** Switches the runtime to the verified target version via the host's `SiteUpdatePort` adapter (or `siteUpdateDeployHook` on Cloudflare Workers).
6. **Post-update health check & automatic rollback:** Verifies API, bundle, and auth health immediately after apply. If the probe fails and **Automatically roll back on health failure** is enabled (on by default), Kinloom automatically restores the previous version from the pre-update checkpoint and records every step in `site_update_runs`.

### Automatic update policies

In `/admin` → **Updates & Rollback**, admins choose one of three cadences:

- **Patch updates only (recommended default):** Installs bug fixes and security patches automatically during your maintenance window.
- **Minor & patch updates:** Installs new features and patches automatically; major upgrades always wait for explicit admin review and confirmation.
- **Manual updates only:** Polls the release feed and notifies you in the Admin Panel without installing automatically.

### One-click rollback

Every checkpoint card in **Safety Checkpoints & Rollback** offers a **Restore vX.Y.Z** action with a two-step inline confirmation:

- **Default (code only):** Rolls back the Kinloom application version while keeping all recent family archive edits intact.
- **Optional (with data snapshot):** Also restores archive data to the checkpoint's revision snapshot if a migration or edit corrupted data.

## Static GitHub Pages sites (auto-generated Pull Request)

Sites with no backend hosted on GitHub Pages receive automatic updates via a pinned-SHA GitHub Actions workflow scaffolded by `kinloom init` (or added to an existing repo via `runStaticUpdateCommand({ targetDir, scaffoldWorkflow: true })`):

- Workflow file: `.github/workflows/kinloom-auto-update.yml`
- Runs weekly (Mondays at 08:00 UTC) and on manual `workflow_dispatch`.
- Checks the npm registry for newer `@kinloom/*` releases, bumps `package.json` and `package-lock.json`, runs `npm ci`, `npm run build`, and tests, and opens (or updates) a single Pull Request on branch `kinloom/auto-update`.
- Each PR includes plain-English release highlights, archive data safety verification, release/provenance links, and 1-click GitHub **Revert** instructions.

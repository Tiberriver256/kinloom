<!-- kinloom-admin-doc
id: core-troubleshooting
title: Troubleshooting and Diagnostics
summary: Using /admin System Diagnostics, streaming live edge logs with wrangler tail, fixing D1 migration drift, R2 bundle cache issues, OAuth/email/CSRF/conflict/privacy/SQLite errors, and filing redacted bug reports.
external_url: https://github.com/Tiberriver256/kinloom/blob/main/docs/admin/troubleshooting.md
-->

# Troubleshoot a Kinloom archive

Use this guide to diagnose runtime problems in `Tiberriver256/kinloom` with `/admin` System Diagnostics, stream live Cloudflare Worker logs with `npx wrangler tail`, resolve verbatim HTTP and CLI errors, and file redacted bug reports without exposing family data.

<!-- kinloom-section id=system-diagnostics kind=troubleshooting keywords=diagnostics,admin,health-checks,recent-errors,versions -->
## Read `/admin` System Diagnostics

Sign in as an administrator and go to `/admin`. The **Core Application Settings & Diagnostics** panel calls `GET /api/admin/system` and displays a redacted snapshot of your live deployment:

- **Versions:** `core_version`, `server_version`, `worker_version`, `ui_version`, optional `build_commit_sha` and `build_timestamp`, and `schema_migration_level` (detected from `d1_migrations` or live D1 tables).
- **Runtime adapters:** Active `repository`, `bundle_cache`, `media_store`, `email_sender`, `auth_provider_id`, `pronunciation_generator`, and `pronunciation_lexicon_store`.
- **Configuration flags:** Active `mode` (`private` or `public`), enabled auth methods, observability flags, wiki limits (`max_upload_bytes`), and privacy settings (`living_cutoff_years`).
- **Archive status and health checks:** Current `head_revision_id`, `bundle_cache_status` (`hit`, `miss`, or `error`), deceased and living counts (counts only, never names), and live latency probes for `repository`, `bundle_cache`, and `media_store`.
- **Installed plugins:** Merged list of server and UI plugins with version, runtime status (`active`, `disabled`, or `degraded`), route counts, and hooks.
- **Recent errors:** In-isolate ring buffer of recent HTTP errors recording only timestamp, normalized route template, HTTP status, and canonical uppercase error code (never stack traces, tokens, or email addresses).

After applying a migration or deploying a fix, select **Refresh** and confirm that `repository`, `bundle_cache`, and `media_store` each report `pass`.

<!-- kinloom-section id=wrangler-tail kind=troubleshooting keywords=wrangler,tail,logs,streaming,edge,debugging -->
## Stream live Worker logs with `npx wrangler tail`

When an error does not show enough detail in the browser, stream live edge execution logs from your Cloudflare Worker while reproducing the failing request:

```bash
npx wrangler tail --format pretty
```

The output is similar to the following:

```text
GET https://archive.example.com/api/bundle - Ok @ 11/30/2026, 2:14:08 PM
POST https://archive.example.com/api/media/upload - Ok @ 11/30/2026, 2:14:15 PM
  (warn) {"event":"media.upload.rejected","status":422,"code":"LIVING_MEDIA_FORBIDDEN"}
```

If you want to filter live logs to errors only, run:

```bash
npx wrangler tail --status error --format pretty
```

Press `Ctrl+C` in your terminal to stop log streaming when finished.

<!-- kinloom-section id=common-failure-modes kind=troubleshooting keywords=errors,migrations,r2,oauth,email,csrf,conflict,living-media,sqlite -->
## Resolve verbatim runtime and CLI errors

### "500 INTERNAL_ERROR" from D1 migration drift or missing tables

- **Symptom:** API routes fail with HTTP `"500 INTERNAL_ERROR"` after an upgrade, plugin settings return database errors, or `/admin` Diagnostics shows an older `schema_migration_level` than your installed `@kinloom/worker` version.
- **Cause:** New Worker code deployed before pending core or plugin D1 SQL migrations were applied to the remote database.
- **Resolution:**

1. Inspect pending core and plugin migrations without writing to D1:

```bash
npx kinloom migrate --remote --dry-run
```

2. Apply pending migrations idempotently and confirm zero unapplied migrations remain:

```bash
npx kinloom migrate --remote
npx wrangler d1 migrations list DATABASE_NAME --remote
```

Replace the following:

- `DATABASE_NAME`: Your Cloudflare D1 `database_name` from `wrangler.jsonc` (for example `kinloom-archive-db`).

`kinloom migrate` automatically discovers SQL migrations from installed `@kinloom/plugin-*` packages declared in `dependencies` or `optionalDependencies` whose `package.json` defines a `kinloom` manifest (`pluginId`, `databaseNamespace`, and `migrationsExport`). Pass `--plugin-migrations ./migrations/plugins` only when applying local directory-based plugin SQL files or custom plugins that are not installed as `@kinloom/plugin-*` manifest packages. Refresh `/admin` Diagnostics and confirm `schema_migration_level` updated.

### "Reconcile" exit code 1 or stale R2 compiled bundle

- **Symptom:** Recent edits do not appear on page reload, `bundle_cache_status` reports `miss` or `error`, or `kinloom reconcile` exits with code `1` reporting drift between cached `GET /api/bundle` and D1.
- **Cause:** The cached `compiled/archive.json` object in R2 is out of sync with the current head revision in D1.
- **Resolution:**

1. Confirm whether drift exists between R2 and D1:

```bash
KINLOOM_TOKEN="$KINLOOM_BACKUP_TOKEN" npx kinloom reconcile \
    --site https://archive.example.com \
    --config kinloom.config.yaml
```

2. Delete the rebuildable cached bundle object in R2 so the next `GET /api/bundle` request recompiles from D1:

```bash
npx wrangler r2 object delete BUCKET_NAME/compiled/archive.json --remote
```

Replace the following:

- `BUCKET_NAME`: Your Cloudflare R2 `bucket_name` from `wrangler.jsonc` (for example `kinloom-archive-media`).

3. Re-run `npx kinloom reconcile` and confirm the output prints `Reconcile OK`.

### "redirect_uri_mismatch", "400 INVALID_OAUTH_STATE", or "503 AUTH_PROVIDER_UNCONFIGURED"

- **Symptom:** Google displays `"redirect_uri_mismatch"`, or `/api/auth/google/callback` returns HTTP `"400 INVALID_OAUTH_STATE"` (`invalid_state`) or `"503 AUTH_PROVIDER_UNCONFIGURED"`.
- **Cause:** Missing Worker OAuth secrets, a callback URL mismatch in Google Cloud Console, a hostname switch between sign-in start and callback, an expired 10-minute OAuth cookie TTL, or a `SESSION_SECRET` rotation mid-login.
- **Resolution:**
  - If you see `"503 AUTH_PROVIDER_UNCONFIGURED"`, set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` with `npx wrangler secret put` and redeploy.
  - If you see `"redirect_uri_mismatch"`, confirm Google Cloud Console lists the exact callback URL `https://archive.example.com/api/auth/google/callback` (matching protocol, hostname, and no trailing slash).
  - If you see `"400 INVALID_OAUTH_STATE"`, start sign-in from your canonical custom domain (`https://archive.example.com`, not `*.workers.dev`) and finish the callback within 10 minutes without rotating `SESSION_SECRET`.

### "503 EMAIL_SENDER_UNCONFIGURED" or "502 EMAIL_RECIPIENT_NOT_ALLOWED"

- **Symptom:** Requesting a magic link returns HTTP `"503 EMAIL_SENDER_UNCONFIGURED"`, `"502 EMAIL_RECIPIENT_NOT_ALLOWED"`, `"502 EMAIL_DELIVERY_FAILED"`, `"429 RATE_LIMITED"`, or `"400 TOKEN_INVALID_OR_EXPIRED"`.
- **Cause:** Neither `RESEND_API_KEY` nor `SEND_EMAIL` is configured, Cloudflare Workers Free plan recipient restrictions (`E_RECIPIENT_PLAN_RESTRICTED`), an unverified `EMAIL_FROM` domain, hitting the 10-requests-per-hour limit, or an email scanner pre-fetching a one-time 15-minute link.
- **Resolution:**
  - If you see `"503 EMAIL_SENDER_UNCONFIGURED"`, set `RESEND_API_KEY` (`npx wrangler secret put RESEND_API_KEY`) and `EMAIL_FROM`, or add the `send_email` binding named `SEND_EMAIL` to `wrangler.jsonc`, or pass a custom `emailSender` into `createCloudflareWorker`. See [Configure a Kinloom archive](./configuration.md).
  - If you see `"502 EMAIL_RECIPIENT_NOT_ALLOWED"`, configure `RESEND_API_KEY` with a verified `EMAIL_FROM` domain (works on Cloudflare Workers Free) or upgrade to Cloudflare Workers Paid for `SEND_EMAIL`.
  - If you see `"502 EMAIL_DELIVERY_FAILED"`, verify `EMAIL_FROM` belongs to a verified sending domain and inspect live logs with `npx wrangler tail`.
  - If you see `"429 RATE_LIMITED"`, wait for the one-hour window (10 magic-link requests per email per hour) to reset.
  - If you see `"400 TOKEN_INVALID_OR_EXPIRED"`, request a fresh link and open it directly in your browser within 15 minutes.

### "403 CSRF_ORIGIN_MISMATCH"

- **Symptom:** Authenticated `POST`, `PUT`, `PATCH`, or `DELETE` requests fail with HTTP `"403 CSRF_ORIGIN_MISMATCH"`.
- **Cause:** The browser `Origin` header does not match the Worker's canonical HTTPS origin, or an intermediate reverse proxy rewrote `Host` or stripped `Origin`.
- **Resolution:**
  - Confirm users browse the archive over the exact canonical HTTPS custom domain (`https://archive.example.com`) with no proxy altering `Host` or stripping `Origin`.
  - For CLI scripts, backups, and CI pipelines, authenticate with `Authorization: Bearer klm_...` instead of browser session cookies.

### "409 OPTIMISTIC_CONFLICT" (CLI exit code `3`)

- **Symptom:** Saving an entity in the web UI returns HTTP `"409 OPTIMISTIC_CONFLICT"`, or `kinloom submit-batch` / `kinloom sync` exits with code `3`.
- **Cause:** Another editor or batch updated the same entity after you loaded `expected_parent_revision_id`.
- **Resolution:**
  - In the web UI, review the field-level diff in the conflict dialog, choose which values to keep, and select **Save** against the current revision.
  - From the CLI, run `npx kinloom export-yaml` and `npx kinloom sync --dry-run` so your local diff targets the latest remote head revision before resubmitting.

### "422 LIVING_MEDIA_FORBIDDEN"

- **Symptom:** Uploading a scan or portrait through `/api/media/upload` or `kinloom upload-media` fails with HTTP `"422 LIVING_MEDIA_FORBIDDEN"` and lists `blocked_person_ids`.
- **Cause:** When `privacy.stripLivingPortraits` is `true` (default) or the archive runs in `ARCHIVE_MODE=public`, Kinloom forbids linking media files to any effective-living person directly (`person_id` or `person_ids`) or indirectly through participants of `event_id`.
- **Resolution:**
  - If the subject is deceased, update that person's record with a verified `death_edtf` date and `is_living: false` first, then retry the upload.
  - If the subject is living on a private archive and you want to allow living-linked API or CLI uploads, set `privacy.stripLivingPortraits: false` in `kinloom.config.yaml` (the browser uploader still blocks living targets, and public builds and PDF/EPUB exports remain fail-closed). Otherwise, do not upload portraits or linked scans for that person.

### "SQLITE_BUSY: database is locked" on local Docker or NAS mounts

- **Symptom:** A self-hosted Node/Docker container logs `"SQLITE_BUSY: database is locked"` or fails to write WAL files on startup.
- **Cause:** The SQLite database directory is mounted on an SMB/NFS network share (which lacks reliable POSIX locking) or owned by a different host UID/GID than the container user.
- **Resolution:**
  - Move the SQLite database directory to local SSD or NVMe storage rather than an SMB/NFS share.
  - Match the container user to your host `id -u` and `id -g` values, and verify you run official Docker Engine (`docker compose` with a space). See [Operate, back up, and upgrade a Kinloom archive](./operations.md).

<!-- kinloom-section id=safe-bug-reports kind=troubleshooting keywords=bug-report,github,redacted,security,disclosure -->
## File a redacted bug report safely

Use the built-in redaction helpers in `/admin` whenever you report a bug on GitHub:

1. In the Admin Panel (`/admin`), go to **Core Application Settings & Diagnostics**.
2. Select **Copy Diagnostics for GitHub Issue** to copy the redacted Markdown report, or select **Open GitHub Bug Report** to pre-fill a new GitHub issue directly.
3. Add reproduction steps using synthetic names and dates (such as `Sidney Jones`, `Zhang Wei`, `alex@example.com`, or the public-domain demo in `examples/demo/`).

Before submitting any public GitHub issue, verify that your report contains:

- Zero real living-person names, birth dates, addresses, or private family email addresses.
- Zero `SESSION_SECRET`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, or `klm_` agent bearer tokens.
- Zero browser `Cookie` headers (`__Host-kinloom_session` or `__Host-kinloom_oauth`).

If the bug exposes living-person data, bypasses authentication or CSRF checks, or weakens CSP or media sandboxing, do not open a public issue. Follow the private GitHub Security Advisory process in [SECURITY.md](../../SECURITY.md).

## Related topics

- [Install and deploy a Kinloom archive](./installation.md)
- [Configure a Kinloom archive](./configuration.md)
- [Operate, back up, and upgrade a Kinloom archive](./operations.md)
- [Manage access control and living-person privacy](./access-and-privacy.md)
- [Automatic updates, Admin Panel upgrades, and rollback](./automatic-updates.md)
- [Cloudflare Workers observability](../observability.md)

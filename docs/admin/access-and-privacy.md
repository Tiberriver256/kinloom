<!-- kinloom-admin-doc
id: core-access-privacy
title: Access Control and Privacy
summary: Privacy-by-default architecture, Custom Domains vs. Worker Routes decision matrix, emergency archive lockdown, password-manager security boundary, roles matrix, living-person privacy fence, and hardening.
external_url: https://github.com/Tiberriver256/kinloom/blob/main/docs/admin/access-and-privacy.md
-->

# Manage access control and living-person privacy

Kinloom (`Tiberriver256/kinloom`, the open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit) is **private by default**. A freshly deployed instance sets `ARCHIVE_MODE=private` in `wrangler.jsonc`, so unauthenticated visitors receive no archive records until an administrator creates a family invite link or enrolls a member.

Use this guide to understand access scopes, choose between Cloudflare Custom Domains and Worker Routes, execute an emergency lockdown if a link is shared by mistake, enforce the living-person privacy fence, and keep sensitive credentials out of the wiki.

<!-- kinloom-section id=privacy-by-default kind=permissions keywords=privacy-by-default,archive_mode,roles,rbac,anonymous,invite_viewer,viewer,editor,admin,agent,tokens -->
## Privacy-by-default architecture and roles

Every HTTP request resolves to one `CallerPrincipal` in `packages/server/src/http/authMiddleware.ts`. In default `ARCHIVE_MODE=private` deployments, anonymous requests are denied before archive data is returned. Read-only family guests (`invite_viewer`) and enrolled `viewer` accounts can browse the archive without editing records, while enrolled `editor` accounts can edit entities and upload compliant media. Regardless of mode, `@kinloom/core` enforces the living-person privacy filter (`resolveEffectiveLiving` in `packages/core/src/privacy/policy.ts`) across web views, API responses, Open Graph tags, and exports.

| Principal / role | Auth mechanism | Read archive | Edit entities and upload media | Batch writes | Raw exports | Admin routes | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `anonymous` | None | Only when `ARCHIVE_MODE=public` | No (`401`) | No (`401`) | No (`401`) | No (`401`) | Unauthenticated browser or crawler visitor. |
| `invite_viewer` | Signed cookie from active invite link | Yes (re-checked per request) | No (`403`) | No (`403`) | No (`403`) | No (`403`) | Read-only family guest using `/api/auth/invite/TOKEN`. |
| `user` (`viewer`) | Signed cookie via Google OAuth or magic link | Yes | No (`403`) | No (`403`) | No (`403`) | No (`403`) | Enrolled read-only family member who reads archives, posts Talk discussions, and mints personal calendar and podcast tokens; entity writes return HTTP `403`. |
| `user` (`editor`) | Signed cookie via Google OAuth or magic link | Yes | Yes | No (`403`) | No (`403`) | No (`403`) | Family contributor who edits records, uploads media, and posts Talk notes. |
| `user` (`admin`) | Signed cookie via Google OAuth or magic link | Yes | Yes | Yes | Yes | Yes | Archive steward with full access to `/api/admin/*` and backups. |
| `agent` (`read_backup`) | `Authorization: Bearer klm_...` (SHA-256 hash) | Yes | No (`403`) | No (`403`) | Yes | No (`403`) | Automation token for nightly YAML exports and `kinloom reconcile`. |
| `agent` (`write_batch`) | `Authorization: Bearer klm_...` (SHA-256 hash) | Yes | Media upload only | Yes | No (`403`) | No (`403`) | Automation token for trusted `POST /api/batches` and `kinloom seed` runs. |

Agent bearer tokens never grant access to `/api/admin/*` routes and cannot post Talk comments. Mint `read_backup` tokens for automated backups and reconciliation jobs, and mint `write_batch` tokens only for trusted seeding or batch-import pipelines.

<!-- kinloom-section id=custom-domains-vs-routes kind=permissions keywords=cloudflare,custom-domain,worker-route,dns,cname,tls -->
## Choose between Cloudflare Custom Domains and Worker Routes

When publishing your archive at a custom hostname such as `archive.example.com`, choose either a Cloudflare Custom Domain or a Worker Route based on your existing DNS configuration. If your hostname already has a DNS `CNAME` record, use a Worker Route or remove the `CNAME` before configuring a Custom Domain.

| Criterion | Custom Domain | Worker Route | Description |
| --- | --- | --- | --- |
| DNS prerequisite | No existing DNS record on `archive.example.com` | Existing proxied (`orange-cloud`) DNS record | Determines whether Cloudflare creates DNS automatically or binds to an existing record. |
| TLS certificate provisioning | Automatic via Cloudflare | Uses existing zone SSL/TLS certificate | Controls how HTTPS certificates are issued and renewed. |
| Existing `CNAME` compatibility | No (conflicts until `CNAME` is removed) | Yes (zero DNS change required) | Prevents downtime when migrating an active subdomain. |
| Emergency rollback speed | Requires removing domain binding and updating DNS | Instant (delete route pattern `archive.example.com/*`) | Determines how rapidly you can cut off public traffic during an incident. |
| Recommended use case | New dedicated subdomain (for example `archive.example.com`) | Existing proxied hostname or path-scoped mounting | Standard selection rule for self-hosted Kinloom deployments. |

<!-- kinloom-section id=emergency-lockdown kind=permissions keywords=lockdown,emergency,revoke,shared-by-mistake,incident,session_secret -->
## Shared by mistake: Emergency archive lockdown

If a family invite link is forwarded outside your intended circle, or if you accidentally publish an archive in `public` mode before auditing living-person records, follow these four steps in order to cut off access immediately:

1. **Revoke the exposed invite link:** In the Admin Panel (`/admin`), go to **Family Invite Links**, locate the shared link, and select **Revoke**. Kinloom re-checks D1 on every request, so every browser holding that `invite_viewer` cookie loses read access on its next request.
2. **Invalidate all active browser sessions:** Rotate `SESSION_SECRET` to sign out every active browser cookie (`__Host-kinloom_session` and `__Host-kinloom_oauth`) immediately:

```bash
openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
```

3. **Switch back to private mode and tighten privacy checks:** If `ARCHIVE_MODE` was set to `public`, set `"ARCHIVE_MODE": "private"` in `wrangler.jsonc`, redeploy (`npm run build && npx wrangler deploy`), and run `npx kinloom verify` locally to audit living-person redaction before re-opening access.
4. **Cut off edge traffic immediately (if needed):** If you use a Cloudflare Worker Route, go to the Cloudflare dashboard > **Workers & Pages** > your archive Worker > **Settings** > **Domains & Routes** and delete the `archive.example.com/*` route. If you use a Custom Domain, remove the Custom Domain binding until your audit finishes.

Verify lockdown by opening `https://archive.example.com/api/bundle` in a private (unauthenticated) browser window and confirming it returns HTTP `401` rather than archive JSON.

<!-- kinloom-section id=invites-and-members kind=permissions keywords=invites,editors,members,tokens,bootstrap_admin_email,lockout -->
## Invite family members and enroll editors

Manage invites, member accounts, and agent tokens in `/admin` (backed by `/api/admin/invites`, `/api/admin/users`, and `/api/admin/agent-tokens`).

### Create, email, and revoke family invite links

1. In the Admin Panel (`/admin`), go to **Family Invite Links**.
2. Enter a clear label (for example `Alder Reunion Spring 2026`), an expiration window in days (`1` to `3650`, default `30`), and an optional **Recipient email (optional)** when email delivery is configured.
3. Select **Generate Invite Link** and share the generated `https://archive.example.com/invite/INVITE_TOKEN` link with relatives, or email an active invite later via **Send Email** (`POST /api/admin/invites/:token/send`).
4. Opening the link sets a read-only `invite_viewer` session cookie. Because Kinloom checks the invite record in D1 on every request, revoking an invite removes read access immediately without waiting for cookie expiration.

Editors and administrators can also send direct invite emails from the Share dialog via `POST /api/invites/personal/send-email` (enforcing a minimum `editor` role and CSRF origin check). To protect living-person privacy, the server ignores any client-supplied `page_title`, resolves pre-filtered destination titles server-side, and fails closed to no page title for living people, living-linked records, or unknown paths. Personal share emails are rate-limited to 10 emails per hour per sender in the D1 `personal_share_email_log` table (`packages/worker/migrations/0023_personal_share_email_log.sql`), returning HTTP `429 RATE_LIMITED` when exceeded.

### Enroll editors and promote admins

You can enroll family members in two ways:

- **Direct enrollment in `/admin`:** Go to **Members**, enter the person's email address (for example `alex@example.com`), display name (`Alex Garcia`), and role (`viewer`, `editor`, or `admin`; `/admin` defaults new members to `viewer`), keep **Send welcome email** checked if email delivery is configured (`send_welcome_email` on `POST /api/admin/users`), and select **Add Member**. They can then sign in via Google OAuth or magic link.
- **Self-enrollment via an active family invite:** A relative who opens an active invite link and signs in with Google OAuth or a magic link enrolls automatically as an `editor`. Invited sign-ins never auto-enroll as `admin`.

### Rotate and revoke agent tokens

1. In the Admin Panel (`/admin`), go to **Agent & Backup Tokens** and mint a new token with the narrowest scope needed (`read_backup` or `write_batch`).
2. Copy the `klm_` plaintext secret immediately, because Kinloom stores only its SHA-256 hash in `agent_tokens` and never displays the secret again.
3. Update your CI secret (for example `KINLOOM_BACKUP_TOKEN`) and revoke the old token in `/admin`. Revocation takes effect on the next request.

### Last-admin lockout protection

Kinloom prevents accidental owner lockout in two ways:

- `AdminService` refuses to delete or demote the final `admin` user and returns HTTP `409 LAST_ADMIN_PROTECTED`.
- `BOOTSTRAP_ADMIN_EMAIL` always resolves to an `admin` account on sign-in, even if the `users` table is empty after a database restore.

<!-- kinloom-section id=living-person-privacy kind=permissions keywords=privacy,living,archive_mode,livingCutoffYears,living_media_forbidden,audit -->
## Operate the living-person privacy fence

Kinloom enforces living-person privacy at write time, compile time, API read time, and Open Graph rendering time through `resolveEffectiveLiving` (`packages/core/src/privacy/policy.ts`). On API reads, `BundleReadService` (`packages/server/src/services/bundleReadService.ts`) enforces public redaction across `getEntity`, `listRevisions`, `getRevisionSnapshot`, and batch metadata reads—returning fail-closed `404 NOT_FOUND` responses for living-only narratives in `public` mode and for living-linked media when portrait stripping is enabled.

For signed-out direct private links carrying a signed `?og=` key, `GET /api/og/preview` (`createOgPreviewRouteHandler` in `packages/server/src/http/routes/og/ogAuth.ts`) enforces a fail-closed, zero-oracle boundary. The route requires private mode and a configured `sessionSecret`, pre-verifies HMAC signatures via `preVerifyExpensiveOgPreviewRoute` on canonical-ID routes (`/media/:id`, `/evidence?item=`, `/evidence?read=`, and `/evidence/:sourceId`) before querying storage, scrubs living people and living-mentioning places, and returns uniform `200 { destination: null }` responses with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer` so unauthenticated callers cannot enumerate records, cache private previews, or leak URLs through referrers.

### How living status is classified

A person is treated as living if any of three conditions hold:

1. `is_living` is explicitly `true`.
2. `death_edtf` is blank and `birth_edtf` yields a year greater than `referenceYear - livingCutoffYears` (default `livingCutoffYears` is `101`).
3. Neither death nor burial is recorded and the earliest event year falls within the cutoff window.

Recording a `death_edtf` value and setting `is_living: false` marks a person as confirmed deceased.

### Compare `ARCHIVE_MODE=private` and `ARCHIVE_MODE=public`

| Behavior | `ARCHIVE_MODE=private` (default) | `ARCHIVE_MODE=public` | Description |
| --- | --- | --- | --- |
| Reader access | Active invite link, member session, or agent token required | Open to anonymous visitors | Controls who can load `/api/bundle` and archive pages. |
| Living person names | Named living relatives with `b. YYYY` or `Living` | Redacted to `full_name: "Living"`, `surname: ""`, `alt_names: []` | Protects living identities on profiles and directory views. |
| Living exact birthdates | Birth year only by default; full birth date when `privateModeShowsBirthDate: true` | Cleared completely | Configurable for private family sites; always excluded from public builds and PDF/EPUB exports. |
| Living-linked events | Location cleared, date reduced to year, summary redacted | Living-only events dropped; mixed events redacted and scrubbed | Prevents address and schedule leaks for living relatives. |
| Living portraits and residence spans | Stripped by default; allowed on private sites when `stripLivingPortraits: false` | Always stripped | Private family archives may include one photo per living relative; public builds and PDF/EPUB exports always strip them. |
| Narratives mentioning living people | Preserved for signed-in family members | Living-only narratives omitted completely across compilation, incremental patching, and living-status reconciliation; mixed narratives strip `subject_person_id` and living `person_ids` and scrub living names | Prevents living-person name and story leaks in published archives. |

### Why media uploads fail with `422 LIVING_MEDIA_FORBIDDEN`

When `privacy.stripLivingPortraits` is `true` (default) or the archive runs in `public` mode, `MediaService.uploadMedia` runs `assertMediaAllowedForPrivacy` before writing bytes to R2 and runs the check a second time before committing the entity revision. If uploaded media links to any effective-living person directly (`person_id` or `person_ids`) or through an event (`event_id` participants), the server rejects it with HTTP `422 LIVING_MEDIA_FORBIDDEN` and zero objects reach R2. Private archives can set `privacy.stripLivingPortraits: false` to allow living-relative photos while keeping public builds and permanent PDF/EPUB exports living-free.

### Audit privacy before publishing

Run these two commands locally before syncing or switching an archive to `public` mode:

```bash
npx kinloom verify
npx kinloom pronounce audit --strict
```

Confirm both commands exit with status `0` before deploying.

<!-- kinloom-section id=password-manager-boundary kind=permissions keywords=password-manager,passkeys,credentials,secrets,security-boundary -->
## Keep sensitive credentials in a password manager, not Kinloom

Kinloom is built for historical records, family trees, photographs, and archival documentation—never for live personal or financial credentials. Tell family editors during onboarding to store all live authentication and identity secrets in a dedicated password manager (such as 1Password, Bitwarden, or Apple Passwords) rather than inside Kinloom wiki notes, narratives, or uploaded PDFs.

| Data category | Store in Kinloom? | Recommended location | Description |
| --- | --- | --- | --- |
| Historical deeds, census scans, obituaries, family letters | Yes | Kinloom archive | Core genealogical and historical documentation. |
| Live banking logins, investment accounts, credit card numbers | No | Password manager | High-risk financial credentials excluded from family wikis. |
| Account passwords, 2FA recovery codes, passkey backups | No | Password manager | Live authentication secrets that grant account takeover access. |
| Social Security numbers, passport numbers, government tax IDs | No | Password manager or encrypted vault | Government identity numbers blocked by `kinloom verify` SSN scans. |
| Cloudflare API tokens, `SESSION_SECRET`, `klm_` agent tokens | No | Password manager and Wrangler / GitHub secrets | Operational secrets injected at runtime via environment bindings. |

<!-- kinloom-section id=security-hardening kind=permissions keywords=security,csp,csrf,session_secret,magic-bytes,waf -->
## Harden your deployment

### Rotate `SESSION_SECRET`

Generate a fresh 32-byte secret and update the Worker secret whenever you suspect cookie exposure or during scheduled key rotation:

```bash
openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
```

Rotating `SESSION_SECRET` immediately invalidates every active browser session cookie (`__Host-kinloom_session`) and in-flight OAuth cookie (`__Host-kinloom_oauth`). Signed-in members sign in again; agent bearer tokens in D1 are unaffected because they authenticate by SHA-256 hash. To rotate `SESSION_SECRET` without breaking existing personal calendar or podcast subscriptions, set `SESSION_SECRET_PREVIOUS` to the outgoing secret during the transition window.

### Built-in ICS calendar feeds and encrypted feed tokens

Server-hosted Kinloom archives expose three built-in calendar routes under `/api/calendar/*`:

- `GET /api/calendar/milestones.ics`: Serves an RFC 5545 `text/calendar; charset=utf-8` feed of deceased-only historical birthdays, anniversaries, and memorials with revision-aware `ETag` (`304 Not Modified`), `X-Robots-Tag: noindex, nofollow`, and `Referrer-Policy: no-referrer`. `serializeMilestonesToIcs` (`packages/core/src/calendar/serializeIcs.ts`) emits `X-WR-CALDESC` plus RFC 7986 refresh hints (`REFRESH-INTERVAL;VALUE=DURATION:P1D` and `X-PUBLISHED-TTL:PT24H`). Living relatives and events naming living relatives are excluded in both `'public'` and `'private'` modes.
- `GET /api/calendar/token`: Issues a signed-in user's domain-bound, AES-256-GCM encrypted feed token (`v2.<base64url>`). Because the payload is authenticated-encrypted, long-lived `?token=` subscription URLs never expose plaintext email addresses in browser history, proxies, or external calendar server logs.
- `POST /api/calendar/token/rotate`: Increments `users.calendar_token_nonce` (added in D1 migration `packages/worker/migrations/0013_user_calendar_token_nonce.sql`) and issues a fresh encrypted token, immediately revoking all previously issued links with HTTP `401`. Deleting a member account in `/admin` also revokes their calendar token immediately.

Private-archive invite-only viewers (`invite_viewer`) cannot mint personal calendar tokens and must sign in with an enrolled member account to subscribe. Static site deployments do not expose `/api/calendar/*`; when `site.canonicalUrl` is configured and deceased-only milestones exist, `kinloom prerender-static` emits a canonical, living-redacted `dist/calendar.ics` feed (`calendarFeedWritten: true`), and `SubscribeCalendarModal` (**Subscribe to Calendar**) exposes a live `calendar.ics` subscription URL while relabeling category checkboxes to **Download Categories (.ics file)** for filtered one-time downloads. Even when `site.canonicalUrl` is unset, `StaticDemoDataSource.getStaticFeeds` falls back to `window.location.origin` plus the base path so `resolveCalendarFeedSupport` still renders **Subscribe to Calendar**; **Export Calendar (.ics)** (**Export Family Calendar**) is shown only when static calendar feeds are explicitly disabled (`staticFeeds: { calendar: false }`) or omitted from the data source.

### Built-in podcast feeds and encrypted feed tokens

Server-hosted Kinloom archives expose eight built-in podcast routes under `/api/podcast/*` (`token`, `token/rotate`, `feed.xml`, `artwork.png`, `audio/*`, `image/*`, `chapters/:episodeId.json`, and `transcript/:episodeId.(vtt|txt)`). Every route sets `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`, and `feed.xml` always emits `<podcast:locked>yes</podcast:locked>` and `<itunes:block>yes</itunes:block>`.

- **Encrypted token lifecycle:** Signed-in `user` accounts (`viewer`+) mint AES-256-GCM encrypted tokens (`v1.<base64url>`) at `GET /api/podcast/token` and revoke prior links immediately via `POST /api/podcast/token/rotate`, which increments `users.podcast_token_nonce` (D1 migration `packages/worker/migrations/0016_user_podcast_token_nonce.sql`). Temporary `invite_viewer` sessions receive HTTP `403`.
- **Fail-closed living-person privacy:** In both `'public'` and `'private'` modes, narratives and documentaries linked to living people are excluded, generated titles, descriptions, chapter titles, and transcripts scrub living names, and `isMediaBlobLinkedToLiving` strips living-linked episode and chapter artwork. Spoken audio files are not automatically redubbed.
- **Static podcast feeds:** When `site.canonicalUrl` is configured on a public static deployment, `kinloom prerender-static` emits canonical `dist/podcast.xml` (`podcastFeedWritten: true`), `dist/podcast/artwork.png`, `dist/podcast/chapters/`, and `dist/podcast/transcripts/` sidecars, and injects `<link rel="alternate" type="application/rss+xml">` autodiscovery tags into public HTML pages.

See [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md) for the complete HTTP contract, caching headers, and R2 enclosure hydration rules.

### Default HTTP security headers and Content Security Policy

`applySecurityHeaders` (`packages/server/src/http/securityHeaders.ts`) attaches strict headers to every response:

- **Application CSP:** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com https://tiles.openfreemap.org https://www.openhistoricalmap.org https://*.openhistoricalmap.org; connect-src 'self' https://tiles.openfreemap.org https://www.openhistoricalmap.org https://*.openhistoricalmap.org; media-src 'self' blob:; worker-src 'self' blob:; object-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com` (no `'unsafe-inline'` scripts; `object-src 'self'` supports same-origin archival PDF `<object>` embedding).
- **Sandboxed media CSP:** Non-PDF `/media/*` and `/sources/*` responses set `Content-Security-Policy: default-src 'none'; sandbox` and `X-Frame-Options: DENY` so uploaded images or documents cannot run scripts or embed in frames. `application/pdf` media responses set `Content-Security-Policy: default-src 'none'; frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` so built-in browser PDF viewers render inline on the same origin.
- **Transport and framing headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (or `SAMEORIGIN` for `application/pdf` media), `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains` on HTTPS origins.

### CSRF origin checks, upload validation, and WAF rules

- **CSRF protection:** Every cookie-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` request must include an `Origin` header matching the Worker's exact origin (`https://archive.example.com`). Mismatches fail with HTTP `403 CSRF_ORIGIN_MISMATCH`.
- **Magic-byte upload checks:** `MediaService` inspects file header bytes for JPEG, PNG, WebP, GIF, and PDF uploads and rejects spoofed `Content-Type` headers with HTTP `415 UNSUPPORTED_MEDIA_TYPE`.
- **Edge WAF rules and security telemetry:** Enable Cloudflare WAF rate limiting on `/api/auth/*` and `/api/media/upload`, and enable redacted security telemetry events (`csrf.rejected`, `auth.magic_link.rate_limited`, `auth.agent_token.rejected`, `media.upload.rejected`) using [Cloudflare Workers observability](../observability.md).

If you discover a security or privacy vulnerability in Kinloom itself, report it privately according to [SECURITY.md](../../SECURITY.md).

## Related topics

- [Install and deploy a Kinloom archive](./installation.md)
- [Configure a Kinloom archive](./configuration.md)
- [Operate, back up, and upgrade a Kinloom archive](./operations.md)
- [Automatic updates, Admin Panel upgrades, and rollback](./automatic-updates.md)
- [Troubleshoot a Kinloom archive](./troubleshooting.md)
- [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md)
- [Cloudflare Workers observability](../observability.md)

## Troubleshooting

For full error runbooks and live edge log streaming with `npx wrangler tail`, see [Troubleshoot a Kinloom archive](./troubleshooting.md).

### "403 CSRF_ORIGIN_MISMATCH" on authenticated edits

- **Symptom:** Authenticated `POST`, `PUT`, `PATCH`, or `DELETE` requests fail with `"403 CSRF_ORIGIN_MISMATCH"`.
- **Cause:** The request `Origin` header does not match the Worker's canonical HTTPS origin (`https://archive.example.com`), or a reverse proxy stripped `Origin`.
- **Resolution:** Access the archive over its exact canonical custom domain without `Host` rewriting, or authenticate CLI/CI automation with `Authorization: Bearer klm_...` instead of browser cookies.

### "422 LIVING_MEDIA_FORBIDDEN" on image or PDF upload

- **Symptom:** Uploading media fails with `"422 LIVING_MEDIA_FORBIDDEN"` and returns `blocked_person_ids`.
- **Cause:** When `privacy.stripLivingPortraits` is `true` (default) or `ARCHIVE_MODE=public`, Kinloom blocks uploads that link directly or via an event to a person classified as effective-living by `resolveEffectiveLiving`.
- **Resolution:** If the subject is deceased, record a verified `death_edtf` date and `is_living: false` first, then retry the upload. If the subject is living on a private archive and you want to allow living-linked photos via API or CLI uploads, set `privacy.stripLivingPortraits: false` in `kinloom.config.yaml` (the browser uploader still blocks living targets, and public builds and PDF/EPUB exports remain fail-closed); otherwise, do not upload linked media for living subjects.

### "409 LAST_ADMIN_PROTECTED" when editing members

- **Symptom:** Removing or demoting an administrator in `/admin` fails with `"409 LAST_ADMIN_PROTECTED"`.
- **Cause:** `AdminService` blocks actions that would leave the archive with zero `admin` accounts.
- **Resolution:** Promote another enrolled member (for example `alex@example.com`) to `admin` first, then demote or remove the previous administrator. Stream live Worker logs with `npx wrangler tail` if auth errors persist.

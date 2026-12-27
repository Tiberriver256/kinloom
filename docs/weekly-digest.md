# Weekly Family Updates Email (`kinloom-weekly-digest`)

Kinloom includes an opt-in, privacy-safe weekly family updates email plugin (`kinloom-weekly-digest`). It compiles structured archival changesets (`revision_batches`) recorded across the Web editor and CLI into a calm weekly summary grouped by change category.

## How Changesets Feed the Weekly Email

Every write records a `change_kind` and short single-line title (`5..120` characters):

| Category (`change_kind`) | Weekly Email Section | Included by Default |
| --- | --- | :---: |
| `addition` | New People, Places & Photos | Yes |
| `story` | New Stories & Memories | Yes |
| `research` | New Research & Sources | Yes |
| `fix` | Corrections & Fixes | Yes |
| `chore` | Excluded (internal maintenance) | No |

When editing in the web drawer, Kinloom infers the category automatically from the live diff and groups consecutive edits on the same person, source, and category within a 60-minute sliding idle window. When using the CLI (`kinloom sync`, `kinloom submit-batch`, `kinloom seed`, `kinloom upload-media`, or `kinloom stories publish`), pass `-m "<kind>: <title>"` or `--kind` and `--title`.

Each compiled digest also includes a 14-day **Upcoming Family Milestones** block (historical birthdays, anniversaries, and memorials computed with `extractUpcomingMilestones`) and substitutes each subscriber's stored `display_name` into the salutation at delivery time (omitting the salutation cleanly when `display_name` is blank).

### Recipe Box compilation and overflow cap

When recent heirloom recipes exist within the weekly window, `compileWeeklyDigest` compiles them into `recipeBox` entries sorted newest-first and adds cleared entries to `totalSubstantiveItems`. Compilation withholds any recipe whose title or slug matches a living person, strips living-person ancestor attributions (keeping deceased ancestor names only), and scrubs living relatives' names from `summary` and `source_era` fields (omitting a field if a living-name check still triggers).

In rendered emails (`emailTemplate.ts`), the **Recipe Box** section displays up to `MAX_VISIBLE_RECIPE_BOX_ITEMS = 6` recipes—each showing title, course, deceased ancestor attribution, era, and summary—and folds any remaining recipes into an overflow link to `/recipes`.

## Privacy & Consent Guarantees

- **Fail-closed living-person privacy wall:** Weekly digests always compile against a `'public'`-mode archive bundle, even on private archives. Any living person, event with a living participant, narrative referencing a living person, or text surface matching a living relative's name is withheld automatically.
- **Explicit opt-in only:** Enabling the plugin never auto-enrolls existing members. Signed-in archive members opt in voluntarily and can unsubscribe in one step via RFC 8058 `List-Unsubscribe-Post` headers or the footer link.
- **Private-archive sign-in handoff:** Links in private-archive emails carry validated `?next=` paths stored server-side in `magic_links.next_path`, while unauthenticated sign-in screens display static route-class copy without exposing entity names.

## Registering the Server and UI Plugins

Register both the server plugin from `@kinloom/server` (`kinloom-weekly-digest`) and the companion UI plugin from `@kinloom/ui` (`kinloom-weekly-digest-ui`, also exported from `@kinloom/ui/plugins/weeklyDigestPlugin`):

```ts
// Worker / server registration
import { createWeeklyDigestPlugin as createWeeklyDigestServerPlugin } from '@kinloom/server';

// React UI registration
import { createWeeklyDigestPlugin as createWeeklyDigestUiPlugin } from '@kinloom/ui';
// Or via subpath export:
// import { createWeeklyDigestPlugin } from '@kinloom/ui/plugins/weeklyDigestPlugin';
```

Passing `{ enabled: false }` to the UI `createWeeklyDigestPlugin` factory returns an inert plugin with zero provider, zero slots, and zero network requests. When active, `kinloom-weekly-digest-ui` wires three `KinloomUiPluginSlots` surfaces:

| UI slot | Component | Visibility gate | Purpose |
| --- | --- | --- | --- |
| `adminSettings` | `WeeklyDigestAdminSection` | `capabilities.canManageSite` | Adds the Admin Editorial Desk (Light/Dark/Plain-Text preview, diagnostics, and test sends) to `/admin`. |
| `indexWidgets` | `WeeklyDigestIndexBanner` | Signed-in `user` sessions | Renders a dismissible opt-in banner on the archive home page. |
| `topBarAccountPreferences` | `TopBarWeeklyDigestSwitch` | Signed-in `user` sessions | Renders a self-service subscription toggle inside `TopBarAccountMenu`, sharing live state with the banner. |

## Enabling & Configuring

1. Set a public HTTPS `SITE_ORIGIN` on your Worker (for example `https://archive.example.org`).
2. Configure Resend (`RESEND_API_KEY` and optional `RESEND_WEBHOOK_SECRET` for bounce/complaint suppression) and verify your sending domain's **SPF**, **DKIM**, and **DMARC** DNS records.
3. Ensure `wrangler.jsonc` includes an hourly cron trigger (`"crons": ["0 * * * *"]`).
4. Go to **Admin → Plugins & Publishing → Weekly Family Updates Email**, toggle **Enable Weekly Updates Email**, verify the Light/Dark/Plain-Text preview, and select **Send Test Email**.

## Unsubscribe & Resubscribe Endpoints

The server plugin exposes public token-verified endpoints for browser links and RFC 8058 mail clients. All responses include `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, and a strict `Content-Security-Policy` (`script-src 'none'`, `frame-ancestors 'none'`).

- **`GET /api/plugins/weekly-digest/unsubscribe?token=<token>`** (`minRole: 'public'`, `csrfExempt: true`): Verifies the 180-day `unsub` HMAC-SHA256 token without mutating state (preventing email-scanner prefetch unsubscribes) and renders an archival HTML confirmation page with a **Confirm Unsubscribe** form. Requests sending `Accept: application/json` without `text/html` receive structured JSON errors (`400 INVALID_TOKEN`, `404 NOT_FOUND`, `503 SERVICE_UNAVAILABLE`).
- **`POST /api/plugins/weekly-digest/unsubscribe`** (`minRole: 'public'`, `csrfExempt: true`): Handles both RFC 8058 `List-Unsubscribe-Post` one-click requests and browser confirmation submissions, reading the token from the query string, form body, or JSON body (capped at `8 KiB`, returning `413 PAYLOAD_TOO_LARGE` when exceeded). Unsubscribing bumps `subscription_nonce` and mints a short-lived (15-minute TTL) `resub` token. Browsers sending `Accept: text/html` receive an archival HTML confirmation page with a **Resubscribe to Weekly Updates** form; JSON callers receive `{ "unsubscribed": true, "resubscribe_token": "..." }`.
- **`POST /api/plugins/weekly-digest/resubscribe`** (`minRole: 'public'`, `csrfExempt: false`): Verifies the 15-minute `resub` token, rejects bounce- or complaint-suppressed addresses (`403 SUPPRESSED`), restores the subscription, and returns an archival HTML confirmation page or JSON response based on the `Accept` header.

### Invalid-Token Rate Limiting

`POST /api/plugins/weekly-digest/unsubscribe` and `POST /api/plugins/weekly-digest/resubscribe` protect against brute-force token probing with an isolate-local sliding-window limiter (`InvalidTokenRateLimiter`) keyed by `cf-connecting-ip`. The limiter counts invalid or expired token failures only (default: `20` failures per `60` seconds per IP) and returns `429 RATE_LIMITED` (HTML or JSON) once exceeded, so valid RFC 8058 proxy bursts from mail providers are never throttled.

## Rotating Unsubscribe HMAC Secrets

Unsubscribe and resubscribe tokens are signed with WebCrypto HMAC-SHA256 using two write-only secret fields stored in `plugin_setting_secrets` under **Admin → Plugins & Publishing → Weekly Family Updates Email**:

- **`unsubscribe_hmac_secret`**: Primary signing secret. When left unset, the plugin derives a default signing key via `derivePluginSigningKey('kinloom-weekly-digest-unsub-v1')`.
- **`unsubscribe_hmac_secret_prev`**: Optional previous signing secret accepted during constant-time token verification (`verifyDigestToken`) so links in previously delivered emails remain valid across rotations.

To rotate secrets without invalidating active 180-day unsubscribe links:

1. Copy the existing `unsubscribe_hmac_secret` value into `unsubscribe_hmac_secret_prev`.
2. Enter a new high-entropy secret in `unsubscribe_hmac_secret` and save plugin settings.
3. Keep `unsubscribe_hmac_secret_prev` populated until previously sent 180-day unsubscribe tokens have expired, then clear it.

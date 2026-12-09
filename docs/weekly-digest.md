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

## Privacy & Consent Guarantees

- **Fail-closed living-person privacy wall:** Weekly digests always compile against a `'public'`-mode archive bundle, even on private archives. Any living person, event with a living participant, narrative referencing a living person, or text surface matching a living relative's name is withheld automatically.
- **Explicit opt-in only:** Enabling the plugin never auto-enrolls existing members. Signed-in archive members opt in voluntarily and can unsubscribe in one step via RFC 8058 `List-Unsubscribe-Post` headers or the footer link.
- **Private-archive sign-in handoff:** Links in private-archive emails carry validated `?next=` paths stored server-side in `magic_links.next_path`, while unauthenticated sign-in screens display static route-class copy without exposing entity names.

## Enabling & Configuring

1. Set a public HTTPS `SITE_ORIGIN` on your Worker (for example `https://archive.example.org`).
2. Configure Resend (`RESEND_API_KEY` and optional `RESEND_WEBHOOK_SECRET` for bounce/complaint suppression) and verify your sending domain's **SPF**, **DKIM**, and **DMARC** DNS records.
3. Ensure `wrangler.jsonc` includes an hourly cron trigger (`"crons": ["0 * * * *"]`).
4. Open **Admin → Plugins & Publishing → Weekly Family Updates Email**, toggle **Enable Weekly Updates Email**, verify the Light/Dark/Plain-Text preview, and select **Send Test Email**.

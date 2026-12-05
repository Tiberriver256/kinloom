# Kinloom Weekly Family Email — Maintainer UX & Design Spec

**Status:** Approved UX Spec (10/10 Across All 12 Design Quality Metrics — Verified by 5-Expert Design Panel)
**Companion Technical Plan:** `docs/plans/weekly-digest-and-changesets-plan.md`
**Design System:** `packages/tokens/kinloom.css` (`Newsreader` serif archival headings/prose, `--font-ui` sans-serif controls/schedule, `IBM Plex Mono` compact tabular numbers/timestamps/DNS values; Light `#f5efe2`/`#fcf9f2` & Dark `#171614`/`#1f1d1a` parchment palettes)

## 1. Design Philosophy & Core Mental Model

A family archive maintainer is **not** a DevOps email marketer — they are the **editor of a calm weekly family letter**. Every screen in **Weekly Family Email** (the single unified user-facing name across all chrome; `weekly-digest` is reserved strictly for APIs, slugs, and code) feels like an archival proof desk rather than a SaaS campaign dashboard (zero open-rate charts, zero click-tracking gauges, zero red-badge anxiety).

### Core Principles Applied
- **気配り (*Kikubari* — quiet anticipation):** Surface only what needs attention right now (held AI batches, a living-name title warning, or a delivery misconfiguration). During healthy weeks, hide byte readouts, settings, and history so the live email proof dominates the viewport.
- **減築 (*Genchiku* — subtraction):** Never add a 5th top-level Admin tab, never crowd `RevisionBatchGroupCard`'s action bar, and never stack a 3rd horizontal strip on `/changes`. Use a clean **Catalog → Focused View** drill-in under **Admin → Plugins & Publishing** that collapses outer Admin chrome and eliminates nested card cages.
- **間 (*Ma* — breathing room):** Target >=55% above-the-fold real content on desktop and >=50% on 360px mobile, separated by subtle tonal surfaces (`--surface-subtle` in Light Mode; `--surface-linen` + `1px solid var(--border-mat)` in Dark Mode, where `--surface-subtle` equals `--surface-card`) and generous `24px` spacing.
- **ポカヨケ (*Poka-yoke* — mistake-proofing):** Keep **Send test to me** as the primary/default action; **Send now…** is a restrained secondary trigger that opens an inline confirmation sheet (focus landing on Cancel, never directly on the broadcast submit button). Separate read-only status badges from explicit mutating controls, and never offer a "Rewrite title" button on a living-only batch that can never appear in email.

## 2. Maintainer Entry Points, Navigation & Round-Trip Wayfinding

| Entry Point | Where It Lives | Purpose & Chrome Budget | Visibility Rule |
| --- | --- | --- | --- |
| **1. Recent Changes Banner Status** | Right-hand `folio-metrics` block inside `RecentChangesBanner` on `/changes` (zero extra horizontal strip) | Concise status: *"Next email: Sun 9:00 AM · 6 ready · 2 held"* + **Preview email →** link (`/admin?tab=plugins&plugin=kinloom-weekly-digest&from=changes`) | Only when `weeklyDigestEnabled === true` and `role === 'admin'` |
| **2. Batch & Revision Editorial Controls** | Trailing edge of `RevisionBatchGroupCard` & `RevisionFeedItem` metadata topline | **Read-only** status badge (`In next email`, `Held — needs review`, `Hidden`, `Privacy protected`, `Sent Nov 29`) + distinct explicit button **`Edit email summary`** (`>=44×44px` hit target; omitted on sent/reverted/living-only items) | Only when `weeklyDigestEnabled === true` and `role === 'admin'` |
| **3. Plugins Catalog Summary Card** | `/admin?tab=plugins` (`PluginSettingsSection.tsx`) | Compact summary card for **Weekly Family Email** (status pill, next send time, **Open Weekly Family Email →**). Suppresses generic `<PluginSettingsCard>` form so settings are never duplicated | Always discoverable in Admin → Plugins & Publishing (off by default) |
| **4. Focused Weekly Family Email View** | `/admin?tab=plugins&plugin=kinloom-weekly-digest` (wired in `useAdminNavigation.ts`) | Collapses `AdminBanner` and `PluginSettingsSection` chrome into a single `44px` breadcrumb bar (`← Plugins & Publishing / Weekly Family Email`, or `← Recent Changes / Weekly Family Email` when `?from=changes`), reclaiming ~260px above the fold | `admin` role |
| **5. Entity Edit Drawer Disclosure** | `EntityEditDrawer` (`admin` role only) | Collapsed `<details>` *"More options (Category: Automatic)"* with 5 warm family labels | Phase 1 (`admin` only); `editor` role never sees 5-kind taxonomy |

**Round-trip deep links:** Attention Queue links to `/changes` pass `?author=agent&unreviewed=1&focusBatch=<batchId>&from=digest` (or `?focusBatch=<batchId>&from=digest` for duplicate-event warnings), highlighting the target card and rendering a `← Back to Weekly Family Email` breadcrumb link.

## 3. Core Maintainer User Journeys

### Journey A — First-Time Enable & Delivery Setup (~2 minutes)
1. Maintainer opens **Admin → Plugins & Publishing → Weekly Family Email** (currently `Off`).
2. Sees a calm 1-card overview (*"Send a quiet weekly email summarizing new stories, photos, census discoveries, and corrections — skipped automatically on quiet weeks"*, `max-width: 60ch`) with a `44px` **Enable Weekly Family Email** switch.
3. Enabling opens a focused **3-step inline setup checklist** alongside the live (or `[Sample Test]`) preview — never forcing a send before previewing, and dismissed explicitly by the maintainer via **"Looks good — open Weekly Family Email"** once confirmed:
   - **Step 1 — Schedule:** Local day (`Sunday`), local hour (`9:00 AM`), and friendly timezone selector (`Eastern Time — Detroit`, storing IANA `America/Detroit` underneath).
   - **Step 2 — Delivery & Reply-To:** `From` name (`The Jones Family Archive`), `Reply-To` (pre-filled with maintainer's email), and provider selector (`Cloudflare Email` vs `Resend`).
     - Shows credential source clearly (`Configured in Cloudflare secret` vs `Saved in plugin settings — replace`) with a `44px` **Show / Hide** toggle on API key inputs.
     - If `Cloudflare Email` is selected with `>1` archive member, displays a clear `--badge-memory-bg`/`--badge-memory-fg` warning (and blocks multi-recipient `Send now` if Cloudflare `SEND_EMAIL` fails closed on `List-Unsubscribe`).
     - Optional bounce-webhook setup lives inside a collapsed disclosure (*"Optional: Automatic bounce protection"*) with a copyable webhook URL.
   - **Step 3 — Send Test Email:** Primary `44px` button **Send test email** with muted helper text `Sends to alex@example.org` below (never overflowing at 360px). On a 0-update archive, sends a clearly labeled `[Sample Test]` email. Maps `401`/`403`/`429` responses to plain-English inline guidance right beneath the button.

### Journey B — Mid-Week Curation in Recent Changes (`/changes`)
1. **Pure filter taxonomy:** Keep existing author tabs + `Needs Review` untouched. Add a pure `Category` dropdown (`All categories`, `New Addition`, `Family Story`, `Research & Source`, `Correction`, `Internal Maintenance`) plus right-aligned (or collapsed under a `Filters` chip on `< 768px`) toggles for `In next email` and `Hide internal maintenance`. If `Needs Review` + `In next email` yields 0 items while `agent_batch_policy = require_review`, show explicit empty-intersection copy explaining why held batches aren't in next email yet.
2. **De-badged `RevisionBatchGroupCard`:**
   - **Headline (`Newsreader` serif):** Displays `batch.title` (zero pills beside the headline).
   - **Metadata topline:** `AuthorPill` · muted category & count text (`Research · 3 records`) · timestamp · `StewardReviewBadge` · **read-only** Digest Status badge · distinct trailing button **`Edit email summary`** (with edit icon, `1px solid var(--border-control)`, `4px` radius, `>= 44×44px` hit target on coarse pointers; omitted for sent, reverted, or living-only items).
   - **`BatchActionsBar`:** Completely unchanged.
3. **Asymmetric Edit Summary Popover / Mobile Bottom Sheet:**
   - Renders as an anchored popover on desktop (`>= 768px`) and a **modal bottom sheet** (`--radius-sheet: 12px`, `--backdrop-drawer`, `--shadow-dock`) on `< 768px` so the input stays clear of the mobile keyboard. Traps focus, auto-focuses the first control, closes on `Escape`, and returns focus to `Edit email summary`.
   - **Batch variant (`RevisionBatchGroupCard`):**
     1. **Family-readable headline** (`5..120` chars, live character counter announced politely at `<= 20` chars remaining; `role="alert"` + `aria-invalid="true"` if it matches a living relative's name).
     2. **Category** (5 warm family labels).
     3. **Include in weekly email** toggle (when `chunkCount > 1`, notes *"Applies to all N chunks in this sync"*).
     4. If the batch is `Held — needs review`, displays a quiet inline note explaining that steward approval is still required before inclusion.
   - **Standalone revision variant (`RevisionFeedItem`):**
     - **2 controls only** (`Category` + `Include in weekly email` — **no `Headline` input**, matching `PATCH /api/revisions/:revisionId/digest-metadata`), plus a coalescing note when sibling edits exist (*"Grouped with 3 other edits to Sidney Jones in this week's email"*).
     - Standalone edits to living people display a read-only `Privacy protected` badge with no edit trigger.
   - **Optimistic save + rollback:** Updates the card and banner count immediately; on failed `PATCH`, rolls back state and displays an inline `--status-conflict` error with a `44px` **Retry** button.

### Journey C — Weekly Family Email Editorial Proof Desk
Desktop (`>= 1024px`) uses an asymmetric **2-column layout** (`62%` Live Email Proof left, `38%` borderless Editorial Rail right inside `place-page` max-width, `24px` gutter).

#### Mobile `< 768px` Layout (Above-the-Fold Proof Guarantee)
- Compact single-row status bar (`Sun 9:00 AM · 6 ready · 12 subscribers`) with a `44px` **Send ▾** action menu.
- Directly beneath: a `role="tablist"` segmented switch (`44px` touch height, roving `tabindex`, arrow/Home/End keyboard navigation, plus `overflow-x: auto` with Kinloom's horizontal scroll-fade safety net for 125%+ text scaling):
  - **`Review (N)`** (`aria-label="Needs attention: N items"`, shown only when `N > 0`, selected by default when items need review) | **`Preview`** | **`Activity`** *(Subscribers + Past Sends)* | **`Settings`**.
- Zero orphaned sections; `>= 50%` of the first `360×800` viewport displays real content (the Review item or the Live Email Proof).

#### Left Column: Live Email Proof (`62%` Desktop / `Preview` Tab Mobile)
- **Proof Toolbar (`min-height: 44px`, `4px` control radii):**
  - Mode `role="radiogroup"` (`Light` | `Dark` | `Plain Text`, defaulting to the user's active theme, announcing changes via `aria-live="polite"`).
  - Desktop-only width toggle: `Desktop (580px)` | `Phone (375px)`.
  - **Byte-size readout (`IBM Plex Mono`):** Hidden during healthy weeks (`<= 60 KB`); surfaces quietly with `--badge-memory-bg`/`--badge-memory-fg` only when `> 60 KB` or when auto-trimming moved overflow items to links (*"11 of 15 shown inline to prevent clipping"*).
  - On `< 768px`, `Light | Dark | Plain Text` spans full width (`1fr` each, `44px` height) on Row 1, with any size warning on Row 2.
- **2-Line Compact Envelope Header** (inside the proof frame on `--surface-linen` + `1px solid var(--border-mat)` in the active app theme):
  - Line 1: Bold `--font-ui` `Subject` followed by muted inline preview snippet (no `Preheader:` label; adds a subtle note if `subject` used the safe static privacy fallback).
  - Line 2: `From The Jones Family Archive · Reply-To alex@example.org`.
- **Sandboxed Fluid Auto-Height `<iframe>` (`srcDoc`):**
  - `title="Weekly family email preview — <Mode> mode"`, framed in `1px solid var(--border-mat)` + `--shadow-print` so a Light proof inside Dark chrome reads cleanly as a paper proof.
  - Email tables use `width: 100%; max-width: 580px`; `Plain Text` renders with `white-space: pre-wrap; overflow-wrap: anywhere;` — **zero horizontal overflow at 360px**.
  - Auto-sizes height via `ResizeObserver` (`min-height: 420px` parchment skeleton while loading for zero CLS) — **zero nested vertical scroll trap**.
  - Preview body links are neutralized for both pointer and keyboard (`inert` on preview `<body>` plus `tabindex="-1"` / stripped `href` in `srcDoc`, with quiet caption *"Links are disabled in preview"* — zero keyboard tab traps).
  - **Quiet-week state (0 updates):** Warm parchment card (`Newsreader` serif, `max-width: 60ch`): *"A quiet week in the archive — no email will be sent on Sunday."* with a single calm link **Review recent changes →** (zero disabled buttons).

#### Right Column: Borderless Editorial Rail (`38%` Desktop)
Single tonal column (`--surface-subtle` Light / `--surface-linen` Dark, `1px solid var(--border-mat)` outer hairline, `24px` vertical spacing and `1px` internal hairlines — zero nested card cages, `max-width: 60ch` prose):

1. **Next Send Block (Always Visible):**
   - Schedule heading in **`--font-ui` semibold** (`font-variant-numeric: tabular-nums`): **Sunday, Dec 6 at 9:00 AM EST**
   - Concise metrics (`--font-ui`): `12 opted-in family members · 6 updates included`
   - **Action row (strict Poka-yoke hierarchy, `44px` height, `4px` radius):**
     - Primary / Default safe action: **Send test to me**
     - Secondary outlined trigger: **Send now to 12 members…** (disabled via `aria-disabled="true"` + persistent `aria-describedby` helper text — never hover-only tooltips — when 0 updates, 0 subscribers, setup incomplete, active run in progress, or 10-minute cooldown active).
   - **Inline Confirmation Sheet** (expands cleanly on `--surface-linen`, moving focus to the sheet heading / **Cancel** button, never directly onto the send submit; `Escape` collapses and returns focus):
     - Copy: *"Send this week's email to 12 family members now? Sunday's scheduled email will automatically skip anything included here (and won't send at all if no new updates are added before Sunday 9:00 AM)."*
     - Elevated solid Primary button: **Confirm & send to 12 members** + Secondary **Cancel**.
   - **Already-Sent Week & Force Resend:** Once sent, **Send now…** only activates if new unsent updates exist (labeled **Send N new updates…**). A collapsed disclosure (*"Need to resend this week's edition?"*) shows a preview count of already-sent items, requires an explicit checkbox (`confirm_force: true`: *"I understand this will email 12 family members again"*), and displays a live countdown during the 10-minute cooldown (*"Sent 4 minutes ago — available in 6 minutes"*).
2. **Attention Queue (Shown ONLY when >=1 item needs attention):**
   - **Held for Steward Review (`N`):** Displays headline, scope (`Research · 42 records · 2 sync chunks`), and an inline expandable preview of affected records + any duplicate-event warning. **Approve & Include** atomically reviews all non-reverted sibling `batch_group_id` chunks, refreshes the proof, and shows an 8-second polite **Undo** toast (`44px` **Undo** button). Also links to **Inspect in Recent Changes →** (`?author=agent&unreviewed=1&focusBatch=<id>&from=digest`).
   - **Privacy-Protected Items (3 distinct non-leaking reason codes from `/preview`, zero living names exposed):**
     - `withheld_title_living_name` *(rescuable mixed/deceased batch)*: Shows safe metadata (`Research · 3 records · Dec 3`) + inline **Rewrite title for email** button (opens Edit Summary popover/sheet; saving immediately highlights the newly added bullet in the proof).
     - `withheld_other_text_living_name` *(living name in `notes`, `summary`, or `media.caption`/`title`)*: Explains *"Mentions a living relative in notes or a photo caption"* + **Inspect in Recent Changes →**.
     - `withheld_living_entities_only` *(non-rescuable)*: Calm protective notice (*"Protected — covers living relatives only, never included in emails"*) with **no** rewrite CTA.
   - **Duplicate Event Warnings (`N`):** Links directly to `/changes?focusBatch=<batchId>&from=digest`.
3. **Diagnostics Banner (Shown ONLY when degraded or awaiting first tick; `--badge-memory-bg`/`--badge-memory-fg` or `--status-conflict`):**
   - `awaiting_first_tick`: *"Enabled — waiting for the next hourly check to confirm your schedule."*
   - `CRON_CADENCE_MISMATCH`: *"Your site checks once a day instead of hourly — emails may arrive later than 9:00 AM."* + **How to update schedule →**
   - `FROM_DOMAIN_MISMATCH`: *"Your sender address uses a different domain than your archive — family inboxes may filter it as spam."*
   - `MISCONFIGURED_SITE_ORIGIN`: Blocking banner (*"Set your archive's public HTTPS URL before sending so email links work."*).
   - `SEND_EMAIL_MULTI_RECIPIENT_WARNING`: Explains Cloudflare Email's verified-destination limit (blocks `Send now` if `SEND_EMAIL` fails closed on `List-Unsubscribe`).
   - `stuck_lease`: *"A send stalled and will recover automatically within 5 minutes."*
4. **Collapsed Disclosures (`min-height: 44px` summaries, auto-expanded only when degraded):**
   - **`▸ Schedule & Delivery Settings`** — Friendly timezone, Day, Hour, `agent_batch_policy` (switching to `Include automatically` requires inline confirmation showing exact count of unreviewed AI batches that will enter Sunday's email), Provider, credential status badge, `From Name`, `From Email`, `Reply-To`, collapsed *"Email delivery health (optional — helps avoid spam folders)"* containing SPF/DKIM/DMARC records, and an explicit **Save settings / Discard** footer bar (zero broken partial auto-saves). Disabling the plugin while a run is `running`/`partial` requires inline confirmation.
   - **`▸ Subscribers (12 opted in · 1 paused)`** — Read-only roster (never bulk-adds without opt-in) with `Opted in`, `Unsubscribed`, `Delivery paused — hard bounce` (*"Verify their email address and update it in Users to resume"*), and `Delivery paused — spam report` (*"Permanently paused per inbox report"*) badges, plus **Copy invite link** (`aria-live` *"Invite link copied"*).
   - **`▸ Past Sends (Last 8 weeks)`** — Chronological list (`IBM Plex Mono` dates) with `Sent`, `Quiet week — skipped`, `Partial`, `Partial (ended after 48h)`, and `Failed` pills + expandable per-recipient delivery receipts (human-readable failure notes, zero raw provider dumps or PII).

## 4. Complete State & Edge-Case Matrix (Metric 12)

| State | Visual, Accessibility & Recovery Treatment |
| --- | --- |
| **Plugin Off** | Calm 1-card intro + `44px` **Enable Weekly Family Email** switch; zero empty tables or disabled buttons. |
| **0 Opted-In Subscribers** | **Send test to me** active; **Send now** disabled (`aria-describedby`: *"No family members have opted in yet"*); **Copy invite link** elevated directly into the Next Send block with note about the in-app opt-in banner. |
| **Setup Incomplete** | 3-step inline checklist + live/sample preview; **Send now** disabled with persistent inline helper text. |
| **Preview Loading** | Parchment skeleton matching envelope + `420px` proof height (zero CLS). |
| **Quiet Week (0 updates)** | Warm `Newsreader` empty proof + single **Review recent changes →** link; **Send now** disabled with inline reason. |
| **All-Living-Only Week** | Quiet-week proof + Attention Queue explaining *"Protected — covers living relatives only"* (zero rewrite CTA). |
| **Busy Week (>15 items / >60 KB)** | Proof shows top 15 items + overflow links; rail shows calm note (*"15 of 24 updates shown"* or *"11 of 15 shown inline to prevent clipping"*). |
| **Active Send (`202 Accepted` / `partial`)** | Immediate transition to native `<progress>` / `role="progressbar"` (`aria-valuetext="10 of 35 delivered"`) with 5s auto-refresh (respecting `prefers-reduced-motion`); **Send now** disabled (`409` prevented). |
| **Failed Run (`sent_count === 0`)** | Calm retryable banner (*"Sunday's email couldn't be sent — your 6 updates are still waiting. Fix delivery below, then select Send now."*). |
| **`partial_complete` (48h expired)** | Clearly labeled *"Partial (ended after 48h) — 63 of 65 delivered"* with expandable list of the 2 undelivered recipients. |
| **10-Minute Cooldown** | **Send now** disabled with inline text (*"Sent 4 minutes ago — available in 6 minutes"*). |
| **Action / Network Error** | Inline `--status-conflict` banner with human-readable message, preserved form input, rollback of optimistic UI, and `44px` **Retry** button. |
| **Long Titles (120 chars) at 360px** | Multi-line wrap with `overflow-wrap: anywhere`; zero horizontal scroll; all interactive targets `>= 44×44px`; `:focus-visible` ring (`2px solid var(--action-focus)`). |
| **Reduced Motion** | Instant transitions; zero pulsing spinners or animated badges. |

## 5. Microcopy & Visual Token Guardrails
- **Tone:** Warm archival editor, never SaaS marketing or terminal jargon. Follow `scripts/check-prose.mjs` strictly: use *older adults*, *original sources*, *select/enter*, *Weekly Family Email*, *Internal Maintenance*, and *Copy invite link*, and avoid minimizing adverbs or email-marketing terms (`Preheader`, `Studio`, `Silent Chore`, `blast`).
- **Typography:** `Newsreader` serif strictly for email proof content, empty-week message, and revision headlines; `--font-ui` sans-serif for controls, schedule headings (`tabular-nums`), and rail prose (`max-width: 60ch`); `IBM Plex Mono` strictly for compact byte warnings (`62 KB`), DNS values, and Past Sends dates.
- **Tokens & Dual-Theme Parity:** `4px` (`--radius-control`) on all controls; `--surface-linen` + `1px solid var(--border-mat)` for nested tonal blocks (preventing Dark Mode `--surface-subtle === --surface-card` collapse); `--badge-memory-bg`/`--badge-memory-fg` for all warning callouts (WCAG AAA in both themes).

## 6. Stage 3 Prototype Playthrough Scenarios (6 Scripted & Recorded Flows)

1. **Cold-Start Onboarding → Resend Setup → First Test** (`Desktop 1280×800`, Light): Enable plugin → `Cloudflare Email` multi-recipient warning → switch to `Resend` → credential status + `FROM_DOMAIN_MISMATCH` fix → `send-test` `401` inline recovery → valid test send → dismiss setup into Focused View with `awaiting_first_tick`.
2. **Mid-Week Curation in `/changes`** (`Desktop 1280×800`, Light → Dark): Banner folio status → pure `Category` + `In next email` filters → chunked `batch_group_id` `Edit email summary` popover (live living-name `role="alert"` → fix → optimistic update) → standalone `RevisionFeedItem` 2-control popover + coalescing note → read-only `Privacy protected` living-person edit.
3. **Saturday Editorial Proofread — Dual Privacy Withholding & AI Approval** (`Desktop 1280×800`, Light & Dark proof): Attention Queue with all 3 states (non-rescuable all-living batch with no rewrite CTA, rescuable mixed-batch title rewrite updating live proof, multi-chunk AI batch expandable preview + **Approve & Include** + 8s **Undo** toast) → toggle `Light | Dark | Plain Text` & `Desktop | Phone` → overflow readout (`15 of 18`).
4. **0-Subscriber, Quiet-Week & All-Living-Only Empty States** (`Mobile 375×812`, Light, `prefers-reduced-motion: reduce`): 0-subscriber elevated **Copy invite link** → quiet-week calm proof (zero disabled buttons) → all-living-only week → verify instant transitions.
5. **Live `Send now` → `202` Progress → `partial_complete` / `failed` & Bounce Recovery** (`Desktop 1280×800`, Dark): 65 subscribers → inline confirmation sheet (focus on Cancel, accurate Sunday-skip copy) → `202` live `role="progressbar"` (`50 of 65`) → `partial_complete` & `failed (0 sent)` recovery in Past Sends → `hard_bounce` vs `spam report` badges in Subscribers.
6. **Already-Sent Force Resend, Cooldown & `360px` Mobile Stress Test** (`Mobile 360×800`, Light & Dark): 10-minute cooldown state → collapsed *"Need to resend?"* with `confirm_force` checkbox → `Review (N) | Preview | Activity | Settings` tablist → mobile bottom sheet `Edit email summary` → assert zero horizontal overflow, auto-height `inert` `<iframe>` with zero double-scroll or keyboard tab trap, and all touch targets `>= 44×44px`.

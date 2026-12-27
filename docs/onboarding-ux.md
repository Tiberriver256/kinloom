# First-Time User Onboarding, Empty States, and Plugin Seam

Kinloom guides new visitors, editors, and administrators without blocking navigation or adding invasive telemetry.

## Role-Tailored Journeys

`resolveOnboardingRole` maps each session into three canonical audiences:

| Audience | Persistence | Checklist Surface | Primary Focus |
| :--- | :--- | :--- | :--- |
| `viewer` (`anonymous` or `invite_viewer`) | Browser `localStorage` (`kinloom.onboarding.v1:<origin>`) | `IndexPage` (`/`) | Explore the tree, open a Person Profile, trace the map or timeline, and open the archive guide. |
| `editor` (signed-in member) | D1 `user_onboarding_state` via `/api/auth/me/onboarding` | `IndexPage` (`/`) | Add or edit a record, review original sources, upload a scan, and inspect revision history. |
| `admin` (signed-in administrator) | D1 `user_onboarding_state` via `/api/auth/me/onboarding` | `AdminPage` (`/admin`) | Verify system diagnostics, confirm initial records, create a family invite link, and review plugin settings or backup tokens. |

## Persistence and First-Login Detection

- Migration `packages/worker/migrations/0008_user_onboarding.sql` adds the `user_onboarding_state` table.
- `AuthService.resolveOrEnrollUser` captures first login (`priorLastLoginAt === null` or newly enrolled user) **before** updating `users.last_login_at`, recording `first_login_pending = 1`.
- `GET /api/auth/me/onboarding` returns `{ state, is_first_login, should_auto_open_tutorial_modal }` for signed-in users and a default unpersisted state for anonymous or invite viewers.
- `PUT /api/auth/me/onboarding` enforces authentication (`401` otherwise) and CSRF origin validation, applying idempotent set unions to `completed_step_ids`, `skipped_step_ids`, and `completed_chapter_ids`.

## Guide Menu and Re-Entry

`ExplorerTopBar` provides a persistent **Guide** menu (desktop pill and mobile Archive Menu group) with:

1. **Archive Guide / Interactive Tutorials** (delegates to any tutorial launcher registered via `registerTutorialLauncher` for `#53`).
2. **Getting Started Checklist** (re-opens the checklist even after dismissal or completion).
3. **Keyboard Shortcuts** (accessible dialog using `useDialogFocusTrap`).
4. **Reset Onboarding Progress** (clears completed steps/chapters and re-opens the checklist).

## Contextual Empty States

All six primary views (`IndexPage`, `TreePage`, `MapPage`, `TimePage`, `EvidencePage`, and `AdminPage`) reuse `EmptyStateNotice` and distinguish two cases:

- **Unseeded archive (`totalCount === 0`):** Explains what belongs on the view and renders role-appropriate creation or orientation actions.
- **Active filter mismatch (`totalCount > 0 && visibleCount === 0`):** Explains the active filter and renders a one-click reset action.

## Registering Plugin Onboarding Steps

Plugins extend `KinloomUiPlugin` with either static `onboardingSteps` (validated fail-fast at startup) or dynamic `getOnboardingSteps(ctx)` (fault-isolated at render time):

```ts
import type { KinloomUiPlugin } from '@kinloom/ui';

export const myPlugin: KinloomUiPlugin = {
  id: 'kinloom-example',
  name: 'Example Plugin',
  onboardingSteps: [
    {
      id: 'kinloom-example:first-step',
      title: 'Try the example feature',
      description: 'Open the example view to explore records contributed by this plugin.',
      minRole: 'editor',
      order: 200,
      targetRoute: '/example',
    },
  ],
};
```

Validation rules enforced in `validateAndCompileUiPlugins`:

- Step `id` must be non-empty, globally unique, and must **not** start with the reserved `core:` prefix.
- `title` (`<= 100` chars) and `description` (`<= 280` chars) are required.
- `targetRoute` and `action.kind === 'route'` targets must be safe internal paths starting with `/` (rejecting `//` and `javascript:`).
- At most 5 primary steps render inline; extra plugin steps collapse cleanly under `"More plugin guides (+N)"`.

## Enriched Invite Preview and Living-Person Redaction

When an unauthenticated visitor opens `/invite/:token?next=...`, `PrivateArchiveGate` calls `GET /api/auth/invite/:token/preview?next=...` via `HttpWikiDataSource.previewInvite` before redeeming a guest pass:

- **Active invite responses:** Return `{ status: 'active', label, expires_at, destination }` with `referrer-policy: no-referrer` and `cache-control: private, no-store`. Each resolved `destination` includes `kind`, `title`, and optional `description` and signed `imageUrl` (`?og=v1.<sig>`, signed in `finalizeInvitePreviewDestination` for eligible `/og/` targets while `/og/site.png` remains unsigned). `PrivateArchiveGate` renders `label` (for example, `Shared by Clara Alder`) as an attribution badge and renders `GateDestinationPreviewCard` in a warm linen preview block above the primary guest action with the `1200x630` preview artwork (`imageUrl`), destination kind label, title, and `description` (falling back to gate lead copy when `description` is omitted). If the preview image fails to load (`onError`), `GateDestinationPreviewCard` hides the image container and keeps the kind label, title, and summary copy visible.
- **Supported destination kinds:** All 15 shareable Open Graph route kinds: deceased `/person/:slug` (`person`), `/place/:slug` (`place`), `/places` (`places`), `/tree` including `?surface=fan&anchor=&focus=&branch=` (`tree`), `/map` (`map`), `/kinship` (`kinship`), `/time` (`time`), `/evidence` including `?read=&page=` and `?tab=` (`evidence`), `/stories` (`stories`), `/story/:slug` and `/stories/:slug` (`story`), `/recipes` (`recipes`), `/recipes/:slug` (`recipe`), `/books` including `?format=` and `?volume=` (`book`), `/podcast` including `?audio=&t=` (`podcast`), and `/media/:id` or `?item=` (`media`). `resolveInvitePreviewDestination` delegates to `resolveOgPreviewTargetForPath` and `resolveRouteOgMetadata` in private mode, falling back to active `narrative` entities in storage when no compiled `/stories/<slug>.story.json` asset exists.
- **Living-person redaction:** The server never returns a living person's name, birth details, or raw URL slug. Targets resolving to a living person (explicit `is_living: true` or born within the living-cutoff window without a death date), a story linked to a living person, a recipe attributed to a living person, a place whose title or `description` mentions a living person (`packages/server/src/http/invitePreviewDestination.ts`), a title mentioning a living person, or an Ancestor Fan Chart / tree link (`/tree?surface=fan&anchor=&focus=&branch=`) whose `anchor` or `focus` resolves to a living person (`{ status: 'living' }` fail-closed in `packages/server/src/http/ogPreviewKey.ts`) return `destination: null`, and the gate falls back to static route-class copy (including `/people`, `/books`, `/recipes`, and `/recipes/:slug`).
- **Fail-closed zero-oracle boundary:** The server does not query archive entities unless `authService.previewInvite` confirms `status === 'active'`. Expired, revoked, and unknown tokens always return `{ status, label: null, expires_at: null, destination: null }` with `referrer-policy: no-referrer` and `cache-control: private, no-store`. Link-preview crawler HTML in `buildGenericInvitePreviewHtml` stays generic and never exposes private archive titles.

### Direct Private Links, Pasted Invites, and Shared OG Route Contract

- **Signed-out direct private link previews (`GET /api/og/preview`):** When an unauthenticated visitor opens a direct private link carrying a signed `?og=` key without an invite token, `PrivateArchiveGate` (`packages/ui/src/components/wiki/PrivateArchiveGate.tsx`) calls `useOgDestinationPreview` (`packages/ui/src/components/wiki/privateArchiveGateHelpers.ts`), which queries `GET /api/og/preview?path=...&og=...` via `dataSource.previewOgDestination`. The server handler (`createOgPreviewRouteHandler` in `packages/server/src/http/routes/og/ogAuth.ts`) requires private mode with a configured `sessionSecret`, pre-verifies canonical-ID routes with `preVerifyExpensiveOgPreviewRoute`, scrubs living people and living-mentioning places, and returns uniform `200 { destination: null }` responses with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer` on invalid keys or redacted targets.
- **Pasted invite URL `?next=` preservation:** When a visitor pastes a full invite URL into the gate input, `parseInviteInput` (`packages/ui/src/components/wiki/authErrorCopy.ts`) extracts the invite token and preserves any safe `?next=` query parameter via `readSafeNextQueryParam` so the gate redirects to `/invite/:token?next=...` instead of dropping the deep link.
- **Unified `@kinloom/core` OG route contract:** `packages/core/src/ogRouteContract.ts` defines the canonical OG route kinds (`OG_STATIC_ROUTE_TO_KIND`), entity route prefixes (`OG_ENTITY_PREFIX_TO_KIND`), allowlisted query parameters (`OG_ALLOWLISTED_QUERY_PARAMS_BY_KIND`), and strict segment/query sanitization shared across UI gate previews, server OG handlers, and static prerender builds.

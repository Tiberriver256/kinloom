# Kinloom architecture

**Diataxis mode:** Explanation and reference.

`Tiberriver256/kinloom` is an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit built with TypeScript, React, a CLI, and Cloudflare Workers, D1, and R2. Kinloom separates archival domain rules, Typst book-publishing backends, portable HTTP transport, Cloudflare infrastructure bindings, React presentation, CLI tooling, a public-domain demo application, and an end-user documentation site into eleven npm workspaces. This document explains the package dependency graph, hexagonal ports, incremental bundle patching, UI architecture, living-person privacy boundary, and automated CI invariants. For the historical rationale behind major trade-offs, see the [Kinloom Architecture Decision Records](../adr/README.md).

## Monorepo package dependency graph

Published packages under `packages/` release on a lockstep version alongside the private `examples/demo` and `apps/docs` workspaces. Dependencies flow strictly downward with zero runtime, type-inclusive, or dynamic-import cycles.

```mermaid
flowchart TB
  accTitle: Kinloom monorepo package dependency graph
  accDescr: Flowchart showing downward workspace dependencies from worker, CLI, UI, demo, docs, and book-backend packages to server, core, and tokens with zero circular edges.
  tokens["@kinloom/tokens (CSS & DTCG tokens)"]
  core["@kinloom/core (Domain, EDTF, Privacy, Patcher, Ports)"]
  bookStatic["@kinloom/book-backend-static (Static Typst/EPUB)"]
  bookGha["@kinloom/book-backend-github-actions (Scheduled Typst/EPUB)"]
  bookContainer["@kinloom/book-backend-cloudflare-container (Container Typst)"]
  server["@kinloom/server (Web-Standard HTTP & Services)"]
  worker["@kinloom/worker (Cloudflare D1, R2, Email, Assets)"]
  cli["@kinloom/cli (Node.js 24+ Operator CLI)"]
  ui["@kinloom/ui (React 19, XState v5, View Models)"]
  demo["@kinloom/demo (Static Vite SPA)"]
  docs["@kinloom/docs (End-User Guide & PDF Manuals)"]

  bookStatic --> core
  bookGha --> core
  bookContainer --> core
  server --> core
  worker --> server
  worker --> core
  worker -. optional peer .-> bookGha
  cli --> server
  cli --> core
  ui --> core
  ui --> tokens
  demo --> ui
  demo --> core
  demo --> tokens
  docs --> tokens
```

| Workspace | Direct `@kinloom/*` dependencies | Runtime environment | Description |
| --- | --- | --- | --- |
| `@kinloom/tokens` | None | CSS and JSON | DTCG light and dark Paper & Ink tokens in `packages/tokens/tokens.json` and `packages/tokens/kinloom.css`. |
| `@kinloom/core` | None | Pure TypeScript (Browser, Node, Workers) | Zod schemas, EDTF parser, residence spans, living-person privacy redaction, GEDCOM 7 import/export, YAML codecs, archive compiler, incremental `patchCompiledBundle()`, and port interfaces (`packages/core/src/contracts.ts`). |
| `@kinloom/book-backend-static` | `@kinloom/core` | Node.js build pipeline | Static build-time book publishing backend rendering Typst PDF and EPUB artifacts inside the static site publish pipeline. |
| `@kinloom/book-backend-github-actions` | `@kinloom/core` | GitHub Actions and Workers | Scheduled book publishing backend polling archive hashes, building Typst PDFs and EPUBs, uploading to R2, and syncing workflow YAML. |
| `@kinloom/book-backend-cloudflare-container` | `@kinloom/core` | Cloudflare Containers | Managed Cloudflare Containers book publishing backend running Typst with health checks, schedule controls, and image sync. |
| `@kinloom/server` | `@kinloom/core` | Web-Standard Fetch and WebCrypto | HTTP router, session cookies, CSRF origin guard, RBAC middleware, optimistic concurrency, append-only revision ledger, byte-range media streaming, `KinloomServerPlugin`, built-in opt-in plugins, and `InMemory` test adapters. |
| `@kinloom/worker` | `@kinloom/core`, `@kinloom/server` (optional peer: `@kinloom/book-backend-github-actions`) | Cloudflare Workers | Thin `createCloudflareWorker()` entrypoint plus Cloudflare D1, R2, Email Service, Gemini TTS, self-update, and `ASSETS` adapters alongside SQL migrations (`packages/worker/migrations/`). See [Wire `bookBackendFactory` in a self-hosted Worker](../book-publishing.md#wire-bookbackendfactory-in-a-self-hosted-worker) for optional GitHub Actions backend injection. |
| `@kinloom/ui` | `@kinloom/core`, `@kinloom/tokens` | React 19 and browser DOM | Archival explorer pages, wiki editors, XState v5 actors, pure view models, `ArchivalLayout` and `ArchivalPrimitives`, `<ArchivalImage>`, `<PersonPortrait>`, and `KinloomUiPlugin`. |
| `@kinloom/cli` | `@kinloom/core`, `@kinloom/server` | Node.js 24+ | Pure TypeScript operator CLI (`init`, `seed`, `sync`, `migrate`, `reconcile`, `verify`, `audit`, `screenshots`, `welcome-guide`), archival research and scan-prep commands, embedded guides, and `KinloomCliPlugin`. |
| `examples/demo` | `@kinloom/core`, `@kinloom/tokens`, `@kinloom/ui` | Vite static SPA | Public-domain Lincoln and Todd historical archive deployed to GitHub Pages. |
| `apps/docs` | `@kinloom/tokens` | React Router and Fumadocs | End-user documentation guide and printable Family and Administrator PDF manuals (`@kinloom/docs`). |

### Why `@kinloom/server` has zero Cloudflare imports

`@kinloom/server` relies exclusively on standard `Request`, `Response`, `Headers`, `URL`, `ReadableStream`, and `crypto.subtle`. That boundary provides two concrete benefits. First, the entire HTTP API, RBAC matrix, CSRF check, and plugin contract suite execute in milliseconds inside Node.js using `InMemory` adapters. Second, self-hosted deployments can swap Cloudflare D1 and R2 for Postgres, local SQLite, S3-compatible storage, or custom auth providers without modifying core services. See [ADR 0001: Hexagonal monorepo and Cloudflare D1/R2 edge architecture](../adr/0001-hexagonal-monorepo-and-d1-r2-edge-architecture.md).

## Hexagonal ports and adapters

Core services under `packages/server/src/services/` depend exclusively on interfaces declared in `packages/core/src/contracts.ts` plus server-scoped ports (`PageVisitStatsStore` in `packages/server/src/services/pageVisitStatsPort.ts` and `SiteUpdatePort` in `packages/server/src/services/siteUpdateService.ts`). Concrete storage and network integrations live in `packages/server/src/adapters/` (portable and in-memory) and `packages/worker/src/adapters/` (Cloudflare).

### Server ports and adapters

| Port interface | In-memory adapter (`@kinloom/server`) | Cloudflare adapter (`@kinloom/worker`) | Description |
| --- | --- | --- | --- |
| `ArchiveRepository` | `createInMemoryArchiveRepository` | `createD1ArchiveRepository` | Composes `EntityReadStore`, `AtomicMutationStore`, `RevisionLogStore`, `TalkCommentStore`, and `AccessControlStore`. |
| `BundleCache` | `InMemoryIncrementalBundleCache` | `R2IncrementalPatchBundleCache` | Serves conditional `ETag` archive bundles and applies incremental mutation patches. |
| `MediaStore` | `InMemoryMediaStore` | `R2MediaStore` | Stores and streams content-addressed SHA-256 media with HTTP `206` byte ranges. |
| `EmailSender` | `InMemoryEmailSender` | `ResendEmailSender` / `CloudflareEmailSender` | Sends magic-link sign-in emails via `sendMagicLink()` and transactional welcome, invite, and digest emails via `sendEmail()`. |
| `AuthProvider` | `FakeAuthProvider` | `GoogleOAuthProvider` (in `@kinloom/server`) | Builds PKCE OAuth authorization URLs and exchanges callback codes. |
| `Clock` | `FixedClock` | `SystemClock` (in `@kinloom/server`) | Provides deterministic timestamps via `nowIso()` and `nowMs()`. |
| `AssetHandler` | Optional custom stub | `createCloudflareAssetHandler` | Serves static SPA assets and `/data/*` fallback responses. |
| `PluginSettingsStore` | `InMemoryPluginSettingsStore` | `D1PluginSettingsStore` | Separates non-secret `plugin_settings` values from write-only `plugin_setting_secrets`. |
| `PluginDatabaseFactory` | Test SQLite or mock factory | `D1PluginDatabaseFactory` | Creates namespace-scoped `PluginDatabasePort` instances (`plugin_<namespace>_*`). |
| `PronunciationAudioGenerator` | Optional stub | `GeminiPronunciationAudioGenerator` | Synthesizes pronunciation clips from text, IPA, or phonetic respelling. |
| `PronunciationLexiconStore` | `InMemoryPronunciationLexiconStore` | `D1PronunciationLexiconStore` | Persists archive pronunciation overrides in `pronunciation_lexicon`. |
| `UserOnboardingStore` | `InMemoryUserOnboardingStore` | `D1UserOnboardingStore` | Tracks per-user onboarding completion and first-login state. |
| `PageVisitStatsStore` | `InMemoryPageVisitStatsStore` | `D1PageVisitStatsStore` | Stores privacy-preserving daily visit and cache aggregates. |
| `SiteUpdatePort` | Test stub | `D1SiteUpdateAdapter` / `CloudflareWorkersSelfUpdateAdapter` | Coordinates automatic Worker self-updates and maintenance windows. |

### UI data ports

The UI layer never imports concrete HTTP or static-file adapters inside `machines/`, `components/`, or `pages/`. Instead, it communicates through three contracts:

- `ArchiveDataSource` (`@kinloom/core`): Loads the compiled `ArchiveBundle`, session capabilities, entity writes, revision history, talk comments, media uploads, and pronunciations.
- `AdminDataSource` (`@kinloom/core`): Manages users, invites, agent tokens, plugin settings, and system diagnostics.
- `PluginApiClient` (`@kinloom/ui`): Provides CSRF-safe `requestJson`, `uploadMultipart`, `deleteNoContent`, and `resolveUrl` helpers for UI plugins without violating the `no-raw-ui-api-fetch` invariant.

## Incremental bundle patching and optimistic concurrency

Every write to a person, event, place, source, media item, kinship edge, or narrative flows through `WikiWriteService` in `packages/server/src/services/wikiWriteService.ts`.

```mermaid
flowchart LR
  accTitle: Wiki write, concurrency check, and incremental bundle patch pipeline
  accDescr: Flowchart showing a write request passing through privacy sanitization, an optimistic revision match decision diamond, atomic D1 commit, incremental bundle patching, and fault-isolated plugin hooks.
  req["Write request"] --> san["Sanitize living-person fields"]
  san --> rev{"Parent revision matches?"}
  rev -->|No| conflict["Return HTTP 409 Conflict"]
  rev -->|Yes| commit["Commit entities + revisions"]
  commit --> patch["Call patchCompiledBundle()"]
  patch -.-> hooks["Invoke onRevisionCommitted()"]
```

1. **Prefetch and privacy sanitization.** The service loads the current entity state and living-person set, validates the Zod payload, and strips disallowed living-person fields via `sanitizePersonForWrite()` and `sanitizeEventForWrite()`.
2. **Optimistic concurrency check.** Updates and deletes carry `expected_parent_revision_id`. If the stored entity revision does not match, `AtomicMutationStore.commitAtomicMutations()` rejects the write with HTTP `409` (`OptimisticConflictError`) and returns the latest server record so the UI opens `ConflictMergeDialog`.
3. **Append-only revision ledger.** Accepted mutations commit atomically to the `entities` and `revisions` tables (with an optional `batch_id` for multi-entity **Research Batches** that support one-click reverse-order revert).
4. **Incremental bundle patch.** Instead of recompiling the entire archive from D1 on every write, `BundleCache.applyMutationsAndStore()` (and `tryApplyMutationsFromMemo()`) calls `patchCompiledBundle()` in `packages/core/src/patchArchive.ts`. The patcher clones only affected structures in `O(affected_people)` time and reconciles five derived slices in order:
   - `reconcileNewlyLivingEntities`
   - `reconcileAffectedMedia`
   - `reconcilePlaceAncestorsAndSpans`
   - `reconcilePersonAndEventDerivedStats`
   - `reconcileResidenceSpans`
5. **Post-commit plugin notification.** After the revision commits, `WikiWriteService` invokes the `onRevisionCommitted({ revisions, headRevisionId })` hook on each registered server plugin inside fault-isolated error handling (`onPluginError`).

## UI architecture and XState v5

### Capability-driven application shell

`<KinloomApp />` contains no demo-mode boolean flags. `StaticDemoDataSource.getSession()` reports an anonymous session where every write, history, talk, upload, and admin capability is `false`. `HttpWikiDataSource.getSession()` calls `/api/auth/me` and enables Edit, Create, History, Family Notes, Media Upload, Recent Changes, and Admin screens strictly from the returned `ArchiveCapabilities` object.

### Pure view models and XState v5 actors

Complex display logic lives in pure TypeScript modules under `packages/ui/src/lib/` (such as `archivalTreeModel.ts`, `edtfArchivalFormat.ts`, `pluginNav.ts`, `pluginSettingsForm.ts`, `themeModel.ts`, and `adminDiagnostics.ts`). CI verifies that none of these modules import React, MapLibre, or browser globals.

Stateful asynchronous UI flows run as explicit XState v5 actors exported from `packages/ui/src/machines/index.ts`:

- `authSessionMachine` (mounted lazily through `createAuthSessionController` in `packages/ui/src/context/authActorRuntime.ts`): Hydrates `/api/auth/me`, handles Google OAuth and magic-link callback errors, and transitions across sign-in, invite redemption, and sign-out states.
- `entityEditorMachine`: Drives entity edit, save, delete, `409 Conflict` detection, reload-latest, and merge resolution.
- `mediaUploadMachine`: Coordinates client-side SHA-256 hashing (`defaultHashFileSha256`), file upload (`defaultUploadMediaActor`), and entity attachment (`defaultAttachMediaActor`).

### Photo and document media components

All archive photography and person avatars render through two deterministic media components in `packages/ui/src/components/Atoms.tsx`:

- `<ArchivalImage>`: Tracks image state through the discriminated union `ArchivalImageStatus` (`empty | loading | loaded | error`), resolves relative paths against `baseUrl`, prevents combining `fetchPriority="high"` with `loading="lazy"` (promoting high-priority images to `loading="eager"`), and replaces empty or failed URLs with an accessible archival plate fallback instead of a broken-image icon.
- `<PersonPortrait>`: Wraps `useArchivalImageStatus()` with two variants (`print` and `circle`) and five sizes (`xs`, `sm`, `md`, `card`, `lg`). It renders an archival monogram (`initialsOf(name)`) beneath the image frame so missing or failed portraits degrade without layout shift.

### Intrinsic CSS layout primitives and `ArchivalLayout`

To prevent brittle viewport breakpoints and style duplication across pages and plugins, `@kinloom/ui` exposes three layers of layout building blocks:

1. **Intrinsic CSS classes in `packages/ui/src/styles/base.css`.** `.kl-stack` (vertical flow spaced by `--kl-space`), `.kl-cluster` (wrapping inline flex row spaced by `--kl-space`), and `.kl-switcher` (flexbox threshold switcher controlled by `--kl-threshold`, default `30rem`, that switches from row to column without media queries).
2. **Page layout shells in `packages/ui/src/components/ArchivalLayout.tsx`.** `ArchivalPageShell` (`variant="standard"` 1100px reading measure or `variant="wide"` 1180px index folio), `ArchivalBanner`, `ArchivalMetrics`, `ArchivalSection`, `ArchivalMediaGrid`, and `ArchivalStoryCard`.
3. **Interactive primitives in `packages/ui/src/components/ArchivalPrimitives.tsx`.** `ArchivalCardGrid` (`repeat(auto-fill, minmax(min(270px, 100%), 1fr))`), `ArchivalFilterBar`, keyboard-navigable `ArchivalTabs`, `ArchivalTagPill`, live-region `ArchivalToast`, `ArchivalEmptyState`, and focus-trapped `<dialog>` components `ArchivalModal` and `ArchivalDrawer`.

### Archival light and dark mode contrast tokens

`@kinloom/tokens` defines both light (`color.semantic`) and dark (`color.semanticDark`) Paper & Ink palettes in `packages/tokens/tokens.json` and mirrors them in `packages/tokens/kinloom.css` across three CSS rule blocks:

- `:root` for the default Cotton Rag (`#F5EFE2`) light palette.
- `@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { ... } }` for automatic dark mode on the Warm Slate (`#171614`) canvas.
- `:root[data-theme='dark']` for explicit dark theme overrides managed by `useThemePreference()` and `packages/ui/src/lib/themeModel.ts` (`localStorage` key `kinloom-theme`, supporting `'system' | 'light' | 'dark'`).

`npm run check:contrast` (`scripts/check-contrast.mjs`) runs 72 WCAG 2.2 contrast assertions (36 light pairs and 36 dark pairs) and 21 APCA 0.0.98G-4g-base-W3 perceptual contrast checks, plus byte-exact hex parity between `tokens.json` and all three CSS blocks in `kinloom.css`. See [DESIGN.md](../../DESIGN.md) for the full palette and typography specification.

## Living-person privacy boundary

Living-person privacy is enforced across three layers so private details never depend on UI-only hiding (see [ADR 0002: Living-person privacy boundary at build and runtime](../adr/0002-living-person-privacy-boundary-at-build-and-runtime.md)):

1. **Deterministic clock rule (`packages/core/src/privacy.ts`).** Every privacy evaluation requires an explicit `referenceYear` rather than calling ambient `new Date()`. A person is classified as living when `is_living` is `true` or when no death date exists and their birth year falls within `privacy.livingCutoffYears` (default `101`) of `referenceYear`.
2. **Write-time and compile-time redaction.** `WikiWriteService` sanitizes incoming living-person records before persistence, and `MediaService` rejects portrait or photo attachments to living people with HTTP `422` (`LIVING_MEDIA_FORBIDDEN`) before writing bytes to `MediaStore` in `public` mode and by default in `private` mode (`privacy.stripLivingPortraits: true`). Private archives can opt into full living birth dates (`privacy.privateModeShowsBirthDate: true`, default `false`) and living-linked API/CLI uploads and portraits (`privacy.stripLivingPortraits: false`; the browser `MediaUploaderModal` still blocks living targets unconditionally). Meanwhile, `applyPrivacyFilter()` and `compileLivingNameMatcher()` keep public builds and public GEDCOM 7 exports fail-closed (redacting living individuals, exact birth dates, residence spans, portraits, and living-name mentions across narratives and events), and `runBookPrivacyGate()` enforces fail-closed PDF/EPUB book exports (omitting living people in public editions and unconditionally stripping exact birth dates, living events, and living-linked media even in opt-in private editions).
3. **Deceased-only plugin helpers.** `useKinloomPluginContext()` exposes `getDeceasedPersonById()` and `searchDeceasedPeople()`, which filter out every record where `person.is_living` is `true` or `person.full_name === 'Living'`. The `personRelated` UI slot renders strictly on deceased **Person Profiles**.

## Automated architecture invariants

`npm run check:arch` runs `scripts/check-architecture.mjs` over every non-test `.ts` and `.tsx` file under `packages/` and `examples/demo/src/`. Any violation fails CI with `file:line` diagnostics.

| Invariant | Enforced rule IDs | Description |
| --- | --- | --- |
| Zero circular imports (Tarjan SCC) | `no-circular-imports-runtime`, `no-circular-imports-type-inclusive`, `no-circular-imports-dynamic` | Blocks runtime, `import type`, and `import()` dependency cycles across `packages/**`. |
| Zero reverse-layer imports | `no-reverse-layer-server`, `no-reverse-layer-ui-css`, `no-peer-ops-imports`, `no-reverse-layer-core`, `no-reverse-layer-server-pkg`, `no-ui-adapter-leak`, `no-cross-page-css-import`, `no-atom-drawer-css-import` | Prevents server services importing adapters, core or server depending on higher packages, UI layers importing adapters, peer CLI ops commands importing each other, and cross-page or atom-drawer CSS module imports. |
| Plugin boundary and SDK isolation | `no-server-core-plugin-import`, `no-ui-core-plugin-import`, `no-kinloom-app-plugin-sdk-import`, `no-plugin-package-relative-escape`, `no-plugin-package-internal-import` | Prevents core server and UI modules from importing plugin implementations, keeps `KinloomApp.tsx` decoupled from `./plugin-sdk`, blocks `packages/plugin-*` relative escapes, and requires public or `plugin-sdk` subpath imports. |
| Pure UI lib and view models | `pure-ui-model-imports`, `pure-ui-model-globals` | Prevents `packages/ui/src/lib/**` and `*ViewModel.ts` files from importing `react`, `react-dom`, or `maplibre-gl`, or referencing `window`, `document`, `navigator`, or `fetch`. |
| UI boundary discipline | `no-instanceof-http-datasource`, `no-css-module-spread`, `no-raw-ui-api-fetch`, `tracked-ui-lazy-import` | Blocks `instanceof HttpWikiDataSource` checks, `{ ...aStyles, ...bStyles }` CSS module spreads, raw `fetch` or `navigator.sendBeacon` calls targeting `api/` outside `packages/ui/src/adapters/**`, and raw `React.lazy(...)` calls outside `lazyImport(...)`. |
| Zero type or lint escape hatches | `no-as-unknown-as`, `no-explicit-any`, `no-ts-ignore`, `no-ts-expect-error`, `no-ts-nocheck`, `no-eslint-disable` | Forbids unsafe casts, explicit `any`, and compiler or linter suppression comments in source files. |
| Lazy CLI record registry | `lazy-record-registry` | Requires `packages/cli/src/commands/records/registry.ts` to lazy-load `.js` record clients via dynamic `import()`. |
| Deterministic privacy clock | `no-ambient-date-in-privacy` | Forbids ambient `new Date()` calls inside `packages/core/src/privacy.ts` and `packages/core/src/privacy/**`. |
| Request-isolated Worker and server Promises | `no-cross-request-promise-cache` | Forbids storing or sharing I/O Promises across requests (`WeakMap`/`Map`/`Set` of Promises or nullable `Promise` caches) inside `packages/worker/src/**` and `packages/server/src/**`. |
| Safari-safe regular expressions | `no-regex-lookbehind` | Forbids regex lookbehind (`(?<=` or `(?<!`) in literals and dynamic `RegExp` patterns inside `packages/ui/src/**` and `packages/core/src/**` so Safari `< 16.4` does not fail with a parse-time `SyntaxError`. |

## Local development, quality gates, and coverage norms

Kinloom targets Node.js `24+` and uses Biome for formatting and linting, Vitest for unit and contract tests, and Playwright for end-to-end and Core Web Vitals checks.

### Verification commands

Run these commands from the repository root to verify architecture invariants, formatting, types, tests, and documentation:

```bash
npm ci
npm run check
npm run check:docs
node scripts/check-docs.mjs --typecheck-snippets
npm run test:coverage
npm run test:e2e
npm run test:cwv
npm run format
```

`npm run check` executes the full 14-gate CI chain: `check:arch`, `lint`, `build`, `typecheck`, `test`, `check:contrast`, `check:label-in-name`, `check:leaks`, `check:changelogs`, `check:docs`, `check:prose`, `check:vale`, `check:user-guide`, and `docs:verify:search`.

### Vitest projects and V8 coverage thresholds

`vitest.config.ts` splits the test suite into six projects: `node` (core, `book-backend-*`, server, cli, pure UI `.test.ts`, `scripts/**/*.test.ts`, and `tools/tutorials-video/src/**/*.test.ts`), `node-isolated` (isolated Node suites that mock `@kinloom/core`, such as `weeklyDigestPlugin.test.ts`), `typst-pdf` (isolated forked Typst layout-linter and archival-parity suites), `worker-miniflare` (isolated forked Cloudflare Workers Miniflare suites in `packages/worker/src/**/*.test.ts`), `ui-jsdom` (shared-thread jsdom tests), and `ui-jsdom-isolated` (isolated jsdom suites that mock MapLibre).

Global V8 coverage requires at least `90%` lines, statements, functions, and branches. Per-package thresholds in `vitest.config.ts` enforce `>= 90%` lines, statements, and functions across all five TypeScript packages, plus `>= 90%` branch coverage on `@kinloom/core` and `@kinloom/cli`.

## Related topics

- [Kinloom Architecture Decision Records](../adr/README.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)
- [Plugin authoring guide](plugin-authoring.md)
- [Testing and publishing plugins](testing-and-publishing-plugins.md)
- [Design system specification](../../DESIGN.md)

## Troubleshooting

- **"Server service must not import adapter" (`no-reverse-layer-server`):** Move the required contract method onto the port interface in `packages/core/src/contracts.ts` and inject the adapter through `KinloomServerPorts` instead of importing from `adapters/`.
- **"UI layer ... must depend on @kinloom/core ports rather than importing adapter" (`no-ui-adapter-leak`):** Pass `ArchiveDataSource`, `AdminDataSource`, or `PluginApiClient` via context or props rather than importing `HttpWikiDataSource` or `StaticDemoDataSource` inside `machines/`, `components/`, or `pages/`.
- **"Privacy module must not call `new Date()`; accept an explicit `referenceYear` instead." (`no-ambient-date-in-privacy`):** Thread `referenceYear` (or `Clock.nowIso()`) from the caller into `resolveEffectiveLiving()` or `applyPrivacyFilter()`.
- **"TypeScript compiler binary not found ... Run 'npm ci' first." (`missing-tsc-binary`):** Run `npm ci` and `npm run build` in the repository root before running `node scripts/check-docs.mjs --typecheck-snippets`.

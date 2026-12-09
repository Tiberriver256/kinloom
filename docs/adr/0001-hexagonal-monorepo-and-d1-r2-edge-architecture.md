# ADR 0001: Hexagonal monorepo and Cloudflare D1/R2 edge architecture

## Status

Accepted

## Date

2026-11-30

## Context

`Tiberriver256/kinloom` is an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. Family archives run in three distinct environments:

1. **Static public-domain or read-only builds** (such as `examples/demo`) hosted on static object storage or GitHub Pages with zero backend infrastructure.
2. **Collaborative edge deployments** hosted on Cloudflare Workers with Cloudflare D1 (serverless SQLite) for relational state and Cloudflare R2 for content-addressed photos, documents, and compiled archive bundles.
3. **Local Node.js operator workflows and CI contract tests** driven by `@kinloom/cli` and Vitest without requiring a live Cloudflare account.

Coupling domain rules, HTTP routing, or React components directly to Cloudflare bindings or browser globals would prevent fast in-memory testing, block non-Cloudflare self-hosting adapters, and risk circular dependencies across packages. At the same time, recomputing an entire compiled `ArchiveBundle` from D1 on every single wiki edit would introduce avoidable latency and D1 row-read costs on larger family archives.

## Decision

Kinloom organizes its codebase as six lockstep npm workspaces (`@kinloom/tokens`, `@kinloom/core`, `@kinloom/server`, `@kinloom/worker`, `@kinloom/ui`, and `@kinloom/cli`) plus one static demo application (`@kinloom/demo`), governed by a strict downward dependency graph and hexagonal ports-and-adapters boundaries:

```mermaid
flowchart TB
  accTitle: Kinloom hexagonal monorepo dependency graph
  accDescr: Flowchart showing downward package dependencies from worker, CLI, UI, and demo down to server, core, and tokens, with no upward or circular edges.
  tokens["@kinloom/tokens (CSS & DTCG tokens)"]
  core["@kinloom/core (Domain, EDTF, Privacy, Patcher, Ports)"]
  server["@kinloom/server (Web-Standard HTTP & Services)"]
  worker["@kinloom/worker (Cloudflare D1, R2, Email, Assets)"]
  cli["@kinloom/cli (Node.js 24+ Operator CLI)"]
  ui["@kinloom/ui (React 19, XState v5, View Models)"]
  demo["@kinloom/demo (Static Vite SPA)"]

  server --> core
  worker --> server
  worker --> core
  cli --> server
  cli --> core
  ui --> core
  ui --> tokens
  demo --> ui
  demo --> core
```

- **Zero Cloudflare imports in `@kinloom/core` and `@kinloom/server`.** `@kinloom/core` stays pure TypeScript with no runtime host assumptions. `@kinloom/server` depends only on Web-Standard `Request`, `Response`, `Headers`, `URL`, `ReadableStream`, and `crypto.subtle`, communicating with persistence and external services exclusively through port interfaces declared in `packages/core/src/contracts.ts` (such as `ArchiveRepository`, `BundleCache`, `MediaStore`, `EmailSender`, `AuthProvider`, `Clock`, `AssetHandler`, `PluginSettingsStore`, `PluginDatabaseFactory`, `PronunciationAudioGenerator`, `PronunciationLexiconStore`, and `UserOnboardingStore`) plus server-scoped ports (`PageVisitStatsStore` and `SiteUpdatePort`).
- **Thin edge adapter layer in `@kinloom/worker`.** `createCloudflareWorker()` wires Cloudflare D1 (`D1ArchiveRepository`, `D1PluginDatabaseFactory`, `D1PluginSettingsStore`), Cloudflare R2 (`R2IncrementalPatchBundleCache`, `R2MediaStore`), Email Service, TTS adapters, and static `ASSETS` into `@kinloom/server`.
- **Incremental bundle patching.** After `WikiWriteService` commits atomic mutations to `entities` and `revisions`, `BundleCache.applyMutationsAndStore` invokes `patchCompiledBundle()` (`packages/core/src/patchArchive.ts`) to update only affected entities and five derived slices in `O(affected_people)` time instead of recompiling the full archive from D1.
- **Automated CI enforcement.** `scripts/check-architecture.mjs` enforces zero runtime, type-inclusive, and dynamic-import cycles (via Tarjan's strongly connected components algorithm) and zero reverse-layer imports on every pull request.

## Consequences

### Positive consequences

- The complete HTTP router, RBAC matrix, CSRF guard, optimistic concurrency checks, and plugin contract tests execute in milliseconds in Node.js using `InMemory` adapters from `@kinloom/server`.
- Self-hosters or future adapters can replace D1 and R2 with Postgres, local SQLite, or S3-compatible object storage without modifying `@kinloom/core` or `packages/server/src/services/`.
- Incremental bundle patching keeps wiki edit latency low and reduces Cloudflare D1 row reads per mutation.

### Negative consequences and trade-offs

- Adding a new persistence capability requires updating the port interface in `packages/core/src/contracts.ts`, an `InMemory` adapter in `@kinloom/server`, and a Cloudflare adapter in `@kinloom/worker`.
- Contributors must keep `patchCompiledBundle()` behaviorally equivalent to full `compileArchive()` output, which is verified continuously by differential tests (`packages/core/src/patchArchiveDifferential.test.ts`).

## Related topics

- [Kinloom architecture](../developers/architecture.md)
- [ADR 0002: Living-person privacy boundary at build and runtime](0002-living-person-privacy-boundary-at-build-and-runtime.md)
- [ADR 0004: Plugin isolation, scoped SQL migrations, and write-only secrets](0004-plugin-isolation-scoped-migrations-and-write-only-secrets.md)

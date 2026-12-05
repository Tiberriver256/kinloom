# Kinloom Structured Changesets & Weekly Digest — WBS Execution DAG

**Status:** Active Execution Plan
**Companion Specs:**
- `docs/plans/weekly-digest-and-changesets-plan.md` (Technical Plan — 10/10)
- `docs/plans/entity-editing-changesets-ux.md` (In-Context Editing UX Spec v4 — Smart Continuation + 1-Tap Separate Update)
- `docs/plans/weekly-digest-maintainer-ux-design.md` (Admin Editorial Desk UX Spec — 10/10)

## Execution Rules
1. **Preparatory Refactoring (`R*`) runs before feature work** so new features land on clean, decoupled seams.
2. **Disjoint file ownership per wave** prevents merge conflicts across parallel worktrees (`~/worktrees/agent-01` .. `agent-10`).
3. **UX Polish (`UX*`) and Performance Polish (`PERF*`) are explicit blocking gates** before `v0.116.0` (Phase 1) and `v0.117.0` (Phase 2).
4. **Command Execution:** All shell commands run via `~/scripts/fleet/agent-XX/cmd-input.txt` (or `~/scripts/cmd-input.txt` for `main`) with `export PATH="$HOME/.local/node/bin:$PATH"` and `export TMPDIR="${HOME}/.cache/kinloom-tmp"`.

## Dependency DAG

```mermaid
flowchart TD
  R1_0["R1.0 Prep Refactor: Lift fieldReportFormatter & Extract RecordChangeCard Seam"]
  P1_1["P1.1 Core Taxonomy & Contracts"]
  P1_2["P1.2 D1 Migration 0011 & Storage"]
  P1_3["P1.3 HTTP Mutation & Read Routes"]
  P1_4["P1.4 CLI Write Enforcement"]
  P1_5["P1.5 Smart Continuation Editor UI"]
  P1_6["P1.6 Recent Changes Feed"]
  UX1["UX1 Gate: 12-Metric Live Audit (360px OSK, Dark, SR Focus)"]
  PERF1["PERF1 Gate: Zero-Zod Bundle, D1 EXPLAIN Plans, Diff Latency"]
  P1_7["P1.7 Phase 1 Docs & v0.116.0 Release"]

  R1_0 --> P1_1
  R1_0 --> P1_5
  P1_1 --> P1_2
  P1_1 --> P1_4
  P1_1 --> P1_5
  P1_2 --> P1_3
  P1_3 --> P1_6
  P1_5 --> UX1
  P1_6 --> UX1
  P1_3 --> PERF1
  P1_5 --> PERF1
  P1_6 --> PERF1
  P1_4 --> P1_7
  UX1 --> P1_7
  PERF1 --> P1_7

  R2_0["R2.0 Prep Refactor: Decouple Worker scheduled(), Plugin Ports & UI Capability Slot"]
  P2A_1["P2a.1 Plugin Hooks, csrfExempt & EmailSender Port"]
  P2A_2["P2a.2 Magic Link next_path 0012 & Auth Gate"]
  P2A_3["P2a.3 Worker Cron Isolation & Runtime Plugin Migrations"]
  P2B_1["P2b.1 Pure Digest Compiler & Living-Person Guard"]
  P2B_2["P2b.2 Email Templates & Byte-Budget Renderer"]
  P2B_3["P2b.3 HMAC Unsub/Resub & Resend/Svix Adapters"]
  P2B_4["P2b.4 Plugin Store, Routes & Fault-Tolerant Cron"]
  P2B_5["P2b.5 Admin Editorial Desk & Opt-In UI"]
  UX2["UX2 Gate: 12-Metric Admin Desk, Email Light/Dark & Mobile Auth Flow"]
  PERF2["PERF2 Gate: Cold-Start Zero-Work, 50-Batch Stress, <80KB & 0-D1 Forged HMAC"]
  P2B_6["P2b.6 Miniflare E2E, Docs & v0.117.0 Release"]

  P1_7 --> R2_0
  R2_0 --> P2A_1
  R2_0 --> P2A_2
  R2_0 --> P2B_1
  P2A_1 --> P2A_3
  P2A_1 --> P2B_3
  P2B_1 --> P2B_2
  P2A_3 --> P2B_4
  P2B_1 --> P2B_4
  P2B_2 --> P2B_4
  P2B_3 --> P2B_4
  P2B_4 --> P2B_5
  P2B_5 --> UX2
  P2A_2 --> UX2
  P2B_4 --> PERF2
  P2B_2 --> PERF2
  UX2 --> P2B_6
  PERF2 --> P2B_6
```

## Wave Checklist

### Phase 1 (`v0.116.0`)
- [ ] **Wave 1 (`R1.0` + `P1.1`):** Lift `fieldReportFormatter.ts` into zero-Zod `@kinloom/core`, add `changeKind.ts` + `revisions.ts` + `contracts.ts` + `changeKind.hegel.test.ts`.
- [ ] **Wave 2 (Parallel: `P1.2`, `P1.4`, `P1.5`):**
  - [ ] `P1.2` (`agent-01`): `0011_revision_batches.sql`, `autoBootstrap.ts`, `schemaProbe.ts`, `D1AtomicMutationStore`, `createRunStatements.ts`, `entityReadStore.ts`, `rowMappers.ts`, `InMemoryEntityAndMutationStore`, `pluginMigrations.ts`, `differentialRepository.test.ts`.
  - [ ] `P1.4` (`agent-02`): CLI write enforcement across `sync`, `submit-batch`, `seed`, `upload-media`, `stories publish` + help/guide + CLI tests.
  - [ ] `P1.5` (`agent-03`): Extract `<RecordChangeCard />` + `deriveEntityChangeSuggestion()` + Model 1 Smart Continuation (60m window, smart source/type auto-split, 1-tap Separate Update) + `Undo` → `Re-open` in `EntityEditDrawer` / `entityEditorMachine.ts` + mobile `360px` OSK CSS.
- [ ] **Wave 3 (`P1.3`):** HTTP routes (`batches.ts`, `media.ts`, `revisions.ts`, stories publish) + grace window + revert atomicity.
- [ ] **Wave 4 (`P1.6`):** `RecentChangesPage` (`ChangeKindBadge`, `RevisionBatchGroupCard` with `batch.title` & `batch_group_id` grouping, `RecentChangesHeader` filter chips).
- [ ] **Wave 5 (Parallel: `UX1` + `PERF1`) → `P1.7`:** 12-metric live Playwright audit, zero-Zod bundle check, D1 `EXPLAIN QUERY PLAN`, docs (`AGENTS.md`, `docs/admin/operations.md`, `ROADMAP.md`), full `npm run check` + `>= 90%` V8 branch gate.

### Phase 2 (`v0.117.0`)
- [ ] **Wave 6 (Parallel: `R2.0`+`P2a.1`, `P2a.2`, `P2b.1`):** Platform hooks/ports, Magic Link `0012` + static auth gate, and pure `compileWeeklyDigest` + living-person Hegel suite.
- [ ] **Wave 7 (Parallel: `P2a.3`, `P2b.2`, `P2b.3`):** Worker `scheduled()` isolation + off-by-default mounting, archival email templates (`< 80 KB`), and HMAC unsubscribe/resubscribe + Resend/Svix adapters.
- [ ] **Wave 8 (`P2b.4`):** `WeeklyDigestStore`, plugin routes, fault-tolerant cron + CAS delivery resume Hegel suite, `v0.117.0` hard `400` flip.
- [ ] **Wave 9 (`P2b.5`):** `WeeklyDigestPanel.tsx`, `WeeklyDigestOptInBanner.tsx`, Phase 2b `RecentChanges` badges/popover.
- [ ] **Wave 10 (Parallel: `UX2` + `PERF2`) → `P2b.6`:** 12-metric Admin/Email/Auth UX audit, 50-batch stress test & zero-cost disabled check, Miniflare E2E (`weeklyDigestCron.test.ts`), `docs/weekly-digest.md`, full `npm run check` + release.

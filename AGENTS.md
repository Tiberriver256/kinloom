# Operational rules for coding agents in Kinloom

This guide defines operational invariants, verification commands, and safety boundaries for AI coding agents working in `Tiberriver256/kinloom` (an open-source, privacy-first family archive wiki and genealogy research toolkit). Read [Kinloom architecture](docs/developers/architecture.md) and [Kinloom documentation hub](docs/README.md) for domain specifications.

## Living-person privacy and public repository invariants

Kinloom is a public MIT repository. Enforce these boundaries on every edit:

- Never commit real relatives' names, living-person records, private email addresses, personal GEDCOM exports (`.ged`), or scanned personal family documents.
- Use strictly synthetic fixtures (`Sidney Jones`, `Zhang Wei`, `Alex Garcia`, `archive.example.com`, `alex@example.com`, `steward@example.org`) or verified public-domain examples (`examples/demo/`).
- Preserve the living-person privacy filter in `@kinloom/core`: public builds, public exports, and permanent PDF/EPUB book exports must redact or exclude living people (`is_living: true` or born within the living-cutoff window without a death date). Private family archive repositories may include living relatives (recommended minimal fields: one photo if possible, first and last name, birth date, spouse, and children) via `privacy.stripLivingPortraits: false` and `privacy.privateModeShowsBirthDate: true`, while keeping public and PDF/EPUB boundaries fail-closed.
- Document living-person privacy-filter state (raw versus pre-filtered) on any modified export, search, or plugin hook.

## Build, lint, test, and documentation commands

Kinloom uses **Biome**, **Vitest**, and **TypeScript** across eleven workspaces (`packages/tokens`, `packages/core`, `packages/book-backend-static`, `packages/book-backend-github-actions`, `packages/book-backend-cloudflare-container`, `packages/server`, `packages/worker`, `packages/ui`, `packages/cli`, `examples/demo`, `apps/docs`). Run the full gate from the repository root:

```bash
npm run check
```

Individual gate commands:

- `npm run check:arch`: Enforces unidirectional layering, zero circular imports, zero `any` escape hatches, and zero regex lookbehinds (`no-regex-lookbehind`) in `packages/ui/src` and `packages/core/src`.
- `npm run lint`: Runs `biome check` and `npm run check:counts`.
- `npm run format`: Formats modified files with `biome format --write`.
- `npm run build` and `npm run typecheck`: Builds and typechecks all workspaces and `e2e/`.
- `npm test`: Runs Vitest (`vitest run`).
- `npm run check:contrast`: Verifies WCAG 2.2 AA and AAA contrast in `@kinloom/tokens`.
- `npm run check:label-in-name`: Verifies WCAG 2.5.3 Label in Name parity in `@kinloom/ui`.
- `npm run check:leaks`: Blocks forbidden `.ged` files, personal export names, and `@gmail.com` leaks.
- `npm run check:changelogs`: Verifies package changelog synchronization.
- `npm run check:docs`: Runs `node scripts/check-docs.mjs` (relative links, `#heading-anchor` targets, synthetic email domains, docs hub coverage, and workspace/gate/Vitest documentation parity).
- `npm run check:prose`: Runs `node scripts/check-prose.mjs` (Vale-aligned prose rules across docs and UI copy).
- `npm run check:vale`: Runs `node scripts/sync-vale.mjs --check` (verifies `.vale/styles/Kinloom/*.yml` matches `scripts/prose-rules.mjs`).
- `npm run check:user-guide`: Runs `node scripts/check-user-guide.mjs` (end-user guide MDX contract checks).
- `npm run docs:verify:search`: Verifies the built User Guide search index covers every guide page.
- `node scripts/check-docs.mjs --typecheck-snippets`: Typechecks `ts kinloom-check` snippets after `npm run build`.

## Cloudflare D1 local-only and destructive command boundaries

- Test Cloudflare D1 migrations and Worker changes with `--local`; never run `--remote` mutations against live archives from automated agent sessions.
- Keep `@kinloom/cli` pure TypeScript under `packages/cli/src/` (no `.py` files, `uv` scripts, or `skills/` directory).
- Never kill host Node processes or delete `packages/*/dist` wholesale when `kinloom` is symlinked locally.
- Comment out destructive reset commands in docs with `# CAUTION!` so hasty copy-paste cannot destroy an archive.
- Never commit `node_modules` symlinks or untracked build artifacts.

## Genealogical Proof Standard and ubiquitous language rules

Follow [Kinloom ubiquitous language](docs/ubiquitous-language.md) across code comments, UI copy, CLI help text, and documentation:

- **Sources:** Classify as **Original**, **Derivative**, or **Authored** (never `primary source` or `secondary source`).
- **Information:** Classify as **Primary**, **Secondary**, or **Indeterminate**.
- **Evidence:** Classify as **Direct**, **Indirect**, or **Negative**.
- Keep domain nouns consistent (`Archive`, `Person`, `Place`, `Source`, `Citation`, `Event`, `Revision`).

## Ground-truth verification for agent-authored documentation

- Verify every CLI flag, npm script, YAML key, environment variable, package export, and UI label against actual repository files.
- Keep `##` and `###` sections self-contained under 400 words with topic-anchored headings (no generic `## Overview`, `## Introduction`, or `## Known limitations`) and max heading depth `###`.
- Ban minimizing words (`simply`, `easily`, `just`, `quick`, `quickly`) and use input-neutral UI verbs (`select`, `go to`, `enter`).

## Mobile Above-the-Fold Chrome Budget (Poka-yoke)

Keep primary content above the fold on `390×844` and `360×800` viewports. CI enforces these hard `390×844` ceilings in `e2e/above-the-fold-budget.spec.ts` (mirrored in `DESIGN.md`):

- `/` (viewer): first `details[data-directory-group]` `top <= 254px`; single-row filter bar `height <= 56px` with zero horizontal overflow at `390×844` and `360×800`.
- `/` (authenticated editor with `+ Add Person`): first `details[data-directory-group]` `top <= 258px`; single-row filter bar `height <= 56px`.
- `/places`: first `.places-directory-section` `top <= 230px`; first `.place-ledger-row` `top <= 280px`.
- `/time`: first `.time-lane` `top <= 262px`.
- `/person/:slug`: `section[aria-label="Biography"]` `top <= 410px`; `.person-header` `height <= 240px`.
- `/tree`: diagram canvas `top <= 20px`; toolbar `bottom <= 165px`; fan canvas `.fan-chart-shell` `top <= 165px`.
- `/map`: `.map-canvas` `top <= 20px`; map toolbar `bottom <= 186px`.

Follow these strict layout invariants on every UI edit:

- Keep onboarding checklists inside the **Guide** or account menu; never add persistent onboarding banners or trigger pills to `/`.
- Never render a jump strip that duplicates an immediately visible collapsed group list (keep `DirectoryJumpStrip` on `/` in `A-Z` view only).
- Apply a one-in, one-out rule for above-the-fold controls: never add a new toolbar band above primary content on mobile.

## Related topics

- [Kinloom repository overview](README.md)
- [Contributing to Kinloom](CONTRIBUTING.md)
- [Kinloom roadmap](ROADMAP.md)
- [Kinloom architecture](docs/developers/architecture.md)
- [Kinloom ubiquitous language](docs/ubiquitous-language.md)
- [Kinloom documentation hub](docs/README.md)

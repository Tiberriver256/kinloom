# Contributing to Kinloom

Thank you for contributing to Kinloom (`Tiberriver256/kinloom`), an open-source, privacy-first family archive wiki and genealogy research toolkit. This guide covers the living-person privacy boundary, local development setup, pre-labeled starter issues, automated quality gates, and pull request workflow.

## Non-negotiable living-person privacy boundary

Kinloom is a public MIT repository. Never commit real relatives' names, living-person records, private email addresses, personal GEDCOM exports, or scanned personal family documents.

- Use strictly synthetic fixtures with diverse fictional names (such as `Sidney Jones`, `Zhang Wei`, or `Alex Garcia`) and RFC-reserved domains (`example.com`, `example.org`, `archive.example`, or `archive.example.test`), or use verified public-domain historical examples (such as the Lincoln and Todd demo archive in `examples/demo/`).
- Run `npm run check:leaks` before every commit.
- If you discover a security or living-person privacy vulnerability, do not open a public issue or pull request; follow [Security and privacy disclosure policy](SECURITY.md) to submit a private GitHub Security Advisory.

## First Contact local development setup

This sequence gets you from an empty directory to a passing local build, test run, and live demo preview in under 15 minutes across macOS, Linux, and Windows.

### Prerequisites

- **Node.js `>=24.0.0`** and **npm** (bundled with Node.js).
- **Git** for cloning and branching.
- If you plan to run OCR integration tests locally, also install `tesseract-ocr` and `poppler-utils`.

Verify your local Node.js and npm versions before cloning:

```bash
node -v
npm -v
```

The output is similar to the following:

```text
v26.13.1
11.20.0
```

### Clone, build, test, and preview locally

Run these commands from an empty workspace directory to install dependencies, build all workspaces, run the Vitest suite, and verify repository gates:

```bash
git clone https://github.com/Tiberriver256/kinloom.git
cd kinloom
npm ci
npm run build
npm test
npm run check
```

To launch the public-domain Lincoln and Todd demo archive locally on `http://127.0.0.1:4173`, run:

```bash
npm run dev --workspace=@kinloom/demo
```

If your changes touch `@kinloom/ui`, `@kinloom/tokens`, or `examples/demo`, install Chromium once and run the Playwright end-to-end suite:

```bash
npx playwright install chromium
npm run test:e2e
```

To verify V8 code coverage against the repository's 90% statements, branches, functions, and lines thresholds, run:

```bash
npm run test:coverage
```

## Monorepo workspace boundaries

Kinloom uses npm workspaces with nine published packages, one public-domain demo application, and one end-user documentation site (eleven workspaces total). Keep imports aligned with the unidirectional dependency graph documented in [Kinloom architecture](docs/developers/architecture.md):

| Workspace path | Package | Description |
| --- | --- | --- |
| `packages/tokens` | `@kinloom/tokens` | Paper & Ink DTCG design tokens (`tokens.json`) compiled to CSS custom properties in `kinloom.css`. |
| `packages/core` | `@kinloom/core` | Domain schemas, EDTF date parser, archive compiler, living-person privacy filter, GEDCOM 7 engine, YAML serializer, and revision diff/revert logic. |
| `packages/book-backend-static` | `@kinloom/book-backend-static` | Static build-time book publishing backend rendering Typst PDF and EPUB artifacts inside the static site publish pipeline. |
| `packages/book-backend-github-actions` | `@kinloom/book-backend-github-actions` | GitHub Actions scheduled book publishing backend polling archive hashes, building Typst PDFs and EPUBs, uploading to R2, and syncing workflow YAML. |
| `packages/book-backend-cloudflare-container` | `@kinloom/book-backend-cloudflare-container` | Cloudflare Containers book publishing backend running Typst inside a managed container with health checks and schedule controls. |
| `packages/server` | `@kinloom/server` | Zero-Cloudflare Web-Fetch HTTP router, auth, RBAC, CSRF protection, optimistic concurrency, revision ledger, media byte-range streaming, and `InMemory` test adapters. |
| `packages/worker` | `@kinloom/worker` | Thin Cloudflare Workers adapter binding `@kinloom/server` to D1 SQLite and R2 object storage. |
| `packages/ui` | `@kinloom/ui` | React 19 archival explorer, Family Tree, Migration Map, Kinship Finder, Evidence & Sources browser, and inline wiki editors. |
| `packages/cli` | `@kinloom/cli` | Pure-TypeScript CLI for archive lifecycle, 49 archival/OCR/audio commands, and 56 embedded guides. Do not add Python files, `uv` scripts, or a `skills/` directory under `packages/cli/`. |
| `examples/demo` | `@kinloom/demo` | Public-domain Lincoln and Todd historical archive built as a static SPA. |
| `apps/docs` | `@kinloom/docs` | End-user documentation guide and printable Family and Administrator PDF manuals built with React Router and Fumadocs. |

## Pre-labeled starter and documentation issues

Browse unassigned, scoped tasks on GitHub before starting new work:

- [Unassigned good first issues](https://github.com/Tiberriver256/kinloom/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22) for small, self-contained fixes.
- [Unassigned Help Wanted issues](https://github.com/Tiberriver256/kinloom/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22Help+Wanted%22) for feature and maintenance tasks.
- [Unassigned documentation issues](https://github.com/Tiberriver256/kinloom/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3Adocs) for guides, examples, and reference updates.
- [Unassigned EDTF date issues](https://github.com/Tiberriver256/kinloom/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3Aedtf) for Extended Date/Time Format parsing and display.
- [Unassigned GEDCOM issues](https://github.com/Tiberriver256/kinloom/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3Agedcom) for GEDCOM 7 and 5.5.1 interoperability.
- [Unassigned privacy-filter issues](https://github.com/Tiberriver256/kinloom/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3Aprivacy-filter) for living-person redaction logic and tests.

## Onboarding friction log workflow

Whenever you audit or revise `CONTRIBUTING.md` or close an onboarding ticket, complete a fresh friction log:

1. Start from a clean, empty directory on a fresh clone.
2. Follow the setup commands verbatim without relying on cached shell state or global packages.
3. Record every point of confusion, undocumented prerequisite (such as Node.js version checks or optional OCR packages), unclear error message, or missing local D1 migration step.
4. Fix the root cause in code or documentation and link the friction log notes in your pull request before closing the onboarding ticket.

## Automated quality, architecture, and prose gates

Fast local and CI checks intercept formatting, architecture, privacy, and documentation defects before human review. Every pull request must pass `npm run check` with zero errors and zero warnings:

| Script | Scope | Description |
| --- | --- | --- |
| `npm run check:arch` | `packages/*`, `examples/demo` | Enforces zero circular imports, unidirectional package layering, pure UI view models, zero `any` escape hatches, and explicit reference years in privacy logic. |
| `npm run lint` | Entire repository | Runs Biome lint and format checks (`biome check`) plus `npm run check:counts` (`scripts/check-archive-counts.mjs`). |
| `npm run build` | All eleven workspaces | Compiles TypeScript and bundle outputs across all nine packages, `examples/demo`, and `apps/docs`. Do not delete `packages/*/dist` wholesale if you symlink `kinloom` locally. |
| `npm run typecheck` | Workspaces and `e2e/` | Runs `tsc --noEmit` across every workspace and the Playwright test suite. |
| `npm test` | All test suites | Runs Vitest unit, contract, and property tests. |
| `npm run check:contrast` | `packages/tokens` | Verifies WCAG 2.2 AA and AAA foreground-to-background contrast pairs. |
| `npm run check:label-in-name` | `packages/ui` | Verifies WCAG 2.5.3 Label in Name parity between visible UI button/link labels and accessible names. |
| `npm run check:live-regions` | `packages/ui` | Verifies WCAG 2.2 SC 4.1.3 Status Messages invariants by blocking newly introduced conditional live regions and mismatched `role="alert"` + `aria-live="polite"` attributes. |
| `npm run check:leaks` | Entire repository | Blocks forbidden `.ged` exports, personal genealogy export filenames, and non-synthetic `@gmail.com` leaks. |
| `npm run check:changelogs` | Package changelogs | Verifies package changelog synchronization. |
| `npm run check:docs` | `README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `ROADMAP.md`, `docs/` | Verifies relative Markdown links, `#heading-anchor` targets, synthetic email domains, docs hub coverage, and workspace/gate/Vitest documentation parity. |
| `npm run check:prose` | Docs and `packages/ui/src` | Runs Kinloom's Vale-aligned prose linter for inclusive language, GPS terminology, input-neutral verbs, and minimizing-word bans. |
| `npm run check:vale` | `.vale/styles/Kinloom/` | Verifies generated Vale YAML rules match `scripts/prose-rules.mjs` (`npm run vale:sync`). |
| `npm run check:user-guide` | `apps/docs/content/docs/` | Validates end-user guide MDX frontmatter, title jargon rules, screenshots, procedure structure, internal routes, and privacy rules. |
| `npm run docs:verify:search` | `apps/docs` | Verifies the built User Guide search index covers every guide page. |

Run `npm run format` to format modified source files with Biome. After running `npm run build`, typecheck all `ts kinloom-check` plugin code blocks in developer docs:

```bash
node scripts/check-docs.mjs --typecheck-snippets
```

### Prose linting and documentation style

When writing or editing documentation, apply Kinloom's prose and style standards:

- **Docs-as-Code atomicity:** If a pull request changes `@kinloom/core` public interfaces, YAML schemas, living-person privacy logic, plugin hooks, or CLI flags, update the corresponding documentation in the same pull request.
- **No forward-looking promises in product docs:** Ground reference and contributor guides strictly in committed behavior; record planned capabilities exclusively in [Kinloom roadmap](ROADMAP.md).
- **Vale prose linting:** When Vale (`vale.sh`) is installed locally or configured via `.vale.ini`, lint Markdown files against Google or Microsoft, Diataxis, GlobalEnglish, and A11y style rules with a Kinloom vocabulary that accepts domain terms (`Kinloom`, `EDTF`, `GEDCOM`, `GEDZip`, `ANSEL`, `Biome`, `Vitest`, `Wrangler`, `Cloudflare`) and flags minimizing or non-inclusive terms (`simply`, `easily`, `just`, `quick`, `quickly`, `whitelist`, `blacklist`, `sanity-check`).
- **Genealogical Proof Standard terminology:** Follow [Kinloom ubiquitous language](docs/ubiquitous-language.md). Classify **Sources** as **Original**, **Derivative**, or **Authored** (never `primary source` or `secondary source`), **Information** as **Primary**, **Secondary**, or **Indeterminate**, and **Evidence** as **Direct**, **Indirect**, or **Negative**.
- **Clean Markdown table diffs:** When editing one entry in an existing Markdown table, do not realign pipes on unchanged rows.
- **Codebase ground-truth verification:** If you use an AI assistant to draft documentation, verify every command flag, npm script, YAML key, environment variable, and UI label against actual source files before opening the pull request.

## Pull request and Conventional Commits workflow

1. Search [open issues](https://github.com/Tiberriver256/kinloom/issues) and [GitHub Discussions](https://github.com/Tiberriver256/kinloom/discussions) before starting large architectural changes.
2. Fork the repository and create a focused branch from `main`.
3. Keep each pull request scoped to one bug fix, feature, or documentation change, with synthetic or public-domain test fixtures for every behavioral change.
4. Draft prose freely first, then complete at least two editing passes before opening the pull request; reviewers should ask permission before nitpicking grammar on first-time volunteer pull requests.
5. Follow [Conventional Commits](https://www.conventionalcommits.org/) in commit messages and pull request titles (`feat(core): ...`, `fix(ui): ...`, `docs(contributing): ...`).
6. Run `npm run check` (and `npm run test:e2e` for UI, token, or demo changes), complete the pull request template's Documentation and privacy gate, and open your pull request.

All contributors and participants follow [Code of conduct](CODE_OF_CONDUCT.md).

## Related topics

- [Kinloom repository overview](README.md)
- [Kinloom roadmap](ROADMAP.md)
- [Agent operational rules](AGENTS.md)
- [Kinloom architecture](docs/developers/architecture.md)
- [Kinloom plugin authoring guide](docs/developers/plugin-authoring.md)
- [Testing and publishing Kinloom plugins](docs/developers/testing-and-publishing-plugins.md)
- [Kinloom ubiquitous language](docs/ubiquitous-language.md)
- [Kinloom documentation hub](docs/README.md)

## Troubleshooting

### "Docs check FAILED" with a `broken-relative-link` or `broken-heading-anchor` error

Run `npm run check:docs` to inspect the exact file and line number. Verify that the target file exists in the repository and that any `#anchor` matches the GitHub-generated lowercase slug of the destination heading.

### "Docs check FAILED" with a `non-synthetic-email-domain` error

Replace any real or unapproved email domain in Markdown files with one of the allowed synthetic domains checked by `scripts/check-docs.mjs`: `example.com`, `example.org`, `archive.example`, `archive.example.test`, or `users.noreply.github.com`.

### "Public leak check FAILED" from `npm run check:leaks`

Remove any `.ged` files, personal genealogy export filenames, or `@gmail.com` addresses from the repository tree, replace fixtures with synthetic or public-domain data, and re-run `npm run check:leaks`.

### "TypeScript compiler binary not found" when running `--typecheck-snippets`

Run `npm ci` followed by `npm run build` before running `node scripts/check-docs.mjs --typecheck-snippets` so `node_modules/.bin/tsc` and workspace `.d.ts` declarations exist.

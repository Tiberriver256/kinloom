<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="brand/wordmark-light.svg" />
    <img src="brand/wordmark-light.svg" width="220" alt="Kinloom wordmark." />
  </picture>
</p>

<p align="center">
  <strong>Weave original records, places, and family memory into one living archive.</strong>
</p>

<p align="center">
  <a href="https://github.com/Tiberriver256/kinloom/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Tiberriver256/kinloom/ci.yml?branch=main&label=CI&style=flat-square" alt="CI workflow status." /></a>
  <a href="https://tiberriver256.github.io/kinloom/demo/"><img src="https://img.shields.io/github/actions/workflow/status/Tiberriver256/kinloom/pages.yml?branch=main&label=Live%20Demo&style=flat-square" alt="Live Demo deployment status." /></a>
  <a href="https://tiberriver256.github.io/kinloom/"><img src="https://img.shields.io/badge/User%20Guide-55%20pages-562E07?style=flat-square" alt="Kinloom End-User Documentation Guide." /></a>
  <a href="https://www.npmjs.com/package/@kinloom/cli"><img src="https://img.shields.io/npm/v/@kinloom/cli?label=%40kinloom%2Fcli&style=flat-square&color=C88A4B" alt="Published npm version for @kinloom/cli." /></a>
  <a href="vitest.config.ts"><img src="https://img.shields.io/badge/coverage-%E2%89%A590%25-2F5245?style=flat-square" alt="Code coverage threshold of at least 90 percent." /></a>
  <a href="https://securityscorecards.dev/viewer/?uri=github.com/Tiberriver256/kinloom"><img src="https://img.shields.io/ossf-scorecard/github.com/Tiberriver256/kinloom?label=OpenSSF%20Scorecard&style=flat-square" alt="OpenSSF Scorecard rating." /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Tiberriver256/kinloom?style=flat-square&color=1F242D" alt="MIT License badge." /></a>
</p>

<p align="center">
  <a href="https://tiberriver256.github.io/kinloom/demo/">
    <img src="docs/assets/social-preview.png" alt="Kinloom open-source family archive wiki and genealogy research toolkit." width="100%" />
  </a>
</p>

**Kinloom** (`Tiberriver256/kinloom`) is an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. Built with TypeScript, React 19, a pure-TypeScript CLI, and a portable Web-Fetch server backed by Cloudflare Workers, Cloudflare D1 (SQLite), and Cloudflare R2 object storage, Kinloom anchors family stories in Original, Derivative, and Authored archival records rather than commercial subscription silos. Living relatives remain private by default while enrolled family members explore, cite, and collaboratively edit generations of people, places, maps, and historical documents. This repository is unrelated to commercial, household-binder, family-reunion, or AI game-SDK projects that share the name "Kinloom".

## Live public-domain demo and visual tour

Explore the live public-domain demo archive at [Kinloom Lincoln and Todd Demo Archive](https://tiberriver256.github.io/kinloom/demo/) (10 generations of the Lincoln, Todd, Hanks, and Harlan families with verified photographs and National Archives record scans), or read the 55-page [Kinloom End-User Guide](https://tiberriver256.github.io/kinloom/) with printable Family and Administrator PDF manuals.

<p align="center">
  <a href="https://youtu.be/oLt2FCJgbac">
    <img src="docs/assets/kinloom-launch-video.png" alt="Kinloom 49-second launch film thumbnail on YouTube." width="100%" />
  </a>
  <br />
  <em><a href="https://youtu.be/oLt2FCJgbac">Watch the 49-second Kinloom launch film on YouTube</a></em>
</p>

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/demo-home.png" alt="Kinloom People Directory showing the Lincoln and Todd family." />
      <p><strong>People Directory.</strong> By Generation and A-Z family directory with instant search, branch filters, WCAG AAA dark mode, and GEDCOM 7 export.</p>
    </td>
    <td width="50%">
      <img src="docs/assets/demo-tree.png" alt="Kinloom interactive ten-generation Family Tree chart." />
      <p><strong>Family Tree.</strong> Interactive multi-generation Tree chart, Fan ancestor chart, Options drawer, and Kinship Finder.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/demo-map.png" alt="Kinloom Migration Map with era filters, route playback, and opt-in historical borders." />
      <p><strong>Migration Map &amp; Places Directory.</strong> Era-filtered residence routes on an archival OpenFreeMap basemap with opt-in OpenHistoricalMap historical borders and regional place histories.</p>
    </td>
    <td width="50%">
      <img src="docs/assets/demo-person.png" alt="Kinloom Person Profile for Abraham Lincoln with timeline and cited sources." />
      <p><strong>Person Profile.</strong> Cited Life Timeline, Family Notes, portrait mat, Source Reader, and collaborative Revision History.</p>
    </td>
  </tr>
</table>

### Core archive capabilities

- **Collaborative archival editing:** Inline editing with `Cited` and `Family memory` badges, Family Notes discussions, Revision History (`/changes`), and single-step revision or batch revert.
- **Built-in living-person privacy boundary:** By default, living people (`is_living: true` or born within the living-cutoff window without a death date) have portraits, exact birth dates, street addresses, residence spans, and pronunciations stripped automatically, and living-linked media uploads are blocked in the browser uploader UI and rejected by the server before bytes reach object storage. Private archives can opt into full living birth dates (`privacy.privateModeShowsBirthDate: true`, default `false`) or living-linked portraits and API/CLI uploads (`privacy.stripLivingPortraits: false`, while the browser uploader still blocks living targets); public builds, public GEDCOM 7 exports, and PDF/EPUB book exports remain fail-closed (book exports always strip living portraits and exact birth dates even in opt-in private editions).
- **Accessible by design:** Paper & Ink light and dark themes verified to WCAG 2.2 AAA contrast (`npm run check:contrast`), keyboard-first Search modal (`/` or `Cmd/Ctrl+K`), and heirloom print stylesheets.

## Built-in optional plugins

Extend any private archive without forking core packages. Every built-in plugin is opt-in (off by default) and ships typed configuration, Admin Settings integration, and in-app documentation:

| Plugin | Surface | Guide | Description |
| --- | --- | --- | --- |
| **AI Assistants (Remote MCP)** | Server, UI | [AI assistants (Remote MCP and browser WebMCP)](docs/ai-assistants.md) | Stateless MCP `2026-07-28` read-only endpoint (`/mcp`) with built-in OAuth 2.1, scoped `klm_` bearer tokens, `/ai-assistants` setup guide, and strict living-person redaction. |
| **In-Browser AI Tools (WebMCP)** | UI | [AI assistants (Remote MCP and browser WebMCP)](docs/ai-assistants.md) | Browser-native `document.modelContext` tools (11 deceased-only read and navigation tools) with zero overhead on unsupported browsers. |
| **Family Recipes** | UI, Server | [Kinloom plugin authoring guide](docs/developers/plugin-authoring.md) | Heirloom recipe box with card scans, ancestor attribution, favorites, and threaded family comments. |
| **Narrative Audio** | UI, CLI | [Colab GPU TTS backend](docs/colab-gpu-tts.md) | Spoken family biographies with a persistent playback dock and narrated editor notes. |
| **Pronunciation Guide** | UI, Server, CLI | [Declarative plugin settings schema](docs/plugin-settings.md) | Canonical surname and place IPA and respelling lexicon with cached neural TTS audio clips. |
| **Book Publishing** | UI, Server, CLI | [Archival hardcover book publishing plugin](docs/book-publishing.md) | Print-ready archival hardcover PDF compilation with mandatory living-person privacy gating and Lulu Print API export. |
| **Specialty Stories** | UI, CLI | [Specialty Stories authoring guide](docs/developers/specialty-stories.md) | Interactive, citation-grounded `documentary`, `scroll`, and `map` visual stories (`kinloom-stories-ui`) for deceased ancestors with `kinloom stories` CLI scaffolding, validation, and publishing. |
| **Weekly Family Updates Email** | Server, UI | [Weekly Family Updates Email](docs/weekly-digest.md) | Opt-in weekly family email digest (`kinloom-weekly-digest`) compiling archival changesets and 14-day upcoming milestones with Resend delivery, RFC 8058 one-click unsubscribe, and fail-closed living-person redaction. |
| **Open Finance** | UI, Server | [Open Finance and donations plugin](docs/open-finance.md) | Transparent archive operating-cost ledger and allowlisted zero-custody family donation links. |
| **Page Visit Stats** | UI, Server | [Observability, telemetry, and page visit stats](docs/observability.md) | Cookieless, IP-free aggregate readership counts for deceased people, places, and narratives. |
| **Workers Observability** | Server, CLI | [Observability, telemetry, and page visit stats](docs/observability.md) | Structured JSON request logs, `Server-Timing` spans (`d1`, `r2`, `bundle`), and synthetic `kinloom probe` checks. |
| **Security Telemetry** | Server | [Observability, telemetry, and page visit stats](docs/observability.md) | Structured auth, CSRF, RBAC, and media-rejection security event logging and alerting hooks. |
| **Cloudflare Web Analytics** | Server | [Observability, telemetry, and page visit stats](docs/observability.md) | Lightweight RUM beacon injection with automatic `/privacy` disclosure. |

## Self-hosting deployment lanes

If you want to host a private family archive, start from the dedicated thin starter template (`templates/starter/`, synced to `Tiberriver256/kinloom-starter`) rather than cloning the full monorepo.

- **Lane 1—Automated Cloudflare deployment (no terminal required):** Select [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/Tiberriver256/kinloom-starter) to create a private GitHub repository, provision Cloudflare D1 and R2, and bootstrap the database on first boot.
- **Lane 2—Private template repository with CLI or coding agent:** Create a private repository from `Tiberriver256/kinloom-starter`, then run the preflight check and setup command:

```bash
npx kinloom doctor
npx kinloom setup --mode cloudflare --family "Alder" --admin-email "steward@example.org"
```

- **Lane 3—Static GitHub Pages archive (no backend required):** If you are publishing a public historical archive with build-time living-person redaction, run the static setup mode:

```bash
npx kinloom setup --mode static --family "Alder"
```

For full production deployment, authentication, invitations, and operations, read the administration guides: [Installation](docs/admin/installation.md), [Configuration](docs/admin/configuration.md), [Access and privacy](docs/admin/access-and-privacy.md), [Automatic updates](docs/admin/automatic-updates.md), [Operations](docs/admin/operations.md), and [Troubleshooting](docs/admin/troubleshooting.md).

## Monorepo workspace architecture

Kinloom is an eleven-workspace TypeScript monorepo (nine published packages plus a public-domain demo application and end-user documentation site) with a unidirectional dependency graph and a zero-Cloudflare portable HTTP core:

| Workspace path | Package | Description |
| --- | --- | --- |
| `packages/tokens` | `@kinloom/tokens` | Paper & Ink DTCG design tokens (`Newsreader` and `IBM Plex Mono`) compiled to `kinloom.css` and verified to WCAG 2.2 AA and AAA contrast. |
| `packages/core` | `@kinloom/core` | Shared TypeScript domain model, Zod schemas, EDTF date parser, archive compiler, living-person privacy filter, YAML serializer, GEDCOM 7 engine, and revision diff/revert logic. |
| `packages/book-backend-static` | `@kinloom/book-backend-static` | Static build-time book publishing backend rendering Typst PDF and EPUB artifacts inside the static site publish pipeline. |
| `packages/book-backend-github-actions` | `@kinloom/book-backend-github-actions` | GitHub Actions scheduled book publishing backend polling archive hashes, building Typst PDFs and EPUBs, uploading to R2, and syncing workflow YAML. |
| `packages/book-backend-cloudflare-container` | `@kinloom/book-backend-cloudflare-container` | Cloudflare Containers book publishing backend running Typst inside a managed container with health checks and schedule controls. |
| `packages/server` | `@kinloom/server` | Zero-Cloudflare Web-Standard Fetch HTTP router, authentication, invitations, RBAC, CSRF protection, revision ledger, byte-range media streaming, `KinloomServerPlugin` contracts, and `InMemory` test adapters. |
| `packages/worker` | `@kinloom/worker` | Thin Cloudflare Workers adapter binding `@kinloom/server` to Cloudflare D1 SQLite and Cloudflare R2 object storage, including D1 SQL migrations. |
| `packages/ui` | `@kinloom/ui` | Capability-driven React 19 archival explorer, Family Tree, Migration Map, Kinship Finder, Evidence & Sources browser, inline wiki editors, Admin hub, and `KinloomUiPlugin` slots. |
| `packages/cli` | `@kinloom/cli` | Pure-TypeScript operator and research CLI covering archive lifecycle (`init`, `seed`, `sync`, `export-yaml`, `doctor`, `setup`, `welcome-guide`), 50 archival/OCR/audio commands, and 57 embedded guides (`kinloom guide`). |
| `examples/demo` | `@kinloom/demo` | Private static SPA showcasing the public-domain Lincoln and Todd historical archive with Vite. |
| `apps/docs` | `@kinloom/docs` | End-user documentation guide and printable Family and Administrator PDF manuals built with React Router and Fumadocs. |

### Local development verification

Run the full monorepo verification suite (`check:arch`, `lint`, `build`, `typecheck`, `test`, `check:contrast`, `check:label-in-name`, `check:leaks`, `check:changelogs`, `check:docs`, `check:prose`, `check:vale`, `check:user-guide`, and `docs:verify:search`) after installing dependencies:

```bash
npm ci
npm run check
```

To enforce the 90% V8 coverage threshold or run the Chromium Playwright end-to-end suite, run:

```bash
npm run test:coverage
npm run test:e2e
```

## Related topics

- [Kinloom documentation hub](docs/README.md)
- [Contributing to Kinloom](CONTRIBUTING.md)
- [Kinloom roadmap](ROADMAP.md)
- [Agent operational rules](AGENTS.md)
- [Kinloom architecture](docs/developers/architecture.md)
- [Kinloom plugin authoring guide](docs/developers/plugin-authoring.md)
- [Testing and publishing Kinloom plugins](docs/developers/testing-and-publishing-plugins.md)
- [Kinloom ubiquitous language](docs/ubiquitous-language.md)
- [Kinloom design system](DESIGN.md)
- [Security and privacy disclosure policy](SECURITY.md)
- [Support and discussions](SUPPORT.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [MIT License](LICENSE)

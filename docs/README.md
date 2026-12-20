# Kinloom documentation hub

Use this Diátaxis-mapped index to find end-user family researcher guides, self-hosting administration runbooks, plugin developer references, and core contributor architecture records across the Kinloom repository.

## Family researchers and archive readers

| Guide | Diátaxis quadrant | Topics covered |
| --- | --- | --- |
| [Entering uncertain and approximate dates](guide/entering-uncertain-dates.md) | How-to guide | Jargon-free EDTF date table ("What your record says" to "What to enter"), `/` spans vs. `[..]` ranges, `18XX` century offsets, `0000` BCE handling, and humanized display output. |
| [Protecting living relatives in your family archive](guide/protecting-living-relatives.md) | How-to guide | Living Privacy Rule automatic redaction, 100-year privacy cutoff, tagging undated historical ancestors with `188X`, and verifying redacted public views. |
| [Importing and exporting GEDCOM files](guide/importing-and-exporting-gedcom.md) | How-to guide | GEDCOM 5.5.1 vs. 7.0 comparison, what transfers cleanly, and ANSEL vs. UTF-8 character encoding recovery. |
| [Recording and preserving oral histories](guide/recording-oral-histories.md) | How-to guide | Interview preparation with older adults, informed consent, living-person privacy checks, and attaching audio recordings and transcripts. |
| [Citing family sources](guide/citing-family-sources.md) | How-to guide | Do/Don't source citation examples using the Genealogical Proof Standard (GPS) three-layer taxonomy (**Original**, **Derivative**, and **Authored** Sources). |
| [Resolving conflicting family memories](guide/resolving-conflicting-memories.md) | Explanation and how-to | Preserving conflicting dates, spellings, and family stories as Source Discrepancies without erasing relatives' accounts. |

## Self-hosting and instance administration

| Guide | Diátaxis quadrant | Topics covered |
| --- | --- | --- |
| [Installing and deploying Kinloom](admin/installation.md) | Tutorial and how-to | Plain-language Cloudflare Workers, D1, and R2 explainer, Free vs. Paid ($5/month) comparison, D1 region warning, three-step `npx wrangler` quickstart, and post-installation verification. |
| [Configuring Kinloom](admin/configuration.md) | Reference | `.env` vs. Wrangler configuration boundary, `binding` vs. `database_name` table, environment variables, and secret management. |
| [Operating, migrating, and backing up Kinloom](admin/operations.md) | How-to guide | `--local` before `--remote` D1 migrations, 3-2-1 backups separating D1 SQL dumps from R2 media and YAML exports, D1 Time Travel limits, and guarded reset procedures. |
| [Managing archive access and privacy](admin/access-and-privacy.md) | Reference and how-to | Privacy-by-default model, Custom Domains vs. Worker Routes decision matrix, emergency archive lockdown procedure, and password-manager boundaries. |
| [Automatic updates, Admin Panel upgrades, and rollback](admin/automatic-updates.md) | Reference and how-to | Hobbyist-friendly Admin Panel updates with zero GitHub write-back, TUF-inspired verification, pre-update backup checkpoints, and rollback. |
| [Troubleshooting self-hosted Kinloom](admin/troubleshooting.md) | Troubleshooting | Verbatim-error diagnostics, live log streaming with `npx wrangler tail`, D1 migration recovery, and R2 media troubleshooting. |

## Plugin and extension developers

| Guide | Diátaxis quadrant | Topics covered |
| --- | --- | --- |
| [Kinloom plugin API reference](developers/plugin-api-reference.md) | Reference | Audience router, verified TypeScript API summary, five-field hook schema (`Previous hook`, `Next hook`, `When`, `Why`, `Options / Types`), all 13 UI slots, and living-person privacy warnings. |
| [Build your first Kinloom plugin](developers/plugin-authoring.md) | Tutorial | Single-path 30-minute plugin tutorial across `@kinloom/server`, `@kinloom/worker`, `@kinloom/ui`, and `@kinloom/cli`, plus EDTF AST and GEDCOM extension contracts. |
| [Testing and publishing Kinloom plugins](developers/testing-and-publishing-plugins.md) | How-to and reference | Vitest fixtures, Miniflare D1/R2 parity suites (`runBackendAdapterContractTests`), RBAC/CSRF/SQL isolation tests, `>= 90%` V8 coverage, and npm subpath packaging. |
| [Core SDK reference (`@kinloom/core`)](developers/core-sdk-reference.md) | Reference | Module-hierarchy API reference for EDTF intervals, living-person privacy redaction, GEDCOM parsing/export, archive compilation, and Zod schemas. |
| [Declarative plugin settings schema](plugin-settings.md) | Reference | Field types, write-only secrets (`secret: true` and `type: 'secret'`), `preserveKeys`, D1 migration `0004_plugin_settings.sql`, and `/api/admin/plugin-settings`. |
| [Specialty Stories authoring guide](developers/specialty-stories.md) | How-to and reference | Authoring, validating, and publishing `documentary`, `scroll`, and `map` Specialty Stories grounded in GPS citations. |

## Core contributors and architecture

| Guide | Diátaxis quadrant | Topics covered |
| --- | --- | --- |
| [Kinloom architecture](developers/architecture.md) | Explanation and reference | Eleven-workspace monorepo DAG, hexagonal ports and adapters, incremental bundle patching, XState v5 UI actors, living-person privacy boundary, and `scripts/check-architecture.mjs` invariants. |
| [Architecture Decision Records (ADRs)](adr/README.md) | Explanation | Immutable Nygard-format records explaining why Kinloom uses Cloudflare D1/R2, build-and-runtime privacy redaction, EDTF/GPS modeling, and isolated plugin migrations. |
| [Kinloom ubiquitous language](ubiquitous-language.md) | Reference | Canonical reader, family tree, GPS three-layer evidence, and wiki vocabulary required across UI, CLI, and documentation. |
| [Kinloom design system](../DESIGN.md) | Reference | Paper & Ink color palette, `Newsreader` and `IBM Plex Mono` typography scale, spacing, and WCAG 2.2 AAA rules. |
| [Contributing to Kinloom](../CONTRIBUTING.md) | How-to guide | Sub-15-minute local setup, friction logs, Vale and prose linting, `npm run check` gates, and Conventional Commits workflow. |
| [Kinloom roadmap](../ROADMAP.md) | Reference | Planned and exploratory capabilities kept strictly separate from shipped product documentation. |

## Optional plugins and operational tools

| Guide | Diátaxis quadrant | Topics covered |
| --- | --- | --- |
| [AI assistants (Remote MCP and browser WebMCP)](ai-assistants.md) | Reference and how-to | Visitor setup at `/ai-assistants`, built-in stateless OAuth 2.1 (`builtin_oauth_enabled`), `klm_` bearer tokens, `allow_anonymous_public_reads` precedence, living-person privacy guarantees, and browser WebMCP (`kinloom-webmcp-ui`). |
| [Observability, telemetry, and page visit stats](observability.md) | Reference and how-to | Cloudflare Workers Observability, security telemetry, WAF rate-limiting rules, `kinloom probe`, CWV budgets, and Page Visit Stats. |
| [Open Finance and donations plugin](open-finance.md) | Reference and how-to | Opt-in transparent operating cost ledger and allowlisted zero-custody external donation links. |
| [Archival hardcover book publishing plugin](book-publishing.md) | Reference and how-to | Opt-in landscape hardcover PDF compilation, living-person privacy gating, and Lulu Print API or mock fulfillment. |
| [Colab GPU TTS backend](colab-gpu-tts.md) | How-to guide | Running an OpenAI-compatible Colab GPU text-to-speech server for CLI narrative audio workflows. |
| [UI review screenshots](ui-screenshots.md) | Reference and how-to | Capturing full-page, component, and plugin screenshots across viewports and light/dark themes with `kinloom screenshots`. |

## Community and governance

- [Repository overview and quickstart](../README.md)
- [AI agent operational guide](../AGENTS.md)
- [Security and privacy disclosure policy](../SECURITY.md)
- [Support and discussions](../SUPPORT.md)
- [Code of conduct](../CODE_OF_CONDUCT.md)

## Historical engineering and UX audits

These archived engineering plans and audit reports document past refactors and UI reviews. Refer to the active guides above for current steady-state contracts.

- [Architecture scorecard (Issue #17 monolith decomposition)](architecture-scorecard.md)
- [TypeScript CLI migration plan (Python-to-TypeScript record)](ts-cli-migration-plan.md)
- [UX audit wave 50](ux-audit-wave-50.md)
- [UX impeccable audit wave 51](ux-impeccable-audit-wave-51.md)
- [UX tooling critique wave 52](ux-tooling-critique-wave-52.md)
- [UX editor tooling audit wave 53](ux-editor-tooling-audit-wave-53.md)

# Kinloom roadmap

This document tracks planned and exploratory capabilities for **Kinloom** (`Tiberriver256/kinloom`), Micah Rairdon's open-source, privacy-first family archive wiki and genealogy research toolkit. Keeping strategic plans in `ROADMAP.md` ensures that reference guides, tutorials, and contributor documentation describe strictly committed, shipped behavior.

Items listed here are not yet committed to `main` and may change in scope or priority based on contributor feedback and archival requirements.

## Planned documentation and prose-linting automation

| Initiative | Target area | Description |
| --- | --- | --- |
| **Vale prose linting in CI** | `.vale.ini`, GitHub Actions | Add a version-controlled `.vale.ini` configuration with Google or Microsoft, Diataxis, GlobalEnglish, and A11y packages plus a Kinloom vocabulary directory (`accept.txt` and `reject.txt`) to run alongside Biome and `npm run check:docs`. |
| **Architecture Decision Records** | `docs/adr/` | Capture major domain, compiler, Cloudflare D1 SQLite, and living-person privacy trade-offs as append-only numbered Markdown records following Michael Nygard's Status, Context, Decision, and Consequences structure. |
| **Cloudflare Workers `.md` mirrors** | `packages/worker`, `docs/` | Serve chrome-free Markdown mirrors at `.md` endpoints for documentation pages so coding agents and research assistants consume exact content with lower token overhead. |
| **Prompt-based documentation evals** | `scripts/`, `docs/` | Convert recurring contributor and coding-agent misconfigurations into repeatable prompt-based documentation evaluations verified via `docs-to-mcp-cli`. |

## Planned archival research and interoperability enhancements

| Initiative | Target area | Description |
| --- | --- | --- |
| **Expanded GEDCOM 7.0 `SCHMA` and GEDZip workflows** | `packages/core`, `packages/cli` | Expand round-trip support for custom `_TAG` extension URIs declared under `HEAD.SCHMA` and bundled `.gdz` (GEDZip) media archives. |
| **Legacy GEDCOM 5.5.1 encoding diagnostics** | `packages/core`, `packages/cli` | Provide guided transcoding diagnostics for legacy ANSEL, Windows-1252, and UTF-16 GEDCOM 5.5.1 exports so diacritics and non-Latin scripts import without corruption. |
| **Oral-history timed transcript workflows** | `packages/ui`, `packages/cli` | Add end-to-end consent checklists, WebVTT timed-transcript editing, and timestamped profile citations for family interview audio. |
| **Expanded plugin lifecycle hooks** | `packages/core`, `packages/server`, `packages/ui` | Add versioned manifest compatibility mapping (`versions.json`) and explicit runtime environment capability flags for Node/CLI-only versus Cloudflare Worker plugins. |

## Planned self-hosting and operational enhancements

| Initiative | Target area | Description |
| --- | --- | --- |
| **Automated off-platform 3-2-1 backup helpers** | `packages/cli`, `docs/admin/` | Add streamlined CLI recipes for pairing scheduled Cloudflare D1 SQL exports with Cloudflare R2 media snapshots and local-first YAML backups. |
| **Post-deployment verification probes** | `packages/cli` | Expand `kinloom probe` checks to verify unauthenticated living-person redaction, R2 media round-trips, and applied D1 migration parity in one command. |

## How roadmap priorities change

Roadmap items move into implementation when an issue is scoped, privacy invariants are verified, and a maintainer or contributor claims the work.

- If you want to propose a new roadmap item or discuss priorities, open a thread in [GitHub Discussions](https://github.com/Tiberriver256/kinloom/discussions).
- If you want to work on an existing scoped task, browse [open issues on GitHub](https://github.com/Tiberriver256/kinloom/issues) and follow [Contributing to Kinloom](CONTRIBUTING.md).

## Related topics

- [Kinloom repository overview](README.md)
- [Contributing to Kinloom](CONTRIBUTING.md)
- [Kinloom documentation hub](docs/README.md)
- [Kinloom architecture](docs/developers/architecture.md)
- [Kinloom ubiquitous language](docs/ubiquitous-language.md)

# Kinloom Architecture Decision Records

**Diataxis mode:** Explanation and reference.

This directory stores numbered Architecture Decision Records (ADRs) for `Tiberriver256/kinloom`, an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit built with TypeScript, React, a CLI, and Cloudflare Workers, D1, and R2. Each ADR records the architectural context, decision, and trade-offs behind a foundational design choice so core contributors and AI coding agents understand why the codebase works the way it does.

## ADR index

| ADR | Title | Status | Date | Description |
| --- | --- | --- | --- | --- |
| 0001 | [Hexagonal monorepo and Cloudflare D1/R2 edge architecture](0001-hexagonal-monorepo-and-d1-r2-edge-architecture.md) | Accepted | 2026-11-30 | Separates pure domain rules, portable HTTP services, React UI, CLI tooling, and Cloudflare D1/R2 adapters across lockstep workspaces. |
| 0002 | [Living-person privacy boundary at build and runtime](0002-living-person-privacy-boundary-at-build-and-runtime.md) | Accepted | 2026-11-30 | Enforces deterministic clock evaluation, write-time sanitization, compile-time redaction, and deceased-only plugin helpers. |
| 0003 | [EDTF date representation and GPS three-layer source taxonomy](0003-edtf-level-2-date-ast-and-gps-three-layer-taxonomy.md) | Accepted | 2026-11-30 | Standardizes uncertain historical dates on structured EDTF parsing and classifies evidence using the Genealogical Proof Standard. |
| 0004 | [Plugin isolation, scoped SQL migrations, and write-only secrets](0004-plugin-isolation-scoped-migrations-and-write-only-secrets.md) | Accepted | 2026-11-30 | Isolates plugin faults, restricts plugin SQL to `plugin_<namespace>_*` tables, and stores plugin credentials in write-only storage. |

## How Kinloom manages ADRs

Kinloom follows Michael Nygard's lightweight ADR template (`Status`, `Date`, `Context`, `Decision`, and `Consequences`) as an append-only architectural log:

- **Append new records instead of rewriting history.** When an architectural trade-off changes, add a new numbered ADR (`NNNN-short-kebab-title.md`), mark the superseded record's `Status` as `Superseded by ADR NNNN`, and add a row to the ADR index table above.
- **Ground every claim in committed code.** Reference exact package paths, port interfaces, schemas, and automated CI gates rather than planned features. Track future work in `ROADMAP.md` or GitHub issues instead of ADRs.
- **Keep each ADR concise and scannable.** Keep subsections self-contained under 400 words so both human reviewers and MCP documentation tools retrieve complete context without truncation.

## Related topics

- [Kinloom architecture](../developers/architecture.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)
- [Plugin authoring guide](../developers/plugin-authoring.md)
- [Self-hosting installation guide](../admin/installation.md)

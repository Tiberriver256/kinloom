import type { EmbeddedGuide } from '../types.js';

export const TECH_WRITING_GUIDE: EmbeddedGuide = {
  id: 'tech-writing',
  command: 'tech-writing',
  aliases: ['writing', 'docs-standards'],
  category: 'standards',
  summary:
    'Kinloom technical writing standards across 4 audience pillars, Diátaxis, agent readability, and docs linting',
  body: `# Kinloom Technical Writing Standards (112 Rules)

Kinloom documentation serves four distinct audiences—core contributors, plugin developers, self-hosting admins, and family researchers—under one set of 112 technical writing rules.

## Identity & Codebase Ground Truth

- **Zero naming collisions:** Identify \`Tiberriver256/kinloom\` explicitly as an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit (TypeScript, React, CLI, Cloudflare Workers/D1/R2), distinct from unrelated projects sharing the name.
- **Verify against source:** Never invent CLI flags, YAML keys, environment variables, package names, or hook names. Verify every identifier against live repository files (Kinloom uses Biome, Vitest, and TypeScript—never reference legacy tooling).

## Diátaxis + CTRT & Agent-Readable Structure

Separate documentation cleanly into four modes and cross-link rather than blending them on one page: **Tutorials** (learning-oriented, single path, first-person plural \`we will...\`), **How-to Guides** (goal-oriented, named after user goals), **Reference** (structured, complete, hand-authored), and **Explanation** (conceptual \`why\`).

- **Chunking budget:** Keep every \`##\` and \`###\` section self-contained under 300–400 words (<500 tokens). Keep pages under 50,000 characters with critical invariants in the first 5,000 characters.
- **Headings:** Write specific, topic-anchored headings (ban generic \`## Overview\`, \`## Introduction\`, \`## Known limitations\`). Limit heading depth to \`###\` (avoid \`####\`–\`######\`).
- **Accessible matrices:** Include explicit text (\`Yes\`, \`No\`, \`Included\`) in feature tables rather than CSS-only or icon-only indicators.

## Prose, Accessibility & Terminology Rules

- **Ban minimizing words:** Never use \`simply\`, \`easily\`, \`just\`, \`quick\`, or \`quickly\` in prose—they dismiss real reader friction.
- **Input-neutral UI verbs:** Use \`select\` (not \`click\` or \`tap\`), \`go to\`, \`enter\` (not \`type\`), \`clear\`, \`turn on\`/\`turn off\`, \`drag\`, and \`select and hold\`.
- **UI navigation & conditions:** State location before action, bold exact UI labels, and leave \`>\` unbolded (\`In the left sidebar, select **Family tree** > **Add person**.\`). Place conditions before instructions (\`If your hostname already has a DNS CNAME record, ...\`).
- **Tables & prose polish:** Ban empty table cells (use \`None\` or \`—\`), place \`Description\` in the rightmost column, and use sentence case in headers. Use explicit topic titles as link text (never \`click here\` or raw URLs), keep end punctuation outside link brackets, use Oxford commas and unspaced em-dashes (\`word—word\`), spell out zero through nine in user-guide prose (numerals for 10+), and format dates unambiguously (\`March 15, 2024\`).
- **Code & terminology discipline:** Never inflect backticked code elements (write \`the Person interface's properties\`, never \`\` \`Person\`'s \`\`, and \`YAML files\`, never \`YAMLs\`). Avoid software anthropomorphism. Enforce \`docs/ubiquitous-language.md\` and GPS three-layer terms (**Original / Derivative / Authored** sources, never \`primary source\` or \`secondary source\`).
- **Inclusive & synthetic PII:** Use \`older adults\` (never \`the elderly\` or \`seniors\`) and avoid \`whitelist\`, \`blacklist\`, or \`sanity-check\`. Use diverse synthetic PII only (\`Sidney Jones\`, \`Zhang Wei\`, \`Alex Garcia\`, \`archive.example.com\`, \`alex@example.com\`).
- **Guide closings:** End operational and user guides with \`## Related topics\` directly above \`## Troubleshooting\` (verbatim error strings in quotes paired with direct fixes).

## Code Samples & CLI Formatting

- **Lead-ins & wrapping:** End code lead-ins with \`:\` when code immediately follows, or \`.\` when a note sits between. Wrap code cleanly (\`<= 80\` chars where practical; 2-space indent for TS/JSON/YAML; 4-space continuation indent for multi-line CLI).
- **No ellipsis omissions:** Never write \`...\` or \`…\` inside code blocks; use a valid comment (\`// Additional hook handlers are omitted here.\`).
- **Placeholders & execution:** Use \`UPPER_SNAKE_CASE\` placeholders without possessives (\`ARCHIVE_ID\`, never \`YOUR_ARCHIVE_ID\`), followed by \`Replace the following:\` when two or more placeholders appear. Keep copyable command blocks immediately executable without \`[ OPTIONAL_FLAG ]\` or \`{ A | B }\` brackets, separate commands from console output (\`The output is similar to the following:\`), and comment out destructive commands with \`# CAUTION!\`.

## Auditing Documentation

\`\`\`bash
kinloom style-audit --profile docs
kinloom style-audit init-vale
npm run check:docs
npm run check:counts
\`\`\`

## Reference Subguides

- \`kinloom guide tech-writing/contributors\` — Pillar I (Rules 1–28): Core application contributors, ADRs, PR gates, and TSDoc
- \`kinloom guide tech-writing/plugins\` — Pillar II (Rules 29–56): Plugin SDK, 5-field hook schema, EDTF AST, GEDCOM, and Vitest fixtures
- \`kinloom guide tech-writing/admins\` — Pillar III (Rules 57–84): Cloudflare Workers/D1/R2 self-hosting, migrations, backups, and emergency lockdown
- \`kinloom guide tech-writing/users\` — Pillar IV (Rules 85–112): Family researcher guides, jargon-free EDTF, living privacy, and oral history`,
  subguides: {
    contributors: `# Pillar I — Core Application Contributors (Rules 1–28)

Keep contributor documentation grounded in the live TypeScript monorepo so new engineers reach a running local archive in under 15 minutes.

## Repository Orientation & Architecture

- **\`README.md\` two-minute pitch:** Lead with what \`Tiberriver256/kinloom\` builds, clarify name disambiguation, and include a concise workspace architectural table mapping every \`packages/*\` directory to its responsibility.
- **Architecture Decision Records (\`docs/adr/\`):** Document irreversible architectural choices in Nygard ADR format (\`Status\`, \`Context\`, \`Decision\`, \`Consequences\`). Never rewrite accepted ADRs retroactively; supersede them with a new numbered ADR.
- **First Contact local dev (<15 min):** Provide one verified linear setup sequence (\`npm install\`, local dev server, targeted test command) using exact repository scripts (Biome, Vitest, TypeScript).
- **\`ROADMAP.md\` isolation:** Keep planned or experimental features in \`ROADMAP.md\` rather than mixing speculative behavior into current reference docs.

## Contribution Workflow & Governance

- **\`CONTRIBUTING.md\`:** Document branch hygiene, pre-labeled starter issue filters, and a friction-log workflow so first-time contributors can report setup snags immediately.
- **Lean operational \`AGENTS.md\`:** Keep agent instructions crisp, command-verified, and free of duplicated prose that drifts from \`package.json\`.
- **PR template four-item gate (\`.github/pull_request_template.md\`):** Require contributors to verify (1) documentation updates for behavior changes, (2) living-person privacy compliance, (3) accessible UI/alt-text hygiene, and (4) clean lint, typecheck, and doc checks.

## Automated Verification & TSDoc

- **Doc & prose checks:** Maintain zero broken links or anchors, zero disallowed email domains, and compiling \`kinloom-check\` TypeScript snippets via \`npm run check:docs\`, \`npm run check:counts\`, \`kinloom style-audit --profile docs\`, and Vale (\`kinloom style-audit init-vale\`).
- **\`@kinloom/core\` TSDoc:** Document exported interfaces, error classes, and EDTF/GEDCOM helpers with concise TSDoc summaries, \`@param\` descriptions, and verified \`@example\` snippets.`,
    plugins: `# Pillar II — Plugin & Extension Developers (Rules 29–56)

Equip plugin authors with deterministic hook contracts, privacy invariants, and a single-path tutorial they can complete in 30 minutes.

## Audience Router & Reference Architecture

- **Two-sentence audience router:** Open plugin docs by directing readers who want to *install* a plugin to the Admin Guide and readers who want to *build* one to the Plugin SDK.
- **Complete TypeScript API Reference block:** Lead the SDK landing page with one compiling, self-contained TypeScript plugin definition using real \`@kinloom/core\` types.
- **Module-hierarchy SDK Reference:** Organize API docs to mirror actual package exports rather than arbitrary topic buckets.

## Five-Field Hook Schema (Astro Pattern)

Document every lifecycle and data hook with five required fields plus version metadata:

| Field | Required Content |
| --- | --- |
| **Previous hook** | Exact hook that executes immediately before this one (or \`None\`) |
| **Next hook** | Exact hook that executes immediately after this one (or \`None\`) |
| **When** | Exact lifecycle phase and sequential execution order |
| **Why** | Concrete use cases the hook enables |
| **Options / Types** | Full TypeScript signature, return type, and \`Added in\` version |

- **Mandatory privacy warning:** Place an explicit **Warning** callout on every data-reading hook reminding authors to respect the living-person privacy filter and never cache or expose unredacted living records on public routes.

## Archival Data Integrity & Manifest Hygiene

- **EDTF AST discipline:** Consume Kinloom's parsed EDTF AST directly; never coerce archival dates through JavaScript \`new Date()\`, which corrupts pre-1970 timezones, approximate dates, and uncertain ranges.
- **GEDCOM interoperability:** Document GEDCOM 7.0 \`SCHMA\` extension registration, GEDCOM 5.5.1 custom \`_TAG\` handling, and strict UTF-8 vs. ANSEL decoding rules.
- **Manifest & publishing hygiene:** Provide a manifest naming/capability checklist, a single-path 30-minute "Build Your First Plugin" tutorial, Vitest fixture and D1 pool testing patterns, and an npm publishing checklist.`,
    admins: `# Pillar III — Self-Hosting & Instance Admins (Rules 57–84)

Write self-hosting guides for semi-technical family archivists deploying to Cloudflare Workers, D1, and R2 without assuming prior cloud engineering experience.

## Plain-Language Architecture & Limits

- **Workers, D1, and R2 explainer:** Explain Cloudflare Workers (compute), D1 (SQLite archive database), and R2 (media object storage) in plain language, paired with an accessible Mermaid diagram (\`accTitle\` and \`accDescr\`).
- **Free vs. Paid ($5/mo) limits:** Contrast Cloudflare Free and Paid Workers tiers clearly, include a hard-failure warning for D1 row/storage ceilings, and link to live official pricing pages rather than hardcoding fragile quotas.
- **D1 pre-creation warning:** Warn admins to select D1 database location and jurisdiction before creating the database, because jurisdiction cannot be changed afterward.

## Deployment, Configuration & Migrations

- **Standardized CLI:** Use \`npx wrangler\` consistently across every command block.
- **Linear three-step setup:** Guide admins through (1) install and authenticate, (2) configure \`wrangler.toml\` and \`.env\`, and (3) run migrations and deploy.
- **Configuration clarity:** Separate user-editable \`.env\` keys with \`# The values below this line do not need to be changed\`. Explain \`binding\` (code variable name) vs. \`database_name\` (Cloudflare resource name) side by side.
- **Migrations & verification:** Always run \`--local\` migrations before \`--remote\`. End deployment with a concrete Post-Installation Verification checklist.
- **Docker / NAS warnings:** Flag SQLite file-locking and volume-mount hazards clearly when documenting self-hosted Docker or NAS setups.

## Backups, Privacy & Emergency Lockdown

- **3-2-1 backup Danger callout:** Separate D1 SQL dumps from R2 media backups and YAML archive exports—backing up D1 alone does not save photographs or audio. Document the three practical limits of D1 Time Travel and \`d1 export\`.
- **Destructive commands:** Comment out every database wipe or reset command with \`# CAUTION!\` so hasty copy-paste cannot destroy a family archive.
- **Privacy by default & routing:** Include a Custom Domains vs. Worker Routes decision matrix, enforce a clear password-manager boundary for admin secrets, and provide a calm **Shared by Mistake / Emergency Lockdown** procedure (revoke invite links, rotate session secret, verify with \`npx wrangler tail\`).
- **Troubleshooting:** Close with \`## Related topics\` above \`## Troubleshooting\` using verbatim error strings in quotes and live \`npx wrangler tail\` diagnostics.`,
    users: `# Pillar IV — Family Researcher & End-User Guides (Rules 85–112)

Write family researcher guides in a warm, respectful second-person voice with contractions, plain English, and zero unexplained jargon.

## Voice, Navigation & Goal-Oriented Titles

- Name every how-to guide after the researcher's real-world goal (\`Add a newspaper clipping to a person profile\`, not \`Source attachment modal\`).
- Use input-neutral UI verbs (\`select\`, \`go to\`, \`enter\`, \`clear\`, \`turn on\`/\`turn off\`) and place UI locations before actions (\`In the top bar, select **Evidence & Sources**.\`).
- Spell out numbers zero through nine in running prose and use numerals for 10 and above.

## Jargon-Free EDTF & Living-Person Privacy

- **What Your Record Says → What to Enter:** Teach EDTF through a scannable lookup table pairing real family records (\`About 1884\`, \`Between 1850 and 1863\`, \`Sometime in the 1880s\`) with exact EDTF strings (\`1884~\`, \`[1850..1863]\`, \`188X\`) and a preview of the humanized public output.
- **EDTF pitfalls:** Explain \`/\` (a duration or span, such as military service \`1861/1865\`) versus \`[..]\` (one unknown date inside a range), warn about the \`18XX\` century offset (the 1800s are the nineteenth century), and note that EDTF \`0000\` equals \`1 BCE\`.
- **Transparent Living-Person Privacy Filter:** Explain clearly how Kinloom protects living relatives by default, and include the \`188X\` undated-ancestor tip so researchers know how to mark deceased ancestors lacking exact birth years without guessing fake dates.

## GEDCOM, Oral History & Source Citations

- **GEDCOM 5.5.1 vs. 7.0:** Provide a plain-language decision guide plus empathetic troubleshooting for ANSEL character encoding and mangled accented names.
- **Oral history & conflicting memories:** Walk families through recording, transcribing, and attributing oral interviews, and show how to preserve conflicting family memories side by side without erasing anyone's recollection.
- **Do / Don't source-citation pairings:** Show concrete before-and-after examples grounded in GPS **Original / Derivative / Authored** terminology rather than \`primary source\` or \`secondary source\`.
- **Diagrams & alt text:** Include \`accTitle\` and \`accDescr\` plus shape-based semantics (not color alone) on Mermaid diagrams. Write contextual \`alt\` text of \`<= 155\` characters ending with a period.`,
  },
};

# Kinloom ubiquitous language

**Diataxis mode:** Reference.

This reference defines the shared vocabulary across `Tiberriver256/kinloom`, an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. Use the canonical term in user interfaces, CLI help text, documentation, and new domain code so human readers and AI agents encounter one consistent noun per concept.

Keep reader copy direct, warm, and free of internal developer jargon or dark euphemisms. Preserve existing URL routes, query parameters, YAML field names, and exported TypeScript symbols for backward compatibility.

## Reader experience

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Archive** | UI, CLI, Docs, Code | Build, Bundle (in reader copy), Instance | A family history site and its underlying YAML, media, and source collection. |
| **Person** | UI, CLI, Docs, Code | Archived relative (in generic lists), Individual (in reader copy) | An individual recorded in `data/people.yaml`. Plural: **People**. |
| **Person Profile** | UI, Docs | Dossier, `Person dossier`, Individual dossier, Person timeline (when naming the whole page) | The detail page (`/person/:slug`) for one person, containing vital dates, family links, biography, family stories, photos and documents, and life timeline. |
| **Place** | UI, CLI, Docs, Code | Community (as a blanket substitute for all place types) | A town, county, state, country, or homestead in `data/places.yaml`. Plural: **Places**. |
| **Place Profile** | UI, Docs | `Place dossier`, Place timeline (when naming the whole page) | The detail page (`/place/:slug`) for one place, showing the survey map, historical profile, residents over time, and local history. |
| **Life Timeline** | UI, Docs | Biographical timeline, Story stream (in reader copy) | The chronological stream of events on a **Person Profile**. |
| **Time** | UI, Docs | Era view | The year-by-year snapshot view (`/time`) showing where family members were in a selected year. |
| **Alive in [Year]** | UI, Docs | Living relative (when referring to a historical year such as 1860) | A person who was living during a historical year shown on `/time`. Distinct from the **Living** privacy status. |
| **Migration Map** | UI, Docs | Archival migration map, Geo map | The interactive historical map (`/map`) tracing family routes and stops across time. |
| **Kinship Finder** | UI, Docs | Kinship & Life-Overlap Finder (use short canonical heading), Relationship calculator | The relationship and life-overlap view (`/kinship`) showing the shortest family path between two people. |
| **Search** | UI, Docs | Find (in top bar), Global lookup | Global archive search modal (`/` or `Cmd+K`) covering people, places, events, and source pages. |

### Subscriptions and exports

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Personal Subscription Link** | UI, Docs | Private token, Feed token, Personal calendar feed tokens, Personal podcast feed tokens | A signed-in family member's private calendar or podcast feed address. |
| **Create New Link** | UI, Docs | Rotate Feed Link, Rotate it, Rotate your link | Action that replaces a personal subscription link so any previous link no longer works (avoid `revoked` in reader copy). |
| **Archive export / subscription availability** | UI, Docs | Static archive export, Static sites, Server-hosted archives, No server request | Plain reader language explaining whether an archive saves `.ics` files directly to a device or supports live subscriptions. |

## Family tree

### Family tree views and scopes

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Family Tree** | UI, Docs | 2D Tree, 2D Family Tree, Family lineage tree | The interactive genealogy view (`/tree`) showing ancestors, couples, and descendants. |
| **Tree** | UI, Docs | Chart View, Chart, List View, List, Loom, Direct Line, Full Tree, Orthogonal Diagram, 2D Canvas | Pan-and-zoom two-dimensional family tree chart on `/tree` (`surface: 'diagram'`). |
| **Fan** | UI, Docs | Radial chart, Pedigree fan, Sunburst chart | 210-degree ancestor fan chart on `/tree` (`surface: 'fan'`) with **Center on:**, **Rings** (3, 4, 5), and **Spouse** / **Children** chips. |
| **Options** | UI, Docs | Filters (on `/tree`), Toolbar menu | Collapsible drawer button on `/tree` holding search, branch selection, **Center on:**, **Share**, and **Wall Print** controls on narrower screens. |
| **By Generation** | UI, Docs | By Era, Era-grouped, Era view (on `/`) | Default **People** directory grouping listing living relatives first and generations newest first with A-Z sorting inside collapsible accordions. |
| **Family Branch** | UI, CLI, Docs, Code | Subtree, Wing | A configured surname or lineage grouping in `kinloom.config.yaml` (filterable on `/tree`). |

### Family tree relationships and life labels

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Focus Ancestor** | UI, Docs | Pivot Ancestor, Root node | The central anchor ancestor for a branch or archive (`lineage_group: 'pivot_ancestor'`). |
| **Extended Relative** | UI, Docs | Collateral Relative, Side branch | A relative outside the direct ancestor-descendant line (`lineage_group: 'collateral' \| 'extended'`). |
| **Marriage** | UI, Docs | Union hub, Marriage hub, Couple node (in reader copy) | A couple pairing connecting two partners and their children on the tree (`Marriage I`, `Marriage II` for remarriages). Internal layout model may use `TreeUnion`. |
| **Other Children** | UI, Docs | Sibling tray, Hanging grid, Collateral siblings, Hide N siblings | Collapsed children under a parent couple unit, expandable in place via the sibling count badge (for example, `+2 other children`). Search tag: **Other children**. |
| **Died young** | UI, Docs | Remembered early, Early-loss cohort, Infant loss (in reader badges) | Plain-English, non-dark label for children who died at age five or younger. Tooltip: `Children who died at age 5 or younger`. |
| **Living** | UI, CLI, Docs, Code | Private person, Active person | A person who is living today (`is_living: true` or within the living-cutoff window). Strictly redacted in public archives. |
| **Focus Drawer** | UI, Docs | Node popover, Preview card | The detail panel shown when a reader selects a person on `/tree`, linking directly to their **Person Profile**. |
| **Lineage Spotlight** | UI, Docs | Active selection glow | Highlighting a selected person's direct ancestors, descendants, and immediate family while dimming unrelated cards. |

## Records and evidence (GPS three-layer taxonomy)

Kinloom classifies archival material using the Genealogical Proof Standard (GPS) three-layer model. Never label a document a `primary source` or `secondary source` in reader copy, CLI help text, or documentation—classify **Sources** as **Original**, **Derivative**, or **Authored**, **Information** as **Primary**, **Secondary**, or **Indeterminate**, and **Evidence** as **Direct**, **Indirect**, or **Negative**. See [ADR 0003: EDTF date representation and GPS three-layer source taxonomy](adr/0003-edtf-level-2-date-ast-and-gps-three-layer-taxonomy.md).

### GPS source, information, and evidence layers

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Source** | UI, CLI, Docs, Code | `Primary source`, `Secondary source`, Reference record, Proof item | A cataloged historical record, census, vital register, book, or collection in `data/sources.yaml`, classified under GPS as **Original**, **Derivative**, or **Authored**. |
| **Original Source** | UI, CLI, Docs | `Primary source`, Firsthand record | A first-recorded artifact in its original form (or faithful digital image of it), such as a parish register page, original census sheet, or signed marriage certificate. |
| **Derivative Source** | UI, CLI, Docs | `Secondary source`, Copy record | A transcription, abstract, index, database extract, or translation produced from an earlier record. |
| **Authored Source** | UI, CLI, Docs | `Secondary source`, Compiled book | A synthesized work combining multiple sources into a new narrative or genealogy, such as a published county history or family memoir. |
| **Information** | UI, Docs | Source-level "primary"/"secondary" labels | Claim-by-claim informant proximity inside a **Source**: **Primary** (firsthand informant), **Secondary** (hearsay), or **Indeterminate**. |
| **Evidence** | UI, Docs | Proof item | How **Information** answers a specific research question: **Direct**, **Indirect**, or **Negative**. |
| **Citation** | UI, CLI, Docs, Code | Proof, Footnote entry (when referring to structured links) | A link attaching a **Source** to an **Event**, **Person**, **Place**, or **Narrative**, with optional page, roll, or folio detail. |

### Source inspection and discrepancy workflows

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Source Inspector** | UI, Docs | Source bibliographic inspector | The drawer displaying bibliographic metadata, formatted citation, record scan preview, and every archive usage of a **Source**. |
| **Source Reader** | UI, Docs | Sources (as a menu label), Archival Source Reader, Primary Text Reader | The drawer for reading transcribed source pages and original scans in **Text**, **Side-by-Side**, or **Original Scan** modes, opened from **Evidence & Sources** (`/evidence`), mobile **Archive menu**, and citation links. |
| **Source Page** | UI, Docs | `Primary Source Page`, Reading item | A single transcribed or scanned page inside the **Source Reader** (`readings.json`). |
| **Evidence & Sources** | UI, Docs | `Evidence, Citations & Archival Media Ledger`; Proof Ledger | The audit and catalog page (`/evidence`) with tabs for **Source Discrepancies**, **Sources & Citations**, **Needs Citation**, and **Photos & Documents**, plus a direct **Open Source Reader** trigger. |
| **Source Discrepancy** | UI, Docs | Date & Fact Conflict (prefer Discrepancy for historical records) | A preserved difference in date, place, or fact across two or more historical sources. Distinct from a wiki **Edit Conflict**. |
| **Cited** | UI, Docs, Code | Verified, Proven | Badge indicating a record or edit is backed by an original or corroborated archival source. |
| **Family memory** | UI, Docs, Code | Unverified (for oral family edits) | Badge indicating a record or edit comes from family knowledge without a documentary source citation yet. |

### Photos & Documents, narratives, and events

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Photos & Documents** | UI, Docs | Digitized Media, `Archival Media`, Media Gallery, Scans (when used inconsistently) | The unified reader label for attached portraits, family photos, headstones, record scans, document scans, videos, and oral histories (`data/media.yaml`). |
| **Record Scan** | UI, Docs | Primary Record Scan | A digitized image of an original official record such as a census sheet or vital certificate (`kind: 'record_scan'`). |
| **Document Scan** | UI, Docs | Manuscript scan | A digitized page from a book, letter, manuscript, or family document (`kind: 'document_scan'`). |
| **Oral History** | UI, Docs | Audio Oral History | An audio recording of a family interview or spoken account (`kind: 'audio_oral_history'`). |
| **Biography** | UI, CLI, Docs, Code | Bio story, Life narrative (in reader headings) | An individual life account linked to one subject person (`kind: 'biography'`, `subject_person_id`). Plural: **Biographies**. |
| **Family Story** | UI, Docs | Shared narrative, Story reel | A multi-person essay or shared family account (`kind: 'family_story' \| 'memoir'`). Plural: **Family Stories**. |
| **Narrative** | CLI, Docs, Code | Essay (as a schema term) | The collective schema and CLI term for any entry in `data/narratives.yaml`. Use **Biography** or **Family Story** in reader UI. |
| **Event** | UI, CLI, Docs, Code | Milestones & Dispatches (in search headings) | A dated or undated life milestone, residence anchor, or historical context item in `data/events.yaml`. |
| **Local History** | UI, Docs | Local weather anomalies | Place-scoped historical weather records and newspaper notices on a **Place Profile**. |

## Historical dates (EDTF)

Kinloom stores historical dates as Extended Date/Time Format (EDTF) strings rather than coercing them into JavaScript `Date` objects. Use these canonical terms when describing date precision and formatting:

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **EDTF date** | CLI, Docs, Code | ISO date (when uncertain), Fuzzy timestamp | A hyphenated archival date string (`YYYY-MM-DD`, `YYYY-MM`, `YYYY`, or qualified form) parsed by `packages/core/src/edtf.ts`. |
| **Approximate date** | UI, CLI, Docs | Rough date, Circa timestamp | An EDTF date suffixed with `~` (for example, `1884~`), rendered as `c. 1884` in archival register or `about 1884` in public register. |
| **Uncertain date** | UI, CLI, Docs | Guess date | An EDTF date suffixed with `?` (for example, `1914?`), rendered as `est. 1914` in archival register or `estimated 1914` in public register. |
| **Unspecified decade** | UI, CLI, Docs | Wildcard year | An EDTF decade string ending in `X` (for example, `192X` for the 1920s or `188X` for an undated historical ancestor's estimated birth decade). |
| **Date interval** | UI, CLI, Docs, Code | Date hyphen range | A continuous time span separated by `/` (for example, `1906-08/1910-12`), representing duration rather than a single uncertain date. |
| **Open-ended interval** | UI, CLI, Docs, Code | Unbounded date | An EDTF interval with one omitted or `..` endpoint (for example, `/1820` for before 1820 or `1865/` for after 1865). |
| **Old Style double-dating** | UI, Docs, Code | Split-year typo | Pre-1752 Julian/Gregorian dual-year notation (for example, `1731/2`), preserved verbatim by `formatArchivalEdtfDate()`. |

## Pronunciation and audio

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Pronunciation Guide** | UI, CLI, Docs | Phonetic tag, Accent badge | The reader-facing respelling, IPA, source attribution, regional variants, and audio playback control shown for deceased people and places. |
| **Respelling** | UI, CLI, Docs | Phonetic spelling (use Respelling in prose; keep `phonetic` in schema) | Reader-friendly syllable guide (for example, `MER-ser` or `LAY-den`). Stored in schema field `phonetic`. |
| **IPA** | UI, CLI, Docs, Code | Phonetic symbols | Verified International Phonetic Alphabet transcription wrapped in `/.../` or `[...]`. Never fabricated when no verified source exists. |
| **Pronunciation Lexicon** | UI, CLI, Docs, Code | Pronunciation dictionary, Phonetic map | Shared archive-level map (`kinloom.config.yaml` `pronunciations` plus live D1 overrides) of reusable given names, surnames, full names, and qualified place names. |
| **Full-Name Pronunciation** | UI, CLI, Docs, Code | Complete pronunciation | A person guide with `coverage: 'full'`, resolved from explicit `person.pronunciation`, an exact full-name or ID lexicon entry, or compositional resolution of every name part. Displays without a single-word prefix. |
| **Surname Pronunciation** | UI, CLI, Docs, Code | Inherited pronunciation, Bare surname fallback | A fallback guide with `coverage: 'surname'` when only the surname resolves in the lexicon. Displays with the `Surname:` prefix so readers know it covers the surname only. |
| **Partial Pronunciation** | UI, CLI, Docs, Code | Incomplete guide | A guide with `coverage: 'partial'` where some but not all meaningful name parts resolved. Displays with an explicit scope prefix. |
| **Pronunciation Variant** | UI, CLI, Docs, Code | Alternate reading | A regional or language-specific alternative pronunciation (for example, Netherlands Dutch vs. West Michigan English). |
| **Pronunciation Audit** | CLI, Docs | Lexicon check | The `kinloom pronounce audit` command that checks 100% deceased full-name coverage, 100% place coverage, homonymous place keys, IPA quality, and zero living-person leaks. |

## Research, archive operations, and synthetic personas

| Canonical term | Where used | Avoid (deprecated synonyms) | Description |
| --- | --- | --- | --- |
| **Research Package** | CLI, Docs | Patch folder, Agent drop | A staged per-person folder (`research/people/<person_id>/patch.json` plus `scans/`) validated by `kinloom audit` and merged by `kinloom integrate`. |
| **Revision** | UI, CLI, Docs, Code | Version snapshot | One immutable, numbered change (`r1`, `r2`, ...) in the append-only revision ledger. |
| **Revision History** | UI, Docs | Audit log (in reader UI) | The per-record or site-wide (`/changes`) timeline of **Revisions**. |
| **Revert** | UI, CLI, Docs, Code | Rollback (in reader UI) | Action that appends a new **Revision** restoring a record or batch to its prior state without deleting history. |
| **Research Batch** | UI, CLI, Docs, Code | Agent wave (use Research Batch consistently) | A grouped multi-entity submission (`batch_id`) from a research agent or CLI sync, revertible as one unit. |
| **Edit Conflict** | UI, Docs, Code | Merge failure | An optimistic concurrency collision (`HTTP 409`) when two editors save the same record simultaneously. Distinct from a historical **Source Discrepancy**. |
| **Family Notes** | UI, Docs | Talk page, Record discussion (in visible headings) | The collaborative discussion thread attached to a **Person Profile** or **Place Profile** (internal API and schema name: `talk`). |
| **Living Privacy Rule** | UI, CLI, Docs, Code | Redaction guard | Policy that strips portraits, exact birth dates, street addresses, residence spans, and pronunciations from living people and redacts them in public builds. |
| **Archive Sync** | CLI, Docs | Push, Publish | The `kinloom sync` operation that diffs and pushes local YAML and R2 media to a live Kinloom deployment. |
| **Access Token** | UI, CLI, Docs, Code | Access key, Agent token, Scoped AI Agent & Backup Token | A scoped credential issued in Site Administration for automated archive backups or auditable research assistant updates (internal API and anchor name: `agent-tokens`). Plural: **Access Tokens**. |

### Synthetic personas for docs and test fixtures

Never commit real relatives' names, birth dates, photographs, or live email addresses into documentation, screenshots, or test fixtures. Use culturally diverse synthetic personas—such as `Sidney Jones`, `Zhang Wei`, and `Alex Garcia`—paired with RFC-reserved domains (`alex@example.com`, `archive.example.com`).

## Related topics

- [Kinloom architecture](developers/architecture.md)
- [ADR 0003: EDTF date representation and GPS three-layer source taxonomy](adr/0003-edtf-level-2-date-ast-and-gps-three-layer-taxonomy.md)
- [ADR 0002: Living-person privacy boundary at build and runtime](adr/0002-living-person-privacy-boundary-at-build-and-runtime.md)
- [Access control and privacy guide](admin/access-and-privacy.md)

## Troubleshooting

- **"Email '...' uses disallowed domain '...'" (`non-synthetic-email-domain`):** Replace real or non-reserved email addresses in documentation with synthetic `@example.com` or `@archive.example` addresses such as `alex@example.com`.
- **Legacy schema key `has_primary_source` vs. GPS prose:** Keep `has_primary_source` in YAML files and TypeScript schemas for backward compatibility, and write **Original Source**, **Derivative Source**, or **Authored Source** in all user-facing copy and documentation.

# ADR 0003: EDTF date representation and GPS three-layer source taxonomy

## Status

Accepted

## Date

2026-11-30

## Context

Historical genealogical records rarely provide exact, unambiguous ISO-8601 timestamps. Parish registers, census schedules, and family letters routinely contain month-only dates (`April 1885`), approximate years (`circa 1884`), uncertain estimates (`possibly 1914`), unspecified decades (`1920s`), open-ended spans (`before 1820`, `after 1865`), and Old Style Julian/Gregorian double-dated years (`1731/2`). Coercing these values into JavaScript `Date` objects fabricates false day precision, breaks pre-1970 or imprecise ranges, and loses uncertainty qualifiers.

Separately, informal genealogy tools often conflate physical records with the reliability of the claims inside them by calling documents "primary sources" or "secondary sources". Under the Genealogical Proof Standard (GPS), a single original document (such as a death certificate) can contain both primary information (the informant's firsthand knowledge of the death date) and secondary information (the informant's hearsay report of the deceased's parents). Collapsing those distinctions misleads researchers and complicates conflicting-evidence analysis.

## Decision

Kinloom adopts Extended Date/Time Format (EDTF) strings with structured interval parsing in `@kinloom/core`, and standardizes all user-facing evidence terminology on the GPS three-layer taxonomy:

1. **Structured EDTF parsing without `Date` coercion.** All raw entity date fields (`birth_edtf`, `death_edtf`, `edtf_date`, `date_edtf`) store canonical EDTF strings rather than JavaScript `Date` instances. `packages/core/src/edtf.ts` parses EDTF strings into structured metadata:
   - `parseEdtfInterval()` returns `ParsedEdtfInterval` (`raw`, `year`, `month`, `day`, `precision: 'day' | 'month' | 'year' | 'decade'`, `approximate`, `startMs`, and `endMs`), supporting qualifiers (`~`, `?`, `%`), unspecified decade digits (`192X`), and open or closed intervals (`/` and `..`).
   - `edtfToBounds()`, `edtfSortKey()`, `formatEdtfDisplay()`, and `getCompiledEdtfMeta()` compute bounded epoch-day intervals (`time_min`, `time_max`) and deterministic sort keys with bounded internal caches (`MAX_EDTF_CACHE_SIZE = 16384`).
   - `parseGedcomDateToEdtf()` converts GEDCOM `ABT`, `BEF`, `AFT`, `BET...AND`, `FROM...TO`, and Old Style split-year dates into EDTF strings during import.
   - `formatArchivalEdtfDate()` in `packages/ui/src/lib/edtfArchivalFormat.ts` renders dates in either `'archival'` (`c.`, `est.`, `Bef.`, `Aft.`) or `'public'` (`about`, `estimated`, `before`, `after`) register while preserving Old Style double-dating (`1731/2`) and period-free era labels (`BCE`, `CE`, `AD 50`).
2. **GPS three-layer taxonomy across UI, CLI, and documentation.** Kinloom models historical evidence across three independent layers defined in [Kinloom ubiquitous language](../ubiquitous-language.md):
   - **Source** (the physical or digital artifact): **Original**, **Derivative**, or **Authored**.
   - **Information** (the informant's proximity to an event): **Primary**, **Secondary**, or **Indeterminate**.
   - **Evidence** (how the information answers a research question): **Direct**, **Indirect**, or **Negative**.
3. **Preserved source discrepancies.** `RawEventSchema` (`packages/core/src/schemas/entities.ts`) carries `alternate_dates`, `alternate_places`, and `fact_conflicts` arrays so conflicting historical records are stored side by side as **Source Discrepancies** rather than overwritten. Existing schema fields such as `has_primary_source` remain intact for backward compatibility with existing YAML archives while reader copy and documentation use GPS terminology exclusively.

## Consequences

### Positive consequences

- Timeline sorting, migration-map co-presence windows (`intervalsOverlap()`), and living-cutoff calculations operate deterministically on bounded epoch-day ranges without discarding historical uncertainty.
- Researchers can distinguish an **Original** record from a **Derivative** transcript or **Authored** family history without conflating document format with informant accuracy.
- Conflicting dates or places across census years remain auditable on the **Evidence & Sources** page (`/evidence`).

### Negative consequences and trade-offs

- Plugin authors and UI components must consume `parseEdtfInterval()`, `edtfToBounds()`, or `formatArchivalEdtfDate()` instead of calling `new Date(dateStr)`.
- Retaining legacy YAML field names like `has_primary_source` for backward compatibility requires clear mapping in contributor docs so developers do not copy legacy field names into user-facing prose.

## Related topics

- [Kinloom ubiquitous language](../ubiquitous-language.md)
- [Kinloom architecture](../developers/architecture.md)
- [ADR 0002: Living-person privacy boundary at build and runtime](0002-living-person-privacy-boundary-at-build-and-runtime.md)

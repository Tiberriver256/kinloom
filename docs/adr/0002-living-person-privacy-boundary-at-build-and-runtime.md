# ADR 0002: Living-person privacy boundary at build and runtime

## Status

Accepted

## Date

2026-11-30

## Context

Genealogical archives mix historical records of long-deceased ancestors with sensitive personal data about living relatives—including full names, exact birth dates, portraits, home addresses, and family stories. Relying on client-side CSS hiding or ad-hoc UI checks to protect living people fails whenever data leaves the browser through static archive bundles, API responses, GEDCOM exports, or third-party plugins.

In addition, living-status heuristics that call ambient `new Date()` produce non-deterministic builds across years and time zones, making reproducible archive builds and regression tests unreliable.

## Decision

Kinloom enforces the living-person privacy boundary across four deterministic layers—build/compile time, server write/media time, server API read time, and plugin/UI runtime—anchored in `packages/core/src/privacy.ts` (`policy.ts`, `redaction.ts`, and `livingNameMatcher.ts`):

1. **Deterministic clock evaluation.** Every living-status check (`isPersonLivingPublic()` and `resolveEffectiveLiving()`) requires an explicit `referenceYear` (or `privacy.referenceYear`) and throws a `RangeError` if a birth-year cutoff is evaluated without one. A person is classified as living when `is_living` is `true`, or when no death or burial date exists and their birth year (or earliest event year) is strictly greater than `referenceYear - livingCutoffYears` (where `DEFAULT_LIVING_CUTOFF_YEARS` is `101`). When both birth and death dates are absent and no earliest event year is available, `isPersonLivingPublic()` conservatively classifies the person as living. The CI rule `no-ambient-date-in-privacy` in `scripts/check-architecture.mjs` rejects any `new Date()` call inside `packages/core/src/privacy.ts` or `packages/core/src/privacy/**`.
2. **Write-time sanitization and media blocking.** `WikiWriteService` runs `sanitizePersonForWrite()` and `sanitizeEventForWrite()` before persisting mutations. When `mode` is `'public'` or `privacy.stripLivingPortraits` is `true` (default), `MediaService` validates uploads against `assertMediaAllowedForPrivacy()` before writing bytes to `MediaStore`, rejecting portraits or photos linked to living people with HTTP `422` (`PrivacyViolationError` with code `LIVING_MEDIA_FORBIDDEN`). Setting `privacy.stripLivingPortraits: false` on a `private` archive permits living-linked media uploads in `MediaService` and `NON_KINSHIP_SANITIZERS.media` (the browser `MediaUploaderModal` still blocks living targets unconditionally), while public builds and PDF/EPUB book exports always strip living-linked media.
3. **Mode-aware compile-time redaction.** During bundle compilation, incremental patching, and living-status reconciliation, `applyPrivacyFilter()`, `filterNarrativesForPrivacy()`, and `compileLivingNameMatcher()` enforce strict rules by build mode:
   - In `public` mode, living people are replaced with `full_name: 'Living'`, `given_name: 'Living'`, empty `surname`, `alt_names`, `birth_edtf`, and `death_edtf`, `portrait_url: null`, `thumb_url: null`, and removed `pronunciation`. Living-only events, living-only narratives, and all residence spans for living people are omitted completely; shared events and mixed narratives strip living links, scrub living-name mentions (for example, `Sidney Jones` or `Zhang Wei`) to `Living`, and remove locations.
   - In `private` mode, `privacy.privateModeShowsBirthDate` (default `false`) controls whether full `birth_edtf` values are preserved; when `false`, `privacy.privateModeShowsBirthYear` (default `true`) reduces exact birth dates to year-only strings. Likewise, `privacy.stripLivingPortraits` (default `true`) strips living portraits and pronunciations unless set to `false` on a private family archive.
   - For exports, public GEDCOM 7 exports omit redacted `full_name: 'Living'` placeholders by default, whereas private GEDCOM exports mark living records `1 RESN CONFIDENTIAL` when `privacy.markGedcomLivingConfidential` is `true` (default) and scrub living names in shared narratives. Permanent PDF/EPUB book exports pass through `runBookPrivacyGate()`, which omits living people completely in `edition: 'public'` and—even in explicit opt-in `edition: 'private'` (`includeLiving: true`)—reduces living records to minimal Tier 2 fields (no exact birth dates or living events) and unconditionally strips living portraits and living-linked media.
4. **Server read-path redaction (`BundleReadService`).** `BundleReadService` (`packages/server/src/services/bundleReadService.ts`) enforces public redaction across `getEntity`, `listRevisions`, `getRevisionSnapshot`, and batch metadata reads—scrubbing living names from entity payloads, revision summaries, and batch metadata in `public` mode, and returning fail-closed `404 NOT_FOUND` responses for living-only narratives in `public` mode and for living-linked media when portrait stripping is enabled.
5. **Deceased-only plugin boundaries.** `useKinloomPluginContext()` exposes `getDeceasedPersonById()` and `searchDeceasedPeople()`, filtering out every record where `person.is_living` is `true` or `person.full_name === 'Living'`. The `personRelated` UI extension slot renders strictly on deceased Person Profiles.

## Consequences

### Positive consequences

- Public bundles, GEDCOM 7 exports, and unauthenticated API responses never contain living relatives' names, exact birth dates, portraits, or residence spans, even if a UI component has a rendering defect.
- Requiring an explicit `referenceYear` makes archive builds, snapshot diffs, and `npm run check:leaks` (`scripts/check-public-leaks.mjs`) fully reproducible.
- Rejecting living-person media before bytes reach `MediaStore` prevents orphaned private photographs from accumulating in Cloudflare R2.

### Negative consequences and trade-offs

- Undated historical ancestors with no birth date, death date, or dated events are conservatively treated as living in public builds until a researcher records an estimated EDTF birth decade (such as `188X`) or death record.
- Every caller invoking `resolveEffectiveLiving()` or `applyPrivacyFilter()` must thread `referenceYear` explicitly through options or `Clock`.

## Related topics

- [Kinloom architecture](../developers/architecture.md)
- [ADR 0003: EDTF date representation and GPS three-layer source taxonomy](0003-edtf-level-2-date-ast-and-gps-three-layer-taxonomy.md)
- [Access control and privacy guide](../admin/access-and-privacy.md)

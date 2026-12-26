# `@kinloom/core` SDK reference

This reference is for TypeScript developers and plugin authors calling `@kinloom/core` APIs directly in `Tiberriver256/kinloom`, an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. If you want to configure an archive instance, see [Configuration Reference](../admin/configuration.md), or if you want an end-to-end plugin tutorial, see [Kinloom plugin authoring guide](plugin-authoring.md).

## Core invariants for `@kinloom/core` consumers

Every caller of `@kinloom/core` must preserve three domain invariants across web views, CLI tools, and plugins:

- **Living-person privacy boundary**: Raw YAML records and repository rows contain unredacted living-person fields. Always pass data through the `applyPrivacyFilter()` function or the `compileArchive()` function before serving `'public'` responses or generating exports.
- **Archival EDTF precision**: Store and compare historical dates using `@kinloom/core` Extended Date/Time Format (EDTF) helpers rather than `new Date()`, which drops uncertainty qualifiers (`~`, `?`, `%`) and rejects reduced-precision strings such as `198X` or open intervals such as `1964/..`.
- **Genealogical Proof Standard (GPS) three-layer taxonomy**: Classify every cataloged source record as an **Original**, **Derivative**, or **Authored** source—separate from claim-level information (Primary, Secondary, or Indeterminate) and evidence (Direct, Indirect, or Negative).

## Package entrypoints and module map

`@kinloom/core` exposes eight ESM package entrypoints in `packages/core/package.json` with bundled TypeScript declarations. Each entrypoint maps directly to a domain or consumer boundary:

| Entrypoint or module | Primary exports | Description |
| --- | --- | --- |
| `@kinloom/core` | `compileArchive`, `applyPrivacyFilter`, `parseEdtfInterval`, `buildFilteredGedcom7`, `parsePeopleYaml`, `searchArchive`, `findKinshipPath` | Root barrel re-exporting compiler, privacy, EDTF, GEDCOM, YAML, domain algorithms, contracts, and schemas. |
| `@kinloom/core/changesets` | `CHANGE_KINDS`, `CHANGE_KIND_LABELS`, `CHANGE_KIND_DIGEST_SECTIONS`, `CHANGE_KIND_ALIASES`, `DEFAULT_INCLUDE_IN_DIGEST` | Zero-Zod 5-kind archival change taxonomy and Conventional-Commit prefix parser for lightweight UI reader bundles. |
| `@kinloom/core/gedcom-export` | `buildFilteredGedcom7`, `buildGedcomExportFilename`, `escapeGedcomValue`, `formatEdtfToGedcomDate`, `selectGedcomExportNarratives` | Standalone UTF-8 GEDCOM 7.0 exporter and narrative privacy selector without pulling unrelated core modules. |
| `@kinloom/core/machines` | Auth guards, editor guards, upload guards, and entity lifecycle state tables | Zero-dependency state machine guards shared across server and UI surfaces. |
| `@kinloom/core/open-finance` | `OPEN_FINANCE_PLUGIN_ID`, `DONATION_PLATFORM_REGISTRY`, `OPEN_FINANCE_COST_CATEGORIES`, `OPEN_FINANCE_CURRENCIES` | Domain constants, allowlisted donation platform registry, and cost-breakdown types for the opt-in Open Finance plugin. |
| `@kinloom/core/plugin-sdk` | `KinloomServerPlugin`, `KinloomServerPluginContext`, `PluginSettingsSchema`, `PluginSqlMigration`, `applyPrivacyFilter`, `namespaceAgentToolName` | Narrow, stable public Plugin SDK barrel for extracted `@kinloom/plugin-*` packages covering plugin contracts, privacy guards, MCP/WebMCP contracts, settings helpers, and SSRF IP policy helpers. |
| `@kinloom/core/schemas` | `RawPersonSchema`, `PersonSchema`, `RawEventSchema`, `ArchiveEventSchema`, `SourceRecordSchema`, `ArchiveBundleSchema`, `KinloomSiteConfigSchema` | Zod validation schemas, inferred TypeScript domain types, pronunciation helpers, and plugin settings schemas. |
| `@kinloom/core/schemas/bundle-lazy` | `ArchiveBundleSchema`, `MediaChecklistItemSchema`, `ReadingsBundleSchema` | Minimal Zod bundle schema slice for lazy-loaded reader validation without importing full entity write schemas. |

## Domain schemas and archive bundle types

Import Zod schemas and inferred TypeScript types from `@kinloom/core` or `@kinloom/core/schemas` to validate raw YAML inputs, compiled bundles, and `kinloom.config.yaml` files.

> **Warning:** Records validated by `RawPersonSchema`, `RawEventSchema`, and `NarrativeSchema` are raw and unredacted. Never serialize raw schema outputs to unauthenticated `'public'` callers without running the living-person privacy filter first.

| Schema | Inferred type | Description |
| --- | --- | --- |
| `RawPersonSchema` | `RawPerson` | Uncompiled person record from `data/people.yaml` containing `birth_edtf`, `death_edtf`, `is_living`, and optional `extensions`. |
| `PersonSchema` | `Person` | Compiled person record inside an `ArchiveBundle` adding `birth_year`, `death_year`, `event_count`, and `primary_place_id`. |
| `RawEventSchema` | `RawEvent` | Uncompiled event record with `scope`, `event_kind`, `edtf_date`, `participants`, `sources`, and conflict arrays. |
| `ArchiveEventSchema` | `ArchiveEvent` | Compiled event record adding `display_date`, `year`, `time_min`, `time_max`, and `place_ancestors`. |
| `SourceRecordSchema` | `SourceRecord` | Cataloged Original, Derivative, or Authored source record from `data/sources.yaml`. |
| `MediaItemSchema` | `MediaItem` | Media record from `data/media.yaml` linking portraits or scans to people, events, and sources, with optional `transcription`, `translation`, and `callouts`. |
| `MediaCalloutSchema` | `MediaCallout` | Highlighted scan region with optional `id`, required `label`, optional `note`, and normalized `bbox`. |
| `MediaCalloutBboxSchema` | `MediaCalloutBbox` | Normalized `[x, y, width, height]` bounding-box tuple within `[0, 1]` bounds (`width > 0`, `height > 0`, `x + width <= 1`, `y + height <= 1`). |
| `ArchiveBundleSchema` | `ArchiveBundle` | Full compiled bundle containing `meta.build_mode`, `people`, `events`, `residence_spans`, `places`, `kinship`, `sources`, and `media`. |
| `KinloomSiteConfigSchema` | `KinloomSiteConfig` | Archive configuration schema parsed by the `parseKinloomConfig()` function with privacy and map defaults. |

### Validating site configuration with Zod schemas

Use the `parseKinloomConfig()` function to validate configuration objects and apply default `privacy` and `mapDefaults` values:

```ts kinloom-check
import {
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
  },
  privacy: {
    livingCutoffYears: 101,
    referenceYear: 2026,
  },
});

console.log(siteConfig.privacy.stripLivingPortraits);
```

### Authoring `data/media.yaml` handwriting transcripts and callouts

Add optional `transcription`, `translation`, and `callouts` fields to any `MediaItem` in `data/media.yaml` to enable the **Read the Handwriting** panel in the full-screen viewer. Each callout `bbox` uses normalized `[x, y, width, height]` coordinates within `[0, 1]` bounds (`width > 0`, `height > 0`, `x + width <= 1`, `y + height <= 1`):

```yaml
- id: med_scan_alder_letter_1884
  kind: document_scan
  source_id: src_alder_letter_1884
  person_ids:
    - p_sidney
  file: /media/alder-letter-1884.jpg
  caption: Handwritten letter from Sidney Jones, 1884
  date_edtf: "1884~"
  transcription: |
    Alder Creek, 14. April 1884: Wir sind wohlbehalten angekommen.
  translation: |
    Alder Creek, April 14, 1884: We arrived safely.
  callouts:
    - id: letter-1884-heading
      label: Zoom to date and greeting
      note: Records the April 14, 1884 arrival at Alder Creek.
      bbox: [0.06, 0.04, 0.88, 0.14]
```

> **Warning:** Reading fields are subject to the living-person privacy boundary. `kinloom verify` (`packages/cli/src/commands/ops/verify/checks.ts`) scans `transcription`, `translation`, and `callouts` (`label` and `note`) for living-person names alongside `caption` and `provenance`, and the MCP catalog (`packages/server/src/plugins/mcpServer/mcpCatalog.ts`) scrubs living-person names from `transcription`, `translation`, and `callouts` in catalog responses.

## Extended Date/Time Format (EDTF) parser and formatter

The EDTF module (`packages/core/src/edtf.ts`) parses, bounds, sorts, and formats historical dates without `Date` coercion. Hyphenated ISO-style forms (`YYYY-MM-DD`, `YYYY-MM`, `YYYY`, `198X`) are required; unhyphenated strings such as `20050924` return `null` from the `parseEdtfInterval()` function.

| Function | Signature summary | Description |
| --- | --- | --- |
| `parseEdtfInterval` | `(raw: unknown) => ParsedEdtfInterval \| null` | Parses day, month, year, decade (`198X`), open intervals (`1964/..`), and `~`, `?`, `%` qualifiers into UTC millisecond bounds. |
| `edtfYear` | `(edtf: string \| number \| null \| undefined) => number \| null` | Extracts a four-digit calendar year (`1400`–`2099`) or returns `null` when undated. |
| `edtfToBounds` | `(edtf: string \| number \| null \| undefined) => [number, number] \| null` | Converts an EDTF string or interval into inclusive `[timeMin, timeMax]` epoch-day bounds. |
| `edtfYearBounds` | `(edtf: string \| number \| null \| undefined) => [number, number] \| null` | Returns inclusive `[earliestYear, latestYear]` calendar years for an EDTF string. |
| `edtfSortKey` | `(edtf: string \| number \| null \| undefined) => number` | Returns the earliest epoch day, or `Number.MAX_SAFE_INTEGER` when undated. |
| `formatEdtfDisplay` | `(edtf: string \| number \| null \| undefined) => string` | Formats EDTF strings into compact reader badges (`c. 1884`, `est. 1984`, `Bef. 1910`, `Undated`). |
| `getCompiledEdtfMeta` | `(edtf: string \| number \| null \| undefined) => CompiledEdtfMeta` | Computes and caches `timeMin`, `timeMax`, `displayDate`, and `year` in one lookup. |
| `parseGedcomDateToEdtf` | `(raw: string) => string` | Converts GEDCOM date strings (`ABT`, `BEF`, `AFT`, `BET...AND`, Old Style split years) to EDTF. |
| `haversineMiles` | `(lat1, lng1, lat2, lng2) => number` | Computes great-circle distance in statute miles between two WGS84 coordinates. |
| `intervalsOverlap` | `(aMin, aMax, bMin, bMax, padDays?) => boolean` | Checks whether two nullable epoch-day intervals intersect within `padDays`. |

### Consuming EDTF intervals without `new Date()` coercion

Parse reduced-precision dates, qualifiers, decades, and open intervals through `parseEdtfInterval()` and `formatEdtfDisplay()`:

```ts kinloom-check
import {
  edtfSortKey,
  formatEdtfDisplay,
  parseEdtfInterval,
  parseGedcomDateToEdtf,
} from '@kinloom/core';

const samples = [
  '1985-04',
  '1884~',
  '1984?',
  '1789%',
  '198X',
  '1964/..',
] as const;

const parsed = samples.map((raw) => ({
  raw,
  interval: parseEdtfInterval(raw),
  badge: formatEdtfDisplay(raw),
  sortKey: edtfSortKey(raw),
}));

const fromGedcom = parseGedcomDateToEdtf('BET 1906 AND 1910');
console.log(parsed.length, fromGedcom);
```

## Living-person privacy filter and write sanitization

The privacy module (`packages/core/src/privacy.ts`) enforces deterministic redaction rules for both `'public'` and `'private'` archive builds.

> **Warning:** Every API in this section expects an explicit `referenceYear` (directly or via `privacy.referenceYear`) whenever a birth-year cutoff is evaluated. Undated records without death evidence are conservatively treated as living in `isPersonLivingPublic()`. Never expose raw records to `'public'` endpoints or attach media to living people.

| Export | Kind | Description |
| --- | --- | --- |
| `DEFAULT_LIVING_CUTOFF_YEARS` | Constant (`101`) | Default cutoff threshold: birth years strictly greater than `referenceYear - 101` without death records are treated as living. |
| `isPersonLivingPublic` | Function | Pure heuristic evaluating `explicitLiving`, `hasDeathOrBurial`, `birthYear`, `earliestEventYear`, and `referenceYear`. |
| `resolveEffectiveLiving` | Function | Resolves living status from `is_living`, `death_edtf`, and `birth_edtf`; throws `RangeError` if `referenceYear` is omitted when needed. |
| `applyPrivacyFilter` | Function | Redacts `people`, `events`, and `residenceSpans` for `'public'` or `'private'` mode and returns `reviewFlags`. |
| `redactSinglePerson` | Function | Redacts one `RawPerson` or `Person` record (`'Living'` name and cleared dates in `'public'` mode; year-only birth in `'private'` mode). |
| `redactSingleEvent` | Function | Drops all-living events in `'public'` mode and scrubs living names, locations, summaries, and photos on mixed events. |
| `filterMediaForPrivacy` | Function | Excludes any `MediaItem` linked to a living person directly or through a referenced event. |
| `filterNarrativesForPrivacy` | Function | Strips living `subject_person_id` and `person_ids` and scrubs living names from narratives in `'public'` mode. |
| `sanitizePersonForWrite` | Function | Applies `'private'`-mode living-person rules before writing a person record to storage. |
| `sanitizeEventForWrite` | Function | Clears location, photo, exact month/day, and summary on events with living participants before persistence. |
| `validateMediaForPrivacy` | Function | Returns `{ ok: true }` or `{ ok: false, code: 'LIVING_MEDIA_FORBIDDEN', blockedPersonIds }`. |
| `collectLivingEventMediaUrls` | Function | Extracts normalized `photo_url`, `source_url`, and `sources[].scan_url` paths from raw `event` payloads involving living participants (failing closed on malformed event payloads). |
| `assertMediaAllowedForPrivacy` | Function | Throws `PrivacyViolationError` when a media record references any living person. |

### Filtering person records and validating media uploads

Run `applyPrivacyFilter()` with an explicit `referenceYear` and guard media writes with `validateMediaForPrivacy()`:

```ts kinloom-check
import {
  applyPrivacyFilter,
  RawPersonSchema,
  validateMediaForPrivacy,
} from '@kinloom/core';

const people = [
  RawPersonSchema.parse({
    id: 'p_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    is_living: false,
    birth_edtf: '1884~',
    death_edtf: '1952-03-15',
  }),
  RawPersonSchema.parse({
    id: 'p_alex',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    is_living: true,
    birth_edtf: '1992-07-04',
  }),
];

const filtered = applyPrivacyFilter(people, [], [], 'public', {
  referenceYear: 2026,
});

const livingIds = new Set(
  filtered.people.filter((p) => p.is_living).map((p) => p.id)
);
const mediaCheck = validateMediaForPrivacy(
  { id: 'm_photo_1', person_id: 'p_alex' },
  livingIds
);

console.log(filtered.people[1]?.full_name, mediaCheck.ok);
```

## Archive compiler, validator, and incremental patcher

Use the compiler pipeline (`packages/core/src/compileArchive.ts`, `packages/core/src/validateArchive.ts`, and `packages/core/src/patchArchive.ts`) to turn raw YAML collections into immutable `ArchiveBundle` snapshots or apply incremental revision patches.

> **Warning:** The `compileArchive()` function runs `applyPrivacyFilter()` before deriving residence spans so redacted living-person events never leak into compiled spans or media. When calling `patchCompiledBundle()`, pass the exact target `mode` (`'public'` or `'private'`) matching the cached bundle.

| Function | Signature summary | Description |
| --- | --- | --- |
| `validateArchive` | `(input: ValidateArchiveInput) => ArchiveValidationResult` | Checks referential integrity across people, places, events, sources, kinship edges, media, narratives, and inline citations. |
| `compileArchive` | `(input: CompileArchiveInput) => CompileArchiveResult` | Clones inputs once, cleans citations, runs privacy redaction, derives residence spans, attaches media, and returns `bundle` and `reviewFlags`. |
| `compileArchiveDual` | `(baseInput: Omit<CompileArchiveInput, 'mode'>) => { privateResult; publicResult }` | Compiles both `'private'` and `'public'` bundles in one pass while sharing deceased-only precomputation. |
| `patchCompiledBundle` | `(previousBundle, mutations, siteConfig, mode, options?) => ArchiveBundle` | Applies entity mutations in O(affected people) without mutating `previousBundle`. |

### Validating and compiling a dual-mode archive bundle

Validate raw collections first, then call `compileArchiveDual()` to produce synchronized `'private'` and `'public'` bundles:

```ts kinloom-check
import {
  compileArchiveDual,
  parseKinloomConfig,
  RawPersonSchema,
  validateArchive,
} from '@kinloom/core';

const siteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
  },
  privacy: { referenceYear: 2026 },
});

const people = [
  RawPersonSchema.parse({
    id: 'p_zhang',
    slug: 'zhang-wei',
    full_name: 'Zhang Wei',
    given_name: 'Zhang',
    surname: 'Wei',
    birth_edtf: '1890',
    death_edtf: '1961',
  }),
];

const validation = validateArchive({ people, events: [], places: [] });
if (!validation.ok) {
  throw new Error(validation.errors.join('\n'));
}

const { privateResult, publicResult } = compileArchiveDual({
  siteConfig,
  referenceYear: 2026,
  people,
  events: [],
  places: [],
  kinship: [],
  sources: [],
});

console.log(
  privateResult.bundle.meta.build_mode,
  publicResult.bundle.meta.counts.people
);
```

## GEDCOM 5.5.1 parser and GEDCOM 7.0 exporter

The GEDCOM engine (`packages/core/src/gedcom/`) parses UTF-8 GEDCOM 5.5.1 and 7.0 text streams, extracts lineage slices, and exports standards-compliant UTF-8 GEDCOM 7.0 files.

> **Warning:** `buildFilteredGedcom7()` omits redacted `'Living'` placeholders by default (`includeRedactedLiving: false`) and emits `1 RESN CONFIDENTIAL` for living individuals when `siteConfig.privacy.markGedcomLivingConfidential` is `true` (the default). Always pass a privacy-filtered `ArchiveBundle` for `'public'` exports.

GEDCOM 7.0 streams require UTF-8 (an initial `U+FEFF` BOM is stripped automatically by `parseGedcomText()`). When importing legacy GEDCOM 5.5.1 files encoded in ANSEL or CP1252, transcode the byte stream to UTF-8 before calling `parseGedcomText()`.

| Function | Signature summary | Description |
| --- | --- | --- |
| `parseGedcomText` | `(text: string) => GedcomParseResult` | Parses UTF-8 GEDCOM text into `indis`, `fams`, `sours`, `repos`, `objes`, and `eventPages` maps while redacting SSNs in `PAGE` values. |
| `parseGedcomNameValue` | `(rawVal: string) => GedcomNameEntry` | Splits GEDCOM `NAME` values such as `Sidney /Jones/` into `fullName`, `givenName`, and `surname`. |
| `unescapeGedcomValue` | `(value: string) => string` | Converts escaped `@@` sequences back to literal `@` characters. |
| `sliceGedcom` | `(gedcomText: string, options: SliceGedcomOptions) => SliceGedcomResult` | Extracts a lineage slice around a root individual and emits raw Kinloom entity collections. |
| `buildFilteredGedcom7` | `(options: GedcomExportOptions) => string` | Exports a UTF-8 GEDCOM 7.0 document (`0 HEAD` through `0 TRLR`) with `HEAD.SOUR` and `RESN CONFIDENTIAL`. |
| `buildGedcomExportFilename` | `(params: GedcomFilenameParams) => string` | Generates a deterministic `.ged` export filename from archive slug and filter metadata. |
| `redactSensitiveCitationDetail` | `(raw: string) => string` | Strips Social Security Number patterns from GEDCOM citation `PAGE` strings. |

### Parsing GEDCOM input and exporting GEDCOM 7.0

Parse a UTF-8 GEDCOM snippet and export compiled people with `buildFilteredGedcom7()`:

```ts kinloom-check
import {
  buildFilteredGedcom7,
  compileArchive,
  parseGedcomText,
  parseKinloomConfig,
  RawPersonSchema,
} from '@kinloom/core';

const gedcomSample = [
  '0 HEAD',
  '1 GEDC',
  '2 VERS 7.0',
  '0 @I1@ INDI',
  '1 NAME Sidney /Jones/',
  '1 BIRT',
  '2 DATE ABT 1884',
  '0 TRLR',
].join('\n');

const parsed = parseGedcomText(gedcomSample);
const indi = parsed.indis.get('@I1@');

const siteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
  },
  privacy: { referenceYear: 2026 },
});

const { bundle } = compileArchive({
  siteConfig,
  mode: 'public',
  referenceYear: 2026,
  people: [
    RawPersonSchema.parse({
      id: 'p_sidney',
      slug: 'sidney-jones',
      full_name: indi?.fullName ?? 'Sidney Jones',
      given_name: indi?.givenName ?? 'Sidney',
      surname: indi?.surname ?? 'Jones',
      birth_edtf: '1884~',
      death_edtf: '1952',
    }),
  ],
  events: [],
  places: [],
  kinship: [],
  sources: [],
});

const ged7 = buildFilteredGedcom7({
  people: bundle.people,
  bundle,
  placesById: new Map(),
  sourcesById: new Map(),
  siteConfig,
});

console.log(ged7.startsWith('0 HEAD'));
```

## Deterministic YAML codecs and revision diffs

The YAML module (`packages/core/src/yaml.ts`) reads and writes Kinloom's local-first `data/*.yaml` files with canonical key ordering so Git diffs stay stable. The revision engine (`packages/core/src/revisions.ts`) computes deterministic field-level diffs across entity snapshots.

> **Warning:** `parsePeopleYaml()`, `parseEventsYaml()`, and `parseNarrativesYaml()` return raw, unredacted entities from disk. Pass their output through `compileArchive()` or `applyPrivacyFilter()` before serving public views.

| Function | Signature summary | Description |
| --- | --- | --- |
| `parseYaml` | `(text: string) => unknown` | Parses YAML text into plain values, returning `null` for blank input. |
| `parseYamlWithSchema` | `<T>(text: string, schema: T) => z.infer<T>` | Parses YAML text and validates it against a Zod schema. |
| `stringifyYaml` | `(value: unknown, options?) => string` | Emits canonical YAML with optional `preferredKeyOrder` and `lineWidth`. |
| `parsePeopleYaml` | `(text: string) => RawPerson[]` | Parses `data/people.yaml` into validated `RawPerson` records. |
| `serializePeopleYaml` | `(people: readonly RawPerson[], options?) => string` | Serializes `RawPerson` records in canonical key order (`sortById: true` sorts by `id`). |
| `parseKinloomConfigYaml` | `(text: string) => KinloomSiteConfig` | Parses and validates `kinloom.config.yaml` into a `KinloomSiteConfig`. |
| `serializeKinloomConfigYaml` | `(config: KinloomSiteConfig) => string` | Serializes `KinloomSiteConfig` using canonical top-level key ordering. |
| `computeEntityDiff` | `(before: EntityPayload \| null, after: EntityPayload \| null) => EntityDiffSummary` | Produces sorted field-level `added`, `removed`, and `changed` entries for revision history. |

## Search, kinship, citations, and epistemic tiers

Domain algorithms (`packages/core/src/domain/` and `packages/core/src/citations.ts`) are UI-agnostic and memoized per `ArchiveBundle` reference via `WeakMap` caches.

> **Warning:** `searchArchive()` and `findKinshipPath()` read directly from the `ArchiveBundle` you pass in. Always pass a `'public'`-mode bundle when serving unauthenticated callers so living-person names, dates, and locations never appear in search results or kinship paths.

| Function | Signature summary | Description |
| --- | --- | --- |
| `searchArchive` | `(params: { query; bundle; placesById; readings?; limitPerKind? }) => ArchiveSearchResult[]` | Ranks matching people, places, events, and transcribed source pages against a query string. |
| `findKinshipPath` | `(params: { fromId; toId; bundle; placesById; referenceYear? }) => KinshipPathResult` | Computes the shortest kinship path, relationship label, life overlap years, and shared places between two people. |
| `parseInlineCitationToken` | `(rawToken: string) => ParsedInlineCitationToken \| null` | Parses Markdown footnote tokens such as `[^src_1880]` or `[^src_1880\|med_1]`. |
| `extractNarrativeCitations` | `(markdown: string, options?) => ExtractedNarrativeCitations` | Assigns stable 1-based footnote numbers in reading order while skipping fenced and inline code. |
| `resolveEpistemicTier` | `(input: EpistemicTierInput) => ResolvedEpistemicTier` | Maps source citations and preserved discrepancies onto the three-tier reader vocabulary (`cited`, `inferred`, or `open_question`). |

## Server plugin contracts and state machine guards

Shared hexagonal port interfaces and server plugin types live in `packages/core/src/contracts.ts`, while zero-dependency UI and upload guards live in `@kinloom/core/machines`.

> **Warning:** Inside `KinloomServerPluginRoute.handle(ctx)`, records fetched from `ctx.ports.repository` are raw storage rows. Inspect `ctx.mode` (`'public'` vs. `'private'`) and `await ctx.ports.repository.getLivingPersonIds()` before returning any person, event, or media payload to callers.

| Interface or type | Purpose | Description |
| --- | --- | --- |
| `KinloomServerPlugin` | Plugin contract | Declares `id`, `name`, `routes`, `settingsSchema`, `databaseNamespace`, `migrations`, and lifecycle hooks (`getStatus`, `onSettingsUpdated`, `onRevisionCommitted`). |
| `KinloomServerPluginContext` | Route handler context | Supplies `request`, `url`, `principal`, `siteConfig`, `ports`, `mode`, optional `pluginDb`, and `derivePluginSigningKey`. |
| `KinloomServerPluginRoute` | HTTP route definition | Registers `method`, `pathPrefix`, `minRole` (`'public'`, `'archive_read'`, `'viewer'`, `'editor'`, or `'admin'`), and `handle(ctx)`. |
| `KinloomServerPorts` | Host port container | Injects `repository`, `bundleCache`, `mediaStore`, `emailSender`, `clock`, and optional plugin settings/database factories. |
| `ArchiveRepository` | Storage port | Combines `EntityReadStore`, `AtomicMutationStore`, `RevisionLogStore`, `TalkCommentStore`, and `AccessControlStore`. |
| `PluginDatabasePort` | Scoped SQL port | Executes parameterized queries restricted to the plugin's `plugin_<namespace>_*` tables. |

## Calendar milestone extraction and RFC 5545 ICS serialization

The calendar module (`packages/core/src/calendar/`) extracts recurring annual historical milestones (birthdays, anniversaries, and memorials) and serializes RFC 5545 `VCALENDAR` (`text/calendar; charset=utf-8`) feeds.

> **Warning:** `extractCalendarMilestones()` and `extractUpcomingMilestones()` accept raw `people` and `events` collections so `resolveEffectiveLiving()` and the living-name matcher see all living relatives' full and alternate names before redaction. Both functions are strictly fail-closed: living people and any anniversary event whose participants, `title`, or `summary` reference a living person are always excluded in both `'public'` and `'private'` modes.

| Function or constant | Signature summary | Description |
| --- | --- | --- |
| `CALENDAR_MILESTONE_CATEGORIES` | `readonly ['birthday', 'anniversary', 'memorial']` | Supported recurring milestone categories. |
| `parseExactCalendarDay` | `(raw: string \| null \| undefined) => ExactCalendarDay \| null` | Accepts only unambiguous `YYYY-MM-DD` EDTF dates; skips approximate (`~`, `?`, `%`), year-only, month-only, decade, and interval values. |
| `extractCalendarMilestones` | `(input: ExtractCalendarMilestonesInput) => CalendarMilestone[]` | Extracts deceased-only recurring birthdays, memorials, and marriage/milestone anniversaries with fail-closed living-person and living-name filtering. |
| `extractUpcomingMilestones` | `(input: ExtractUpcomingMilestonesInput) => UpcomingDigestMilestone[]` | Computes public-safe upcoming milestones within `windowDays` (default `14`), handling December-to-January wraparound and leap days. |
| `serializeMilestonesToIcs` | `(milestones, options) => string` | Emits RFC 5545 `VCALENDAR` with leap-safe anchored `DTSTART` (default `minAnchorYear: 1972`), deterministic `UID`, `RRULE:FREQ=YEARLY`, canonical links, CRLF line endings, and 75-octet UTF-8 line folding. |
| `escapeIcsText` | `(value: string) => string` | Escapes RFC 5545 text characters (`\`, `;`, `,`, and newlines). |
| `foldIcsLine` | `(line: string) => string` | Folds a single ICS content line at 75 UTF-8 octets on code-point boundaries. |

## Podcast episode extraction, chapters, transcripts, and RSS serialization

The podcast modules (`packages/core/src/podcast/extractEpisodes.ts`, `packages/core/src/podcast/chaptersAndTranscripts.ts`, and `packages/core/src/podcast/serializeRss.ts`) extract deceased-only podcast episodes, build Podcasting 2.0 JSON Chapters v1.2.0 and synced WebVTT or plain-text transcripts, and serialize RSS 2.0 + iTunes + Podcast Index XML. See [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md) for the server HTTP contract and R2 enclosure hydration behavior.

> **Warning:** `extractPodcastEpisodes()` and `extractPodcastChaptersAndTranscripts()` accept raw `people`, `narratives`, and `stories` collections so `resolveEffectiveLiving()` and `compileLivingNamePattern()` see all living relatives' names before redaction. Both functions fail closed in `'public'` and `'private'` modes (excluding living-linked episodes and scrubbing living names from titles, descriptions, chapter titles, WebVTT cues, and plain-text transcripts), but spoken audio files are not automatically redubbed.

| Function or constant | Signature summary | Description |
| --- | --- | --- |
| `PODCAST_EPISODE_KINDS` | `readonly ['biography', 'family_story', 'memoir', 'documentary']` | Supported podcast episode categories (`research_note` narratives are excluded). |
| `extractPodcastEpisodes` | `(input: ExtractPodcastEpisodesInput) => PodcastEpisode[]` | Extracts deceased-only narrated episodes with living-name scrubbing and media key normalization. |
| `extractPodcastChaptersAndTranscripts` | `(input: ExtractPodcastEpisodesInput) => PodcastChaptersAndTranscriptsResult` | Builds token-independent documentary chapters (`PodcastChapterRecord[]`) and WebVTT or plain-text transcripts. |
| `serializePodcastChaptersJson` | `(chapters, { siteOrigin, token? }) => PodcastChaptersDocument` | Emits Podcasting 2.0 JSON Chapters v1.2.0 (`PODCAST_CHAPTERS_SPEC_VERSION = '1.2.0'`) with per-request tokenized `img` URLs. |
| `buildDocumentaryWebVtt` | `(story: DocumentaryStory, livingPattern: RegExp \| null) => string \| null` | Formats timestamped documentary beats into scrubbed `WEBVTT` (`text/vtt`) cues. |
| `buildNarrativePlainTextTranscript` | `(narrative: Narrative, livingPattern: RegExp \| null) => string \| null` | Strips Markdown from `narrative.body_md` and scrubs living names for `text/plain` transcripts. |
| `serializePodcastFeedXml` | `(episodes, options: SerializePodcastFeedOptions) => string` | Serializes RSS 2.0 + iTunes + Podcast Index XML with `<podcast:locked>yes</podcast:locked>`, `<itunes:block>yes</itunes:block>`, `<itunes:image>`, `<podcast:chapters>`, and `<podcast:transcript>`. |

## SSRF IPv4 and IPv6 reserved-range classification

The SSRF IP policy module (`packages/core/src/ssrfIpPolicy.ts`) provides runtime-agnostic IPv4 and IPv6 literal parsing and reserved CIDR classification with zero Node-only dependencies, shared across `@kinloom/book-backend-cloudflare-container`, `@kinloom/server`, and `@kinloom/cli`.

| Function or type | Signature summary | Description |
| --- | --- | --- |
| `Ipv4Octets` | `readonly [number, number, number, number]` | Parsed four-octet IPv4 tuple. |
| `Ipv6Groups` | `readonly [number, number, number, number, number, number, number, number]` | Expanded eight-group 16-bit IPv6 tuple. |
| `Ipv6ReservedPolicyOptions` | `{ readonly blockAllIpv4Mapped?: boolean }` | Controls whether IPv4-compatible (`::/96`) and IPv4-mapped (`::ffff:0:0/96`) addresses are unconditionally blocked (default `true`) or unwrapped through `isPrivateOrReservedIpv4Octets`. |
| `parseIpv4Octets` | `(host: string) => Ipv4Octets \| null` | Parses canonical dotted-quad and non-canonical WHATWG IPv4 literals (hex, octal, 32-bit decimal, and shorthand) into four `0..255` octets, or returns `null`. |
| `isPrivateOrReservedIpv4Octets` | `(octets: Ipv4Octets) => boolean` | Returns `true` when octets match any non-public, loopback, CGNAT, link-local, documentation, benchmarking, multicast, or reserved IPv4 CIDR range. |
| `expandIpv6` | `(rawIp: string) => Ipv6Groups \| null` | Expands a bare or bracketed IPv6 literal (stripping `%zone`, expanding `::`, and decoding canonical trailing embedded IPv4 quads) into eight 16-bit groups, or returns `null`. |
| `isPrivateOrReservedIpv6` | `(rawIp: string, options?: Ipv6ReservedPolicyOptions) => boolean` | Classifies a bare or bracketed IPv6 literal against reserved and transition ranges (including NAT64, 6to4, Teredo, SIIT, discard-only, and site-local), failing closed (`true`) on invalid input. |

## Discussion Mode schemas and W3C Web Annotation re-anchoring

The discussions module (`packages/core/src/discussions/`) defines Zod v4 schemas for anchored family discussions and researcher queue items alongside a pure TypeScript W3C `TextQuoteSelector` and normalized media-region re-anchoring engine.

> **Warning:** Public discussion schemas (`DiscussionThreadSchema`, `DiscussionCommentSchema`, and `ResearchQueueItemSchema`) strip undeclared fields and omit raw member emails and `author_id` values. Always validate outbound discussion payloads through these schemas and check `is_living_linked` before emailing completion summaries so living-person details stay redacted.

| Export | Kind | Description |
| --- | --- | --- |
| `DiscussionAnchorSchema` | Zod schema | Discriminated union over `TextQuoteAnchorSchema`, `MediaRegionAnchorSchema`, and `WholeEntityAnchorSchema`. |
| `DiscussionThreadSchema` | Zod schema | Validated public discussion thread DTO enforcing `anchor_kind === anchor.kind` and omitting raw member emails. |
| `DiscussionCommentSchema` | Zod schema | Validated reply DTO with `author_key`, `author_name`, `author_role`, `body_md`, and `is_resolution`. |
| `ResearchQueueItemSchema` | Zod schema | Researcher queue item extending thread fields with `entity_title`, `entity_slug`, `is_living_linked`, `opening_comment_preview`, and `reply_count`. |
| `buildTextQuoteAnchor` | Function | Extracts a trimmed `TextQuoteAnchor` with up to 64 characters of surrounding `prefix` and `suffix` context. |
| `reanchorTextQuote` | Function | Resolves a `TextQuoteAnchor` via exact match, context disambiguation, or normalized whitespace/case fallback, returning `anchored` or `outdated`. |
| `resolveHighlightSegments` | Function | Sweeps overlapping highlight spans into ordered non-overlapping segments while preserving `segments.map((s) => s.text).join('') === fullText`. |
| `clampMediaRegion` | Function | Normalizes reversed drag rectangles inside `[0, 1]` and enforces a minimum box size. |
| `resolveMediaRegionAnchor` | Function | Resolves a `MediaRegionAnchor` as `anchored` (`current` or `reanchored`) or `outdated` when the underlying media file changed. |

### Re-anchoring a text quote across revisions

Build an anchor from an earlier revision and re-anchor it after prose edits with `buildTextQuoteAnchor()` and `reanchorTextQuote()`:

```ts kinloom-check
import {
  buildTextQuoteAnchor,
  reanchorTextQuote,
  resolveHighlightSegments,
} from '@kinloom/core';

const rev1 = 'Clara Mercer built the oak bookcases in 1906.';
const anchor = buildTextQuoteAnchor({
  field: 'biography',
  fullText: rev1,
  startOffset: 13,
  endOffset: 36,
  revisionId: 12,
});

if (anchor) {
  const rev2 = 'After relocating to Alder Creek, Clara Mercer Built  the\noak bookcases in 1906.';
  const resolved = reanchorTextQuote(rev2, anchor, 14);
  if (resolved.status === 'anchored') {
    const segments = resolveHighlightSegments(rev2, [
      {
        threadId: 'thr_mercer_1',
        start: resolved.start,
        end: resolved.end,
        threadKind: 'research_request',
        status: 'open',
      },
    ]);
    console.log(resolved.strategy, segments.length);
  }
}
```

## SEO, sitemaps, and Schema.org JSON-LD

The SEO module (`packages/core/src/seo.ts`, re-exported from `@kinloom/core`) provides canonical URL helpers, deterministic XML sitemap generation, fail-closed living-person indexability guards, and XSS-safe Schema.org JSON-LD builders shared across `@kinloom/server`, `@kinloom/worker`, and `@kinloom/cli`.

> **Warning:** All SEO builders enforce fail-closed living-person privacy rules. Living people (`is_living: true`), people within `livingCutoffYears` without a death date, and undated people without death evidence are excluded from sitemaps and `Person` JSON-LD (falling back to generic `WebSite` JSON-LD), omitted from `Recipe` `author` and `Article` `author`/`about` fields, and excluded from public place indexing when a place is referenced exclusively by living-person events or narratives.

| Export | Kind | Description |
| --- | --- | --- |
| `DEFAULT_PUBLIC_SITEMAP_ROUTES` | Constant (`readonly string[]`) | Default public index routes included in sitemaps: `/`, `/places`, `/tree`, `/map`, `/kinship`, `/time`, and `/evidence`. |
| `normalizeSeoBaseUrl` | Function | Validates an absolute `http://` or `https://` base URL, stripping trailing slashes while preserving any configured subpath prefix. |
| `resolveSeoCanonicalOrigin` | Function | Resolves the canonical base URL from an optional `site.canonicalUrl` with an optional fallback request origin. |
| `buildCanonicalRouteUrl` | Function | Joins a validated `http(s)://` canonical base URL with a route path, rejecting path traversal (`..`, `%2e%2e`, backslashes, and null bytes). |
| `isPersonPubliclyIndexable` | Function | Fail-closed check delegating to `isPersonLivingPublic()` (`referenceYear ?? 0`); returns `true` only for confirmed-deceased people. |
| `filterPublicIndexablePlaces` | Function | Excludes places referenced exclusively by living-person events or narratives or whose names contain a living person's name. |
| `buildSitemapXml` | Function | Builds a deterministic UTF-8 XML `urlset` for public routes (including optional `includeBooksRoute` and `includePodcastRoute` flags), deceased `/person/:slug` entries, and indexable `/place/:slug` entries. |
| `serializeJsonLd` | Function | Serializes JSON-LD while escaping `<`, `>`, `&`, `U+2028`, and `U+2029` so user text containing `</script>` or `<!--` cannot break out of `<script>`. |
| `renderJsonLdScriptTag` | Function | Wraps `serializeJsonLd()` output in `<script type="application/ld+json">...</script>`. |
| `renderCanonicalLinkTag` | Function | Validates an `http(s)://` canonical URL and renders an XML-escaped `<link rel="canonical" href="..." />` tag. |
| `buildWebSiteJsonLd` | Function | Builds a Schema.org `WebSite` JSON-LD object for archive home, directory, or redacted fallback routes. |
| `buildPersonJsonLd` | Function | Builds a Schema.org `Person` JSON-LD object for a confirmed-deceased person, or returns `null` when the person is living or undated without a death record. |
| `buildPlaceJsonLd` | Function | Builds a Schema.org `Place` JSON-LD object with optional `GeoCoordinates` when finite `lat`/`lng` coordinates exist. |
| `buildRecipeJsonLd` | Function | Builds a Schema.org `Recipe` JSON-LD object with ISO-8601 durations, `HowToStep` instructions, and fail-closed `author` redaction. |
| `buildArticleJsonLd` | Function | Builds a Schema.org `Article` JSON-LD object for an illustrated story with living-name scrubbing and fail-closed `author`/`about` redaction, returning `null` when redacted. |
| `buildBookJsonLd` | Function | Builds a Schema.org `Book` JSON-LD object for `/books` using pre-filtered public manifest metadata, suppressing manifest-derived fields when `edition === 'private'`. |
| `buildPodcastSeriesJsonLd` | Function | Builds a Schema.org `PodcastSeries` JSON-LD object for a public `/podcast` route with eligible deceased-only episodes (rejecting tokenized `?token=` RSS feeds), returning `null` when empty. |
| `buildReadingDocumentJsonLd` | Function | Builds a Schema.org `DigitalDocument` JSON-LD object for a public `/evidence/:sourceId` reading document route with living-name scrubbing and fail-closed redaction, returning `null` when redacted or untitled. |
| `buildRouteJsonLd` | Function | Dispatches by `SeoRouteDescriptor` (`person`, `place`, `recipe`, `story`, `evidence` reading documents, `books`, `podcast`, or directory routes) and falls back to `WebSite` JSON-LD whenever an entity is missing or redacted. |

### Generating canonical links, sitemaps, and XSS-safe JSON-LD

Resolve a canonical origin, check living-person indexability, emit a filtered sitemap, and render XSS-safe JSON-LD tags from `@kinloom/core`:

```ts kinloom-check
import {
  buildCanonicalRouteUrl,
  buildRouteJsonLd,
  buildSitemapXml,
  DEFAULT_PUBLIC_SITEMAP_ROUTES,
  filterPublicIndexablePlaces,
  isPersonPubliclyIndexable,
  parseKinloomConfig,
  RawPersonSchema,
  renderCanonicalLinkTag,
  renderJsonLdScriptTag,
  resolveSeoCanonicalOrigin,
} from '@kinloom/core';

const siteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    canonicalUrl: 'https://archive.example.com/kinloom/',
  },
  privacy: { referenceYear: 2026 },
});

const origin = resolveSeoCanonicalOrigin(
  siteConfig.site.canonicalUrl,
  'https://fallback.example.com'
);
if (!origin) {
  throw new Error('Expected a valid canonical origin.');
}

const people = [
  RawPersonSchema.parse({
    id: 'p_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    is_living: false,
    birth_edtf: '1884~',
    death_edtf: '1952-03-15',
  }),
  RawPersonSchema.parse({
    id: 'p_alex',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    is_living: true,
    birth_edtf: '1992-07-04',
  }),
];

const indexableCount = people.filter((person) =>
  isPersonPubliclyIndexable(person, siteConfig.privacy, 2026)
).length;
const safePlaces = filterPublicIndexablePlaces({
  places: [],
  people,
  privacyConfig: siteConfig.privacy,
  referenceYear: 2026,
});

const sitemapXml = buildSitemapXml({
  siteConfig,
  canonicalOrigin: origin,
  publicRoutes: [...DEFAULT_PUBLIC_SITEMAP_ROUTES, '/stories'],
  people,
  places: safePlaces,
  referenceYear: 2026,
});

const personUrl = buildCanonicalRouteUrl(origin, '/person/sidney-jones');
const canonicalTag = renderCanonicalLinkTag(personUrl);
const jsonLdTag = renderJsonLdScriptTag(
  buildRouteJsonLd({
    siteConfig,
    route: { kind: 'person', id: 'p_sidney' },
    canonicalUrl: personUrl,
    person: people[0],
    referenceYear: 2026,
  })
);

console.log(indexableCount, sitemapXml.includes('/person/sidney-jones'), canonicalTag, jsonLdTag);
```

## Inline document strips in narratives

The inline media strip module (`packages/core/src/inlineMediaStrip.ts`) provides zero-Zod parsing, privacy-safe resolution, plain-text stripping, and archive validation for standalone `[[media:...]]` directives in narrative Markdown.

> **Warning:** `resolveInlineMediaStrip()` enforces fail-closed living-person privacy checks on both raw and pre-filtered archive collections. It returns `null` when the media item is missing, is not a previewable raster image, or is linked via `person_id` or `person_ids` to any living person (`is_living: true` or redacted `'Living'` name) in `peopleById`.

| Function | Signature summary | Description |
| --- | --- | --- |
| `parseInlineMediaStripLine` | `(line: string) => ParsedInlineMediaStrip \| null` | Parses one trimmed standalone `[[media:...]]` line across all six directive forms, returning `null` for non-matching lines or out-of-bounds `@x,y,w,h` boxes. |
| `extractInlineMediaStrips` | `(markdown: string) => ParsedInlineMediaStrip[]` | Extracts every valid standalone `[[media:...]]` directive in reading order while skipping triple-backtick fenced code blocks. |
| `stripInlineMediaStripDirectives` | `(markdown: string) => string` | Removes standalone `[[media:...]]` lines outside fenced code blocks so plain-text transcripts, podcast descriptions, and audio scripts never expose raw directive syntax. |
| `resolveInlineMediaStrip` | `(strip: ParsedInlineMediaStrip, options: ResolveInlineMediaStripOptions) => ResolvedInlineMediaStrip \| null` | Resolves a parsed strip against `mediaById` or `mediaItems`, enforces fail-closed living-person privacy checks via `peopleById`, matches callout or custom `bbox` crops, and resolves caption fallback order. |
| `validateNarrativeInlineMediaStrips` | `(narratives, knownMediaIds, mediaById?) => string[]` | Validates standalone `[[media:...]]` directives across narratives for malformed syntax, unknown `mediaId`, and unknown `#calloutId` references. |

### Parsing, validating, and resolving inline document strips

Parse narrative Markdown, validate references, resolve a privacy-safe strip, and strip directives for plain-text output:

```ts kinloom-check
import {
  extractInlineMediaStrips,
  MediaItemSchema,
  parseInlineMediaStripLine,
  RawPersonSchema,
  resolveInlineMediaStrip,
  stripInlineMediaStripDirectives,
  validateNarrativeInlineMediaStrips,
} from '@kinloom/core';

const mediaItem = MediaItemSchema.parse({
  id: 'med_1880_census',
  kind: 'record_scan',
  person_id: 'p_sidney',
  file: '/media/scans/1880-census-sheet-4.jpg',
  caption: '1880 U.S. Federal Census, Sheet 4',
  callouts: [
    {
      id: 'row-12',
      label: 'Line 12',
      note: 'Sidney Jones household entry on line 12',
      bbox: [0.05, 0.42, 0.9, 0.08],
    },
  ],
});

const sidney = RawPersonSchema.parse({
  id: 'p_sidney',
  slug: 'sidney-jones',
  full_name: 'Sidney Jones',
  given_name: 'Sidney',
  surname: 'Jones',
  is_living: false,
  birth_edtf: '1855',
  death_edtf: '1928',
});

const bodyMd = [
  'The 1880 federal census records the household on Sheet 4.',
  '',
  '[[media:med_1880_census#row-12|Line 12 of the 1880 census]]',
].join('\n');

const single = parseInlineMediaStripLine('[[media:med_1880_census@0.05,0.42,0.9,0.08]]');
const strips = extractInlineMediaStrips(bodyMd);
const mediaById = new Map([[mediaItem.id, mediaItem]]);
const peopleById = new Map([[sidney.id, sidney]]);
const errors = validateNarrativeInlineMediaStrips(
  [{ id: 'nar_sidney', body_md: bodyMd }],
  new Set([mediaItem.id]),
  mediaById
);
const resolved = strips[0]
  ? resolveInlineMediaStrip(strips[0], { mediaById, peopleById })
  : null;
const plainText = stripInlineMediaStripDirectives(bodyMd);

console.log(Boolean(single), errors.length, resolved?.caption, plainText.includes('[[media:'));
```

## Related topics

- [Kinloom architecture](architecture.md) for workspace boundaries across `@kinloom/core`, `@kinloom/server`, `@kinloom/worker`, `@kinloom/ui`, and `@kinloom/cli`.
- [Kinloom plugin authoring guide](plugin-authoring.md) for building a full-stack plugin across server, worker, UI, and CLI surfaces.
- [Testing and publishing Kinloom plugins](testing-and-publishing-plugins.md) for Vitest fixture patterns and npm package publishing requirements.
- [Access Control and Privacy](../admin/access-and-privacy.md) for instance-level authentication and living-person redaction policies.
- [Built-in podcast feeds and Podcasting 2.0 reference](../podcast-feeds.md) for `/api/podcast/*` routes, RSS/Podcasting 2.0 tags, and podcast privacy checks.
- [Kinloom ubiquitous language](../ubiquitous-language.md) for canonical genealogy, GPS source, and archive terminology.

## Troubleshooting

### `"resolveEffectiveLiving requires an explicit referenceYear or privacy.referenceYear when evaluating birth-year cutoffs."`

`resolveEffectiveLiving()` threw a `RangeError` because a person record has a `birth_edtf` value, no `death_edtf`, and `is_living: false`, while neither `referenceYear` nor `privacy.referenceYear` was passed. Pass an explicit calendar year—for example, `resolveEffectiveLiving(person, siteConfig.privacy, 2026)`—or set `privacy.referenceYear` in `kinloom.config.yaml`.

### `"Media <id> cannot be linked to living person(s): ..."`

`assertMediaAllowedForPrivacy()` threw a `PrivacyViolationError` with `code: 'LIVING_MEDIA_FORBIDDEN'` because the media item's `person_id`, `person_ids`, or referenced `event_id` links to an effectively living person. Remove the living person link or verify that a deceased ancestor has a `death_edtf` value or an estimated birth decade (such as `188X`) before attaching portraits or scans.

### `"GEDCOM SOUR identifier must be uppercase alphanumeric with underscores"`

`KinloomSiteConfigSchema` rejected `site.gedcomSourceName` because it contains lowercase letters, spaces, or hyphens. Update `site.gedcomSourceName` to match `/^[A-Z0-9_]+$/` (for example, `ALDER_ARCHIVE`).

### `"Expected a 6-digit hex color such as #7A4612"`

`KinloomSiteConfigSchema` rejected a theme, brand, or migration-era color value. Supply a six-digit hexadecimal color string prefixed with `#` (such as `#7A4612`) rather than a three-digit shorthand or CSS color keyword.

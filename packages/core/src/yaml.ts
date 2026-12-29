import { z } from 'zod';
import {
  isCanonicalVerifiedCollection,
  tryParseCanonicalEventsYaml,
  tryParseCanonicalKinshipYaml,
  tryParseCanonicalMediaYaml,
  tryParseCanonicalNarrativesYaml,
  tryParseCanonicalPeopleYaml,
  tryParseCanonicalPlacesYaml,
  tryParseCanonicalSourcesYaml,
} from './canonicalEntityYaml.js';

export { isCanonicalVerifiedCollection };

import { fastLocaleCompare } from './fastCompare.js';
import { type KinloomSiteConfig, KinloomSiteConfigSchema } from './schemas/config.js';
import {
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type NarrativeEnrichment,
  NarrativeEnrichmentSchema,
  type Place,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
} from './schemas/entities.js';
import {
  parseEventsArrayFast,
  parseKinshipArrayFast,
  parseMediaArrayFast,
  parseNarrativesArrayFast,
  parsePeopleArrayFast,
  parsePlacesArrayFast,
  parseSourcesArrayFast,
} from './schemas/fastEntities.js';
import { emitCanonicalEventsYamlFast, emitCanonicalYaml, parseYamlFast } from './yamlCodec.js';

/**
 * Parses a YAML string into a plain JavaScript value, returning `null` for blank input.
 *
 * @param text - Raw YAML document text.
 * @returns Parsed value, or `null` when `text` is empty or whitespace-only.
 */
export function parseYaml(text: string): unknown {
  if (!text.trim()) {
    return null;
  }
  return parseYamlFast(text);
}

/**
 * Parses a YAML string and validates the result against a Zod schema.
 *
 * @param text - Raw YAML document text.
 * @param schema - Zod schema used to validate and coerce the parsed value.
 * @returns Validated value matching `z.infer<TSchema>`.
 */
export function parseYamlWithSchema<TSchema extends z.ZodType>(
  text: string,
  schema: TSchema
): z.infer<TSchema> {
  const raw = parseYaml(text);
  return schema.parse(raw);
}

/**
 * Serializes a JavaScript value into deterministic canonical YAML for Git-friendly diffs.
 *
 * @param value - Value to serialize.
 * @param options - Optional preferred key order and line width.
 * @returns Canonical YAML string.
 */
export function stringifyYaml(
  value: unknown,
  options?: { preferredKeyOrder?: readonly string[] | undefined; lineWidth?: number | undefined }
): string {
  return emitCanonicalYaml(value, options);
}

export interface ParseListYamlOptions {
  /**
   * Optional callback invoked with the raw pre-Zod parsed YAML value (still unredacted)
   * right after YAML decoding and before schema validation, or `null` for blank input.
   */
  onRawParsed?: ((raw: unknown) => void) | undefined;
  /**
   * When true alongside `onRawParsed`, permits passing the canonical parsed array directly
   * to `onRawParsed` when the file uses canonical YAML with zero unknown keys or coercions.
   * Callers enabling this option must not mutate the returned records before inspecting raw data.
   */
  allowAliasedRaw?: boolean | undefined;
}

function parseListYamlFast<T>(
  text: string,
  parseArray: (raw: unknown, ownsInput?: boolean) => T[],
  options?: ParseListYamlOptions,
  tryParseCanonical?: (rawText: string) => T[] | null
): T[] {
  if (tryParseCanonical !== undefined && (options?.onRawParsed === undefined || options.allowAliasedRaw)) {
    const fast = tryParseCanonical(text);
    if (fast !== null) {
      options?.onRawParsed?.(fast);
      return fast;
    }
  }
  if (!text.trim()) {
    options?.onRawParsed?.(null);
    return [];
  }
  const raw = parseYamlFast(text);
  options?.onRawParsed?.(raw);
  if (raw === null || raw === undefined) {
    return [];
  }
  return parseArray(raw, options?.onRawParsed === undefined);
}

const NarrativeEnrichmentArraySchema = z.array(NarrativeEnrichmentSchema);

const PERSON_KEY_ORDER = [
  'id',
  'slug',
  'gedcom_xref',
  'full_name',
  'given_name',
  'surname',
  'alt_names',
  'sex',
  'is_living',
  'lineage_group',
  'branch',
  'birth_edtf',
  'death_edtf',
  'portrait_url',
  'thumb_url',
  'pronunciation',
  'extensions',
] as const;

const EVENT_KEY_ORDER = [
  'id',
  'title',
  'scope',
  'event_kind',
  'category',
  'edtf_date',
  'alternate_dates',
  'alternate_places',
  'fact_conflicts',
  'place_id',
  'place_precision',
  'summary',
  'severity_rank',
  'weather_metrics',
  'source_url',
  'photo_url',
  'photo_placeholder_caption',
  'participants',
  'sources',
  'extensions',
] as const;

const PLACE_KEY_ORDER = [
  'id',
  'slug',
  'name',
  'full_name',
  'place_type',
  'parent_id',
  'lat',
  'lng',
  'min_lat',
  'max_lat',
  'min_lng',
  'max_lng',
  'historical_names',
  'summary',
  'photo_url',
  'photo_caption',
  'pronunciation',
  'sources',
  'extensions',
] as const;

const SOURCE_KEY_ORDER = [
  'id',
  'gedcom_xref',
  'citation',
  'author',
  'publisher',
  'source_type',
  'repository',
  'url',
] as const;

const KINSHIP_KEY_ORDER = ['from', 'to', 'relation', 'family_xref'] as const;

const MEDIA_KEY_ORDER = [
  'id',
  'kind',
  'source_id',
  'page',
  'person_id',
  'person_ids',
  'person_slug',
  'person_name',
  'event_id',
  'file',
  'thumb_file',
  'caption',
  'date_edtf',
  'provenance',
  'mime_type',
  'duration_seconds',
  'poster_url',
  'transcript_url',
  'transcription',
  'translation',
  'callouts',
  'extensions',
] as const;

const NARRATIVE_KEY_ORDER = [
  'id',
  'slug',
  'kind',
  'subject_person_id',
  'title',
  'summary',
  'date_edtf',
  'person_ids',
  'place_ids',
  'event_ids',
  'source_ids',
  'updated_at',
  'has_primary_source',
  'body_md',
  'extensions',
] as const;

const CONFIG_KEY_ORDER = [
  'schemaVersion',
  'site',
  'theme',
  'defaultBranchId',
  'branches',
  'lineageSections',
  'featuredDocumentId',
  'featuredKinshipPairs',
  'migrationEras',
  'mapDefaults',
  'anchorYears',
  'privacy',
  'wiki',
  'pronunciations',
  'plugins',
  'extensions',
] as const;

function sortByEntityId<T extends { readonly id: string }>(items: readonly T[]): readonly T[] {
  // Fast linear sortedness check avoids cloning & O(N log N) sorting on already-sorted arrays!
  let alreadySorted = true;
  let prevId: string | undefined;
  for (const item of items) {
    if (prevId !== undefined && fastLocaleCompare(prevId, item.id) > 0) {
      alreadySorted = false;
      break;
    }
    prevId = item.id;
  }
  if (alreadySorted) {
    return items;
  }
  return items.toSorted((a, b) => fastLocaleCompare(a.id, b.id));
}

/**
 * Parses `data/people.yaml` into validated {@link RawPerson} records.
 *
 * @remarks
 * Returned records are raw and unredacted; run {@link applyPrivacyFilter} or
 * {@link compileArchive} before exposing them to public views or exports.
 *
 * @param text - Raw YAML contents of `data/people.yaml`.
 * @param options - Optional raw-parse hook receiving the unredacted pre-Zod value.
 * @returns Array of validated {@link RawPerson} records.
 */
export function parsePeopleYaml(text: string, options?: ParseListYamlOptions): RawPerson[] {
  return parseListYamlFast(text, parsePeopleArrayFast, options, tryParseCanonicalPeopleYaml);
}

/**
 * Serializes {@link RawPerson} records into canonical `data/people.yaml` text.
 *
 * @param people - Person records to serialize.
 * @param options - Set `sortById: true` to emit entries in deterministic ID order.
 * @returns Canonical YAML string.
 */
export function serializePeopleYaml(people: readonly RawPerson[], options?: { sortById?: boolean }): string {
  const list = options?.sortById ? sortByEntityId(people) : people;
  return emitCanonicalYaml(list, { preferredKeyOrder: PERSON_KEY_ORDER });
}

export function parseEventsYaml(text: string, options?: ParseListYamlOptions): RawEvent[] {
  return parseListYamlFast(text, parseEventsArrayFast, options, tryParseCanonicalEventsYaml);
}

export function serializeEventsYaml(events: readonly RawEvent[], options?: { sortById?: boolean }): string {
  const list = options?.sortById ? sortByEntityId(events) : events;
  return emitCanonicalEventsYamlFast(list, EVENT_KEY_ORDER);
}

export function parsePlacesYaml(text: string, options?: ParseListYamlOptions): Place[] {
  return parseListYamlFast(text, parsePlacesArrayFast, options, tryParseCanonicalPlacesYaml);
}

export function serializePlacesYaml(places: readonly Place[], options?: { sortById?: boolean }): string {
  const list = options?.sortById ? sortByEntityId(places) : places;
  return emitCanonicalYaml(list, { preferredKeyOrder: PLACE_KEY_ORDER });
}

export function parseSourcesYaml(text: string, options?: ParseListYamlOptions): SourceRecord[] {
  return parseListYamlFast(text, parseSourcesArrayFast, options, tryParseCanonicalSourcesYaml);
}

export function serializeSourcesYaml(
  sources: readonly SourceRecord[],
  options?: { sortById?: boolean }
): string {
  const list = options?.sortById ? sortByEntityId(sources) : sources;
  return emitCanonicalYaml(list, { preferredKeyOrder: SOURCE_KEY_ORDER });
}

export function parseKinshipYaml(text: string): KinshipEdge[] {
  return parseListYamlFast(text, parseKinshipArrayFast, undefined, tryParseCanonicalKinshipYaml);
}

export function serializeKinshipYaml(
  kinship: readonly KinshipEdge[],
  options?: { sortDeterministic?: boolean }
): string {
  let list: readonly KinshipEdge[] = kinship;
  if (options?.sortDeterministic) {
    let alreadySorted = true;
    let prev: KinshipEdge | undefined;
    for (const curr of kinship) {
      if (prev) {
        const cmp =
          fastLocaleCompare(prev.from, curr.from) ||
          fastLocaleCompare(prev.to, curr.to) ||
          fastLocaleCompare(prev.relation, curr.relation);
        if (cmp > 0) {
          alreadySorted = false;
          break;
        }
      }
      prev = curr;
    }
    if (!alreadySorted) {
      list = kinship.toSorted(
        (a, b) =>
          fastLocaleCompare(a.from, b.from) ||
          fastLocaleCompare(a.to, b.to) ||
          fastLocaleCompare(a.relation, b.relation)
      );
    }
  }
  return emitCanonicalYaml(list, { preferredKeyOrder: KINSHIP_KEY_ORDER });
}

export function parseMediaYaml(text: string, options?: ParseListYamlOptions): MediaItem[] {
  return parseListYamlFast(text, parseMediaArrayFast, options, tryParseCanonicalMediaYaml);
}

export function serializeMediaYaml(media: readonly MediaItem[], options?: { sortById?: boolean }): string {
  const list = options?.sortById ? sortByEntityId(media) : media;
  return emitCanonicalYaml(list, { preferredKeyOrder: MEDIA_KEY_ORDER });
}

export function parseNarrativesYaml(text: string, options?: ParseListYamlOptions): Narrative[] {
  return parseListYamlFast(text, parseNarrativesArrayFast, options, tryParseCanonicalNarrativesYaml);
}

export function serializeNarrativesYaml(
  narratives: readonly Narrative[],
  options?: { sortById?: boolean }
): string {
  const list = options?.sortById ? sortByEntityId(narratives) : narratives;
  return emitCanonicalYaml(list, { preferredKeyOrder: NARRATIVE_KEY_ORDER });
}

export function parseNarrativeEnrichmentsYaml(text: string): NarrativeEnrichment[] {
  return parseListYamlFast(text, (raw) => NarrativeEnrichmentArraySchema.parse(raw));
}

/**
 * Parses and validates `kinloom.config.yaml` against {@link KinloomSiteConfigSchema}.
 *
 * @param text - Raw YAML contents of `kinloom.config.yaml`.
 * @returns Validated {@link KinloomSiteConfig} with defaults applied.
 */
export function parseKinloomConfigYaml(text: string): KinloomSiteConfig {
  return parseYamlWithSchema(text, KinloomSiteConfigSchema);
}

export function serializeKinloomConfigYaml(config: KinloomSiteConfig): string {
  return emitCanonicalYaml(config, { preferredKeyOrder: CONFIG_KEY_ORDER });
}

/**
 * Scalar YAML quoting helper preserved for compact line-oriented emitters.
 */
export function yamlStr(val: string): string {
  if (val === '' || /[:#[\]{}&*!|>'"%@`?\n]/.test(val) || /^\s|\s$/.test(val)) {
    return JSON.stringify(val);
  }
  return val;
}

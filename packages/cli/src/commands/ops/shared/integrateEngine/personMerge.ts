import { type RawPerson, RawPersonSchema } from '@kinloom/core';
import type { ZodError } from 'zod';
import { CliValidationError } from '../../../../errors.js';
import { canonicalJsonStringify, dedupeStrings, isPlainObject } from './primitives.js';
import { SAFE_PERSON_ID_RE, SAFE_SLUG_RE, type UpsertCounts } from './types.js';

export const PERSON_DIRECT_FIELDS = [
  'slug',
  'gedcom_xref',
  'full_name',
  'given_name',
  'surname',
  'sex',
  'is_living',
  'lineage_group',
  'branch',
  'birth_edtf',
  'death_edtf',
  'portrait_url',
  'thumb_url',
  'pronunciation',
  'has_primary_source',
] as const;

export type MergePersonExtensionsFn = (
  existingExt: RawPerson['extensions'],
  incomingExt: RawPerson['extensions']
) => Record<string, unknown> | undefined;

export function formatZodIssues(err: ZodError): string {
  return err.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`).join('; ');
}

/**
 * Merges raw (unfiltered) `RawPerson` fields from an incoming patch record onto an existing record.
 * Callers are responsible for enforcing living-person privacy policies before persisting.
 */
export function mergePersonFields(
  existing: RawPerson,
  rawObj: Readonly<Record<string, unknown>>,
  parsedIncoming: RawPerson,
  mergeExtensions: MergePersonExtensionsFn
): RawPerson {
  const next: Record<string, unknown> = structuredClone(existing);

  for (const field of PERSON_DIRECT_FIELDS) {
    if (Object.hasOwn(rawObj, field) && rawObj[field] !== undefined) {
      next[field] = structuredClone(parsedIncoming[field]);
    }
  }

  if (Object.hasOwn(rawObj, 'alt_names') && rawObj['alt_names'] !== undefined) {
    next['alt_names'] = dedupeStrings(existing.alt_names, parsedIncoming.alt_names);
  }

  if (Object.hasOwn(rawObj, 'extensions') && rawObj['extensions'] !== undefined) {
    const mergedExt = mergeExtensions(existing.extensions, parsedIncoming.extensions);
    if (mergedExt !== undefined) {
      next['extensions'] = mergedExt;
    }
  }

  return RawPersonSchema.parse(next);
}

export interface UpsertPeopleOptions {
  readonly existingPeople: readonly RawPerson[];
  readonly incomingPeople: readonly unknown[];
  readonly mergeExtensions: MergePersonExtensionsFn;
  /** Phrase used in the non-object validation error (default: `'an object'`). */
  readonly objectDescription?: string | undefined;
  /** Optional hook called on each raw plain object before id/schema validation. */
  readonly onRawEntry?: ((raw: Readonly<Record<string, unknown>>, label: string) => void) | undefined;
  /** Optional hook called on each parsed incoming person before looking up or merging an existing record. */
  readonly onParsedIncoming?: ((parsed: RawPerson, label: string) => void) | undefined;
  /** Optional hook called when an existing person is found, before merging fields. */
  readonly onBeforeMergeExisting?: ((existing: RawPerson, label: string) => void) | undefined;
  /** Optional hook called on the final candidate person after full_name/slug checks and before slug collision check. */
  readonly onValidateCandidate?:
    | ((candidate: RawPerson, existing: RawPerson | undefined, label: string) => void)
    | undefined;
  /** Optional hook called whenever a person is added or updated (not called for unchanged records). */
  readonly onMutatedPerson?:
    | ((candidate: RawPerson, existing: RawPerson | undefined, change: 'added' | 'updated') => void)
    | undefined;
}

export interface UpsertPeopleResult {
  readonly items: RawPerson[];
  readonly idxById: Map<string, number>;
  readonly slugToId: Map<string, string>;
  readonly counts: UpsertCounts;
}

/**
 * Upserts raw (unfiltered) `RawPerson` patch entries into an archive people list, delegating
 * living-person privacy policy enforcement to caller-supplied hooks.
 */
export function upsertPeopleRecords(options: UpsertPeopleOptions): UpsertPeopleResult {
  const {
    existingPeople,
    incomingPeople,
    mergeExtensions,
    objectDescription = 'an object',
    onRawEntry,
    onParsedIncoming,
    onBeforeMergeExisting,
    onValidateCandidate,
    onMutatedPerson,
  } = options;

  const items = [...existingPeople];
  const idxById = new Map<string, number>();
  const slugToId = new Map<string, string>();
  for (let i = 0; i < items.length; i += 1) {
    const person = items[i];
    if (person === undefined) continue;
    idxById.set(person.id, i);
    slugToId.set(person.slug, person.id);
  }

  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const seenPatchIds = new Set<string>();

  for (let i = 0; i < incomingPeople.length; i += 1) {
    const label = `patch.people[${i}]`;
    const raw = incomingPeople[i];
    if (!isPlainObject(raw)) {
      throw new CliValidationError(`${label} must be ${objectDescription}.`);
    }

    onRawEntry?.(raw, label);

    if (
      typeof raw['id'] !== 'string' ||
      !SAFE_PERSON_ID_RE.test(raw['id']) ||
      raw['id'] !== raw['id'].trim()
    ) {
      throw new CliValidationError(
        `${label} has invalid id '${String(raw['id'])}'. Only ASCII letters, digits, _, and - are allowed.`
      );
    }
    if (seenPatchIds.has(raw['id'])) {
      throw new CliValidationError(`Duplicate person id '${raw['id']}' in patch.people.`);
    }
    seenPatchIds.add(raw['id']);

    const parsedResult = RawPersonSchema.safeParse(raw);
    if (!parsedResult.success) {
      throw new CliValidationError(`Invalid person in ${label}: ${formatZodIssues(parsedResult.error)}`);
    }
    const parsed = parsedResult.data;

    onParsedIncoming?.(parsed, label);

    const existingIdx = idxById.get(parsed.id);
    const existing = existingIdx !== undefined ? items[existingIdx] : undefined;
    if (existing !== undefined) {
      onBeforeMergeExisting?.(existing, label);
    }
    const candidate =
      existing !== undefined ? mergePersonFields(existing, raw, parsed, mergeExtensions) : parsed;

    if (candidate.full_name.trim().length === 0) {
      throw new CliValidationError(`${label} ('${candidate.id}') must have a non-empty full_name.`);
    }
    if (!SAFE_SLUG_RE.test(candidate.slug)) {
      throw new CliValidationError(
        `${label} ('${candidate.id}') has invalid slug '${candidate.slug}'. Use lowercase ASCII letters, digits, hyphens, or underscores.`
      );
    }

    onValidateCandidate?.(candidate, existing, label);

    const slugOwner = slugToId.get(candidate.slug);
    if (slugOwner !== undefined && slugOwner !== candidate.id) {
      throw new CliValidationError(
        `Slug collision: ${label} ('${candidate.id}') reuses slug '${candidate.slug}' already owned by '${slugOwner}'.`
      );
    }

    if (existingIdx === undefined || existing === undefined) {
      idxById.set(candidate.id, items.length);
      slugToId.set(candidate.slug, candidate.id);
      items.push(candidate);
      added += 1;
      onMutatedPerson?.(candidate, undefined, 'added');
      continue;
    }

    if (canonicalJsonStringify(existing) === canonicalJsonStringify(candidate)) {
      unchanged += 1;
    } else {
      if (existing.slug !== candidate.slug && slugToId.get(existing.slug) === existing.id) {
        slugToId.delete(existing.slug);
      }
      slugToId.set(candidate.slug, candidate.id);
      items[existingIdx] = candidate;
      updated += 1;
      onMutatedPerson?.(candidate, existing, 'updated');
    }
  }

  return { items, idxById, slugToId, counts: { added, updated, unchanged } };
}

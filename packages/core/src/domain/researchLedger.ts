import {
  type PersonResearchLedger,
  PersonResearchLedgerSchema,
  type RawPerson,
} from '../schemas/entities.js';

export type PersonResearchFrontierStatus =
  'exhausted_online' | 'offline_needed' | 'unresearched' | 'documented';

export interface ResearchFrontierPersonInput
  extends Pick<RawPerson, 'is_living' | 'birth_edtf' | 'death_edtf' | 'has_primary_source' | 'extensions'> {
  readonly event_count?: number | undefined;
}

/**
 * Extracts and validates the optional GPS negative-evidence ledger from a person record.
 *
 * @remarks
 * Privacy invariant: always returns `null` for living people (`is_living: true`), even if
 * raw unredacted data is passed directly.
 */
export function getPersonResearchLedger(
  person: Pick<RawPerson, 'is_living' | 'extensions'>
): PersonResearchLedger | null {
  if (person.is_living) {
    return null;
  }
  const rawLedger = person.extensions?.['research_ledger'];
  if (rawLedger === undefined || rawLedger === null) {
    return null;
  }
  const parsed = PersonResearchLedgerSchema.safeParse(rawLedger);
  return parsed.success ? parsed.data : null;
}

/**
 * Classifies a person's archival research frontier status for `/tree` and `/evidence` views.
 *
 * @remarks
 * Privacy invariant: returns `'documented'` fail-closed for living people so living records
 * never display research-gap clues or expose private ledger status.
 */
export function getPersonResearchFrontierStatus(
  person: ResearchFrontierPersonInput
): PersonResearchFrontierStatus {
  if (person.is_living) {
    return 'documented';
  }

  const ledger = getPersonResearchLedger(person);
  if (ledger) {
    if (ledger.status !== undefined) {
      return ledger.status;
    }
    if (
      (ledger.exhausted_searches && ledger.exhausted_searches.length > 0) ||
      (ledger.negative_archives && ledger.negative_archives.length > 0)
    ) {
      return 'exhausted_online';
    }
  }

  if (person.has_primary_source === true) {
    return 'documented';
  }
  if (person.has_primary_source === false) {
    return 'unresearched';
  }
  if (typeof person.event_count === 'number') {
    return person.event_count > 0 ? 'documented' : 'unresearched';
  }
  if (person.birth_edtf.trim().length > 0 || person.death_edtf.trim().length > 0) {
    return 'documented';
  }
  return 'unresearched';
}

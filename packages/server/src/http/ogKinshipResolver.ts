import {
  type ArchiveBundle,
  edtfYear,
  findKinshipPath,
  formatKinshipHeadline,
  formatKinshipPresentation,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  type OgKinshipMetadataInput,
  type Person,
  type Place,
  partitionKinshipTopology,
  type RawPerson,
  safeParseEntityPayload,
} from '@kinloom/core';
import type { OgEntityStore } from './ogContentResolvers.js';

const MAX_KINSHIP_OG_ENTITIES = 50_000;
const MAX_KINSHIP_OG_EDGES = 100_000;
const EMPTY_PLACES: ReadonlyMap<string, Place> = new Map();

function rawPersonToKinshipPerson(raw: RawPerson): Person {
  return {
    ...raw,
    birth_year: edtfYear(raw.birth_edtf),
    death_year: edtfYear(raw.death_edtf),
    event_count: 0,
    media_count: 0,
    primary_place_id: null,
  };
}

function computeCombinedLifespanSpan(fromPerson: RawPerson, toPerson: RawPerson): string | null {
  const years = [
    edtfYear(fromPerson.birth_edtf),
    edtfYear(fromPerson.death_edtf),
    edtfYear(toPerson.birth_edtf),
    edtfYear(toPerson.death_edtf),
  ].filter((y): y is number => y !== null);
  if (years.length < 2) {
    return null;
  }
  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  return minYear < maxYear ? `${minYear}–${maxYear}` : `${minYear}`;
}

/**
 * Computes a bounded, living-safe kinship summary for public and signed Open Graph metadata
 * and `/og/kinship.png` cards.
 *
 * Privacy state: accepts raw endpoint person records, enforces fail-closed
 * {@link isOgPersonRedacted} on both endpoints and every intermediate/MRCA node along the
 * shortest path (combined with `entityStore.getLivingPersonIds`), and returns only
 * pre-filtered deceased display names. Falls back to `null` when either endpoint is living,
 * the store cannot load a snapshot, or entity counts exceed bounded server limits.
 */
export async function resolveKinshipOgSummary(params: {
  readonly fromPerson: RawPerson;
  readonly toPerson: RawPerson;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly refYear?: number | undefined;
}): Promise<OgKinshipMetadataInput | null> {
  const { fromPerson, toPerson, entityStore, siteConfig, refYear } = params;

  if (
    isOgPersonRedacted(fromPerson, siteConfig.privacy, refYear) ||
    isOgPersonRedacted(toPerson, siteConfig.privacy, refYear)
  ) {
    return null;
  }

  if (fromPerson.id === toPerson.id) {
    return null;
  }

  if (typeof entityStore.loadActiveSnapshot !== 'function') {
    return null;
  }

  try {
    const [snapshot, livingIds] = await Promise.all([
      entityStore.loadActiveSnapshot(),
      typeof entityStore.getLivingPersonIds === 'function'
        ? entityStore.getLivingPersonIds()
        : Promise.resolve(new Set<string>()),
    ]);

    if (
      snapshot.entities.length > MAX_KINSHIP_OG_ENTITIES ||
      snapshot.kinship.length > MAX_KINSHIP_OG_EDGES
    ) {
      return null;
    }

    const rawPeopleById = new Map<string, RawPerson>();
    const people: Person[] = [];
    const redactedIds = new Set<string>(livingIds);

    for (const row of snapshot.entities) {
      if (row.entity_type !== 'person' || row.deleted_at !== null) {
        continue;
      }
      const parsed = safeParseEntityPayload('person', row.data);
      if (!parsed.success) {
        continue;
      }
      const raw = parsed.data;
      rawPeopleById.set(raw.id, raw);
      if (isOgPersonRedacted(raw, siteConfig.privacy, refYear)) {
        redactedIds.add(raw.id);
      }
      people.push(rawPersonToKinshipPerson(raw));
    }

    if (!rawPeopleById.has(fromPerson.id)) {
      rawPeopleById.set(fromPerson.id, fromPerson);
      people.push(rawPersonToKinshipPerson(fromPerson));
    }
    if (!rawPeopleById.has(toPerson.id)) {
      rawPeopleById.set(toPerson.id, toPerson);
      people.push(rawPersonToKinshipPerson(toPerson));
    }

    const activeKinship = snapshot.kinship.filter((row) => row.deleted_at === null).map((row) => row.edge);

    const minimalBundle: ArchiveBundle = {
      meta: {
        generated_at: '',
        build_mode: 'public',
        counts: {
          people: people.length,
          living_redacted: redactedIds.size,
          places: 0,
          events: 0,
          residence_spans: 0,
          sources: 0,
          media: 0,
          narratives: 0,
        },
      },
      people,
      places: [],
      events: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: activeKinship,
      residence_spans: [],
      place_ancestors: {},
    };

    const result = findKinshipPath({
      fromId: fromPerson.id,
      toId: toPerson.id,
      bundle: minimalBundle,
      placesById: EMPTY_PLACES,
      referenceYear: refYear,
    });

    const fromName = fromPerson.full_name.trim() || 'Historical Person';
    const toName = toPerson.full_name.trim() || 'Historical Person';
    const lifespanSpan = computeCombinedLifespanSpan(fromPerson, toPerson);

    if (!result.connected) {
      return {
        connected: false,
        stepCount: 0,
        overlapYears: result.overlapYears,
        lifespanSpan,
      };
    }

    const presentation = formatKinshipPresentation({
      fromId: fromPerson.id,
      toId: toPerson.id,
      personAName: fromName,
      personBName: toName,
      result,
    });
    const headline = formatKinshipHeadline(presentation);
    const topology = partitionKinshipTopology(result.personIds, result.steps);

    const resolveSafeDeceasedName = (personId: string | undefined): string | null => {
      if (!personId || redactedIds.has(personId)) {
        return null;
      }
      const raw = rawPeopleById.get(personId);
      if (!raw || isOgPersonRedacted(raw, siteConfig.privacy, refYear)) {
        return null;
      }
      const trimmed = raw.full_name.trim();
      return trimmed || null;
    };

    let commonAncestorName: string | null = null;
    let connectorKind: 'mrca' | 'via' | null = null;

    if (topology.topology === 'v') {
      const safeApexName = resolveSafeDeceasedName(topology.apex.personId);
      if (safeApexName) {
        commonAncestorName = safeApexName;
        connectorKind = 'mrca';
      }
    } else if (topology.topology === 'linear' && result.personIds.length === 3) {
      const safeMidName = resolveSafeDeceasedName(result.personIds[1]);
      if (safeMidName) {
        commonAncestorName = safeMidName;
        connectorKind = 'via';
      }
    }

    return {
      headline,
      connected: true,
      stepCount: result.steps.length,
      relationshipLabel: result.relationshipLabel,
      commonAncestorName,
      connectorKind,
      overlapYears: result.overlapYears,
      lifespanSpan,
    };
  } catch {
    return null;
  }
}

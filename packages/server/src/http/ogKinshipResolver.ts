import {
  type ArchiveRawSnapshot,
  type CompiledKinshipEdgeGraph,
  compileKinshipEdgeGraph,
  edtfYear,
  findKinshipPathInEdgeGraph,
  formatKinshipHeadline,
  formatKinshipPresentation,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  type KinshipEdge,
  MAX_KINSHIP_OG_EDGES,
  type OgKinshipMetadataInput,
  type Person,
  partitionKinshipTopology,
  type RawPerson,
  safeParseEntityPayload,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import type { OgEntityStore } from './ogContentResolvers.js';

interface KinshipEdgeGraphStoreCache {
  readonly headRevisionId: number;
  readonly exceededEdgeLimit: boolean;
  readonly graph: CompiledKinshipEdgeGraph | null;
}

const kinshipEdgeGraphCaches = new WeakMap<object, KinshipEdgeGraphStoreCache>();

function resolveKinshipCacheKey(entityStore: OgEntityStore): object {
  if (typeof entityStore.getCacheIdentity === 'function') {
    const identity = entityStore.getCacheIdentity();
    if (typeof identity === 'object' && identity !== null) {
      return identity;
    }
  }
  return entityStore;
}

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

async function resolveConnectorRawPerson(
  entityStore: OgEntityStore,
  personId: string,
  fallbackSnapshot: ArchiveRawSnapshot | null
): Promise<RawPerson | null> {
  const record = await entityStore.getEntity('person', personId);
  if (record) {
    if (record.deleted_at !== null) {
      return null;
    }
    const parsed = safeParseEntityPayload('person', storedRecordToEntityPayload(record));
    return parsed.success ? parsed.data : null;
  }
  if (fallbackSnapshot) {
    for (const row of fallbackSnapshot.entities) {
      if (row.entity_type === 'person' && row.entity_id === personId && row.deleted_at === null) {
        const parsed = safeParseEntityPayload('person', row.data);
        return parsed.success ? parsed.data : null;
      }
    }
  }
  return null;
}

/**
 * Computes a bounded, living-safe kinship summary for public and signed Open Graph metadata
 * and `/og/kinship.png` cards.
 *
 * Privacy state: accepts raw endpoint person records, enforces fail-closed
 * {@link isOgPersonRedacted} on both endpoints and any displayed connector/MRCA node along the
 * shortest path (combined with `entityStore.getLivingPersonIds`), and returns only
 * pre-filtered deceased display names. Falls back to `null` when either endpoint is living,
 * the store cannot load active kinship edges or a snapshot, or active kinship edges exceed
 * bounded server limits (`MAX_KINSHIP_OG_EDGES`).
 *
 * Caches the compiled kinship adjacency graph in a `WeakMap` keyed by `entityStore.getCacheIdentity()`
 * (falling back to `entityStore` when absent) and positive `head_revision_id` whenever
 * `getHeadRevisionId` is available, bypassing the cache when `head_revision_id <= 0` or
 * `getHeadRevisionId` is absent.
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

  const loadActiveKinshipEdges =
    typeof entityStore.loadActiveKinshipEdges === 'function'
      ? entityStore.loadActiveKinshipEdges.bind(entityStore)
      : null;
  const loadActiveSnapshot =
    typeof entityStore.loadActiveSnapshot === 'function'
      ? entityStore.loadActiveSnapshot.bind(entityStore)
      : null;
  if (!loadActiveKinshipEdges && !loadActiveSnapshot) {
    return null;
  }

  try {
    const getHeadRevisionId =
      typeof entityStore.getHeadRevisionId === 'function'
        ? entityStore.getHeadRevisionId.bind(entityStore)
        : null;
    const rawHeadRev = getHeadRevisionId ? await getHeadRevisionId() : 0;
    const headRevisionId = Number(rawHeadRev);
    const canUseCache = getHeadRevisionId !== null && Number.isFinite(headRevisionId) && headRevisionId > 0;

    const cacheKey = resolveKinshipCacheKey(entityStore);
    let graph: CompiledKinshipEdgeGraph | null = null;
    let fallbackSnapshot: ArchiveRawSnapshot | null = null;

    if (canUseCache) {
      const cached = kinshipEdgeGraphCaches.get(cacheKey);
      if (cached && cached.headRevisionId === headRevisionId) {
        if (cached.exceededEdgeLimit || !cached.graph) {
          return null;
        }
        graph = cached.graph;
      }
    }

    if (!graph) {
      let activeEdges: readonly KinshipEdge[];
      let loadedHeadRevisionId = 0;

      if (loadActiveKinshipEdges) {
        const loaded = await loadActiveKinshipEdges();
        activeEdges = loaded.edges;
        loadedHeadRevisionId = Number(loaded.head_revision_id);
      } else if (loadActiveSnapshot) {
        const snapshot = await loadActiveSnapshot();
        fallbackSnapshot = snapshot;
        activeEdges = snapshot.kinship.filter((row) => row.deleted_at === null).map((row) => row.edge);
        loadedHeadRevisionId = Number(snapshot.head_revision_id);
      } else {
        return null;
      }

      const cacheRevisionId =
        getHeadRevisionId !== null && Number.isFinite(loadedHeadRevisionId) && loadedHeadRevisionId > 0
          ? loadedHeadRevisionId
          : 0;

      if (activeEdges.length > MAX_KINSHIP_OG_EDGES) {
        if (cacheRevisionId > 0) {
          kinshipEdgeGraphCaches.set(cacheKey, {
            headRevisionId: cacheRevisionId,
            exceededEdgeLimit: true,
            graph: null,
          });
        }
        return null;
      }

      graph = compileKinshipEdgeGraph(activeEdges);
      if (cacheRevisionId > 0) {
        kinshipEdgeGraphCaches.set(cacheKey, {
          headRevisionId: cacheRevisionId,
          exceededEdgeLimit: false,
          graph,
        });
      }
    }

    const result = findKinshipPathInEdgeGraph({
      fromId: fromPerson.id,
      toId: toPerson.id,
      graph,
      fromPerson: rawPersonToKinshipPerson(fromPerson),
      toPerson: rawPersonToKinshipPerson(toPerson),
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

    let connectorPersonId: string | undefined;
    let candidateConnectorKind: 'mrca' | 'via' | null = null;

    if (topology.topology === 'v') {
      connectorPersonId = topology.apex.personId;
      candidateConnectorKind = 'mrca';
    } else if (topology.topology === 'linear' && result.personIds.length === 3) {
      connectorPersonId = result.personIds[1];
      candidateConnectorKind = 'via';
    }

    let commonAncestorName: string | null = null;
    let connectorKind: 'mrca' | 'via' | null = null;

    if (connectorPersonId && candidateConnectorKind) {
      const [livingIds, connectorRaw] = await Promise.all([
        typeof entityStore.getLivingPersonIds === 'function'
          ? entityStore.getLivingPersonIds()
          : Promise.resolve(new Set<string>()),
        resolveConnectorRawPerson(entityStore, connectorPersonId, fallbackSnapshot),
      ]);
      if (
        !livingIds.has(connectorPersonId) &&
        connectorRaw &&
        !isOgPersonRedacted(connectorRaw, siteConfig.privacy, refYear)
      ) {
        const trimmed = connectorRaw.full_name.trim();
        if (trimmed) {
          commonAncestorName = trimmed;
          connectorKind = candidateConnectorKind;
        }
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

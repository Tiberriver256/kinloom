import type { ArchiveBundle, AuthorType, RevisionBatchMeta, RevisionRecord } from '@kinloom/core';
import { deriveKinshipEdgeId } from '@kinloom/core';
import {
  CHANGE_KIND_LABELS,
  type ChangeKind,
  inferLegacyBatchChangeKind,
  inferLegacyChangeKind,
  isChangeKind,
} from '@kinloom/core/changesets';

export type AuthorFilter = 'all' | AuthorType;
export type ChangeKindFilter = 'all' | ChangeKind;

export type PendingRevertConfirm =
  | { readonly kind: 'revision'; readonly rev: RevisionRecord }
  | {
      readonly kind: 'batch';
      readonly batchId: string;
      readonly chunkBatchIds: readonly string[];
      readonly count: number;
    };

export interface FeedGroup {
  readonly key: string;
  readonly batchId: string | null;
  readonly batchGroupId: string | null;
  readonly chunkBatchIds: readonly string[];
  readonly batchMeta: RevisionBatchMeta | null;
  readonly totalRevisionCount: number;
  readonly changeKind: ChangeKind | null;
  readonly revisions: RevisionRecord[];
}

export interface ResolvedEntityLink {
  readonly label: string;
  readonly to: string | null;
}

export function parseAuthorFilterParam(raw: string | null): AuthorFilter {
  if (raw === 'human' || raw === 'agent' || raw === 'system_seed') {
    return raw;
  }
  return 'all';
}

export function parseUnreviewedParam(raw: string | null): boolean {
  return raw === '1' || raw === 'true';
}

export function parseChangeKindFilterParam(raw: string | null): ChangeKindFilter {
  if (raw === null) {
    return 'all';
  }
  const normalized = raw.trim().toLowerCase();
  return isChangeKind(normalized) ? normalized : 'all';
}

export function parseHideMaintenanceParam(raw: string | null): boolean {
  return raw === '1' || raw === 'true';
}

export function parseDateRangeParam(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildEntityLinkMap(bundle: ArchiveBundle | null): Map<string, ResolvedEntityLink> {
  const map = new Map<string, ResolvedEntityLink>();
  if (!bundle) {
    return map;
  }
  const peopleById = new Map(bundle.people.map((p) => [p.id, p]));
  for (const p of bundle.people) {
    map.set(`person:${p.id}`, { label: p.full_name, to: `/person/${p.slug}` });
  }
  for (const pl of bundle.places) {
    map.set(`place:${pl.id}`, { label: pl.full_name || pl.name, to: `/place/${pl.slug}` });
  }
  for (const src of bundle.sources) {
    map.set(`source:${src.id}`, {
      label: src.citation,
      to: `/evidence?tab=citations&source=${encodeURIComponent(src.id)}`,
    });
  }
  for (const ev of bundle.events) {
    const primaryPerson = ev.participants
      .map((pt) => peopleById.get(pt.person_id))
      .find((p) => p && p.full_name !== 'Living');
    map.set(`event:${ev.id}`, {
      label: ev.title || ev.id,
      to: primaryPerson ? `/person/${primaryPerson.slug}?event=${ev.id}` : null,
    });
  }
  for (const narrative of bundle.narratives ?? []) {
    const subject = narrative.person_ids
      .map((id) => peopleById.get(id))
      .find((p) => p && p.full_name !== 'Living');
    map.set(`narrative:${narrative.id}`, {
      label: narrative.title || narrative.id,
      to: subject ? `/person/${subject.slug}` : null,
    });
  }
  for (const item of bundle.media ?? []) {
    map.set(`media:${item.id}`, {
      label: item.caption || item.id,
      to: '/evidence?tab=media',
    });
  }
  for (const edge of bundle.kinship ?? []) {
    const edgeId = deriveKinshipEdgeId(edge);
    const fromPerson = peopleById.get(edge.from);
    const toPerson = peopleById.get(edge.to);
    const fromLabel = fromPerson && fromPerson.full_name !== 'Living' ? fromPerson.full_name : edge.from;
    const toLabel = toPerson && toPerson.full_name !== 'Living' ? toPerson.full_name : edge.to;
    const linkPerson = [fromPerson, toPerson].find((p) => p && p.full_name !== 'Living');
    map.set(`kinship_edge:${edgeId}`, {
      label: `${fromLabel} → ${toLabel} (${edge.relation})`,
      to: linkPerson ? `/person/${linkPerson.slug}` : null,
    });
  }
  return map;
}

export function isFeedGroupReviewed(group: FeedGroup): boolean {
  return group.revisions.length > 0 && group.revisions.every((rev) => Boolean(rev.review));
}

export function getEmptyRevisionFeedMessage(
  authorFilter: AuthorFilter,
  onlyUnreviewed: boolean,
  changeKindFilter: ChangeKindFilter = 'all',
  hideMaintenance = false,
  options?: { readonly loadedCount?: number | undefined; readonly hasMore?: boolean | undefined }
): string {
  if (onlyUnreviewed) {
    if (authorFilter === 'all' && changeKindFilter === 'all' && !hideMaintenance) {
      if (options?.hasMore) {
        return `All ${(options.loadedCount ?? 0).toLocaleString()} loaded changes have been reviewed. Select Load older changes to check earlier history.`;
      }
      return 'Every recorded change has been marked reviewed by a steward.';
    }
    if (changeKindFilter === 'all' && !hideMaintenance) {
      return 'No unreviewed changes match the active author tab.';
    }
    return 'No unreviewed changes match the active filters.';
  }
  if (changeKindFilter !== 'all') {
    return `No ${CHANGE_KIND_LABELS[changeKindFilter].toLowerCase()} updates match the active filters.`;
  }
  if (hideMaintenance) {
    return 'No non-maintenance updates match the active filters.';
  }
  switch (authorFilter) {
    case 'all':
      return 'No archival changes yet. Family edits and research batches appear here once contributors update records.';
    case 'human':
      return 'Family editors haven’t recorded any revisions yet.';
    case 'agent':
      return 'Research agents haven’t submitted any batches yet.';
    case 'system_seed':
      return 'This archive has no initial seed revisions.';
    default: {
      const _exhaustive: never = authorFilter;
      return _exhaustive;
    }
  }
}

interface MutableBatchBucket {
  readonly key: string;
  readonly primaryBatchId: string;
  readonly batchGroupId: string | null;
  readonly chunkBatchIds: string[];
  readonly chunkBatchIdSet: Set<string>;
  readonly revisions: RevisionRecord[];
}

function resolveCombinedBatchMeta(
  bucket: MutableBatchBucket,
  batchesById?: Readonly<Record<string, RevisionBatchMeta>>
): {
  batchMeta: RevisionBatchMeta | null;
  totalRevisionCount: number;
  changeKind: ChangeKind;
  allChunkBatchIds: readonly string[];
} {
  const metas: RevisionBatchMeta[] = [];
  const seenMetaIds = new Set<string>();
  const allChunkBatchIds: string[] = [...bucket.chunkBatchIds];
  const seenChunkIds = new Set<string>(bucket.chunkBatchIds);

  if (batchesById) {
    for (const chunkId of bucket.chunkBatchIds) {
      const meta = batchesById[chunkId];
      if (meta && !seenMetaIds.has(meta.batch_id)) {
        seenMetaIds.add(meta.batch_id);
        metas.push(meta);
      }
    }
    if (bucket.batchGroupId !== null) {
      for (const meta of Object.values(batchesById)) {
        if (meta.batch_group_id === bucket.batchGroupId && !seenMetaIds.has(meta.batch_id)) {
          seenMetaIds.add(meta.batch_id);
          metas.push(meta);
          if (!seenChunkIds.has(meta.batch_id)) {
            seenChunkIds.add(meta.batch_id);
            allChunkBatchIds.push(meta.batch_id);
          }
        }
      }
    }
  }

  const primaryMeta = metas[0];
  if (!primaryMeta) {
    const explicitKind = bucket.revisions.find((r) => r.change_kind != null)?.change_kind ?? null;
    return {
      batchMeta: null,
      totalRevisionCount: bucket.revisions.length,
      changeKind: explicitKind ?? inferLegacyBatchChangeKind(bucket.revisions),
      allChunkBatchIds,
    };
  }

  const summedCount = metas.reduce((sum, meta) => sum + meta.revision_count, 0);
  const totalRevisionCount = Math.max(summedCount, bucket.revisions.length);

  const allReverted = metas.every((meta) => meta.reverted_at !== null);
  const revertedAt = allReverted
    ? (metas
        .map((meta) => meta.reverted_at)
        .filter((ts): ts is string => ts !== null)
        .sort()
        .at(-1) ?? null)
    : null;

  const distinctNotes: string[] = [];
  const seenNotes = new Set<string>();
  for (const meta of metas) {
    const trimmed = meta.notes?.trim() ?? '';
    if (trimmed.length > 0 && !seenNotes.has(trimmed)) {
      seenNotes.add(trimmed);
      distinctNotes.push(trimmed);
    }
  }
  const combinedNotes = distinctNotes.length > 0 ? distinctNotes.join('\n') : null;

  return {
    batchMeta: {
      ...primaryMeta,
      revision_count: totalRevisionCount,
      reverted_at: revertedAt,
      notes: combinedNotes,
    },
    totalRevisionCount,
    changeKind: primaryMeta.change_kind,
    allChunkBatchIds,
  };
}

export function groupRevisionsByBatch(
  revisions: readonly RevisionRecord[],
  batchesById?: Readonly<Record<string, RevisionBatchMeta>>
): FeedGroup[] {
  const entries: Array<
    | { readonly kind: 'batch'; readonly bucket: MutableBatchBucket }
    | { readonly kind: 'single'; readonly rev: RevisionRecord }
  > = [];
  const bucketByGroupKey = new Map<string, MutableBatchBucket>();

  for (const rev of revisions) {
    if (rev.batch_id) {
      const chunkMeta = batchesById?.[rev.batch_id] ?? null;
      const batchGroupId = chunkMeta?.batch_group_id ?? null;
      const groupKeyId = batchGroupId ?? rev.batch_id;
      const existing = bucketByGroupKey.get(groupKeyId);
      if (existing) {
        existing.revisions.push(rev);
        if (!existing.chunkBatchIdSet.has(rev.batch_id)) {
          existing.chunkBatchIdSet.add(rev.batch_id);
          existing.chunkBatchIds.push(rev.batch_id);
        }
      } else {
        const bucket: MutableBatchBucket = {
          key: `batch:${groupKeyId}`,
          primaryBatchId: rev.batch_id,
          batchGroupId,
          chunkBatchIds: [rev.batch_id],
          chunkBatchIdSet: new Set([rev.batch_id]),
          revisions: [rev],
        };
        bucketByGroupKey.set(groupKeyId, bucket);
        entries.push({ kind: 'batch', bucket });
      }
    } else {
      entries.push({ kind: 'single', rev });
    }
  }

  return entries.map((entry) => {
    if (entry.kind === 'single') {
      const rev = entry.rev;
      return {
        key: `rev:${rev.revision_id}`,
        batchId: null,
        batchGroupId: null,
        chunkBatchIds: [],
        batchMeta: null,
        totalRevisionCount: 1,
        changeKind: rev.change_kind ?? inferLegacyChangeKind(rev.entity_type, rev.action),
        revisions: [rev],
      };
    }

    const { bucket } = entry;
    const { batchMeta, totalRevisionCount, changeKind, allChunkBatchIds } = resolveCombinedBatchMeta(
      bucket,
      batchesById
    );
    return {
      key: bucket.key,
      batchId: bucket.primaryBatchId,
      batchGroupId: bucket.batchGroupId,
      chunkBatchIds: allChunkBatchIds,
      batchMeta,
      totalRevisionCount,
      changeKind,
      revisions: bucket.revisions,
    };
  });
}

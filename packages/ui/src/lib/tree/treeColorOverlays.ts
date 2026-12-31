import {
  type ArchiveBundle,
  type ArchiveEvent,
  computePersonCompleteness,
  getMediaPersonIds,
  getPersonResearchFrontierStatus,
  type Person,
  type PersonResearchFrontierStatus,
  type Place,
  type SourceRecord,
} from '@kinloom/core';
import { isRedactedLivingPlaceholder, type TreeColorMode } from './types.js';

export type TreeOverlayTone = 'cited' | 'focus' | 'memory' | 'conflict' | 'header' | 'muted';

export interface TreeOverlayStyle {
  readonly fill: string;
  readonly stroke: string;
  readonly swatch: string;
  readonly text: string;
  readonly badgeBg: string;
  readonly badgeFg: string;
}

export const TREE_OVERLAY_TONE_STYLES: Readonly<Record<TreeOverlayTone, TreeOverlayStyle>> = {
  cited: {
    fill: 'color-mix(in srgb, var(--surface-card) 82%, var(--accent-secondary) 18%)',
    stroke: 'var(--accent-secondary)',
    swatch: 'var(--accent-secondary)',
    text: 'var(--badge-cited-fg)',
    badgeBg: 'var(--badge-cited-bg)',
    badgeFg: 'var(--badge-cited-fg)',
  },
  focus: {
    fill: 'color-mix(in srgb, var(--surface-card) 84%, var(--action-focus) 16%)',
    stroke: 'var(--action-focus)',
    swatch: 'var(--action-focus)',
    text: 'var(--action-focus)',
    badgeBg: 'color-mix(in srgb, var(--surface-card) 86%, var(--action-focus) 14%)',
    badgeFg: 'var(--action-focus)',
  },
  memory: {
    fill: 'color-mix(in srgb, var(--surface-card) 82%, var(--accent-primary) 18%)',
    stroke: 'var(--accent-primary)',
    swatch: 'var(--accent-primary)',
    text: 'var(--badge-memory-fg)',
    badgeBg: 'var(--badge-memory-bg)',
    badgeFg: 'var(--badge-memory-fg)',
  },
  conflict: {
    fill: 'color-mix(in srgb, var(--surface-card) 84%, var(--status-conflict) 16%)',
    stroke: 'var(--status-conflict)',
    swatch: 'var(--status-conflict)',
    text: 'var(--diff-del-fg)',
    badgeBg: 'var(--diff-del-bg)',
    badgeFg: 'var(--diff-del-fg)',
  },
  header: {
    fill: 'color-mix(in srgb, var(--surface-card) 84%, var(--surface-header) 16%)',
    stroke: 'var(--surface-header)',
    swatch: 'var(--surface-header)',
    text: 'var(--text-primary)',
    badgeBg: 'var(--surface-linen)',
    badgeFg: 'var(--surface-header)',
  },
  muted: {
    fill: 'var(--surface-subtle)',
    stroke: 'var(--border-control)',
    swatch: 'var(--border-control)',
    text: 'var(--text-secondary)',
    badgeBg: 'var(--surface-subtle)',
    badgeFg: 'var(--text-secondary)',
  },
};

export interface TreeColorLegendItem {
  readonly key: string;
  readonly label: string;
  readonly symbol: string;
  readonly tone: TreeOverlayTone;
  readonly style: TreeOverlayStyle;
  readonly count: number;
}

export interface TreeColorOverlayResult {
  readonly mode: TreeColorMode;
  readonly byPersonId: ReadonlyMap<string, TreeColorLegendItem>;
  readonly legendItems: readonly TreeColorLegendItem[];
}

export type ActiveResearchFrontierStatus = Exclude<PersonResearchFrontierStatus, 'documented'>;

export interface TreeResearchClueBadge {
  readonly status: ActiveResearchFrontierStatus;
  readonly key: string;
  readonly glyph: '?' | '⊘';
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly tone: 'memory' | 'conflict' | 'focus';
  readonly style: TreeOverlayStyle;
}

export interface TreeResearchCluesOverlayResult {
  readonly byPersonId: ReadonlyMap<string, TreeResearchClueBadge>;
  readonly legendItems: readonly TreeColorLegendItem[];
}

const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  us: 'United States',
  usa: 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  'united states of america': 'United States',
  uk: 'United Kingdom',
  'u.k.': 'United Kingdom',
  'great britain': 'United Kingdom',
};

const ORIGIN_PALETTE_TONES: readonly TreeOverlayTone[] = ['cited', 'focus', 'memory', 'header'];
const ORIGIN_SYMBOLS: readonly string[] = ['◆', '▲', '■', '●'];

export function normalizeOriginLabel(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return '';
  }
  const alias = COUNTRY_ALIASES[trimmed.toLowerCase()];
  return alias ?? trimmed;
}

function isBirthEvent(event: ArchiveEvent): boolean {
  const cat = event.category?.trim().toLowerCase() ?? '';
  if (cat === 'birth') {
    return true;
  }
  return /\b(?:birth|born)\b/i.test(event.title);
}

function resolvePlaceCountryLabel(params: {
  readonly placeId: string;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly placeAncestors: Readonly<Record<string, readonly string[]>>;
}): string | null {
  const { placeId, placesById, placeAncestors } = params;
  const startPlace = placesById.get(placeId);
  if (!startPlace) {
    return null;
  }
  if (startPlace.place_type === 'country') {
    return normalizeOriginLabel(startPlace.name);
  }

  const ancestorIds = placeAncestors[placeId] ?? startPlace.ancestor_ids ?? [];
  for (const ancId of ancestorIds) {
    const anc = placesById.get(ancId);
    if (anc?.place_type === 'country') {
      return normalizeOriginLabel(anc.name);
    }
  }

  const visited = new Set<string>([startPlace.id]);
  let cursor: Place = startPlace;
  while (cursor.parent_id && !visited.has(cursor.parent_id)) {
    visited.add(cursor.parent_id);
    const parent = placesById.get(cursor.parent_id);
    if (!parent) {
      break;
    }
    if (parent.place_type === 'country') {
      return normalizeOriginLabel(parent.name);
    }
    cursor = parent;
  }

  const segments = startPlace.full_name
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const lastSegment = segments.at(-1) ?? startPlace.name;
  return normalizeOriginLabel(lastSegment);
}

interface BundleIndexes {
  readonly eventsByPersonId: Map<string, ArchiveEvent[]>;
  readonly birthPlaceIdByPersonId: Map<string, string>;
  readonly bioCountByPersonId: Map<string, number>;
  readonly mediaCountByPersonId: Map<string, number>;
  readonly sourcesById: Map<string, SourceRecord>;
}

const bundleIndexesCache = new WeakMap<ArchiveBundle, BundleIndexes>();

function buildBundleIndexes(bundle: ArchiveBundle): BundleIndexes {
  const cached = bundleIndexesCache.get(bundle);
  if (cached) {
    return cached;
  }

  const eventsByPersonId = new Map<string, ArchiveEvent[]>();
  const birthPlaceIdByPersonId = new Map<string, string>();
  for (const event of bundle.events) {
    const birthMatch = isBirthEvent(event);
    for (const participant of event.participants) {
      const pid = participant.person_id;
      const list = eventsByPersonId.get(pid);
      if (list) {
        list.push(event);
      } else {
        eventsByPersonId.set(pid, [event]);
      }
      if (birthMatch && event.place_id && !birthPlaceIdByPersonId.has(pid)) {
        birthPlaceIdByPersonId.set(pid, event.place_id);
      }
    }
  }

  const bioCountByPersonId = new Map<string, number>();
  for (const narrative of bundle.narratives ?? []) {
    if (narrative.kind !== 'biography' && !narrative.subject_person_id) {
      continue;
    }
    const targetIds = new Set<string>(narrative.person_ids);
    if (narrative.subject_person_id) {
      targetIds.add(narrative.subject_person_id);
    }
    for (const pid of targetIds) {
      bioCountByPersonId.set(pid, (bioCountByPersonId.get(pid) ?? 0) + 1);
    }
  }

  const mediaCountByPersonId = new Map<string, number>();
  for (const item of bundle.media ?? []) {
    for (const pid of getMediaPersonIds(item)) {
      mediaCountByPersonId.set(pid, (mediaCountByPersonId.get(pid) ?? 0) + 1);
    }
  }

  const sourcesById = new Map<string, SourceRecord>(bundle.sources.map((src) => [src.id, src]));

  const indexes: BundleIndexes = {
    eventsByPersonId,
    birthPlaceIdByPersonId,
    bioCountByPersonId,
    mediaCountByPersonId,
    sourcesById,
  };
  bundleIndexesCache.set(bundle, indexes);
  return indexes;
}

const TREE_COLOR_MODE_LABELS: Readonly<Record<TreeColorMode, string>> = {
  branch: 'Branch',
  completeness: 'Completeness',
  origin: 'Birth origin',
  media: 'Media',
};

export function getTreeColorModeLabel(mode: TreeColorMode): string {
  return TREE_COLOR_MODE_LABELS[mode];
}

export function buildTreeColorOverlay(params: {
  readonly mode: TreeColorMode;
  readonly people: readonly Person[];
  readonly bundle: ArchiveBundle | null;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly branchLabelsById: ReadonlyMap<string, string>;
  readonly defaultBranchId: string;
  readonly personThumbMap: ReadonlyMap<string, string>;
}): TreeColorOverlayResult {
  const { mode, people, bundle, placesById, branchLabelsById, defaultBranchId, personThumbMap } = params;
  const visiblePeople = people.filter((person) => !isRedactedLivingPlaceholder(person));

  if (visiblePeople.length === 0) {
    return { mode, byPersonId: new Map(), legendItems: [] };
  }

  if (mode === 'branch') {
    const counts = new Map<string, number>();
    const branchKeyByPerson = new Map<string, string>();
    for (const person of visiblePeople) {
      const bid = person.branch || defaultBranchId;
      branchKeyByPerson.set(person.id, bid);
      counts.set(bid, (counts.get(bid) ?? 0) + 1);
    }
    const sortedBranches = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const itemByKey = new Map<string, TreeColorLegendItem>();
    const legendItems: TreeColorLegendItem[] = sortedBranches.map(([bid, count], index) => {
      const tone = ORIGIN_PALETTE_TONES[index % ORIGIN_PALETTE_TONES.length] as TreeOverlayTone;
      const symbol = ORIGIN_SYMBOLS[index % ORIGIN_SYMBOLS.length] as string;
      const item: TreeColorLegendItem = {
        key: `branch:${bid}`,
        label: branchLabelsById.get(bid) ?? bid,
        symbol,
        tone,
        style: TREE_OVERLAY_TONE_STYLES[tone],
        count,
      };
      itemByKey.set(bid, item);
      return item;
    });
    const byPersonId = new Map<string, TreeColorLegendItem>();
    for (const person of visiblePeople) {
      const bid = branchKeyByPerson.get(person.id) as string;
      byPersonId.set(person.id, itemByKey.get(bid) as TreeColorLegendItem);
    }
    return { mode, byPersonId, legendItems };
  }

  const indexes = bundle ? buildBundleIndexes(bundle) : null;

  if (mode === 'completeness') {
    const defs: readonly {
      readonly tier: 'well_documented' | 'partially_cited' | 'oral_seed';
      readonly label: string;
      readonly symbol: string;
      readonly tone: TreeOverlayTone;
    }[] = [
      { tier: 'well_documented', label: 'Well-Documented', symbol: '●', tone: 'cited' },
      { tier: 'partially_cited', label: 'Partially Cited', symbol: '◐', tone: 'focus' },
      { tier: 'oral_seed', label: 'Oral Seed', symbol: '○', tone: 'memory' },
    ];
    const counts = new Map<string, number>();
    const tierByPersonId = new Map<string, string>();
    for (const person of visiblePeople) {
      const summary = computePersonCompleteness({
        person,
        personEvents: indexes?.eventsByPersonId.get(person.id) ?? [],
        biographyCount: indexes?.bioCountByPersonId.get(person.id) ?? 0,
        mediaCount: Math.max(person.media_count ?? 0, indexes?.mediaCountByPersonId.get(person.id) ?? 0),
        sourcesById: indexes?.sourcesById ?? new Map(),
      });
      if (summary) {
        tierByPersonId.set(person.id, summary.tier);
        counts.set(summary.tier, (counts.get(summary.tier) ?? 0) + 1);
      }
    }

    const itemByTier = new Map<string, TreeColorLegendItem>();
    const legendItems: TreeColorLegendItem[] = [];
    for (const def of defs) {
      const count = counts.get(def.tier) ?? 0;
      if (count === 0) {
        continue;
      }
      const item: TreeColorLegendItem = {
        key: `completeness:${def.tier}`,
        label: def.label,
        symbol: def.symbol,
        tone: def.tone,
        style: TREE_OVERLAY_TONE_STYLES[def.tone],
        count,
      };
      itemByTier.set(def.tier, item);
      legendItems.push(item);
    }

    const byPersonId = new Map<string, TreeColorLegendItem>();
    for (const [pid, tier] of tierByPersonId) {
      const item = itemByTier.get(tier);
      if (item) {
        byPersonId.set(pid, item);
      }
    }
    return { mode, byPersonId, legendItems };
  }

  if (mode === 'origin') {
    const placeAncestors = bundle?.place_ancestors ?? {};
    const originCounts = new Map<string, number>();
    const rawOriginByPersonId = new Map<string, string | null>();

    for (const person of visiblePeople) {
      const placeId = indexes?.birthPlaceIdByPersonId.get(person.id) ?? person.primary_place_id;
      const origin = placeId ? resolvePlaceCountryLabel({ placeId, placesById, placeAncestors }) : null;
      rawOriginByPersonId.set(person.id, origin);
      if (origin) {
        originCounts.set(origin, (originCounts.get(origin) ?? 0) + 1);
      }
    }

    const rankedOrigins = [...originCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const topOrigins = rankedOrigins.slice(0, ORIGIN_PALETTE_TONES.length);
    const topOriginSet = new Set(topOrigins.map(([label]) => label));

    let otherCount = 0;
    for (const [label, count] of rankedOrigins.slice(ORIGIN_PALETTE_TONES.length)) {
      if (!topOriginSet.has(label)) {
        otherCount += count;
      }
    }

    let unrecordedCount = 0;
    for (const origin of rawOriginByPersonId.values()) {
      if (origin === null) {
        unrecordedCount += 1;
      }
    }

    const itemByOrigin = new Map<string, TreeColorLegendItem>();
    const legendItems: TreeColorLegendItem[] = topOrigins.map(([label, count], idx) => {
      const tone = ORIGIN_PALETTE_TONES[idx] as TreeOverlayTone;
      const symbol = ORIGIN_SYMBOLS[idx] as string;
      const item: TreeColorLegendItem = {
        key: `origin:${label.toLowerCase()}`,
        label,
        symbol,
        tone,
        style: TREE_OVERLAY_TONE_STYLES[tone],
        count,
      };
      itemByOrigin.set(label, item);
      return item;
    });

    const otherItem: TreeColorLegendItem | null =
      otherCount > 0
        ? {
            key: 'origin:other',
            label: 'Other origins',
            symbol: '◇',
            tone: 'conflict',
            style: TREE_OVERLAY_TONE_STYLES.conflict,
            count: otherCount,
          }
        : null;
    if (otherItem) {
      legendItems.push(otherItem);
    }

    const unrecordedItem: TreeColorLegendItem | null =
      unrecordedCount > 0
        ? {
            key: 'origin:unrecorded',
            label: 'Origin unrecorded',
            symbol: '○',
            tone: 'muted',
            style: TREE_OVERLAY_TONE_STYLES.muted,
            count: unrecordedCount,
          }
        : null;
    if (unrecordedItem) {
      legendItems.push(unrecordedItem);
    }

    const byPersonId = new Map<string, TreeColorLegendItem>();
    for (const [pid, origin] of rawOriginByPersonId) {
      if (origin === null) {
        if (unrecordedItem) {
          byPersonId.set(pid, unrecordedItem);
        }
      } else {
        const matched = itemByOrigin.get(origin) ?? otherItem;
        if (matched) {
          byPersonId.set(pid, matched);
        }
      }
    }
    return { mode, byPersonId, legendItems };
  }

  // mode === 'media'
  const mediaDefs: readonly {
    readonly bucket: 'has_portrait' | 'media_only' | 'no_media';
    readonly label: string;
    readonly symbol: string;
    readonly tone: TreeOverlayTone;
  }[] = [
    { bucket: 'has_portrait', label: 'Has portrait', symbol: '▣', tone: 'cited' },
    { bucket: 'media_only', label: 'Records, no portrait', symbol: '◫', tone: 'focus' },
    { bucket: 'no_media', label: 'No media yet', symbol: '□', tone: 'memory' },
  ];

  const bucketByPersonId = new Map<string, 'has_portrait' | 'media_only' | 'no_media'>();
  const mediaBucketCounts = new Map<string, number>();

  for (const person of visiblePeople) {
    const hasPortrait = Boolean(person.portrait_url || personThumbMap.has(person.id));
    const totalMedia = Math.max(person.media_count ?? 0, indexes?.mediaCountByPersonId.get(person.id) ?? 0);
    const bucket: 'has_portrait' | 'media_only' | 'no_media' = hasPortrait
      ? 'has_portrait'
      : totalMedia > 0
        ? 'media_only'
        : 'no_media';
    bucketByPersonId.set(person.id, bucket);
    mediaBucketCounts.set(bucket, (mediaBucketCounts.get(bucket) ?? 0) + 1);
  }

  const itemByBucket = new Map<string, TreeColorLegendItem>();
  const legendItems: TreeColorLegendItem[] = [];
  for (const def of mediaDefs) {
    const count = mediaBucketCounts.get(def.bucket) ?? 0;
    if (count === 0) {
      continue;
    }
    const item: TreeColorLegendItem = {
      key: `media:${def.bucket}`,
      label: def.label,
      symbol: def.symbol,
      tone: def.tone,
      style: TREE_OVERLAY_TONE_STYLES[def.tone],
      count,
    };
    itemByBucket.set(def.bucket, item);
    legendItems.push(item);
  }

  const byPersonId = new Map<string, TreeColorLegendItem>();
  for (const [pid, bucket] of bucketByPersonId) {
    const item = itemByBucket.get(bucket);
    if (item) {
      byPersonId.set(pid, item);
    }
  }
  return { mode, byPersonId, legendItems };
}

const FRONTIER_BADGE_SPECS: Readonly<
  Record<
    ActiveResearchFrontierStatus,
    {
      readonly key: string;
      readonly glyph: '?' | '⊘';
      readonly shortLabel: string;
      readonly fullLabel: string;
      readonly tone: 'memory' | 'conflict' | 'focus';
    }
  >
> = {
  unresearched: {
    key: 'frontier:unresearched',
    glyph: '?',
    shortLabel: '? Needs research',
    fullLabel: 'Needs research',
    tone: 'memory',
  },
  exhausted_online: {
    key: 'frontier:exhausted_online',
    glyph: '⊘',
    shortLabel: '⊘ Exhausted online',
    fullLabel: 'Exhausted online',
    tone: 'conflict',
  },
  offline_needed: {
    key: 'frontier:offline_needed',
    glyph: '⊘',
    shortLabel: '⊘ Offline records needed',
    fullLabel: 'Offline records needed',
    tone: 'focus',
  },
};

export function resolvePersonResearchClueBadge(person: Person): TreeResearchClueBadge | null {
  if (isRedactedLivingPlaceholder(person)) {
    return null;
  }
  const status = getPersonResearchFrontierStatus(person);
  if (status === 'documented') {
    return null;
  }
  const spec = FRONTIER_BADGE_SPECS[status];
  return {
    status,
    key: spec.key,
    glyph: spec.glyph,
    shortLabel: spec.shortLabel,
    fullLabel: spec.fullLabel,
    tone: spec.tone,
    style: TREE_OVERLAY_TONE_STYLES[spec.tone],
  };
}

export function buildTreeResearchCluesOverlay(people: readonly Person[]): TreeResearchCluesOverlayResult {
  const byPersonId = new Map<string, TreeResearchClueBadge>();
  const counts = new Map<ActiveResearchFrontierStatus, number>();

  for (const person of people) {
    const badge = resolvePersonResearchClueBadge(person);
    if (!badge) {
      continue;
    }
    byPersonId.set(person.id, badge);
    counts.set(badge.status, (counts.get(badge.status) ?? 0) + 1);
  }

  const order: readonly ActiveResearchFrontierStatus[] = [
    'unresearched',
    'exhausted_online',
    'offline_needed',
  ];
  const legendItems: TreeColorLegendItem[] = [];
  for (const status of order) {
    const count = counts.get(status) ?? 0;
    if (count === 0) {
      continue;
    }
    const spec = FRONTIER_BADGE_SPECS[status];
    legendItems.push({
      key: spec.key,
      label: spec.fullLabel,
      symbol: spec.glyph,
      tone: spec.tone,
      style: TREE_OVERLAY_TONE_STYLES[spec.tone],
      count,
    });
  }

  return { byPersonId, legendItems };
}

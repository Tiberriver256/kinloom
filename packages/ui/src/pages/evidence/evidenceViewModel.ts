import type {
  ArchivalMediaKind,
  ArchiveBundle,
  ArchiveEvent,
  MediaItem,
  Person,
  PersonResearchFrontierStatus,
  PersonResearchLedger,
  ResearchLedgerEntry,
  SourceRecord,
} from '@kinloom/core';
import {
  getPersonResearchFrontierStatus,
  getPersonResearchLedger,
  UNVERIFIED_TREE_SOURCE_ID,
} from '@kinloom/core';
import { formatArchivalEdtfDate } from '../../lib/edtfArchivalFormat.js';

export type EvidenceTab = 'conflicts' | 'citations' | 'uncited' | 'media' | 'ledger';
export type EvidenceFilter = 'all' | 'uncited';
export type MediaKindFilter = 'all' | ArchivalMediaKind;
export type ResearchLedgerStatusFilter = 'all' | 'exhausted_online' | 'offline_needed' | 'unresearched';

export const EVIDENCE_BATCH_SIZE = 24;

export const EVIDENCE_TABS: readonly EvidenceTab[] = ['conflicts', 'citations', 'uncited', 'media', 'ledger'];

export const RESEARCH_LEDGER_STATUS_FILTER_ORDER: readonly Exclude<ResearchLedgerStatusFilter, 'all'>[] = [
  'exhausted_online',
  'offline_needed',
  'unresearched',
];

const RESEARCH_LEDGER_STATUS_SET: ReadonlySet<string> = new Set(RESEARCH_LEDGER_STATUS_FILTER_ORDER);

const RESEARCH_LEDGER_STATUS_PRIORITY: Readonly<Record<PersonResearchFrontierStatus, number>> = {
  exhausted_online: 0,
  offline_needed: 1,
  unresearched: 2,
  documented: 3,
};

export interface ResearchLedgerPersonEntry {
  readonly person: Person;
  readonly ledger: PersonResearchLedger;
  readonly status: PersonResearchFrontierStatus;
  readonly exhaustedSearches: readonly ResearchLedgerEntry[];
  readonly negativeArchives: readonly string[];
  readonly ruledOut: readonly string[];
  readonly spellingVariants: readonly string[];
}

export const MEDIA_KIND_FILTER_ORDER: readonly ArchivalMediaKind[] = [
  'record_scan',
  'portrait',
  'family_photo',
  'headstone',
  'document_scan',
  'milestone',
  'video_story',
  'audio_oral_history',
];

const MEDIA_KIND_SET: ReadonlySet<string> = new Set(MEDIA_KIND_FILTER_ORDER);

export type DiscrepancyClaimKind = 'date' | 'place' | 'fact';

export interface DiscrepancyClaim {
  readonly key: string;
  readonly kind: DiscrepancyClaimKind;
  readonly badge: string;
  readonly value: string;
  readonly note: string;
  readonly sourceId: string;
}

export interface EvidenceCitationMetrics {
  readonly detailedCitationCount: number;
  readonly linkedRecordScanCount: number;
  readonly sourceUsageCounts: ReadonlyMap<string, number>;
}

export function parseEvidenceFilterParam(param: string | null): EvidenceFilter {
  return param === 'uncited' ? 'uncited' : 'all';
}

export function parseInitialEvidenceTab(
  param: string | null,
  filterParam: string | null = null
): EvidenceTab {
  if (param === 'uncited' || parseEvidenceFilterParam(filterParam) === 'uncited') {
    return 'uncited';
  }
  if (param === 'citations' || param === 'media' || param === 'conflicts' || param === 'ledger') {
    return param;
  }
  return 'conflicts';
}

export function parseResearchLedgerStatusParam(param: string | null): ResearchLedgerStatusFilter {
  if (param && RESEARCH_LEDGER_STATUS_SET.has(param)) {
    return param as Exclude<ResearchLedgerStatusFilter, 'all'>;
  }
  return 'all';
}

export function parseMediaKindFilterParam(param: string | null): MediaKindFilter {
  if (param && MEDIA_KIND_SET.has(param)) {
    return param as ArchivalMediaKind;
  }
  return 'all';
}

export function filterUnverifiedEvents(
  events: readonly ArchiveEvent[],
  query: string,
  peopleById: ReadonlyMap<string, Person>
): ArchiveEvent[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [...events];
  }
  return events.filter((ev) => {
    const participantNames = ev.participants
      .map((pt) => peopleById.get(pt.person_id)?.full_name ?? '')
      .filter((name) => name && name !== 'Living')
      .join(' ');
    const hay = `${ev.title} ${ev.display_date || ''} ${ev.summary || ''} ${participantNames}`.toLowerCase();
    return hay.includes(q);
  });
}

export function collectConflictEvents(bundle: ArchiveBundle | null): ArchiveEvent[] {
  if (!bundle) {
    return [];
  }
  return bundle.events.filter(
    (e) =>
      (e.alternate_dates?.length || 0) + (e.alternate_places?.length || 0) + (e.fact_conflicts?.length || 0) >
      0
  );
}

export function collectEventDiscrepancyClaims(ev: ArchiveEvent): DiscrepancyClaim[] {
  return [
    ...(ev.alternate_dates || []).map((alt) => {
      const formatted = formatArchivalEdtfDate(alt.edtf_date);
      return {
        key: `date|${alt.edtf_date}|${alt.source_id}|${alt.note}`,
        kind: 'date' as const,
        badge: formatted,
        value: formatted,
        note: alt.note,
        sourceId: alt.source_id,
      };
    }),
    ...(ev.alternate_places || []).map((alt) => ({
      key: `place|${alt.place_name}|${alt.source_id}|${alt.note}`,
      kind: 'place' as const,
      badge: `Place: ${alt.place_name}`,
      value: alt.place_name,
      note: alt.note,
      sourceId: alt.source_id,
    })),
    ...(ev.fact_conflicts || []).map((alt) => ({
      key: `fact|${alt.claim}|${alt.source_id}|${alt.note}`,
      kind: 'fact' as const,
      badge: alt.claim,
      value: alt.claim,
      note: alt.note,
      sourceId: alt.source_id,
    })),
  ];
}

export function collectUnverifiedEvents(bundle: ArchiveBundle | null): ArchiveEvent[] {
  if (!bundle) {
    return [];
  }
  return bundle.events.filter(
    (e) =>
      (e.scope === 'personal' || e.scope === 'family') &&
      e.sources.length > 0 &&
      e.sources.every((s) => s.source_id === UNVERIFIED_TREE_SOURCE_ID)
  );
}

export function computeEvidenceCitationMetrics(bundle: ArchiveBundle | null): EvidenceCitationMetrics {
  const sourceUsageCounts = new Map<string, number>();
  let detailedCitationCount = 0;
  let linkedRecordScanCount = 0;
  if (!bundle) {
    return { detailedCitationCount, linkedRecordScanCount, sourceUsageCounts };
  }
  for (const ev of bundle.events) {
    for (const sr of ev.sources) {
      if (sr.citation_detail) {
        detailedCitationCount += 1;
      }
      if (sr.scan_url) {
        linkedRecordScanCount += 1;
      }
      sourceUsageCounts.set(sr.source_id, (sourceUsageCounts.get(sr.source_id) || 0) + 1);
    }
  }
  return { detailedCitationCount, linkedRecordScanCount, sourceUsageCounts };
}

export function filterAndSortSources(
  bundle: ArchiveBundle | null,
  sourceQuery: string,
  sourceUsageCounts: ReadonlyMap<string, number>
): SourceRecord[] {
  if (!bundle) {
    return [];
  }
  const q = sourceQuery.trim().toLowerCase();
  return bundle.sources
    .filter((s) => {
      if (!q) {
        return true;
      }
      return (
        s.id.toLowerCase().includes(q) ||
        s.citation.toLowerCase().includes(q) ||
        (s.author || '').toLowerCase().includes(q) ||
        (s.repository || '').toLowerCase().includes(q) ||
        s.source_type.toLowerCase().includes(q)
      );
    })
    .toSorted((a, b) => (sourceUsageCounts.get(b.id) || 0) - (sourceUsageCounts.get(a.id) || 0));
}

export function countMediaByKind(allMedia: readonly MediaItem[]): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const m of allMedia) {
    counts[m.kind] = (counts[m.kind] || 0) + 1;
  }
  return counts;
}

export function filterMediaItems(
  allMedia: readonly MediaItem[],
  mediaKindFilter: MediaKindFilter,
  mediaQuery: string
): MediaItem[] {
  const q = mediaQuery.trim().toLowerCase();
  return allMedia.filter((m) => {
    if (mediaKindFilter !== 'all' && m.kind !== mediaKindFilter) {
      return false;
    }
    if (q) {
      const hay = `${m.caption} ${m.person_name || ''} ${m.provenance || ''} ${m.kind}`.toLowerCase();
      if (!hay.includes(q)) {
        return false;
      }
    }
    return true;
  });
}

export function collectResearchLedgerEntries(bundle: ArchiveBundle | null): ResearchLedgerPersonEntry[] {
  if (!bundle) {
    return [];
  }
  const entries: ResearchLedgerPersonEntry[] = [];
  for (const person of bundle.people) {
    if (person.is_living || person.full_name.trim() === 'Living') {
      continue;
    }
    const ledger = getPersonResearchLedger(person);
    if (!ledger) {
      continue;
    }
    entries.push({
      person,
      ledger,
      status: getPersonResearchFrontierStatus(person),
      exhaustedSearches: ledger.exhausted_searches ?? [],
      negativeArchives: ledger.negative_archives ?? [],
      ruledOut: ledger.ruled_out ?? [],
      spellingVariants: ledger.spelling_variants ?? [],
    });
  }
  return entries.toSorted(
    (a, b) =>
      RESEARCH_LEDGER_STATUS_PRIORITY[a.status] - RESEARCH_LEDGER_STATUS_PRIORITY[b.status] ||
      a.person.full_name.localeCompare(b.person.full_name)
  );
}

export function countResearchLedgerByStatus(
  entries: readonly ResearchLedgerPersonEntry[]
): Readonly<Record<PersonResearchFrontierStatus, number>> {
  const counts: Record<PersonResearchFrontierStatus, number> = {
    exhausted_online: 0,
    offline_needed: 0,
    unresearched: 0,
    documented: 0,
  };
  for (const entry of entries) {
    counts[entry.status] += 1;
  }
  return counts;
}

export function filterResearchLedgerEntries(
  entries: readonly ResearchLedgerPersonEntry[],
  statusFilter: ResearchLedgerStatusFilter,
  query: string
): ResearchLedgerPersonEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (statusFilter !== 'all' && entry.status !== statusFilter) {
      return false;
    }
    if (!q) {
      return true;
    }
    const searchBlob = entry.exhaustedSearches
      .map((item) => `${item.repository} ${item.query ?? ''} ${item.date_checked ?? ''} ${item.notes ?? ''}`)
      .join(' ');
    const hay = [
      entry.person.full_name,
      entry.status,
      searchBlob,
      entry.negativeArchives.join(' '),
      entry.ruledOut.join(' '),
      entry.spellingVariants.join(' '),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

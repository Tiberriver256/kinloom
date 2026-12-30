import type {
  ArchiveBundle,
  ArchiveEvent,
  ArchiveSearchResult,
  Person,
  Place,
  SearchResultKind,
} from '@kinloom/core';
import { formatPhotoDocumentCount, KINLOOM_VOCABULARY } from './vocabulary.js';

export interface CommandBarQuickAction {
  readonly id: 'tree' | 'map' | 'kinship' | 'evidence';
  readonly label: string;
  readonly route: string;
  readonly description: string;
}

export const COMMAND_BAR_QUICK_ACTIONS: readonly CommandBarQuickAction[] = [
  {
    id: 'tree',
    label: `Open ${KINLOOM_VOCABULARY.nav.tree}`,
    route: '/tree',
    description: 'Explore family lines & pedigree',
  },
  {
    id: 'map',
    label: `Open ${KINLOOM_VOCABULARY.nav.map}`,
    route: '/map',
    description: 'Trace places & migration routes',
  },
  {
    id: 'kinship',
    label: `Open ${KINLOOM_VOCABULARY.nav.kinship}`,
    route: '/kinship',
    description: 'Find how two people connect',
  },
  {
    id: 'evidence',
    label: `Open ${KINLOOM_VOCABULARY.nav.evidence}`,
    route: '/evidence',
    description: 'Browse sources, discrepancies & scans',
  },
];

export type PreviewShortcutKey = 'Enter' | 'T' | 'M' | 'K';

export interface SearchShortcutAction {
  readonly key: PreviewShortcutKey;
  readonly label: string;
  readonly route?: string | undefined;
  readonly sourceReaderTarget?: ArchiveSearchResult['sourceReaderTarget'] | undefined;
}

export interface SearchPreviewSlip {
  readonly kind: SearchResultKind;
  readonly eyebrow: string;
  readonly title: string;
  readonly lifespan?: string | undefined;
  readonly primaryPlace?: string | undefined;
  readonly portraitName?: string | undefined;
  readonly portraitUrl?: string | null | undefined;
  readonly summaryLines: readonly string[];
  readonly excerpt?: string | undefined;
  readonly actions: readonly SearchShortcutAction[];
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatPersonLifespan(person: Person): string {
  const birth = person.birth_year ?? '?';
  const death = person.death_year ?? (person.is_living ? 'Living' : '?');
  return `${birth}–${death}`;
}

interface BundlePreviewStats {
  readonly eventsRef: ArchiveBundle['events'];
  readonly mediaRef: ArchiveBundle['media'];
  readonly peopleRef: ArchiveBundle['people'];
  readonly personEventCount: ReadonlyMap<string, number>;
  readonly personCitedSourceCount: ReadonlyMap<string, number>;
  readonly personMediaCount: ReadonlyMap<string, number>;
  readonly placeEventCount: ReadonlyMap<string, number>;
  readonly placeResidentCount: ReadonlyMap<string, number>;
}

const bundlePreviewStatsCache = new WeakMap<ArchiveBundle, BundlePreviewStats>();

function getBundlePreviewStats(bundle: ArchiveBundle): BundlePreviewStats {
  const cached = bundlePreviewStatsCache.get(bundle);
  if (
    cached &&
    cached.eventsRef === bundle.events &&
    cached.mediaRef === bundle.media &&
    cached.peopleRef === bundle.people
  ) {
    return cached;
  }

  const personEventCount = new Map<string, number>();
  const personSources = new Map<string, Set<string>>();
  const placeEventCount = new Map<string, number>();

  for (const ev of bundle.events) {
    if (ev.place_id) {
      placeEventCount.set(ev.place_id, (placeEventCount.get(ev.place_id) ?? 0) + 1);
    }
    const participants = ev.participants;
    if (participants.length === 0) {
      continue;
    }
    const seenPeople = participants.length > 1 ? new Set<string>() : null;
    for (const pt of participants) {
      const pid = pt.person_id;
      if (seenPeople) {
        if (seenPeople.has(pid)) {
          continue;
        }
        seenPeople.add(pid);
      }
      personEventCount.set(pid, (personEventCount.get(pid) ?? 0) + 1);
      if (ev.sources.length > 0) {
        let srcSet = personSources.get(pid);
        for (const src of ev.sources) {
          if (src.source_id === 'src_unverified_tree_entry') {
            continue;
          }
          if (!srcSet) {
            srcSet = new Set<string>();
            personSources.set(pid, srcSet);
          }
          srcSet.add(src.source_id);
        }
      }
    }
  }

  const personCitedSourceCount = new Map<string, number>();
  for (const [pid, srcSet] of personSources) {
    personCitedSourceCount.set(pid, srcSet.size);
  }

  const personMediaCount = new Map<string, number>();
  for (const media of bundle.media ?? []) {
    const seen = new Set<string>();
    if (media.person_id) {
      seen.add(media.person_id);
    }
    if (media.person_ids) {
      for (const pid of media.person_ids) {
        seen.add(pid);
      }
    }
    for (const pid of seen) {
      personMediaCount.set(pid, (personMediaCount.get(pid) ?? 0) + 1);
    }
  }

  const placeResidentCount = new Map<string, number>();
  for (const person of bundle.people) {
    if (person.primary_place_id) {
      placeResidentCount.set(
        person.primary_place_id,
        (placeResidentCount.get(person.primary_place_id) ?? 0) + 1
      );
    }
  }

  const built: BundlePreviewStats = {
    eventsRef: bundle.events,
    mediaRef: bundle.media,
    peopleRef: bundle.people,
    personEventCount,
    personCitedSourceCount,
    personMediaCount,
    placeEventCount,
    placeResidentCount,
  };
  bundlePreviewStatsCache.set(bundle, built);
  return built;
}

export function buildSearchPreviewSlip(params: {
  readonly item: ArchiveSearchResult | undefined;
  readonly bundle: ArchiveBundle | null;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly eventsById: ReadonlyMap<string, ArchiveEvent>;
}): SearchPreviewSlip | null {
  const { item, bundle, peopleById, placesById, eventsById } = params;
  if (!item) {
    return null;
  }

  if (item.kind === 'person') {
    const personId = item.id.startsWith('person:') ? item.id.slice('person:'.length) : item.id;
    const person = peopleById.get(personId);
    if (!person) {
      return {
        kind: 'person',
        eyebrow: 'Person',
        title: item.title,
        lifespan: item.subtitle,
        portraitName: item.title,
        portraitUrl: null,
        summaryLines: [],
        actions: item.route ? [{ key: 'Enter', label: 'Profile', route: item.route }] : [],
      };
    }

    const primaryPlace = person.primary_place_id
      ? placesById.get(person.primary_place_id)?.full_name
      : undefined;

    const stats = bundle ? getBundlePreviewStats(bundle) : null;
    const personEventCount = stats?.personEventCount.get(person.id) ?? 0;
    const citedSourceCount = stats?.personCitedSourceCount.get(person.id) ?? 0;
    const mediaCount = stats?.personMediaCount.get(person.id) ?? 0;
    const eventCount = Math.max(person.event_count, personEventCount);

    const summaryLines: string[] = [
      `${pluralize(eventCount, 'event')} · ${pluralize(citedSourceCount, 'cited source')}`,
      mediaCount > 0
        ? formatPhotoDocumentCount(mediaCount)
        : person.portrait_url
          ? 'Archival portrait on file'
          : 'No photos or documents linked yet',
    ];

    return {
      kind: 'person',
      eyebrow: 'Person',
      title: person.full_name,
      lifespan: formatPersonLifespan(person),
      primaryPlace,
      portraitName: person.full_name,
      portraitUrl: person.thumb_url ?? person.portrait_url,
      summaryLines,
      actions: [
        { key: 'Enter', label: 'Profile', route: `/person/${person.slug}` },
        { key: 'T', label: 'Tree', route: `/tree?focus=${person.slug}` },
        { key: 'M', label: 'Map', route: `/map?person=${person.slug}` },
        { key: 'K', label: 'Kinship', route: `/kinship?from=${person.slug}` },
      ],
    };
  }

  if (item.kind === 'place') {
    const placeId = item.id.startsWith('place:') ? item.id.slice('place:'.length) : item.id;
    const place = placesById.get(placeId);
    if (!place) {
      return {
        kind: 'place',
        eyebrow: 'Place',
        title: item.title,
        lifespan: item.subtitle,
        summaryLines: [],
        actions: item.route ? [{ key: 'Enter', label: 'Place', route: item.route }] : [],
      };
    }

    const stats = bundle ? getBundlePreviewStats(bundle) : null;
    const placeEventCount = stats?.placeEventCount.get(place.id) ?? 0;
    const residentCount = stats?.placeResidentCount.get(place.id) ?? 0;
    const coords = `${Math.abs(place.lat).toFixed(2)}°${place.lat >= 0 ? 'N' : 'S'}, ${Math.abs(place.lng).toFixed(2)}°${place.lng >= 0 ? 'E' : 'W'}`;

    return {
      kind: 'place',
      eyebrow: place.place_type.toUpperCase(),
      title: place.full_name,
      lifespan: coords,
      summaryLines: [
        `${pluralize(placeEventCount, 'recorded event')} · ${pluralize(residentCount, 'primary resident')}`,
      ],
      actions: [
        { key: 'Enter', label: 'Place', route: `/place/${place.slug}` },
        { key: 'M', label: 'Map', route: `/map?place=${place.slug}` },
      ],
    };
  }

  if (item.kind === 'event') {
    const eventId = item.id.startsWith('event:') ? item.id.slice('event:'.length) : item.id;
    const ev = eventsById.get(eventId);
    if (!ev) {
      return {
        kind: 'event',
        eyebrow: 'Event',
        title: item.title,
        lifespan: item.subtitle,
        excerpt: item.snippet,
        summaryLines: [],
        actions: item.route ? [{ key: 'Enter', label: 'Open event', route: item.route }] : [],
      };
    }

    const placeName = ev.place_id ? placesById.get(ev.place_id)?.full_name : undefined;
    const firstPerson = ev.participants
      .map((pt) => peopleById.get(pt.person_id))
      .find((p) => p && (!p.is_living || p.full_name !== 'Living'));

    const actions: SearchShortcutAction[] = [];
    if (item.route) {
      actions.push({ key: 'Enter', label: 'Open event', route: item.route });
    }
    if (firstPerson) {
      actions.push(
        { key: 'T', label: 'Tree', route: `/tree?focus=${firstPerson.slug}` },
        { key: 'M', label: 'Map', route: `/map?person=${firstPerson.slug}` },
        { key: 'K', label: 'Kinship', route: `/kinship?from=${firstPerson.slug}` }
      );
    }

    const verifiedCitationCount = ev.sources.filter(
      (src) => src.source_id !== 'src_unverified_tree_entry'
    ).length;

    return {
      kind: 'event',
      eyebrow: 'Event',
      title: ev.title,
      lifespan: ev.display_date,
      primaryPlace: placeName,
      summaryLines: [
        `${pluralize(verifiedCitationCount, 'citation')} · ${pluralize(ev.participants.length, 'participant')}`,
      ],
      excerpt: ev.summary || item.snippet,
      actions,
    };
  }

  return {
    kind: 'reading',
    eyebrow: 'Source Page',
    title: item.title,
    lifespan: item.subtitle,
    summaryLines: ['Opens directly in the Source Reader'],
    excerpt: item.snippet,
    actions: [
      {
        key: 'Enter',
        label: KINLOOM_VOCABULARY.sources.readerFallbackTitle,
        sourceReaderTarget: item.sourceReaderTarget,
        route: item.route,
      },
    ],
  };
}

export function findPreviewShortcutAction(
  slip: SearchPreviewSlip | null,
  rawKey: string
): SearchShortcutAction | undefined {
  if (!slip) {
    return undefined;
  }
  const normalized = rawKey.toUpperCase();
  if (normalized !== 'T' && normalized !== 'M' && normalized !== 'K') {
    return undefined;
  }
  return slip.actions.find((action) => action.key === normalized);
}

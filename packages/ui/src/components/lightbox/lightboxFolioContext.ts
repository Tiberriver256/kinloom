import {
  type ArchivalMediaKind,
  type ArchiveBundle,
  type ArchiveEvent,
  type BuildMode,
  computeAgeAtMediaDate,
  getMediaPersonIds,
  type MediaAgeMediaInput,
  type MediaAgeResult,
  type MediaItem,
  type Person,
  type Place,
} from '@kinloom/core';
import { isRedactedLivingPlaceholder } from '../../lib/redactedLiving.js';

export interface LightboxTaggedPersonInput {
  readonly id: string;
  readonly slug?: string | undefined;
  readonly full_name: string;
  readonly is_living: boolean;
  readonly birth_edtf?: string | null | undefined;
  readonly death_edtf?: string | null | undefined;
  readonly birth_year?: number | null | undefined;
  readonly death_year?: number | null | undefined;
}

export interface LightboxLocationInput {
  readonly id?: string | undefined;
  readonly slug?: string | undefined;
  readonly name: string;
  readonly full_name?: string | undefined;
  readonly parent_id?: string | null | undefined;
  readonly lat: number;
  readonly lng: number;
}

export interface LightboxTaggedPersonEntry {
  readonly id: string;
  readonly slug: string | null;
  readonly name: string;
  readonly isRedacted: boolean;
  readonly ageLabel: string | null;
  readonly ageAccessibleText: string | null;
  readonly ageApproximate: boolean;
}

export interface MiniMapPoint {
  readonly x: number;
  readonly y: number;
}

export interface LightboxLocationPreview {
  readonly name: string;
  readonly regionLabel: string | null;
  readonly lat: number;
  readonly lng: number;
  readonly formattedCoords: string;
  readonly point: MiniMapPoint;
  readonly placePath: string | null;
  readonly mapPath: string;
  readonly ariaLabel: string;
}

export interface LightboxFolioContextItem {
  readonly id: string;
  readonly url: string;
  readonly caption: string;
  readonly kind?: string | undefined;
  readonly dateEdtf?: string | undefined;
  readonly personIds?: readonly string[] | undefined;
  readonly people?: readonly LightboxTaggedPersonInput[] | undefined;
  readonly placeId?: string | null | undefined;
  readonly placeIds?: readonly string[] | undefined;
  readonly place?: LightboxLocationInput | undefined;
  readonly extensions?: Record<string, unknown> | undefined;
}

export interface LightboxArchiveLookup {
  readonly bundle: ArchiveBundle | null;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly eventsById: ReadonlyMap<string, ArchiveEvent>;
}

export const MINIMAP_VIEWBOX_WIDTH = 240;
export const MINIMAP_VIEWBOX_HEIGHT = 120;
const MINIMAP_EDGE_PAD = 6;

const ARCHIVAL_MEDIA_KINDS: Readonly<Record<string, ArchivalMediaKind>> = {
  document_scan: 'document_scan',
  portrait: 'portrait',
  family_photo: 'family_photo',
  headstone: 'headstone',
  record_scan: 'record_scan',
  milestone: 'milestone',
  video_story: 'video_story',
  audio_oral_history: 'audio_oral_history',
};

export function normalizeArchivalMediaKind(kind: string | undefined): ArchivalMediaKind {
  if (!kind) {
    return 'family_photo';
  }
  return ARCHIVAL_MEDIA_KINDS[kind.trim().toLowerCase()] ?? 'family_photo';
}

export function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function formatGeoCoordinates(lat: number, lng: number): string {
  const safeLat = lat === 0 ? 0 : lat;
  const safeLng = lng === 0 ? 0 : lng;
  const latHemisphere = safeLat >= 0 ? 'N' : 'S';
  const lngHemisphere = safeLng >= 0 ? 'E' : 'W';
  return `${Math.abs(safeLat).toFixed(2)}° ${latHemisphere}, ${Math.abs(safeLng).toFixed(2)}° ${lngHemisphere}`;
}

export function projectLatLngToMiniMap(lat: number, lng: number): MiniMapPoint {
  const rawX = ((lng + 180) / 360) * MINIMAP_VIEWBOX_WIDTH;
  const rawY = ((90 - lat) / 180) * MINIMAP_VIEWBOX_HEIGHT;
  const x =
    Math.round(Math.max(MINIMAP_EDGE_PAD, Math.min(MINIMAP_VIEWBOX_WIDTH - MINIMAP_EDGE_PAD, rawX)) * 10) /
    10;
  const y =
    Math.round(Math.max(MINIMAP_EDGE_PAD, Math.min(MINIMAP_VIEWBOX_HEIGHT - MINIMAP_EDGE_PAD, rawY)) * 10) /
    10;
  return { x, y };
}

export function formatAccessibleAgeText(result: MediaAgeResult): string {
  if (!result.approximate) {
    return result.label;
  }
  if (result.age !== undefined) {
    return `approximately age ${result.age}`;
  }
  return `approximately ages ${result.minAge} to ${result.maxAge}`;
}

export function findBundleMediaById(
  bundle: ArchiveBundle | null | undefined,
  itemId: string
): MediaItem | undefined {
  const mediaList = bundle?.media;
  if (!mediaList || mediaList.length === 0) {
    return undefined;
  }
  return mediaList.find((entry) => entry.id === itemId);
}

function resolveBuildMode(archive: LightboxArchiveLookup | null | undefined): BuildMode {
  return archive?.bundle?.meta.build_mode ?? 'public';
}

function collectCandidatePeople(
  item: LightboxFolioContextItem,
  mediaRecord: MediaItem | undefined,
  peopleById: ReadonlyMap<string, Person> | undefined
): readonly LightboxTaggedPersonInput[] {
  const seen = new Set<string>();
  const resolved: LightboxTaggedPersonInput[] = [];

  if (item.people && item.people.length > 0) {
    for (const person of item.people) {
      if (!person.id || seen.has(person.id)) {
        continue;
      }
      seen.add(person.id);
      resolved.push(person);
    }
    return resolved;
  }

  if (!peopleById) {
    return resolved;
  }

  const ids =
    item.personIds && item.personIds.length > 0
      ? item.personIds
      : mediaRecord
        ? getMediaPersonIds(mediaRecord)
        : [];

  for (const id of ids) {
    if (!id || seen.has(id)) {
      continue;
    }
    const person = peopleById.get(id);
    if (!person) {
      continue;
    }
    seen.add(id);
    resolved.push(person);
  }

  return resolved;
}

export function resolveLightboxTaggedPeople(
  item: LightboxFolioContextItem,
  archive: LightboxArchiveLookup | null | undefined
): readonly LightboxTaggedPersonEntry[] {
  const mediaRecord = findBundleMediaById(archive?.bundle, item.id);
  const candidates = collectCandidatePeople(item, mediaRecord, archive?.peopleById);
  if (candidates.length === 0) {
    return [];
  }

  const buildMode = resolveBuildMode(archive);
  const mediaInput: MediaAgeMediaInput = {
    kind: mediaRecord?.kind ?? normalizeArchivalMediaKind(item.kind),
    date_edtf: item.dateEdtf ?? mediaRecord?.date_edtf ?? '',
    caption: item.caption || mediaRecord?.caption || '',
    file: mediaRecord?.file ?? item.url,
    extensions: item.extensions ?? mediaRecord?.extensions,
  };

  return candidates.map((person) => {
    const isRedacted = isRedactedLivingPlaceholder(person);
    const displayName = isRedacted ? 'Living' : person.full_name.trim();
    const allowAge = !isRedacted && (!person.is_living || buildMode === 'private');
    const ageResult = allowAge
      ? computeAgeAtMediaDate(
          {
            is_living: person.is_living,
            full_name: person.full_name,
            birth_edtf: person.birth_edtf ?? '',
            death_edtf: person.death_edtf ?? '',
            birth_year: person.birth_year ?? null,
            death_year: person.death_year ?? null,
          },
          mediaInput,
          { buildMode }
        )
      : null;

    return {
      id: person.id,
      slug: !isRedacted && person.slug ? person.slug : null,
      name: displayName,
      isRedacted,
      ageLabel: ageResult ? ageResult.label : null,
      ageAccessibleText: ageResult ? formatAccessibleAgeText(ageResult) : null,
      ageApproximate: ageResult ? ageResult.approximate : false,
    };
  });
}

function extractExtensionPlaceIds(extensions: Record<string, unknown> | undefined): readonly string[] {
  if (!extensions) {
    return [];
  }
  const ids: string[] = [];
  const single = extensions['place_id'];
  if (typeof single === 'string' && single.trim()) {
    ids.push(single.trim());
  }
  const multiple = extensions['place_ids'];
  if (Array.isArray(multiple)) {
    for (const entry of multiple) {
      if (typeof entry === 'string' && entry.trim()) {
        ids.push(entry.trim());
      }
    }
  }
  return ids;
}

function extractDirectRecordPlaceIds(mediaRecord: MediaItem | undefined): readonly string[] {
  if (!mediaRecord) {
    return [];
  }
  const ids: string[] = [];
  if ('place_id' in mediaRecord && typeof mediaRecord.place_id === 'string' && mediaRecord.place_id.trim()) {
    ids.push(mediaRecord.place_id.trim());
  }
  if ('place_ids' in mediaRecord && Array.isArray(mediaRecord.place_ids)) {
    for (const entry of mediaRecord.place_ids) {
      if (typeof entry === 'string' && entry.trim()) {
        ids.push(entry.trim());
      }
    }
  }
  return ids;
}

function collectCandidatePlaceIds(
  item: LightboxFolioContextItem,
  mediaRecord: MediaItem | undefined,
  eventsById: ReadonlyMap<string, ArchiveEvent> | undefined
): readonly string[] {
  const ordered: string[] = [];
  const push = (id: string | null | undefined): void => {
    const trimmed = id?.trim();
    if (trimmed && !ordered.includes(trimmed)) {
      ordered.push(trimmed);
    }
  };

  push(item.placeId);
  if (item.placeIds) {
    for (const id of item.placeIds) {
      push(id);
    }
  }
  for (const id of extractExtensionPlaceIds(item.extensions)) {
    push(id);
  }
  for (const id of extractDirectRecordPlaceIds(mediaRecord)) {
    push(id);
  }
  for (const id of extractExtensionPlaceIds(mediaRecord?.extensions)) {
    push(id);
  }
  if (mediaRecord?.event_id && eventsById) {
    const linkedEvent = eventsById.get(mediaRecord.event_id);
    push(linkedEvent?.place_id);
  }

  return ordered;
}

function derivePlaceRegionLabel(
  place: LightboxLocationInput,
  placesById: ReadonlyMap<string, Place> | undefined
): string | null {
  const trimmedName = place.name.trim();
  const trimmedFull = place.full_name?.trim() ?? '';
  if (trimmedFull && trimmedFull.toLowerCase() !== trimmedName.toLowerCase()) {
    const prefix = `${trimmedName},`;
    if (trimmedFull.toLowerCase().startsWith(prefix.toLowerCase())) {
      const remainder = trimmedFull.slice(prefix.length).trim();
      if (remainder) {
        return remainder;
      }
    }
    return trimmedFull;
  }

  if (!placesById || !place.parent_id) {
    return null;
  }

  const ancestorNames: string[] = [];
  const visited = new Set<string>();
  if (place.id) {
    visited.add(place.id);
  }
  let currentId: string | null = place.parent_id;
  while (currentId && !visited.has(currentId) && ancestorNames.length < 4) {
    visited.add(currentId);
    const parent = placesById.get(currentId);
    if (!parent) {
      break;
    }
    ancestorNames.push(parent.name.trim());
    currentId = parent.parent_id;
  }

  return ancestorNames.length > 0 ? ancestorNames.join(', ') : null;
}

export function resolveLightboxLocationPreview(
  item: LightboxFolioContextItem,
  archive: LightboxArchiveLookup | null | undefined
): LightboxLocationPreview | null {
  let resolvedPlace: LightboxLocationInput | null = null;

  if (item.place && isValidLatLng(item.place.lat, item.place.lng) && item.place.name.trim()) {
    resolvedPlace = item.place;
  } else if (archive?.placesById) {
    const mediaRecord = findBundleMediaById(archive.bundle, item.id);
    const candidateIds = collectCandidatePlaceIds(item, mediaRecord, archive.eventsById);
    for (const placeId of candidateIds) {
      const place = archive.placesById.get(placeId);
      if (place && isValidLatLng(place.lat, place.lng)) {
        resolvedPlace = place;
        break;
      }
    }
  }

  if (!resolvedPlace) {
    return null;
  }

  const name = resolvedPlace.name.trim();
  const regionLabel = derivePlaceRegionLabel(resolvedPlace, archive?.placesById);
  const formattedCoords = formatGeoCoordinates(resolvedPlace.lat, resolvedPlace.lng);
  const point = projectLatLngToMiniMap(resolvedPlace.lat, resolvedPlace.lng);
  const slug = resolvedPlace.slug?.trim() || null;
  const placePath = slug ? `/place/${encodeURIComponent(slug)}` : null;
  const mapPath = slug ? `/map?place=${encodeURIComponent(slug)}` : '/map';
  const ariaPlace = regionLabel ? `${name}, ${regionLabel}` : name;

  return {
    name,
    regionLabel,
    lat: resolvedPlace.lat,
    lng: resolvedPlace.lng,
    formattedCoords,
    point,
    placePath,
    mapPath,
    ariaLabel: `Offline location map showing ${ariaPlace} at ${formattedCoords}`,
  };
}

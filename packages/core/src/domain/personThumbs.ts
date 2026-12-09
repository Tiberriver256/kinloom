import type { ArchiveBundle } from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';

const MEDIA_THUMB_PRIORITY: Readonly<Record<string, number>> = {
  portrait: 0,
  family_photo: 1,
};

/**
 * Pick the best photographic avatar thumbnail per person across explicit `thumb_url`/`portrait_url`
 * and linked `portrait` / `family_photo` media (supports both `person_id` and `person_ids[]`).
 * Non-portrait media (`milestone`, `headstone`, `record_scan`, `document_scan`, video, audio) are excluded.
 */
export function buildPersonThumbMap(bundle: ArchiveBundle): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of bundle.people) {
    const portrait = p.thumb_url || p.portrait_url;
    if (portrait) {
      map.set(p.id, portrait);
    }
  }
  const media = bundle.media;
  if (!media || media.length === 0) {
    return map;
  }
  const bestRank = new Map<string, number>();
  for (const item of media) {
    const rank = MEDIA_THUMB_PRIORITY[item.kind];
    if (rank === undefined) {
      continue;
    }
    for (const pid of getMediaPersonIds(item)) {
      if (map.has(pid) && !bestRank.has(pid)) {
        continue;
      }
      const prev = bestRank.get(pid);
      if (prev === undefined || rank < prev) {
        bestRank.set(pid, rank);
        map.set(pid, item.thumb_file || item.file);
      }
    }
  }
  return map;
}

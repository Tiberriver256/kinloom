import { filterMediaForPrivacy } from '../privacy.js';
import type { ArchiveEvent, MediaItem, Person } from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';
import { cloneMedia } from './snapshot.js';
import { ALLOWED_MANUAL_MEDIA_KINDS, type CompiledMediaOverlay, EVENT_HERO_MEDIA_KINDS } from './types.js';

export function compileAndAttachMedia(params: {
  compiledPeople: Person[];
  sortedEvents: ArchiveEvent[];
  peopleById: ReadonlyMap<string, Person>;
  eventsById: ReadonlyMap<string, ArchiveEvent>;
  livingIds: ReadonlySet<string>;
  stripLivingPortraits: boolean;
  compiledMediaOverlay?: CompiledMediaOverlay | null | undefined;
  media?: readonly MediaItem[] | undefined;
  resolveThumbUrl?: ((mediaUrl: string | null | undefined) => string | undefined) | undefined;
  mediaExists?: ((fileUrl: string) => boolean) | undefined;
}): MediaItem[] {
  const {
    compiledPeople,
    sortedEvents,
    peopleById,
    eventsById,
    livingIds,
    stripLivingPortraits,
    compiledMediaOverlay,
    media,
    resolveThumbUrl,
    mediaExists,
  } = params;

  // Fast path when neither legacy compiledMediaOverlay nor custom thumb/file hooks are present.
  if (!compiledMediaOverlay && !resolveThumbUrl && !mediaExists) {
    if (!media || media.length === 0) {
      if (stripLivingPortraits && livingIds.size > 0) {
        for (const person of compiledPeople) {
          if (person.is_living) {
            person.portrait_url = null;
            person.thumb_url = null;
            person.media_count = 0;
          }
        }
      }
      return [];
    }

    const finalMedia: MediaItem[] = [];
    const seenMediaIds = new Set<string>();
    const mediaCounts = new Map<string, number>();
    const portraitFromMedia = new Map<string, string>();
    const eventPhotoFromMedia = new Map<string, MediaItem>();

    for (let i = 0; i < media.length; i += 1) {
      const item = media[i];
      if (!item || !ALLOWED_MANUAL_MEDIA_KINDS.has(item.kind) || !item.file || seenMediaIds.has(item.id)) {
        continue;
      }
      seenMediaIds.add(item.id);

      const rawPids = item.person_ids;
      const singlePid =
        item.person_id &&
        (!rawPids || rawPids.length === 0 || (rawPids.length === 1 && rawPids[0] === item.person_id))
          ? item.person_id
          : !item.person_id && rawPids && rawPids.length === 1 && rawPids[0]
            ? rawPids[0]
            : null;
      const personIds = singlePid === null ? getMediaPersonIds(item) : null;

      if (singlePid !== null) {
        const person = peopleById.get(singlePid);
        if (!person || (stripLivingPortraits && person.is_living)) {
          continue;
        }
      } else if (personIds) {
        let blocked = false;
        for (let j = 0; j < personIds.length; j += 1) {
          const pid = personIds[j];
          const person = pid ? peopleById.get(pid) : undefined;
          if (!person || (stripLivingPortraits && person.is_living)) {
            blocked = true;
            break;
          }
        }
        if (blocked) {
          continue;
        }
      }

      if (stripLivingPortraits && item.event_id) {
        const ev = eventsById.get(item.event_id);
        if (ev) {
          let evBlocked = false;
          for (let j = 0; j < ev.participants.length; j += 1) {
            const pt = ev.participants[j];
            if (pt && livingIds.has(pt.person_id)) {
              evBlocked = true;
              break;
            }
          }
          if (evBlocked) {
            continue;
          }
        }
      }

      const clone = cloneMedia(item);
      if (clone.person_id) {
        const target = peopleById.get(clone.person_id);
        if (target) {
          if (target.full_name) {
            clone.person_name = target.full_name;
          }
          if (target.slug) {
            clone.person_slug = target.slug;
          }
        }
      }
      finalMedia.push(clone);

      if (singlePid !== null) {
        mediaCounts.set(singlePid, (mediaCounts.get(singlePid) ?? 0) + 1);
        if (clone.kind === 'portrait' && !portraitFromMedia.has(singlePid)) {
          portraitFromMedia.set(singlePid, clone.file);
        }
      } else if (personIds) {
        for (let j = 0; j < personIds.length; j += 1) {
          const pid = personIds[j];
          if (!pid) {
            continue;
          }
          mediaCounts.set(pid, (mediaCounts.get(pid) ?? 0) + 1);
          if (clone.kind === 'portrait' && !portraitFromMedia.has(pid)) {
            portraitFromMedia.set(pid, clone.file);
          }
        }
      }
      if (
        clone.event_id &&
        EVENT_HERO_MEDIA_KINDS.has(clone.kind) &&
        !eventPhotoFromMedia.has(clone.event_id)
      ) {
        eventPhotoFromMedia.set(clone.event_id, clone);
      }
    }

    for (let i = 0; i < compiledPeople.length; i += 1) {
      const person = compiledPeople[i];
      if (!person) {
        continue;
      }
      if (person.is_living && stripLivingPortraits) {
        person.portrait_url = null;
        person.thumb_url = null;
        person.media_count = 0;
        continue;
      }
      if (!person.portrait_url) {
        const mediaPortrait = portraitFromMedia.get(person.id);
        if (mediaPortrait) {
          person.portrait_url = mediaPortrait;
        }
      }
      person.media_count = mediaCounts.get(person.id) ?? 0;
    }

    if (eventPhotoFromMedia.size > 0) {
      const hasLivingSet = livingIds.size > 0;
      if (eventsById.size > 0) {
        for (const [eventId, mediaPhoto] of eventPhotoFromMedia) {
          const ev = eventsById.get(eventId);
          if (!ev || ev.photo_url) {
            continue;
          }
          if (hasLivingSet && stripLivingPortraits) {
            let hasLiving = false;
            for (let j = 0; j < ev.participants.length; j += 1) {
              const pt = ev.participants[j];
              if (pt && livingIds.has(pt.person_id)) {
                hasLiving = true;
                break;
              }
            }
            if (hasLiving) {
              continue;
            }
          }
          ev.photo_url = mediaPhoto.file;
          if (mediaPhoto.caption) {
            ev.photo_placeholder_caption = mediaPhoto.caption;
          }
        }
      } else {
        for (let i = 0; i < sortedEvents.length; i += 1) {
          const ev = sortedEvents[i];
          if (!ev || ev.photo_url) {
            continue;
          }
          const mediaPhoto = eventPhotoFromMedia.get(ev.id);
          if (!mediaPhoto) {
            continue;
          }
          if (hasLivingSet && stripLivingPortraits) {
            let hasLiving = false;
            for (let j = 0; j < ev.participants.length; j += 1) {
              const pt = ev.participants[j];
              if (pt && livingIds.has(pt.person_id)) {
                hasLiving = true;
                break;
              }
            }
            if (hasLiving) {
              continue;
            }
          }
          ev.photo_url = mediaPhoto.file;
          if (mediaPhoto.caption) {
            ev.photo_placeholder_caption = mediaPhoto.caption;
          }
        }
      }
    }

    return finalMedia;
  }

  const mergedMedia: MediaItem[] = [];
  const seenMediaIds = new Set<string>();
  const compiledPortraitByPerson = new Map<string, string>();
  const compiledPhotoByEvent = new Map<string, string>();
  const captionByFile = new Map<string, string>();

  if (compiledMediaOverlay) {
    for (const item of compiledMediaOverlay.media ?? []) {
      if (mediaExists && item.file.startsWith('/media/') && !mediaExists(item.file)) {
        continue;
      }
      const clone = cloneMedia(item);
      mergedMedia.push(clone);
      if (clone.id) {
        seenMediaIds.add(clone.id);
      }
      if (clone.file && clone.caption && !captionByFile.has(clone.file)) {
        captionByFile.set(clone.file, clone.caption);
      }
    }
    for (const p of compiledMediaOverlay.people ?? []) {
      if (p.id && p.portrait_url) {
        compiledPortraitByPerson.set(p.id, p.portrait_url);
      }
    }
    for (const ev of compiledMediaOverlay.events ?? []) {
      if (ev.id && ev.photo_url) {
        compiledPhotoByEvent.set(ev.id, ev.photo_url);
      }
    }
  }

  for (const item of media ?? []) {
    if (!ALLOWED_MANUAL_MEDIA_KINDS.has(item.kind) || !item.file) {
      continue;
    }
    if (seenMediaIds.has(item.id)) {
      continue;
    }
    if (mediaExists && item.file.startsWith('/media/') && !mediaExists(item.file)) {
      continue;
    }
    const clone = cloneMedia(item);
    mergedMedia.push(clone);
    seenMediaIds.add(clone.id);
    if (clone.file && clone.caption && !captionByFile.has(clone.file)) {
      captionByFile.set(clone.file, clone.caption);
    }
  }

  const finalMedia = filterMediaForPrivacy(mergedMedia, peopleById, eventsById, {
    cloneInputs: false,
    stripLivingPortraits,
  });

  const mediaCounts = new Map<string, number>();
  const portraitFromMedia = new Map<string, string>();
  const eventPhotoFromMedia = new Map<string, { file: string; caption: string }>();
  const overlayMediaIds = compiledMediaOverlay?.media
    ? new Set(compiledMediaOverlay.media.map((m) => m.id).filter(Boolean))
    : null;

  for (const item of finalMedia) {
    if (resolveThumbUrl) {
      const thumb = resolveThumbUrl(item.file);
      if (thumb) {
        item.thumb_file = thumb;
      } else {
        delete item.thumb_file;
      }
    }
    const personIds = getMediaPersonIds(item);
    for (const pid of personIds) {
      mediaCounts.set(pid, (mediaCounts.get(pid) ?? 0) + 1);
      if (item.kind === 'portrait' && !portraitFromMedia.has(pid)) {
        portraitFromMedia.set(pid, item.file);
      }
    }
    if (
      item.event_id &&
      !overlayMediaIds?.has(item.id) &&
      EVENT_HERO_MEDIA_KINDS.has(item.kind) &&
      !eventPhotoFromMedia.has(item.event_id)
    ) {
      eventPhotoFromMedia.set(item.event_id, {
        file: item.file,
        caption: item.caption,
      });
    }
  }

  for (const person of compiledPeople) {
    if (person.is_living && stripLivingPortraits) {
      person.portrait_url = null;
      person.thumb_url = null;
      person.media_count = 0;
      continue;
    }
    if (!person.portrait_url) {
      const overlayPortrait = compiledPortraitByPerson.get(person.id);
      const mediaPortrait = portraitFromMedia.get(person.id);
      if (overlayPortrait) {
        person.portrait_url = overlayPortrait;
      } else if (mediaPortrait) {
        person.portrait_url = mediaPortrait;
      }
    }
    if (resolveThumbUrl) {
      const thumb = resolveThumbUrl(person.portrait_url);
      if (thumb) {
        person.thumb_url = thumb;
      } else {
        delete person.thumb_url;
      }
    }
    person.media_count = mediaCounts.get(person.id) ?? 0;
  }

  const hasLivingSet = livingIds.size > 0;
  for (const ev of sortedEvents) {
    if (ev.photo_url) {
      continue;
    }
    if (hasLivingSet && stripLivingPortraits) {
      let hasLiving = false;
      for (const pt of ev.participants) {
        if (livingIds.has(pt.person_id)) {
          hasLiving = true;
          break;
        }
      }
      if (hasLiving) {
        continue;
      }
    }
    const overlayPhoto = compiledPhotoByEvent.get(ev.id);
    if (overlayPhoto) {
      ev.photo_url = overlayPhoto;
      const caption = captionByFile.get(overlayPhoto);
      if (caption) {
        ev.photo_placeholder_caption = caption;
      }
      continue;
    }
    const mediaPhoto = eventPhotoFromMedia.get(ev.id);
    if (mediaPhoto) {
      ev.photo_url = mediaPhoto.file;
      if (mediaPhoto.caption) {
        ev.photo_placeholder_caption = mediaPhoto.caption;
      }
    }
  }

  return finalMedia;
}

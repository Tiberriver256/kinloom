import type { ArchiveBundle, MediaCallout, MediaItem } from '@kinloom/core';
import {
  findMediaCalloutByKey,
  getMediaPersonIds,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  resolveMediaCalloutKey,
  sanitizeLightboxQueryParam,
} from '@kinloom/core';
import type { LightboxInitialCallout } from '../components/ArchivalLightbox.js';
import { isRedactedLivingPlaceholder } from './archivalTreeModel.js';

/**
 * Checks whether a media item is linked to a living person, a redacted placeholder,
 * or (in public mode) a missing person ID via direct links or `event_id` participants.
 */
export function isMediaItemLivingLinked(
  media: MediaItem | null | undefined,
  bundle: ArchiveBundle | null | undefined
): boolean {
  if (!media) {
    return false;
  }
  if (!bundle) {
    return false;
  }
  const isPublic = bundle.meta.build_mode === 'public';
  const peopleById = new Map(bundle.people.map((person) => [person.id, person]));
  const referencedIds = new Set<string>(getMediaPersonIds(media));
  if (media.event_id) {
    const linkedEvent = bundle.events.find((ev) => ev.id === media.event_id);
    if (linkedEvent) {
      for (const participant of linkedEvent.participants) {
        referencedIds.add(participant.person_id);
      }
    } else if (isPublic) {
      return true;
    }
  }
  for (const pid of referencedIds) {
    const person = peopleById.get(pid);
    if (!person) {
      if (isPublic) {
        return true;
      }
      continue;
    }
    if (person.is_living || isRedactedLivingPlaceholder(person)) {
      return true;
    }
  }
  return false;
}

export function buildInitialCalloutFromUrl(
  itemId: string,
  callouts: readonly MediaCallout[] | undefined,
  rawCalloutParam: string | null | undefined
): LightboxInitialCallout | undefined {
  const sanitizedCallout = sanitizeLightboxQueryParam(rawCalloutParam);
  if (!sanitizedCallout || !callouts || callouts.length === 0) {
    return undefined;
  }
  const resolved = findMediaCalloutByKey(callouts, sanitizedCallout);
  if (!resolved) {
    return undefined;
  }
  return {
    key: `${itemId}:url:${sanitizedCallout}`,
    calloutIndex: resolved.index,
    ...(resolved.callout.id ? { calloutId: resolved.callout.id } : {}),
  };
}

export function resolveCalloutKeyFromInitialCallout(
  callouts: readonly MediaCallout[] | undefined,
  initialCallout: LightboxInitialCallout | undefined
): string | null {
  if (!initialCallout) {
    return null;
  }
  if (initialCallout.calloutId) {
    return sanitizeLightboxQueryParam(initialCallout.calloutId) ?? null;
  }
  if (initialCallout.calloutIndex !== undefined) {
    const callout = callouts?.[initialCallout.calloutIndex];
    if (callout) {
      return resolveMediaCalloutKey(callout, initialCallout.calloutIndex);
    }
    if (initialCallout.calloutIndex >= 0) {
      return String(initialCallout.calloutIndex);
    }
  }
  return null;
}

export function applyLightboxParamsToSearchParams(
  current: URLSearchParams,
  itemId: string | null | undefined,
  calloutKey: string | null | undefined
): URLSearchParams {
  const next = new URLSearchParams(current);
  const safeItem = sanitizeLightboxQueryParam(itemId);
  if (!safeItem) {
    next.delete(LIGHTBOX_ITEM_QUERY_PARAM);
    next.delete(LIGHTBOX_CALLOUT_QUERY_PARAM);
    return next;
  }
  next.set(LIGHTBOX_ITEM_QUERY_PARAM, safeItem);
  const safeCallout = sanitizeLightboxQueryParam(calloutKey);
  if (safeCallout) {
    next.set(LIGHTBOX_CALLOUT_QUERY_PARAM, safeCallout);
  } else {
    next.delete(LIGHTBOX_CALLOUT_QUERY_PARAM);
  }
  return next;
}

export function hasSameLightboxParams(
  current: URLSearchParams,
  itemId: string | null | undefined,
  calloutKey: string | null | undefined
): boolean {
  const safeItem = sanitizeLightboxQueryParam(itemId) ?? null;
  const safeCallout = safeItem ? (sanitizeLightboxQueryParam(calloutKey) ?? null) : null;
  const currentItem = current.get(LIGHTBOX_ITEM_QUERY_PARAM);
  const currentCallout = current.get(LIGHTBOX_CALLOUT_QUERY_PARAM);
  return currentItem === safeItem && currentCallout === safeCallout;
}

export function buildNextLightboxSearchParams(
  prev: URLSearchParams,
  itemId: string | null | undefined,
  calloutKey: string | null | undefined
): URLSearchParams {
  return hasSameLightboxParams(prev, itemId, calloutKey)
    ? prev
    : applyLightboxParamsToSearchParams(prev, itemId, calloutKey);
}

export interface LightboxUrlTransition {
  readonly nextObservedUrlKey: string | null;
  readonly nextPendingSelfUrlKey: string | null;
  readonly shouldHydrate: boolean;
}

export function resolveLightboxUrlTransition(params: {
  readonly currentUrlKey: string | null;
  readonly prevObservedUrlKey: string | null;
  readonly pendingSelfUrlKey: string | null;
  readonly ready: boolean;
}): LightboxUrlTransition | null {
  const { currentUrlKey, prevObservedUrlKey, pendingSelfUrlKey, ready } = params;
  if (currentUrlKey === prevObservedUrlKey || (currentUrlKey !== null && !ready)) {
    return null;
  }
  if (!currentUrlKey) {
    return {
      nextObservedUrlKey: null,
      nextPendingSelfUrlKey: pendingSelfUrlKey,
      shouldHydrate: false,
    };
  }
  return {
    nextObservedUrlKey: currentUrlKey,
    nextPendingSelfUrlKey: null,
    shouldHydrate: currentUrlKey !== pendingSelfUrlKey,
  };
}

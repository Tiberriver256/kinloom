import type { ArchiveBundle, KinloomSiteConfig, Person, Place, SourceRecord } from '@kinloom/core';
import { buildFilteredGedcom7, buildGedcomExportFilename } from '@kinloom/core';

export const PENDING_OBJECT_URL_REVOCATIONS_KEY = Symbol.for('kinloom.pendingObjectUrlRevocations');

type GlobalWithPendingObjectUrlRevocations = typeof globalThis & {
  [PENDING_OBJECT_URL_REVOCATIONS_KEY]?: Set<number>;
};

function getPendingObjectUrlRevocations(): Set<number> {
  const host = globalThis as GlobalWithPendingObjectUrlRevocations;
  let pending = host[PENDING_OBJECT_URL_REVOCATIONS_KEY];
  if (!pending) {
    pending = new Set<number>();
    host[PENDING_OBJECT_URL_REVOCATIONS_KEY] = pending;
  }
  return pending;
}

/**
 * Schedule deferred revocation of a temporary Blob object URL and track the
 * timer handle so jsdom test teardown can cancel pending revocations before
 * subsequent tests spy on URL.revokeObjectURL in shared-worker runs.
 */
export function scheduleObjectUrlRevocation(url: string, delayMs = 1000): void {
  const pending = getPendingObjectUrlRevocations();
  const timerId = window.setTimeout(() => {
    pending.delete(timerId);
    URL.revokeObjectURL(url);
  }, delayMs);
  pending.add(timerId);
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  /* react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke -- revoked asynchronously via tracked scheduleObjectUrlRevocation(url) */
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    scheduleObjectUrlRevocation(url);
  }
}

export function triggerTextDownload(
  filename: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function triggerPersonGedcomDownload(params: {
  readonly person: Person;
  readonly bundle: ArchiveBundle;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly sourcesById: ReadonlyMap<string, SourceRecord>;
  readonly siteConfig: KinloomSiteConfig;
}): void {
  const gedcomText = buildFilteredGedcom7({
    people: [params.person],
    bundle: params.bundle,
    placesById: params.placesById,
    sourcesById: params.sourcesById,
    siteConfig: params.siteConfig,
    filterDescription: `Person Profile: ${params.person.full_name}`,
  });
  const filename = buildGedcomExportFilename({
    familySlug: params.person.slug,
    lineageFilter: 'all',
    selectedEra: 'all',
    onlyWithMedia: false,
    query: '',
    sortBy: 'featured',
    count: 1,
  });
  triggerTextDownload(filename, gedcomText, 'text/vnd.familysearch.gedcom;charset=utf-8');
}

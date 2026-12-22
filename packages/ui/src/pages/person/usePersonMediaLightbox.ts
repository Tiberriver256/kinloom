import type { MediaItem } from '@kinloom/core';

export function isDocumentScanMediaKind(kind: MediaItem['kind']): boolean {
  return kind === 'record_scan' || kind === 'document_scan';
}

export function isZoomableImageMedia(media: MediaItem): boolean {
  if (media.kind === 'video_story' || media.kind === 'audio_oral_history') {
    return false;
  }
  return !media.file.trim().toLowerCase().endsWith('.pdf');
}

export function formatMediaDateEdtf(raw: string): string {
  return raw.trim().replace(/\//g, '–');
}

export type NarrativeAudioDownloadKind = 'biography' | 'family_story' | 'research_note' | 'memoir';

export interface NarrativeAudioDownloadInput {
  readonly src: string;
  readonly narrativeSlug?: string | null;
  readonly narrativeTitle: string;
  readonly narrativeKind: NarrativeAudioDownloadKind;
  readonly personSlug?: string | null;
}

export interface NarrativeAudioDownloadDescriptor {
  readonly href: string;
  readonly filename: string;
  readonly extension: string;
  readonly formatLabel: string;
}

const KNOWN_AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac', 'opus', 'webm']);
const DEFAULT_AUDIO_EXTENSION = 'mp3';
const DEFAULT_FILENAME_STEM = 'narrative-audio';
const MAX_FILENAME_STEM_LENGTH = 80;

function trimEdgeDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 45) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 45) {
    end -= 1;
  }
  return value.slice(start, end);
}

export function sanitizeAudioFilenameStem(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  const normalized = trimEdgeDashes(
    raw
      .normalize('NFKD')
      .replaceAll(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
  );
  if (normalized.length <= MAX_FILENAME_STEM_LENGTH) {
    return normalized;
  }
  return trimEdgeDashes(normalized.slice(0, MAX_FILENAME_STEM_LENGTH));
}

export function extractAudioExtension(src: string): string {
  const withoutQueryOrHash = (src.trim().split(/[?#]/, 1)[0] ?? '').trim();
  const lastSegment = withoutQueryOrHash.split('/').pop() ?? '';
  const match = /\.([a-zA-Z0-9]{2,5})$/.exec(lastSegment);
  if (!match) {
    return DEFAULT_AUDIO_EXTENSION;
  }
  const ext = (match[1] ?? '').toLowerCase();
  return KNOWN_AUDIO_EXTENSIONS.has(ext) ? ext : DEFAULT_AUDIO_EXTENSION;
}

function resolveDownloadStem(input: NarrativeAudioDownloadInput): string {
  const narrativeSlugStem = sanitizeAudioFilenameStem(input.narrativeSlug);
  if (narrativeSlugStem) {
    return narrativeSlugStem;
  }
  const personSlugStem = sanitizeAudioFilenameStem(input.personSlug);
  if (input.narrativeKind === 'biography' && personSlugStem) {
    if (personSlugStem.endsWith('-biography')) {
      return personSlugStem;
    }
    const suffix = '-biography';
    const maxPrefix = MAX_FILENAME_STEM_LENGTH - suffix.length;
    const prefix = trimEdgeDashes(personSlugStem.slice(0, maxPrefix));
    return prefix ? `${prefix}${suffix}` : 'biography';
  }
  const titleStem = sanitizeAudioFilenameStem(input.narrativeTitle);
  if (titleStem) {
    return titleStem;
  }
  if (personSlugStem) {
    return personSlugStem;
  }
  return DEFAULT_FILENAME_STEM;
}

function isServerMediaPathname(pathname: string): boolean {
  return pathname.startsWith('/media/') && pathname.length > '/media/'.length;
}

export function buildMediaDownloadHref(src: string, filename: string): string {
  const trimmed = src.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      if (!isServerMediaPathname(parsed.pathname)) {
        return trimmed;
      }
      parsed.searchParams.set('download', '1');
      parsed.searchParams.set('filename', filename);
      return parsed.toString();
    } catch {
      return trimmed;
    }
  }
  if (trimmed.startsWith('/media/')) {
    try {
      const parsed = new URL(trimmed, 'https://kinloom.invalid');
      if (!isServerMediaPathname(parsed.pathname)) {
        return trimmed;
      }
      parsed.searchParams.set('download', '1');
      parsed.searchParams.set('filename', filename);
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function buildNarrativeAudioDownload(
  input: NarrativeAudioDownloadInput
): NarrativeAudioDownloadDescriptor {
  const extension = extractAudioExtension(input.src);
  const stem = resolveDownloadStem(input);
  const filename = `${stem}.${extension}`;
  return {
    href: buildMediaDownloadHref(input.src, filename),
    filename,
    extension,
    formatLabel: extension.toUpperCase(),
  };
}

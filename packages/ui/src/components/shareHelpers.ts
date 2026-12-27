/**
 * Cross-browser sharing, honest 3-tier clipboard copy, URL middle-truncation, and privacy-safe copy helpers.
 */
import { joinPwaBasePath } from '@kinloom/core';

export interface SharePayload {
  readonly title: string;
  readonly text?: string | undefined;
  readonly url?: string | undefined;
  readonly files?: readonly File[] | undefined;
}

export type NativeShareOutcome = 'shared' | 'cancelled' | 'unsupported';

export function canUseNativeShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export function canNativeSharePngFiles(): boolean {
  if (!canUseNativeShare() || typeof navigator.canShare !== 'function' || typeof File !== 'function') {
    return false;
  }
  try {
    const probe = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'kinloom-card.png', {
      type: 'image/png',
    });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function triggerObjectUrlDownload(objectUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

export function isCoarsePointerMobile(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
}

export function isIosUserAgent(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /iPad|iPhone|iPod/i.test(navigator.userAgent);
}

/**
 * Middle-truncates long invite or deep-link URLs with a single Unicode horizontal ellipsis (`…`, U+2026)
 * so both the origin/host and the trailing invite token or `?next=` target remain legible at a glance.
 */
export function middleTruncateUrl(url: string, maxChars = 46): string {
  const clean = url.trim();
  if (clean.length <= maxChars || maxChars < 12) {
    return clean;
  }
  const headLen = Math.ceil((maxChars - 1) * 0.56);
  const tailLen = Math.max(8, maxChars - 1 - headLen);
  return `${clean.slice(0, headLen)}…${clean.slice(clean.length - tailLen)}`;
}

/**
 * Invokes the native Web Share API synchronously inside a user gesture.
 * Swallows AbortError (user cancelled the sheet) silently.
 */
export async function triggerNativeShare(payload: SharePayload): Promise<NativeShareOutcome> {
  if (!canUseNativeShare()) {
    return 'unsupported';
  }
  const shareData: ShareData = {
    title: payload.title,
    ...(payload.text !== undefined ? { text: payload.text } : {}),
    ...(payload.url !== undefined ? { url: payload.url } : {}),
    ...(payload.files && payload.files.length > 0 ? { files: [...payload.files] } : {}),
  };
  try {
    if (typeof navigator.canShare === 'function' && !navigator.canShare(shareData)) {
      return 'unsupported';
    }
    await navigator.share(shareData);
    return 'shared';
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return 'cancelled';
    }
    return 'unsupported';
  }
}

/**
 * Honest 3-tier clipboard copy:
 * 1. navigator.clipboard.writeText
 * 2. Off-screen readOnly textarea + document.execCommand('copy')
 * 3. Returns false so the UI reveals a selectable input instead of claiming "Copied".
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      textarea.style.fontSize = '16px';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const ok = document.execCommand('copy');
      textarea.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }
  return false;
}

/** Uses encodeURIComponent (never URLSearchParams) so mail clients do not render '+' for spaces. */
export function buildMailtoUrl(subject: string, body: string): string {
  const crlfBody = body.replace(/\r?\n/g, '\r\n');
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(crlfBody)}`;
}

/** Uses iOS-safe sms:&body= or Android sms:?body= with encodeURIComponent. */
export function buildSmsUrl(body: string): string {
  const sep = isIosUserAgent() ? '&' : '?';
  return `sms:${sep}body=${encodeURIComponent(body)}`;
}

export type ShareContentKind =
  | 'portrait'
  | 'photo'
  | 'document'
  | 'kinship'
  | 'map'
  | 'tree'
  | 'fan'
  | 'book'
  | 'person'
  | 'place'
  | 'story'
  | 'recipe'
  | 'episode'
  | 'podcast'
  | 'page';

interface ShareKindCopySpec {
  readonly modalTitle: string;
  readonly objectPhrase: string;
  readonly actionPhrase: string;
}

const SHARE_KIND_COPY: Readonly<Record<ShareContentKind, ShareKindCopySpec>> = {
  portrait: {
    modalTitle: 'Share portrait',
    objectPhrase: 'this portrait',
    actionPhrase: 'view this portrait',
  },
  photo: {
    modalTitle: 'Share photo',
    objectPhrase: 'this photo',
    actionPhrase: 'view this photo',
  },
  document: {
    modalTitle: 'Share document',
    objectPhrase: 'this document',
    actionPhrase: 'inspect this document',
  },
  kinship: {
    modalTitle: 'Share kinship connection',
    objectPhrase: 'this relationship path',
    actionPhrase: 'view this relationship path',
  },
  map: {
    modalTitle: 'Share migration map',
    objectPhrase: 'this map',
    actionPhrase: 'explore this map',
  },
  tree: {
    modalTitle: 'Share family tree',
    objectPhrase: 'this family tree',
    actionPhrase: 'explore this family tree',
  },
  fan: {
    modalTitle: 'Share ancestor fan chart',
    objectPhrase: 'this ancestor fan chart',
    actionPhrase: 'explore this ancestor fan chart',
  },
  book: {
    modalTitle: 'Share family book',
    objectPhrase: 'this family book',
    actionPhrase: 'read this family book',
  },
  person: {
    modalTitle: 'Share profile',
    objectPhrase: 'this profile',
    actionPhrase: 'view this profile',
  },
  place: {
    modalTitle: 'Share place',
    objectPhrase: 'this place',
    actionPhrase: 'explore this place',
  },
  story: {
    modalTitle: 'Share story',
    objectPhrase: 'this story',
    actionPhrase: 'read this story',
  },
  recipe: {
    modalTitle: 'Share recipe',
    objectPhrase: 'this recipe',
    actionPhrase: 'view this recipe',
  },
  episode: {
    modalTitle: 'Share episode',
    objectPhrase: 'this episode',
    actionPhrase: 'listen to this episode',
  },
  podcast: {
    modalTitle: 'Share podcast',
    objectPhrase: 'this podcast',
    actionPhrase: 'listen to this podcast',
  },
  page: {
    modalTitle: 'Share this page',
    objectPhrase: 'this page',
    actionPhrase: 'view this page',
  },
};

/**
 * Formats a concise, grammatical noun phrase for sharing a kinship discovery
 * (e.g. "Abraham Lincoln (1744) & Abraham Lincoln (Grandparent)").
 */
export function formatKinshipShareSubject(
  personAName: string,
  personBName: string,
  relationshipLabel?: string | null
): string {
  const pair = `${personAName.trim()} & ${personBName.trim()}`;
  const cleanRel =
    relationshipLabel
      ?.trim()
      .replace(/\s+of$/i, '')
      .trim() ?? '';
  return cleanRel ? `${pair} (${cleanRel})` : pair;
}

export interface ShareCopyResult {
  readonly modalTitle: string;
  readonly modalSubtitle: string;
  readonly modalSubject: string | null;
  readonly objectPhrase: string;
  readonly nativeTitle: string;
  readonly messageText: string;
  readonly emailSubject: string;
  readonly emailBody: string;
}

export function buildShareCopy(params: {
  readonly archiveTitle: string;
  readonly mode: 'archive' | 'page';
  readonly kind?: ShareContentKind | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
  readonly isPrivate: boolean;
  readonly includeInvite: boolean;
  readonly hasAccessDetails?: boolean | undefined;
  readonly url: string;
}): ShareCopyResult {
  const archive = params.archiveTitle.trim() || 'Family Archive';
  const safePageTitle = !params.isLiving && params.pageTitle?.trim() ? params.pageTitle.trim() : null;

  const requiresAccountSignIn = params.isPrivate && !params.includeInvite;
  const hasAccessDetails = Boolean(params.hasAccessDetails);

  if (params.mode === 'archive') {
    const modalTitle =
      params.isPrivate && params.includeInvite ? `Invite family to ${archive}` : `Share ${archive}`;
    const modalSubtitle =
      params.isPrivate && params.includeInvite
        ? 'Send a private guest link so relatives can open the archive right away — no password or account needed.'
        : requiresAccountSignIn
          ? hasAccessDetails
            ? 'Send a direct link to this private archive.'
            : 'Send a direct link to this private archive. Recipients must sign in with an existing family account.'
          : 'Send a link so family can explore our stories, photos, and family tree.';
    const intro =
      params.isPrivate && params.includeInvite
        ? `Thought you’d enjoy seeing our ${archive} — lots of photos and family stories in here. Open it as a guest right away, no account or password needed:`
        : requiresAccountSignIn
          ? `Thought you’d enjoy seeing our ${archive} — sign in with your family account to open it:`
          : `Thought you’d enjoy seeing our ${archive} — lots of photos and family stories in here:`;
    const accountNote = requiresAccountSignIn
      ? '\n\nNote: This archive is private, so you’ll need to sign in with an existing family account.'
      : '';
    return {
      modalTitle,
      modalSubtitle,
      modalSubject: null,
      objectPhrase: 'this archive',
      nativeTitle: archive,
      messageText: `${intro}\n${params.url}`,
      emailSubject: `Our ${archive}`,
      emailBody: `Hi,\n\n${intro}\n\n${params.url}${accountNote}`,
    };
  }

  const effectiveKind: ShareContentKind = params.isLiving ? 'page' : (params.kind ?? 'page');
  const spec = SHARE_KIND_COPY[effectiveKind];

  const modalTitle = spec.modalTitle;
  const modalSubtitle =
    params.isPrivate && params.includeInvite
      ? hasAccessDetails
        ? `Send a private guest link to ${spec.objectPhrase}.`
        : `Send a private guest link to ${spec.objectPhrase} — they can open it right away without an account or password.`
      : requiresAccountSignIn
        ? hasAccessDetails
          ? `Send a direct link to ${spec.objectPhrase}.`
          : `Send a direct link to ${spec.objectPhrase}. Recipients must sign in with an existing family account.`
        : `Send a direct link so family can ${spec.actionPhrase}.`;

  const intro = requiresAccountSignIn
    ? safePageTitle
      ? `Thought you’d like seeing ${safePageTitle} in our ${archive} (sign in with your family account to open it):`
      : `I wanted to share a page from our ${archive} with you (sign in with your family account to open it):`
    : safePageTitle
      ? `Thought you’d like seeing ${safePageTitle} in our ${archive}:`
      : `I wanted to share a page from our ${archive} with you:`;
  const inviteNote =
    params.isPrivate && params.includeInvite
      ? '\n\nOpen as a guest right away — no account or password needed.'
      : requiresAccountSignIn
        ? '\n\nNote: This archive is private, so you’ll need to sign in with an existing family account.'
        : '';

  return {
    modalTitle,
    modalSubtitle,
    modalSubject: safePageTitle,
    objectPhrase: spec.objectPhrase,
    nativeTitle: safePageTitle ? `${safePageTitle} — ${archive}` : archive,
    messageText: `${intro}\n${params.url}`,
    emailSubject: safePageTitle ? `${safePageTitle} — ${archive}` : `A page from our ${archive}`,
    emailBody: `Hi,\n\n${intro}\n\n${params.url}${inviteNote}`,
  };
}

export type AudioShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed';

/**
 * Builds a clean, token-free relative target path (`<canonicalPath>?audio=<slugOrId>&t=<integerSeconds>`)
 * suitable for passing to `ShareInviteModal` / `SharePageButton`.
 * Strips any existing `?token=` or `?og=` parameters.
 */
export function buildNarrativeAudioTargetPath(params: {
  readonly track: {
    readonly narrativeSlug?: string | null;
    readonly narrativeId: string;
    readonly personSlug: string | null;
  };
  readonly currentTimeSeconds: number;
  readonly pathname?: string | undefined;
  readonly canonicalPath?: string | undefined;
}): string {
  const basePath = params.canonicalPath?.trim()
    ? params.canonicalPath.trim()
    : params.track.personSlug
      ? `/person/${encodeURIComponent(params.track.personSlug)}`
      : params.pathname?.trim() || '/';
  const parsed = new URL(basePath, 'https://kinloom.local');
  parsed.searchParams.delete('token');
  parsed.searchParams.delete('og');
  const audioId = params.track.narrativeSlug?.trim() || params.track.narrativeId;
  const safeSeconds =
    Number.isFinite(params.currentTimeSeconds) && params.currentTimeSeconds > 0
      ? Math.floor(params.currentTimeSeconds)
      : 0;
  parsed.searchParams.set('audio', audioId);
  parsed.searchParams.set('t', String(safeSeconds));
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/**
 * Extracts `?audio=` presence and positive integer `?t=` seconds from a relative share target path.
 */
export function parseAudioTimestampFromPath(targetPath?: string): {
  readonly hasAudio: boolean;
  readonly timestampSeconds: number;
} {
  if (!targetPath) {
    return { hasAudio: false, timestampSeconds: 0 };
  }
  try {
    const parsed = new URL(targetPath, 'https://kinloom.local');
    const audio = parsed.searchParams.get('audio')?.trim();
    if (!audio) {
      return { hasAudio: false, timestampSeconds: 0 };
    }
    const rawT = parsed.searchParams.get('t')?.trim();
    const num = rawT ? Number(rawT) : 0;
    const timestampSeconds = Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
    return { hasAudio: true, timestampSeconds };
  } catch {
    return { hasAudio: false, timestampSeconds: 0 };
  }
}

/**
 * Returns `targetPath` with `?t=` preserved when `includeTimestamp` is true, or omitted when false.
 */
export function applyAudioTimestampToggle(
  targetPath: string | undefined,
  includeTimestamp: boolean
): string | undefined {
  if (!targetPath || includeTimestamp) {
    return targetPath;
  }
  try {
    const parsed = new URL(targetPath, 'https://kinloom.local');
    parsed.searchParams.delete('t');
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return targetPath;
  }
}

/**
 * Builds a clean, token-free share URL containing `?audio=<slugOrId>&t=<integerSeconds>`.
 * Never includes `?token=` or personal feed credentials.
 */
export function buildNarrativeAudioShareUrl(params: {
  readonly track: {
    readonly narrativeSlug?: string | null;
    readonly narrativeId: string;
    readonly personSlug: string | null;
  };
  readonly currentTimeSeconds: number;
  readonly origin: string;
  readonly pathname: string;
  readonly baseUrl?: string | undefined;
  readonly canonicalPath?: string | undefined;
}): string {
  const cleanOrigin = params.origin.trim() || 'https://archive.example.org';
  const targetPath = params.canonicalPath
    ? joinPwaBasePath(params.baseUrl ?? '/', params.canonicalPath)
    : params.track.personSlug
      ? joinPwaBasePath(params.baseUrl ?? '/', `/person/${encodeURIComponent(params.track.personSlug)}`)
      : params.pathname || '/';
  const url = new URL(targetPath, cleanOrigin);
  const audioId = params.track.narrativeSlug?.trim() || params.track.narrativeId;
  const safeSeconds =
    Number.isFinite(params.currentTimeSeconds) && params.currentTimeSeconds > 0
      ? Math.floor(params.currentTimeSeconds)
      : 0;
  url.searchParams.set('audio', audioId);
  url.searchParams.set('t', String(safeSeconds));
  return url.toString();
}

/**
 * Builds the canonical, token-free `/podcast` showcase URL.
 * Never includes `?token=` or personal feed credentials.
 */
export function buildPodcastShowcaseUrl(params: {
  readonly origin: string;
  readonly baseUrl?: string | undefined;
}): string {
  const cleanOrigin = params.origin.trim() || 'https://archive.example.org';
  const podcastPath = joinPwaBasePath(params.baseUrl ?? '/', '/podcast');
  return new URL(podcastPath, cleanOrigin).toString();
}

/**
 * Invokes the native Web Share API when supported and falls back to 3-tier clipboard copy.
 */
export async function shareOrCopyLink(
  payload: SharePayload & { readonly url: string }
): Promise<AudioShareOutcome> {
  const nativeOutcome = await triggerNativeShare(payload);
  if (nativeOutcome === 'shared' || nativeOutcome === 'cancelled') {
    return nativeOutcome;
  }
  const copied = await copyToClipboard(payload.url);
  return copied ? 'copied' : 'failed';
}

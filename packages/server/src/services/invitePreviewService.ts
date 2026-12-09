import {
  type AccessControlStore,
  type Clock,
  type EntityReadStore,
  formatDeceasedLifespan,
  type InviteRecord,
  isInviteActive,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type MediaStore,
  type OgImageRasterizer,
  type Place,
  parseEntityPayload,
  type RawPerson,
  renderOgCardSvg,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { readStreamToBytes, sha256Hex } from '../crypto.js';
import { signInviteOgCapabilityToken, verifyInviteOgCapabilityToken } from '../http/session.js';
import { sanitizeNextPath } from './authService.js';

export const INVITE_OG_CAPABILITY_TTL_SECONDS = 5 * 60;
export const MAX_OG_PORTRAIT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_OG_RASTERIZE_TIMEOUT_MS = 3000;

const ALLOWED_PORTRAIT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const SAFE_MEDIA_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

export type InvitePreviewTarget =
  | { readonly kind: 'person'; readonly slug: string }
  | { readonly kind: 'place'; readonly slug: string }
  | { readonly kind: 'site' };

export interface ResolvedInvitePreviewMetadata {
  readonly title: string;
  readonly description: string;
  readonly ogType: 'website' | 'profile' | 'article';
  readonly imageAlt: string;
  readonly targetKey: string;
  readonly redacted: boolean;
}

export interface InvitePreviewServiceDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly repository: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug'> &
    Pick<AccessControlStore, 'listInvites'>;
  readonly mediaStore: Pick<MediaStore, 'head' | 'get'>;
  readonly clock: Clock;
  readonly sessionSecret: string;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly capabilityTtlSeconds?: number | undefined;
  readonly rasterizeTimeoutMs?: number | undefined;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j] ?? 0);
    }
  }
  return btoa(binary);
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseInvitePreviewTarget(rawNextPath: string | null | undefined): InvitePreviewTarget {
  const safePath = sanitizeNextPath(rawNextPath);
  const pathname = safePath.split(/[?#]/, 1)[0] ?? '/';
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'person' && segments[1]) {
    return { kind: 'person', slug: decodePathSegment(segments[1]) };
  }
  if (segments.length === 2 && segments[0] === 'place' && segments[1]) {
    return { kind: 'place', slug: decodePathSegment(segments[1]) };
  }
  return { kind: 'site' };
}

function resolveMediaStoreKeyFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:')
  ) {
    return null;
  }
  const pathname = trimmed.split(/[?#]/, 1)[0] ?? '';
  const withoutLeadingSlash = pathname.replace(/^\/+/, '');
  if (!withoutLeadingSlash.startsWith('media/') && !withoutLeadingSlash.startsWith('sources/')) {
    return null;
  }
  const parts = withoutLeadingSlash.split('/');
  if (parts.length < 2 || parts.length > 9) {
    return null;
  }
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_MEDIA_SEGMENT_RE.test(seg)) {
      return null;
    }
  }
  return withoutLeadingSlash;
}

function formatInviteMetadataLine(invite: InviteRecord): string {
  const label = invite.label.trim();
  if (!label) {
    return 'Private Invite';
  }
  if (label.toLowerCase().includes('private invite')) {
    return label;
  }
  return `${label} · Private Invite`;
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`OG rasterization timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function buildInviteOgHtmlDocument(params: {
  readonly siteTitle: string;
  readonly title: string;
  readonly description: string;
  readonly ogType: 'website' | 'profile' | 'article';
  readonly imageUrl: string;
  readonly imageAlt: string;
}): string {
  const safeSiteName = escapeHtmlAttr(params.siteTitle || 'Family Archive');
  const safeTitle = escapeHtmlAttr(params.title);
  const safeDesc = escapeHtmlAttr(params.description);
  const safeType = escapeHtmlAttr(params.ogType);
  const safeImage = escapeHtmlAttr(params.imageUrl);
  const safeAlt = escapeHtmlAttr(params.imageAlt);

  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${safeTitle}</title><meta property="og:site_name" content="${safeSiteName}" /><meta property="og:title" content="${safeTitle}" /><meta property="og:description" content="${safeDesc}" /><meta property="og:type" content="${safeType}" /><meta property="og:image" content="${safeImage}" /><meta property="og:image:width" content="${KINLOOM_OG_DIMENSIONS.width}" /><meta property="og:image:height" content="${KINLOOM_OG_DIMENSIONS.height}" /><meta property="og:image:alt" content="${safeAlt}" /><meta name="twitter:card" content="summary_large_image" /><meta name="twitter:title" content="${safeTitle}" /><meta name="twitter:description" content="${safeDesc}" /><meta name="twitter:image" content="${safeImage}" /><meta name="twitter:image:alt" content="${safeAlt}" /><meta name="robots" content="noindex, nofollow" /></head><body><p>${safeTitle}</p></body></html>`;
}

export class InvitePreviewService {
  private readonly siteConfig: KinloomSiteConfig;
  private readonly repository: InvitePreviewServiceDeps['repository'];
  private readonly mediaStore: InvitePreviewServiceDeps['mediaStore'];
  private readonly clock: Clock;
  private readonly sessionSecret: string;
  private readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  private readonly capabilityTtlSeconds: number;
  private readonly rasterizeTimeoutMs: number;

  constructor(deps: InvitePreviewServiceDeps) {
    this.siteConfig = deps.siteConfig;
    this.repository = deps.repository;
    this.mediaStore = deps.mediaStore;
    this.clock = deps.clock;
    this.sessionSecret = deps.sessionSecret;
    this.ogImageRasterizer = deps.ogImageRasterizer;
    this.capabilityTtlSeconds = deps.capabilityTtlSeconds ?? INVITE_OG_CAPABILITY_TTL_SECONDS;
    this.rasterizeTimeoutMs = deps.rasterizeTimeoutMs ?? DEFAULT_OG_RASTERIZE_TIMEOUT_MS;
  }

  private resolveReferenceYear(): number {
    return this.siteConfig.privacy.referenceYear ?? this.clock.currentYear();
  }

  private async loadPersonBySlugOrId(slugOrId: string): Promise<RawPerson | null> {
    const bySlug = this.repository.getEntityBySlug
      ? await this.repository.getEntityBySlug('person', slugOrId)
      : null;
    const row = bySlug ?? (await this.repository.getEntity('person', slugOrId));
    if (!row || row.deleted_at !== null || !('data' in row)) {
      return null;
    }
    return parseEntityPayload('person', row.data);
  }

  private async loadPlaceBySlugOrId(slugOrId: string): Promise<Place | null> {
    const bySlug = this.repository.getEntityBySlug
      ? await this.repository.getEntityBySlug('place', slugOrId)
      : null;
    const row = bySlug ?? (await this.repository.getEntity('place', slugOrId));
    if (!row || row.deleted_at !== null || !('data' in row)) {
      return null;
    }
    return parseEntityPayload('place', row.data);
  }

  private async loadPortraitDataUri(rawUrl: string | null | undefined): Promise<string | undefined> {
    const key = resolveMediaStoreKeyFromUrl(rawUrl);
    if (!key) {
      return undefined;
    }
    try {
      const head = await this.mediaStore.head(key);
      if (!head.exists) {
        return undefined;
      }
      if (head.sizeBytes !== undefined && head.sizeBytes > MAX_OG_PORTRAIT_BYTES) {
        return undefined;
      }
      const object = await this.mediaStore.get(key);
      if (!object) {
        return undefined;
      }
      const normalizedMime = object.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!ALLOWED_PORTRAIT_MIMES.has(normalizedMime)) {
        return undefined;
      }
      if (object.sizeBytes > MAX_OG_PORTRAIT_BYTES) {
        return undefined;
      }
      const bytes =
        object.sizeBytes > 0
          ? await readStreamWithLimit(object.body, MAX_OG_PORTRAIT_BYTES)
          : await readStreamToBytes(object.body);
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_OG_PORTRAIT_BYTES) {
        return undefined;
      }
      return `data:${normalizedMime};base64,${bytesToBase64(bytes)}`;
    } catch {
      return undefined;
    }
  }

  private async findActiveInviteByHash(inviteHash: string): Promise<InviteRecord | null> {
    const invites = await this.repository.listInvites();
    const nowIso = this.clock.nowIso();
    for (const invite of invites) {
      const candidateHash = await sha256Hex(invite.token);
      if (candidateHash === inviteHash) {
        return isInviteActive(invite, nowIso) ? invite : null;
      }
    }
    return null;
  }

  async resolveDestinationMetadata(
    nextPath: string | null | undefined
  ): Promise<ResolvedInvitePreviewMetadata> {
    const spec = resolveBrandSpec(this.siteConfig);
    const siteTitle = spec.title || 'Family Archive';
    const genericTitle = `You're invited to ${siteTitle}`;
    const genericDescription = 'Tap to open our private family archive — no password needed.';
    const target = parseInvitePreviewTarget(nextPath);

    if (target.kind === 'person') {
      const person = await this.loadPersonBySlugOrId(target.slug);
      if (person) {
        const ogMeta = resolveRouteOgMetadata({
          siteConfig: this.siteConfig,
          person,
          referenceYear: this.resolveReferenceYear(),
        });
        if (ogMeta.redacted) {
          return {
            title: genericTitle,
            description: genericDescription,
            ogType: 'website',
            imageAlt: `${siteTitle} — private family archive invitation`,
            targetKey: 'site',
            redacted: true,
          };
        }
        return {
          title: ogMeta.title,
          description: ogMeta.description,
          ogType: ogMeta.ogType,
          imageAlt: ogMeta.imageAlt,
          targetKey: `person:${person.id}`,
          redacted: false,
        };
      }
    }

    if (target.kind === 'place') {
      const place = await this.loadPlaceBySlugOrId(target.slug);
      if (place) {
        const placeTitle = place.full_name.trim() || place.name.trim() || 'Historical Place';
        const description = place.summary?.trim() ? place.summary.trim() : `${placeTitle} in ${siteTitle}.`;
        return {
          title: `${placeTitle} | ${siteTitle}`,
          description,
          ogType: 'article',
          imageAlt: `${placeTitle} — ${siteTitle}`,
          targetKey: `place:${place.id}`,
          redacted: false,
        };
      }
    }

    return {
      title: genericTitle,
      description: genericDescription,
      ogType: 'website',
      imageAlt: `${siteTitle} — private family archive invitation`,
      targetKey: 'site',
      redacted: false,
    };
  }

  buildGenericFallbackHtml(origin: string): string {
    const spec = resolveBrandSpec(this.siteConfig);
    const siteTitle = spec.title || 'Family Archive';
    return buildInviteOgHtmlDocument({
      siteTitle,
      title: `You're invited to ${siteTitle}`,
      description: 'Tap to open our private family archive — no password needed.',
      ogType: 'website',
      imageUrl: `${origin}/og-default.png`,
      imageAlt: `${siteTitle} — private family archive invitation`,
    });
  }

  async buildCrawlerPreviewHtml(params: {
    readonly inviteToken: string;
    readonly nextPath: string | null | undefined;
    readonly origin: string;
  }): Promise<string> {
    const spec = resolveBrandSpec(this.siteConfig);
    const resolved = await this.resolveDestinationMetadata(params.nextPath);
    const inviteHash = await sha256Hex(params.inviteToken);
    const capToken = await signInviteOgCapabilityToken({
      secret: this.sessionSecret,
      clock: this.clock,
      ttlSeconds: this.capabilityTtlSeconds,
      invite_hash: inviteHash,
      target: resolved.targetKey,
    });
    const imageUrl = `${params.origin}/api/og/invite-card.png?cap=${encodeURIComponent(capToken)}`;
    return buildInviteOgHtmlDocument({
      siteTitle: spec.title || 'Family Archive',
      title: resolved.title,
      description: resolved.description,
      ogType: resolved.ogType,
      imageUrl,
      imageAlt: resolved.imageAlt,
    });
  }

  async renderCapabilityCardSvg(
    capToken: string
  ): Promise<{ readonly status: 'invalid' } | { readonly status: 'ok'; readonly svg: string }> {
    const payload = await verifyInviteOgCapabilityToken(this.sessionSecret, capToken, this.clock);
    if (!payload) {
      return { status: 'invalid' };
    }

    const activeInvite = await this.findActiveInviteByHash(payload.invite_hash);
    if (!activeInvite) {
      return { status: 'invalid' };
    }

    const spec = resolveBrandSpec(this.siteConfig);
    const inviteMetaLine = formatInviteMetadataLine(activeInvite);

    if (payload.target.startsWith('person:')) {
      const personId = payload.target.slice('person:'.length);
      const person = personId ? await this.loadPersonBySlugOrId(personId) : null;
      if (person) {
        const ogMeta = resolveRouteOgMetadata({
          siteConfig: this.siteConfig,
          person,
          referenceYear: this.resolveReferenceYear(),
        });
        if (!ogMeta.redacted) {
          const lifespan = formatDeceasedLifespan(person);
          const vignetteDataUri = await this.loadPortraitDataUri(person.portrait_url ?? person.thumb_url);
          const svg = renderOgCardSvg({
            kicker: spec.title,
            title: person.full_name.trim() || 'Historical Person',
            subtitle: lifespan,
            metadataLine: inviteMetaLine,
            footerCredit: spec.footerCredit,
            surface: spec.surface,
            accent: spec.accent,
            privateInvite: true,
            ...(vignetteDataUri !== undefined ? { vignetteDataUri } : {}),
          });
          return { status: 'ok', svg };
        }
      }
    } else if (payload.target.startsWith('place:')) {
      const placeId = payload.target.slice('place:'.length);
      const place = placeId ? await this.loadPlaceBySlugOrId(placeId) : null;
      if (place) {
        const vignetteDataUri = await this.loadPortraitDataUri(place.photo_url);
        const subtitle = place.summary?.trim()
          ? place.summary.trim().slice(0, 64)
          : `${place.place_type.charAt(0).toUpperCase()}${place.place_type.slice(1)} · Historical Place`;
        const svg = renderOgCardSvg({
          kicker: spec.title,
          title: place.full_name.trim() || place.name.trim() || 'Historical Place',
          subtitle,
          metadataLine: inviteMetaLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
          privateInvite: true,
          ...(vignetteDataUri !== undefined ? { vignetteDataUri } : {}),
        });
        return { status: 'ok', svg };
      }
    }

    const fallbackSvg = renderOgCardSvg({
      kicker: 'PRIVATE FAMILY ARCHIVE',
      title: spec.title,
      subtitle: spec.subtitle,
      metadataLine: inviteMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
      privateInvite: true,
    });
    return { status: 'ok', svg: fallbackSvg };
  }

  async renderCapabilityCardPng(
    capToken: string
  ): Promise<
    | { readonly status: 'invalid' }
    | { readonly status: 'fallback_default' }
    | { readonly status: 'ok'; readonly png: Uint8Array }
  > {
    const svgResult = await this.renderCapabilityCardSvg(capToken);
    if (svgResult.status !== 'ok') {
      return { status: 'invalid' };
    }
    if (!this.ogImageRasterizer) {
      return { status: 'fallback_default' };
    }
    try {
      const png = await withTimeout(
        this.ogImageRasterizer.rasterizeSvgToPng(svgResult.svg, {
          width: KINLOOM_OG_DIMENSIONS.width,
          height: KINLOOM_OG_DIMENSIONS.height,
        }),
        this.rasterizeTimeoutMs
      );
      if (png.byteLength === 0) {
        return { status: 'fallback_default' };
      }
      return { status: 'ok', png };
    } catch {
      return { status: 'fallback_default' };
    }
  }
}

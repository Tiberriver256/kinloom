import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  type InvitePreviewDestination,
  type InvitePreviewDestinationKind,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  type Narrative,
  parseEntityPayload,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore, type LivingNamePatternStore } from '../services/livingPrivacy.js';
import { type OgPreviewTarget, resolveOgPreviewTargetForPath } from './ogPreviewKey.js';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

export { compileLivingNamePatternFromStore, type LivingNamePatternStore };

type InvitePreviewRepository = Pick<
  EntityReadStore,
  'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds'
> &
  Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

async function lookupActiveNarrative(
  repository: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<Narrative | null> {
  try {
    if (repository.getEntityBySlug) {
      const bySlug = await repository.getEntityBySlug('narrative', idOrSlug);
      if (bySlug && !bySlug.deleted_at) {
        return parseEntityPayload('narrative', bySlug.data);
      }
      return null;
    }
    const byId = await repository.getEntity('narrative', idOrSlug);
    if (byId && !byId.deleted_at) {
      return parseEntityPayload('narrative', storedRecordToEntityPayload(byId));
    }
  } catch {
    return null;
  }
  return null;
}

function containsLivingPersonName(text: string, livingPattern: RegExp | null): boolean {
  if (!livingPattern) {
    return false;
  }
  return scrubLivingNames(text, livingPattern) !== text;
}

function formatFamilyBookTitle(siteConfig: KinloomSiteConfig): string {
  const familyName = siteConfig.site.familyName.trim();
  if (!familyName) {
    return 'Family Book';
  }
  return /family$/i.test(familyName) ? `${familyName} Book` : `${familyName} Family Book`;
}

function mapOgTargetKindToInviteKind(kind: OgPreviewTarget['kind']): InvitePreviewDestinationKind {
  return kind === 'books' ? 'book' : kind;
}

function stripSiteTitleSuffix(ogTitle: string, siteTitle: string): string {
  const trimmedTitle = ogTitle.trim();
  const normalizedSiteTitle = siteTitle.trim();
  if (!normalizedSiteTitle) {
    return trimmedTitle;
  }
  const suffix = ` | ${normalizedSiteTitle}`;
  if (trimmedTitle.endsWith(suffix)) {
    return trimmedTitle.slice(0, -suffix.length).trim();
  }
  return trimmedTitle;
}

async function resolveNarrativeFallbackDestination(params: {
  readonly slug: string;
  readonly repository: InvitePreviewRepository;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
}): Promise<InvitePreviewDestination | null> {
  const { slug, repository, siteConfig, referenceYear } = params;
  const [narrative, livingIds] = await Promise.all([
    lookupActiveNarrative(repository, slug),
    repository.getLivingPersonIds(),
  ]);
  if (!narrative) {
    return null;
  }
  if (
    (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
    isLivingOnlyNarrative(narrative, livingIds) ||
    narrative.person_ids.some((pid) => livingIds.has(pid))
  ) {
    return null;
  }
  const title = narrative.title.trim();
  if (!title) {
    return null;
  }
  const livingPattern = await compileLivingNamePatternFromStore(
    repository,
    siteConfig,
    referenceYear,
    livingIds
  );
  if (containsLivingPersonName(title, livingPattern)) {
    return null;
  }
  return { kind: 'story', title };
}

/**
 * Resolves redacted destination preview metadata for an active invite token's sanitized `next` path
 * by delegating to the Open Graph target and metadata resolvers in private mode.
 *
 * Living-person privacy invariant (pre-filtered before returning):
 * - Never returns a living person's name, birth details, or raw URL slug.
 * - Fails closed to `null` whenever `resolveOgPreviewTargetForPath` returns `'living'` or `'ineligible'`,
 *   or when `resolveRouteOgMetadata` sets `redacted: true`.
 * - Redacts stories linked to any living person, recipes attributed to a living person,
 *   reading documents or media linked to a living person, and titles naming a living person.
 * - Fails closed to `null` for unknown routes, missing/deleted records, or plugin/store errors.
 */
export async function resolveInvitePreviewDestination(params: {
  readonly nextPath: string;
  readonly repository: InvitePreviewRepository;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly ports: KinloomServerPorts;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin?: string | undefined;
}): Promise<InvitePreviewDestination | null> {
  const { nextPath, repository, clock, siteConfig, plugins, ports, assetHandler, origin } = params;
  if (!nextPath || nextPath === '/') {
    return null;
  }

  const effectiveOrigin = origin?.trim() || 'https://kinloom.local';
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(nextPath, effectiveOrigin);
  } catch {
    return null;
  }

  const rawPathname = parsedUrl.pathname;
  const ogPathname = rawPathname.startsWith('/story/')
    ? `/stories/${rawPathname.slice('/story/'.length)}`
    : rawPathname;
  const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();
  const effectiveAssetHandler = assetHandler ?? ports.assetHandler;

  try {
    const resolved = await resolveOgPreviewTargetForPath({
      pathname: ogPathname,
      searchParams: parsedUrl.searchParams,
      entityStore: repository,
      siteConfig,
      clock,
      assetHandler: effectiveAssetHandler,
      origin: parsedUrl.origin,
      plugins,
      ports,
      mode: 'private',
      skipExpensiveEnrichment: true,
    });

    if (resolved.status === 'living') {
      return null;
    }

    if (resolved.status === 'ineligible') {
      const segments = ogPathname.split('/').filter(Boolean);
      if (segments.length === 2 && segments[0] === 'stories' && segments[1]) {
        const slug = safeDecodeSegment(segments[1]);
        if (!slug) {
          return null;
        }
        return resolveNarrativeFallbackDestination({
          slug,
          repository,
          siteConfig,
          referenceYear,
        });
      }
      return null;
    }

    const metadata = resolveRouteOgMetadata({
      siteConfig,
      route: resolved.target,
      person: resolved.person ?? null,
      place: resolved.place ?? null,
      focusPerson: resolved.focusPerson ?? null,
      anchorPerson: resolved.anchorPerson ?? null,
      fromPerson: resolved.fromPerson ?? null,
      toPerson: resolved.toPerson ?? null,
      kinship: resolved.kinship ?? null,
      story: resolved.story ?? null,
      recipe: resolved.recipe ?? null,
      media: resolved.media ?? null,
      readingDocument: resolved.readingDocument ?? null,
      book: resolved.book ?? null,
      audioEpisode: resolved.audioEpisode ?? null,
      referenceYear,
    });

    if (metadata.redacted) {
      return null;
    }

    const spec = resolveBrandSpec(siteConfig);
    const kind = mapOgTargetKindToInviteKind(resolved.target.kind);
    let title: string;
    if (resolved.target.kind === 'person' && resolved.person) {
      title = resolved.person.full_name.trim();
    } else if (
      resolved.target.kind === 'books' &&
      !resolved.target.format &&
      resolved.target.volume === undefined
    ) {
      title = formatFamilyBookTitle(siteConfig);
    } else {
      title = stripSiteTitleSuffix(metadata.title, spec.title);
    }

    if (!title) {
      return null;
    }

    if (resolved.place) {
      const livingPattern = await compileLivingNamePatternFromStore(repository, siteConfig, referenceYear);
      if (containsLivingPersonName(title, livingPattern)) {
        return null;
      }
    }

    return { kind, title };
  } catch {
    return null;
  }
}

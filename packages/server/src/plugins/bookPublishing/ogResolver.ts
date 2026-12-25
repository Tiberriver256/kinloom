import {
  buildBookOgAndJsonLdFromManifest,
  isSafeSameOriginRelativePath,
  scrubLivingNames,
} from '@kinloom/core';
import type { PluginOgResolveContext, ResolvedPluginOgContent } from '../../http/pluginLifecycle.js';
import type { BookPublishingRuntimeContext } from './runtimeContext.js';
import { SqlBookPublishingStateStore } from './stateStore.js';

function isMissingBookStateTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such table|plugin_book_publishing_state/i.test(message);
}

/**
 * Resolves Open Graph metadata, Schema.org `Book` JSON-LD, and validated cover art path
 * for `/books` from the persisted `SqlBookPublishingStateStore` manifest.
 *
 * Living-person privacy filter: fails closed (`returns null`) whenever `ctx.mode === 'private'`
 * or the published manifest has `edition === 'private'`, ensuring private-edition titles,
 * cover images, chapter titles, and living-person counts are never exposed to unauthenticated
 * crawlers. Validates `coverPreviewUrl` with `isSafeSameOriginRelativePath` and defensively
 * scrubs any living-person names if a compiled `livingNamePattern` is provided.
 */
export async function resolveBookPublishingOgContent(
  runtime: BookPublishingRuntimeContext,
  ctx: PluginOgResolveContext
): Promise<ResolvedPluginOgContent | null> {
  if (ctx.kind !== 'books') {
    return null;
  }

  // Never expose private-archive manifests through public OG resolution.
  if (ctx.mode === 'private') {
    return null;
  }

  const stateStore = ctx.pluginDb
    ? new SqlBookPublishingStateStore(ctx.pluginDb, runtime.fallbackStateStore)
    : runtime.fallbackStateStore;

  let manifest = null;
  try {
    const state = await stateStore.getState();
    manifest = state?.manifest ?? null;
  } catch (err) {
    if (isMissingBookStateTableError(err)) {
      return null;
    }
    throw err;
  }

  if (!manifest || manifest.edition !== 'public' || manifest.artifacts.length === 0) {
    return null;
  }

  const siteTitle =
    ctx.siteConfig.brand?.title?.trim() || ctx.siteConfig.site.title?.trim() || 'Family Archive';
  const derived = buildBookOgAndJsonLdFromManifest({
    manifest,
    siteTitle,
    canonicalBooksUrl: ctx.canonicalUrl ?? '/books',
    format: ctx.format,
    volume: ctx.volume,
  });
  if (!derived) {
    return null;
  }

  const safeCoverPreviewUrl =
    derived.coverPreviewUrl && isSafeSameOriginRelativePath(derived.coverPreviewUrl)
      ? derived.coverPreviewUrl
      : null;

  const livingPattern = ctx.livingNamePattern ?? null;
  const scrub = (value: string | null | undefined): string => {
    const trimmed = value?.trim() ?? '';
    if (!trimmed) {
      return '';
    }
    return livingPattern ? scrubLivingNames(trimmed, livingPattern).trim() : trimmed;
  };

  const title = scrub(derived.bookJsonLd.name) || 'Family Book';
  const summary = scrub(derived.bookJsonLd.description) || null;
  const selectedVolumeTitle = scrub(derived.bookMetadata.selectedVolumeTitle) || null;
  const scrubbedWorkExample = derived.bookJsonLd.workExample?.map((entry) => ({
    ...entry,
    name: scrub(entry.name) || `${title} — ${entry.format}`,
  }));

  return {
    title,
    summary,
    coverPreviewUrl: safeCoverPreviewUrl,
    bookMetadata: {
      ...derived.bookMetadata,
      ...(selectedVolumeTitle ? { selectedVolumeTitle } : {}),
      ...(safeCoverPreviewUrl ? { coverPreviewUrl: safeCoverPreviewUrl } : { coverPreviewUrl: null }),
    },
    bookJsonLd: {
      ...derived.bookJsonLd,
      name: title,
      ...(summary ? { description: summary } : {}),
      ...(scrubbedWorkExample ? { workExample: scrubbedWorkExample } : {}),
    },
  };
}

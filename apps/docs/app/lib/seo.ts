import type { MetaDescriptor } from 'react-router';
import { getDocsBasePath } from './basePath.js';

export const DOCS_SITE_NAME = 'Kinloom User Guide';
export const DOCS_OG_IMAGE_PATH = '/og-default.png';
export const DOCS_OG_IMAGE_WIDTH = '1200';
export const DOCS_OG_IMAGE_HEIGHT = '630';
export const DOCS_OG_IMAGE_ALT =
  'Kinloom User Guide — Step-by-step instructions for browsing family records, exploring the tree, collaborating with relatives, and managing your archive.';

export interface DocsMetaOptions {
  readonly title: string;
  readonly description: string;
  readonly pathname: string;
  readonly type: 'website' | 'article';
  readonly canonicalOrigin?: string | null;
  readonly basePath?: string;
}

export function normalizeCanonicalOrigin(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0) {
      return parsed.origin;
    }
  } catch {
    // Fall back to relative URLs when canonical origin is invalid.
  }
  return null;
}

export function getDocsCanonicalOrigin(): string | null {
  const fromVite = import.meta.env?.['VITE_CANONICAL_ORIGIN'];
  const fromProcess =
    typeof process !== 'undefined' && process.env ? process.env['VITE_CANONICAL_ORIGIN'] : undefined;
  return normalizeCanonicalOrigin(
    typeof fromVite === 'string' && fromVite.trim().length > 0 ? fromVite : fromProcess
  );
}

function normalizeBasePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

function normalizeDocsPathname(pathname: string): string {
  const withoutSlashes = pathname.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!withoutSlashes) {
    return '';
  }
  const lastSlashIndex = withoutSlashes.lastIndexOf('/');
  const lastSegment = lastSlashIndex === -1 ? withoutSlashes : withoutSlashes.slice(lastSlashIndex + 1);
  const dotIndex = lastSegment.lastIndexOf('.');
  const hasExtension = dotIndex > 0 && dotIndex < lastSegment.length - 1;
  return hasExtension ? withoutSlashes : `${withoutSlashes}/`;
}

export function resolveDocsUrl(
  pathname: string,
  options?: {
    readonly canonicalOrigin?: string | null;
    readonly basePath?: string;
  }
): string {
  const base = normalizeBasePath(options?.basePath ?? getDocsBasePath());
  const origin =
    options && 'canonicalOrigin' in options
      ? normalizeCanonicalOrigin(options.canonicalOrigin)
      : getDocsCanonicalOrigin();
  const cleanPath = normalizeDocsPathname(pathname);
  const relativeUrl = `${base}${cleanPath}`;
  return origin ? `${origin}${relativeUrl}` : relativeUrl;
}

export function buildDocsMeta(options: DocsMetaOptions): MetaDescriptor[] {
  const urlOptions = {
    ...(options.basePath !== undefined ? { basePath: options.basePath } : {}),
    ...('canonicalOrigin' in options ? { canonicalOrigin: options.canonicalOrigin } : {}),
  };
  const pageUrl = resolveDocsUrl(options.pathname, urlOptions);
  const ogImageUrl = resolveDocsUrl(DOCS_OG_IMAGE_PATH, urlOptions);

  return [
    { title: options.title },
    { name: 'description', content: options.description },
    { property: 'og:site_name', content: DOCS_SITE_NAME },
    { property: 'og:title', content: options.title },
    { property: 'og:description', content: options.description },
    { property: 'og:type', content: options.type },
    { property: 'og:url', content: pageUrl },
    { property: 'og:image', content: ogImageUrl },
    { property: 'og:image:width', content: DOCS_OG_IMAGE_WIDTH },
    { property: 'og:image:height', content: DOCS_OG_IMAGE_HEIGHT },
    { property: 'og:image:alt', content: DOCS_OG_IMAGE_ALT },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: options.title },
    { name: 'twitter:description', content: options.description },
    { name: 'twitter:image', content: ogImageUrl },
    { name: 'twitter:image:alt', content: DOCS_OG_IMAGE_ALT },
    { tagName: 'link', rel: 'canonical', href: pageUrl },
  ];
}

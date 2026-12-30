import { isOgPreviewableRoutePath } from '@kinloom/core';

function normalizeBasePrefix(baseUrl?: string): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed || trimmed === '/') {
    return '';
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  let end = withLeadingSlash.length;
  while (end > 0 && withLeadingSlash.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return withLeadingSlash.slice(0, end);
}

export function stripOgQueryParamFromPath(targetPath?: string): string | undefined {
  if (!targetPath?.includes('og=')) {
    return targetPath;
  }
  const parsed = new URL(targetPath, 'https://kinloom.local');
  parsed.searchParams.delete('og');
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function isOgPreviewablePath(targetPath?: string, baseUrl?: string): boolean {
  return isOgPreviewableRoutePath(targetPath, baseUrl);
}

export function appendOgPreviewKey(url: string, ogKey: string | null): string {
  if (!ogKey) {
    return url;
  }
  const isAbsolute = /^https?:\/\//i.test(url);
  const parsed = new URL(url, 'https://kinloom.local');
  parsed.searchParams.set('og', ogKey);
  return isAbsolute ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export interface ShareUrlLocation {
  readonly origin: string;
  readonly pathname: string;
}

export interface BrowserShareEnvironment {
  readonly location: ShareUrlLocation | null;
  readonly pathWithSearch: string | undefined;
  readonly viewportWidth: number | undefined;
}

export function readBrowserShareEnvironment(
  win: Pick<Window, 'location' | 'innerWidth'> | undefined = typeof window !== 'undefined'
    ? window
    : undefined
): BrowserShareEnvironment {
  if (!win) {
    return { location: null, pathWithSearch: undefined, viewportWidth: undefined };
  }
  return {
    location: { origin: win.location.origin, pathname: win.location.pathname },
    pathWithSearch: `${win.location.pathname}${win.location.search}`,
    viewportWidth: win.innerWidth,
  };
}

export function buildPlainUrl(
  targetPath?: string,
  baseUrl?: string,
  location?: ShareUrlLocation | null
): string {
  const basePrefix = normalizeBasePrefix(baseUrl);
  const cleanTarget = stripOgQueryParamFromPath(targetPath);
  const resolvedLocation =
    location !== undefined
      ? location
      : typeof window !== 'undefined'
        ? { origin: window.location.origin, pathname: window.location.pathname }
        : null;
  if (!resolvedLocation) {
    const fallbackPath = cleanTarget?.startsWith('/') ? cleanTarget : '/';
    return `${basePrefix}${fallbackPath}`;
  }
  const { origin, pathname } = resolvedLocation;
  if (cleanTarget?.startsWith('/')) {
    return `${origin}${basePrefix}${cleanTarget}`;
  }
  return `${origin}${pathname}`;
}

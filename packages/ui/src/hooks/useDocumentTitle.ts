import { useEffect, useRef } from 'react';

export interface UseDocumentTitleOptions {
  /** Site or archive title appended after an em-dash separator and restored on unmount. */
  readonly siteTitle?: string | undefined;
  /** When false, skips writing or resetting `document.title`. Defaults to true. */
  readonly enabled?: boolean | undefined;
}

/**
 * Formats a browser document title as `${pageTitle} — ${siteTitle}` when both are present,
 * falling back cleanly without a dangling separator when either part is blank.
 */
export function formatDocumentTitle(
  pageTitle: string | null | undefined,
  siteTitle?: string | null | undefined
): string {
  const normalizedPageTitle = pageTitle?.trim() ?? '';
  const normalizedSiteTitle = siteTitle?.trim() ?? '';

  if (normalizedPageTitle && normalizedSiteTitle) {
    return `${normalizedPageTitle} — ${normalizedSiteTitle}`;
  }
  return normalizedPageTitle || normalizedSiteTitle;
}

/**
 * Sets `document.title` for the active view (SSR-safe) and restores `siteTitle` on unmount
 * so stale page titles do not leak across client-side navigation.
 */
export function useDocumentTitle(
  pageTitle: string | null | undefined,
  options?: UseDocumentTitleOptions
): void {
  const enabled = options?.enabled ?? true;
  const siteTitle = options?.siteTitle;
  const normalizedSiteTitle = siteTitle?.trim() ?? '';
  const latestSiteTitleRef = useRef(normalizedSiteTitle);

  useEffect(() => {
    latestSiteTitleRef.current = normalizedSiteTitle;
  }, [normalizedSiteTitle]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return;
    }

    const nextTitle = formatDocumentTitle(pageTitle, normalizedSiteTitle);
    if (nextTitle && document.title !== nextTitle) {
      document.title = nextTitle;
    }
  }, [enabled, pageTitle, normalizedSiteTitle]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return undefined;
    }

    return () => {
      if (typeof document !== 'undefined' && document.title !== latestSiteTitleRef.current) {
        document.title = latestSiteTitleRef.current;
      }
    };
  }, [enabled]);
}

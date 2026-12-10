import type React from 'react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import type { UiBookPrebuiltResponse } from '../../lib/bookBackendModel.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';

interface WidgetAvailabilityState {
  readonly available: boolean;
  readonly estimatedPages?: number | undefined;
}

function resolvePrebuiltWidgetState(prebuilt: UiBookPrebuiltResponse | null): WidgetAvailabilityState | null {
  const artifacts = prebuilt?.manifest?.artifacts;
  if (!artifacts || artifacts.length === 0) {
    return null;
  }
  const portraitPages = artifacts
    .filter((a) => a.format === 'portrait-pdf' && a.kind === 'interior' && typeof a.pageCount === 'number')
    .reduce((sum, a) => sum + (a.pageCount ?? 0), 0);
  const anyInteriorPages = artifacts
    .filter((a) => a.kind === 'interior' && typeof a.pageCount === 'number')
    .reduce((sum, a) => sum + (a.pageCount ?? 0), 0);
  const pages = portraitPages > 0 ? portraitPages : anyInteriorPages > 0 ? anyInteriorPages : undefined;
  return { available: true, estimatedPages: pages };
}

/**
 * Compact IndexPage `indexWidgets` shelf strip surfacing Family Book downloads to archive readers.
 * Checks pre-built Typst backend manifests first (when supported) and falls back to `?lite=1`
 * member readiness probing. Renders `null` when no book edition is available or the viewer
 * cannot read the archive.
 */
export const IndexBookWidget: React.FC = () => {
  const { client } = useBookPublishingContext();
  const archiveData = useOptionalArchiveData();
  const hasSessionLoader = Boolean(archiveData?.dataSource.getSession);
  const session = archiveData?.session ?? null;
  const canReadArchive = archiveData?.capabilities.canReadArchive;
  const sessionKey = session
    ? `${session.principal_kind}:${session.authenticated ? 'auth' : 'anon'}`
    : 'pending';

  const [widgetState, setWidgetState] = useState<WidgetAvailabilityState | null>(null);

  useEffect(() => {
    if (!client.getPrebuiltManifest && !client.getMemberStatus) {
      setWidgetState(null);
      return undefined;
    }
    if (hasSessionLoader && sessionKey === 'pending') {
      return undefined;
    }
    if (hasSessionLoader && session?.principal_kind === 'anonymous' && canReadArchive === false) {
      setWidgetState(null);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;

    const probeAvailability = async (): Promise<void> => {
      try {
        if (client.getPrebuiltManifest) {
          const prebuilt = await client.getPrebuiltManifest({ signal: controller.signal }).catch(() => null);
          if (cancelled) {
            return;
          }
          const resolvedPrebuilt = resolvePrebuiltWidgetState(prebuilt);
          if (resolvedPrebuilt) {
            setWidgetState(resolvedPrebuilt);
            return;
          }
        }
        if (!client.getMemberStatus) {
          if (!cancelled) {
            setWidgetState(null);
          }
          return;
        }
        const res = await client.getMemberStatus({ signal: controller.signal, lite: true });
        if (!cancelled) {
          setWidgetState(
            res?.pdf_available ? { available: true, estimatedPages: res.readiness?.estimated_pages } : null
          );
        }
      } catch {
        if (!cancelled) {
          setWidgetState(null);
        }
      }
    };

    void probeAvailability();
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, hasSessionLoader, sessionKey, session?.principal_kind, canReadArchive]);

  if (!widgetState?.available) {
    return null;
  }

  const pages = widgetState.estimatedPages;

  return (
    <section
      aria-labelledby="index-book-widget-heading"
      className={cx(styles, 'bp-index-widget')}
      data-testid="index-book-widget"
    >
      <div className={cx(styles, 'bp-index-widget-copy')}>
        <h2 id="index-book-widget-heading" className={cx(styles, 'bp-index-widget-title')}>
          Family Book (PDF)
        </h2>
        <p className={cx(styles, 'bp-index-widget-desc')}>
          Download a print-ready archival PDF edition
          {pages ? ` (~${pages} pages · living relatives redacted)` : ''}.
        </p>
      </div>
      <Link to="/books" className={cx(styles, 'bp-index-widget-link')} data-testid="index-book-widget-link">
        Download Book (PDF) →
      </Link>
    </section>
  );
};

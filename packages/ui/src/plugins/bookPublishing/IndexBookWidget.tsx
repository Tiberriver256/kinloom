import type React from 'react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import type { UiBookMemberStatusResponse } from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';

/**
 * IndexPage `indexWidgets` shelf card surfacing PDF book download to signed-in family members.
 * Renders `null` when PDF rendering is not configured or the viewer cannot read the archive.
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

  const [status, setStatus] = useState<UiBookMemberStatusResponse | null>(null);

  useEffect(() => {
    if (!client.getMemberStatus) {
      setStatus(null);
      return undefined;
    }
    if (hasSessionLoader && sessionKey === 'pending') {
      return undefined;
    }
    if (hasSessionLoader && session?.principal_kind === 'anonymous' && canReadArchive === false) {
      setStatus(null);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    void client
      .getMemberStatus({ signal: controller.signal })
      .then((res) => {
        if (!cancelled) {
          setStatus(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus(null);
        }
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, hasSessionLoader, sessionKey, session?.principal_kind, canReadArchive]);

  if (!status?.pdf_available) {
    return null;
  }

  const pages = status.readiness?.estimated_pages;

  return (
    <section
      aria-labelledby="index-book-widget-heading"
      className={cx(styles, 'bp-header')}
      data-testid="index-book-widget"
    >
      <div>
        <h2 id="index-book-widget-heading" className={cx(styles, 'bp-kpi-value')}>
          Family Book (PDF)
        </h2>
        <p className={cx(styles, 'bp-subtitle')}>
          Download a print-ready archival PDF edition
          {pages ? ` (~${pages} pages · living relatives redacted)` : ''}.
        </p>
      </div>
      <Link to="/books" className={cx(styles, 'bp-subtitle')} data-testid="index-book-widget-link">
        Download Book (PDF) →
      </Link>
    </section>
  );
};

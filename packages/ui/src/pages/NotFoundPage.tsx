import type React from 'react';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { middleTruncateUrl } from '../components/shareHelpers.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import layoutStyles from '../styles/Layout.module.css';
import notFoundStyles from './NotFoundPage.module.css';

export const NotFoundPage: React.FC = () => {
  const location = useLocation();
  const { siteConfig } = useArchiveData();
  const { openSearch } = useArchiveUi();
  const fullMissingPath = `${location.pathname}${location.search}`;
  const displayMissingPath = middleTruncateUrl(fullMissingPath, 48);

  useEffect(() => {
    const archiveTitle = siteConfig.site.title.trim();
    document.title = archiveTitle ? `Page Not Found — ${archiveTitle}` : 'Page Not Found';
    return () => {
      document.title = archiveTitle;
    };
  }, [siteConfig.site.title]);

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <main id="main-content" tabIndex={-1} className={cx(notFoundStyles, 'not-found-page')}>
        <h1 className={cx(notFoundStyles, 'not-found-title')}>Page Not Found</h1>
        <p className={cx(notFoundStyles, 'not-found-copy')}>
          We couldn’t find an archive page at{' '}
          <code className={cx(notFoundStyles, 'not-found-path')} translate="no" title={fullMissingPath}>
            {displayMissingPath}
          </code>
          . The record may have moved, or the address may be misspelled.
        </p>
        <nav className={cx(notFoundStyles, 'not-found-actions')} aria-label="Archive recovery links">
          <Link to="/" className={cx(notFoundStyles, 'not-found-link is-primary')}>
            Return to {KINLOOM_VOCABULARY.nav.people}
          </Link>
          <Link to="/tree" className={cx(notFoundStyles, 'not-found-link')}>
            Open {KINLOOM_VOCABULARY.tree.pageTitleSuffix}
          </Link>
          <Link to="/places" className={cx(notFoundStyles, 'not-found-link')}>
            Browse {KINLOOM_VOCABULARY.nav.places}
          </Link>
          <button
            type="button"
            className={cx(notFoundStyles, 'not-found-link is-action')}
            onClick={() => {
              openSearch();
            }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="5.5" />
              <path d="M12.2 12.2L16 16" />
            </svg>
            <span>Search Archive</span>
            <kbd translate="no" className={joinClasses('kl-kbd', cx(notFoundStyles, 'not-found-kbd'))}>
              /
            </kbd>
          </button>
        </nav>
      </main>
      <KinloomFooter />
    </div>
  );
};

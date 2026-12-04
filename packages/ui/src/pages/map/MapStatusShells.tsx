import type React from 'react';
import { Link } from 'react-router-dom';
import statusShellStyles from '../../components/ArchiveStatusShell.module.css';
import { EmptyStateNotice } from '../../components/Atoms.js';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import mapStyles from '../MapPage.module.css';

export const MapErrorShell: React.FC<{ readonly pageHeading: string; readonly error: string }> = ({
  pageHeading,
  error,
}) => (
  <div className={cx(mapStyles, 'map-shell')}>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>{pageHeading}</h1>
      <div className={cx(statusShellStyles, 'archive-error-box')} role="alert">
        <h2>Unable to load migration map</h2>
        <p>{error}</p>
        <button
          type="button"
          className={cx(controlStyles, 'pill-btn active')}
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload archive
        </button>
      </div>
    </main>
  </div>
);

export const MapLoadingShell: React.FC<{ readonly pageHeading: string }> = ({ pageHeading }) => (
  <div className={cx(mapStyles, 'map-shell')}>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>{pageHeading}</h1>
      <output className={cx(statusShellStyles, 'archive-loading-shell')} aria-live="polite">
        <span className={cx(statusShellStyles, 'archive-loading-spinner')} aria-hidden="true" />
        <span>{KINLOOM_VOCABULARY.map.loading}</span>
      </output>
    </main>
  </div>
);

export const MapEmptyCanvasOverlay: React.FC<{
  readonly canEdit: boolean;
  readonly onboarding: OnboardingContextValue | null;
}> = ({ canEdit, onboarding }) => (
  <div className={cx(mapStyles, 'map-empty-canvas-overlay')}>
    <EmptyStateNotice
      eyebrow="Migration Map"
      title="No mapped locations yet"
      body="Places with coordinates linked to dated events generate migration routes automatically."
      action={
        <Link to={canEdit ? '/places' : '/'} className={cx(controlStyles, 'pill-btn active')}>
          {canEdit ? 'Add a place or event' : 'Browse People'}
        </Link>
      }
      secondaryAction={
        onboarding ? (
          <button
            type="button"
            className={cx(controlStyles, 'pill-btn')}
            onClick={() => {
              onboarding.openGuide('core-map-timeline');
            }}
          >
            Open Map guide
          </button>
        ) : undefined
      }
    />
  </div>
);

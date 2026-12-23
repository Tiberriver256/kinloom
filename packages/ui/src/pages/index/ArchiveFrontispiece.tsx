import type React from 'react';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchivalImage } from '../../components/Atoms.js';
import atomStyles from '../../components/Atoms.module.css';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type { ResolvedArchiveFrontispiece } from '../../lib/peopleDirectoryModel.js';
import layoutStyles from '../../styles/Layout.module.css';
import indexStyles from '../IndexPage.module.css';

const FRONTISPIECE_GUIDE_SHORT_LABELS = {
  viewer: 'Reader guide',
  editor: 'Contributor guide',
} as const;

export interface ArchiveFrontispieceProps {
  readonly frontispiece: ResolvedArchiveFrontispiece;
  readonly baseUrl: string;
  readonly canEdit: boolean;
  readonly onAddPerson: () => void;
}

interface FrontispieceGuideTrigger {
  readonly label: string;
  readonly isOpen: boolean;
  readonly onOpen: () => void;
}

interface FrontispieceMetaRowProps {
  readonly metadataParts: readonly string[];
  readonly hasCollapsibleAbout: boolean;
  readonly aboutOpen: boolean;
  readonly aboutId: string;
  readonly onToggleAbout: () => void;
  readonly guideTrigger: FrontispieceGuideTrigger | null;
}

const FrontispieceMetaRow: React.FC<FrontispieceMetaRowProps> = ({
  metadataParts,
  hasCollapsibleAbout,
  aboutOpen,
  aboutId,
  onToggleAbout,
  guideTrigger,
}) => {
  if (metadataParts.length === 0 && !hasCollapsibleAbout && !guideTrigger) {
    return null;
  }

  return (
    <div className={cx(indexStyles, 'index-banner-meta-row')}>
      {metadataParts.length > 0 && (
        <div className={cx(indexStyles, 'index-banner-meta')}>
          {metadataParts.map((part, idx) => (
            <span key={part}>
              {idx > 0 ? ' · ' : ''}
              <span className={cx(indexStyles, 'index-banner-meta-item')}>{part}</span>
            </span>
          ))}
        </div>
      )}
      {(hasCollapsibleAbout || guideTrigger) && (
        <div className={cx(indexStyles, 'index-banner-actions')}>
          {hasCollapsibleAbout && (
            <button
              type="button"
              className={cx(indexStyles, 'index-about-toggle')}
              aria-expanded={aboutOpen}
              aria-controls={aboutId}
              onClick={onToggleAbout}
            >
              {aboutOpen ? 'Hide info' : 'About this archive'}
            </button>
          )}
          {guideTrigger && (
            <button
              type="button"
              className={cx(indexStyles, 'index-guide-trigger')}
              data-testid="frontispiece-guide-trigger"
              aria-expanded={guideTrigger.isOpen}
              aria-haspopup="dialog"
              onClick={guideTrigger.onOpen}
            >
              {guideTrigger.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

interface FrontispieceFigureProps {
  readonly frontispiece: ResolvedArchiveFrontispiece;
  readonly baseUrl: string;
  readonly aboutOpen: boolean;
}

const FrontispieceFigure: React.FC<FrontispieceFigureProps> = ({ frontispiece, baseUrl, aboutOpen }) => {
  if (!frontispiece.image) {
    return null;
  }

  return (
    <figure className={cx(indexStyles, `index-frontispiece-figure${aboutOpen ? ' is-about-open' : ''}`)}>
      <ArchivalImage
        src={frontispiece.image}
        alt={frontispiece.imageAlt}
        baseUrl={baseUrl}
        loading="eager"
        fetchPriority="high"
        frameClassName={cx(indexStyles, 'index-frontispiece-frame')}
        className={cx(indexStyles, 'index-frontispiece-img')}
        fallbackCaption="Archive frontispiece image unavailable"
      />
      {frontispiece.imageCaption && (
        <figcaption className={cx(indexStyles, 'index-frontispiece-caption')}>
          {frontispiece.imageCaption}
        </figcaption>
      )}
    </figure>
  );
};

export const ArchiveFrontispiece: React.FC<ArchiveFrontispieceProps> = ({
  frontispiece,
  baseUrl,
  canEdit,
  onAddPerson,
}) => {
  const aboutId = useId();
  const [aboutOpen, setAboutOpen] = useState(false);
  const onboarding = useOptionalOnboarding();
  const hasCollapsibleAbout =
    frontispiece.intro.length > 0 || frontispiece.featuredLinks.length > 0 || Boolean(frontispiece.image);
  const metadataParts = useMemo(
    () => (frontispiece.metadataLine ? frontispiece.metadataLine.split(' · ') : []),
    [frontispiece.metadataLine]
  );
  const guideTrigger = useMemo<FrontispieceGuideTrigger | null>(() => {
    if (
      !onboarding ||
      (onboarding.role !== 'viewer' && onboarding.role !== 'editor') ||
      onboarding.state.checklist_visibility === 'dismissed'
    ) {
      return null;
    }
    const shortLabel = FRONTISPIECE_GUIDE_SHORT_LABELS[onboarding.role];
    const { completedCount, totalCount } = onboarding.checklist;
    const label = totalCount > 0 ? `${shortLabel} · ${completedCount}/${totalCount}` : shortLabel;
    return {
      label,
      isOpen: onboarding.state.checklist_visibility === 'open',
      onOpen: () => {
        onboarding.setChecklistVisibility('open');
      },
    };
  }, [onboarding]);
  const bannerClass = frontispiece.isEditorialFrontispiece
    ? 'index-banner index-frontispiece'
    : 'index-banner';

  return (
    <section className={joinClasses(cx(layoutStyles, 'wire-banner'), cx(indexStyles, bannerClass))}>
      <div className={cx(indexStyles, 'index-frontispiece-copy')}>
        <div className={cx(indexStyles, 'index-banner-head')}>
          <div className={cx(indexStyles, 'index-banner-title-block')}>
            {frontispiece.kicker && (
              <div className={cx(atomStyles, 'folio-kicker')}>{frontispiece.kicker}</div>
            )}
            <h1>{frontispiece.headline}</h1>
          </div>
          {canEdit && (
            <button type="button" className={cx(indexStyles, 'index-add-person-btn')} onClick={onAddPerson}>
              + Add Person
            </button>
          )}
        </div>

        <FrontispieceMetaRow
          metadataParts={metadataParts}
          hasCollapsibleAbout={hasCollapsibleAbout}
          aboutOpen={aboutOpen}
          aboutId={aboutId}
          onToggleAbout={() => {
            setAboutOpen((open) => !open);
          }}
          guideTrigger={guideTrigger}
        />

        <div id={aboutId} className={cx(indexStyles, `index-banner-about${aboutOpen ? ' is-open' : ''}`)}>
          <p>{frontispiece.intro}</p>
          {frontispiece.featuredLinks.length > 0 && (
            <nav
              aria-label="Featured archive entry points"
              className={cx(indexStyles, 'index-frontispiece-links')}
            >
              {frontispiece.featuredLinks.map((link) => (
                <Link
                  key={`${link.to}:${link.label}`}
                  to={link.to}
                  className={cx(atomStyles, 'ink-link-btn')}
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          )}
        </div>
      </div>

      <FrontispieceFigure frontispiece={frontispiece} baseUrl={baseUrl} aboutOpen={aboutOpen} />
    </section>
  );
};

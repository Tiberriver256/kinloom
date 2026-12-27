import type React from 'react';
import { memo, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchivalImage } from '../../components/Atoms.js';
import atomStyles from '../../components/Atoms.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import type { ResolvedArchiveFrontispiece } from '../../lib/peopleDirectoryModel.js';
import layoutStyles from '../../styles/Layout.module.css';
import indexStyles from '../IndexPage.module.css';

export interface ArchiveFrontispieceProps {
  readonly frontispiece: ResolvedArchiveFrontispiece;
  readonly baseUrl: string;
  readonly canEdit: boolean;
  readonly onAddPerson: () => void;
}

const InfoCircleIcon: React.FC = () => (
  <svg
    className={cx(indexStyles, 'index-about-toggle-icon')}
    viewBox="0 0 20 20"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="10" cy="10" r="8" />
    <path d="M10 9v4.5" />
    <circle cx="10" cy="6.25" r="0.6" fill="currentColor" stroke="none" />
  </svg>
);

interface FrontispieceMetaRowProps {
  readonly metadataParts: readonly string[];
}

const FrontispieceMetaRow: React.FC<FrontispieceMetaRowProps> = ({ metadataParts }) => {
  if (metadataParts.length === 0) {
    return null;
  }

  return (
    <div className={cx(indexStyles, 'index-banner-meta-row')}>
      <div className={cx(indexStyles, 'index-banner-meta')}>
        {metadataParts.map((part, idx) => (
          <span key={part}>
            {idx > 0 ? ' · ' : ''}
            <span className={cx(indexStyles, 'index-banner-meta-item')}>{part}</span>
          </span>
        ))}
      </div>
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

export const ArchiveFrontispiece = memo<ArchiveFrontispieceProps>(function ArchiveFrontispiece({
  frontispiece,
  baseUrl,
  canEdit,
  onAddPerson,
}) {
  const aboutId = useId();
  const [aboutOpen, setAboutOpen] = useState(false);
  const hasCollapsibleAbout =
    frontispiece.intro.length > 0 || frontispiece.featuredLinks.length > 0 || Boolean(frontispiece.image);
  const metadataParts = useMemo(
    () => (frontispiece.metadataLine ? frontispiece.metadataLine.split(' · ') : []),
    [frontispiece.metadataLine]
  );
  const bannerClass = frontispiece.isEditorialFrontispiece
    ? 'index-banner index-frontispiece'
    : 'index-banner';
  const aboutLabel = aboutOpen ? 'Hide info' : 'About this archive';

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
          {(hasCollapsibleAbout || canEdit) && (
            <div className={cx(indexStyles, 'index-banner-head-actions')}>
              {hasCollapsibleAbout && (
                <button
                  type="button"
                  className={cx(indexStyles, 'index-about-toggle')}
                  aria-expanded={aboutOpen}
                  aria-controls={aboutId}
                  title={aboutLabel}
                  onClick={() => {
                    setAboutOpen((open) => !open);
                  }}
                >
                  <InfoCircleIcon />
                  <span className={cx(indexStyles, 'index-about-toggle-label')}>{aboutLabel}</span>
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  className={cx(indexStyles, 'index-add-person-btn')}
                  onClick={onAddPerson}
                >
                  + Add Person
                </button>
              )}
            </div>
          )}
        </div>

        <FrontispieceMetaRow metadataParts={metadataParts} />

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
});

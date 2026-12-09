import {
  formatDeceasedLifespan,
  formatPersonOgMetadataLine,
  type KinloomSiteConfig,
  type Person,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';

export interface ShareOgCardPreviewProps {
  readonly siteConfig: KinloomSiteConfig;
  readonly person: Person;
  readonly primaryPlaceName?: string | null | undefined;
  readonly portraitUrl?: string | null | undefined;
  readonly isLiving: boolean;
}

const PedigreeLineageMark: React.FC = () => (
  <svg className={cx(styles, 'share-og-pedigree')} viewBox="0 0 180 220" fill="none" aria-hidden="true">
    <path
      d="M90 188 V148 M48 148 H132 M48 148 V104 M132 148 V104 M24 104 H72 M108 104 H156 M24 104 V62 M72 104 V62 M108 104 V62 M156 104 V62 M24 62 V32 M72 62 V32 M108 62 V32 M156 62 V32"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      opacity="0.28"
    />
    <path
      d="M90 188 V148 H48 V104 H72 V62"
      className={cx(styles, 'share-og-pedigree-accent')}
      strokeWidth="3.2"
      strokeLinecap="round"
    />
    <circle cx="90" cy="188" r="8" className={cx(styles, 'share-og-pedigree-accent-fill')} />
    <circle cx="48" cy="148" r="6.5" fill="currentColor" />
    <circle cx="132" cy="148" r="6.5" fill="currentColor" opacity="0.45" />
    <circle cx="24" cy="104" r="5" fill="currentColor" opacity="0.45" />
    <circle cx="72" cy="104" r="6" className={cx(styles, 'share-og-pedigree-accent-fill')} />
    <circle cx="108" cy="104" r="5" fill="currentColor" opacity="0.45" />
    <circle cx="156" cy="104" r="5" fill="currentColor" opacity="0.45" />
    <circle cx="24" cy="62" r="4" fill="currentColor" opacity="0.35" />
    <circle cx="72" cy="62" r="4.5" fill="currentColor" />
    <circle cx="108" cy="62" r="4" fill="currentColor" opacity="0.35" />
    <circle cx="156" cy="62" r="4" fill="currentColor" opacity="0.35" />
    <circle cx="24" cy="32" r="3" fill="currentColor" opacity="0.25" />
    <circle cx="72" cy="32" r="3" fill="currentColor" opacity="0.25" />
    <circle cx="108" cy="32" r="3" fill="currentColor" opacity="0.25" />
    <circle cx="156" cy="32" r="3" fill="currentColor" opacity="0.25" />
  </svg>
);

export const ShareOgCardPreview: React.FC<ShareOgCardPreviewProps> = ({
  siteConfig,
  person,
  primaryPlaceName,
  portraitUrl,
  isLiving,
}) => {
  const spec = resolveBrandSpec(siteConfig);
  const ogMeta = resolveRouteOgMetadata({ siteConfig, person });
  const isRedacted = isLiving || person.is_living || ogMeta.redacted;

  const kicker = isRedacted ? 'FAMILY ARCHIVE' : spec.title;
  const heading = isRedacted ? spec.title : person.full_name.trim() || 'Historical Person';
  const subtitle = isRedacted ? spec.subtitle : formatDeceasedLifespan(person);
  const metadataLine = isRedacted ? spec.metadataLine : formatPersonOgMetadataLine(person, primaryPlaceName);
  const safePortraitUrl = isRedacted ? null : (portraitUrl ?? null);

  return (
    <div className={cx(styles, 'share-og-section')} data-testid="share-og-preview">
      <p className={cx(styles, 'share-og-label')}>Message Link Preview</p>
      <div className={cx(styles, 'share-og-card')} data-preview-kind={isRedacted ? 'generic' : 'person'}>
        <div className={cx(styles, 'share-og-accent-bar')} aria-hidden="true">
          <span className={cx(styles, 'share-og-accent-primary')} />
          <span className={cx(styles, 'share-og-accent-secondary')} />
        </div>
        <div className={cx(styles, 'share-og-frame')}>
          <div className={cx(styles, 'share-og-grid')}>
            <div className={cx(styles, 'share-og-left')}>
              <div>
                <p className={cx(styles, 'share-og-kicker')}>{kicker}</p>
                <p className={cx(styles, 'share-og-title')}>{heading}</p>
                <div className={cx(styles, 'share-og-rule')} aria-hidden="true" />
                <p className={cx(styles, 'share-og-subtitle')}>{subtitle}</p>
              </div>
              {metadataLine && <p className={cx(styles, 'share-og-meta')}>{metadataLine}</p>}
            </div>
            <div className={cx(styles, 'share-og-right')}>
              <div className={cx(styles, 'share-og-matte')}>
                {safePortraitUrl ? (
                  <img
                    src={safePortraitUrl}
                    alt={`${heading} portrait`}
                    className={cx(styles, 'share-og-portrait')}
                  />
                ) : (
                  <PedigreeLineageMark />
                )}
              </div>
              {spec.footerCredit && <p className={cx(styles, 'share-og-colophon')}>{spec.footerCredit}</p>}
            </div>
          </div>
        </div>
      </div>
      {isRedacted && (
        <p className={cx(styles, 'share-og-living-note')} data-testid="share-og-living-note">
          Living relatives stay private — messaging apps show only the generic archive card.
        </p>
      )}
    </div>
  );
};

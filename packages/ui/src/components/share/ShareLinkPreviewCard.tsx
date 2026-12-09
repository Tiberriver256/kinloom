import {
  type ArchiveBundle,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type Person,
  type Place,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';

export interface ShareLinkPreviewCardProps {
  readonly siteConfig: KinloomSiteConfig;
  readonly bundle: ArchiveBundle | null;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving: boolean;
  readonly includeInvite: boolean;
  readonly isPrivate: boolean;
  readonly sharerDisplayName?: string | undefined;
}

interface PreviewCardModel {
  readonly kicker: string;
  readonly title: string;
  readonly subtitle: string;
  readonly metaLine: string;
  readonly footerCredit: string;
  readonly portraitUrl: string | null;
  readonly portraitAlt: string;
  readonly redactedLiving: boolean;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function findTargetEntity(
  bundle: ArchiveBundle | null,
  targetPath?: string
): { readonly person: Person | null; readonly place: Place | null } {
  if (!bundle || !targetPath) {
    return { person: null, place: null };
  }
  const pathname = targetPath.split(/[?#]/, 1)[0] ?? '';
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'person' && segments[1]) {
    const key = decodeSegment(segments[1]);
    const person = bundle.people.find((p) => p.slug === key || p.id === key) ?? null;
    return { person, place: null };
  }
  if (segments.length === 2 && segments[0] === 'place' && segments[1]) {
    const key = decodeSegment(segments[1]);
    const place = bundle.places.find((p) => p.slug === key || p.id === key) ?? null;
    return { person: null, place };
  }
  return { person: null, place: null };
}

function buildPreviewCardModel(props: ShareLinkPreviewCardProps): PreviewCardModel {
  const spec = resolveBrandSpec(props.siteConfig);
  const archiveTitle = spec.title || 'Family Archive';
  const footerCredit = spec.footerCredit?.trim() || 'Built with Kinloom';
  const sharer = props.sharerDisplayName?.trim();
  const metaLine = props.includeInvite
    ? sharer
      ? `Shared by ${sharer} · Private Invite`
      : 'Private Invite'
    : props.isPrivate
      ? 'Archive Members Only'
      : archiveTitle;

  const { person, place } =
    props.mode === 'page' ? findTargetEntity(props.bundle, props.targetPath) : { person: null, place: null };

  const personOg = person
    ? resolveRouteOgMetadata({
        siteConfig: props.siteConfig,
        person,
      })
    : null;
  const redactedLiving = Boolean(
    props.isLiving || (person !== null && (person.is_living || personOg?.redacted))
  );

  if (redactedLiving) {
    return {
      kicker: props.isPrivate ? 'Private Family Archive' : 'Family Archive',
      title: archiveTitle,
      subtitle: spec.subtitle,
      metaLine,
      footerCredit,
      portraitUrl: null,
      portraitAlt: '',
      redactedLiving: true,
    };
  }

  if (person) {
    const displayName = person.full_name.trim() || 'Historical Person';
    const lifespan = formatDeceasedLifespan(person);
    return {
      kicker: archiveTitle,
      title: displayName,
      subtitle: lifespan,
      metaLine,
      footerCredit,
      portraitUrl: person.portrait_url ?? person.thumb_url ?? null,
      portraitAlt: `Archival portrait of ${displayName}`,
      redactedLiving: false,
    };
  }

  if (place) {
    const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
    return {
      kicker: archiveTitle,
      title: placeName,
      subtitle: place.summary?.trim() ? place.summary.trim() : `${place.place_type} · Historical Place`,
      metaLine,
      footerCredit,
      portraitUrl: place.photo_url ?? null,
      portraitAlt: `Archival photograph of ${placeName}`,
      redactedLiving: false,
    };
  }

  if (props.mode === 'page' && props.pageTitle?.trim()) {
    return {
      kicker: archiveTitle,
      title: props.pageTitle.trim(),
      subtitle: spec.subtitle,
      metaLine,
      footerCredit,
      portraitUrl: null,
      portraitAlt: '',
      redactedLiving: false,
    };
  }

  return {
    kicker: props.isPrivate ? 'Private Family Archive' : 'Family Archive',
    title: archiveTitle,
    subtitle: spec.subtitle,
    metaLine,
    footerCredit,
    portraitUrl: null,
    portraitAlt: '',
    redactedLiving: false,
  };
}

const PedigreeMotif: React.FC = () => (
  <svg className={cx(styles, 'share-preview-motif')} viewBox="0 0 310 446" fill="none" aria-hidden="true">
    <path
      d="M155 376 V300 M85 300 H225 M85 300 V220 M225 300 V220 M45 220 H125 M185 220 H265 M45 220 V140 M125 220 V140 M185 220 V140 M265 220 V140 M45 140 V82 M125 140 V82 M185 140 V82 M265 140 V82"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      opacity="0.28"
    />
    <path
      d="M155 376 V300 H85 V220 H125 V140"
      stroke="var(--accent-primary)"
      strokeWidth="4"
      strokeLinecap="round"
      opacity="0.9"
    />
    <circle cx="155" cy="376" r="14" fill="var(--accent-primary)" />
    <circle cx="85" cy="300" r="11" fill="currentColor" />
    <circle cx="225" cy="300" r="11" fill="currentColor" opacity="0.45" />
    <circle cx="45" cy="220" r="9" fill="currentColor" opacity="0.45" />
    <circle cx="125" cy="220" r="10" fill="var(--accent-primary)" />
    <circle cx="185" cy="220" r="9" fill="currentColor" opacity="0.45" />
    <circle cx="265" cy="220" r="9" fill="currentColor" opacity="0.45" />
    <circle cx="45" cy="140" r="7" fill="currentColor" opacity="0.35" />
    <circle cx="125" cy="140" r="8" fill="currentColor" />
    <circle cx="185" cy="140" r="7" fill="currentColor" opacity="0.35" />
    <circle cx="265" cy="140" r="7" fill="currentColor" opacity="0.35" />
  </svg>
);

export const ShareLinkPreviewCard: React.FC<ShareLinkPreviewCardProps> = (props) => {
  const model = buildPreviewCardModel(props);

  return (
    <div className={cx(styles, 'share-preview-section')} data-testid="share-link-preview">
      <div className={cx(styles, 'share-preview-label')}>Link preview in messages</div>
      <div className={cx(styles, 'share-preview-mat')}>
        <div className={cx(styles, 'share-preview-card')}>
          <div className={cx(styles, 'share-preview-inner-frame')} aria-hidden="true" />
          <div className={cx(styles, 'share-preview-top-rule')} aria-hidden="true">
            <span className={cx(styles, 'share-preview-rule-accent')} />
            <span className={cx(styles, 'share-preview-rule-indigo')} />
          </div>
          <div className={cx(styles, 'share-preview-body')}>
            <div className={cx(styles, 'share-preview-editorial')}>
              <div className={cx(styles, 'share-preview-copy')}>
                <div className={cx(styles, 'share-preview-kicker')}>{model.kicker}</div>
                <div className={cx(styles, 'share-preview-heading')}>{model.title}</div>
                <div className={cx(styles, 'share-preview-divider')} aria-hidden="true" />
                <div className={cx(styles, 'share-preview-subtitle')}>{model.subtitle}</div>
              </div>
              <div className={cx(styles, 'share-preview-meta')}>{model.metaLine}</div>
            </div>
            <div className={cx(styles, 'share-preview-visual-col')}>
              <div className={cx(styles, 'share-preview-portrait-mat')}>
                {model.portraitUrl ? (
                  <img
                    src={model.portraitUrl}
                    alt={model.portraitAlt}
                    className={cx(styles, 'share-preview-portrait-img')}
                  />
                ) : (
                  <PedigreeMotif />
                )}
              </div>
              <div className={cx(styles, 'share-preview-colophon')}>{model.footerCredit}</div>
            </div>
          </div>
        </div>
      </div>

      {model.redactedLiving && (
        <p className={cx(styles, 'share-redaction-notice')} data-testid="share-living-redaction-notice">
          Living relative protected — link previews in messages use the generic archive cover and hide
          personal names, dates, and portraits.
        </p>
      )}
    </div>
  );
};

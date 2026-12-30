import {
  CALENDAR_MILESTONE_CATEGORIES,
  type CalendarMilestone,
  type CalendarMilestoneCategory,
  type CalendarTokenResponse,
  extractCalendarMilestones,
  serializeMilestonesToIcs,
} from '@kinloom/core';
import type React from 'react';
import { useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { triggerTextDownload } from '../browser/download.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import { resolveCalendarFeedSupport } from '../lib/feedSupport.js';
import {
  CATEGORY_MIN_SELECTED_MESSAGE,
  FeedCategorySection,
  FeedLinkSection,
  FeedRotateLinkControl,
  type FeedTokenMessages,
  useCopyFeedLink,
  useFeedToken,
} from './FeedSubscriptionParts.js';
import { StatusAnnouncer, useStatusAnnouncement } from './StatusAnnouncer.js';
import styles from './SubscribeCalendarModal.module.css';

export interface SubscribeCalendarModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onRequestSignIn?: (() => void) | undefined;
}

const CATEGORY_OPTIONS: readonly {
  readonly id: CalendarMilestoneCategory;
  readonly label: string;
}[] = [
  { id: 'birthday', label: 'Birthdays' },
  { id: 'anniversary', label: 'Anniversaries' },
  { id: 'memorial', label: 'Memorials (death dates)' },
];

const CALENDAR_ROTATE_WARNING =
  'Replacing your link immediately stops your old calendar link (HTTP 401, zero grace period) and breaks updates in every calendar app until you paste the new link. Your podcast link and other family members are unaffected.';

export interface CalendarFeedUrls {
  readonly httpsUrl: string;
  readonly webcalUrl: string;
  readonly googleCalendarUrl: string | null;
  readonly outlookWebUrl: string | null;
}

export function buildCalendarFeedUrls(params: {
  readonly baseFeedUrl: string;
  readonly categories: readonly CalendarMilestoneCategory[];
  readonly calendarName?: string | undefined;
  readonly suppressThirdPartyRedirects?: boolean | undefined;
}): CalendarFeedUrls {
  let url: URL;
  try {
    url = new URL(params.baseFeedUrl);
  } catch {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://archive.example.org';
    url = new URL('/api/calendar/milestones.ics', origin);
  }

  const allSelected = params.categories.length === CALENDAR_MILESTONE_CATEGORIES.length;
  if (!allSelected && params.categories.length > 0) {
    url.searchParams.set('categories', params.categories.join(','));
  } else {
    url.searchParams.delete('categories');
  }
  url.searchParams.delete('include_living');

  const httpsUrl = url.toString();
  const webcalUrl = httpsUrl.replace(/^https?:\/\//i, 'webcal://');
  const hasBearerToken = url.searchParams.has('token') || url.searchParams.has('access_token');
  if (hasBearerToken || params.suppressThirdPartyRedirects) {
    return {
      httpsUrl,
      webcalUrl,
      googleCalendarUrl: null,
      outlookWebUrl: null,
    };
  }
  const calendarName = params.calendarName?.trim() || 'Family Archive Milestones';
  const googleCalendarUrl = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl)}`;
  const outlookWebUrl = `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(httpsUrl)}&name=${encodeURIComponent(calendarName)}`;

  return { httpsUrl, webcalUrl, googleCalendarUrl, outlookWebUrl };
}

function buildCalendarExportFilename(siteTitle: string): string {
  const slug = siteTitle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('-');
  return `${slug || 'family-archive'}-milestones.ics`;
}

/**
 * Generates and downloads a standards-compliant `.ics` file locally in the browser.
 *
 * @remarks
 * Privacy state: consumes `milestones` already filtered by {@link extractCalendarMilestones}
 * against `bundle.people`, `bundle.events`, `siteConfig.privacy`, and the current year.
 * Living people and events involving or naming a living relative are excluded fail-closed.
 */
function triggerIcsDownload(params: {
  readonly milestones: readonly CalendarMilestone[];
  readonly calendarName: string;
  readonly calendarDescription?: string | undefined;
  readonly siteOrigin: string;
  readonly filename: string;
}): void {
  const icsText = serializeMilestonesToIcs(params.milestones, {
    calendarName: params.calendarName,
    calendarDescription: params.calendarDescription,
    siteOrigin: params.siteOrigin,
    dtstampDate: new Date(),
  });
  triggerTextDownload(params.filename, icsText, 'text/calendar;charset=utf-8');
}

function computePrivacyNoticeText(
  supportsCalendarFeeds: boolean,
  effectivePrivate: boolean,
  isPersonal: boolean
): string {
  if (!supportsCalendarFeeds) {
    return 'Download a one-time .ics snapshot for your calendar app (future archive updates will not sync automatically). Living relatives are always excluded.';
  }
  if (!effectivePrivate) {
    if (isPersonal) {
      return 'Public archive (personal link): living relatives are always excluded. This link is tied to your account. Keep it private, because replacing it immediately stops your old calendar link from working.';
    }
    return 'Public archive feed: living relatives are always excluded to protect privacy.';
  }
  return 'Private feed: living relatives are always excluded. Keep your personal link private. Replacing it immediately stops your old calendar link from updating in all calendar apps (your podcast link and other family members are unaffected).';
}

function formatMilestoneCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'milestone' : 'milestones'}`;
}

function toggleCategorySelection(
  prev: readonly CalendarMilestoneCategory[],
  category: CalendarMilestoneCategory
): readonly CalendarMilestoneCategory[] {
  if (prev.includes(category)) {
    return prev.length <= 1 ? prev : prev.filter((c) => c !== category);
  }
  return CALENDAR_MILESTONE_CATEGORIES.filter((c) => c === category || prev.includes(c));
}

const DownloadIcon: React.FC = () => (
  <svg
    className={cx(styles, 'calendar-download-icon')}
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M8 2.5v7.5m0 0l-3-3m3 3l3-3M2.5 12.5h11" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const CalendarFooter: React.FC<{
  readonly feedReady: boolean;
  readonly googleCalendarUrl: string | null;
  readonly outlookWebUrl: string | null;
  readonly webcalUrl: string;
  readonly milestoneCount: number;
  readonly canDownloadIcs: boolean;
  readonly canRotate: boolean;
  readonly rotating: boolean;
  readonly loadingToken: boolean;
  readonly onDownloadIcs: () => void;
  readonly onRotate: () => void;
}> = ({
  feedReady,
  googleCalendarUrl,
  outlookWebUrl,
  webcalUrl,
  milestoneCount,
  canDownloadIcs,
  canRotate,
  rotating,
  loadingToken,
  onDownloadIcs,
  onRotate,
}) => {
  const hasThirdPartyLinks = Boolean(googleCalendarUrl || outlookWebUrl);
  return (
    <div className={cx(styles, 'calendar-footer')}>
      <div className={cx(styles, 'calendar-primary-actions')}>
        {googleCalendarUrl && (
          <a
            href={feedReady ? googleCalendarUrl : undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={!feedReady}
            className={cx(styles, 'calendar-primary-btn')}
          >
            Add to Google Calendar
          </a>
        )}
        {outlookWebUrl && (
          <a
            href={feedReady ? outlookWebUrl : undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={!feedReady}
            className={cx(styles, 'calendar-secondary-btn')}
          >
            Add to Outlook Web
          </a>
        )}
        <a
          href={feedReady ? webcalUrl : undefined}
          aria-disabled={!feedReady}
          className={cx(styles, hasThirdPartyLinks ? 'calendar-tertiary-btn' : 'calendar-primary-btn')}
        >
          Open in Calendar App
        </a>
      </div>
      {!hasThirdPartyLinks && (
        <p
          className={cx(styles, 'calendar-privacy-text')}
          data-testid="calendar-private-third-party-guidance"
        >
          For Google Calendar or Outlook, copy your personal link above and paste it into “From URL” or
          “Subscribe from web” directly so your token is not exposed in an outbound redirect URL.
        </p>
      )}
      <div className={cx(styles, 'calendar-utility-row')}>
        <button
          type="button"
          className={cx(styles, 'calendar-download-link-btn')}
          disabled={!canDownloadIcs}
          onClick={onDownloadIcs}
        >
          <DownloadIcon />
          <span>
            {milestoneCount > 0
              ? `Download .ics File (${formatMilestoneCountLabel(milestoneCount)})`
              : 'Download .ics File'}
          </span>
        </button>
        {canRotate && (
          <FeedRotateLinkControl
            styles={styles}
            classPrefix="calendar"
            rotating={rotating}
            loadingToken={loadingToken}
            warningText={CALENDAR_ROTATE_WARNING}
            onRotate={onRotate}
          />
        )}
      </div>
    </div>
  );
};

const CalendarStaticExportBody: React.FC<{
  readonly selectedCategories: readonly CalendarMilestoneCategory[];
  readonly onToggleCategory: (category: CalendarMilestoneCategory) => void;
  readonly onBlockedCategoryToggle: () => void;
  readonly privacyNoticeText: string;
  readonly milestoneCount: number;
  readonly canDownloadIcs: boolean;
  readonly onDownloadIcs: () => void;
}> = ({
  selectedCategories,
  onToggleCategory,
  onBlockedCategoryToggle,
  privacyNoticeText,
  milestoneCount,
  canDownloadIcs,
  onDownloadIcs,
}) => (
  <div data-testid="calendar-static-export">
    <FeedCategorySection
      label="Milestone Categories"
      options={CATEGORY_OPTIONS}
      selected={selectedCategories}
      onToggle={onToggleCategory}
      onBlockedToggle={onBlockedCategoryToggle}
    />

    <div className={cx(styles, 'calendar-privacy-box')}>
      <p className={cx(styles, 'calendar-privacy-text')}>{privacyNoticeText}</p>
    </div>

    <p className={cx(styles, 'calendar-export-summary')} data-testid="calendar-export-count">
      {milestoneCount > 0
        ? `${formatMilestoneCountLabel(milestoneCount)} ready to export as a recurring .ics calendar file.`
        : 'No recurring milestones match the selected categories.'}
    </p>

    <div className={cx(styles, 'calendar-footer')}>
      <button
        type="button"
        className={cx(styles, 'calendar-primary-btn')}
        disabled={!canDownloadIcs}
        onClick={onDownloadIcs}
      >
        <DownloadIcon />
        <span>
          {milestoneCount > 0
            ? `Download .ics File (${formatMilestoneCountLabel(milestoneCount)})`
            : 'Download .ics File'}
        </span>
      </button>
    </div>
  </div>
);
const CALENDAR_TOKEN_MESSAGES: FeedTokenMessages = {
  loadError: 'Unable to load your personal calendar subscription link.',
  rotateSuccess:
    'New calendar link created. Your previous calendar link no longer works. Replace the subscription URL in each calendar app.',
  rotateError: 'Unable to replace your calendar link.',
};

const SubscribeCalendarBody: React.FC<{
  readonly supportsCalendarFeeds: boolean;
  readonly isStaticCalendarFeed: boolean;
  readonly requiresSignInForPrivate: boolean;
  readonly onRequestSignIn?: (() => void) | undefined;
  readonly errorMessage: string | null;
  readonly selectedCategories: readonly CalendarMilestoneCategory[];
  readonly onToggleCategory: (category: CalendarMilestoneCategory) => void;
  readonly onBlockedCategoryToggle: () => void;
  readonly privacyNoticeText: string;
  readonly inputId: string;
  readonly canFetchPersonalToken: boolean;
  readonly canRotate: boolean;
  readonly loadingToken: boolean;
  readonly rotating: boolean;
  readonly feedReady: boolean;
  readonly urls: CalendarFeedUrls;
  readonly milestoneCount: number;
  readonly canDownloadIcs: boolean;
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onDownloadIcs: () => void;
  readonly onRotate: () => void;
}> = ({
  supportsCalendarFeeds,
  isStaticCalendarFeed,
  requiresSignInForPrivate,
  onRequestSignIn,
  errorMessage,
  selectedCategories,
  onToggleCategory,
  onBlockedCategoryToggle,
  privacyNoticeText,
  inputId,
  canFetchPersonalToken,
  canRotate,
  loadingToken,
  rotating,
  feedReady,
  urls,
  milestoneCount,
  canDownloadIcs,
  copied,
  onCopy,
  onDownloadIcs,
  onRotate,
}) => {
  if (requiresSignInForPrivate) {
    return (
      <div data-testid="calendar-signin-required">
        <div className={cx(styles, 'calendar-privacy-box')}>
          <p className={cx(styles, 'calendar-privacy-text')}>
            Private archive calendar subscriptions and exports require a signed-in family member account.
            Invite-only viewing links do not include personal calendar subscription links.
          </p>
        </div>
        {onRequestSignIn && (
          <div className={cx(styles, 'calendar-footer')}>
            <button type="button" className={cx(styles, 'calendar-primary-btn')} onClick={onRequestSignIn}>
              Sign In to Subscribe
            </button>
          </div>
        )}
      </div>
    );
  }
  if (!supportsCalendarFeeds) {
    return (
      <CalendarStaticExportBody
        selectedCategories={selectedCategories}
        onToggleCategory={onToggleCategory}
        onBlockedCategoryToggle={onBlockedCategoryToggle}
        privacyNoticeText={privacyNoticeText}
        milestoneCount={milestoneCount}
        canDownloadIcs={canDownloadIcs}
        onDownloadIcs={onDownloadIcs}
      />
    );
  }
  return (
    <>
      {errorMessage && (
        <div className={cx(styles, 'calendar-error')} role="alert">
          {errorMessage}
        </div>
      )}

      <FeedCategorySection
        label={isStaticCalendarFeed ? 'Download Categories (.ics file)' : 'Milestone Categories'}
        hint={
          isStaticCalendarFeed
            ? 'Filters the downloaded .ics file only; the subscription link below always includes all categories.'
            : undefined
        }
        options={CATEGORY_OPTIONS}
        selected={selectedCategories}
        onToggle={onToggleCategory}
        onBlockedToggle={onBlockedCategoryToggle}
      />

      <div className={cx(styles, 'calendar-privacy-box')}>
        <p className={cx(styles, 'calendar-privacy-text')}>{privacyNoticeText}</p>
      </div>

      <FeedLinkSection
        styles={styles}
        classPrefix="calendar"
        inputId={inputId}
        isPersonal={canFetchPersonalToken}
        loadingToken={loadingToken}
        feedReady={feedReady}
        httpsUrl={urls.httpsUrl}
        copied={copied}
        onCopy={onCopy}
      />

      <CalendarFooter
        feedReady={feedReady}
        googleCalendarUrl={urls.googleCalendarUrl}
        outlookWebUrl={urls.outlookWebUrl}
        webcalUrl={urls.webcalUrl}
        milestoneCount={milestoneCount}
        canDownloadIcs={canDownloadIcs}
        canRotate={canRotate}
        rotating={rotating}
        loadingToken={loadingToken}
        onDownloadIcs={onDownloadIcs}
        onRotate={onRotate}
      />
    </>
  );
};

interface CalendarModalAccessState {
  readonly supportsCalendarFeeds: boolean;
  readonly isStaticCalendarFeed: boolean;
  readonly staticCalendarUrl: string | null;
  readonly isPrivateArchive: boolean;
  readonly requiresSignInForPrivate: boolean;
  readonly canFetchPersonalToken: boolean;
  readonly canRotate: boolean;
}

function deriveCalendarModalAccessState(params: {
  readonly bundle: ReturnType<typeof useArchiveData>['bundle'];
  readonly siteConfig: ReturnType<typeof useArchiveData>['siteConfig'];
  readonly session: ReturnType<typeof useArchiveData>['session'];
  readonly dataSource: ReturnType<typeof useArchiveData>['dataSource'];
}): CalendarModalAccessState {
  const calendarSupport = resolveCalendarFeedSupport(params.dataSource, params.siteConfig.site.canonicalUrl);
  const isSignedInUser = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isPrivateArchive = params.bundle?.meta.build_mode === 'private';
  const requiresSignInForPrivate = isPrivateArchive && !isSignedInUser;
  const canFetchPersonalToken = Boolean(isSignedInUser && params.dataSource.getCalendarToken);
  const canRotate = Boolean(canFetchPersonalToken && params.dataSource.rotateCalendarToken);
  // Suppress canonical static calendar URLs on private archives even when token helpers are unavailable.
  const staticCalendarUrl = isPrivateArchive ? null : calendarSupport.staticCalendarUrl;
  const isStaticCalendarFeed = isPrivateArchive ? false : calendarSupport.isStaticCalendarFeed;
  return {
    supportsCalendarFeeds: isPrivateArchive
      ? Boolean(params.dataSource.getCalendarToken)
      : calendarSupport.supportsCalendarFeeds,
    isStaticCalendarFeed,
    staticCalendarUrl,
    isPrivateArchive,
    requiresSignInForPrivate,
    canFetchPersonalToken,
    canRotate,
  };
}

function resolveCalendarOrigin(): string {
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin;
  }
  return 'https://archive.example.org';
}

const SubscribeCalendarModalContent: React.FC<SubscribeCalendarModalProps> = ({
  open,
  onClose,
  onRequestSignIn,
}) => {
  const { bundle, siteConfig, session, dataSource } = useArchiveData();
  const titleId = useId();
  const inputId = useId();
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({ open, onClose });

  const access = deriveCalendarModalAccessState({ bundle, siteConfig, session, dataSource });

  const [selectedCategories, setSelectedCategories] = useState<readonly CalendarMilestoneCategory[]>(
    CALENDAR_MILESTONE_CATEGORIES
  );

  const { message: statusMessage, announce: announceStatus } = useStatusAnnouncement();

  const { tokenInfo, loadingToken, rotating, errorMessage, handleRotateToken } =
    useFeedToken<CalendarTokenResponse>({
      open,
      canFetchPersonalToken: access.canFetchPersonalToken,
      dataSource,
      getToken: dataSource.getCalendarToken,
      rotateToken: dataSource.rotateCalendarToken,
      messages: CALENDAR_TOKEN_MESSAGES,
      onStatusMessage: announceStatus,
    });

  const fallbackOrigin = resolveCalendarOrigin();
  const calendarName = `${siteConfig.site.title} Milestones`;
  const calendarDescription =
    siteConfig.site.description?.trim() ||
    `Recurring historical birthdays, anniversaries, and memorials from ${siteConfig.site.title}.`;
  const baseFeedUrl =
    tokenInfo?.feed_url ?? access.staticCalendarUrl ?? `${fallbackOrigin}/api/calendar/milestones.ics`;
  const effectivePrivate = tokenInfo ? tokenInfo.archive_mode === 'private' : access.isPrivateArchive;

  const urls = useMemo(
    () =>
      buildCalendarFeedUrls({
        baseFeedUrl,
        categories: access.isStaticCalendarFeed ? CALENDAR_MILESTONE_CATEGORIES : selectedCategories,
        calendarName,
        suppressThirdPartyRedirects: access.canFetchPersonalToken,
      }),
    [baseFeedUrl, access.isStaticCalendarFeed, access.canFetchPersonalToken, selectedCategories, calendarName]
  );

  const { copied, handleCopyLink } = useCopyFeedLink(
    urls.httpsUrl,
    'Calendar subscription link copied to clipboard.',
    announceStatus
  );

  const extractedMilestones = useMemo(() => {
    if (!bundle || access.requiresSignInForPrivate) {
      return [];
    }
    return extractCalendarMilestones({
      people: bundle.people,
      events: bundle.events,
      privacy: siteConfig.privacy,
      referenceYear: new Date().getUTCFullYear(),
      categories: selectedCategories,
    });
  }, [bundle, access.requiresSignInForPrivate, siteConfig.privacy, selectedCategories]);

  const canDownloadIcs = Boolean(
    bundle && !access.requiresSignInForPrivate && extractedMilestones.length > 0
  );
  const handleDownloadIcs = (): void => {
    if (!canDownloadIcs) {
      return;
    }
    const filename = buildCalendarExportFilename(siteConfig.site.title);
    triggerIcsDownload({
      milestones: extractedMilestones,
      calendarName,
      calendarDescription,
      siteOrigin: fallbackOrigin,
      filename,
    });
    announceStatus(`Downloaded ${formatMilestoneCountLabel(extractedMilestones.length)} to ${filename}.`);
  };

  const privacyNoticeText = computePrivacyNoticeText(
    access.supportsCalendarFeeds,
    effectivePrivate,
    access.canFetchPersonalToken
  );
  const feedReady =
    access.supportsCalendarFeeds &&
    !access.requiresSignInForPrivate &&
    !loadingToken &&
    (!access.canFetchPersonalToken || Boolean(tokenInfo));

  const modalContent = (
    <div className={cx(styles, 'calendar-backdrop')} data-testid="subscribe-calendar-backdrop">
      <button
        type="button"
        className={cx(styles, 'calendar-backdrop-dismiss')}
        aria-label="Close calendar subscription dialog"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className={cx(styles, 'calendar-dialog')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="subscribe-calendar-modal"
      >
        <div className={cx(styles, 'calendar-header')}>
          <h2 id={titleId} className={cx(styles, 'calendar-title')}>
            {access.supportsCalendarFeeds ? 'Subscribe to Family Calendar' : 'Export Family Calendar'}
          </h2>
          <button
            type="button"
            className={cx(styles, 'calendar-close-btn')}
            aria-label="Close calendar subscription dialog"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p className={cx(styles, 'calendar-subtitle')}>
          {access.supportsCalendarFeeds
            ? 'Follow recurring historical birthdays, anniversaries, and memorials (exact dates only) in Apple Calendar, Google Calendar, or Outlook.'
            : 'Download recurring historical birthdays, anniversaries, and memorials (exact dates only) as an .ics file for Apple Calendar, Google Calendar, or Outlook.'}
        </p>

        <SubscribeCalendarBody
          supportsCalendarFeeds={access.supportsCalendarFeeds}
          isStaticCalendarFeed={access.isStaticCalendarFeed}
          requiresSignInForPrivate={access.requiresSignInForPrivate}
          onRequestSignIn={onRequestSignIn}
          errorMessage={errorMessage}
          selectedCategories={selectedCategories}
          onToggleCategory={(category) => {
            setSelectedCategories((prev) => toggleCategorySelection(prev, category));
          }}
          onBlockedCategoryToggle={() => {
            announceStatus(CATEGORY_MIN_SELECTED_MESSAGE);
          }}
          privacyNoticeText={privacyNoticeText}
          inputId={inputId}
          canFetchPersonalToken={access.canFetchPersonalToken}
          canRotate={access.canRotate}
          loadingToken={loadingToken}
          rotating={rotating}
          feedReady={feedReady}
          urls={urls}
          milestoneCount={extractedMilestones.length}
          canDownloadIcs={canDownloadIcs}
          copied={copied}
          onCopy={() => {
            void handleCopyLink();
          }}
          onDownloadIcs={handleDownloadIcs}
          onRotate={() => {
            void handleRotateToken();
          }}
        />

        {statusMessage && (
          <output aria-hidden="true" className={cx(styles, 'calendar-status')}>
            {statusMessage}
          </output>
        )}
        <StatusAnnouncer message={statusMessage} />
      </div>
    </div>
  );

  return typeof document === 'undefined' ? modalContent : createPortal(modalContent, document.body);
};

export const SubscribeCalendarModal: React.FC<SubscribeCalendarModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <SubscribeCalendarModalContent {...props} />;
};

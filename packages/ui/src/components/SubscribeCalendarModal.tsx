import {
  CALENDAR_MILESTONE_CATEGORIES,
  type CalendarMilestone,
  type CalendarMilestoneCategory,
  type CalendarTokenResponse,
  extractCalendarMilestones,
  serializeMilestonesToIcs,
} from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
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
  { id: 'memorial', label: 'Memorials' },
];

export interface CalendarFeedUrls {
  readonly httpsUrl: string;
  readonly webcalUrl: string;
  readonly googleCalendarUrl: string;
  readonly outlookWebUrl: string;
}

export function buildCalendarFeedUrls(params: {
  readonly baseFeedUrl: string;
  readonly categories: readonly CalendarMilestoneCategory[];
  readonly calendarName?: string | undefined;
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
  readonly siteOrigin: string;
  readonly filename: string;
}): void {
  const icsText = serializeMilestonesToIcs(params.milestones, {
    calendarName: params.calendarName,
    siteOrigin: params.siteOrigin,
    dtstampDate: new Date(),
  });
  const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = params.filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

function computePrivacyNoticeText(supportsCalendarFeeds: boolean, effectivePrivate: boolean): string {
  if (!supportsCalendarFeeds) {
    return 'Static archive export: living relatives are automatically excluded to protect privacy. Generated locally in your browser with no server request.';
  }
  if (!effectivePrivate) {
    return 'Public archive feed: living relatives are automatically excluded to protect privacy.';
  }
  return 'Private archive feed: living relatives are automatically excluded to protect privacy. Keep your personal subscription link private and rotate it if shared.';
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

const CalendarCategorySection: React.FC<{
  readonly selectedCategories: readonly CalendarMilestoneCategory[];
  readonly onToggleCategory: (category: CalendarMilestoneCategory) => void;
}> = ({ selectedCategories, onToggleCategory }) => (
  <div className={cx(styles, 'calendar-section')}>
    <span className={cx(styles, 'calendar-section-label')}>Milestone Categories</span>
    <div className={cx(styles, 'calendar-categories')}>
      {CATEGORY_OPTIONS.map((option) => (
        <label key={option.id} className={cx(styles, 'calendar-checkbox-label')}>
          <input
            type="checkbox"
            className={cx(styles, 'calendar-checkbox')}
            checked={selectedCategories.includes(option.id)}
            onChange={() => {
              onToggleCategory(option.id);
            }}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  </div>
);

const CalendarLinkSection: React.FC<{
  readonly inputId: string;
  readonly isPersonal: boolean;
  readonly loadingToken: boolean;
  readonly feedReady: boolean;
  readonly httpsUrl: string;
  readonly copied: boolean;
  readonly onCopy: () => void;
}> = ({ inputId, isPersonal, loadingToken, feedReady, httpsUrl, copied, onCopy }) => (
  <div className={cx(styles, 'calendar-link-section')}>
    <label htmlFor={inputId} className={cx(styles, 'calendar-section-label')}>
      {isPersonal ? 'Personal Subscription Link' : 'Archive Subscription Link'}
    </label>
    <div className={cx(styles, 'calendar-link-row')}>
      <input
        id={inputId}
        type="text"
        readOnly
        spellCheck={false}
        translate="no"
        className={cx(styles, 'calendar-link-input')}
        value={loadingToken ? 'Preparing subscription link…' : httpsUrl}
        onFocus={(e) => {
          e.currentTarget.select();
        }}
      />
      <button
        type="button"
        className={cx(styles, 'calendar-copy-btn')}
        disabled={!feedReady}
        onClick={onCopy}
      >
        {copied ? 'Copied' : 'Copy Link'}
      </button>
    </div>
  </div>
);

const CalendarFooter: React.FC<{
  readonly feedReady: boolean;
  readonly googleCalendarUrl: string;
  readonly outlookWebUrl: string;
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
}) => (
  <div className={cx(styles, 'calendar-footer')}>
    <div className={cx(styles, 'calendar-primary-actions')}>
      <a
        href={feedReady ? googleCalendarUrl : undefined}
        target="_blank"
        rel="noopener noreferrer"
        aria-disabled={!feedReady}
        className={cx(styles, 'calendar-primary-btn')}
      >
        Add to Google Calendar
      </a>
      <a
        href={feedReady ? outlookWebUrl : undefined}
        target="_blank"
        rel="noopener noreferrer"
        aria-disabled={!feedReady}
        className={cx(styles, 'calendar-secondary-btn')}
      >
        Add to Outlook Web
      </a>
      <a
        href={feedReady ? webcalUrl : undefined}
        aria-disabled={!feedReady}
        className={cx(styles, 'calendar-tertiary-btn')}
      >
        Open in Calendar App
      </a>
    </div>
    <div className={cx(styles, 'calendar-utility-row')}>
      <button
        type="button"
        className={cx(styles, 'calendar-download-link-btn')}
        disabled={!canDownloadIcs}
        onClick={onDownloadIcs}
      >
        <DownloadIcon />
        <span>Download .ics File ({formatMilestoneCountLabel(milestoneCount)})</span>
      </button>
      {canRotate && (
        <button
          type="button"
          className={cx(styles, 'calendar-rotate-btn')}
          disabled={rotating || loadingToken}
          onClick={onRotate}
        >
          {rotating ? 'Rotating…' : 'Rotate Feed Link'}
        </button>
      )}
    </div>
  </div>
);

const CalendarStaticExportBody: React.FC<{
  readonly selectedCategories: readonly CalendarMilestoneCategory[];
  readonly onToggleCategory: (category: CalendarMilestoneCategory) => void;
  readonly privacyNoticeText: string;
  readonly milestoneCount: number;
  readonly canDownloadIcs: boolean;
  readonly onDownloadIcs: () => void;
}> = ({
  selectedCategories,
  onToggleCategory,
  privacyNoticeText,
  milestoneCount,
  canDownloadIcs,
  onDownloadIcs,
}) => (
  <div data-testid="calendar-static-export">
    <CalendarCategorySection selectedCategories={selectedCategories} onToggleCategory={onToggleCategory} />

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

interface CalendarFeedTokenState {
  tokenInfo: CalendarTokenResponse | null;
  loadingToken: boolean;
  rotating: boolean;
  errorMessage: string | null;
  statusMessage: string;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
  handleRotateToken: () => Promise<void>;
}

function useCalendarFeedToken(
  open: boolean,
  canFetchPersonalToken: boolean,
  dataSource: ReturnType<typeof useArchiveData>['dataSource']
): CalendarFeedTokenState {
  const [tokenInfo, setTokenInfo] = useState<CalendarTokenResponse | null>(null);
  const [loadingToken, setLoadingToken] = useState<boolean>(false);
  const [rotating, setRotating] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');

  useEffect(() => {
    const fetchToken = dataSource.getCalendarToken;
    if (!open || !canFetchPersonalToken || !fetchToken) {
      return;
    }
    let cancelled = false;
    setLoadingToken(true);
    setErrorMessage(null);
    fetchToken
      .call(dataSource)
      .then((res) => {
        if (!cancelled) {
          setTokenInfo(res);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to load your personal calendar subscription link.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingToken(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, canFetchPersonalToken, dataSource]);

  const handleRotateToken = async (): Promise<void> => {
    if (!dataSource.rotateCalendarToken || rotating) {
      return;
    }
    setRotating(true);
    setErrorMessage(null);
    try {
      const next = await dataSource.rotateCalendarToken();
      setTokenInfo(next);
      setStatusMessage('Feed link rotated. Previous calendar links have been revoked.');
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to rotate your calendar link.');
    } finally {
      setRotating(false);
    }
  };

  return {
    tokenInfo,
    loadingToken,
    rotating,
    errorMessage,
    statusMessage,
    setStatusMessage,
    handleRotateToken,
  };
}

const SubscribeCalendarBody: React.FC<{
  readonly supportsCalendarFeeds: boolean;
  readonly requiresSignInForPrivate: boolean;
  readonly onRequestSignIn?: (() => void) | undefined;
  readonly errorMessage: string | null;
  readonly selectedCategories: readonly CalendarMilestoneCategory[];
  readonly onToggleCategory: (category: CalendarMilestoneCategory) => void;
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
  requiresSignInForPrivate,
  onRequestSignIn,
  errorMessage,
  selectedCategories,
  onToggleCategory,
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
            Invite-only viewing links do not issue personal calendar feed tokens.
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

      <CalendarCategorySection selectedCategories={selectedCategories} onToggleCategory={onToggleCategory} />

      <div className={cx(styles, 'calendar-privacy-box')}>
        <p className={cx(styles, 'calendar-privacy-text')}>{privacyNoticeText}</p>
      </div>

      <CalendarLinkSection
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
  readonly isPrivateArchive: boolean;
  readonly requiresSignInForPrivate: boolean;
  readonly canFetchPersonalToken: boolean;
  readonly canRotate: boolean;
}

function deriveCalendarModalAccessState(params: {
  readonly bundle: ReturnType<typeof useArchiveData>['bundle'];
  readonly session: ReturnType<typeof useArchiveData>['session'];
  readonly dataSource: ReturnType<typeof useArchiveData>['dataSource'];
}): CalendarModalAccessState {
  const supportsCalendarFeeds = Boolean(params.dataSource.getCalendarToken);
  const isSignedInUser = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isPrivateArchive = params.bundle?.meta.build_mode === 'private';
  const requiresSignInForPrivate = isPrivateArchive && !isSignedInUser;
  const canFetchPersonalToken = Boolean(isSignedInUser && params.dataSource.getCalendarToken);
  const canRotate = Boolean(canFetchPersonalToken && params.dataSource.rotateCalendarToken);
  return {
    supportsCalendarFeeds,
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

function useCopyFeedLink(
  httpsUrl: string,
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>
): { readonly copied: boolean; readonly handleCopyLink: () => Promise<void> } {
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopyLink = async (): Promise<void> => {
    try {
      await navigator.clipboard?.writeText(httpsUrl);
      setCopied(true);
      setStatusMessage('Calendar subscription link copied to clipboard.');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      setStatusMessage('Select the link field to copy your subscription URL.');
    }
  };

  return { copied, handleCopyLink };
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

  const access = deriveCalendarModalAccessState({ bundle, session, dataSource });

  const [selectedCategories, setSelectedCategories] = useState<readonly CalendarMilestoneCategory[]>(
    CALENDAR_MILESTONE_CATEGORIES
  );

  const {
    tokenInfo,
    loadingToken,
    rotating,
    errorMessage,
    statusMessage,
    setStatusMessage,
    handleRotateToken,
  } = useCalendarFeedToken(open, access.canFetchPersonalToken, dataSource);

  const fallbackOrigin = resolveCalendarOrigin();
  const calendarName = `${siteConfig.site.title} Milestones`;
  const baseFeedUrl = tokenInfo?.feed_url ?? `${fallbackOrigin}/api/calendar/milestones.ics`;
  const effectivePrivate = tokenInfo ? tokenInfo.archive_mode === 'private' : access.isPrivateArchive;

  const urls = useMemo(
    () =>
      buildCalendarFeedUrls({
        baseFeedUrl,
        categories: selectedCategories,
        calendarName,
      }),
    [baseFeedUrl, selectedCategories, calendarName]
  );

  const { copied, handleCopyLink } = useCopyFeedLink(urls.httpsUrl, setStatusMessage);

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
      siteOrigin: fallbackOrigin,
      filename,
    });
    setStatusMessage(`Downloaded ${formatMilestoneCountLabel(extractedMilestones.length)} to ${filename}.`);
  };

  const privacyNoticeText = computePrivacyNoticeText(access.supportsCalendarFeeds, effectivePrivate);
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
            aria-label="Close modal"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p className={cx(styles, 'calendar-subtitle')}>
          {access.supportsCalendarFeeds
            ? 'Follow recurring historical birthdays, anniversaries, and memorials in Apple Calendar, Google Calendar, or Outlook.'
            : 'Download recurring historical birthdays, anniversaries, and memorials as an .ics file for Apple Calendar, Google Calendar, or Outlook.'}
        </p>

        <SubscribeCalendarBody
          supportsCalendarFeeds={access.supportsCalendarFeeds}
          requiresSignInForPrivate={access.requiresSignInForPrivate}
          onRequestSignIn={onRequestSignIn}
          errorMessage={errorMessage}
          selectedCategories={selectedCategories}
          onToggleCategory={(category) => {
            setSelectedCategories((prev) => toggleCategorySelection(prev, category));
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
          <output aria-live="polite" className={cx(styles, 'calendar-status')}>
            {statusMessage}
          </output>
        )}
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

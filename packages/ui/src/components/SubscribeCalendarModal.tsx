import {
  CALENDAR_MILESTONE_CATEGORIES,
  type CalendarMilestoneCategory,
  type CalendarTokenResponse,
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

export function buildCalendarFeedUrls(params: {
  readonly baseFeedUrl: string;
  readonly categories: readonly CalendarMilestoneCategory[];
}): { readonly httpsUrl: string; readonly webcalUrl: string } {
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
  return { httpsUrl, webcalUrl };
}

function computePrivacyNoticeText(effectivePrivate: boolean): string {
  if (!effectivePrivate) {
    return 'Public archive feed: living relatives are automatically excluded to protect privacy.';
  }
  return 'Private archive feed: living relatives are automatically excluded to protect privacy. Keep your personal subscription link private and rotate it if shared.';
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
  readonly webcalUrl: string;
  readonly canRotate: boolean;
  readonly rotating: boolean;
  readonly loadingToken: boolean;
  readonly onRotate: () => void;
}> = ({ feedReady, webcalUrl, canRotate, rotating, loadingToken, onRotate }) => (
  <div className={cx(styles, 'calendar-footer')}>
    <a
      href={feedReady ? webcalUrl : undefined}
      aria-disabled={!feedReady}
      className={cx(styles, 'calendar-primary-btn')}
    >
      Open in Calendar App
    </a>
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
  supportsCalendarFeeds: boolean;
  requiresSignInForPrivate: boolean;
  onRequestSignIn?: (() => void) | undefined;
  errorMessage: string | null;
  selectedCategories: readonly CalendarMilestoneCategory[];
  onToggleCategory: (category: CalendarMilestoneCategory) => void;
  privacyNoticeText: string;
  inputId: string;
  canFetchPersonalToken: boolean;
  canRotate: boolean;
  loadingToken: boolean;
  rotating: boolean;
  feedReady: boolean;
  httpsUrl: string;
  webcalUrl: string;
  copied: boolean;
  onCopy: () => void;
  onRotate: () => void;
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
  httpsUrl,
  webcalUrl,
  copied,
  onCopy,
  onRotate,
}) => {
  if (!supportsCalendarFeeds) {
    return (
      <div className={cx(styles, 'calendar-privacy-box')} data-testid="calendar-static-unsupported">
        <p className={cx(styles, 'calendar-privacy-text')}>
          Live calendar subscriptions are available on server-hosted Kinloom archives and are not supported on
          static sites.
        </p>
      </div>
    );
  }
  if (requiresSignInForPrivate) {
    return (
      <div data-testid="calendar-signin-required">
        <div className={cx(styles, 'calendar-privacy-box')}>
          <p className={cx(styles, 'calendar-privacy-text')}>
            Private archive calendar subscriptions require a signed-in family member account. Invite-only
            viewing links do not issue personal calendar feed tokens.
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
        httpsUrl={httpsUrl}
        copied={copied}
        onCopy={onCopy}
      />

      <CalendarFooter
        feedReady={feedReady}
        webcalUrl={webcalUrl}
        canRotate={canRotate}
        rotating={rotating}
        loadingToken={loadingToken}
        onRotate={onRotate}
      />
    </>
  );
};

const SubscribeCalendarModalContent: React.FC<SubscribeCalendarModalProps> = ({
  open,
  onClose,
  onRequestSignIn,
}) => {
  const { bundle, session, dataSource } = useArchiveData();
  const titleId = useId();
  const inputId = useId();
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({ open, onClose });

  const supportsCalendarFeeds = Boolean(dataSource.getCalendarToken);
  const isSignedInUser = Boolean(session?.authenticated && session.principal_kind === 'user');
  const isPrivateArchive = bundle?.meta.build_mode === 'private';
  const requiresSignInForPrivate = isPrivateArchive && !isSignedInUser;
  const canFetchPersonalToken = Boolean(isSignedInUser && dataSource.getCalendarToken);

  const [selectedCategories, setSelectedCategories] = useState<readonly CalendarMilestoneCategory[]>(
    CALENDAR_MILESTONE_CATEGORIES
  );
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  const {
    tokenInfo,
    loadingToken,
    rotating,
    errorMessage,
    statusMessage,
    setStatusMessage,
    handleRotateToken,
  } = useCalendarFeedToken(open, canFetchPersonalToken, dataSource);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const fallbackOrigin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://archive.example.org';

  const baseFeedUrl = tokenInfo?.feed_url ?? `${fallbackOrigin}/api/calendar/milestones.ics`;
  const effectivePrivate = tokenInfo ? tokenInfo.archive_mode === 'private' : isPrivateArchive;

  const { httpsUrl, webcalUrl } = useMemo(
    () =>
      buildCalendarFeedUrls({
        baseFeedUrl,
        categories: selectedCategories,
      }),
    [baseFeedUrl, selectedCategories]
  );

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

  const privacyNoticeText = computePrivacyNoticeText(effectivePrivate);
  const feedReady =
    supportsCalendarFeeds &&
    !requiresSignInForPrivate &&
    !loadingToken &&
    (!canFetchPersonalToken || Boolean(tokenInfo));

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
            Subscribe to Family Calendar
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
          Follow recurring historical birthdays, anniversaries, and memorials in Apple Calendar, Google
          Calendar, or Outlook.
        </p>

        <SubscribeCalendarBody
          supportsCalendarFeeds={supportsCalendarFeeds}
          requiresSignInForPrivate={requiresSignInForPrivate}
          onRequestSignIn={onRequestSignIn}
          errorMessage={errorMessage}
          selectedCategories={selectedCategories}
          onToggleCategory={(category) => {
            setSelectedCategories((prev) => toggleCategorySelection(prev, category));
          }}
          privacyNoticeText={privacyNoticeText}
          inputId={inputId}
          canFetchPersonalToken={canFetchPersonalToken}
          canRotate={Boolean(canFetchPersonalToken && dataSource.rotateCalendarToken)}
          loadingToken={loadingToken}
          rotating={rotating}
          feedReady={feedReady}
          httpsUrl={httpsUrl}
          webcalUrl={webcalUrl}
          copied={copied}
          onCopy={() => {
            void handleCopyLink();
          }}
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

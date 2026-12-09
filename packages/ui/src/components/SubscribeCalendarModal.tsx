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
  readonly includeLiving: boolean;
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

  if (params.includeLiving) {
    url.searchParams.set('include_living', '1');
  } else {
    url.searchParams.delete('include_living');
  }

  const httpsUrl = url.toString();
  const webcalUrl = httpsUrl.replace(/^https?:\/\//i, 'webcal://');
  return { httpsUrl, webcalUrl };
}

function computePrivacyNoticeText(effectivePrivate: boolean, showingLiving: boolean): string {
  if (!effectivePrivate) {
    return 'Public archive feed: living relatives are automatically excluded to protect privacy.';
  }
  if (showingLiving) {
    return "Private archive feed: includes living relatives' birthdays. Keep your personal subscription link private and rotate it if shared.";
  }
  return 'Private archive feed: living relatives are excluded unless you opt in above. Keep your personal subscription link private.';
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
  readonly canIncludeLiving: boolean;
  readonly includeLiving: boolean;
  readonly onToggleCategory: (category: CalendarMilestoneCategory) => void;
  readonly onChangeIncludeLiving: (checked: boolean) => void;
}> = ({ selectedCategories, canIncludeLiving, includeLiving, onToggleCategory, onChangeIncludeLiving }) => (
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

    {canIncludeLiving && (
      <div className={cx(styles, 'calendar-living-option')}>
        <label className={cx(styles, 'calendar-checkbox-label')}>
          <input
            type="checkbox"
            className={cx(styles, 'calendar-checkbox')}
            checked={includeLiving}
            onChange={(e) => {
              onChangeIncludeLiving(e.currentTarget.checked);
            }}
          />
          <span>Include living relatives&apos; birthdays</span>
        </label>
      </div>
    )}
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

const SubscribeCalendarModalContent: React.FC<SubscribeCalendarModalProps> = ({ open, onClose }) => {
  const { bundle, session, dataSource } = useArchiveData();
  const titleId = useId();
  const inputId = useId();
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({ open, onClose });

  const isSignedInUser = Boolean(session?.authenticated && session.principal_kind === 'user');
  const isPrivateArchive = bundle?.meta.build_mode === 'private';
  const canFetchPersonalToken = Boolean(isSignedInUser && dataSource.getCalendarToken);

  const [selectedCategories, setSelectedCategories] = useState<readonly CalendarMilestoneCategory[]>(
    CALENDAR_MILESTONE_CATEGORIES
  );
  const [includeLiving, setIncludeLiving] = useState<boolean>(false);
  const [tokenInfo, setTokenInfo] = useState<CalendarTokenResponse | null>(null);
  const [loadingToken, setLoadingToken] = useState<boolean>(false);
  const [rotating, setRotating] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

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

  const fallbackOrigin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://archive.example.org';

  const baseFeedUrl = tokenInfo?.feed_url ?? `${fallbackOrigin}/api/calendar/milestones.ics`;
  const effectivePrivate = tokenInfo ? tokenInfo.archive_mode === 'private' : isPrivateArchive;
  const canIncludeLiving = Boolean(tokenInfo?.can_include_living);

  const { httpsUrl, webcalUrl } = useMemo(
    () =>
      buildCalendarFeedUrls({
        baseFeedUrl,
        categories: selectedCategories,
        includeLiving: canIncludeLiving && includeLiving,
      }),
    [baseFeedUrl, selectedCategories, canIncludeLiving, includeLiving]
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

  const privacyNoticeText = computePrivacyNoticeText(effectivePrivate, canIncludeLiving && includeLiving);
  const feedReady = !loadingToken && (!canFetchPersonalToken || Boolean(tokenInfo));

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
          Follow recurring family birthdays, anniversaries, and memorials in Apple Calendar, Google Calendar,
          or Outlook.
        </p>

        {errorMessage && (
          <div className={cx(styles, 'calendar-error')} role="alert">
            {errorMessage}
          </div>
        )}

        <CalendarCategorySection
          selectedCategories={selectedCategories}
          canIncludeLiving={canIncludeLiving}
          includeLiving={includeLiving}
          onToggleCategory={(category) => {
            setSelectedCategories((prev) => toggleCategorySelection(prev, category));
          }}
          onChangeIncludeLiving={setIncludeLiving}
        />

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
          onCopy={() => {
            void handleCopyLink();
          }}
        />

        <CalendarFooter
          feedReady={feedReady}
          webcalUrl={webcalUrl}
          canRotate={Boolean(canFetchPersonalToken && dataSource.rotateCalendarToken)}
          rotating={rotating}
          loadingToken={loadingToken}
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

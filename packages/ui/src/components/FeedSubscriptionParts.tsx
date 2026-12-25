import type { ArchiveDataSource } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTransientFlag } from '../hooks/useTransientFlag.js';
import { cx } from '../lib/cx.js';
import partStyles from './FeedSubscriptionParts.module.css';
import { QrCodeDisclosure } from './QrCodeDisclosure.js';
import { copyToClipboard } from './shareHelpers.js';

export interface FeedTokenMessages {
  readonly loadError: string;
  readonly rotateSuccess: string;
  readonly rotateError: string;
}

export interface UseFeedTokenOptions<T> {
  readonly open: boolean;
  readonly canFetchPersonalToken: boolean;
  readonly dataSource: ArchiveDataSource;
  readonly getToken: ((this: ArchiveDataSource) => Promise<T>) | undefined;
  readonly rotateToken: ((this: ArchiveDataSource) => Promise<T>) | undefined;
  readonly messages: FeedTokenMessages;
  readonly onStatusMessage: (message: string) => void;
}

export interface FeedTokenState<T> {
  readonly tokenInfo: T | null;
  readonly loadingToken: boolean;
  readonly rotating: boolean;
  readonly errorMessage: string | null;
  readonly handleRotateToken: () => Promise<void>;
}

export function useFeedToken<T>({
  open,
  canFetchPersonalToken,
  dataSource,
  getToken,
  rotateToken,
  messages,
  onStatusMessage,
}: UseFeedTokenOptions<T>): FeedTokenState<T> {
  const [tokenInfo, setTokenInfo] = useState<T | null>(null);
  const [loadingToken, setLoadingToken] = useState<boolean>(false);
  const [rotating, setRotating] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { loadError, rotateSuccess, rotateError } = messages;
  const mountedRef = useRef(true);
  const dataSourceRef = useRef(dataSource);

  useEffect(() => {
    dataSourceRef.current = dataSource;
  }, [dataSource]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open || !canFetchPersonalToken || !getToken) {
      return;
    }
    let cancelled = false;
    setLoadingToken(true);
    setErrorMessage(null);
    getToken
      .call(dataSource)
      .then((res) => {
        if (!cancelled) {
          setTokenInfo(res);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : loadError);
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
  }, [open, canFetchPersonalToken, dataSource, getToken, loadError]);

  const handleRotateToken = async (): Promise<void> => {
    if (!rotateToken || rotating) {
      return;
    }
    const activeDataSource = dataSource;
    setRotating(true);
    setErrorMessage(null);
    try {
      const next = await rotateToken.call(activeDataSource);
      if (mountedRef.current && dataSourceRef.current === activeDataSource) {
        setTokenInfo(next);
        onStatusMessage(rotateSuccess);
      }
    } catch (err: unknown) {
      if (mountedRef.current && dataSourceRef.current === activeDataSource) {
        setErrorMessage(err instanceof Error ? err.message : rotateError);
      }
    } finally {
      if (mountedRef.current && dataSourceRef.current === activeDataSource) {
        setRotating(false);
      }
    }
  };

  return {
    tokenInfo,
    loadingToken,
    rotating,
    errorMessage,
    handleRotateToken,
  };
}

const COPY_LINK_FEEDBACK_DURATION_MS = 1800;

export interface UseCopyFeedLinkResult {
  readonly copied: boolean;
  readonly handleCopyLink: () => Promise<void>;
}

export function useCopyFeedLink(
  httpsUrl: string,
  copiedStatusMessage: string,
  onStatusMessage: (message: string) => void
): UseCopyFeedLinkResult {
  const { active: copied, trigger: triggerCopied } = useTransientFlag(COPY_LINK_FEEDBACK_DURATION_MS);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleCopyLink = async (): Promise<void> => {
    const ok = await copyToClipboard(httpsUrl);
    if (!mountedRef.current) {
      return;
    }
    if (ok) {
      triggerCopied();
      onStatusMessage(copiedStatusMessage);
    } else {
      onStatusMessage('Select the link field to copy your subscription URL.');
    }
  };

  return { copied, handleCopyLink };
}

export interface FeedCategoryOption<T extends string> {
  readonly id: T;
  readonly label: string;
}

export const CATEGORY_MIN_SELECTED_MESSAGE = 'At least one category must stay selected.';

export interface FeedCategorySectionProps<T extends string> {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly options: readonly FeedCategoryOption<T>[];
  readonly selected: readonly T[];
  readonly minSelected?: number | undefined;
  readonly onToggle: (id: T) => void;
  readonly onBlockedToggle?: (() => void) | undefined;
}

export function FeedCategorySection<T extends string>({
  label,
  hint = 'Select at least one category.',
  options,
  selected,
  minSelected = 1,
  onToggle,
  onBlockedToggle,
}: FeedCategorySectionProps<T>): React.ReactElement {
  const hintId = useId();
  const selectedSet = new Set(selected);
  const hasHint = Boolean(hint && hint.trim().length > 0);
  const isAtMinimum = selected.length <= minSelected;

  return (
    <fieldset className={cx(partStyles, 'category-section')} aria-describedby={hasHint ? hintId : undefined}>
      <legend className={cx(partStyles, 'category-legend')}>{label}</legend>
      {hasHint && (
        <p id={hintId} className={cx(partStyles, 'category-hint')}>
          {hint}
        </p>
      )}
      <div className={cx(partStyles, 'category-list')}>
        {options.map((option) => {
          const isChecked = selectedSet.has(option.id);
          const isLocked = isChecked && isAtMinimum;
          return (
            <label
              key={option.id}
              className={cx(partStyles, 'checkbox-label')}
              data-locked={isLocked ? 'true' : undefined}
            >
              <input
                type="checkbox"
                className={cx(partStyles, 'checkbox')}
                checked={isChecked}
                aria-disabled={isLocked ? 'true' : undefined}
                onChange={() => {
                  if (isLocked) {
                    onBlockedToggle?.();
                    return;
                  }
                  onToggle(option.id);
                }}
              />
              <span>{option.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export const FeedLinkSection: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly classPrefix: 'calendar' | 'podcast';
  readonly inputId: string;
  readonly isPersonal: boolean;
  readonly loadingToken: boolean;
  readonly feedReady: boolean;
  readonly httpsUrl: string;
  readonly copied: boolean;
  readonly onCopy: () => void;
}> = ({ styles, classPrefix, inputId, isPersonal, loadingToken, feedReady, httpsUrl, copied, onCopy }) => {
  const feedKindLabel = classPrefix === 'calendar' ? 'calendar' : 'podcast';
  const qrAriaLabel = isPersonal
    ? `QR code for personal ${feedKindLabel} subscription link`
    : `QR code for archive ${feedKindLabel} subscription link`;

  return (
    <div className={cx(styles, `${classPrefix}-link-section`)}>
      <label htmlFor={inputId} className={cx(styles, `${classPrefix}-section-label`)}>
        {isPersonal ? 'Personal Subscription Link' : 'Archive Subscription Link'}
      </label>
      <div className={cx(styles, `${classPrefix}-link-row`)}>
        <input
          id={inputId}
          type="text"
          readOnly
          spellCheck={false}
          translate="no"
          className={cx(styles, `${classPrefix}-link-input`)}
          value={loadingToken ? 'Preparing subscription link…' : httpsUrl}
          onFocus={(e) => {
            e.currentTarget.select();
          }}
        />
        <button
          type="button"
          className={cx(styles, `${classPrefix}-copy-btn`)}
          disabled={!feedReady}
          onClick={onCopy}
        >
          {copied ? 'Copied' : 'Copy Link'}
        </button>
      </div>
      <QrCodeDisclosure
        url={httpsUrl}
        disabled={!feedReady || loadingToken}
        isSensitiveToken={isPersonal}
        ariaLabel={qrAriaLabel}
        downloadFilename={`kinloom-${feedKindLabel}-feed-qr`}
        scanHint="Scan with your phone camera to open this feed."
      />
    </div>
  );
};

export const FeedActionFooter: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly classPrefix: 'calendar' | 'podcast';
  readonly feedReady: boolean;
  readonly appUrl: string;
  readonly appButtonLabel: string;
  readonly canRotate: boolean;
  readonly rotating: boolean;
  readonly loadingToken: boolean;
  readonly onRotate: () => void;
}> = ({
  styles,
  classPrefix,
  feedReady,
  appUrl,
  appButtonLabel,
  canRotate,
  rotating,
  loadingToken,
  onRotate,
}) => (
  <div className={cx(styles, `${classPrefix}-footer`)}>
    <a
      href={feedReady ? appUrl : undefined}
      aria-disabled={!feedReady}
      className={cx(styles, `${classPrefix}-primary-btn`)}
    >
      {appButtonLabel}
    </a>
    {canRotate && (
      <button
        type="button"
        className={cx(styles, `${classPrefix}-rotate-btn`)}
        disabled={rotating || loadingToken}
        onClick={onRotate}
      >
        {rotating ? 'Creating new link…' : 'Create New Link'}
      </button>
    )}
  </div>
);

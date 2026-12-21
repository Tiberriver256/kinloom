import type React from 'react';
import { cx } from '../lib/cx.js';
import { QrCodeDisclosure } from './QrCodeDisclosure.js';

export interface FeedCategoryOption<T extends string> {
  readonly id: T;
  readonly label: string;
}

export function FeedCategorySection<T extends string>({
  styles,
  classPrefix,
  label,
  options,
  selected,
  onToggle,
}: {
  readonly styles: Readonly<Record<string, string>>;
  readonly classPrefix: 'calendar' | 'podcast';
  readonly label: string;
  readonly options: readonly FeedCategoryOption<T>[];
  readonly selected: readonly T[];
  readonly onToggle: (id: T) => void;
}): React.ReactElement {
  const selectedSet = new Set(selected);
  return (
    <div className={cx(styles, `${classPrefix}-section`)}>
      <span className={cx(styles, `${classPrefix}-section-label`)}>{label}</span>
      <div className={cx(styles, `${classPrefix}-categories`)}>
        {options.map((option) => (
          <label key={option.id} className={cx(styles, `${classPrefix}-checkbox-label`)}>
            <input
              type="checkbox"
              className={cx(styles, `${classPrefix}-checkbox`)}
              checked={selectedSet.has(option.id)}
              onChange={() => {
                onToggle(option.id);
              }}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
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

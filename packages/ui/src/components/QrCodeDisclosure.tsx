import type React from 'react';
import { Suspense, useId, useState } from 'react';
import { cx } from '../lib/cx.js';
import { lazyImport } from './lazyImport.js';
import styles from './QrCodeDisclosure.module.css';

const LazyQrCodeDisclosurePanel = lazyImport(async () => ({
  default: (await import('./QrCodeDisclosurePanel.js')).QrCodeDisclosurePanel,
}));

const ChevronIcon: React.FC<{ readonly expanded: boolean }> = ({ expanded }) => (
  <svg
    className={cx(styles, `qr-chevron ${expanded ? 'is-expanded' : ''}`)}
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 6l4 4 4-4" />
  </svg>
);

export interface QrCodeDisclosureProps {
  readonly url: string;
  readonly disabled?: boolean | undefined;
  readonly isSensitiveToken?: boolean | undefined;
  readonly ariaLabel: string;
  readonly downloadFilename?: string | undefined;
  readonly scanHint?: string | undefined;
}

export const QrCodeDisclosure: React.FC<QrCodeDisclosureProps> = ({
  url,
  disabled = false,
  isSensitiveToken = false,
  ariaLabel,
  downloadFilename = 'kinloom-qr-code',
  scanHint = 'Scan with your phone camera to open this link.',
}) => {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const isOpen = expanded && !disabled;

  return (
    <div className={cx(styles, 'qr-disclosure')} data-testid="qr-code-disclosure">
      <button
        type="button"
        className={cx(styles, 'qr-toggle-btn')}
        aria-expanded={isOpen}
        aria-controls={panelId}
        disabled={disabled}
        data-testid="qr-code-toggle"
        onClick={() => {
          setExpanded((prev) => !prev);
        }}
      >
        <ChevronIcon expanded={isOpen} />
        <span>{isOpen ? 'Hide QR Code' : 'Show QR Code'}</span>
      </button>

      {isOpen && (
        <Suspense fallback={null}>
          <LazyQrCodeDisclosurePanel
            panelId={panelId}
            url={url}
            isSensitiveToken={isSensitiveToken}
            ariaLabel={ariaLabel}
            downloadFilename={downloadFilename}
            scanHint={scanHint}
          />
        </Suspense>
      )}
    </div>
  );
};

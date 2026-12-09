import type React from 'react';
import { useId, useRef } from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';

interface ShareAccessToggleProps {
  readonly plainLinkOnly: boolean;
  readonly onSelect: (nextPlainOnly: boolean) => void;
}

export const ShareAccessToggle: React.FC<ShareAccessToggleProps> = ({ plainLinkOnly, onSelect }) => {
  const accessDescId = useId();
  const guestPassBtnRef = useRef<HTMLButtonElement | null>(null);
  const memberLinkBtnRef = useRef<HTMLButtonElement | null>(null);

  const handleSegmentKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const nextPlain = !plainLinkOnly;
      onSelect(nextPlain);
      if (nextPlain) {
        memberLinkBtnRef.current?.focus();
      } else {
        guestPassBtnRef.current?.focus();
      }
    }
  };

  return (
    <div className={cx(styles, 'share-access-group')}>
      <div
        className={cx(styles, 'share-segment')}
        role="radiogroup"
        aria-label="Recipient link type"
        aria-describedby={accessDescId}
        onKeyDown={handleSegmentKeyDown}
      >
        <button
          ref={guestPassBtnRef}
          type="button"
          role="radio"
          aria-checked={!plainLinkOnly}
          tabIndex={!plainLinkOnly ? 0 : -1}
          className={cx(styles, `share-segment-btn ${!plainLinkOnly ? 'is-active' : ''}`)}
          onClick={() => {
            onSelect(false);
          }}
        >
          Family Guest Pass
        </button>
        <button
          ref={memberLinkBtnRef}
          type="button"
          role="radio"
          aria-checked={plainLinkOnly}
          tabIndex={plainLinkOnly ? 0 : -1}
          className={cx(styles, `share-segment-btn ${plainLinkOnly ? 'is-active' : ''}`)}
          onClick={() => {
            onSelect(true);
          }}
        >
          Has an Account
        </button>
      </div>
      <p id={accessDescId} className={cx(styles, 'share-toggle-help')}>
        {plainLinkOnly
          ? 'Sends a regular page link — they’ll sign in with their existing account.'
          : 'Includes a temporary read-only guest pass so they can open this page in one tap — no account or password needed.'}
      </p>
    </div>
  );
};

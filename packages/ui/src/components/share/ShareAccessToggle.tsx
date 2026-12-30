import type React from 'react';
import { useId, useRef } from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';

interface ShareAccessToggleProps {
  readonly plainLinkOnly: boolean;
  readonly objectPhrase?: string | undefined;
  readonly onSelect: (nextPlainOnly: boolean) => void;
}

export const ShareAccessToggle: React.FC<ShareAccessToggleProps> = ({
  plainLinkOnly,
  objectPhrase = 'this page',
  onSelect,
}) => {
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
          Member-Only Link
        </button>
      </div>
      <p id={accessDescId} className={cx(styles, 'share-toggle-help')}>
        {plainLinkOnly
          ? `Direct link to ${objectPhrase}. Recipients must sign in with an enrolled family account.`
          : 'Opens the whole private archive as a read-only guest without an account, and lets relatives sign in to enroll as editors. Anyone with this link can reuse it until it expires or is revoked.'}
      </p>
    </div>
  );
};

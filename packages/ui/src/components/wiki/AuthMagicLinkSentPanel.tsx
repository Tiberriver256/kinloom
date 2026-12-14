import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { normalizeOtpCodeInput, validateOtpCodeInput } from './authErrorCopy.js';
import type { VerifyOtpCodeParams } from './authSignInHelpers.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

interface AuthOtpFormProps {
  otpPanelId: string;
  otpInputId: string;
  otpErrorId: string;
  otpInputRef: React.RefObject<HTMLInputElement | null>;
  otpCode: string;
  otpError: string | null;
  verifyingOtp: boolean;
  onChangeOtpCode: (nextCode: string) => void;
  onClearOtpError: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

const AuthOtpForm: React.FC<AuthOtpFormProps> = ({
  otpPanelId,
  otpInputId,
  otpErrorId,
  otpInputRef,
  otpCode,
  otpError,
  verifyingOtp,
  onChangeOtpCode,
  onClearOtpError,
  onSubmit,
}) => (
  <form id={otpPanelId} className={cx(wikiAuthStyles, 'wiki-otp-form')} noValidate onSubmit={onSubmit}>
    <div className={cx(wikiFormStyles, 'wiki-field')}>
      <label htmlFor={otpInputId} className={cx(wikiAuthStyles, 'wiki-auth-label')}>
        6-digit verification code
      </label>
      <input
        ref={otpInputRef}
        id={otpInputId}
        name="otp"
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="done"
        translate="no"
        className={joinClasses(
          cx(wikiFormStyles, 'wiki-input wiki-input-lg'),
          cx(wikiAuthStyles, 'wiki-otp-input')
        )}
        placeholder="123456"
        value={otpCode}
        aria-invalid={otpError ? 'true' : 'false'}
        aria-describedby={otpError ? otpErrorId : undefined}
        disabled={verifyingOtp}
        onPaste={(e) => {
          const cleaned = normalizeOtpCodeInput(e.clipboardData.getData('text')).slice(0, 6);
          if (cleaned.length > 0) {
            e.preventDefault();
            onChangeOtpCode(cleaned);
            onClearOtpError();
          }
        }}
        onChange={(e) => {
          onChangeOtpCode(e.target.value.replace(/[\s-]+/g, '').slice(0, 6));
          onClearOtpError();
        }}
        onBlur={(e) => {
          onChangeOtpCode(normalizeOtpCodeInput(e.currentTarget.value).slice(0, 6));
        }}
      />
      {otpError && (
        <p id={otpErrorId} className={cx(wikiAuthStyles, 'wiki-field-error')} role="alert">
          {otpError}
        </p>
      )}
    </div>
    <button
      type="submit"
      className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-full')}
      disabled={verifyingOtp}
    >
      {verifyingOtp ? 'Verifying…' : 'Verify Code'}
    </button>
  </form>
);

function getOtpVerificationErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'That verification code wasn’t recognized or has expired. Try again or send another link.';
}

export interface AuthMagicLinkSentPanelProps {
  baseId: string;
  sentTo: string;
  resendCount: number;
  sending: boolean;
  nextPath: string;
  inviteToken?: string | null | undefined;
  manualOtpOpen: boolean;
  onSetManualOtpOpen: (open: boolean) => void;
  onResendMagicLink: () => void;
  onUseDifferentEmail: () => void;
  onVerifyOtpCode?: ((params: VerifyOtpCodeParams) => Promise<void> | void) | undefined;
}

export const AuthMagicLinkSentPanel: React.FC<AuthMagicLinkSentPanelProps> = ({
  baseId,
  sentTo,
  resendCount,
  sending,
  nextPath,
  inviteToken,
  manualOtpOpen,
  onSetManualOtpOpen,
  onResendMagicLink,
  onUseDifferentEmail,
  onVerifyOtpCode,
}) => {
  const sentTitleRef = useRef<HTMLParagraphElement | null>(null);
  const otpInputRef = useRef<HTMLInputElement | null>(null);
  const focusTimer = useManagedTimeout();
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [verifyingOtp, setVerifyingOtp] = useState(false);

  const otpOpen = Boolean(onVerifyOtpCode) || manualOtpOpen;
  const otpPanelId = `${baseId}-otp-panel`;
  const otpInputId = `${baseId}-otp`;
  const otpErrorId = `${baseId}-otp-error`;

  useEffect(() => {
    sentTitleRef.current?.focus();
  }, []);

  const handleOtpSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (verifyingOtp) {
      return;
    }
    const normalized = normalizeOtpCodeInput(otpCode);
    setOtpCode(normalized);
    const validationError = validateOtpCodeInput(normalized);
    if (validationError) {
      setOtpError(validationError);
      otpInputRef.current?.focus();
      return;
    }
    setOtpError(null);
    if (!onVerifyOtpCode) {
      setOtpError(
        'That verification code wasn’t recognized or has expired. Open the direct sign-in link in your email or send another link.'
      );
      otpInputRef.current?.focus();
      return;
    }
    setVerifyingOtp(true);
    try {
      await onVerifyOtpCode({
        email: sentTo,
        code: normalized,
        nextPath,
        inviteToken: inviteToken ?? null,
      });
    } catch (err) {
      setOtpError(getOtpVerificationErrorMessage(err));
      otpInputRef.current?.focus();
    } finally {
      setVerifyingOtp(false);
    }
  };

  const disabled = sending || verifyingOtp;

  return (
    <div
      className={joinClasses(
        cx(wikiPanelStyles, 'wiki-status-banner is-success'),
        cx(wikiAuthStyles, 'wiki-auth-sent')
      )}
      role="status"
      aria-live="polite"
    >
      <p ref={sentTitleRef} tabIndex={-1} className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
        <strong>{resendCount > 0 ? 'Fresh sign-in link sent' : 'Check your email for a sign-in link'}</strong>
      </p>
      <p>
        If <strong>{sentTo}</strong> is enrolled in this archive, a one-time sign-in link is on its way (valid
        for 15 minutes).
      </p>
      <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>
        Don’t see it yet? Check your spam folder, try another family email, or open a family invite link
        first.
      </p>

      {otpOpen && (
        <AuthOtpForm
          otpPanelId={otpPanelId}
          otpInputId={otpInputId}
          otpErrorId={otpErrorId}
          otpInputRef={otpInputRef}
          otpCode={otpCode}
          otpError={otpError}
          verifyingOtp={verifyingOtp}
          onChangeOtpCode={setOtpCode}
          onClearOtpError={() => {
            setOtpError(null);
          }}
          onSubmit={(e) => {
            void handleOtpSubmit(e);
          }}
        />
      )}

      <div className={cx(wikiAuthStyles, 'wiki-auth-sent-actions')}>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
          disabled={disabled}
          onClick={onResendMagicLink}
        >
          {sending ? 'Sending link…' : 'Send another link'}
        </button>
        {!onVerifyOtpCode && (
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-link')}
            aria-expanded={otpOpen}
            aria-controls={otpPanelId}
            disabled={disabled}
            onClick={() => {
              const nextOpen = !otpOpen;
              onSetManualOtpOpen(nextOpen);
              setOtpError(null);
              if (nextOpen) {
                focusTimer.schedule(() => {
                  otpInputRef.current?.focus();
                }, 0);
              }
            }}
          >
            {otpOpen ? 'Hide 6-digit code' : 'Enter 6-digit code'}
          </button>
        )}
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-link')}
          disabled={disabled}
          onClick={onUseDifferentEmail}
        >
          Use a different email
        </button>
      </div>
    </div>
  );
};

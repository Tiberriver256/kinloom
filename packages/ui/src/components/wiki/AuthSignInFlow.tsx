import type { ArchiveDataSource } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { AuthSessionActorContext } from '../../machines/authSessionMachine.js';
import {
  type AuthFeedback,
  type AuthUrlError,
  getCleanNextPath,
  normalizeOtpCodeInput,
  parseInviteInput,
  resolveAuthFeedback,
  resolveClientAuthError,
  validateEmailInput,
  validateOtpCodeInput,
} from './authErrorCopy.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface VerifyOtpCodeParams {
  readonly email: string;
  readonly code: string;
  readonly nextPath: string;
  readonly inviteToken?: string | null | undefined;
}

export interface AuthSignInFlowProps {
  initialUrlError?: AuthUrlError | null | undefined;
  inviteLabel?: string | undefined;
  inviteToken?: string | null | undefined;
  nextPath?: string | undefined;
  showInviteHelper?: boolean | undefined;
  onNavigateToInvite?: ((invitePath: string) => void) | undefined;
  onVerifyOtpCode?: ((params: VerifyOtpCodeParams) => Promise<void> | void) | undefined;
  emailInputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  feedbackRef?: React.RefObject<HTMLDivElement | null> | undefined;
}

function buildGoogleUrl(
  dataSource: ArchiveDataSource,
  nextPath: string,
  selectAccount: boolean,
  inviteToken?: string | null
): string | null {
  return (
    dataSource.getGoogleSignInUrl?.(nextPath, {
      selectAccount,
      ...(inviteToken ? { inviteToken } : {}),
    }) ?? null
  );
}

function defaultNavigateToInvite(path: string): void {
  if (typeof window !== 'undefined') {
    window.location.assign(path);
  }
}

export const AuthSignInFlow: React.FC<AuthSignInFlowProps> = ({
  initialUrlError = null,
  inviteLabel,
  inviteToken,
  nextPath: explicitNextPath,
  showInviteHelper = true,
  onNavigateToInvite = defaultNavigateToInvite,
  onVerifyOtpCode,
  emailInputRef: externalEmailInputRef,
  feedbackRef: externalFeedbackRef,
}) => {
  const { dataSource, authProviders } = useArchiveData();
  const authActorRef = AuthSessionActorContext.useActorRef();
  const authSnapshot = AuthSessionActorContext.useSelector((state) => state);
  const baseId = useId();
  const internalEmailInputRef = useRef<HTMLInputElement | null>(null);
  const internalFeedbackRef = useRef<HTMLDivElement | null>(null);
  const emailInputRef = externalEmailInputRef ?? internalEmailInputRef;
  const feedbackRef = externalFeedbackRef ?? internalFeedbackRef;
  const inviteInputRef = useRef<HTMLInputElement | null>(null);
  const inviteFormRef = useRef<HTMLFormElement | null>(null);
  const otpInputRef = useRef<HTMLInputElement | null>(null);
  const sentTitleRef = useRef<HTMLParagraphElement | null>(null);
  const emailTouchedRef = useRef(false);

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);

  const [inviteOverride, setInviteOverride] = useState<{ key: string | null; open: boolean } | null>(null);
  const [inviteValue, setInviteValue] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [manualOtpOpen, setManualOtpOpen] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const otpOpen = Boolean(onVerifyOtpCode) || manualOtpOpen;

  useEffect(() => {
    authActorRef.send({ type: 'SET_URL_ERROR', urlError: initialUrlError });
  }, [authActorRef, initialUrlError]);

  const sending = authSnapshot.matches('requestingMagicLink');
  const resendCount = authSnapshot.context.magicLinkResendCount;
  const urlError = authSnapshot.context.urlError;
  const sentTo =
    authSnapshot.matches('awaitingMagicLinkClick') ||
    (authSnapshot.matches('requestingMagicLink') && resendCount > 0)
      ? authSnapshot.context.email
      : null;

  const submitFeedback: AuthFeedback | null =
    authSnapshot.context.authErrorDetail !== null && authSnapshot.context.authErrorDetail !== undefined
      ? resolveClientAuthError(authSnapshot.context.authErrorDetail, 'magic_link', authProviders.google)
      : authSnapshot.context.authError
        ? resolveClientAuthError(
            new Error(authSnapshot.context.authError),
            'magic_link',
            authProviders.google
          )
        : null;

  const activeFeedback: AuthFeedback | null =
    submitFeedback ??
    (urlError
      ? resolveAuthFeedback({
          code: urlError.code,
          provider: urlError.provider,
          hasGoogleProvider: authProviders.google,
        })
      : null);

  const autoOpenInviteKey = activeFeedback?.showInvitePaste && showInviteHelper ? activeFeedback.code : null;
  const inviteOpen =
    inviteOverride !== null && inviteOverride.key === autoOpenInviteKey
      ? inviteOverride.open
      : autoOpenInviteKey !== null;
  const inviteOpenedByUser = Boolean(
    inviteOverride !== null && inviteOverride.key === autoOpenInviteKey && inviteOverride.open
  );

  useEffect(() => {
    if (!inviteOpen) {
      return;
    }
    if (inviteOpenedByUser) {
      inviteInputRef.current?.focus();
    } else if (typeof inviteFormRef.current?.scrollIntoView === 'function') {
      inviteFormRef.current.scrollIntoView({
        block: 'nearest',
        behavior: scrollBehaviorForMotion(),
      });
    }
  }, [inviteOpen, inviteOpenedByUser]);

  useEffect(() => {
    if (sentTo !== null) {
      sentTitleRef.current?.focus();
    }
  }, [sentTo]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus feedback banner when feedback code changes
  useEffect(() => {
    if (activeFeedback?.focusEmailInput && !sentTo && authProviders.magicLink) {
      emailInputRef.current?.focus();
    }
  }, [activeFeedback?.focusEmailInput, activeFeedback?.code, sentTo, authProviders.magicLink, emailInputRef]);

  const nextPath = explicitNextPath ?? getCleanNextPath();
  const googleStartUrl = buildGoogleUrl(dataSource, nextPath, false, inviteToken);
  const googleSwitchAccountUrl = buildGoogleUrl(dataSource, nextPath, true, inviteToken);
  const canSignInWithGoogle = Boolean(authProviders.google && googleStartUrl);

  const emailInputId = `${baseId}-email`;
  const emailErrorId = `${baseId}-email-error`;
  const invitePanelId = `${baseId}-invite-panel`;
  const inviteInputId = `${baseId}-invite`;
  const inviteHintId = `${baseId}-invite-hint`;
  const inviteErrorId = `${baseId}-invite-error`;
  const otpPanelId = `${baseId}-otp-panel`;
  const otpInputId = `${baseId}-otp`;
  const otpErrorId = `${baseId}-otp-error`;

  const clearFeedback = (): void => {
    authActorRef.send({ type: 'CLEAR_AUTH_ERROR' });
  };

  const handleMagicLinkSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = email.trim();
    if (trimmed !== email) {
      setEmail(trimmed);
    }
    const validationError = validateEmailInput(trimmed);
    if (validationError) {
      emailTouchedRef.current = true;
      setEmailError(validationError);
      emailInputRef.current?.focus();
      return;
    }
    setEmailError(null);
    setOtpCode('');
    setOtpError(null);
    authActorRef.send({
      type: 'REQUEST_MAGIC_LINK',
      email: trimmed,
      nextPath,
      inviteToken: inviteToken ?? null,
    });
  };

  const handleOtpSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!sentTo || verifyingOtp) {
      return;
    }
    const normalized = normalizeOtpCodeInput(otpCode);
    if (normalized !== otpCode) {
      setOtpCode(normalized);
    }
    const validationError = validateOtpCodeInput(normalized);
    if (validationError) {
      setOtpError(validationError);
      otpInputRef.current?.focus();
      return;
    }
    setOtpError(null);
    if (!onVerifyOtpCode) {
      setOtpError(
        'That verification code wasn’t recognized or has expired. Open the one-click link in your email or send another link.'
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
      setOtpError(
        err instanceof Error && err.message
          ? err.message
          : 'That verification code wasn’t recognized or has expired. Try again or send another link.'
      );
      otpInputRef.current?.focus();
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleInviteSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = inviteValue.trim();
    if (trimmed !== inviteValue) {
      setInviteValue(trimmed);
    }
    const parsed = parseInviteInput(trimmed);
    if (!parsed.ok) {
      setInviteError(parsed.message);
      inviteInputRef.current?.focus();
      return;
    }
    setInviteError(null);
    onNavigateToInvite(parsed.path);
  };

  const handleUseDifferentEmail = (): void => {
    authActorRef.send({ type: 'CANCEL_MAGIC_LINK' });
    clearFeedback();
    setEmailError(null);
    setOtpCode('');
    setOtpError(null);
    window.setTimeout(() => {
      emailInputRef.current?.focus();
    }, 0);
  };

  const canShowInviteHelper = showInviteHelper && (!inviteLabel || Boolean(activeFeedback?.showInvitePaste));

  return (
    <div className={cx(wikiAuthStyles, 'wiki-auth-flow')}>
      {inviteLabel && !activeFeedback && !sentTo && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')}>
          <p>
            Invited via <strong>{inviteLabel}</strong>.{' '}
            {canSignInWithGoogle
              ? 'Sign in with your email or Google to add stories, photos, and updates.'
              : 'Enter your email below to receive a one-click sign-in link and add stories, photos, and updates.'}
          </p>
        </div>
      )}

      {activeFeedback && (
        <div
          ref={feedbackRef}
          tabIndex={-1}
          className={joinClasses(
            cx(wikiPanelStyles, `wiki-status-banner is-${activeFeedback.tone}`),
            cx(wikiAuthStyles, 'wiki-auth-feedback')
          )}
          role={activeFeedback.tone === 'info' ? 'status' : 'alert'}
          aria-live={activeFeedback.tone === 'info' ? 'polite' : 'assertive'}
        >
          <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
            <strong>{activeFeedback.title}</strong>
          </p>
          <p>{activeFeedback.detail}</p>
          {activeFeedback.hint && (
            <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>{activeFeedback.hint}</p>
          )}
          {activeFeedback.showSwitchGoogleAccount && googleSwitchAccountUrl && (
            <div className={cx(wikiAuthStyles, 'wiki-auth-feedback-actions')}>
              <a
                href={googleSwitchAccountUrl}
                className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-full')}
                onClick={clearFeedback}
              >
                Try a different Google account
              </a>
            </div>
          )}
        </div>
      )}

      {!authProviders.magicLink && !canSignInWithGoogle && !activeFeedback && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} role="status">
          <p>
            Sign-in is not enabled on this read-only archive preview. Administrator and family editor sign-in
            is available on self-hosted Kinloom archives.
          </p>
        </div>
      )}

      {authProviders.magicLink &&
        (sentTo ? (
          <div
            className={joinClasses(
              cx(wikiPanelStyles, 'wiki-status-banner is-success'),
              cx(wikiAuthStyles, 'wiki-auth-sent')
            )}
            role="status"
            aria-live="polite"
          >
            <p ref={sentTitleRef} tabIndex={-1} className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
              <strong>
                {resendCount > 0 ? 'Fresh sign-in link sent' : 'Check your email for a sign-in link'}
              </strong>
            </p>
            <p>
              If <strong>{sentTo}</strong> is enrolled in this archive, a one-time sign-in link is on its way
              (valid for 15 minutes).
            </p>
            <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>
              Don’t see it yet? Check your spam folder, try another family email, or open a family invite link
              first.
            </p>

            {otpOpen && (
              <form
                id={otpPanelId}
                className={cx(wikiAuthStyles, 'wiki-otp-form')}
                noValidate
                onSubmit={(e) => {
                  void handleOtpSubmit(e);
                }}
              >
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
                      const pasted = e.clipboardData.getData('text');
                      const cleaned = normalizeOtpCodeInput(pasted).slice(0, 6);
                      if (cleaned.length > 0) {
                        e.preventDefault();
                        setOtpCode(cleaned);
                        if (otpError) {
                          setOtpError(null);
                        }
                      }
                    }}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/[\s-]+/g, '').slice(0, 6);
                      setOtpCode(cleaned);
                      if (otpError) {
                        setOtpError(null);
                      }
                    }}
                    onBlur={(e) => {
                      const cleaned = normalizeOtpCodeInput(e.currentTarget.value).slice(0, 6);
                      setOtpCode(cleaned);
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
            )}

            <div className={cx(wikiAuthStyles, 'wiki-auth-sent-actions')}>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
                disabled={sending || verifyingOtp}
                onClick={() => {
                  authActorRef.send({
                    type: 'RESEND_MAGIC_LINK',
                    email: sentTo,
                    nextPath,
                    inviteToken: inviteToken ?? null,
                  });
                }}
              >
                {sending ? 'Sending link…' : 'Send another link'}
              </button>
              {!onVerifyOtpCode && (
                <button
                  type="button"
                  className={cx(wikiChromeStyles, 'wiki-btn-link')}
                  aria-expanded={otpOpen}
                  aria-controls={otpPanelId}
                  disabled={sending || verifyingOtp}
                  onClick={() => {
                    const nextOpen = !otpOpen;
                    setManualOtpOpen(nextOpen);
                    setOtpError(null);
                    if (nextOpen) {
                      window.setTimeout(() => {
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
                disabled={sending || verifyingOtp}
                onClick={handleUseDifferentEmail}
              >
                Use a different email
              </button>
            </div>
          </div>
        ) : (
          <form className={cx(wikiFormStyles, 'wiki-edit-form')} noValidate onSubmit={handleMagicLinkSubmit}>
            <div className={cx(wikiFormStyles, 'wiki-field')}>
              <label htmlFor={emailInputId} className={cx(wikiAuthStyles, 'wiki-auth-label')}>
                Email address
              </label>
              <input
                ref={emailInputRef}
                id={emailInputId}
                name="email"
                type="email"
                inputMode="email"
                required
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="send"
                className={cx(wikiFormStyles, 'wiki-input wiki-input-lg')}
                placeholder="relative@example.com"
                value={email}
                aria-invalid={emailError ? 'true' : 'false'}
                aria-describedby={emailError ? emailErrorId : undefined}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setEmail(nextVal);
                  emailTouchedRef.current = true;
                  if (emailError) {
                    setEmailError(null);
                  }
                  if (submitFeedback || urlError) {
                    clearFeedback();
                  }
                }}
                onBlur={(e) => {
                  const trimmed = e.currentTarget.value.trim();
                  setEmail(trimmed);
                  if (emailTouchedRef.current && trimmed.length > 0) {
                    setEmailError(validateEmailInput(trimmed));
                  }
                }}
                disabled={sending}
              />
              {emailError && (
                <p id={emailErrorId} className={cx(wikiAuthStyles, 'wiki-field-error')} role="alert">
                  {emailError}
                </p>
              )}
            </div>
            <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
              <button
                type="submit"
                className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-full')}
                disabled={sending}
              >
                {sending ? 'Sending link…' : 'Email Magic Link'}
              </button>
            </div>
          </form>
        ))}

      {canSignInWithGoogle && googleStartUrl && (
        <>
          {authProviders.magicLink && (
            <div className={cx(wikiAuthStyles, 'wiki-divider-label')} aria-hidden="true">
              <span>or</span>
            </div>
          )}

          <div className={'wiki-signin-section'}>
            <a href={googleStartUrl} className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-full')}>
              {inviteToken ? 'Sign in with Google' : 'Continue with Google'}
            </a>
          </div>
        </>
      )}

      {canShowInviteHelper && (
        <div className={cx(wikiAuthStyles, 'wiki-invite-helper')}>
          <button
            type="button"
            className={cx(wikiAuthStyles, 'wiki-invite-toggle')}
            aria-expanded={inviteOpen}
            aria-controls={invitePanelId}
            onClick={() => {
              setInviteOverride({ key: autoOpenInviteKey, open: !inviteOpen });
              setInviteError(null);
            }}
          >
            {inviteOpen ? 'Hide family invite link' : 'Have a family invite link?'}
          </button>

          {inviteOpen && (
            <form
              ref={inviteFormRef}
              id={invitePanelId}
              className={cx(wikiAuthStyles, 'wiki-invite-form')}
              noValidate
              onSubmit={handleInviteSubmit}
            >
              <div className={cx(wikiFormStyles, 'wiki-field')}>
                <label htmlFor={inviteInputId} className={cx(wikiAuthStyles, 'wiki-auth-label')}>
                  Family invite link or code
                </label>
                <span id={inviteHintId} className={cx(wikiAuthStyles, 'wiki-field-hint')}>
                  Paste the full link from your family message or just the invite code.
                </span>
                <input
                  ref={inviteInputRef}
                  id={inviteInputId}
                  name="invite"
                  type="text"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="go"
                  translate="no"
                  className={cx(wikiFormStyles, 'wiki-input wiki-input-lg')}
                  placeholder="https://…/invite/abc123 or abc123"
                  value={inviteValue}
                  aria-invalid={inviteError ? 'true' : 'false'}
                  aria-describedby={inviteError ? `${inviteHintId} ${inviteErrorId}` : inviteHintId}
                  onChange={(e) => {
                    setInviteValue(e.target.value);
                    if (inviteError) {
                      setInviteError(null);
                    }
                  }}
                  onBlur={(e) => {
                    const trimmed = e.currentTarget.value.trim();
                    setInviteValue(trimmed);
                  }}
                />
                {inviteError && (
                  <p id={inviteErrorId} className={cx(wikiAuthStyles, 'wiki-field-error')} role="alert">
                    {inviteError}
                  </p>
                )}
              </div>
              <button type="submit" className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-full')}>
                Open Invite Link
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

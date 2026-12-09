import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { cx } from '../../lib/cx.js';
import { parseInviteInput, validateEmailInput } from './authErrorCopy.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface AuthEmailRequestFormProps {
  baseId: string;
  email: string;
  emailError: string | null;
  sending: boolean;
  hasActiveError: boolean;
  submitButtonVariant?: 'primary' | 'secondary' | undefined;
  emailInputRef: React.RefObject<HTMLInputElement | null>;
  onChangeEmail: (value: string) => void;
  onSetEmailError: (error: string | null) => void;
  onClearFeedback: () => void;
  onSubmitEmail: (trimmedEmail: string) => void;
}

export const AuthEmailRequestForm: React.FC<AuthEmailRequestFormProps> = ({
  baseId,
  email,
  emailError,
  sending,
  hasActiveError,
  submitButtonVariant = 'primary',
  emailInputRef,
  onChangeEmail,
  onSetEmailError,
  onClearFeedback,
  onSubmitEmail,
}) => {
  const emailTouchedRef = useRef(false);
  const emailInputId = `${baseId}-email`;
  const emailErrorId = `${baseId}-email-error`;

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = email.trim();
    if (trimmed !== email) {
      onChangeEmail(trimmed);
    }
    const validationError = validateEmailInput(trimmed);
    if (validationError) {
      emailTouchedRef.current = true;
      onSetEmailError(validationError);
      emailInputRef.current?.focus();
      return;
    }
    onSetEmailError(null);
    onSubmitEmail(trimmed);
  };

  return (
    <form className={cx(wikiFormStyles, 'wiki-edit-form')} noValidate onSubmit={handleSubmit}>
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
            onChangeEmail(e.target.value);
            emailTouchedRef.current = true;
            if (emailError) {
              onSetEmailError(null);
            }
            if (hasActiveError) {
              onClearFeedback();
            }
          }}
          onBlur={(e) => {
            const trimmed = e.currentTarget.value.trim();
            onChangeEmail(trimmed);
            if (emailTouchedRef.current && trimmed.length > 0) {
              onSetEmailError(validateEmailInput(trimmed));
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
          className={cx(
            wikiChromeStyles,
            submitButtonVariant === 'secondary'
              ? 'wiki-btn-secondary wiki-btn-full'
              : 'wiki-btn-primary wiki-btn-full'
          )}
          disabled={sending}
        >
          {sending ? 'Sending link…' : 'Email Magic Link'}
        </button>
      </div>
    </form>
  );
};

export interface AuthInviteHelperPanelProps {
  baseId: string;
  autoOpenInviteKey: string | null;
  onNavigateToInvite: (invitePath: string) => void;
}

export const AuthInviteHelperPanel: React.FC<AuthInviteHelperPanelProps> = ({
  baseId,
  autoOpenInviteKey,
  onNavigateToInvite,
}) => {
  const inviteInputRef = useRef<HTMLInputElement | null>(null);
  const inviteFormRef = useRef<HTMLFormElement | null>(null);
  const [inviteOverride, setInviteOverride] = useState<{ key: string | null; open: boolean } | null>(null);
  const [inviteValue, setInviteValue] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);

  const matchesOverride = inviteOverride !== null && inviteOverride.key === autoOpenInviteKey;
  const inviteOpen = matchesOverride ? inviteOverride.open : autoOpenInviteKey !== null;
  const inviteOpenedByUser = Boolean(matchesOverride && inviteOverride.open);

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

  const invitePanelId = `${baseId}-invite-panel`;
  const inviteInputId = `${baseId}-invite`;
  const inviteHintId = `${baseId}-invite-hint`;
  const inviteErrorId = `${baseId}-invite-error`;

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

  return (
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
                setInviteValue(e.currentTarget.value.trim());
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
  );
};

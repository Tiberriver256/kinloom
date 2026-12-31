import { useActorRef, useSelector } from '@xstate/react';
import type React from 'react';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import type { SnapshotFrom } from 'xstate';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { AuthActorRefContext } from '../../context/archiveDataContextCore.js';
import type { AuthSessionActorRef } from '../../context/authActorRuntime.js';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx } from '../../lib/cx.js';
import { authSessionMachine } from '../../machines/authSessionMachine.js';
import { AuthMagicLinkSentPanel } from './AuthMagicLinkSentPanel.js';
import { AuthSignInFeedbackBanners } from './AuthSignInFeedbackBanners.js';
import { AuthEmailRequestForm, AuthInviteHelperPanel } from './AuthSignInForms.js';
import type { AuthUrlError } from './authErrorCopy.js';
import { defaultNavigateToInvite, deriveAuthFlowState } from './authSignInHelpers.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';

export interface AuthSignInFlowProps {
  initialUrlError?: AuthUrlError | null | undefined;
  inviteLabel?: string | undefined;
  inviteToken?: string | null | undefined;
  nextPath?: string | undefined;
  showInviteHelper?: boolean | undefined;
  submitButtonVariant?: 'primary' | 'secondary' | undefined;
  onNavigateToInvite?: ((invitePath: string) => void) | undefined;
  emailInputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  feedbackRef?: React.RefObject<HTMLDivElement | null> | undefined;
}

interface AuthGoogleSignInSectionProps {
  showDivider: boolean;
  googleStartUrl: string;
  hasInviteToken: boolean;
}

const AuthGoogleSignInSection: React.FC<AuthGoogleSignInSectionProps> = ({
  showDivider,
  googleStartUrl,
  hasInviteToken,
}) => (
  <>
    {showDivider && (
      <div className={cx(wikiAuthStyles, 'wiki-divider-label')} aria-hidden="true">
        <span>or</span>
      </div>
    )}

    <div className={'wiki-signin-section'}>
      <a href={googleStartUrl} className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-full')}>
        {hasInviteToken ? 'Sign in with Google' : 'Continue with Google'}
      </a>
    </div>
  </>
);

type AuthSessionSnapshot = SnapshotFrom<AuthSessionActorRef>;

interface AuthSignInSlice {
  readonly sending: boolean;
  readonly awaitingClick: boolean;
  readonly resendCount: number;
  readonly email: string | null;
  readonly urlError: AuthUrlError | null;
  readonly authErrorDetail: unknown;
  readonly authError: string | null;
}

const AUTH_SIGN_IN_SLICE_KEYS: readonly (keyof AuthSignInSlice)[] = [
  'sending',
  'awaitingClick',
  'resendCount',
  'email',
  'urlError',
  'authErrorDetail',
  'authError',
];

function selectAuthSignInSlice(state: AuthSessionSnapshot): AuthSignInSlice {
  return {
    sending: state.matches('requestingMagicLink'),
    awaitingClick: state.matches('awaitingMagicLinkClick'),
    resendCount: state.context.magicLinkResendCount,
    email: state.context.email,
    urlError: state.context.urlError,
    authErrorDetail: state.context.authErrorDetail,
    authError: state.context.authError,
  };
}

function areAuthSignInSlicesEqual(a: AuthSignInSlice, b: AuthSignInSlice): boolean {
  for (const key of AUTH_SIGN_IN_SLICE_KEYS) {
    if (!Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

interface AuthSignInFlowInnerProps extends AuthSignInFlowProps {
  authActorRef: AuthSessionActorRef;
}

const AuthSignInFlowInner: React.FC<AuthSignInFlowInnerProps> = ({
  authActorRef,
  initialUrlError = null,
  inviteLabel,
  inviteToken,
  nextPath: explicitNextPath,
  showInviteHelper = true,
  submitButtonVariant = 'primary',
  onNavigateToInvite = defaultNavigateToInvite,
  emailInputRef: externalEmailInputRef,
  feedbackRef: externalFeedbackRef,
}) => {
  const { dataSource, authProviders } = useArchiveData();
  const authSlice = useSelector(authActorRef, selectAuthSignInSlice, areAuthSignInSlicesEqual);
  const baseId = useId();
  const internalEmailInputRef = useRef<HTMLInputElement | null>(null);
  const internalFeedbackRef = useRef<HTMLDivElement | null>(null);
  const emailInputRef = externalEmailInputRef ?? internalEmailInputRef;
  const feedbackRef = externalFeedbackRef ?? internalFeedbackRef;
  const focusTimer = useManagedTimeout();

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);

  useEffect(() => {
    authActorRef.send({ type: 'SET_URL_ERROR', urlError: initialUrlError });
  }, [authActorRef, initialUrlError]);

  const flow = deriveAuthFlowState({
    sending: authSlice.sending,
    awaitingClick: authSlice.awaitingClick,
    resendCount: authSlice.resendCount,
    email: authSlice.email,
    urlError: authSlice.urlError,
    authErrorDetail: authSlice.authErrorDetail,
    authError: authSlice.authError,
    hasGoogleProvider: authProviders.google,
    dataSource,
    explicitNextPath,
    inviteToken,
    inviteLabel,
    showInviteHelper,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus feedback banner when feedback code changes
  useEffect(() => {
    if (flow.activeFeedback?.focusEmailInput && !flow.sentTo && authProviders.magicLink) {
      emailInputRef.current?.focus();
    }
  }, [
    flow.activeFeedback?.focusEmailInput,
    flow.activeFeedback?.code,
    flow.sentTo,
    authProviders.magicLink,
    emailInputRef,
  ]);

  const clearFeedback = (): void => {
    authActorRef.send({ type: 'CLEAR_AUTH_ERROR' });
  };

  const handleUseDifferentEmail = (): void => {
    authActorRef.send({ type: 'CANCEL_MAGIC_LINK' });
    clearFeedback();
    setEmailError(null);
    focusTimer.schedule(() => {
      emailInputRef.current?.focus();
    }, 0);
  };

  const isSelfHostedArchive = Boolean(
    dataSource.requestMagicLink ||
      dataSource.logout ||
      dataSource.previewInvite ||
      dataSource.getGoogleSignInUrl
  );

  return (
    <div className={cx(wikiAuthStyles, 'wiki-auth-flow')}>
      <AuthSignInFeedbackBanners
        inviteLabel={inviteLabel}
        activeFeedback={flow.activeFeedback}
        sentTo={flow.sentTo}
        hasMagicLink={authProviders.magicLink}
        canSignInWithGoogle={flow.canSignInWithGoogle}
        isSelfHostedArchive={isSelfHostedArchive}
        googleSwitchAccountUrl={flow.googleSwitchAccountUrl}
        feedbackRef={feedbackRef}
        onClearFeedback={clearFeedback}
      />

      {authProviders.magicLink &&
        (flow.sentTo ? (
          <AuthMagicLinkSentPanel
            key={flow.sentTo}
            sentTo={flow.sentTo}
            resendCount={flow.resendCount}
            sending={flow.sending}
            hasActiveInvite={Boolean(inviteToken || inviteLabel)}
            onResendMagicLink={() => {
              authActorRef.send({
                type: 'RESEND_MAGIC_LINK',
                email: flow.sentTo ?? '',
                nextPath: flow.nextPath,
                inviteToken: inviteToken ?? null,
              });
            }}
            onUseDifferentEmail={handleUseDifferentEmail}
          />
        ) : (
          <AuthEmailRequestForm
            baseId={baseId}
            email={email}
            emailError={emailError}
            sending={flow.sending}
            hasActiveError={flow.hasActiveError}
            submitButtonVariant={submitButtonVariant}
            emailInputRef={emailInputRef}
            onChangeEmail={setEmail}
            onSetEmailError={setEmailError}
            onClearFeedback={clearFeedback}
            onSubmitEmail={(trimmed) => {
              authActorRef.send({
                type: 'REQUEST_MAGIC_LINK',
                email: trimmed,
                nextPath: flow.nextPath,
                inviteToken: inviteToken ?? null,
              });
            }}
          />
        ))}

      {flow.canSignInWithGoogle && flow.googleStartUrl && (
        <AuthGoogleSignInSection
          showDivider={authProviders.magicLink}
          googleStartUrl={flow.googleStartUrl}
          hasInviteToken={Boolean(inviteToken)}
        />
      )}

      {flow.canShowInviteHelper && (
        <AuthInviteHelperPanel
          baseId={baseId}
          autoOpenInviteKey={flow.autoOpenInviteKey}
          onNavigateToInvite={onNavigateToInvite}
        />
      )}
    </div>
  );
};

const AuthSignInFlowWithLocalActor: React.FC<AuthSignInFlowProps> = (props) => {
  const { dataSource, session } = useArchiveData();
  const localActorRef = useActorRef(authSessionMachine, {
    input: {
      dataSource,
      initialSession: session,
      hasExplicitSession: true,
    },
  });
  return <AuthSignInFlowInner {...props} authActorRef={localActorRef} />;
};

export const AuthSignInFlow: React.FC<AuthSignInFlowProps> = (props) => {
  const providedActorRef = useContext(AuthActorRefContext) as AuthSessionActorRef | null;
  if (providedActorRef) {
    return <AuthSignInFlowInner {...props} authActorRef={providedActorRef} />;
  }
  return <AuthSignInFlowWithLocalActor {...props} />;
};

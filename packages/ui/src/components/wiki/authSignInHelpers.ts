import type { ArchiveDataSource } from '@kinloom/core';
import {
  type AuthFeedback,
  type AuthUrlError,
  getCleanNextPath,
  resolveAuthFeedback,
  resolveClientAuthError,
} from './authErrorCopy.js';

export interface VerifyOtpCodeParams {
  readonly email: string;
  readonly code: string;
  readonly nextPath: string;
  readonly inviteToken?: string | null | undefined;
}

export function buildGoogleUrl(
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

export function defaultNavigateToInvite(path: string): void {
  if (typeof window !== 'undefined') {
    window.location.assign(path);
  }
}

export function resolveSubmitFeedback(
  authErrorDetail: unknown,
  authError: string | null | undefined,
  hasGoogleProvider: boolean
): AuthFeedback | null {
  if (authErrorDetail !== null && authErrorDetail !== undefined) {
    return resolveClientAuthError(authErrorDetail, 'magic_link', hasGoogleProvider);
  }
  if (authError) {
    return resolveClientAuthError(new Error(authError), 'magic_link', hasGoogleProvider);
  }
  return null;
}

export function resolveActiveFeedback(
  submitFeedback: AuthFeedback | null,
  urlError: AuthUrlError | null,
  hasGoogleProvider: boolean
): AuthFeedback | null {
  if (submitFeedback) {
    return submitFeedback;
  }
  if (!urlError) {
    return null;
  }
  return resolveAuthFeedback({
    code: urlError.code,
    provider: urlError.provider,
    hasGoogleProvider,
  });
}

export interface DerivedAuthFlowState {
  readonly sending: boolean;
  readonly resendCount: number;
  readonly sentTo: string | null;
  readonly hasActiveError: boolean;
  readonly activeFeedback: AuthFeedback | null;
  readonly nextPath: string;
  readonly googleStartUrl: string | null;
  readonly googleSwitchAccountUrl: string | null;
  readonly canSignInWithGoogle: boolean;
  readonly autoOpenInviteKey: string | null;
  readonly canShowInviteHelper: boolean;
}

export function deriveAuthFlowState(params: {
  sending: boolean;
  awaitingClick: boolean;
  resendCount: number;
  email: string | null;
  urlError: AuthUrlError | null;
  authErrorDetail: unknown;
  authError: string | null | undefined;
  hasGoogleProvider: boolean;
  dataSource: ArchiveDataSource;
  explicitNextPath?: string | undefined;
  inviteToken?: string | null | undefined;
  inviteLabel?: string | undefined;
  showInviteHelper: boolean;
}): DerivedAuthFlowState {
  const sentTo = params.awaitingClick || (params.sending && params.resendCount > 0) ? params.email : null;
  const submitFeedback = resolveSubmitFeedback(
    params.authErrorDetail,
    params.authError,
    params.hasGoogleProvider
  );
  const activeFeedback = resolveActiveFeedback(submitFeedback, params.urlError, params.hasGoogleProvider);
  const nextPath = params.explicitNextPath ?? getCleanNextPath();
  const googleStartUrl = buildGoogleUrl(params.dataSource, nextPath, false, params.inviteToken);
  const googleSwitchAccountUrl = buildGoogleUrl(params.dataSource, nextPath, true, params.inviteToken);
  const canSignInWithGoogle = Boolean(params.hasGoogleProvider && googleStartUrl);
  const autoOpenInviteKey =
    activeFeedback?.showInvitePaste && params.showInviteHelper ? activeFeedback.code : null;
  const canShowInviteHelper =
    params.showInviteHelper && (!params.inviteLabel || Boolean(activeFeedback?.showInvitePaste));

  return {
    sending: params.sending,
    resendCount: params.resendCount,
    sentTo,
    hasActiveError: Boolean(submitFeedback || params.urlError),
    activeFeedback,
    nextPath,
    googleStartUrl,
    googleSwitchAccountUrl,
    canSignInWithGoogle,
    autoOpenInviteKey,
    canShowInviteHelper,
  };
}

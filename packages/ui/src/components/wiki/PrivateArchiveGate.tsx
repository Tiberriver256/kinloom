import { joinPwaBasePath } from '@kinloom/core';
import type React from 'react';
import { useEffect, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KinloomFooter, KinloomMark } from '../KinloomFooter.js';
import { AuthSignInFlow } from './AuthSignInFlow.js';
import { type AuthUrlError, consumeAuthErrorFromWindow } from './authErrorCopy.js';
import {
  buildGuestPreviewUrl,
  defaultStartGuestPreview,
  deriveGateDisplayState,
  type GateDestinationPreviewDisplay,
  resolveFallbackNextPath,
  resolveInviteRouteContext,
  useInvitePreview,
  useOgDestinationPreview,
} from './privateArchiveGateHelpers.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface PrivateArchiveGateProps {
  onNavigateToInvite?: (invitePath: string) => void;
  inviteToken?: string | undefined;
  inviteNextPath?: string | undefined;
  locationPath?: string | undefined;
  onStartGuestPreview?: ((guestPreviewUrl: string) => void) | undefined;
}

interface PrivateArchiveGateBodyProps {
  inviteLoading: boolean;
  baseUrl?: string | undefined;
  leadCopy: string;
  secondarySignInCopy: string | null;
  destinationPreview: GateDestinationPreviewDisplay | null;
  urlError: AuthUrlError | null;
  isActiveInvite: boolean;
  hasAnySignInProvider: boolean;
  resolvedInviteToken: string | null;
  resolvedNextPath: string | undefined;
  guestButtonLabel: string;
  guestCaption: string;
  onNavigateToInvite?: ((invitePath: string) => void) | undefined;
  onGuestPreview: (token: string) => void;
}

const GateDestinationPreviewCard: React.FC<{
  destinationPreview: GateDestinationPreviewDisplay;
  leadCopy: string;
  baseUrl?: string | undefined;
}> = ({ destinationPreview, leadCopy, baseUrl }) => {
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const resolvedPreviewImageUrl = destinationPreview.imageUrl
    ? joinPwaBasePath(baseUrl, destinationPreview.imageUrl)
    : undefined;
  const previewImageUrl =
    resolvedPreviewImageUrl && failedImageUrl !== resolvedPreviewImageUrl
      ? resolvedPreviewImageUrl
      : undefined;

  return (
    <div className={cx(wikiAuthStyles, 'private-archive-gate-preview')}>
      {previewImageUrl && (
        <div className={cx(wikiAuthStyles, 'private-archive-gate-preview-media')}>
          <img
            src={previewImageUrl}
            alt={`${destinationPreview.title} — ${destinationPreview.kindLabel} preview`}
            width={1200}
            height={630}
            loading="eager"
            decoding="async"
            className={cx(wikiAuthStyles, 'private-archive-gate-preview-image')}
            onError={() => setFailedImageUrl(previewImageUrl)}
          />
        </div>
      )}
      <p className={cx(wikiAuthStyles, 'private-archive-gate-preview-kind')}>
        {destinationPreview.kindLabel}
      </p>
      <h2 className={cx(wikiAuthStyles, 'private-archive-gate-preview-title')}>{destinationPreview.title}</h2>
      <p
        className={cx(
          wikiAuthStyles,
          destinationPreview.description
            ? 'private-archive-gate-preview-description'
            : 'private-archive-gate-preview-note'
        )}
      >
        {destinationPreview.description ?? leadCopy}
      </p>
    </div>
  );
};

const PrivateArchiveGateBody: React.FC<PrivateArchiveGateBodyProps> = ({
  inviteLoading,
  baseUrl,
  leadCopy,
  secondarySignInCopy,
  destinationPreview,
  urlError,
  isActiveInvite,
  hasAnySignInProvider,
  resolvedInviteToken,
  resolvedNextPath,
  guestButtonLabel,
  guestCaption,
  onNavigateToInvite,
  onGuestPreview,
}) => {
  if (inviteLoading) {
    return (
      <p className={cx(wikiAuthStyles, 'private-archive-gate-note')} role="status" aria-live="polite">
        Checking your family invite link…
      </p>
    );
  }

  if (isActiveInvite && resolvedInviteToken) {
    return (
      <>
        {destinationPreview ? (
          <GateDestinationPreviewCard
            destinationPreview={destinationPreview}
            leadCopy={leadCopy}
            baseUrl={baseUrl}
          />
        ) : (
          <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>{leadCopy}</p>
        )}

        <div className={cx(wikiAuthStyles, 'private-archive-gate-guest-primary')}>
          <button
            type="button"
            className={joinClasses(
              cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-full'),
              cx(wikiAuthStyles, 'private-archive-gate-guest-btn')
            )}
            onClick={() => onGuestPreview(resolvedInviteToken)}
          >
            {guestButtonLabel}
          </button>
          <p className={cx(wikiAuthStyles, 'private-archive-gate-guest-caption')}>{guestCaption}</p>
        </div>

        {hasAnySignInProvider ? (
          <>
            <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-divider')} role="separator">
              <span>Want lasting access?</span>
            </div>

            <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-secondary')}>
              <h2 className={cx(wikiAuthStyles, 'private-archive-gate-signin-heading')}>
                Create or sign in to your family account
              </h2>
              {secondarySignInCopy && (
                <p className={cx(wikiAuthStyles, 'private-archive-gate-signin-subcopy')}>
                  {secondarySignInCopy}
                </p>
              )}
              <AuthSignInFlow
                initialUrlError={urlError}
                inviteToken={resolvedInviteToken}
                nextPath={resolvedNextPath}
                showInviteHelper={false}
                submitButtonVariant="secondary"
                onNavigateToInvite={onNavigateToInvite}
              />
            </div>
          </>
        ) : (
          urlError && (
            <div className={cx(wikiAuthStyles, 'private-archive-gate-signin-secondary')}>
              <AuthSignInFlow
                initialUrlError={urlError}
                inviteToken={resolvedInviteToken}
                nextPath={resolvedNextPath}
                showInviteHelper={false}
                submitButtonVariant="secondary"
                onNavigateToInvite={onNavigateToInvite}
              />
            </div>
          )
        )}
      </>
    );
  }

  return (
    <>
      {destinationPreview && (
        <GateDestinationPreviewCard
          destinationPreview={destinationPreview}
          leadCopy={leadCopy}
          baseUrl={baseUrl}
        />
      )}
      {(!destinationPreview || Boolean(destinationPreview.description)) && (
        <p className={cx(wikiAuthStyles, 'private-archive-gate-note')}>{leadCopy}</p>
      )}

      <AuthSignInFlow
        initialUrlError={urlError}
        inviteToken={undefined}
        nextPath={resolvedNextPath}
        showInviteHelper={true}
        onNavigateToInvite={onNavigateToInvite}
      />
    </>
  );
};

/**
 * Full-page archival sign-in gate displayed on private Kinloom archives when
 * the visitor is anonymous and the archive bundle requires authentication,
 * or when landing on an /invite/<token> link.
 */
export const PrivateArchiveGate: React.FC<PrivateArchiveGateProps> = ({
  onNavigateToInvite,
  inviteToken,
  inviteNextPath,
  locationPath,
  onStartGuestPreview = defaultStartGuestPreview,
}) => {
  const { siteConfig, baseUrl, authProviders, dataSource } = useArchiveData();
  const [urlError, setUrlError] = useState<AuthUrlError | null>(null);
  const { resolvedInviteToken, resolvedNextPath } = resolveInviteRouteContext(inviteToken, inviteNextPath);
  const fallbackNextPath = resolveFallbackNextPath(locationPath);
  const { invitePreview, invitePreviewError, inviteLoading, retryInvitePreview } = useInvitePreview(
    resolvedInviteToken,
    dataSource,
    resolvedNextPath
  );
  const ogDestination = useOgDestinationPreview(
    resolvedInviteToken,
    resolvedNextPath ?? fallbackNextPath,
    dataSource
  );

  useEffect(() => {
    const consumed = consumeAuthErrorFromWindow();
    if (consumed) {
      setUrlError(consumed);
    }
  }, []);

  const canSignInWithGoogle = Boolean(authProviders.google && dataSource.getGoogleSignInUrl?.('/'));
  const hasAnySignInProvider = Boolean(authProviders.magicLink || canSignInWithGoogle);

  const display = deriveGateDisplayState({
    resolvedInviteToken,
    inviteLoading,
    invitePreview,
    invitePreviewError,
    ogDestination,
    siteTitle: siteConfig.site.title,
    resolvedNextPath,
    fallbackNextPath,
    canSignInWithGoogle,
    hasMagicLink: authProviders.magicLink,
  });

  useDocumentTitle(display.isActiveInvite ? 'Invitation' : 'Sign In', {
    siteTitle: siteConfig.site.title,
  });

  const handleGuestPreview = (token: string): void => {
    const nextPath = resolvedNextPath ?? '/';
    onStartGuestPreview(buildGuestPreviewUrl(dataSource, token, nextPath));
  };

  return (
    <div className={cx(wikiAuthStyles, 'private-archive-gate')}>
      <main id="main-content" className={cx(wikiAuthStyles, 'private-archive-gate-main')}>
        <section
          className={cx(wikiAuthStyles, 'private-archive-gate-card')}
          aria-label={display.cardAriaLabel}
        >
          <div className={cx(wikiAuthStyles, 'private-archive-gate-brand')}>
            <KinloomMark size={26} />
            <span className={cx(wikiAuthStyles, 'private-archive-gate-kicker')}>{display.kickerText}</span>
          </div>

          <h1
            className={cx(wikiAuthStyles, 'private-archive-gate-title')}
            aria-label={display.headingAriaLabel}
          >
            {display.headingText}
          </h1>

          {display.inviterBadgeText && (
            <div className={cx(wikiAuthStyles, 'private-archive-gate-inviter-row')}>
              <span className={cx(wikiAuthStyles, 'private-archive-gate-inviter-badge')}>
                {display.inviterBadgeText}
              </span>
            </div>
          )}

          {siteConfig.site.description && !display.destinationPreview && (
            <p className={cx(wikiAuthStyles, 'private-archive-gate-desc')}>{siteConfig.site.description}</p>
          )}

          {display.inviteNotice && (
            <div
              className={joinClasses(
                cx(wikiPanelStyles, `wiki-status-banner is-${display.inviteNotice.feedback.tone}`),
                cx(wikiAuthStyles, 'wiki-auth-feedback')
              )}
              role={display.inviteNotice.feedback.tone === 'info' ? 'status' : 'alert'}
              aria-live={display.inviteNotice.feedback.tone === 'info' ? 'polite' : 'assertive'}
            >
              <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-title')}>
                <strong>{display.inviteNotice.feedback.title}</strong>
              </p>
              <p>{display.inviteNotice.feedback.detail}</p>
              {display.inviteNotice.feedback.hint && (
                <p className={cx(wikiAuthStyles, 'wiki-auth-feedback-hint')}>
                  {display.inviteNotice.feedback.hint}
                </p>
              )}
              {display.inviteNotice.canRetry && (
                <div className={cx(wikiAuthStyles, 'wiki-auth-feedback-actions')}>
                  <button
                    type="button"
                    className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
                    onClick={retryInvitePreview}
                  >
                    Try Again
                  </button>
                </div>
              )}
            </div>
          )}

          <PrivateArchiveGateBody
            inviteLoading={inviteLoading}
            baseUrl={baseUrl}
            leadCopy={display.leadCopy}
            secondarySignInCopy={display.secondarySignInCopy}
            destinationPreview={display.destinationPreview}
            urlError={urlError}
            isActiveInvite={display.isActiveInvite}
            hasAnySignInProvider={hasAnySignInProvider}
            resolvedInviteToken={resolvedInviteToken}
            resolvedNextPath={resolvedNextPath}
            guestButtonLabel={display.guestButtonLabel}
            guestCaption={display.guestCaption}
            onNavigateToInvite={onNavigateToInvite}
            onGuestPreview={handleGuestPreview}
          />
        </section>
      </main>
      <KinloomFooter hideNav />
    </div>
  );
};

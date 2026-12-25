import type React from 'react';
import { Link } from 'react-router-dom';
import { ArchivalPageShell } from '../components/ArchivalLayout.js';
import { ExplorerTopBar, SkipToContentLink } from '../components/ExplorerTopBar.js';
import { KinloomFooter, KinloomMark } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../hooks/useDocumentTitle.js';
import { cx } from '../lib/cx.js';
import layoutStyles from '../styles/Layout.module.css';
import privacyStyles from './PrivacyPage.module.css';

function formatFamilyAudience(rawFamilyName: string): string {
  const trimmed = rawFamilyName.trim();
  if (!trimmed || trimmed.toLowerCase() === 'family') {
    return 'the family';
  }
  let base = trimmed;
  if (base.toLowerCase().endsWith('family') && base.length > 'family'.length) {
    const beforeSuffix = base.slice(0, -'family'.length);
    const trimmedBefore = beforeSuffix.trimEnd();
    if (trimmedBefore.length < beforeSuffix.length) {
      base = trimmedBefore;
    }
  }
  if (!base || base.toLowerCase() === 'family') {
    return 'the family';
  }
  return `the ${base} family`;
}

export interface PrivacyPageProps {
  readonly gated?: boolean;
}

export const PrivacyPage: React.FC<PrivacyPageProps> = ({ gated = false }) => {
  const { siteConfig, bundle, session } = useArchiveData();
  const siteTitle = siteConfig.site.title;
  const isGatedView = gated || (bundle === null && session?.principal_kind === 'anonymous');
  const isPublic = !isGatedView && bundle?.meta.build_mode === 'public';
  const familyAudience = formatFamilyAudience(siteConfig.site.familyName);

  useDocumentTitle('Privacy Policy', { siteTitle });

  const leadParagraph = isPublic
    ? `${siteTitle} is a non-commercial, public family history archive maintained for ${familyAudience}.`
    : `${siteTitle} is a non-commercial, private family history archive maintained for members of ${familyAudience}.`;

  const accountRemovalParagraph = isPublic
    ? 'If you would like to request account removal, revoke an active sign-in session, or correct your personal information, please contact the archive administrator directly.'
    : 'To request account deletion, session revocation, or corrections to personal information, contact the archive administrator who provided your invitation.';

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      {isGatedView ? (
        <>
          <SkipToContentLink />
          <header className={cx(privacyStyles, 'privacy-gated-header')}>
            <Link to="/" className={cx(privacyStyles, 'privacy-brand-link')}>
              <KinloomMark size={18} />
              <span>{siteTitle}</span>
            </Link>
          </header>
        </>
      ) : (
        <ExplorerTopBar />
      )}
      <ArchivalPageShell density="compact" className={cx(privacyStyles, 'privacy-page')}>
        <article className={cx(privacyStyles, 'privacy-card')}>
          <header className={cx(privacyStyles, 'privacy-header')}>
            <h1 className={cx(privacyStyles, 'privacy-title')}>Privacy Policy</h1>
            <p className={cx(privacyStyles, 'privacy-lead')}>{leadParagraph}</p>
          </header>

          <div className={cx(privacyStyles, 'privacy-sections')}>
            <section className={cx(privacyStyles, 'privacy-section')}>
              <h2 className={cx(privacyStyles, 'privacy-section-heading')}>Information Used for Sign-In</h2>
              {isPublic ? (
                <>
                  <p className={cx(privacyStyles, 'privacy-copy')}>
                    Published historical records, photographs, and family narratives in the archive are open
                    to read without creating an account or signing in.
                  </p>
                  <p className={cx(privacyStyles, 'privacy-copy')}>
                    Invited family editors and administrators may sign in using Google or a one-time email
                    sign-in link. When you sign in, we store only your email address and display name to
                    verify your identity, keep your session active, and attribute edits made to family
                    records.
                  </p>
                </>
              ) : (
                <>
                  <p className={cx(privacyStyles, 'privacy-copy')}>
                    Access to this archive is restricted to invited family members and administrators. When
                    you sign in with Google or a one-time email sign-in link, this archive stores only your
                    email address and display name.
                  </p>
                  <p className={cx(privacyStyles, 'privacy-copy')}>
                    We use this information solely to verify your identity, maintain your session cookie, and
                    attribute historical record edits or notes inside the archive.
                  </p>
                </>
              )}
            </section>

            <section className={cx(privacyStyles, 'privacy-section')}>
              <h2 className={cx(privacyStyles, 'privacy-section-heading')}>Protection of Living Relatives</h2>
              <p className={cx(privacyStyles, 'privacy-copy')}>
                Living relatives are automatically protected under a two-tier privacy rule. Public archives,
                public link previews, and public books redact all living people.
              </p>
              <p className={cx(privacyStyles, 'privacy-copy')}>
                Authenticated private family archives and private-edition family books may include living
                relatives’ first and last name, birth year, and kinship links only, with zero biographies,
                portraits, document scans, or addresses.
              </p>
            </section>

            <section className={cx(privacyStyles, 'privacy-section')}>
              <h2 className={cx(privacyStyles, 'privacy-section-heading')}>
                No Advertising or Third-Party Sharing
              </h2>
              <ul className={cx(privacyStyles, 'privacy-list')}>
                <li>This archive serves zero advertisements.</li>
                <li>This archive embeds zero tracking pixels or behavioral analytics trackers.</li>
                <li>
                  Your email address, display name, and family records are never sold, rented, or shared with
                  third-party data brokers.
                </li>
              </ul>
            </section>

            <section className={cx(privacyStyles, 'privacy-section')}>
              <h2 className={cx(privacyStyles, 'privacy-section-heading')}>Account Removal and Questions</h2>
              <p className={cx(privacyStyles, 'privacy-copy')}>{accountRemovalParagraph}</p>
            </section>
          </div>

          <div className={cx(privacyStyles, 'privacy-card-footer')}>
            <Link to="/" className={cx(privacyStyles, 'privacy-return-link')}>
              <span aria-hidden="true">←</span>
              <span>Return to {siteTitle}</span>
            </Link>
          </div>
        </article>
      </ArchivalPageShell>
      <KinloomFooter hideNav={isGatedView} isPrivacyPage />
    </div>
  );
};

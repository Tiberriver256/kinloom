import type { KinloomSiteConfig } from '@kinloom/core';
import type { ServerPrivacyDisclosure } from '../documentContributions.js';

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const DEFAULT_ZERO_TRACKER_BULLET =
  'This archive embeds zero tracking pixels or behavioral analytics trackers.';

export interface RenderPrivacyPolicyOptions {
  readonly mode?: 'private' | 'public' | undefined;
  readonly disclosures?: readonly ServerPrivacyDisclosure[] | undefined;
}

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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderAnalyticsPrivacyBullets(disclosures?: readonly ServerPrivacyDisclosure[]): string {
  if (!disclosures || disclosures.length === 0) {
    return `      <li>${DEFAULT_ZERO_TRACKER_BULLET}</li>`;
  }
  const replacesZeroClaim = disclosures.some((item) => item.replacesZeroAnalyticsClaim === true);
  const items: string[] = [];
  if (!replacesZeroClaim) {
    items.push(`      <li>${DEFAULT_ZERO_TRACKER_BULLET}</li>`);
  }
  for (const disclosure of disclosures) {
    items.push(`      <li>${escapeHtml(disclosure.summary)}</li>`);
  }
  return items.join('\n');
}

function buildLivingRelativesPrivateParagraph(privacy: KinloomSiteConfig['privacy']): string {
  const showsBirthDate = privacy.privateModeShowsBirthDate;
  const stripPortraits = privacy.stripLivingPortraits;
  if (stripPortraits && !showsBirthDate) {
    return 'Authenticated private family archives show living relatives’ names, birth years, and kinship links, and hide their portraits, document scans, biographies, and addresses. Public views and permanent PDF/EPUB books redact all living people.';
  }
  const birthPhrase = showsBirthDate ? 'birth dates' : 'birth years';
  const portraitClause = stripPortraits
    ? ', and hide their portraits and living-linked media'
    : ', and optional portraits enabled by this archive';
  return `Authenticated private family archives show living relatives’ names, kinship links, and ${birthPhrase}${portraitClause}. Public views and permanent PDF/EPUB books redact all living people.`;
}

export function renderPrivacyPolicyHtml(
  siteConfig: KinloomSiteConfig,
  options?: RenderPrivacyPolicyOptions
): string {
  const mode = options?.mode ?? 'private';
  const isPublic = mode === 'public';
  const title = escapeHtml(siteConfig.site.title);
  const familyAudience = escapeHtml(formatFamilyAudience(siteConfig.site.familyName));
  const footerCredit = escapeHtml(siteConfig.site.footerCredit || 'Built with Kinloom');
  const accent =
    siteConfig.theme?.accent && HEX_COLOR_PATTERN.test(siteConfig.theme.accent)
      ? siteConfig.theme.accent
      : '#1B2A41';
  const analyticsBullets = renderAnalyticsPrivacyBullets(options?.disclosures);
  const livingPrivateParagraph = escapeHtml(buildLivingRelativesPrivateParagraph(siteConfig.privacy));
  const leadParagraph = isPublic
    ? `${title} is a non-commercial, public family history archive maintained for ${familyAudience}.`
    : `${title} is a non-commercial, private family history archive maintained for members of ${familyAudience}.`;
  const signInSectionHtml = isPublic
    ? `    <p>Published historical records, photographs, and family narratives in the archive are open to read without creating an account or signing in.</p>
    <p>Invited family editors and administrators may sign in using Google or a one-time email sign-in link. When you sign in, we store only your email address and display name to verify your identity, keep your session active, and attribute edits made to family records.</p>`
    : `    <p>Access to this archive is restricted to invited family members and administrators. When you sign in with Google or a one-time email sign-in link, this archive stores only your email address and display name.</p>
    <p>We use this information solely to verify your identity, maintain your session cookie, and attribute historical record edits or notes inside the archive.</p>`;
  const accountRemovalParagraph = isPublic
    ? 'Use Sign Out in the account menu to end your session on this browser. To request account removal or correct your personal information, contact the archive administrator directly.'
    : 'Use Sign Out in the account menu to end your session on this browser. To request account removal or correct your personal information, contact the archive administrator who provided your invitation.';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Privacy Policy | ${title}</title>
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#F5EFE2" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#171614" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: light)" href="/favicon-light.svg">
  <link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: dark)" href="/favicon-dark.svg">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <style>
    :root {
      color-scheme: light dark;
      --paper: #F5EFE2;
      --card: #FCF9F2;
      --ink: #1B2A41;
      --muted: #554E45;
      --rule: #D6CEBE;
      --accent: ${accent};
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --paper: #171614;
        --card: #1F1D1A;
        --ink: #EDE6D9;
        --muted: #BDB3A3;
        --rule: #3D3832;
        --accent: #D89C56;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 2.5rem 1.25rem 4rem;
      background: var(--paper);
      color: var(--ink);
      font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
      line-height: 1.65;
    }
    main {
      max-width: 44rem;
      margin: 0 auto;
      padding: 2.5rem 2.25rem;
      background: var(--card);
      border: 1px solid var(--rule);
      border-radius: 6px;
    }
    .kicker {
      margin: 0 0 0.5rem;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 0.78rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
    }
    h1 {
      margin: 0 0 0.75rem;
      font-size: 2rem;
      line-height: 1.2;
      color: var(--ink);
    }
    .lead {
      margin: 0 0 2rem;
      color: var(--muted);
      font-size: 1.05rem;
    }
    h2 {
      margin: 1.75rem 0 0.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--rule);
      font-size: 1.15rem;
      color: var(--ink);
    }
    p { margin: 0 0 0.9rem; }
    ul { margin: 0.5rem 0 1rem; padding-left: 1.35rem; }
    li { margin-bottom: 0.45rem; }
    footer {
      margin-top: 2rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--rule);
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 0.88rem;
      color: var(--muted);
    }
    a { color: var(--accent); }
    @media (max-width: 600px) {
      main { padding: 1.75rem 1.25rem; }
      h1 { font-size: 1.6rem; }
    }
  </style>
</head>
<body>
  <main>
    <p class="kicker">${title}</p>
    <h1>Privacy Policy</h1>
    <p class="lead">${leadParagraph}</p>

    <h2>Information Used for Sign-In</h2>
${signInSectionHtml}

    <h2>Protection of Living Relatives</h2>
    <p>Living relatives are automatically protected under a two-tier privacy rule. Public archives, public link previews, and public books redact all living people.</p>
    <p>${livingPrivateParagraph}</p>

    <h2>No Advertising or Third-Party Sharing</h2>
    <ul>
      <li>This archive serves zero advertisements.</li>
${analyticsBullets}
      <li>Your email address, display name, and family records are never sold, rented, or shared with third-party data brokers.</li>
    </ul>

    <h2>Account Removal and Questions</h2>
    <p>${accountRemovalParagraph}</p>

    <footer>
      <a href="/">Return to ${title}</a>
      <span>${footerCredit}</span>
    </footer>
  </main>
</body>
</html>
`;
}

export interface PrivacyRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly mode?: 'private' | 'public' | undefined;
  readonly privacyDisclosures?: readonly ServerPrivacyDisclosure[] | undefined;
}

/**
 * Pre-authentication handler serving `/privacy` and `/privacy/`.
 */
export function createPrivacyRouteHandler(
  deps: PrivacyRouteHandlerDeps
): (params: { pathname: string; method: string }) => Response | null {
  const { siteConfig, mode = 'private', privacyDisclosures } = deps;

  return ({ pathname, method }) => {
    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    if (pathname === '/privacy' || pathname === '/privacy/') {
      const html = renderPrivacyPolicyHtml(siteConfig, {
        mode,
        ...(privacyDisclosures && privacyDisclosures.length > 0 ? { disclosures: privacyDisclosures } : {}),
      });
      return new Response(method === 'HEAD' ? null : html, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=3600',
          'referrer-policy': 'same-origin',
        },
      });
    }

    return null;
  };
}

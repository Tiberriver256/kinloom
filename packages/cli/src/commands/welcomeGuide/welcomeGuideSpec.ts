import type { WelcomeGuideStepSpec, WelcomeGuideViewport } from './types.js';

export const DEFAULT_WELCOME_GUIDE_VIEWPORT: WelcomeGuideViewport = {
  width: 840,
  height: 620,
  deviceScaleFactor: 2,
};

export const FOCUSED_SIGN_IN_VIEWPORT: WelcomeGuideViewport = {
  width: 840,
  height: 410,
  deviceScaleFactor: 2,
};

export const SIDE_BY_SIDE_VIEWPORT: WelcomeGuideViewport = {
  width: 720,
  height: 560,
  deviceScaleFactor: 2,
};

export const DEMO_INVITE_ROUTE = '/invite/demo-family-pass';
export const DEMO_MAGIC_LINK_VERIFY_ROUTE = '/api/auth/magic-link/verify?token=demo-token';
export const EXPECTED_WELCOME_GUIDE_PDF_PAGES = 2;

/**
 * Declarative specification of the 2-page Account Sign-Up Guide.
 * Every locator targets a live sign-up control in `@kinloom/ui` or `@kinloom/server`
 * so CI fails immediately on sign-up UI drift.
 */
export const WELCOME_GUIDE_STEPS: readonly WelcomeGuideStepSpec[] = [
  {
    stepNumber: 1,
    badgeLabel: 'Start',
    id: 'step-1-open-invite',
    title: 'Open Your Family Invitation Link',
    summary:
      'Open the family invitation link sent to you. Scroll past the guest button to the section labeled Join as a family editor or sign in.',
    screens: [
      {
        id: 'step-1-open-invite',
        caption: 'Your family invitation page',
        route: DEMO_INVITE_ROUTE,
        viewport: DEFAULT_WELCOME_GUIDE_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'heading',
          name: /Join as a family editor or sign in/i,
        },
        callouts: [
          {
            number: 1,
            label: 'Join as a family editor or sign in',
            detail: 'Use this section to create a lasting account with Google or any email address.',
            locator: {
              kind: 'role',
              role: 'heading',
              name: /Join as a family editor or sign in/i,
            },
            preferredQuadrant: 'left',
          },
          {
            number: 2,
            label: 'Browse as read-only guest',
            detail: 'Optional — browse right away as a temporary read-only guest.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^(?:Browse as read-only guest|View shared page as guest)$/i,
            },
            preferredQuadrant: 'right',
          },
        ],
      },
    ],
  },
  {
    stepNumber: 2,
    badgeLabel: 'Option A',
    id: 'step-2-google-option',
    title: 'Sign Up with Google (Fastest if you have Gmail)',
    summary:
      'If you already use Gmail or a Google account, select Sign in with Google, pick your Google account, and you are all set. You will stay signed in on this device.',
    screens: [
      {
        id: 'step-2-google-option',
        caption: 'Sign up with Google',
        route: DEMO_INVITE_ROUTE,
        viewport: FOCUSED_SIGN_IN_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'link',
          name: /(?:Sign in|Continue) with Google/i,
        },
        actions: [
          {
            kind: 'scrollIntoView',
            locator: {
              kind: 'role',
              role: 'link',
              name: /(?:Sign in|Continue) with Google/i,
            },
          },
        ],
        callouts: [
          {
            number: 1,
            label: 'Sign in with Google',
            detail: 'Select this button, choose your Google account, and stay signed in on this device.',
            locator: {
              kind: 'role',
              role: 'link',
              name: /(?:Sign in|Continue) with Google/i,
            },
            preferredQuadrant: 'right',
          },
        ],
      },
    ],
  },
  {
    stepNumber: 3,
    badgeLabel: 'Option B · Step 1',
    id: 'step-3-email-request',
    title: 'Enter Your Email Address',
    summary:
      'Works with any email address (Yahoo, iCloud, Outlook, AOL, or Gmail). Enter your email address and select Send sign-in link.',
    pageBreakBefore: true,
    screens: [
      {
        id: 'step-3-email-request',
        caption: 'Enter your email address and request a sign-in link',
        route: DEMO_INVITE_ROUTE,
        viewport: FOCUSED_SIGN_IN_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'button',
          name: /^Send sign-in link$/i,
        },
        actions: [
          {
            kind: 'scrollIntoView',
            locator: {
              kind: 'role',
              role: 'link',
              name: /(?:Sign in|Continue) with Google/i,
            },
          },
          {
            kind: 'fill',
            locator: {
              kind: 'css',
              selector: 'input[type="email"]',
            },
            value: 'relative@example.com',
          },
        ],
        callouts: [
          {
            number: 1,
            label: 'Email address',
            detail: 'Enter any email address that you can open on this device.',
            locator: {
              kind: 'css',
              selector: 'input[type="email"]',
            },
            preferredQuadrant: 'left',
          },
          {
            number: 2,
            label: 'Send sign-in link',
            detail: 'Sends a one-time link to your inbox with no password required.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Send sign-in link$/i,
            },
            preferredQuadrant: 'right',
          },
        ],
      },
    ],
  },
  {
    stepNumber: 4,
    badgeLabel: 'Option B · Step 2',
    id: 'step-4-email-confirm',
    title: 'Check Your Inbox & Select Continue',
    summary:
      'Open the email from {archiveTitle} and select the sign-in link inside. A confirmation screen opens — select Continue to finish signing in.',
    screens: [
      {
        id: 'step-4a-email-sent',
        caption: '1. Sign-in link sent',
        route: DEMO_INVITE_ROUTE,
        viewport: SIDE_BY_SIDE_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'button',
          name: /^Send sign-in link$/i,
        },
        actions: [
          {
            kind: 'fill',
            locator: {
              kind: 'css',
              selector: 'input[type="email"]',
            },
            value: 'relative@example.com',
          },
          {
            kind: 'click',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Send sign-in link$/i,
            },
          },
          {
            kind: 'waitFor',
            locator: {
              kind: 'css',
              selector: '[role="status"]',
              hasText: /Check your email for your sign-in link/i,
            },
          },
          {
            kind: 'scrollIntoView',
            locator: {
              kind: 'css',
              selector: '[role="status"]',
              hasText: /Check your email for your sign-in link/i,
            },
          },
        ],
        callouts: [
          {
            number: 1,
            label: 'Check your email',
            detail: 'Open your inbox and select the link inside the message from your archive.',
            locator: {
              kind: 'css',
              selector: '[role="status"]',
              hasText: /Check your email for your sign-in link/i,
            },
            preferredQuadrant: 'top-right',
          },
        ],
      },
      {
        id: 'step-4b-email-confirm',
        caption: '2. Confirmation page',
        route: DEMO_MAGIC_LINK_VERIFY_ROUTE,
        viewport: SIDE_BY_SIDE_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'button',
          name: /^Continue to /i,
        },
        callouts: [
          {
            number: 2,
            label: 'Continue to archive',
            detail: 'Select Continue to finish signing in and stay signed in on this device.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Continue to /i,
            },
            preferredQuadrant: 'right',
          },
        ],
      },
    ],
  },
];

export function resolveWelcomeGuideCopy(template: string, archiveTitle: string): string {
  const safeTitle = archiveTitle.trim() || 'your family archive';
  return template.replaceAll('{archiveTitle}', safeTitle);
}

export function selectWelcomeGuideSteps(): readonly WelcomeGuideStepSpec[] {
  return WELCOME_GUIDE_STEPS;
}

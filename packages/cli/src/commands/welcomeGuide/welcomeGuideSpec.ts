import type { WelcomeGuideScreenSpec, WelcomeGuideStepSpec, WelcomeGuideViewport } from './types.js';

export const DEFAULT_WELCOME_GUIDE_VIEWPORT: WelcomeGuideViewport = {
  width: 1080,
  height: 720,
  deviceScaleFactor: 2,
};

export const DEMO_INVITE_ROUTE = '/invite/demo-family-pass';

/**
 * Declarative specification of the 5-step Family Welcome Guide.
 * Every locator targets a live UI control in `@kinloom/ui` so CI fails immediately on UI drift.
 */
export const WELCOME_GUIDE_STEPS: readonly WelcomeGuideStepSpec[] = [
  {
    stepNumber: 1,
    id: 'open-family-link',
    title: 'Open Your Family Link',
    summary:
      'Open the family invitation link sent to you. Select the top button to start reading right away as a guest, or scroll down to sign in for permanent access.',
    screens: [
      {
        id: 'step-1-invite-landing',
        caption: 'Your family invitation page',
        route: DEMO_INVITE_ROUTE,
        authState: 'invite-gate',
        viewport: DEFAULT_WELCOME_GUIDE_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'button',
          name: /^Open (?:family archive|shared page)$/i,
        },
        callouts: [
          {
            number: 1,
            label: 'Open family archive',
            detail: 'Start reading right away with a temporary guest pass.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Open (?:family archive|shared page)$/i,
            },
            preferredQuadrant: 'right',
          },
          {
            number: 2,
            label: 'Sign in for permanent access',
            detail: 'Use this section below to create a lasting account.',
            locator: {
              kind: 'role',
              role: 'heading',
              name: /Sign in for permanent access/i,
            },
            preferredQuadrant: 'left',
          },
        ],
      },
    ],
  },
  {
    stepNumber: 2,
    id: 'create-lasting-account',
    title: 'Create Your Lasting Account (Two Options)',
    summary:
      'Choose whichever option works best for you, with no password to invent or remember. Enter any email address (Yahoo, iCloud, Outlook, or Gmail) and select Send sign-in link, or select Sign in with Google.',
    screens: [
      {
        id: 'step-2-sign-in-options',
        caption: 'Sign in by email link or Google',
        route: DEMO_INVITE_ROUTE,
        authState: 'invite-gate',
        viewport: DEFAULT_WELCOME_GUIDE_VIEWPORT,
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
          {
            number: 3,
            label: 'Sign in with Google',
            detail: 'Use your Gmail or Google account in one step.',
            locator: {
              kind: 'role',
              role: 'link',
              name: /(?:Sign in|Continue) with Google/i,
            },
            preferredQuadrant: 'left',
            optional: true,
          },
        ],
      },
    ],
  },
  {
    stepNumber: 3,
    id: 'open-email-link',
    title: 'Open the One-Time Link in Your Email',
    summary:
      'Check your email inbox for a message from the archive and select the link inside. You stay signed in automatically on this device, so you do not need a new link next time.',
    screens: [
      {
        id: 'step-3-magic-link-sent',
        caption: 'Confirmation after sending your email link',
        route: DEMO_INVITE_ROUTE,
        authState: 'invite-gate',
        viewport: DEFAULT_WELCOME_GUIDE_VIEWPORT,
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
              hasText: /Check your email for a sign-in link/i,
            },
          },
          {
            kind: 'scrollIntoView',
            locator: {
              kind: 'css',
              selector: '[role="status"]',
              hasText: /Check your email for a sign-in link/i,
            },
          },
        ],
        callouts: [
          {
            number: 1,
            label: 'Check your email confirmation',
            detail: 'When this confirmation box appears, open your email app and select the sign-in link.',
            locator: {
              kind: 'css',
              selector: '[role="status"]',
              hasText: /Check your email for a sign-in link/i,
            },
            preferredQuadrant: 'right',
          },
        ],
      },
    ],
  },
  {
    stepNumber: 4,
    id: 'find-relative',
    title: 'Find Any Relative and Read Their Story',
    summary:
      'Use Search at the top of any page to jump straight to a relative. Each profile gathers their life story, family connections, and original historical records in one place.',
    screens: [
      {
        id: 'step-4-person-profile',
        caption: 'Reading a family member profile',
        route: '/person/{featuredPersonSlug}',
        authState: 'authenticated',
        viewport: DEFAULT_WELCOME_GUIDE_VIEWPORT,
        waitFor: {
          kind: 'css',
          selector: 'main h1',
        },
        callouts: [
          {
            number: 1,
            label: 'Search bar button',
            detail: 'Find any relative, town, or year from the top bar.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Search/i,
            },
            preferredQuadrant: 'bottom',
          },
          {
            number: 2,
            label: 'Relative profile and story',
            detail: 'Read their biography, family links, timeline, and historical records.',
            locator: {
              kind: 'css',
              selector: 'main h1',
            },
            preferredQuadrant: 'bottom',
          },
        ],
      },
    ],
  },
  {
    stepNumber: 5,
    id: 'tree-and-book',
    title: 'Explore the Family Tree and Family Book',
    summary:
      'Select Tree to see how everyone connects across generations, or open Books to read the family book in your browser and save a printable PDF copy to keep offline.',
    screens: [
      {
        id: 'step-5a-family-tree',
        caption: 'Interactive Family Tree',
        route: '/tree?surface=diagram',
        authState: 'authenticated',
        viewport: DEFAULT_WELCOME_GUIDE_VIEWPORT,
        waitFor: {
          kind: 'role',
          role: 'button',
          name: /^Fit$/i,
        },
        callouts: [
          {
            number: 1,
            label: 'Tree navigation',
            detail: 'Open the visual family tree from the top bar.',
            locator: {
              kind: 'role',
              role: 'link',
              name: /^Tree$/i,
            },
            preferredQuadrant: 'bottom-right',
          },
          {
            number: 2,
            label: 'Fit button',
            detail: 'Recenter and zoom the whole branch cleanly into view.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Fit$/i,
            },
            preferredQuadrant: 'top-left',
          },
        ],
      },
      {
        id: 'step-5b-family-books',
        caption: 'Family Book Reader and Printable PDF',
        route: '/books',
        authState: 'authenticated',
        viewport: { width: 1080, height: 820, deviceScaleFactor: 2 },
        waitFor: {
          kind: 'role',
          role: 'button',
          name: /^Read in browser$/i,
        },
        actions: [
          {
            kind: 'scrollIntoView',
            locator: {
              kind: 'role',
              role: 'link',
              name: /^Download Interior/i,
            },
          },
        ],
        requiresBookPlugin: true,
        callouts: [
          {
            number: 1,
            label: 'Read in browser',
            detail: 'Flip through the formatted family book right in your browser.',
            locator: {
              kind: 'role',
              role: 'button',
              name: /^Read in browser$/i,
            },
            preferredQuadrant: 'bottom',
          },
          {
            number: 2,
            label: 'Download Interior',
            detail: 'Save a printable PDF copy to your phone, tablet, or computer.',
            locator: {
              kind: 'role',
              role: 'link',
              name: /^Download Interior/i,
            },
            preferredQuadrant: 'bottom',
          },
        ],
      },
    ],
  },
];

export function resolveWelcomeGuideRoute(routeTemplate: string, featuredPersonSlug: string): string {
  const safeSlug = encodeURIComponent(featuredPersonSlug.trim());
  return routeTemplate.replaceAll('{featuredPersonSlug}', safeSlug);
}

export function selectWelcomeGuideSteps(
  options: { readonly includeBooks?: boolean | undefined } = {}
): readonly WelcomeGuideStepSpec[] {
  const includeBooks = options.includeBooks !== false;
  return WELCOME_GUIDE_STEPS.map((step) => ({
    ...step,
    screens: step.screens.filter((screen: WelcomeGuideScreenSpec) =>
      screen.requiresBookPlugin ? includeBooks : true
    ),
  })).filter((step) => step.screens.length > 0);
}

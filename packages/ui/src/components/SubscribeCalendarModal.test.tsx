// @vitest-environment jsdom
import { type ArchiveBundle, type ArchiveDataSource, KinloomSiteConfigSchema } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { buildCalendarFeedUrls, SubscribeCalendarModal } from './SubscribeCalendarModal.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG = KinloomSiteConfigSchema.parse({
  site: {
    id: 'demo',
    title: 'Lincoln & Todd Family Archive',
    familyName: 'Lincoln & Todd',
    gedcomSourceName: 'KINLOOM_DEMO',
    tagline: 'Test archive',
  },
});

function makeBundle(mode: 'public' | 'private'): ArchiveBundle {
  return {
    meta: {
      version: '1.0',
      generated_at: '2026-06-01T00:00:00.000Z',
      build_mode: mode,
      counts: {
        people: 0,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people: [],
    places: [],
    events: [],
    sources: [],
    media: [],
    narratives: [],
    residence_spans: [],
    place_ancestors: {},
    kinship: [],
  };
}

describe('buildCalendarFeedUrls', () => {
  it('appends category query parameters, strips include_living, and converts to webcal://', () => {
    const res = buildCalendarFeedUrls({
      baseFeedUrl: 'https://archive.example.org/api/calendar/milestones.ics?token=abc&include_living=1',
      categories: ['birthday', 'memorial'],
    });
    expect(res.httpsUrl).toBe(
      'https://archive.example.org/api/calendar/milestones.ics?token=abc&categories=birthday%2Cmemorial'
    );
    expect(res.webcalUrl).toBe(
      'webcal://archive.example.org/api/calendar/milestones.ics?token=abc&categories=birthday%2Cmemorial'
    );

    // Invalid baseFeedUrl falls back safely to window.location.origin and strips query params when all selected
    const fallback = buildCalendarFeedUrls({
      baseFeedUrl: ':::invalid-url:::',
      categories: ['birthday', 'anniversary', 'memorial'],
    });
    expect(fallback.httpsUrl).toContain('/api/calendar/milestones.ics');
    expect(fallback.httpsUrl).not.toContain('categories=');
    expect(fallback.httpsUrl).not.toContain('include_living=');
  });
});

describe('SubscribeCalendarModal', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders public archive modal with category filters, privacy notice, and copyable link', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('public'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getCalendarToken: vi.fn(),
    };

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('public')}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('Subscribe to Family Calendar');
    expect(modal?.textContent).toContain(
      'Public archive feed: living relatives are automatically excluded to protect privacy.'
    );

    const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
    expect(checkboxes.length).toBe(3);

    // Uncheck Memorials -> updates URL query string
    await act(async () => {
      checkboxes[2]?.click();
    });
    const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input?.value).toContain('categories=birthday%2Canniversary');

    // Click Copy Link
    const copyBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === 'Copy Link'
    );
    expect(copyBtn).toBeTruthy();
    await act(async () => {
      copyBtn?.click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(copyBtn?.textContent).toBe('Copied');

    await act(async () => {
      root.unmount();
    });
  });

  it('loads personal token without living toggle and rotates feed link for signed-in private archive users', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getCalendarToken = vi.fn().mockResolvedValue({
      token: 'tok-v1',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=tok-v1',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=tok-v1',
      archive_mode: 'private' as const,
    });
    const rotateCalendarToken = vi.fn().mockResolvedValue({
      token: 'tok-v2',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=tok-v2',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=tok-v2',
      archive_mode: 'private' as const,
    });

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getCalendarToken,
      rotateCalendarToken,
    };

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'relative@example.org',
            displayName: 'Alex Relative',
            role: 'editor',
          }}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    expect(getCalendarToken).toHaveBeenCalledTimes(1);
    const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
    const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input?.value).toContain('token=tok-v1');

    // Only the 3 historical category checkboxes render (no living-relative opt-in)
    const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
    expect(checkboxes.length).toBe(3);

    // Rotate feed link
    const rotateBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === 'Rotate Feed Link'
    );
    expect(rotateBtn).toBeTruthy();
    await act(async () => {
      rotateBtn?.click();
    });
    expect(rotateCalendarToken).toHaveBeenCalledTimes(1);
    expect(input?.value).toContain('token=tok-v2');

    await act(async () => {
      root.unmount();
    });
  });

  it('gates private-archive invite viewers behind a signed-in user prompt and blocks static sites', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onRequestSignIn = vi.fn();

    const serverDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getCalendarToken: vi.fn(),
    };

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={serverDataSource}
          initialBundle={makeBundle('private')}
          session={{
            authenticated: true,
            principal_kind: 'invite_viewer',
            inviteLabel: 'Family Reunion',
          }}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} onRequestSignIn={onRequestSignIn} />
        </ArchiveDataProvider>
      );
    });

    expect(document.querySelector('[data-testid="calendar-signin-required"]')).not.toBeNull();
    expect(document.querySelector('input[type="text"]')).toBeNull();
    const signInBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Sign In to Subscribe'
    );
    expect(signInBtn).toBeTruthy();
    await act(async () => {
      signInBtn?.click();
    });
    expect(onRequestSignIn).toHaveBeenCalledTimes(1);

    // Static site (no getCalendarToken on dataSource) shows unsupported notice and no feed URL
    const staticDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('public'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
    };
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={staticDataSource}
          initialBundle={makeBundle('public')}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="calendar-static-unsupported"]')).not.toBeNull();
    expect(document.querySelector('input[type="text"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('renders nothing when closed and surfaces token/rotate/copy errors cleanly', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getCalendarToken: vi.fn().mockRejectedValue(new Error('Token service unavailable')),
      rotateCalendarToken: vi.fn().mockRejectedValue(new Error('Rotate failed')),
    };

    // Closed modal renders null
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'relative@example.org',
            displayName: 'Alex Relative',
            role: 'editor',
          }}
        >
          <SubscribeCalendarModal open={false} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="subscribe-calendar-modal"]')).toBeNull();

    // Open modal surfaces token fetch error and handles rotate failure
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'relative@example.org',
            displayName: 'Alex Relative',
            role: 'editor',
          }}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Token service unavailable');

    const rotateBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Rotate Feed Link'
    );
    await act(async () => {
      rotateBtn?.click();
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Rotate failed');

    await act(async () => {
      root.unmount();
    });
  });

  it('guards minimum 1 selected category, handles re-checking, clipboard failure, input focus, and backdrop close', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onClose = vi.fn();

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('public'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getCalendarToken: vi.fn().mockRejectedValue('non-error-failure'),
      rotateCalendarToken: vi.fn().mockRejectedValue('non-error-rotate'),
    };

    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('public')}
        >
          <SubscribeCalendarModal open={true} onClose={onClose} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
    const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];

    // Uncheck Anniversaries and Memorials, then attempt to uncheck Birthdays (last remaining stays checked)
    await act(async () => {
      checkboxes[1]?.click();
    });
    await act(async () => {
      checkboxes[2]?.click();
    });
    await act(async () => {
      checkboxes[0]?.click();
    });
    expect(checkboxes[0]?.checked).toBe(true);

    // Re-check Memorials
    await act(async () => {
      checkboxes[2]?.click();
    });
    expect(checkboxes[2]?.checked).toBe(true);

    // Focus input triggers select()
    const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
    const selectSpy = vi.spyOn(input as HTMLInputElement, 'select');
    await act(async () => {
      input?.focus();
    });
    expect(selectSpy).toHaveBeenCalled();

    // Clipboard rejection shows fallback status message
    const copyBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === 'Copy Link'
    );
    await act(async () => {
      copyBtn?.click();
    });
    expect(document.querySelector('output')?.textContent).toContain('Select the link field');

    // Backdrop dismiss calls onClose
    const backdropDismiss = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close calendar subscription dialog"]'
    );
    await act(async () => {
      backdropDismiss?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
  });
});

// @vitest-environment jsdom
import {
  type ArchiveBundle,
  type ArchiveDataSource,
  KinloomSiteConfigSchema,
  RawEventSchema,
  RawPersonSchema,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StaticDemoDataSource } from '../adapters/staticDemoDataSource.js';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import { IndexPage } from '../pages/IndexPage.js';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import { ExplorerTopBar } from './ExplorerTopBar.js';
import { buildCalendarFeedUrls, SubscribeCalendarModal } from './SubscribeCalendarModal.js';

type BundlePerson = ArchiveBundle['people'][number];
type BundleEvent = ArchiveBundle['events'][number];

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

function makePerson(
  overrides: Partial<BundlePerson> & { readonly id: string; readonly slug: string }
): BundlePerson {
  const raw = RawPersonSchema.parse({
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    is_living: false,
    birth_edtf: null,
    death_edtf: null,
    ...overrides,
  });
  return {
    ...raw,
    birth_year: overrides.birth_year ?? null,
    death_year: overrides.death_year ?? null,
    event_count: overrides.event_count ?? 0,
    primary_place_id: overrides.primary_place_id ?? null,
  };
}

function makeEvent(overrides: Partial<BundleEvent> & { readonly id: string }): BundleEvent {
  const raw = RawEventSchema.parse({
    scope: 'family',
    event_kind: 'point_event',
    category: 'marriage',
    title: 'Marriage of Sidney Jones and Clara Jones',
    summary: 'Married in Springfield.',
    edtf_date: '1842-11-04',
    participants: [],
    ...overrides,
  });
  return {
    ...raw,
    display_date: overrides.display_date ?? (raw.edtf_date || ''),
    year: overrides.year ?? null,
    time_min: overrides.time_min ?? null,
    time_max: overrides.time_max ?? null,
  };
}

function makeBundle(
  mode: 'public' | 'private',
  options?: { readonly people?: readonly BundlePerson[]; readonly events?: readonly BundleEvent[] }
): ArchiveBundle {
  const people = [...(options?.people ?? [])];
  const events = [...(options?.events ?? [])];
  return {
    meta: {
      version: '1.0',
      generated_at: '2026-06-01T00:00:00.000Z',
      build_mode: mode,
      counts: {
        people: people.length,
        living_redacted: 0,
        events: events.length,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people,
    places: [],
    events,
    sources: [],
    media: [],
    narratives: [],
    residence_spans: [],
    place_ancestors: {},
    kinship: [],
  };
}

function makeSampleBundle(mode: 'public' | 'private'): ArchiveBundle {
  const deceased = makePerson({
    id: 'p-sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    is_living: false,
    birth_edtf: '1809-02-12',
    death_edtf: '1865-04-15',
    birth_year: 1809,
    death_year: 1865,
  });
  const living = makePerson({
    id: 'p-alex',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    is_living: true,
    birth_edtf: '1992-06-18',
    death_edtf: '',
    birth_year: 1992,
  });
  const deceasedMarriage = makeEvent({
    id: 'e-marriage',
    category: 'marriage',
    title: 'Marriage of Sidney Jones and Clara Jones',
    summary: 'Married 1842-11-04',
    edtf_date: '1842-11-04',
    participants: [{ person_id: 'p-sidney', role: 'spouse' }],
  });
  const livingMentionEvent = makeEvent({
    id: 'e-living-mention',
    category: 'marriage',
    title: 'Anniversary with Alex Garcia',
    summary: 'Celebrated with Alex Garcia',
    edtf_date: '1950-07-04',
    participants: [{ person_id: 'p-sidney', role: 'participant' }],
  });

  return makeBundle(mode, {
    people: [deceased, living],
    events: [deceasedMarriage, livingMentionEvent],
  });
}

describe('buildCalendarFeedUrls', () => {
  it('appends category query parameters, strips include_living, builds public third-party URLs, and omits third-party redirect URLs for tokenized feeds', () => {
    const publicRes = buildCalendarFeedUrls({
      baseFeedUrl: 'https://archive.example.org/api/calendar/milestones.ics?include_living=1',
      categories: ['birthday', 'memorial'],
      calendarName: 'Lincoln & Todd Family Archive Milestones',
    });
    expect(publicRes.httpsUrl).toBe(
      'https://archive.example.org/api/calendar/milestones.ics?categories=birthday%2Cmemorial'
    );
    expect(publicRes.webcalUrl).toBe(
      'webcal://archive.example.org/api/calendar/milestones.ics?categories=birthday%2Cmemorial'
    );
    expect(publicRes.googleCalendarUrl).toBe(
      `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(publicRes.webcalUrl)}`
    );
    expect(publicRes.outlookWebUrl).toBe(
      `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(publicRes.httpsUrl)}&name=${encodeURIComponent('Lincoln & Todd Family Archive Milestones')}`
    );
    expect(publicRes.googleCalendarUrl).not.toMatch(/token(?:=|%3D)/i);
    expect(publicRes.outlookWebUrl).not.toMatch(/token(?:=|%3D)/i);

    // Tokenized private feed must never embed ?token= in third-party Google/Outlook redirect URLs
    const privateRes = buildCalendarFeedUrls({
      baseFeedUrl:
        'https://archive.example.org/api/calendar/milestones.ics?token=v2.secret-abc&include_living=1',
      categories: ['birthday', 'memorial'],
      calendarName: 'Lincoln & Todd Family Archive Milestones',
    });
    expect(privateRes.httpsUrl).toBe(
      'https://archive.example.org/api/calendar/milestones.ics?token=v2.secret-abc&categories=birthday%2Cmemorial'
    );
    expect(privateRes.webcalUrl).toBe(
      'webcal://archive.example.org/api/calendar/milestones.ics?token=v2.secret-abc&categories=birthday%2Cmemorial'
    );
    expect(privateRes.googleCalendarUrl).toBeNull();
    expect(privateRes.outlookWebUrl).toBeNull();

    // Invalid baseFeedUrl falls back safely to window.location.origin and strips query params when all selected
    const fallback = buildCalendarFeedUrls({
      baseFeedUrl: ':::invalid-url:::',
      categories: ['birthday', 'anniversary', 'memorial'],
    });
    expect(fallback.httpsUrl).toContain('/api/calendar/milestones.ics');
    expect(fallback.httpsUrl).not.toContain('categories=');
    expect(fallback.httpsUrl).not.toContain('include_living=');
    expect(fallback.outlookWebUrl).toContain('name=Family%20Archive%20Milestones');
  });
});

describe('SubscribeCalendarModal', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders public server-hosted modal with Google Calendar, Outlook Web, webcal, copy, and .ics download controls', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const bundle = makeSampleBundle('public');
    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle, etag: null, notModified: false };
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

    const capturedBlobs: Blob[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLMock = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:mock-ics-url';
    });
    const revokeObjectURLMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURLMock, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURLMock, configurable: true });

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider siteConfig={SITE_CONFIG} dataSource={dataSource} initialBundle={bundle}>
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
      expect(modal).not.toBeNull();
      expect(modal?.textContent).toContain('Subscribe to Family Calendar');
      expect(modal?.textContent).toContain(
        'Public archive feed: living relatives are always excluded to protect privacy.'
      );

      // Verify Google Calendar, Outlook Web, and Open in Calendar App links
      const links = Array.from(modal?.querySelectorAll('a') ?? []);
      const googleLink = links.find((a) => a.textContent?.trim() === 'Add to Google Calendar');
      const outlookLink = links.find((a) => a.textContent?.trim() === 'Add to Outlook Web');
      const webcalLink = links.find((a) => a.textContent?.trim() === 'Open in Calendar App');

      expect(googleLink?.getAttribute('href')).toContain('https://calendar.google.com/calendar/r?cid=');
      expect(googleLink?.getAttribute('target')).toBe('_blank');
      expect(googleLink?.getAttribute('rel')).toBe('noopener noreferrer');

      expect(outlookLink?.getAttribute('href')).toContain(
        'https://outlook.live.com/calendar/0/addfromweb?url='
      );
      expect(outlookLink?.getAttribute('target')).toBe('_blank');
      expect(outlookLink?.getAttribute('rel')).toBe('noopener noreferrer');

      expect(webcalLink?.getAttribute('href')).toMatch(/^webcal:\/\//);

      const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
      expect(checkboxes.length).toBe(3);

      // Uncheck Memorials -> updates URL query string and milestone count (3 -> 2)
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

      // Click Download .ics File (2 milestones)
      const downloadBtn = Array.from(modal?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Download .ics File')
      );
      expect(downloadBtn?.textContent).toContain('2 milestones');
      await act(async () => {
        downloadBtn?.click();
      });
      expect(createObjectURLMock).toHaveBeenCalledTimes(1);
      const icsText = await capturedBlobs[0]?.text();
      expect(icsText).toContain('BEGIN:VCALENDAR');
      expect(icsText).toContain('DTSTART;VALUE=DATE:19720212');
      expect(icsText).toContain('Marriage of Sidney Jones and Clara Jones');
      expect(icsText).not.toContain('Alex Garcia');
      expect(document.querySelector('output')?.textContent).toContain('Downloaded 2 milestones');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { value: originalCreateObjectURL, configurable: true });
      Object.defineProperty(URL, 'revokeObjectURL', { value: originalRevokeObjectURL, configurable: true });
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('loads personal token without living toggle and rotates feed link for signed-in private archive users', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getCalendarToken = vi.fn().mockResolvedValue({
      token: 'v2.tok-v1',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v2.tok-v1',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=v2.tok-v1',
      archive_mode: 'private' as const,
    });
    const rotateCalendarToken = vi.fn().mockResolvedValue({
      token: 'v2.tok-v2',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v2.tok-v2',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=v2.tok-v2',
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
    expect(input?.value).toContain('token=v2.tok-v1');

    // Security regression: private bearer tokens must never appear in Google Calendar or Outlook third-party links
    const externalLinks = Array.from(modal?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []).filter(
      (a) => /^https?:\/\//i.test(a.getAttribute('href') ?? '')
    );
    expect(externalLinks).toHaveLength(0);
    for (const a of Array.from(modal?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])) {
      const href = a.getAttribute('href') ?? '';
      expect(href).not.toContain('calendar.google.com');
      expect(href).not.toContain('outlook.live.com');
      if (/^https?:\/\//i.test(href)) {
        expect(href).not.toMatch(/(?:\?|&|%(?:3f|26))token(?:=|%3d)/i);
      }
    }
    expect(
      modal?.querySelector('[data-testid="calendar-private-third-party-guidance"]')?.textContent
    ).toContain('copy your personal link above');

    // Only the 3 historical category checkboxes render (no living-relative opt-in)
    const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
    expect(checkboxes.length).toBe(3);

    // Replace feed link requires explicit confirmation
    const rotateBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-link-btn"]');
    expect(rotateBtn?.textContent?.trim()).toBe('Replace Link');
    await act(async () => {
      rotateBtn?.click();
    });
    expect(rotateCalendarToken).not.toHaveBeenCalled();
    expect(modal?.querySelector('[data-testid="calendar-rotate-confirm"]')?.textContent).toContain(
      'HTTP 401, zero grace period'
    );
    const cancelBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-cancel-btn"]');
    await act(async () => {
      cancelBtn?.click();
    });
    expect(rotateCalendarToken).not.toHaveBeenCalled();
    await act(async () => {
      modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-link-btn"]')?.click();
    });
    const confirmBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-confirm-btn"]');
    await act(async () => {
      confirmBtn?.click();
    });
    expect(rotateCalendarToken).toHaveBeenCalledTimes(1);
    expect(input?.value).toContain('token=v2.tok-v2');
    expect(document.querySelector('output')?.textContent).toBe(
      'New calendar link created. Your previous calendar link no longer works. Replace the subscription URL in each calendar app.'
    );

    await act(async () => {
      root.unmount();
    });
  });

  it('loads personal token, enables copy and rotation controls, and excludes living relatives for signed-in viewer members on private archives', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getCalendarToken = vi.fn().mockResolvedValue({
      token: 'v2.viewer-v1',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v2.viewer-v1',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=v2.viewer-v1',
      archive_mode: 'private' as const,
    });
    const rotateCalendarToken = vi.fn().mockResolvedValue({
      token: 'v2.viewer-v2',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v2.viewer-v2',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=v2.viewer-v2',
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

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={dataSource}
            initialBundle={makeBundle('private')}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'viewer@example.org',
              displayName: 'Sam Viewer',
              role: 'viewer',
            }}
          >
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      expect(getCalendarToken).toHaveBeenCalledTimes(1);
      const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
      expect(modal?.querySelector('[role="alert"]')).toBeNull();
      const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
      expect(input?.value).toContain('token=v2.viewer-v1');

      // Copy Link and Create New Link controls are enabled
      const copyBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Copy Link'
      );
      expect(copyBtn).toBeTruthy();
      expect(copyBtn?.disabled).toBe(false);

      const rotateBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-link-btn"]');
      expect(rotateBtn?.textContent?.trim()).toBe('Replace Link');
      expect(rotateBtn?.disabled).toBe(false);

      // Only the 3 historical category checkboxes render (living relatives are excluded)
      const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
      expect(checkboxes.length).toBe(3);

      // Rotating updates the personal feed link after confirmation
      await act(async () => {
        rotateBtn?.click();
      });
      await act(async () => {
        modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-confirm-btn"]')?.click();
      });
      expect(rotateCalendarToken).toHaveBeenCalledTimes(1);
      expect(input?.value).toContain('token=v2.viewer-v2');
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('gates private-archive invite viewers and static private archives behind sign-in', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onRequestSignIn = vi.fn();

    const serverDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeSampleBundle('private'), etag: null, notModified: false };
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
          initialBundle={makeSampleBundle('private')}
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
    expect(document.querySelector('[data-testid="calendar-static-export"]')).toBeNull();
    const signInBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Sign In to Subscribe'
    );
    expect(signInBtn).toBeTruthy();
    await act(async () => {
      signInBtn?.click();
    });
    expect(onRequestSignIn).toHaveBeenCalledTimes(1);

    // Private archive without signed-in user and without getCalendarToken also requires sign-in
    const staticPrivateDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeSampleBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
    };
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={staticPrivateDataSource}
          initialBundle={makeSampleBundle('private')}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="calendar-signin-required"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="calendar-static-export"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('renders client-side .ics export view on static archives and downloads a valid living-redacted .ics file', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const bundle = makeSampleBundle('public');
    const staticDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle, etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
    };

    const capturedBlobs: Blob[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLMock = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:mock-static-ics-url';
    });
    const revokeObjectURLMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURLMock, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURLMock, configurable: true });

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider siteConfig={SITE_CONFIG} dataSource={staticDataSource} initialBundle={bundle}>
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
      expect(modal?.textContent).toContain('Export Family Calendar');
      expect(document.querySelector('[data-testid="calendar-static-export"]')).not.toBeNull();
      expect(document.querySelector('input[type="text"]')).toBeNull();
      expect(modal?.textContent).toContain(
        'Download a one-time .ics snapshot for your calendar app (future archive updates will not sync automatically). Living relatives are always excluded.'
      );
      expect(modal?.textContent).not.toMatch(/no server request|static archive export|private token/i);
      expect(document.querySelector('[data-testid="calendar-export-count"]')?.textContent).toContain(
        '3 milestones'
      );

      const downloadBtn = Array.from(modal?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Download .ics File')
      );
      expect(downloadBtn).toBeTruthy();
      await act(async () => {
        downloadBtn?.click();
      });

      expect(createObjectURLMock).toHaveBeenCalledTimes(1);
      const icsText = await capturedBlobs[0]?.text();
      expect(icsText).toContain('BEGIN:VCALENDAR\r\n');
      expect(icsText).toContain('DTSTART;VALUE=DATE:19720212\r\n');
      expect(icsText).toContain('DTSTART;VALUE=DATE:19720415\r\n');
      expect(icsText).toContain('DTSTART;VALUE=DATE:19721104\r\n');
      expect(icsText).toContain('RRULE:FREQ=YEARLY\r\n');
      expect(icsText).toContain('Born 1809-02-12');
      // Fail-closed: living person and living-named event must never appear
      expect(icsText).not.toContain('Alex Garcia');
      expect(icsText).not.toContain('19920618');
      expect(icsText).not.toContain('Anniversary with Alex Garcia');
      expect(document.querySelector('output')?.textContent).toContain('Downloaded 3 milestones');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { value: originalCreateObjectURL, configurable: true });
      Object.defineProperty(URL, 'revokeObjectURL', { value: originalRevokeObjectURL, configurable: true });
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('exposes Export Calendar (.ics) entry points in IndexPage and ExplorerTopBar on static archives without getCalendarToken', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const bundle = makeSampleBundle('public');
    const staticDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle, etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveDataProvider siteConfig={SITE_CONFIG} dataSource={staticDataSource} initialBundle={bundle}>
            <KinloomPluginProvider plugins={[]}>
              <ArchiveUiProvider>
                <ExplorerTopBar />
                <IndexPage />
              </ArchiveUiProvider>
            </KinloomPluginProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );
    });

    // IndexPage utility bar shows Export Calendar (.ics)
    const indexCalendarBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="index-subscribe-calendar-btn"]'
    );
    expect(indexCalendarBtn).not.toBeNull();
    expect(indexCalendarBtn?.textContent?.trim()).toBe('Export Calendar (.ics)');

    // ExplorerTopBar account menu also exposes Export Calendar (.ics)
    const archiveMenuBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Archive menu'
    );
    expect(archiveMenuBtn).toBeTruthy();
    await act(async () => {
      archiveMenuBtn?.click();
    });
    let topBarCalendarBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="account-menu-subscribe-calendar"]'
    );
    for (let attempt = 0; attempt < 20 && !topBarCalendarBtn; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      topBarCalendarBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="account-menu-subscribe-calendar"]'
      );
    }
    expect(topBarCalendarBtn).not.toBeNull();
    expect(topBarCalendarBtn?.textContent?.trim()).toBe('Export Calendar (.ics)');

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
    const erroredInput = document.querySelector<HTMLInputElement>('input[type="text"]');
    expect(erroredInput?.value).toBe(
      'Subscription link unavailable. Close and reopen this dialog to try again.'
    );
    expect(document.querySelectorAll('a[href*="calendar.google.com"]')).toHaveLength(0);
    expect(document.querySelectorAll('a[href*="outlook.live.com"]')).toHaveLength(0);

    const rotateBtn = document.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-link-btn"]');
    await act(async () => {
      rotateBtn?.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-confirm-btn"]')?.click();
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

  it('updates QR code on category toggle and token rotation, and omits QR in static and sign-in-required states', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getCalendarToken = vi.fn().mockResolvedValue({
      token: 'v1.cal-initial',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v1.cal-initial',
      archive_mode: 'private' as const,
      created_at: '2026-06-01T00:00:00.000Z',
    });
    const rotateCalendarToken = vi.fn().mockResolvedValue({
      token: 'v1.cal-rotated',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v1.cal-rotated',
      archive_mode: 'private' as const,
      created_at: '2026-06-02T00:00:00.000Z',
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

    const session = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'alex@example.com',
      role: 'viewer' as const,
    };

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={session}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
    const qrToggle = modal?.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    expect(qrToggle).not.toBeNull();
    expect(qrToggle?.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      qrToggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    const initialPath = modal
      ?.querySelector('svg[role="img"][aria-label="QR code for personal calendar subscription link"] path')
      ?.getAttribute('d');
    expect(initialPath).toBeTruthy();
    expect(modal?.querySelector('[data-testid="qr-privacy-note"]')?.textContent).toContain(
      'Keep this QR code private'
    );

    // Toggle a category -> QR matrix updates
    const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
    await act(async () => {
      checkboxes[1]?.click();
    });
    const afterCategoryPath = modal?.querySelector('svg[role="img"] path')?.getAttribute('d');
    expect(afterCategoryPath).toBeTruthy();
    expect(afterCategoryPath).not.toBe(initialPath);

    // Rotate personal token -> QR matrix updates
    const rotateBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-link-btn"]');
    await act(async () => {
      rotateBtn?.click();
    });
    await act(async () => {
      modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-confirm-btn"]')?.click();
    });
    const afterRotatePath = modal?.querySelector('svg[role="img"] path')?.getAttribute('d');
    expect(afterRotatePath).toBeTruthy();
    expect(afterRotatePath).not.toBe(afterCategoryPath);

    // Static export mode (no getCalendarToken) must not render QR disclosure
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={{
            async loadArchive() {
              return { bundle: makeBundle('public'), etag: null, notModified: false };
            },
            async loadReadings() {
              return null;
            },
          }}
          initialBundle={makeBundle('public')}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="qr-code-disclosure"]')).toBeNull();

    // Sign-in-required private state must not render QR disclosure
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="calendar-signin-required"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="qr-code-disclosure"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('resets copied state after 1800ms and cancels pending copy timer on unmount', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const bundle = makeBundle('public');
    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle, etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getCalendarToken: vi.fn(),
    };

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider siteConfig={SITE_CONFIG} dataSource={dataSource} initialBundle={bundle}>
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
      const copyBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Copy Link'
      );
      expect(copyBtn).toBeTruthy();

      await act(async () => {
        copyBtn?.click();
      });
      expect(copyBtn?.textContent).toBe('Copied');

      await act(async () => {
        vi.advanceTimersByTime(1800);
      });
      expect(copyBtn?.textContent).toBe('Copy Link');

      // Re-trigger copy and unmount before the 1800ms timer expires
      await act(async () => {
        copyBtn?.click();
      });
      expect(copyBtn?.textContent).toBe('Copied');
      clearTimeoutSpy.mockClear();

      await act(async () => {
        root.unmount();
      });
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
    } finally {
      vi.useRealTimers();
      container.remove();
    }
  });

  it('preserves dataSource this-binding for token calls and cancels in-flight fetch on unmount', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    class BoundCalendarDataSource implements ArchiveDataSource {
      readonly prefix = 'bound-cal';
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      }
      async loadReadings() {
        return null;
      }
      async getCalendarToken() {
        return {
          token: `${this.prefix}-v1`,
          feed_url: `https://archive.example.org/api/calendar/milestones.ics?token=${this.prefix}-v1`,
          webcal_url: `webcal://archive.example.org/api/calendar/milestones.ics?token=${this.prefix}-v1`,
          archive_mode: 'private' as const,
        };
      }
      async rotateCalendarToken() {
        return {
          token: `${this.prefix}-v2`,
          feed_url: `https://archive.example.org/api/calendar/milestones.ics?token=${this.prefix}-v2`,
          webcal_url: `webcal://archive.example.org/api/calendar/milestones.ics?token=${this.prefix}-v2`,
          archive_mode: 'private' as const,
        };
      }
    }

    const session = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'alex@example.com',
      role: 'viewer' as const,
    };

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={new BoundCalendarDataSource()}
            initialBundle={makeBundle('private')}
            session={session}
          >
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
      const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
      expect(input?.value).toContain('token=bound-cal-v1');

      const rotateBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-link-btn"]');
      await act(async () => {
        rotateBtn?.click();
      });
      await act(async () => {
        modal?.querySelector<HTMLButtonElement>('[data-testid="calendar-rotate-confirm-btn"]')?.click();
      });
      expect(input?.value).toContain('token=bound-cal-v2');

      // Unmount while a token fetch is still pending
      let resolvePending!: (value: {
        token: string;
        feed_url: string;
        webcal_url: string;
        archive_mode: 'private';
      }) => void;
      const pendingTokenPromise = new Promise<{
        token: string;
        feed_url: string;
        webcal_url: string;
        archive_mode: 'private';
      }>((resolve) => {
        resolvePending = resolve;
      });
      const pendingDataSource: ArchiveDataSource = {
        async loadArchive() {
          return { bundle: makeBundle('private'), etag: null, notModified: false };
        },
        async loadReadings() {
          return null;
        },
        getCalendarToken: vi.fn().mockReturnValue(pendingTokenPromise),
      };

      const pendingContainer = document.createElement('div');
      document.body.appendChild(pendingContainer);
      const pendingRoot = createRoot(pendingContainer);
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await act(async () => {
        pendingRoot.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={pendingDataSource}
            initialBundle={makeBundle('private')}
            session={session}
          >
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      await act(async () => {
        pendingRoot.unmount();
      });
      await act(async () => {
        resolvePending({
          token: 'late-token',
          feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=late-token',
          webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=late-token',
          archive_mode: 'private',
        });
        await pendingTokenPromise;
      });
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      pendingContainer.remove();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('enables canonical /calendar.ics subscriptions with webcal, Google, Outlook, QR, and category-filtered .ics download on StaticDemoDataSource', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const staticSiteConfig = KinloomSiteConfigSchema.parse({
      site: {
        id: 'demo',
        title: 'Lincoln & Todd Family Archive',
        familyName: 'Lincoln & Todd',
        gedcomSourceName: 'KINLOOM_DEMO',
        description: 'Historical milestones for the Lincoln & Todd archive.',
        tagline: 'Test archive',
        canonicalUrl: 'https://archive.example.org/kinloom/demo',
      },
    });
    const staticDs = new StaticDemoDataSource('/kinloom/demo/');
    const capturedBlobs: Blob[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn((blob: Blob) => {
        capturedBlobs.push(blob);
        return 'blob:mock-static-cal';
      }),
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={staticSiteConfig}
            dataSource={staticDs}
            initialBundle={makeSampleBundle('public')}
          >
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]');
      expect(modal).not.toBeNull();
      expect(modal?.querySelector('[data-testid="calendar-static-export"]')).toBeNull();
      expect(modal?.textContent).toContain('Subscribe to Family Calendar');
      expect(modal?.querySelector('[data-testid="qr-code-disclosure"]')).not.toBeNull();

      const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
      expect(input?.value).toBe('https://archive.example.org/kinloom/demo/calendar.ics');

      const anchors = Array.from(modal?.querySelectorAll('a') ?? []);
      expect(anchors.find((a) => a.textContent?.includes('Open in Calendar App'))?.getAttribute('href')).toBe(
        'webcal://archive.example.org/kinloom/demo/calendar.ics'
      );
      expect(
        anchors.find((a) => a.textContent?.includes('Add to Google Calendar'))?.getAttribute('href')
      ).toContain('calendar.google.com');
      expect(
        anchors.find((a) => a.textContent?.includes('Add to Outlook Web'))?.getAttribute('href')
      ).toContain('outlook.live.com');

      // Toggling category filters updates local .ics download count without adding ?categories= to static feed URL
      const checkboxes = Array.from(
        modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? []
      );
      expect(checkboxes).toHaveLength(3);
      await act(async () => {
        checkboxes[1]?.click();
        checkboxes[2]?.click();
      });
      expect(input?.value).toBe('https://archive.example.org/kinloom/demo/calendar.ics');

      const downloadBtn = Array.from(modal?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Download .ics File')
      );
      expect(downloadBtn?.textContent).toContain('1 milestone');
      await act(async () => {
        downloadBtn?.click();
      });
      expect(capturedBlobs).toHaveLength(1);
      const icsText = await capturedBlobs[0]!.text();
      expect(icsText).toContain('REFRESH-INTERVAL;VALUE=DURATION:P1D\r\n');
      expect(icsText).toContain('X-PUBLISHED-TTL:PT24H\r\n');
      expect(icsText).toContain('X-WR-CALDESC:Historical milestones for the Lincoln & Todd archive.\r\n');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { value: originalCreateObjectURL, configurable: true });
      Object.defineProperty(URL, 'revokeObjectURL', { value: originalRevokeObjectURL, configurable: true });
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('groups Milestone Categories in a semantic fieldset with hint, locks the final checked category, and announces blocked toggles in both live and static export modes', async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const verifyLockedCategoryBehavior = async (
      dataSource: ArchiveDataSource,
      expectedTestId: string | null
    ): Promise<void> => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider
              siteConfig={SITE_CONFIG}
              dataSource={dataSource}
              initialBundle={makeSampleBundle('public')}
            >
              <SubscribeCalendarModal open={true} onClose={() => {}} />
            </ArchiveDataProvider>
          );
        });

        const modal = document.querySelector('[data-testid="subscribe-calendar-modal"]')!;
        if (expectedTestId) {
          expect(modal.querySelector(`[data-testid="${expectedTestId}"]`)).not.toBeNull();
        }

        const fieldset = modal.querySelector('fieldset');
        expect(fieldset).not.toBeNull();
        expect(fieldset?.querySelector('legend')?.textContent).toBe('Milestone Categories');
        expect(fieldset?.getAttribute('aria-describedby')).toBeNull();

        const statusRegion = modal.querySelector('[role="status"][aria-live="polite"][aria-atomic="true"]');
        expect(statusRegion).not.toBeNull();
        expect(statusRegion?.textContent).toBe('');

        const checkboxes = Array.from(fieldset!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
        expect(checkboxes).toHaveLength(3);

        await act(async () => {
          checkboxes[1]!.click();
          checkboxes[2]!.click();
        });

        expect(checkboxes[0]!.checked).toBe(true);
        expect(checkboxes[0]!.disabled).toBe(false);
        expect(checkboxes[0]!.getAttribute('aria-disabled')).toBe('true');
        expect(checkboxes[0]!.closest('label')?.getAttribute('data-locked')).toBe('true');
        expect(checkboxes[1]!.getAttribute('aria-disabled')).toBeNull();

        // First blocked click
        await act(async () => {
          checkboxes[0]!.click();
        });
        expect(checkboxes[0]!.checked).toBe(true);
        expect(statusRegion?.textContent).toBe('At least one category must stay selected.');
        expect(modal.querySelector('output')?.textContent).toBe('At least one category must stay selected.');

        // Second blocked click flushes and re-announces on next animation frame
        await act(async () => {
          checkboxes[0]!.click();
        });
        expect(statusRegion?.textContent).toBe('');
        expect(rafCallbacks.length).toBeGreaterThan(0);

        await act(async () => {
          const nextCb = rafCallbacks.shift();
          nextCb?.(16);
        });
        expect(statusRegion?.textContent).toBe('At least one category must stay selected.');

        // Re-checking another category clears the lock
        await act(async () => {
          checkboxes[1]!.click();
        });
        expect(checkboxes[0]!.getAttribute('aria-disabled')).toBeNull();
        expect(checkboxes[0]!.closest('label')?.getAttribute('data-locked')).toBeNull();
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    };

    // Live feed mode
    await verifyLockedCategoryBehavior(
      {
        async loadArchive() {
          return { bundle: makeSampleBundle('public'), etag: null, notModified: false };
        },
        async loadReadings() {
          return null;
        },
        getCalendarToken: vi.fn(),
      },
      null
    );

    // Static export mode (CalendarStaticExportBody)
    await verifyLockedCategoryBehavior(
      {
        async loadArchive() {
          return { bundle: makeSampleBundle('public'), etag: null, notModified: false };
        },
        async loadReadings() {
          return null;
        },
      },
      'calendar-static-export'
    );
  });

  it('shows public personal-link notice for signed-in users on public archives and aligns ExplorerTopBar private static menu labels', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getCalendarToken = vi.fn().mockResolvedValue({
      token: 'v2.pub-tok',
      feed_url: 'https://archive.example.org/api/calendar/milestones.ics?token=v2.pub-tok',
      webcal_url: 'webcal://archive.example.org/api/calendar/milestones.ics?token=v2.pub-tok',
      archive_mode: 'public' as const,
    });

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={{
            async loadArchive() {
              return { bundle: makeSampleBundle('public'), etag: null, notModified: false };
            },
            async loadReadings() {
              return null;
            },
            getCalendarToken,
          }}
          initialBundle={makeSampleBundle('public')}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'alex@example.org',
            role: 'viewer',
          }}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    expect(document.querySelector('[data-testid="subscribe-calendar-modal"]')?.textContent).toContain(
      'Public archive (personal link): living relatives are always excluded.'
    );

    // Private static archive with canonicalUrl: ExplorerTopBar must show Export Calendar (.ics) and hide Subscribe to Podcast
    const staticSiteConfig = KinloomSiteConfigSchema.parse({
      site: {
        id: 'demo',
        title: 'Private Static Archive',
        familyName: 'Demo',
        gedcomSourceName: 'DEMO',
        canonicalUrl: 'https://archive.example.org/private-demo',
      },
    });
    const staticDs = new StaticDemoDataSource('/private-demo/');
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveDataProvider
            siteConfig={staticSiteConfig}
            dataSource={staticDs}
            initialBundle={makeSampleBundle('private')}
          >
            <KinloomPluginProvider plugins={[]}>
              <ArchiveUiProvider>
                <ExplorerTopBar />
              </ArchiveUiProvider>
            </KinloomPluginProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );
    });

    const archiveMenuBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Archive menu'
    );
    await act(async () => {
      archiveMenuBtn?.click();
    });
    let topBarCalendarBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="account-menu-subscribe-calendar"]'
    );
    for (let attempt = 0; attempt < 20 && !topBarCalendarBtn; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      topBarCalendarBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="account-menu-subscribe-calendar"]'
      );
    }
    expect(topBarCalendarBtn?.textContent?.trim()).toBe('Export Calendar (.ics)');
    expect(document.querySelector('[data-testid="account-menu-subscribe-podcast"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('handles non-Error token rejection and clipboard write failure fallback cleanly', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const dsErr: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeSampleBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      async getCalendarToken() {
        throw 'string-failure';
      },
    };

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dsErr}
          initialBundle={makeSampleBundle('private')}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'alex@example.com',
            role: 'editor',
          }}
        >
          <SubscribeCalendarModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
      await Promise.resolve();
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('calendar subscription link');

    // Clipboard failure fallback message
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {
          throw new Error('denied');
        }),
      },
    });
    const dsOk: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeSampleBundle('public'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      async getCalendarToken() {
        return {
          token: 'cal_clip_1',
          created_at: '2026-12-09T00:00:00Z',
          feed_url: 'https://archive.example.com/api/calendar.ics?token=cal_clip_1',
          webcal_url: 'webcal://archive.example.com/api/calendar.ics?token=cal_clip_1',
          archive_mode: 'public' as const,
        };
      },
    };
    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={dsOk}
            initialBundle={makeSampleBundle('public')}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'alex@example.com',
              role: 'editor',
            }}
          >
            <SubscribeCalendarModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
        await Promise.resolve();
      });
      const copyBtn = Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Copy Link'
      );
      await act(async () => {
        copyBtn?.click();
        await Promise.resolve();
      });
      expect(document.body.textContent).toContain('Select the link field to copy your subscription URL.');
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
      await act(async () => {
        root.unmount();
      });
    }
  });
});

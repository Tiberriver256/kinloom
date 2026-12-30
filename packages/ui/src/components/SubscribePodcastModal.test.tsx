// @vitest-environment jsdom
import { type ArchiveBundle, type ArchiveDataSource, KinloomSiteConfigSchema } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StaticDemoDataSource } from '../adapters/staticDemoDataSource.js';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { buildPodcastFeedUrls, SubscribePodcastModal } from './SubscribePodcastModal.js';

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

describe('buildPodcastFeedUrls', () => {
  it('appends kinds query parameters and converts to podcast://', () => {
    const res = buildPodcastFeedUrls({
      baseFeedUrl: 'https://archive.example.org/api/podcast/feed.xml?token=v1.abc',
      kinds: ['biography', 'memoir'],
    });
    expect(res.httpsUrl).toBe(
      'https://archive.example.org/api/podcast/feed.xml?token=v1.abc&kinds=biography%2Cmemoir'
    );
    expect(res.podcastUrl).toBe(
      'podcast://archive.example.org/api/podcast/feed.xml?token=v1.abc&kinds=biography%2Cmemoir'
    );

    const fallback = buildPodcastFeedUrls({
      baseFeedUrl: ':::invalid-url:::',
      kinds: ['biography', 'family_story', 'memoir', 'documentary'],
    });
    expect(fallback.httpsUrl).toContain('/api/podcast/feed.xml');
    expect(fallback.httpsUrl).not.toContain('kinds=');
  });
});

describe('SubscribePodcastModal', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders public archive modal with episode category filters, privacy notice, and copyable link', async () => {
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
      getPodcastToken: vi.fn(),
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
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('Subscribe to Family Podcast');
    expect(modal?.textContent).toContain('Public archive feed: living relatives are always excluded');

    // Verify all 4 categories including Documentaries, then uncheck Memoirs
    const checkboxes = Array.from(modal!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(4);
    expect(modal?.textContent).toContain('Documentaries');
    await act(async () => {
      checkboxes[2]!.click();
    });

    const input = modal!.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(input.value).toContain('kinds=biography%2Cfamily_story%2Cdocumentary');

    const copyBtn = Array.from(modal!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy Link')
    )!;
    await act(async () => {
      copyBtn.click();
    });
    expect(writeText).toHaveBeenCalledWith(input.value);
    expect(copyBtn.textContent).toBe('Copied');

    await act(async () => {
      root.unmount();
    });
  });

  it('fetches personal token for signed-in private user and rotates feed link', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getPodcastToken = vi.fn().mockResolvedValue({
      token: 'v1.initial',
      feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.initial',
      podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=v1.initial',
      archive_mode: 'private' as const,
    });
    const rotatePodcastToken = vi.fn().mockResolvedValue({
      token: 'v1.rotated',
      feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.rotated',
      podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=v1.rotated',
      archive_mode: 'private' as const,
    });

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getPodcastToken,
      rotatePodcastToken,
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
            email: 'alex@example.com',
            role: 'viewer',
          }}
        >
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    expect(getPodcastToken).toHaveBeenCalledTimes(1);
    const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]')!;
    const input = modal.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(input.value).toBe('https://archive.example.org/api/podcast/feed.xml?token=v1.initial');
    expect(modal.textContent).toContain('Keep your personal link private.');

    const openAppLink = modal.querySelector<HTMLAnchorElement>('a')!;
    expect(openAppLink.getAttribute('href')).toBe(
      'podcast://archive.example.org/api/podcast/feed.xml?token=v1.initial'
    );

    const rotateBtn = modal.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-link-btn"]')!;
    expect(rotateBtn.textContent?.trim()).toBe('Replace Link');
    await act(async () => {
      rotateBtn.click();
    });
    expect(rotatePodcastToken).not.toHaveBeenCalled();
    expect(modal.querySelector('[data-testid="podcast-rotate-confirm"]')?.textContent).toContain(
      'HTTP 401, zero grace period'
    );
    await act(async () => {
      modal.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-confirm-btn"]')?.click();
    });
    expect(rotatePodcastToken).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('https://archive.example.org/api/podcast/feed.xml?token=v1.rotated');
    expect(modal.textContent).toContain(
      'New podcast link created. Your previous podcast link no longer works. Re-subscribe in each podcast app with the new link.'
    );

    await act(async () => {
      root.unmount();
    });
  });

  it('shows sign-in prompt for invite viewers in private mode and unsupported notice on static sites', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onRequestSignIn = vi.fn();

    const privateDataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getPodcastToken: vi.fn(),
    };

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={privateDataSource}
          initialBundle={makeBundle('private')}
          session={{
            authenticated: true,
            principal_kind: 'invite_viewer',
            role: 'viewer',
          }}
        >
          <SubscribePodcastModal open={true} onClose={() => {}} onRequestSignIn={onRequestSignIn} />
        </ArchiveDataProvider>
      );
    });

    expect(document.querySelector('[data-testid="podcast-signin-required"]')).not.toBeNull();
    const signInBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="podcast-signin-required"] button'
    )!;
    await act(async () => {
      signInBtn.click();
    });
    expect(onRequestSignIn).toHaveBeenCalledTimes(1);

    // Static site (no getPodcastToken)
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
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const staticUnsupported = document.querySelector('[data-testid="podcast-static-unsupported"]');
    expect(staticUnsupported).not.toBeNull();
    expect(staticUnsupported?.textContent).toContain('RSS podcast feeds are not available for this archive.');
    expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')?.textContent).not.toContain(
      'Apple Podcasts'
    );
    expect(staticUnsupported?.textContent).not.toMatch(/server-hosted|static sites/i);

    await act(async () => {
      root.unmount();
    });
  });

  it('renders nothing when open is false', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SubscribePodcastModal open={false} onClose={() => {}} />);
    });
    expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('handles token fetch errors, rotate errors, clipboard failure, and keeps at least one category selected', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getPodcastToken = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockResolvedValueOnce({
        token: 'v1.ok',
        feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.ok',
        podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=v1.ok',
        archive_mode: 'private' as const,
      });
    const rotatePodcastToken = vi.fn().mockRejectedValue(new Error('Rotate failed'));

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      getPodcastToken,
      rotatePodcastToken,
    };

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard blocked')) },
      configurable: true,
    });

    const session = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'alex@example.com',
      role: 'viewer' as const,
    };

    // 1. Initial token fetch error
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={session}
        >
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Network unavailable');

    // 2. Re-open with successful token fetch, then test rotate error, clipboard fallback, focus select, and last-category guard
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={session}
        >
          <SubscribePodcastModal open={false} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
          session={session}
        >
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]')!;
    const checkboxes = Array.from(modal.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    await act(async () => {
      checkboxes[1]!.click();
      checkboxes[2]!.click();
      checkboxes[3]!.click();
      // Attempting to uncheck the final checked box keeps it checked
      checkboxes[0]!.click();
    });
    expect(checkboxes[0]!.checked).toBe(true);
    // Re-check second box
    await act(async () => {
      checkboxes[1]!.click();
    });
    expect(checkboxes[1]!.checked).toBe(true);

    const input = modal.querySelector<HTMLInputElement>('input[type="text"]')!;
    const selectSpy = vi.spyOn(input, 'select');
    await act(async () => {
      input.focus();
    });
    expect(selectSpy).toHaveBeenCalled();

    const copyBtn = Array.from(modal.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy Link')
    )!;
    await act(async () => {
      copyBtn.click();
    });
    expect(modal.textContent).toContain('Select the link field to copy your subscription URL.');

    const rotateBtn = modal.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-link-btn"]')!;
    await act(async () => {
      rotateBtn.click();
    });
    await act(async () => {
      modal.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-confirm-btn"]')?.click();
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Rotate failed');

    await act(async () => {
      root.unmount();
    });
  });

  it('updates QR code on episode kind toggle and token rotation, and omits QR in static and sign-in-required states', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getPodcastToken = vi.fn().mockResolvedValue({
      token: 'v1.pod-initial',
      feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.pod-initial',
      archive_mode: 'private' as const,
      created_at: '2026-06-01T00:00:00.000Z',
    });
    const rotatePodcastToken = vi.fn().mockResolvedValue({
      token: 'v1.pod-rotated',
      feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.pod-rotated',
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
      getPodcastToken,
      rotatePodcastToken,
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
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]');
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
      ?.querySelector('svg[role="img"][aria-label="QR code for personal podcast subscription link"] path')
      ?.getAttribute('d');
    expect(initialPath).toBeTruthy();
    expect(modal?.querySelector('[data-testid="qr-privacy-note"]')?.textContent).toContain(
      'Keep this QR code private'
    );

    // Toggle an episode kind -> QR matrix updates
    const checkboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [];
    await act(async () => {
      checkboxes[2]?.click();
    });
    const afterKindPath = modal?.querySelector('svg[role="img"] path')?.getAttribute('d');
    expect(afterKindPath).toBeTruthy();
    expect(afterKindPath).not.toBe(initialPath);

    // Rotate personal token -> QR matrix updates
    const rotateBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-link-btn"]');
    await act(async () => {
      rotateBtn?.click();
    });
    await act(async () => {
      modal?.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-confirm-btn"]')?.click();
    });
    const afterRotatePath = modal?.querySelector('svg[role="img"] path')?.getAttribute('d');
    expect(afterRotatePath).toBeTruthy();
    expect(afterRotatePath).not.toBe(afterKindPath);

    // Static unsupported mode (no getPodcastToken) must not render QR disclosure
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
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="podcast-static-unsupported"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="qr-code-disclosure"]')).toBeNull();

    // Sign-in-required private state must not render QR disclosure
    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={dataSource}
          initialBundle={makeBundle('private')}
        >
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });
    expect(document.querySelector('[data-testid="podcast-signin-required"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="qr-code-disclosure"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('resets copied state after 1800ms, cancels pending copy timer on unmount, and preserves dataSource this-binding', async () => {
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

    class BoundPodcastDataSource implements ArchiveDataSource {
      readonly prefix = 'bound-pod';
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      }
      async loadReadings() {
        return null;
      }
      async getPodcastToken() {
        return {
          token: `${this.prefix}-v1`,
          feed_url: `https://archive.example.org/api/podcast/feed.xml?token=${this.prefix}-v1`,
          podcast_url: `podcast://archive.example.org/api/podcast/feed.xml?token=${this.prefix}-v1`,
          archive_mode: 'private' as const,
        };
      }
      async rotatePodcastToken() {
        return {
          token: `${this.prefix}-v2`,
          feed_url: `https://archive.example.org/api/podcast/feed.xml?token=${this.prefix}-v2`,
          podcast_url: `podcast://archive.example.org/api/podcast/feed.xml?token=${this.prefix}-v2`,
          archive_mode: 'private' as const,
        };
      }
    }

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={new BoundPodcastDataSource()}
            initialBundle={makeBundle('private')}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'alex@example.com',
              role: 'viewer',
            }}
          >
            <SubscribePodcastModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]');
      const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
      expect(input?.value).toContain('token=bound-pod-v1');

      const rotateBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-link-btn"]');
      await act(async () => {
        rotateBtn?.click();
      });
      await act(async () => {
        modal?.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-confirm-btn"]')?.click();
      });
      expect(input?.value).toContain('token=bound-pod-v2');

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

  it('shares the token-free /podcast page URL from Share Podcast Page without exposing personal RSS tokens', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const dataSource: ArchiveDataSource = {
      async loadArchive() {
        return { bundle: makeBundle('private'), etag: null, notModified: false };
      },
      async loadReadings() {
        return null;
      },
      async getPodcastToken() {
        return {
          token: 'secret-personal-token-xyz',
          feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=secret-personal-token-xyz',
          podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=secret-personal-token-xyz',
          archive_mode: 'private',
          episode_count: 2,
          rotated_at: '2026-04-01T00:00:00Z',
        };
      },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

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
              role: 'viewer',
              email: 'alex@example.com',
            }}
          >
            <SubscribePodcastModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const sharePageBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-share-page-btn"]'
      );
      expect(sharePageBtn).not.toBeNull();
      expect(sharePageBtn?.textContent).toContain('Share Web Page (/podcast)');

      await act(async () => {
        sharePageBtn?.click();
      });

      const shareModal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      expect(shareModal).not.toBeNull();
      expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')).toBeNull();

      const copyLinkBtn = shareModal?.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
      expect(copyLinkBtn).not.toBeNull();
      await act(async () => {
        copyLinkBtn?.click();
      });

      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedUrl = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(copiedUrl).toMatch(/\/podcast$/);
      expect(copiedUrl).not.toContain('token=');
      expect(copiedUrl).not.toContain('secret-personal-token-xyz');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('enables canonical /podcast.xml subscriptions on StaticDemoDataSource and hides dynamic kind filters', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const staticSiteConfig = KinloomSiteConfigSchema.parse({
      site: {
        id: 'demo',
        title: 'Lincoln & Todd Family Archive',
        familyName: 'Lincoln & Todd',
        gedcomSourceName: 'KINLOOM_DEMO',
        tagline: 'Test archive',
        canonicalUrl: 'https://archive.example.org/kinloom/demo',
      },
    });
    const staticDs = new StaticDemoDataSource('/kinloom/demo/');

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={staticSiteConfig}
          dataSource={staticDs}
          initialBundle={makeBundle('public')}
        >
          <SubscribePodcastModal open={true} onClose={() => {}} />
        </ArchiveDataProvider>
      );
    });

    const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.querySelector('[data-testid="podcast-static-unsupported"]')).toBeNull();
    expect(modal?.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

    const input = modal?.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input?.value).toBe('https://archive.example.org/kinloom/demo/podcast.xml');

    const appLink = Array.from(modal?.querySelectorAll('a') ?? []).find((a) =>
      a.textContent?.includes('Open in Podcast App')
    );
    expect(appLink?.getAttribute('href')).toBe('podcast://archive.example.org/kinloom/demo/podcast.xml');
    expect(modal?.querySelector('[data-testid="qr-code-disclosure"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('groups Episode Categories in a semantic fieldset with hint, locks the final checked category, and announces blocked toggles via StatusAnnouncer', async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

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
      getPodcastToken: vi.fn(),
    };

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={dataSource}
            initialBundle={makeBundle('public')}
          >
            <SubscribePodcastModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      const modal = document.querySelector('[data-testid="subscribe-podcast-modal"]')!;
      const fieldset = modal.querySelector('fieldset');
      expect(fieldset).not.toBeNull();
      expect(fieldset?.querySelector('legend')?.textContent).toBe('Episode Categories');
      expect(fieldset?.getAttribute('aria-describedby')).toBeNull();

      // StatusAnnouncer is persistently mounted before any interaction
      const statusRegion = modal.querySelector('[role="status"][aria-live="polite"][aria-atomic="true"]');
      expect(statusRegion).not.toBeNull();
      expect(statusRegion?.textContent).toBe('');

      const checkboxes = Array.from(fieldset!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
      expect(checkboxes).toHaveLength(4);

      // Uncheck 3 of 4 so only Biographies remains checked
      await act(async () => {
        checkboxes[1]!.click();
        checkboxes[2]!.click();
        checkboxes[3]!.click();
      });

      expect(checkboxes[0]!.checked).toBe(true);
      expect(checkboxes[0]!.disabled).toBe(false);
      expect(checkboxes[0]!.getAttribute('aria-disabled')).toBe('true');
      expect(checkboxes[0]!.closest('label')?.getAttribute('data-locked')).toBe('true');
      expect(checkboxes[1]!.getAttribute('aria-disabled')).toBeNull();
      expect(checkboxes[1]!.closest('label')?.getAttribute('data-locked')).toBeNull();

      // First blocked click keeps checkbox checked and announces via live region + visible output
      await act(async () => {
        checkboxes[0]!.click();
      });
      expect(checkboxes[0]!.checked).toBe(true);
      expect(statusRegion?.textContent).toBe('At least one category must stay selected.');
      expect(modal.querySelector('output')?.textContent).toBe('At least one category must stay selected.');

      // Repeated blocked click flushes and re-announces on next animation frame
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
      expect(modal.querySelector('output')?.textContent).toBe('At least one category must stay selected.');

      // Checking a second category unlocks the first checkbox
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
  });

  it('shows public personal-link notice for signed-in users on public archives and hides untokenized URL on load failure', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const getPodcastToken = vi
      .fn()
      .mockResolvedValueOnce({
        token: 'v1.pub-pod',
        feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.pub-pod',
        podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=v1.pub-pod',
        archive_mode: 'public' as const,
      })
      .mockRejectedValueOnce(new Error('Token service unavailable'));

    const session = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'alex@example.org',
      role: 'viewer' as const,
    };

    try {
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
              getPodcastToken,
            }}
            initialBundle={makeBundle('public')}
            session={session}
          >
            <SubscribePodcastModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')?.textContent).toContain(
        'Public archive (personal link): living relatives are always excluded.'
      );

      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={{
              async loadArchive() {
                return { bundle: makeBundle('private'), etag: null, notModified: false };
              },
              async loadReadings() {
                return null;
              },
              getPodcastToken,
            }}
            initialBundle={makeBundle('private')}
            session={session}
          >
            <SubscribePodcastModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });

      expect(document.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe(
        'Subscription link unavailable. Close and reopen this dialog to try again.'
      );

      // Cancel button inside inline rotation confirmation restores Replace Link without rotating
      const rotatePodcastToken = vi.fn();
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={SITE_CONFIG}
            dataSource={{
              async loadArchive() {
                return { bundle: makeBundle('private'), etag: null, notModified: false };
              },
              async loadReadings() {
                return null;
              },
              getPodcastToken: vi.fn().mockResolvedValue({
                token: 'v1.priv',
                feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=v1.priv',
                podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=v1.priv',
                archive_mode: 'private' as const,
              }),
              rotatePodcastToken,
            }}
            initialBundle={makeBundle('private')}
            session={session}
          >
            <SubscribePodcastModal open={true} onClose={() => {}} />
          </ArchiveDataProvider>
        );
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-link-btn"]')?.click();
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="podcast-rotate-cancel-btn"]')?.click();
      });
      expect(rotatePodcastToken).not.toHaveBeenCalled();
      expect(document.querySelector('[data-testid="podcast-rotate-link-btn"]')).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('uses native share on coarse-pointer public mobile and falls back to ShareInviteModal when unsupported', async () => {
    const origMatchMedia = window.matchMedia;
    const origShare = navigator.share;
    const origCanShare = navigator.canShare;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: true,
        media: '(pointer: coarse)',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onClose = vi.fn();

    try {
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
              getPodcastToken: vi.fn(),
            }}
            initialBundle={makeBundle('public')}
          >
            <SubscribePodcastModal open={true} onClose={onClose} />
          </ArchiveDataProvider>
        );
      });

      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="podcast-share-page-btn"]')?.click();
      });
      expect(shareMock).toHaveBeenCalledTimes(1);

      // Closing from ShareInviteModal when native share is unavailable calls parent onClose
      Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="podcast-share-page-btn"]')?.click();
      });
      const closeShareBtn = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Close share dialog"]'
      );
      expect(closeShareBtn).not.toBeNull();
      await act(async () => {
        closeShareBtn?.click();
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
      Object.defineProperty(navigator, 'share', { configurable: true, value: origShare });
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: origCanShare });
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});

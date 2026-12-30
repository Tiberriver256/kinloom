/** @vitest-environment jsdom */
import {
  compileArchive,
  PWA_CLEAR_SHARE_INTAKE_MESSAGE,
  PWA_SHARE_INTAKE_TTL_MS,
  parseKinloomConfig,
} from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShareIntakeRecord } from '../../browser/shareIntakeStore.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { KinloomApp } from '../../KinloomApp.js';
import { TopBarAccountMenu, type TopBarAccountMenuProps } from '../topBar/TopBarAccountMenu.js';
import { MediaUploaderModal } from '../wiki/MediaUploaderModal.js';
import {
  deriveInitialShareCaption,
  formatSharedFileKindLabel,
  formatSharedFileSize,
  ShareTargetIntakeModal,
} from './ShareTargetIntakeModal.js';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderNode(node: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(node);
  });
  return container;
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  vi.restoreAllMocks();
});

function makeConfig() {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

function makeBundle() {
  const config = makeConfig();
  return compileArchive({
    siteConfig: config,
    mode: 'public',
    people: [
      {
        id: 'p1',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1902',
        death_edtf: '1978',
        portrait_url: null,
      },
    ],
    places: [],
    events: [],
    sources: [],
    kinship: [],
  }).bundle;
}

function makeAccountMenuProps(overrides: Partial<TopBarAccountMenuProps> = {}): TopBarAccountMenuProps {
  return {
    disclosureMenuId: 'test-account-menu',
    accountDropdownRef: { current: null },
    pathname: '/',
    isSignedInMember: true,
    isInviteViewer: false,
    showInviteSignIn: false,
    canShowTopBarShare: true,
    isShareableSubpage: false,
    memberLabel: 'Alex Garcia',
    session: {
      authenticated: true,
      principal_kind: 'user',
      role: 'editor',
      email: 'alex@example.com',
      displayName: 'Alex Garcia',
    },
    capabilities: {
      canEdit: true,
      canUploadMedia: true,
      canManageSite: false,
      hasRevisionHistory: false,
      hasTalk: false,
    },
    hasLogout: true,
    signingOut: false,
    hasOnboarding: false,
    navPluginRoutes: [],
    preference: 'system',
    systemTheme: 'light',
    setPreference: vi.fn(),
    onCloseAccount: vi.fn(),
    onOpenShareModal: vi.fn(),
    onTopBarShare: vi.fn(),
    onOpenSignIn: vi.fn(),
    onOpenSources: vi.fn(),
    onOpenGuide: vi.fn(),
    onOpenChecklist: vi.fn(),
    onOpenShortcuts: vi.fn(),
    onResetOnboarding: vi.fn(),
    onLogout: vi.fn(),
    ...overrides,
  };
}

const SignOutTrigger: React.FC = () => {
  const { signOut } = useArchiveData();
  return (
    <button type="button" data-testid="trigger-signout" onClick={signOut}>
      Trigger Sign Out
    </button>
  );
};

describe('TopBarAccountMenu install affordance and sign-out share intake purge', () => {
  it('renders Install App for native mode, Add to Home Screen for ios mode, and hides both in hidden mode', () => {
    const config = makeConfig();
    const bundle = makeBundle();
    const onInstallApp = vi.fn();
    const onCloseAccount = vi.fn();

    const domNative = renderNode(
      <MemoryRouter>
        <ArchiveProvider siteConfig={config} initialBundle={bundle}>
          <TopBarAccountMenu
            {...makeAccountMenuProps({
              pwaInstallMode: 'native',
              onInstallApp,
              onCloseAccount,
            })}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const nativeBtn = domNative.querySelector<HTMLButtonElement>('[data-testid="account-menu-install-app"]');
    expect(nativeBtn?.textContent).toContain('Install App');
    act(() => {
      nativeBtn?.click();
    });
    expect(onCloseAccount).toHaveBeenCalledTimes(1);
    expect(onInstallApp).toHaveBeenCalledTimes(1);

    act(() => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={config} initialBundle={bundle}>
            <TopBarAccountMenu
              {...makeAccountMenuProps({
                pwaInstallMode: 'ios',
                onInstallApp,
                onCloseAccount,
              })}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    const iosBtn = domNative.querySelector<HTMLButtonElement>('[data-testid="account-menu-install-app"]');
    expect(iosBtn?.textContent).toContain('Add to Home Screen');

    act(() => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={config} initialBundle={bundle}>
            <TopBarAccountMenu
              {...makeAccountMenuProps({
                pwaInstallMode: 'hidden',
                onInstallApp,
                onCloseAccount,
              })}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    expect(domNative.querySelector('[data-testid="account-menu-install-app"]')).toBeNull();
  });

  it('awaits kinloom-share-intake purge once via AuthCapableArchiveDataProvider before calling dataSource.logout', async () => {
    const config = makeConfig();
    const bundle = makeBundle();
    const callOrder: string[] = [];
    const postMessage = vi.fn(() => {
      callOrder.push('clearShareIntake');
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: { postMessage },
        getRegistration: vi.fn(),
      },
    });
    const logout = vi.fn(async () => {
      callOrder.push('logout');
    });

    const dom = renderNode(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={config}
          initialBundle={bundle}
          dataSource={{
            loadArchive: async () => ({ bundle, etag: null, notModified: false }),
            loadReadings: async () => null,
            loadPronunciations: async () => undefined,
            logout,
          }}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'editor',
            email: 'alex@example.com',
            displayName: 'Alex Garcia',
          }}
        >
          <SignOutTrigger />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const triggerBtn = dom.querySelector<HTMLButtonElement>('[data-testid="trigger-signout"]');
    expect(triggerBtn).toBeTruthy();

    await act(async () => {
      triggerBtn?.click();
      await vi.waitFor(() => {
        expect(logout).toHaveBeenCalledTimes(1);
      });
    });

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: PWA_CLEAR_SHARE_INTAKE_MESSAGE });
    expect(logout).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['clearShareIntake', 'logout']);
  });
});

describe('MediaUploaderModal pre-fill and ShareTargetIntakeModal handoff', () => {
  it('pre-populates MediaUploaderModal with initialFile, initialCaption, and inferred archival kind', () => {
    const config = makeConfig();
    const bundle = makeBundle();
    const audioFile = new File([new Uint8Array(4096)], 'sidney-interview.mp3', { type: 'audio/mpeg' });

    const dom = renderNode(
      <MemoryRouter>
        <ArchiveProvider siteConfig={config} initialBundle={bundle}>
          <MediaUploaderModal
            open={true}
            initialFile={audioFile}
            initialCaption="Sidney Jones oral history, 1974"
            onClose={vi.fn()}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const attached = dom.querySelector('[data-testid="media-uploader-selected-file"]');
    expect(attached?.textContent).toContain('sidney-interview.mp3');
    const captionInput = Array.from(dom.querySelectorAll<HTMLInputElement>('input[type="text"]')).find(
      (input) => input.value === 'Sidney Jones oral history, 1974'
    );
    expect(captionInput).toBeTruthy();
    const submitBtn = dom.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(submitBtn?.disabled).toBe(false);
  });

  it('renders ShareTargetIntakeModal preview with h2 heading, editable caption, and archive upload action', () => {
    const photo = new File([new Uint8Array(2400)], 'grandma-porch-1954.jpg', { type: 'image/jpeg' });
    const onUploadToArchive = vi.fn();

    const dom = renderNode(
      <ShareTargetIntakeModal
        open={true}
        intakeResult={{
          status: 'ready',
          payload: {
            title: 'Grandma on the porch, 1954',
            text: '',
            url: '',
            files: [photo],
          },
        }}
        canUploadArchive={true}
        isSignedInMember={true}
        needsSignIn={false}
        onClose={vi.fn()}
        onUploadToArchive={onUploadToArchive}
      />
    );

    expect(dom.querySelector('h1')).toBeNull();
    expect(dom.querySelector('h2')?.textContent).toBe('Shared with Kinloom');
    expect(dom.textContent).toContain('grandma-porch-1954.jpg');
    expect(dom.textContent).toContain('JPEG Photo');
    expect(dom.textContent).toContain(
      'Temporary handoff is cleared from browser storage as soon as this dialog opens. Closing or reloading discards this file.'
    );

    const uploadBtn = dom.querySelector<HTMLButtonElement>('[data-testid="share-intake-upload-archive"]');
    expect(uploadBtn?.textContent).toContain('Upload to Family Archive');
    expect(dom.querySelector('[data-testid="share-intake-add-recipe"]')).toBeNull();

    act(() => {
      uploadBtn?.click();
    });
    expect(onUploadToArchive).toHaveBeenCalledWith(photo, 'Grandma on the porch, 1954');
  });

  it('shows read-only permission message and hides upload button for signed-in viewers and static archives', () => {
    const photo = new File([new Uint8Array(1024)], 'porch.jpg', { type: 'image/jpeg' });
    const readyResult = {
      status: 'ready' as const,
      payload: { title: 'Porch', text: '', url: '', files: [photo] },
    };

    const dom = renderNode(
      <ShareTargetIntakeModal
        open={true}
        intakeResult={readyResult}
        canUploadArchive={false}
        isSignedInMember={true}
        needsSignIn={false}
        onClose={vi.fn()}
        onUploadToArchive={vi.fn()}
      />
    );

    expect(dom.querySelector('[data-testid="share-intake-upload-archive"]')).toBeNull();
    expect(dom.querySelector('[data-testid="share-intake-readonly-status"]')?.textContent).toContain(
      'read-only access'
    );
    expect(dom.querySelector('[data-testid="share-intake-readonly-status"]')?.textContent).toContain(
      'archive administrator'
    );
    expect(dom.querySelector('[data-testid="share-intake-readonly-status"]')?.textContent).not.toContain(
      'archive steward'
    );

    const onRequestSignIn = vi.fn();
    act(() => {
      root?.render(
        <ShareTargetIntakeModal
          open={true}
          intakeResult={readyResult}
          canUploadArchive={false}
          isSignedInMember={false}
          needsSignIn={true}
          onClose={vi.fn()}
          onRequestSignIn={onRequestSignIn}
          onUploadToArchive={vi.fn()}
        />
      );
    });
    expect(dom.textContent).toContain('Sign In to Upload');
    expect(dom.textContent).toContain(
      'Signing in reloads this page, so share or choose this file again after you sign in.'
    );

    act(() => {
      root?.render(
        <ShareTargetIntakeModal
          open={true}
          intakeResult={readyResult}
          canUploadArchive={false}
          isSignedInMember={false}
          needsSignIn={false}
          onClose={vi.fn()}
          onUploadToArchive={vi.fn()}
        />
      );
    });

    expect(dom.querySelector('[data-testid="share-intake-upload-archive"]')).toBeNull();
    expect(dom.querySelector('[data-testid="share-intake-readonly-status"]')?.textContent).toContain(
      'does not accept direct file uploads'
    );
  });

  it('consumes /share-target?handoff=<token> in KinloomApp, deletes the IndexedDB record, and opens MediaUploaderModal pre-filled', async () => {
    const now = Date.now();
    const photo = new File([new Uint8Array(1024)], 'family-reunion.webp', { type: 'image/webp' });
    const records = new Map<string, ShareIntakeRecord>([
      [
        'handoff-42',
        {
          token: 'handoff-42',
          createdAt: now,
          expiresAt: now + PWA_SHARE_INTAKE_TTL_MS,
          title: 'Alder reunion picnic',
          text: '',
          url: '',
          files: [photo],
        },
      ],
    ]);

    const mockIndexedDb = {
      open: vi.fn(() => {
        const req: {
          result?: unknown;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
        } = {};
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: vi.fn(),
          close: vi.fn(),
          transaction: () => {
            const tx: {
              objectStore: () => unknown;
              oncomplete?: () => void;
            } = {
              objectStore: () => ({
                get: (key: string) => {
                  const getReq: { result?: ShareIntakeRecord | undefined; onsuccess?: () => void } = {};
                  queueMicrotask(() => {
                    getReq.result = records.get(key);
                    getReq.onsuccess?.();
                    queueMicrotask(() => tx.oncomplete?.());
                  });
                  return getReq;
                },
                delete: (key: string) => {
                  records.delete(key);
                },
                openCursor: () => {
                  const cursorReq: { result?: unknown; onsuccess?: () => void } = {};
                  queueMicrotask(() => {
                    cursorReq.result = null;
                    cursorReq.onsuccess?.();
                  });
                  return cursorReq;
                },
              }),
            };
            return tx;
          },
        };
        req.result = db;
        queueMicrotask(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      }),
    };
    const originalIdb = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: mockIndexedDb,
    });

    try {
      const config = makeConfig();
      const bundle = makeBundle();
      const dom = renderNode(
        <KinloomApp
          siteConfig={config}
          initialBundle={bundle}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'editor',
            email: 'alex@example.com',
            displayName: 'Alex Garcia',
          }}
          capabilities={{ canEdit: true, canUploadMedia: true }}
          initialEntries={['/share-target?handoff=handoff-42']}
        />
      );

      // Flush lazy route & IndexedDB microtasks.
      for (let i = 0; i < 6; i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 10));
        });
      }

      expect(records.size).toBe(0);
      expect(dom.querySelector('[data-testid="share-target-intake-modal"]')).not.toBeNull();
      expect(dom.textContent).toContain('family-reunion.webp');

      const uploadBtn = dom.querySelector<HTMLButtonElement>('[data-testid="share-intake-upload-archive"]');
      await act(async () => {
        uploadBtn?.click();
        await new Promise((r) => setTimeout(r, 20));
      });

      const attached = dom.querySelector('[data-testid="media-uploader-selected-file"]');
      expect(attached?.textContent).toContain('family-reunion.webp');
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: originalIdb,
      });
    }
  });

  it('covers ShareTargetIntakeModal helpers, non-image badges, loading state, and all fallback recovery notices', () => {
    expect(formatSharedFileSize(-1)).toBe('0 B');
    expect(formatSharedFileSize(500)).toBe('500 B');
    expect(formatSharedFileSize(2048)).toBe('2.0 KB');
    expect(formatSharedFileSize(150 * 1024)).toBe('150 KB');
    expect(formatSharedFileSize(3 * 1024 * 1024)).toBe('3.0 MB');

    const png = new File([new Uint8Array(10)], 'photo.png', { type: 'image/png' });
    const webp = new File([new Uint8Array(10)], 'photo.webp', { type: 'image/webp' });
    const pdf = new File([new Uint8Array(10)], 'deed_1890.pdf', { type: 'application/pdf' });
    const vid = new File([new Uint8Array(10)], 'clip.mp4', { type: 'video/mp4' });
    const aud = new File([new Uint8Array(10)], 'memo.mp3', { type: 'audio/mpeg' });
    const bin = new File([new Uint8Array(10)], 'raw.bin', { type: 'application/octet-stream' });

    expect(formatSharedFileKindLabel(png)).toBe('PNG Photo');
    expect(formatSharedFileKindLabel(webp)).toBe('WebP Photo');
    expect(formatSharedFileKindLabel(pdf)).toBe('PDF Document');
    expect(formatSharedFileKindLabel(vid)).toBe('Video');
    expect(formatSharedFileKindLabel(aud)).toBe('Audio');
    expect(formatSharedFileKindLabel(bin)).toBe('File');

    expect(deriveInitialShareCaption(null)).toBe('');
    expect(
      deriveInitialShareCaption({
        status: 'ready',
        payload: { title: '', text: 'Family recollection', url: '', files: [pdf] },
      })
    ).toBe('Family recollection');
    expect(
      deriveInitialShareCaption({
        status: 'ready',
        payload: { title: '', text: '', url: '', files: [pdf] },
      })
    ).toBe('deed 1890');
    expect(
      deriveInitialShareCaption({
        status: 'ready',
        payload: { title: '', text: '', url: '', files: [] },
      })
    ).toBe('');

    const onUpload = vi.fn();
    const dom = renderNode(
      <ShareTargetIntakeModal
        open={false}
        intakeResult={null}
        canUploadArchive={true}
        needsSignIn={false}
        onClose={vi.fn()}
        onUploadToArchive={onUpload}
      />
    );
    expect(dom.querySelector('[data-testid="share-target-intake-modal"]')).toBeNull();

    act(() => {
      root?.render(
        <ShareTargetIntakeModal
          open={true}
          intakeResult={null}
          loading={true}
          canUploadArchive={true}
          needsSignIn={false}
          onClose={vi.fn()}
          onUploadToArchive={onUpload}
        />
      );
    });
    expect(dom.textContent).toContain('Preparing shared file…');

    for (const file of [pdf, vid, aud, bin]) {
      act(() => {
        root?.render(
          <ShareTargetIntakeModal
            open={true}
            intakeResult={{
              status: 'ready',
              payload: { title: '', text: '', url: '', files: [file, png] },
            }}
            canUploadArchive={true}
            needsSignIn={false}
            onClose={vi.fn()}
            onUploadToArchive={onUpload}
          />
        );
      });
      expect(dom.textContent).toContain('+1 more');
    }

    const fallbackResults = [
      { status: 'expired' as const },
      {
        status: 'too_large' as const,
        fileName: 'huge.mp4',
        fileSize: 20_000_000,
        maxUploadBytes: 15_000_000,
      },
      { status: 'too_large' as const, maxUploadBytes: 15_000_000 },
      { status: 'server_fallback' as const },
      { status: 'missing' as const },
      { status: 'unavailable' as const },
    ];
    for (const res of fallbackResults) {
      act(() => {
        root?.render(
          <ShareTargetIntakeModal
            open={true}
            intakeResult={res}
            canUploadArchive={true}
            needsSignIn={false}
            onClose={vi.fn()}
            onUploadToArchive={onUpload}
          />
        );
      });
      const fallbackUploadBtn = dom.querySelector<HTMLButtonElement>(
        'button[class*="share-intake-btn-primary"]'
      );
      expect(fallbackUploadBtn).not.toBeNull();
      act(() => {
        fallbackUploadBtn?.click();
      });
    }
    expect(onUpload).toHaveBeenCalledWith(null, '');
  });
});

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
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { KinloomApp } from '../../KinloomApp.js';
import { createRecipesUiPlugin } from '../../plugins/recipesPlugin.js';
import { TopBarAccountMenu, type TopBarAccountMenuProps } from '../topBar/TopBarAccountMenu.js';
import { MediaUploaderModal } from '../wiki/MediaUploaderModal.js';
import { ShareTargetIntakeModal } from './ShareTargetIntakeModal.js';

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

  it('purges kinloom-share-intake via CLEAR_SHARE_INTAKE before completing Sign Out', () => {
    const config = makeConfig();
    const bundle = makeBundle();
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: { postMessage },
        getRegistration: vi.fn(),
      },
    });
    const onLogout = vi.fn();

    const dom = renderNode(
      <MemoryRouter>
        <ArchiveProvider siteConfig={config} initialBundle={bundle}>
          <TopBarAccountMenu {...makeAccountMenuProps({ onLogout })} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const signOutBtn = Array.from(dom.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Sign Out'
    );
    expect(signOutBtn).toBeTruthy();

    act(() => {
      signOutBtn?.click();
    });

    expect(postMessage).toHaveBeenCalledWith({ type: PWA_CLEAR_SHARE_INTAKE_MESSAGE });
    expect(onLogout).toHaveBeenCalledTimes(1);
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

  it('renders ShareTargetIntakeModal preview, editable caption, and archive/recipe actions', () => {
    const photo = new File([new Uint8Array(2400)], 'grandma-porch-1954.jpg', { type: 'image/jpeg' });
    const onUploadToArchive = vi.fn();
    const onAddToRecipe = vi.fn();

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
        canAddRecipe={true}
        needsSignIn={false}
        onClose={vi.fn()}
        onUploadToArchive={onUploadToArchive}
        onAddToRecipe={onAddToRecipe}
      />
    );

    expect(dom.textContent).toContain('Shared with Kinloom');
    expect(dom.textContent).toContain('grandma-porch-1954.jpg');
    expect(dom.textContent).toContain('JPEG Photo');
    expect(dom.textContent).toContain('Temporary handoff clears automatically after upload or sign-out.');

    const uploadBtn = dom.querySelector<HTMLButtonElement>('[data-testid="share-intake-upload-archive"]');
    const recipeBtn = dom.querySelector<HTMLButtonElement>('[data-testid="share-intake-add-recipe"]');
    expect(uploadBtn?.textContent).toContain('Upload to Family Archive');
    expect(recipeBtn?.textContent).toContain('Add to Family Recipe');

    act(() => {
      uploadBtn?.click();
    });
    expect(onUploadToArchive).toHaveBeenCalledWith(photo, 'Grandma on the porch, 1954');

    act(() => {
      recipeBtn?.click();
    });
    expect(onAddToRecipe).toHaveBeenCalledWith(photo, 'Grandma on the porch, 1954');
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
          plugins={[createRecipesUiPlugin({ staticRecipes: [] })]}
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
});

import {
  type ArchiveBundle,
  type ArchiveDataSource,
  compileArchive,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StaticDemoDataSource } from '../adapters/staticDemoDataSource.js';
import {
  type ArchiveCapabilities,
  ArchiveDataProvider,
  type ArchiveSession,
} from '../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import { KinloomApp } from '../KinloomApp.js';
import {
  AI_CLIENT_GUIDES,
  getAiClientGuides,
  resolveAiAssistantEndpointUrl,
} from '../lib/aiOnboardingModel.js';
import { AiAssistantsPage } from './AiAssistantsPage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BASE_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Example Family Archive',
    familyName: 'Example',
    gedcomSourceName: 'EXAMPLE_ARCHIVE',
  },
});

const EMPTY_BUNDLE: ArchiveBundle = compileArchive({
  siteConfig: BASE_SITE_CONFIG,
  people: [],
  places: [],
  events: [],
  sources: [],
  narratives: [],
  media: [],
  kinship: [],
  mode: 'public',
}).bundle;

let mountNode: HTMLDivElement | null = null;
let mountedRoot: Root | null = null;
const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function restoreClipboard(): void {
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
}

async function renderAiAssistantsPage(options: {
  readonly title: string;
  readonly capabilities: Partial<ArchiveCapabilities>;
  readonly session?: ArchiveSession | null;
  readonly dataSource?: ArchiveDataSource;
  readonly basename?: string;
  readonly initialEntries?: string[];
}): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mountNode = container;
  const root = createRoot(container);
  mountedRoot = root;

  const siteConfig = {
    ...BASE_SITE_CONFIG,
    site: {
      ...BASE_SITE_CONFIG.site,
      title: options.title,
    },
  };

  const session: ArchiveSession | null =
    options.session !== undefined
      ? options.session
      : {
          authenticated: true,
          principal_kind: 'user',
          role: options.capabilities.canManageSite ? 'admin' : 'viewer',
        };

  await act(async () => {
    root.render(
      <MemoryRouter basename={options.basename ?? '/'} initialEntries={options.initialEntries ?? ['/']}>
        <ArchiveDataProvider
          siteConfig={siteConfig}
          initialBundle={EMPTY_BUNDLE}
          dataSource={options.dataSource}
          session={session}
          capabilities={{
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            canManageSite: false,
            canReadArchive: true,
            ...options.capabilities,
          }}
        >
          <ArchiveUiProvider>
            <AiAssistantsPage />
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
  });

  return container;
}

async function unmountCurrent(): Promise<void> {
  if (mountedRoot) {
    const rootToUnmount = mountedRoot;
    mountedRoot = null;
    await act(async () => {
      rootToUnmount.unmount();
    });
  }
  if (mountNode) {
    mountNode.remove();
    mountNode = null;
  }
}

afterEach(async () => {
  if (mountedRoot) {
    const rootToUnmount = mountedRoot;
    mountedRoot = null;
    await act(async () => {
      rootToUnmount.unmount();
    });
  }
  if (mountNode) {
    mountNode.remove();
    mountNode = null;
  }
  restoreClipboard();
  vi.restoreAllMocks();
});

describe('AiAssistantsPage & aiOnboardingModel', () => {
  it('resolves endpoint URLs cleanly with fallback and adapts Meta Muse & Gemini CLI copy per auth mode', () => {
    expect(resolveAiAssistantEndpointUrl('https://mcp.example.org/mcp', 'https://a.example')).toBe(
      'https://mcp.example.org/mcp'
    );
    expect(resolveAiAssistantEndpointUrl(undefined, 'https://alder.example.com/')).toBe(
      'https://alder.example.com/mcp'
    );
    expect(AI_CLIENT_GUIDES.map((g) => g.id)).toEqual(['claude', 'chatgpt', 'grok', 'muse', 'gemini']);

    const museBearer = getAiClientGuides('bearer').find((g) => g.id === 'muse');
    expect(
      museBearer?.chatPastePrompt?.('Oakwood Archive', 'https://oakwood.example.com/mcp', 'bearer')
    ).toContain('Auth: Bearer token');

    const musePublic = getAiClientGuides('public_anonymous').find((g) => g.id === 'muse');
    expect(
      musePublic?.chatPastePrompt?.('Oakwood Archive', 'https://oakwood.example.com/mcp', 'public_anonymous')
    ).toContain('Auth: None');

    const museOauth = getAiClientGuides('oauth').find((g) => g.id === 'muse');
    expect(
      museOauth?.chatPastePrompt?.('Oakwood Archive', 'https://oakwood.example.com/mcp', 'oauth')
    ).toContain('Auth: OAuth');
    expect(museOauth?.steps.join(' ')).toContain('Client ID');
    expect(museOauth?.steps.join(' ')).toContain('"meta-muse"');
    expect(museOauth?.steps.join(' ')).toContain('normal Kinloom archive account');
    expect(museBearer?.steps.join(' ')).not.toContain('meta-muse');
    expect(musePublic?.steps.join(' ')).not.toContain('meta-muse');

    const geminiOauth = getAiClientGuides('oauth').find((g) => g.id === 'gemini');
    expect(geminiOauth?.steps.join(' ')).toContain('OAuth sign-in');
  });

  it('renders shared archive shell and gates Admin → Plugins & Publishing strictly to admins', async () => {
    const adminContainer = await renderAiAssistantsPage({
      title: 'Alder Family Archive',
      capabilities: { hasMcp: false, canManageSite: true },
      session: { authenticated: true, principal_kind: 'user', role: 'admin' },
    });
    expect(adminContainer.querySelectorAll('main#main-content')).toHaveLength(1);
    expect(adminContainer.querySelector('main#main-content')?.getAttribute('tabindex')).toBe('-1');
    expect(adminContainer.querySelectorAll('header')).toHaveLength(1);
    expect(adminContainer.querySelector('nav')).not.toBeNull();
    expect(adminContainer.querySelectorAll('footer')).toHaveLength(1);
    expect(adminContainer.querySelectorAll('a.skip-to-content, a[href="#main-content"]')).toHaveLength(1);
    expect(adminContainer.textContent).not.toContain('← Back to');
    const adminPluginsLink = adminContainer.querySelector<HTMLAnchorElement>('a[href="/admin?tab=plugins"]');
    expect(adminPluginsLink).not.toBeNull();
    expect(adminPluginsLink?.textContent).toBe('Admin → Plugins & Publishing');
    expect(document.title).toContain('Alder Family Archive');
    expect(adminContainer.textContent).toMatch(/not currently enabled/i);
    expect(adminContainer.querySelector('[role="tablist"]')).toBeNull();
    await unmountCurrent();

    const nonAdminCases: ReadonlyArray<{
      readonly label: string;
      readonly session: ArchiveSession | null;
      readonly capabilities: Partial<ArchiveCapabilities>;
      readonly dataSource?: ArchiveDataSource;
    }> = [
      {
        label: 'viewer',
        session: { authenticated: true, principal_kind: 'user', role: 'viewer' },
        capabilities: { hasMcp: false, canManageSite: false },
      },
      {
        label: 'editor',
        session: { authenticated: true, principal_kind: 'user', role: 'editor' },
        capabilities: { hasMcp: false, canEdit: true, canManageSite: false },
      },
      {
        label: 'anonymous',
        session: { authenticated: false, principal_kind: 'anonymous' },
        capabilities: { hasMcp: false, canManageSite: false },
      },
      {
        label: 'invite_viewer',
        session: { authenticated: false, principal_kind: 'invite_viewer', role: 'viewer' },
        capabilities: { hasMcp: false, canManageSite: false },
      },
      {
        label: 'static demo',
        dataSource: new StaticDemoDataSource('/'),
        session: null,
        capabilities: { hasMcp: false, canManageSite: false },
      },
      {
        label: 'mismatched canManageSite with editor role',
        session: { authenticated: true, principal_kind: 'user', role: 'editor' },
        capabilities: { hasMcp: false, canManageSite: true },
      },
      {
        label: 'mismatched canManageSite with unauthenticated session',
        session: { authenticated: false, principal_kind: 'anonymous' },
        capabilities: { hasMcp: false, canManageSite: true },
      },
    ];

    for (const testCase of nonAdminCases) {
      const container = await renderAiAssistantsPage({
        title: 'Alder Family Archive',
        session: testCase.session,
        capabilities: testCase.capabilities,
        ...(testCase.dataSource ? { dataSource: testCase.dataSource } : {}),
      });
      expect(
        container.querySelector('a[href*="/admin"]'),
        `${testCase.label} must not see any /admin link`
      ).toBeNull();
      expect(container.textContent).not.toContain('Admin → Plugins & Publishing');
      expect(container.textContent).toContain('Site administrators can enable this in archive settings.');
      await unmountCurrent();
    }

    // Also verify bearer token admin link refuses non-admin role even if canManageSite is true.
    const bearerEditorContainer = await renderAiAssistantsPage({
      title: 'Alder Family Archive',
      session: { authenticated: true, principal_kind: 'user', role: 'editor' },
      capabilities: { hasMcp: true, mcpAuthMode: 'bearer', canManageSite: true },
    });
    expect(bearerEditorContainer.querySelector('a[href*="/admin"]')).toBeNull();
    expect(bearerEditorContainer.textContent).not.toContain('Admin → Agent & Backup Tokens');
    expect(bearerEditorContainer.textContent).toContain(
      'Ask your archive administrator for a read-only token.'
    );
  });

  it('prefixes admin links with router basename for subpath deployments', async () => {
    const disabledContainer = await renderAiAssistantsPage({
      title: 'Alder Family Archive',
      basename: '/kinloom',
      initialEntries: ['/kinloom/ai-assistants'],
      session: { authenticated: true, principal_kind: 'user', role: 'admin' },
      capabilities: { hasMcp: false, canManageSite: true },
    });
    expect(disabledContainer.querySelector('a[href="/kinloom/admin?tab=plugins"]')).not.toBeNull();
    expect(disabledContainer.querySelector('a[href="/admin?tab=plugins"]')).toBeNull();
    await unmountCurrent();

    const bearerContainer = await renderAiAssistantsPage({
      title: 'Alder Family Archive',
      basename: '/kinloom',
      initialEntries: ['/kinloom/ai-assistants'],
      session: { authenticated: true, principal_kind: 'user', role: 'admin' },
      capabilities: { hasMcp: true, mcpAuthMode: 'bearer', canManageSite: true },
    });
    expect(bearerContainer.querySelector('a[href="/kinloom/admin"]')).not.toBeNull();
    expect(bearerContainer.querySelector('a[href="/admin"]')).toBeNull();
  });

  it('keeps /ai-assistants behind PrivateArchiveGate when unauthenticated and avoids duplicate landmarks when unlocked', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    mountNode = container;
    const root = createRoot(container);
    mountedRoot = root;

    const privateDataSource: ArchiveDataSource = {
      loadArchive: async () => {
        throw new Error('Authentication required');
      },
      loadReadings: async () => null,
      requestMagicLink: async () => ({ sent: true }),
    };

    const waitForDomCondition = async (predicate: () => boolean, label: string): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (predicate()) {
          return;
        }
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }
      if (predicate()) {
        return;
      }
      throw new Error(`Timed out waiting for ${label}`);
    };

    await act(async () => {
      root.render(
        <KinloomApp
          key="gated-ai"
          siteConfig={BASE_SITE_CONFIG}
          initialBundle={null}
          dataSource={privateDataSource}
          session={{ authenticated: false, principal_kind: 'anonymous' }}
          initialEntries={['/ai-assistants']}
        />
      );
    });
    await waitForDomCondition(
      () => /private family archive/i.test(container.textContent ?? ''),
      'PrivateArchiveGate on /ai-assistants'
    );

    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelector('footer nav')).toBeNull();
    expect(container.querySelector('a[href*="/admin"]')).toBeNull();
    expect(container.querySelector('button[aria-label*="Search"]')).toBeNull();
    expect(container.textContent).not.toContain('Use This Archive with an AI Assistant');

    await act(async () => {
      root.render(
        <KinloomApp
          key="unlocked-ai"
          siteConfig={BASE_SITE_CONFIG}
          initialBundle={EMPTY_BUNDLE}
          session={{ authenticated: true, principal_kind: 'user', role: 'viewer' }}
          capabilities={{ hasMcp: false, canManageSite: false }}
          initialEntries={['/ai-assistants']}
        />
      );
    });
    await waitForDomCondition(
      () =>
        container.querySelectorAll('header').length === 1 &&
        container.querySelectorAll('main#main-content').length === 1 &&
        container.querySelectorAll('footer').length === 1,
      'unlocked /ai-assistants landmarks'
    );

    expect(container.querySelectorAll('header')).toHaveLength(1);
    expect(container.querySelectorAll('main#main-content')).toHaveLength(1);
    expect(container.querySelectorAll('footer')).toHaveLength(1);
    expect(container.querySelectorAll('a[href="#main-content"]')).toHaveLength(1);
    expect(container.querySelector('a[href*="/admin"]')).toBeNull();
  });

  it('renders Bearer token instructions accurately when mcpAuthMode is bearer', async () => {
    const container = await renderAiAssistantsPage({
      title: 'Oakwood Family Archive',
      capabilities: {
        hasMcp: true,
        mcpEndpointUrl: 'https://oakwood.example.com/mcp',
        mcpAuthMode: 'bearer',
        canManageSite: true,
      },
    });

    expect(container.textContent).toContain('https://oakwood.example.com/mcp');
    expect(container.textContent).toContain('read_backup');
    expect(container.textContent).toContain('Admin → Agent & Backup Tokens');

    const codeEl = container.querySelector('code[tabindex="0"]');
    expect(codeEl?.getAttribute('aria-label')).toBeTruthy();

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const museTab = tabs.find((b) => b.textContent?.trim() === 'Meta Muse');
    act(() => {
      museTab?.click();
    });
    expect(container.textContent).toContain('Auth: Bearer token');
    expect(container.textContent).not.toContain('Auth: OAuth');
    expect(container.textContent).not.toContain('meta-muse');

    const geminiTab = tabs.find((b) => b.textContent?.trim() === 'Gemini (CLI)');
    act(() => {
      geminiTab?.click();
    });
    expect(container.textContent).toContain('"httpUrl": "https://oakwood.example.com/mcp"');
    expect(container.textContent).toContain('Bearer <PASTE_KLM_TOKEN>');
    const preEl = container.querySelector('pre[tabindex="0"]');
    expect(preEl?.getAttribute('aria-label')).toContain('Gemini (CLI)');
  });

  it('renders oauth and public_anonymous callouts and Meta Muse Client ID hint', async () => {
    const container = await renderAiAssistantsPage({
      title: 'Example Family Archive',
      capabilities: {
        hasMcp: true,
        mcpEndpointUrl: 'https://archive.example.com/mcp',
        mcpAuthMode: 'oauth',
        canManageSite: false,
      },
    });

    expect(container.textContent).toContain('https://archive.example.com/mcp');
    expect(container.textContent).not.toContain('Access token required');
    expect(container.textContent).toContain('Archive sign-in required:');

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const museTab = tabs.find((b) => b.textContent?.trim() === 'Meta Muse');
    act(() => {
      museTab?.click();
    });

    const stepText = Array.from(container.querySelectorAll('ol li'))
      .map((item) => item.textContent ?? '')
      .join(' ');
    expect(stepText).toContain('Client ID');
    expect(stepText).toContain('"meta-muse"');
    expect(stepText).toContain('no Client Secret is needed');
    expect(container.textContent).toContain('Auth: OAuth');

    await act(async () => {
      mountedRoot?.unmount();
    });
    mountedRoot = null;
    mountNode?.remove();
    mountNode = null;

    const publicContainer = await renderAiAssistantsPage({
      title: 'Open Archive',
      capabilities: {
        hasMcp: true,
        mcpAuthMode: 'public_anonymous',
      },
    });
    expect(publicContainer.textContent).toContain('Open public archive:');
  });

  it('supports WAI-ARIA keyboard tab navigation and announces copy success/failure via live status region', async () => {
    let shouldFailCopy = false;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {
          if (shouldFailCopy) {
            throw new Error('denied');
          }
        }),
      },
    });

    const container = await renderAiAssistantsPage({
      title: 'Keyboard Archive',
      capabilities: { hasMcp: true, mcpAuthMode: 'oauth' },
    });

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs[0]?.tabIndex).toBe(0);
    expect(tabs[1]?.tabIndex).toBe(-1);

    const initialPanel = container.querySelector('[role="tabpanel"]');
    expect(initialPanel?.getAttribute('aria-labelledby')).toBe(tabs[0]?.id);
    expect(tabs[0]?.getAttribute('aria-controls')).toBe(initialPanel?.id);

    // ArrowRight moves to ChatGPT
    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.tabIndex).toBe(0);
    expect(document.activeElement).toBe(tabs[1]);

    // End moves to Gemini (CLI)
    await act(async () => {
      tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(tabs[4]?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[4]);

    // Home moves back to Claude
    await act(async () => {
      tabs[4]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[0]);

    // ArrowLeft wraps to Gemini (CLI)
    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(tabs[4]?.getAttribute('aria-selected')).toBe('true');

    // Copy success announces in live region and resets on tab switch
    const copyBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Copy Address'
    );
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    const statusRegion = container.querySelector('[role="status"][aria-live="polite"]');
    expect(statusRegion?.textContent).toContain('Archive connection address copied');
    expect(copyBtn?.textContent?.trim()).toBe('Copied');

    // Switching tabs resets copied state
    await act(async () => {
      tabs[0]?.click();
    });
    expect(copyBtn?.textContent?.trim()).toBe('Copy Address');

    // Copy failure announces error in live region
    shouldFailCopy = true;
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(statusRegion?.textContent).toContain('Could not copy to clipboard');
  });
});

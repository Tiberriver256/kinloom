import { type ArchiveBundle, compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ArchiveCapabilities, ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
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

  await act(async () => {
    root.render(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={siteConfig}
          initialBundle={EMPTY_BUNDLE}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: options.capabilities.canManageSite ? 'admin' : 'viewer',
          }}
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

  it('shows a calm disabled message when capabilities.hasMcp is false and sets landmark + document.title', async () => {
    const container = await renderAiAssistantsPage({
      title: 'Alder Family Archive',
      capabilities: { hasMcp: false },
    });
    const main = container.querySelector('main#main-content');
    expect(main).not.toBeNull();
    expect(main?.getAttribute('tabindex')).toBe('-1');
    expect(container.querySelector('header')).not.toBeNull();
    expect(container.querySelector('nav')).not.toBeNull();
    expect(container.querySelector('footer')).not.toBeNull();
    expect(container.textContent).not.toContain('← Back to');
    const adminPluginsLink = container.querySelector<HTMLAnchorElement>('a[href="/admin?tab=plugins"]');
    expect(adminPluginsLink).not.toBeNull();
    expect(adminPluginsLink?.textContent).toBe('Admin → Plugins & Publishing');
    expect(document.title).toContain('Alder Family Archive');
    expect(container.textContent).toMatch(/not currently enabled/i);
    expect(container.querySelector('[role="tablist"]')).toBeNull();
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

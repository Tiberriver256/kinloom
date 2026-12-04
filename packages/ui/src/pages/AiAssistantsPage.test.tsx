import { type ArchiveBundle, compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { type ArchiveCapabilities, ArchiveDataProvider } from '../context/ArchiveDataContext.js';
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
          <AiAssistantsPage />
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
});

describe('AiAssistantsPage & aiOnboardingModel', () => {
  it('resolves endpoint URLs cleanly with fallback and adapts Meta Muse auth line per mode', () => {
    expect(resolveAiAssistantEndpointUrl('https://mcp.example.org/mcp', 'https://a.example')).toBe(
      'https://mcp.example.org/mcp'
    );
    expect(resolveAiAssistantEndpointUrl(undefined, 'https://stout.familyloom.org/')).toBe(
      'https://stout.familyloom.org/mcp'
    );
    expect(AI_CLIENT_GUIDES.map((g) => g.id)).toEqual(['claude', 'chatgpt', 'grok', 'muse', 'gemini']);

    const museBearer = getAiClientGuides('bearer').find((g) => g.id === 'muse');
    expect(
      museBearer?.chatPastePrompt?.('Rairdon Archive', 'https://rairdon.example/mcp', 'bearer')
    ).toContain('Auth: Bearer token');

    const musePublic = getAiClientGuides('public_anonymous').find((g) => g.id === 'muse');
    expect(
      musePublic?.chatPastePrompt?.('Rairdon Archive', 'https://rairdon.example/mcp', 'public_anonymous')
    ).toContain('Auth: None');

    const museOauth = getAiClientGuides('oauth').find((g) => g.id === 'muse');
    expect(museOauth?.chatPastePrompt?.('Rairdon Archive', 'https://rairdon.example/mcp', 'oauth')).toContain(
      'Auth: OAuth'
    );
    expect(museOauth?.steps.join(' ')).toContain('Client ID');
    expect(museOauth?.steps.join(' ')).toContain('meta-muse');
    expect(museBearer?.steps.join(' ')).not.toContain('meta-muse');
    expect(musePublic?.steps.join(' ')).not.toContain('meta-muse');
  });

  it('shows a calm disabled message when capabilities.hasMcp is false', async () => {
    const container = await renderAiAssistantsPage({
      title: 'Stout Family Archive',
      capabilities: { hasMcp: false },
    });
    expect(container.textContent).toMatch(/not currently enabled/i);
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });

  it('renders Bearer token instructions accurately when mcpAuthMode is bearer', async () => {
    const container = await renderAiAssistantsPage({
      title: 'Rairdon Family Archive',
      capabilities: {
        hasMcp: true,
        mcpEndpointUrl: 'https://rairdon.familyloom.org/mcp',
        mcpAuthMode: 'bearer',
        canManageSite: true,
      },
    });

    expect(container.textContent).toContain('https://rairdon.familyloom.org/mcp');
    expect(container.textContent).toContain('read_backup');
    expect(container.textContent).toContain('Admin → Agent & Backup Tokens');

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
    expect(container.textContent).toContain('"httpUrl": "https://rairdon.familyloom.org/mcp"');
    expect(container.textContent).toContain('Bearer <PASTE_KLM_TOKEN>');
  });

  it('renders the Meta Muse Client ID hint when mcpAuthMode is oauth', async () => {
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

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const museTab = tabs.find((b) => b.textContent?.trim() === 'Meta Muse');
    act(() => {
      museTab?.click();
    });

    const stepText = Array.from(container.querySelectorAll('ol li'))
      .map((item) => item.textContent ?? '')
      .join(' ');
    expect(stepText).toContain('Client ID');
    expect(stepText).toContain('meta-muse');
    expect(stepText).toContain('no Client Secret is needed');
    expect(container.textContent).toContain('Auth: OAuth');
  });
});

/** @vitest-environment jsdom */
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  type ArchiveBundle,
  type ArchiveMcpAuthMode,
  compileArchive,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import {
  type AiClientGuideId,
  getAiClientGuides,
  resolveAiAssistantEndpointUrl,
} from '../lib/aiOnboardingModel.js';
import { AiAssistantsPage } from './AiAssistantsPage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HEGEL_UI_SETTINGS = {
  database: hegel.Database.disabled,
  derandomize: true,
  testCases: 30,
} as const;

const CLIENT_IDS: readonly AiClientGuideId[] = ['claude', 'chatgpt', 'grok', 'muse', 'gemini'];

const AUTH_MODES: readonly (ArchiveMcpAuthMode | undefined)[] = [
  'oauth',
  'bearer',
  'public_anonymous',
  undefined,
];

const ARCHIVE_TITLES = [
  'Alder Family Archive',
  'Cedar Creek Chronicles',
  'Maple Grove Heritage',
  '',
] as const;

const CUSTOM_ENDPOINTS = [
  undefined,
  'https://archive.example.com/mcp',
  'https://history.example.org/mcp',
  '   ',
] as const;

type UiAction =
  | { readonly kind: 'select_tab'; readonly client: AiClientGuideId }
  | { readonly kind: 'copy_address' }
  | { readonly kind: 'copy_message' }
  | { readonly kind: 'copy_cli' }
  | { readonly kind: 'advance_timer' };

const ALL_UI_ACTIONS: readonly UiAction[] = [
  ...CLIENT_IDS.map((client): UiAction => ({ kind: 'select_tab', client })),
  { kind: 'copy_address' },
  { kind: 'copy_message' },
  { kind: 'copy_cli' },
  { kind: 'advance_timer' },
];

const uiActionGen = gs.sampledFrom([...ALL_UI_ACTIONS]);

const BASE_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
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

interface ModelState {
  selectedClient: AiClientGuideId;
  copiedTarget: 'url' | 'message' | 'cli' | null;
  lastCopiedPayload: string | null;
}

function getButtonByText(container: HTMLElement, labels: readonly string[]): HTMLButtonElement | null {
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
  return buttons.find((btn) => labels.includes(btn.textContent?.trim() ?? '')) ?? null;
}

function assertDomMatchesModel(params: {
  readonly container: HTMLElement;
  readonly model: ModelState;
  readonly archiveTitle: string;
  readonly endpointUrl: string;
  readonly effectiveAuthMode: ArchiveMcpAuthMode;
  readonly canManageSite: boolean;
}): void {
  const { container, model, archiveTitle, endpointUrl, effectiveAuthMode, canManageSite } = params;
  const guides = getAiClientGuides(effectiveAuthMode);
  const expectedGuide = guides.find((g) => g.id === model.selectedClient);
  expect(expectedGuide).toBeDefined();
  if (!expectedGuide) return;

  const displayedCode = container.querySelector('section[aria-label="Archive connection address"] code');
  expect(displayedCode?.textContent).toBe(endpointUrl);

  const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  expect(tabs).toHaveLength(CLIENT_IDS.length);
  for (let i = 0; i < guides.length; i += 1) {
    const tab = tabs[i];
    const guide = guides[i];
    const isSelected = guide?.id === model.selectedClient;
    expect(tab?.textContent?.trim()).toBe(guide?.name);
    expect(tab?.getAttribute('aria-selected')).toBe(isSelected ? 'true' : 'false');
    expect(tab?.tabIndex).toBe(isSelected ? 0 : -1);
    expect(tab?.getAttribute('aria-controls')).toBe(`ai-client-panel-${guide?.id}`);
  }

  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]');
  expect(panel?.id).toBe(`ai-client-panel-${expectedGuide.id}`);
  expect(panel?.getAttribute('aria-labelledby')).toBe(`ai-client-tab-${expectedGuide.id}`);

  const stepText = Array.from(panel?.querySelectorAll('ol li') ?? [])
    .map((li) => li.textContent ?? '')
    .join(' ');
  const expectMetaMuseClientIdHint = effectiveAuthMode === 'oauth' && model.selectedClient === 'muse';
  expect(stepText.includes('meta-muse')).toBe(expectMetaMuseClientIdHint);
  expect(stepText.includes('Client ID')).toBe(expectMetaMuseClientIdHint);

  const copyAddrBtn = getButtonByText(container, ['Copy Address', 'Copied']);
  expect(copyAddrBtn?.textContent?.trim()).toBe(model.copiedTarget === 'url' ? 'Copied' : 'Copy Address');

  const expectedChatMessage =
    expectedGuide.chatPastePrompt?.(archiveTitle, endpointUrl, effectiveAuthMode) ?? null;
  const copyMsgBtn = getButtonByText(container, ['Copy Setup Message', 'Copied Setup Message']);
  if (expectedChatMessage !== null) {
    expect(copyMsgBtn?.textContent?.trim()).toBe(
      model.copiedTarget === 'message' ? 'Copied Setup Message' : 'Copy Setup Message'
    );
    expect(panel?.textContent).toContain(expectedChatMessage);
  } else {
    expect(copyMsgBtn).toBeNull();
  }

  const expectedCliSnippet = expectedGuide.cliSnippet?.(archiveTitle, endpointUrl, effectiveAuthMode) ?? null;
  const copyCliBtn = getButtonByText(container, ['Copy JSON Config', 'Copied JSON Config']);
  if (expectedCliSnippet !== null) {
    expect(copyCliBtn?.textContent?.trim()).toBe(
      model.copiedTarget === 'cli' ? 'Copied JSON Config' : 'Copy JSON Config'
    );
    expect(panel?.textContent).toContain(expectedCliSnippet);
  } else {
    expect(copyCliBtn).toBeNull();
  }

  const pageText = container.textContent ?? '';
  if (effectiveAuthMode === 'bearer') {
    expect(pageText).toContain('Access token required:');
    expect(pageText.includes('Admin → Agent & Backup Tokens')).toBe(canManageSite);
  } else {
    expect(pageText).not.toContain('Access token required:');
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AiAssistantsPage model-based UI Hegel tests', () => {
  it('matches the reference UI state machine across randomized configurations, tabs, clipboard writes, and timer resets', async () => {
    await hegel.testAsync(async (tc) => {
      vi.useFakeTimers();
      const rawTitle = tc.draw(gs.sampledFrom([...ARCHIVE_TITLES]));
      const hasMcp = tc.draw(gs.booleans());
      const rawAuthMode = tc.draw(gs.sampledFrom([...AUTH_MODES]));
      const canManageSite = tc.draw(gs.booleans());
      const rawEndpointUrl = tc.draw(gs.sampledFrom([...CUSTOM_ENDPOINTS]));
      const clipboardWorks = tc.draw(gs.booleans());
      const actions = tc.draw(gs.arrays(uiActionGen, { minSize: 4, maxSize: 12 }));

      const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const copiedPayloads: string[] = [];
      const writeTextMock = vi.fn(async (text: string) => {
        if (!clipboardWorks) {
          throw new Error('Clipboard permission denied');
        }
        copiedPayloads.push(text);
      });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextMock },
      });

      const siteConfig = {
        ...BASE_SITE_CONFIG,
        site: {
          ...BASE_SITE_CONFIG.site,
          title: rawTitle,
        },
      };
      const expectedTitle = rawTitle || 'Family Archive';
      const effectiveAuthMode: ArchiveMcpAuthMode = rawAuthMode ?? 'bearer';
      const expectedEndpointUrl = resolveAiAssistantEndpointUrl(rawEndpointUrl, window.location.origin);

      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <MemoryRouter>
              <ArchiveDataProvider
                siteConfig={siteConfig}
                initialBundle={EMPTY_BUNDLE}
                session={{
                  authenticated: true,
                  principal_kind: 'user',
                  role: canManageSite ? 'admin' : 'viewer',
                }}
                capabilities={{
                  canEdit: false,
                  canUploadMedia: false,
                  hasRevisionHistory: false,
                  hasTalk: false,
                  canManageSite,
                  canReadArchive: true,
                  hasMcp,
                  ...(rawEndpointUrl !== undefined ? { mcpEndpointUrl: rawEndpointUrl } : {}),
                  ...(rawAuthMode !== undefined ? { mcpAuthMode: rawAuthMode } : {}),
                }}
              >
                <ArchiveUiProvider>
                  <AiAssistantsPage />
                </ArchiveUiProvider>
              </ArchiveDataProvider>
            </MemoryRouter>
          );
        });

        expect(container.querySelectorAll('header')).toHaveLength(1);
        expect(container.querySelector('nav')).not.toBeNull();
        expect(container.querySelectorAll('footer')).toHaveLength(1);
        expect(container.textContent).toContain('Privacy guarantee:');

        if (!hasMcp) {
          expect(container.textContent).toContain('not currently enabled');
          const adminPluginsLink = container.querySelector<HTMLAnchorElement>('a[href="/admin?tab=plugins"]');
          if (canManageSite) {
            expect(adminPluginsLink).not.toBeNull();
            expect(adminPluginsLink?.textContent).toBe('Admin → Plugins & Publishing');
          } else {
            expect(adminPluginsLink).toBeNull();
            expect(container.querySelector('a[href*="/admin"]')).toBeNull();
          }
          expect(container.querySelector('[role="tablist"]')).toBeNull();
          expect(container.querySelector('[role="tabpanel"]')).toBeNull();
          expect(getButtonByText(container, ['Copy Address', 'Copied'])).toBeNull();
          return;
        }

        const model: ModelState = {
          selectedClient: 'claude',
          copiedTarget: null,
          lastCopiedPayload: null,
        };

        assertDomMatchesModel({
          container,
          model,
          archiveTitle: expectedTitle,
          endpointUrl: expectedEndpointUrl,
          effectiveAuthMode,
          canManageSite,
        });

        const guides = getAiClientGuides(effectiveAuthMode);

        for (const action of actions) {
          const activeGuide = guides.find((g) => g.id === model.selectedClient) ?? guides[0];
          if (!activeGuide) continue;

          if (action.kind === 'select_tab') {
            const targetGuide = guides.find((g) => g.id === action.client);
            const tab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
              (btn) => btn.textContent?.trim() === targetGuide?.name
            );
            expect(tab).toBeDefined();
            await act(async () => {
              tab?.click();
            });
            model.selectedClient = action.client;
            model.copiedTarget = null;
          } else if (action.kind === 'copy_address') {
            const btn = getButtonByText(container, ['Copy Address', 'Copied']);
            expect(btn).not.toBeNull();
            await act(async () => {
              btn?.click();
              await Promise.resolve();
            });
            if (clipboardWorks) {
              model.copiedTarget = 'url';
              model.lastCopiedPayload = expectedEndpointUrl;
              expect(copiedPayloads.at(-1)).toBe(expectedEndpointUrl);
            }
          } else if (action.kind === 'copy_message') {
            const expectedText =
              activeGuide.chatPastePrompt?.(expectedTitle, expectedEndpointUrl, effectiveAuthMode) ?? null;
            const btn = getButtonByText(container, ['Copy Setup Message', 'Copied Setup Message']);
            if (expectedText !== null) {
              expect(btn).not.toBeNull();
              await act(async () => {
                btn?.click();
                await Promise.resolve();
              });
              if (clipboardWorks) {
                model.copiedTarget = 'message';
                model.lastCopiedPayload = expectedText;
                expect(copiedPayloads.at(-1)).toBe(expectedText);
                if (model.selectedClient === 'muse') {
                  const expectedAuthLine =
                    effectiveAuthMode === 'oauth'
                      ? 'Auth: OAuth'
                      : effectiveAuthMode === 'bearer'
                        ? 'Auth: Bearer token'
                        : 'Auth: None';
                  expect(expectedText).toContain(expectedAuthLine);
                }
              }
            } else {
              expect(btn).toBeNull();
            }
          } else if (action.kind === 'copy_cli') {
            const expectedText =
              activeGuide.cliSnippet?.(expectedTitle, expectedEndpointUrl, effectiveAuthMode) ?? null;
            const btn = getButtonByText(container, ['Copy JSON Config', 'Copied JSON Config']);
            if (expectedText !== null) {
              expect(btn).not.toBeNull();
              await act(async () => {
                btn?.click();
                await Promise.resolve();
              });
              if (clipboardWorks) {
                model.copiedTarget = 'cli';
                model.lastCopiedPayload = expectedText;
                expect(copiedPayloads.at(-1)).toBe(expectedText);
                const parsed = JSON.parse(expectedText) as {
                  mcpServers: Record<string, { httpUrl: string; headers?: { Authorization?: string } }>;
                };
                const entry = Object.values(parsed.mcpServers)[0];
                expect(entry?.httpUrl).toBe(expectedEndpointUrl);
                expect(Boolean(entry?.headers?.Authorization)).toBe(effectiveAuthMode === 'bearer');
              }
            } else {
              expect(btn).toBeNull();
            }
          } else if (action.kind === 'advance_timer') {
            await act(async () => {
              vi.advanceTimersByTime(2000);
            });
            model.copiedTarget = null;
          }

          assertDomMatchesModel({
            container,
            model,
            archiveTitle: expectedTitle,
            endpointUrl: expectedEndpointUrl,
            effectiveAuthMode,
            canManageSite,
          });
        }
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
        if (originalClipboardDescriptor) {
          Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
        } else {
          Reflect.deleteProperty(navigator, 'clipboard');
        }
        vi.useRealTimers();
      }
    }, HEGEL_UI_SETTINGS);
  });
});

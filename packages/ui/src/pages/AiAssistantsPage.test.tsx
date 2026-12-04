import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_CLIENT_GUIDES, resolveAiAssistantEndpointUrl } from '../lib/aiOnboardingModel.js';
import { AiAssistantsPage } from './AiAssistantsPage.js';

const mockUseArchiveData = vi.fn();

vi.mock('../context/ArchiveDataContext.js', () => ({
  useArchiveData: () => mockUseArchiveData(),
}));

let mountNode: HTMLDivElement | null = null;

function renderIntoDom(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mountNode = container;
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return container;
}

afterEach(() => {
  if (mountNode) {
    mountNode.remove();
    mountNode = null;
  }
});

describe('AiAssistantsPage & aiOnboardingModel', () => {
  it('resolves endpoint URLs cleanly with fallback', () => {
    expect(resolveAiAssistantEndpointUrl('https://mcp.example.org/mcp', 'https://a.example')).toBe(
      'https://mcp.example.org/mcp'
    );
    expect(resolveAiAssistantEndpointUrl(undefined, 'https://stout.familyloom.org/')).toBe(
      'https://stout.familyloom.org/mcp'
    );
    expect(AI_CLIENT_GUIDES.map((g) => g.id)).toEqual(['claude', 'chatgpt', 'grok', 'muse', 'gemini']);
  });

  it('shows a calm disabled message when capabilities.hasMcp is false', () => {
    mockUseArchiveData.mockReturnValue({
      siteConfig: { site: { title: 'Stout Family Archive' } },
      capabilities: { hasMcp: false },
    });
    const container = renderIntoDom(
      <MemoryRouter>
        <AiAssistantsPage />
      </MemoryRouter>
    );
    expect(container.textContent).toMatch(/not currently enabled/i);
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });

  it('renders plain-English setup steps for all 5 AI clients when capabilities.hasMcp is true', () => {
    mockUseArchiveData.mockReturnValue({
      siteConfig: { site: { title: 'Stout Family Archive' } },
      capabilities: {
        hasMcp: true,
        mcpEndpointUrl: 'https://stout.familyloom.org/mcp',
      },
    });
    const container = renderIntoDom(
      <MemoryRouter>
        <AiAssistantsPage />
      </MemoryRouter>
    );

    expect(container.textContent).toContain('https://stout.familyloom.org/mcp');
    expect(container.textContent).toMatch(/Only deceased historical records are shared/i);

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const museTab = tabs.find((b) => b.textContent?.trim() === 'Meta Muse');
    expect(museTab).toBeDefined();
    act(() => {
      museTab?.click();
    });
    expect(container.textContent).toContain('Copy Setup Message');
    expect(container.textContent).toContain('Create a Custom Connector');

    const geminiTab = tabs.find((b) => b.textContent?.trim() === 'Gemini (CLI)');
    expect(geminiTab).toBeDefined();
    act(() => {
      geminiTab?.click();
    });
    expect(container.textContent).toContain('"httpUrl": "https://stout.familyloom.org/mcp"');
  });
});

/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, createContext, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { useParams } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { KinloomApp } from '../KinloomApp.js';
import { createBookPublishingPlugin, createStaticBookPublishingClient } from './bookPublishingPlugin.js';
import { createNarrativeAudioPlugin } from './narrativeAudioPlugin.js';
import {
  KinloomPluginProvider,
  PluginProvidersPortalHost,
  usePluginPortalRegistry,
} from './PluginContext.js';
import type { KinloomUiPlugin } from './types.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Async Hydration Test Archive',
    familyName: 'Hydration Test Family',
    gedcomSourceName: 'ASYNC_HYDRATION_TEST',
  },
});

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_ada',
      slug: 'ada-lovelace',
      full_name: 'Ada Lovelace',
      given_name: 'Ada',
      surname: 'Lovelace',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1815-12-10',
      death_edtf: '1852-11-27',
      portrait_url: null,
    },
    {
      id: 'p_charles',
      slug: 'charles-babbage',
      full_name: 'Charles Babbage',
      given_name: 'Charles',
      surname: 'Babbage',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1791-12-26',
      death_edtf: '1871-10-18',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [
    {
      id: 'nar_ada_bio',
      slug: 'ada-biography',
      title: 'Biography of Ada Lovelace',
      kind: 'biography',
      subject_person_id: 'p_ada',
      person_ids: ['p_ada'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      body_md: 'Ada Lovelace wrote the first published algorithm for the Analytical Engine.',
      extensions: {
        narrative_audio: {
          file: '/audio/ada-bio.mp3',
          duration_seconds: 120,
          story_voice: 'Charon',
        },
      },
    },
  ],
});

const EMPTY_READINGS = { version: 1 as const, documents: {}, event_page_map: {} };

function createMockBookClient() {
  return createStaticBookPublishingClient({
    baseUrl: '/',
    fetchImpl: async () => new Response(null, { status: 404 }),
  });
}

const DemoParamContext = createContext<string>('missing');

const DemoParamProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <DemoParamContext.Provider value="hydrated-provider-value">{children}</DemoParamContext.Provider>
);

const DemoParamRoutePage: React.FC = () => {
  const { itemId } = useParams<{ itemId: string }>();
  const ctxVal = useContext(DemoParamContext);
  return (
    <main data-testid="param-plugin-page">
      {itemId}:{ctxVal}
    </main>
  );
};

const WrapModeProbe: React.FC = () => {
  const registry = usePluginPortalRegistry();
  return <div data-testid="wrap-mode-probe">{registry === null ? 'null' : 'present'}</div>;
};

interface DeferredGate {
  resolved: boolean;
  promise: Promise<void>;
  resolve: () => void;
}

function createDeferredGate(): DeferredGate {
  let resolveFn: () => void = () => {};
  const gate: DeferredGate = {
    resolved: false,
    promise: new Promise<void>((resolve) => {
      resolveFn = () => {
        gate.resolved = true;
        resolve();
      };
    }),
    resolve: () => resolveFn(),
  };
  return gate;
}

let activeRouteGate: DeferredGate | null = null;
const SuspendingRoutePage: React.FC = () => {
  if (activeRouteGate && !activeRouteGate.resolved) {
    throw activeRouteGate.promise;
  }
  return <main data-testid="resolved-suspending-route">Loaded lazy plugin route</main>;
};

let activeSlotGate: DeferredGate | null = null;
const SuspendingSlotWidget: React.FC = () => {
  if (activeSlotGate && !activeSlotGate.resolved) {
    throw activeSlotGate.promise;
  }
  return <div data-testid="resolved-suspending-slot">Slot hydrated</div>;
};

const ThrowingPluginProvider: React.FC<{ children: React.ReactNode }> = () => {
  throw new Error('Plugin provider crashed');
};

describe('Async plugin hydration and portal provider hosting', () => {
  it('shows RouteLoading while pluginsPending is true and renders /books without flashing NotFoundPage', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[]}
            pluginsPending={true}
            initialEntries={['/books']}
          />
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.textContent).toContain('Loading archival view…');
      expect(container.textContent).not.toContain('Page Not Found');

      const bookPlugin = createBookPublishingPlugin({ client: createMockBookClient() });
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[bookPlugin]}
            pluginsPending={false}
            initialEntries={['/books']}
          />
        );
        await new Promise((r) => setTimeout(r, 50));
      });

      expect(container.textContent).not.toContain('Page Not Found');
      expect(container.textContent).toContain('Family Book');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('renders NotFoundPage for unknown routes after pluginsPending clears', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[]}
            pluginsPending={true}
            initialEntries={['/nonexistent-route']}
          />
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.textContent).toContain('Loading archival view…');
      expect(container.textContent).not.toContain('Page Not Found');

      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[]}
            pluginsPending={false}
            initialEntries={['/nonexistent-route']}
          />
        );
      });

      for (let i = 0; i < 20 && !container.textContent?.includes('Page Not Found'); i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 25));
        });
      }

      expect(container.textContent).toContain('Page Not Found');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('preserves active page DOM and state without remounting when narrativeAudioPlugin and bookPublishingPlugin hydrate', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[]}
            pluginsPending={true}
            initialEntries={['/']}
          />
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      const mainBefore = container.querySelector('main');
      const filterInputBefore = container.querySelector<HTMLInputElement>('input[type="search"], input');
      expect(mainBefore).not.toBeNull();
      expect(filterInputBefore).not.toBeNull();

      if (filterInputBefore) {
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter?.call(filterInputBefore, 'Ada');
          filterInputBefore.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(filterInputBefore.value).toBe('Ada');
      }

      const audioPlugin = createNarrativeAudioPlugin();
      const bookPlugin = createBookPublishingPlugin({ client: createMockBookClient() });

      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[audioPlugin, bookPlugin]}
            pluginsPending={false}
            initialEntries={['/']}
          />
        );
        await new Promise((r) => setTimeout(r, 50));
      });

      const mainAfter = container.querySelector('main');
      const filterInputAfter = container.querySelector<HTMLInputElement>('input[type="search"], input');
      expect(mainAfter).toBe(mainBefore);
      expect(filterInputAfter).toBe(filterInputBefore);
      expect(filterInputAfter?.value).toBe('Ada');

      // Both deferred plugin providers and slots hydrated cleanly.
      expect(container.querySelector('audio')).not.toBeNull();
      expect(container.querySelector('a[href="/books"]')).not.toBeNull();
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('passes route params and plugin provider context to portaled plugin routes and fragment slots', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    const paramPlugin: KinloomUiPlugin = {
      id: 'param-portal-plugin',
      name: 'Param Portal Plugin',
      provider: DemoParamProvider,
      routes: [
        {
          path: '/custom-items/:itemId',
          pageTitle: 'Custom Item',
          component: DemoParamRoutePage,
        },
      ],
      slots: {
        topBarMobileMenu: () => (
          <li data-testid="mobile-fragment-item">
            <a href="/custom-items/42">Custom Item Link</a>
          </li>
        ),
      },
    };

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[paramPlugin]}
            pluginsPending={false}
            initialEntries={['/custom-items/heirloom-42']}
          />
        );
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(container.querySelector('[data-testid="param-plugin-page"]')?.textContent).toBe(
        'heirloom-42:hydrated-provider-value'
      );
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('keeps default wrap mode backward-compatible when KinloomPluginProvider is used standalone', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomPluginProvider plugins={[]}>
            <WrapModeProbe />
            <PluginProvidersPortalHost />
          </KinloomPluginProvider>
        );
      });

      expect(container.querySelector('[data-testid="wrap-mode-probe"]')?.textContent).toBe('null');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('renders RouteLoading for a suspending portaled plugin route and resolves cleanly', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const gate = createDeferredGate();
    activeRouteGate = gate;

    const lazyRoutePlugin: KinloomUiPlugin = {
      id: 'suspending-route-plugin',
      name: 'Suspending Route Plugin',
      routes: [
        {
          path: '/suspending-plugin-route',
          pageTitle: 'Suspending Plugin Route',
          component: SuspendingRoutePage,
        },
      ],
    };

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[lazyRoutePlugin]}
            pluginsPending={false}
            initialEntries={['/suspending-plugin-route']}
          />
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.textContent).toContain('Loading archival view…');
      expect(container.querySelector('[data-testid="archive-recovery-card"]')).toBeNull();

      await act(async () => {
        gate.resolve();
        await gate.promise;
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.querySelector('[data-testid="resolved-suspending-route"]')?.textContent).toBe(
        'Loaded lazy plugin route'
      );
    } finally {
      activeRouteGate = null;
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('isolates a suspending portaled plugin slot without crashing or unmounting the active page', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const gate = createDeferredGate();
    activeSlotGate = gate;

    const lazySlotPlugin: KinloomUiPlugin = {
      id: 'suspending-slot-plugin',
      name: 'Suspending Slot Plugin',
      slots: {
        appShell: () => <SuspendingSlotWidget />,
      },
    };

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[lazySlotPlugin]}
            pluginsPending={false}
            initialEntries={['/']}
          />
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.querySelector('main')).not.toBeNull();
      expect(container.querySelector('[data-testid="archive-recovery-card"]')).toBeNull();
      expect(container.querySelector('[data-testid="resolved-suspending-slot"]')).toBeNull();

      await act(async () => {
        gate.resolve();
        await gate.promise;
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.querySelector('[data-testid="resolved-suspending-slot"]')?.textContent).toBe(
        'Slot hydrated'
      );
    } finally {
      activeSlotGate = null;
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('catches errors thrown by a plugin provider inside PluginProvidersPortalHost via AppErrorBoundary', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const crashingPlugin: KinloomUiPlugin = {
      id: 'crashing-provider-plugin',
      name: 'Crashing Provider Plugin',
      provider: ThrowingPluginProvider,
    };

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={EMPTY_READINGS}
            plugins={[crashingPlugin]}
            pluginsPending={false}
            initialEntries={['/']}
          />
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      // The host AppErrorBoundary isolates the plugin provider crash without unmounting the main archive route.
      expect(container.querySelector('[data-testid="archive-recovery-card"]')).not.toBeNull();
      expect(container.textContent).toContain('Plugin provider crashed');
      expect(container.querySelector('main#main-content')).not.toBeNull();
    } finally {
      consoleErrorSpy.mockRestore();
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});

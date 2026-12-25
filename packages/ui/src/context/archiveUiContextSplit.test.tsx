/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, ReadingsBundle } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceCitationTag } from '../components/atoms/SourceCitationTag.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { MilestoneStoryCard } from '../components/MilestoneStoryCard.js';
import * as useExplorerTopBarStateModule from '../components/topBar/useExplorerTopBarState.js';
import { PersonPage } from '../pages/PersonPage.js';
import * as usePersonTimelineSyncModule from '../pages/person/usePersonTimelineSync.js';
import { ArchiveDataProvider } from './ArchiveDataContext.js';
import {
  type ArchiveUiActionsValue,
  type ArchiveUiContextValue,
  ArchiveUiProvider,
  useArchiveActiveYear,
  useArchiveUi,
  useArchiveUiActions,
  useArchiveUiState,
  useOptionalArchiveUi,
  useOptionalArchiveUiActions,
  useOptionalArchiveUiState,
} from './ArchiveUiContext.js';
import { OnboardingProvider } from './OnboardingContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'UI_SPLIT_TEST',
  },
});

const MULTI_YEAR_EVENTS = Array.from({ length: 10 }, (_, idx) => {
  const year = 1880 + idx * 5;
  return {
    id: `evt_${idx}`,
    title: `Milestone ${idx + 1} in ${year}`,
    scope: 'personal' as const,
    event_kind: 'point_event' as const,
    category: 'residence' as const,
    edtf_date: `${year}-06-15`,
    summary: `Lived in Harbor Town in ${year}.`,
    place_id: 'plc_harbor',
    participants: [{ person_id: 'per_sidney', role: 'principal' as const }],
    sources: [{ source_id: 'src_census', confidence: 'high' as const }],
  };
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1880-04-12',
      death_edtf: '1952-09-01',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine',
      place_type: 'town',
      parent_id: null,
      lat: 44.1,
      lng: -69.1,
    },
  ],
  events: MULTI_YEAR_EVENTS,
  sources: [
    {
      id: 'src_census',
      source_type: 'census',
      citation: '1900 Synthetic Census, Harbor Town, p. 12.',
    },
  ],
  kinship: [],
});

const EMPTY_READINGS: ReadingsBundle = {
  version: 1,
  documents: {},
  event_page_map: {},
};

const ShellStateObserver: React.FC<{ readonly onRender: () => void }> = ({ onRender }) => {
  const state = useArchiveUiState();
  onRender();
  return <span data-testid="shell-search-open">{String(state.searchOpen)}</span>;
};

const OnboardingStateObserver: React.FC<{ readonly onRender: () => void }> = ({ onRender }) => {
  const state = useOptionalArchiveUiState();
  onRender();
  return <span data-testid="onboarding-reader">{state?.sourceReader?.sourceId ?? 'none'}</span>;
};

const ActionsObserver: React.FC<{
  readonly onCapture: (actions: ArchiveUiActionsValue) => void;
}> = ({ onCapture }) => {
  const actions = useArchiveUiActions();
  onCapture(actions);
  return null;
};

const ActiveYearObserver: React.FC<{ readonly onRender: () => void }> = ({ onRender }) => {
  const activeYear = useArchiveActiveYear();
  onRender();
  return <span data-testid="observed-year">{activeYear ?? 'none'}</span>;
};

const StateSummaryObserver: React.FC<{ readonly onRender: () => void }> = ({ onRender }) => {
  const state = useArchiveUiState();
  onRender();
  return (
    <span data-testid="state-summary">
      {`${state.searchOpen}:${state.sourceReader?.sourceId ?? 'none'}:${state.sourceInspector?.sourceId ?? 'none'}:${state.pivotTrail.length}`}
    </span>
  );
};

interface OutsideHookSnapshot {
  optionalUi: ArchiveUiContextValue | null;
  optionalState: ReturnType<typeof useOptionalArchiveUiState>;
  optionalActions: ReturnType<typeof useOptionalArchiveUiActions>;
  activeYear: number | null;
}

const OutsideObserver: React.FC<{
  readonly onSnapshot: (snapshot: OutsideHookSnapshot) => void;
}> = ({ onSnapshot }) => {
  const optionalUi = useOptionalArchiveUi();
  const optionalState = useOptionalArchiveUiState();
  const optionalActions = useOptionalArchiveUiActions();
  const activeYear = useArchiveActiveYear();
  onSnapshot({ optionalUi, optionalState, optionalActions, activeYear });
  return null;
};

const ThrowUiConsumer: React.FC = () => {
  useArchiveUi();
  return null;
};

const ThrowStateConsumer: React.FC = () => {
  useArchiveUiState();
  return null;
};

const ThrowActionsConsumer: React.FC = () => {
  useArchiveUiActions();
  return null;
};

const CompatConsumer: React.FC<{
  readonly onCapture: (ui: ArchiveUiContextValue) => void;
}> = ({ onCapture }) => {
  const compatUi = useArchiveUi();
  onCapture(compatUi);
  return <span data-testid="compat-year">{compatUi.activeYear ?? 'none'}</span>;
};

const IsolatedTreeProbe: React.FC<{
  readonly testId: string;
  readonly onCaptureActions?: (actions: ArchiveUiActionsValue) => void;
}> = ({ testId, onCaptureActions }) => {
  const actions = useArchiveUiActions();
  onCaptureActions?.(actions);
  const year = useArchiveActiveYear();
  const { searchOpen } = useArchiveUiState();
  return <span data-testid={testId}>{`${year ?? 'none'}:${searchOpen}`}</span>;
};

const activeRoots: Array<{ root: Root; container: HTMLDivElement }> = [];

async function mountTree(element: React.ReactElement): Promise<{ root: Root; container: HTMLDivElement }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoots.push({ root, container });
  await act(async () => {
    root.render(element);
    await Promise.resolve();
    await Promise.resolve();
  });
  return { root, container };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (activeRoots.length > 0) {
    const entry = activeRoots.pop();
    if (!entry) {
      continue;
    }
    await act(async () => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
});

describe('ArchiveUiContext split', () => {
  it('updates the TopBarCenterActions year readout on setActiveYear with zero re-renders in shell, top bar, PersonPage, MilestoneStoryCard, and SourceCitationTag', async () => {
    const topBarStateSpy = vi.spyOn(useExplorerTopBarStateModule, 'useExplorerTopBarState');
    const timelineSyncSpy = vi.spyOn(usePersonTimelineSyncModule, 'usePersonTimelineSync');

    const renders = {
      shellObserver: 0,
      onboardingObserver: 0,
      actionsObserver: 0,
      milestoneCard: 0,
      citationTag: 0,
      activeYearObserver: 0,
    };

    let actionsRef: ArchiveUiActionsValue | null = null;
    const sourcesById = new Map(TEST_BUNDLE.sources.map((s) => [s.id, s]));
    const place = TEST_BUNDLE.places[0];
    const firstEvent = TEST_BUNDLE.events[0];
    expect(firstEvent).toBeDefined();

    const { container } = await mountTree(
      <MemoryRouter initialEntries={['/person/sidney-jones']}>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          loader={{
            loadArchive: async () => TEST_BUNDLE,
            loadReadings: async () => EMPTY_READINGS,
          }}
        >
          <ArchiveUiProvider>
            <ActionsObserver
              onCapture={(actions) => {
                actionsRef = actions;
                renders.actionsObserver += 1;
              }}
            />
            <ShellStateObserver
              onRender={() => {
                renders.shellObserver += 1;
              }}
            />
            <ActiveYearObserver
              onRender={() => {
                renders.activeYearObserver += 1;
              }}
            />
            <OnboardingProvider>
              <OnboardingStateObserver
                onRender={() => {
                  renders.onboardingObserver += 1;
                }}
              />
              <ExplorerTopBar />
              <Routes>
                <Route path="/person/:slug" element={<PersonPage />} />
              </Routes>
              {firstEvent && (
                <>
                  <Profiler
                    id="milestoneCard"
                    onRender={() => {
                      renders.milestoneCard += 1;
                    }}
                  >
                    <MilestoneStoryCard
                      event={firstEvent}
                      place={place}
                      isActive={true}
                      sourcesById={sourcesById}
                      onSelect={() => {}}
                    />
                  </Profiler>
                  <Profiler
                    id="citationTag"
                    onRender={() => {
                      renders.citationTag += 1;
                    }}
                  >
                    <SourceCitationTag
                      sources={firstEvent.sources}
                      sourcesById={sourcesById}
                      eventId={firstEvent.id}
                    />
                  </Profiler>
                </>
              )}
            </OnboardingProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    // Reset counts after initial mount and hydration
    topBarStateSpy.mockClear();
    timelineSyncSpy.mockClear();
    renders.shellObserver = 0;
    renders.onboardingObserver = 0;
    renders.actionsObserver = 0;
    renders.milestoneCard = 0;
    renders.citationTag = 0;
    renders.activeYearObserver = 0;

    // Simulate 5 scroll-driven activeYear transitions
    for (const year of [1885, 1890, 1895, 1900, 1905]) {
      await act(async () => {
        actionsRef?.setActiveYear(year);
      });
    }

    // Verify TopBarCenterActions year readout link and exact ARIA attributes
    const yearLink = container.querySelector<HTMLAnchorElement>('a[href="/time?year=1905"]');
    expect(yearLink).not.toBeNull();
    expect(yearLink?.textContent).toBe('1905');
    expect(yearLink?.getAttribute('aria-live')).toBe('polite');
    expect(yearLink?.getAttribute('title')).toBe(
      'Active timeline year 1905 — see where everyone was in 1905'
    );
    expect(yearLink?.getAttribute('aria-label')).toBe('Timeline year 1905 — see where everyone was in 1905');

    // Only active-year subscribers re-rendered; ExplorerTopBar, PersonPage, shell, onboarding,
    // MilestoneStoryCard, and SourceCitationTag all had 0 re-renders across all 5 transitions.
    expect(renders.activeYearObserver).toBe(5);
    expect(topBarStateSpy).toHaveBeenCalledTimes(0);
    expect(timelineSyncSpy).toHaveBeenCalledTimes(0);
    expect(renders.shellObserver).toBe(0);
    expect(renders.onboardingObserver).toBe(0);
    expect(renders.actionsObserver).toBe(0);
    expect(renders.milestoneCard).toBe(0);
    expect(renders.citationTag).toBe(0);
  });

  it('triggers zero re-renders in action-only consumers and keeps actions referentially stable when drawer, search, or pivot state changes', async () => {
    const renders = {
      actionsObserver: 0,
      milestoneCard: 0,
      citationTag: 0,
      stateObserver: 0,
    };

    const capturedActions: ArchiveUiActionsValue[] = [];
    const sourcesById = new Map(TEST_BUNDLE.sources.map((s) => [s.id, s]));
    const place = TEST_BUNDLE.places[0];
    const firstEvent = TEST_BUNDLE.events[0];
    expect(firstEvent).toBeDefined();

    await mountTree(
      <MemoryRouter initialEntries={['/person/sidney-jones']}>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          loader={{
            loadArchive: async () => TEST_BUNDLE,
            loadReadings: async () => EMPTY_READINGS,
          }}
        >
          <ArchiveUiProvider>
            <ActionsObserver
              onCapture={(actions) => {
                capturedActions.push(actions);
                renders.actionsObserver += 1;
              }}
            />
            <StateSummaryObserver
              onRender={() => {
                renders.stateObserver += 1;
              }}
            />
            {firstEvent && (
              <>
                <Profiler
                  id="milestoneCard"
                  onRender={() => {
                    renders.milestoneCard += 1;
                  }}
                >
                  <MilestoneStoryCard
                    event={firstEvent}
                    place={place}
                    isActive={true}
                    sourcesById={sourcesById}
                    onSelect={() => {}}
                  />
                </Profiler>
                <Profiler
                  id="citationTag"
                  onRender={() => {
                    renders.citationTag += 1;
                  }}
                >
                  <SourceCitationTag
                    sources={firstEvent.sources}
                    sourcesById={sourcesById}
                    eventId={firstEvent.id}
                  />
                </Profiler>
              </>
            )}
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    const initialActions = capturedActions[capturedActions.length - 1];
    expect(initialActions).toBeDefined();

    renders.actionsObserver = 0;
    renders.milestoneCard = 0;
    renders.citationTag = 0;
    renders.stateObserver = 0;

    await act(async () => {
      initialActions?.openSearch();
    });
    await act(async () => {
      initialActions?.closeSearch();
    });
    await act(async () => {
      initialActions?.openSourceReader({ sourceId: 'src_census' });
    });
    await act(async () => {
      initialActions?.closeSourceReader();
    });
    await act(async () => {
      initialActions?.openSourceInspector({ sourceId: 'src_census' });
    });
    await act(async () => {
      initialActions?.closeSourceInspector();
    });
    await act(async () => {
      initialActions?.pushPivot({ slug: 'sidney-jones', name: 'Sidney Jones', year: 1890 });
    });

    expect(renders.stateObserver).toBe(7);
    expect(renders.actionsObserver).toBe(0);
    expect(renders.milestoneCard).toBe(0);
    expect(renders.citationTag).toBe(0);
  });

  it('preserves backward-compatible useArchiveUi and useOptionalArchiveUi hooks and enforces provider boundaries', async () => {
    let snapshot: OutsideHookSnapshot | null = null;
    await mountTree(
      <OutsideObserver
        onSnapshot={(next) => {
          snapshot = next;
        }}
      />
    );
    expect(snapshot).toEqual({
      optionalUi: null,
      optionalState: null,
      optionalActions: null,
      activeYear: null,
    });

    await expect(mountTree(<ThrowUiConsumer />)).rejects.toThrow(
      'useArchiveUi must be used inside ArchiveUiProvider'
    );
    await expect(mountTree(<ThrowStateConsumer />)).rejects.toThrow(
      'useArchiveUiState must be used inside ArchiveUiProvider'
    );
    await expect(mountTree(<ThrowActionsConsumer />)).rejects.toThrow(
      'useArchiveUiActions must be used inside ArchiveUiProvider'
    );

    const compatUiBox: { current: ArchiveUiContextValue | null } = { current: null };
    const { container } = await mountTree(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        loader={{
          loadArchive: async () => TEST_BUNDLE,
          loadReadings: async () => EMPTY_READINGS,
        }}
      >
        <ArchiveUiProvider>
          <CompatConsumer
            onCapture={(ui) => {
              compatUiBox.current = ui;
            }}
          />
        </ArchiveUiProvider>
      </ArchiveDataProvider>
    );

    expect(compatUiBox.current).not.toBeNull();
    await act(async () => {
      compatUiBox.current?.setActiveYear(1910);
      compatUiBox.current?.openSearch();
    });
    expect(container.querySelector('[data-testid="compat-year"]')?.textContent).toBe('1910');
    expect(compatUiBox.current?.searchOpen).toBe(true);
  });

  it('isolates state across parallel ArchiveUiProvider trees', async () => {
    let actionsA: ArchiveUiActionsValue | null = null;
    const { container } = await mountTree(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        loader={{
          loadArchive: async () => TEST_BUNDLE,
          loadReadings: async () => EMPTY_READINGS,
        }}
      >
        <ArchiveUiProvider>
          <IsolatedTreeProbe
            testId="tree-a"
            onCaptureActions={(actions) => {
              actionsA = actions;
            }}
          />
        </ArchiveUiProvider>
        <ArchiveUiProvider>
          <IsolatedTreeProbe testId="tree-b" />
        </ArchiveUiProvider>
      </ArchiveDataProvider>
    );

    await act(async () => {
      actionsA?.setActiveYear(1920);
      actionsA?.openSearch();
    });

    expect(container.querySelector('[data-testid="tree-a"]')?.textContent).toBe('1920:true');
    expect(container.querySelector('[data-testid="tree-b"]')?.textContent).toBe('none:false');
  });
});

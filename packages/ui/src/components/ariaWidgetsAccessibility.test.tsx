// @vitest-environment jsdom
import type {
  ArchiveEvent,
  ArchiveSearchResult,
  CoPresenceItem,
  KinloomSiteConfig,
  MapStory,
  MigrationStop,
  Place,
  SourceRecord,
} from '@kinloom/core';
import { compileArchive, MAP_JOURNEY_INITIAL, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { createStaticStoriesClient } from '../adapters/storiesClient.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import type { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { WeeklyDigestPanel } from '../pages/admin/WeeklyDigestPanel.js';
import { MapPlaybackBar } from '../pages/map/MapPlaybackBar.js';
import { TimeScrubberControls } from '../pages/time/TimeScrubberControls.js';
import { RecipeStoryFieldset } from '../plugins/recipes/RecipeEditorMetadataFieldsets.js';
import { StoriesPluginProvider } from '../plugins/stories/StoriesContext.js';
import { StoryPlayerPage } from '../plugins/stories/StoryPlayerPage.js';
import {
  ArchivalTabPanel,
  ArchivalTabs,
  ArchivalToggleButton,
  getArchivalTabId,
  getArchivalTabPanelId,
} from './ArchivalPrimitives.js';
import { GlobalSearchModal } from './GlobalSearchModal.js';
import { MilestoneStoryCard } from './MilestoneStoryCard.js';
import { SourceInspectorDrawer } from './SourceInspectorDrawer.js';
import { SearchResultsSplitPane } from './search/SearchResultsView.js';
import { TopBarGuideMenu } from './topBar/TopBarGuideMenu.js';
import { TreeAnchorPicker } from './tree/TreeAnchorPicker.js';
import { TreePersonSearch } from './tree/TreePersonSearch.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type OnboardingValue = NonNullable<ReturnType<typeof useOptionalOnboarding>>;

function mount(node: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

const TabsAndPanelHarness: React.FC = () => {
  const tabsId = useId();
  const [activeTab, setActiveTab] = useState('alpha');
  return (
    <div>
      <ArchivalTabs
        idPrefix={tabsId}
        ariaLabel="Archive sections"
        tabs={[
          { id: 'alpha', label: 'Alpha', badge: 2 },
          { id: 'beta', label: 'Beta' },
          { id: 'gamma', label: 'Gamma' },
        ]}
        activeTabId={activeTab}
        onSelectTab={setActiveTab}
      />
      <ArchivalTabPanel idPrefix={tabsId} tabId="alpha" activeTabId={activeTab}>
        <p>Alpha content</p>
      </ArchivalTabPanel>
      <ArchivalTabPanel idPrefix={tabsId} tabId="beta" activeTabId={activeTab}>
        <p>Beta content</p>
      </ArchivalTabPanel>
      <ArchivalTabPanel idPrefix={tabsId} tabId="gamma" activeTabId={activeTab}>
        <p>Gamma content</p>
      </ArchivalTabPanel>
    </div>
  );
};

const ToggleButtonHarness: React.FC = () => {
  const [pressed, setPressed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [step, setStep] = useState(0);
  return (
    <div>
      <ArchivalToggleButton data-testid="pressed-btn" pressed={pressed} onClick={() => setPressed((v) => !v)}>
        Toggle filter
      </ArchivalToggleButton>
      <ArchivalToggleButton
        data-testid="expanded-btn"
        expanded={expanded}
        controlsId="disclosure-region"
        onClick={() => setExpanded((v) => !v)}
      >
        Show details
      </ArchivalToggleButton>
      <div id="disclosure-region" hidden={!expanded}>
        Details body
      </div>
      <ArchivalToggleButton
        data-testid="step-0"
        current={step === 0 ? 'step' : false}
        onClick={() => setStep(0)}
      >
        Step 1
      </ArchivalToggleButton>
      <ArchivalToggleButton
        data-testid="step-1"
        current={step === 1 ? 'step' : false}
        onClick={() => setStep(1)}
      >
        Step 2
      </ArchivalToggleButton>
    </div>
  );
};

const RecipeStoryHarness: React.FC = () => {
  const [storyMd, setStoryMd] = useState('**Family heirloom** baked every autumn.');
  return (
    <RecipeStoryFieldset
      storyMd={storyMd}
      onUpdateDraft={(updater) => {
        const next = updater({
          title: 'Apple Pie',
          slug: 'apple-pie',
          summary: 'Autumn heirloom pie.',
          course: 'dessert',
          source_era: '1920s',
          servings: '8',
          prep_minutes: '20',
          cook_minutes: '45',
          story_md: storyMd,
          ingredients: [],
          steps: [],
          tags: ['autumn'],
          attributed_person_id: null,
          provenance_note: '',
        });
        setStoryMd(next.story_md);
      }}
      onClearStoryError={() => {}}
    />
  );
};

const GuideMenuHarness: React.FC<{ readonly guideOpen?: boolean; readonly chapterPickerOpen?: boolean }> = ({
  guideOpen = true,
  chapterPickerOpen = true,
}) => {
  const guideMenuRef = useRef<HTMLDivElement | null>(null);
  const guideTriggerRef = useRef<HTMLButtonElement | null>(null);
  const guideDropdownRef = useRef<HTMLDivElement | null>(null);
  const onboarding = {
    tutorialCatalog: {
      totalCount: 3,
      completedCount: 1,
      chapters: [
        { id: 'ch-1', title: 'Explore People' },
        { id: 'ch-2', title: 'Read Citations' },
      ],
    },
  } as unknown as OnboardingValue;

  return (
    <TopBarGuideMenu
      onboarding={onboarding}
      guideMenuId="test-guide-menu"
      guideOpen={guideOpen}
      chapterPickerOpen={chapterPickerOpen}
      completedChapterIds={new Set(['ch-1'])}
      guideMenuRef={guideMenuRef}
      guideTriggerRef={guideTriggerRef}
      guideDropdownRef={guideDropdownRef}
      onToggleGuide={() => {}}
      onToggleChapterPicker={() => {}}
      onOpenGuideDialog={() => {}}
      onOpenChecklist={() => {}}
      onOpenShortcuts={() => {}}
      onResetOnboarding={() => {}}
    />
  );
};

const InspectorOpenTrigger: React.FC = () => {
  const { openSourceInspector } = useArchiveUi();
  return (
    <button
      type="button"
      data-testid="open-inspector"
      onClick={() => {
        openSourceInspector({
          sourceId: 'src_census_1880',
          eventId: 'evt_1880',
          scanUrl: '/media/census-1880.jpg',
          scanTitle: '1880 Census Folio',
        });
      }}
    >
      Open Inspector
    </button>
  );
};

const TreeSearchHarness: React.FC<{
  readonly candidates: React.ComponentProps<typeof TreePersonSearch>['candidates'];
  readonly onSelect: React.ComponentProps<typeof TreePersonSearch>['onSelectCandidate'];
}> = ({ candidates, onSelect }) => {
  const [query, setQuery] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  return (
    <div>
      <TreePersonSearch
        query={query}
        onQueryChange={setQuery}
        candidates={candidates}
        onSelectCandidate={onSelect}
        mobileOpen={mobileOpen}
        onMobileOpenChange={setMobileOpen}
      />
      <button type="button" data-testid="next-toolbar-btn">
        Next control
      </button>
    </div>
  );
};

const AnchorHarness: React.FC<{
  readonly candidates: React.ComponentProps<typeof TreeAnchorPicker>['candidates'];
  readonly onSelectAnchor: React.ComponentProps<typeof TreeAnchorPicker>['onSelectAnchor'];
  readonly onMaxGenerationsChange: NonNullable<
    React.ComponentProps<typeof TreeAnchorPicker>['onMaxGenerationsChange']
  >;
}> = ({ candidates, onSelectAnchor, onMaxGenerationsChange }) => {
  const [query, setQuery] = useState('');
  return (
    <TreeAnchorPicker
      activeAnchor={null}
      query={query}
      onQueryChange={setQuery}
      candidates={candidates}
      onSelectAnchor={onSelectAnchor}
      onResetAnchor={vi.fn()}
      maxGenerations={null}
      onMaxGenerationsChange={onMaxGenerationsChange}
    />
  );
};

const OpenGlobalSearchHarness: React.FC = () => {
  const { openSearch } = useArchiveUi();
  return (
    <>
      <button type="button" data-testid="open-global-search" onClick={openSearch}>
        Open Search
      </button>
      <GlobalSearchModal />
    </>
  );
};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic ARIA Test Archive',
    familyName: 'Jones',
    gedcomSourceName: 'ARIA_TEST',
  },
});

function buildTestArchive() {
  const { bundle } = compileArchive({
    siteConfig: SITE_CONFIG,
    mode: 'public',
    places: [
      {
        id: 'pl_river',
        slug: 'river-bend',
        name: 'River Bend',
        full_name: 'River Bend, Illinois',
        place_type: 'town',
        parent_id: null,
        lat: 39.8,
        lng: -89.6,
        summary: 'Synthetic river settlement.',
        sources: [],
      },
    ],
    sources: [
      {
        id: 'src_census_1880',
        citation: '1880 Synthetic Census, Sheet 4.',
        source_type: 'census',
        repository: 'Archive Example Repository',
      },
    ],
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
        lineage_group: 'ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        portrait_url: null,
      },
    ],
    events: [
      {
        id: 'evt_1880',
        title: '1880 Household Enumeration',
        summary: 'Sidney Jones recorded at River Bend.',
        event_kind: 'residence_anchor',
        scope: 'family',
        edtf_date: '1880-06-01',
        place_id: 'pl_river',
        participants: [{ person_id: 'per_sidney', role: 'head' }],
        sources: [
          {
            source_id: 'src_census_1880',
            citation_detail: 'Sheet 4, Line 2',
            confidence: 'high',
            scan_url: '/media/census-1880.jpg',
            scan_title: '1880 Census Folio',
          },
        ],
      },
    ],
    kinship: [],
    media: [],
    narratives: [],
  });
  return bundle;
}

describe('ArchivalPrimitives and ARIA widget accessibility fixes', () => {
  it('wires stable tab/tabpanel IDs, aria-controls, aria-labelledby, and arrow/Home/End navigation in ArchivalTabs & ArchivalTabPanel', () => {
    const { container, unmount } = mount(<TabsAndPanelHarness />);
    try {
      const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const panels = Array.from(container.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
      expect(tabs).toHaveLength(3);
      expect(panels).toHaveLength(3);

      for (let i = 0; i < tabs.length; i += 1) {
        const tab = tabs[i];
        const panel = panels[i];
        expect(tab?.id).toBeTruthy();
        expect(panel?.id).toBeTruthy();
        expect(tab?.getAttribute('aria-controls')).toBe(panel?.id);
        expect(panel?.getAttribute('aria-labelledby')).toBe(tab?.id);
      }

      expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
      expect(tabs[0]?.tabIndex).toBe(0);
      expect(tabs[1]?.tabIndex).toBe(-1);
      expect(panels[0]?.hidden).toBe(false);
      expect(panels[0]?.textContent).toContain('Alpha content');
      expect(panels[1]?.hidden).toBe(true);

      act(() => {
        tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(tabs[1]);
      expect(panels[1]?.hidden).toBe(false);
      expect(panels[1]?.textContent).toContain('Beta content');
      expect(panels[0]?.hidden).toBe(true);

      act(() => {
        tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(tabs[2]?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(tabs[2]);
      expect(panels[2]?.textContent).toContain('Gamma content');

      act(() => {
        tabs[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(tabs[0]);
      expect(getArchivalTabId('demo', 'one')).toBe('demo-tab-one');
      expect(getArchivalTabPanelId('demo', 'one')).toBe('demo-panel-one');
    } finally {
      unmount();
    }
  });

  it('keeps ArchivalTabs backwards compatible without idPrefix and enforces state props on ArchivalToggleButton', () => {
    const onSelect = vi.fn();
    const standalone = mount(
      <ArchivalTabs
        ariaLabel="Standalone tabs"
        tabs={[
          { id: 'all', label: 'All' },
          { id: 'fav', label: 'Favorites' },
        ]}
        activeTabId="all"
        onSelectTab={onSelect}
      />
    );
    try {
      const tabs = Array.from(standalone.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      expect(tabs[0]?.id).toMatch(/-tab-all$/);
      expect(tabs[0]?.getAttribute('aria-controls')).toMatch(/-panel-all$/);
    } finally {
      standalone.unmount();
    }

    const toggles = mount(<ToggleButtonHarness />);
    try {
      const pressedBtn = toggles.container.querySelector<HTMLButtonElement>('[data-testid="pressed-btn"]');
      const expandedBtn = toggles.container.querySelector<HTMLButtonElement>('[data-testid="expanded-btn"]');
      const step0 = toggles.container.querySelector<HTMLButtonElement>('[data-testid="step-0"]');
      const step1 = toggles.container.querySelector<HTMLButtonElement>('[data-testid="step-1"]');

      expect(pressedBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(expandedBtn?.getAttribute('aria-expanded')).toBe('false');
      expect(expandedBtn?.getAttribute('aria-controls')).toBe('disclosure-region');
      expect(step0?.getAttribute('aria-current')).toBe('step');
      expect(step1?.hasAttribute('aria-current')).toBe(false);

      act(() => {
        pressedBtn?.click();
        expandedBtn?.click();
        step1?.click();
      });

      expect(pressedBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(expandedBtn?.getAttribute('aria-expanded')).toBe('true');
      expect(step0?.hasAttribute('aria-current')).toBe(false);
      expect(step1?.getAttribute('aria-current')).toBe('step');
    } finally {
      toggles.unmount();
    }
  });

  it('wires ArchivalTabs and ArchivalTabPanel with keyboard navigation in WeeklyDigestPanel and RecipeStoryFieldset', () => {
    const digest = mount(
      <WeeklyDigestPanel
        preview={{
          subject: 'Weekly Archive Updates',
          html: '<html lang="en"><body><p>Hello</p></body></html>',
          text: 'Plain text body',
          html_bytes: 1024,
          trimmed_count: 0,
        }}
        diagnostics={null}
      />
    );
    try {
      const tabs = Array.from(digest.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const panels = Array.from(digest.container.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
      expect(tabs).toHaveLength(3);
      expect(panels).toHaveLength(3);
      expect(tabs[0]?.tabIndex).toBe(0);
      expect(tabs[1]?.tabIndex).toBe(-1);
      expect(tabs[0]?.getAttribute('aria-controls')).toBe(panels[0]?.id);
      expect(panels[0]?.getAttribute('aria-labelledby')).toBe(tabs[0]?.id);

      act(() => {
        tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(tabs[2]?.getAttribute('aria-selected')).toBe('true');
      expect(panels[2]?.hidden).toBe(false);
      expect(panels[2]?.querySelector('pre')?.textContent).toContain('Plain text body');
    } finally {
      digest.unmount();
    }

    const recipe = mount(<RecipeStoryHarness />);
    try {
      const tabs = Array.from(recipe.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const panels = Array.from(recipe.container.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
      expect(tabs).toHaveLength(2);
      expect(panels).toHaveLength(2);
      expect(tabs[0]?.getAttribute('aria-controls')).toBe(panels[0]?.id);
      expect(panels[0]?.getAttribute('aria-labelledby')).toBe(tabs[0]?.id);
      expect(panels[0]?.hidden).toBe(false);
      expect(panels[1]?.hidden).toBe(true);

      act(() => {
        tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
      expect(panels[0]?.hidden).toBe(true);
      expect(panels[1]?.hidden).toBe(false);
      expect(panels[1]?.textContent).toContain('Family heirloom');
    } finally {
      recipe.unmount();
    }
  });

  it('enforces valid ARIA listbox group ownership in SearchResultsSplitPane', () => {
    const items: ArchiveSearchResult[] = [
      {
        id: 'per_sidney',
        kind: 'person',
        title: 'Sidney Jones',
        subtitle: '1850–1920',
        snippet: 'River Bend resident',
        route: '/person/sidney-jones',
        score: 10,
      },
      {
        id: 'pl_river',
        kind: 'place',
        title: 'River Bend',
        subtitle: 'Illinois',
        snippet: 'Town along the river',
        route: '/place/river-bend',
        score: 8,
      },
    ];
    const { container, unmount } = mount(
      <SearchResultsSplitPane
        listboxId="search-listbox-test"
        grouped={[
          { kind: 'person', items: [items[0] as ArchiveSearchResult] },
          { kind: 'place', items: [items[1] as ArchiveSearchResult] },
        ]}
        results={items}
        activeIdx={0}
        query="Sidney"
        previewSlip={null}
        baseUrl=""
        onHoverIndex={() => {}}
        onActivateResult={() => {}}
        onActivateAction={() => {}}
      />
    );
    try {
      const listbox = container.querySelector('[role="listbox"]');
      expect(listbox).not.toBeNull();
      const directChildren = Array.from(listbox?.children ?? []);
      expect(directChildren).toHaveLength(2);
      for (const groupEl of directChildren) {
        expect(groupEl.getAttribute('role')).toBe('group');
        const labelledBy = groupEl.getAttribute('aria-labelledby');
        expect(labelledBy).toBeTruthy();
        const heading = labelledBy ? container.querySelector(`#${CSS.escape(labelledBy)}`) : null;
        expect(heading).not.toBeNull();
        expect(heading?.getAttribute('role')).toBe('presentation');
        expect(groupEl.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
      }
    } finally {
      unmount();
    }
  });

  it('removes un-roled span children from role="menu" in TopBarGuideMenu while preserving aria-describedby', () => {
    const { container, unmount } = mount(<GuideMenuHarness guideOpen chapterPickerOpen />);
    try {
      const menu = container.querySelector('[role="menu"]');
      expect(menu).not.toBeNull();
      for (const child of Array.from(menu?.children ?? [])) {
        const role = child.getAttribute('role');
        const isValidOwned = role === 'menuitem' || role === 'group' || child.tagName === 'HR';
        expect(isValidOwned).toBe(true);
      }

      const tutorialsItem = Array.from(menu?.querySelectorAll('[role="menuitem"]') ?? []).find((el) =>
        el.textContent?.includes('Archive Guide')
      );
      const describedBy = tutorialsItem?.getAttribute('aria-describedby');
      expect(describedBy).toBe('test-guide-menu-tutorials-progress');
      const descriptionEl = describedBy ? container.querySelector(`#${CSS.escape(describedBy)}`) : null;
      expect(descriptionEl).not.toBeNull();
      expect(menu?.contains(descriptionEl)).toBe(false);
      expect(descriptionEl?.textContent).toBe('1 of 3 chapters completed');
    } finally {
      unmount();
    }
  });

  it('renders MilestoneStoryCard with native heading button, no article tabIndex/keydown, and guarded click delegation', () => {
    const onSelect = vi.fn();
    const onPivotPerson = vi.fn();
    const event: ArchiveEvent = {
      id: 'evt_card_1',
      title: '1880 Household Enumeration',
      summary: 'Recorded at River Bend.',
      event_kind: 'residence_anchor',
      scope: 'family',
      edtf_date: '1880-06-01',
      display_date: '1880',
      year: 1880,
      time_min: 1880,
      time_max: 1880,
      place_id: 'pl_river',
      participants: [],
      sources: [],
    };
    const place: Place = {
      id: 'pl_river',
      slug: 'river-bend',
      name: 'River Bend',
      full_name: 'River Bend, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 39.8,
      lng: -89.6,
      summary: 'River settlement.',
      sources: [],
    };
    const alsoHere: CoPresenceItem[] = [
      {
        person: {
          id: 'per_alex',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1848',
          death_edtf: '1918',
          birth_year: 1848,
          death_year: 1918,
          event_count: 1,
          primary_place_id: 'pl_river',
          portrait_url: null,
        },
        tier: 'Confirmed',
        distanceMiles: 0,
        sameHousehold: true,
        kinshipLabel: 'Spouse',
        kinshipRank: 1,
        placeId: 'pl_river',
        matchedEventId: 'evt_1880',
      },
    ];

    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={buildTestArchive()}>
          <MilestoneStoryCard
            event={event}
            place={place}
            isActive={false}
            sourcesById={new Map<string, SourceRecord>()}
            onSelect={onSelect}
            alsoHere={alsoHere}
            onPivotPerson={onPivotPerson}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const article = container.querySelector('article');
      expect(article).not.toBeNull();
      expect(article?.hasAttribute('tabindex')).toBe(false);

      // Keyboard events on <article> itself do not trigger selection
      act(() => {
        article?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        article?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      });
      expect(onSelect).not.toHaveBeenCalled();

      // Heading contains a native button with aria-pressed
      const headingBtn = article?.querySelector<HTMLButtonElement>('h3 > button[type="button"]');
      expect(headingBtn).not.toBeNull();
      expect(headingBtn?.textContent).toBe('1880 Household Enumeration');
      expect(headingBtn?.getAttribute('aria-pressed')).toBe('false');

      // Clicking heading button fires onSelect exactly once (no double fire from article click delegation)
      act(() => {
        headingBtn?.click();
      });
      expect(onSelect).toHaveBeenCalledTimes(1);

      // Clicking nested Link, summary, or co-presence button does not fire onSelect
      const placeLink = article?.querySelector<HTMLAnchorElement>('a[href="/place/river-bend"]');
      const summary = article?.querySelector<HTMLElement>('details > summary');
      const pivotBtn = article?.querySelector<HTMLButtonElement>('details ul button');
      act(() => {
        placeLink?.click();
        summary?.click();
        pivotBtn?.click();
      });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onPivotPerson).toHaveBeenCalledTimes(1);

      // Clicking non-interactive prose on the card still delegates to onSelect
      const prose = article?.querySelector<HTMLParagraphElement>('p');
      act(() => {
        prose?.click();
      });
      expect(onSelect).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
    }
  });

  it('exposes aria-pressed on MapPlaybackBar All (N) and TimeScrubberControls strip + overflow year buttons', () => {
    const stops: MigrationStop[] = [
      {
        id: 'stop-1',
        eventId: 'evt_1880',
        year: 1880,
        displayDate: '1880',
        title: 'Enumeration',
        place: {
          id: 'pl_river',
          slug: 'river-bend',
          name: 'River Bend',
          full_name: 'River Bend, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.8,
          lng: -89.6,
          summary: 'River settlement.',
          sources: [],
        },
        personNames: ['Sidney Jones'],
        personSlugs: ['sidney-jones'],
        lineageStage: 'ancestor',
      },
    ];
    const mapBarAll = mount(
      <MapPlaybackBar
        playIconPath="M8 5v14l11-7z"
        stops={stops}
        stopIds={['stop-1']}
        stepIndex={-1}
        playing={false}
        journey={MAP_JOURNEY_INITIAL}
        selectedPersonId=""
        selectedEraId=""
        yearSpanLabel="1880"
        metricLabel="1 stop"
        onClearFilters={() => {}}
        onApplyJourney={() => {}}
        onResetAllStops={() => {}}
      />
    );
    try {
      const allBtn = Array.from(mapBarAll.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('All (1)')
      );
      expect(allBtn?.getAttribute('aria-pressed')).toBe('true');
    } finally {
      mapBarAll.unmount();
    }

    const mapBarStepped = mount(
      <MapPlaybackBar
        playIconPath="M8 5v14l11-7z"
        stops={stops}
        stopIds={['stop-1']}
        stepIndex={0}
        playing={false}
        journey={MAP_JOURNEY_INITIAL}
        selectedPersonId=""
        selectedEraId=""
        yearSpanLabel="1880"
        metricLabel="1 stop"
        onClearFilters={() => {}}
        onApplyJourney={() => {}}
        onResetAllStops={() => {}}
      />
    );
    try {
      const allBtn = Array.from(mapBarStepped.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('All (1)')
      );
      expect(allBtn?.getAttribute('aria-pressed')).toBe('false');
    } finally {
      mapBarStepped.unmount();
    }

    const suggestedYears = [1850, 1860, 1870, 1880, 1890, 1900, 1910, 1920].map((year) => ({
      year,
      label: String(year),
      locatedCount: 3,
      aliveCount: 4,
      score: 10,
      hasKeyEvent: true,
    }));
    const scrubber = mount(
      <TimeScrubberControls
        activeYear={1860}
        familyName="Jones"
        suggestedYears={suggestedYears}
        prevAnchorYear={1850}
        nextAnchorYear={1870}
        ridgeline={{
          areaPath: 'M 0 20 L 100 20 Z',
          linePath: 'M 0 20 L 100 20',
          activeX: 25,
          hasData: true,
        }}
        category="all"
        era=""
        hasTimelineFilters={false}
        showFilterRow={false}
        availableErasInYear={[]}
        onSelectYear={() => {}}
        onCommitQuery={() => {}}
        onRecordInteract={() => {}}
      />
    );
    try {
      const stripButtons = Array.from(
        scrubber.container.querySelectorAll<HTMLButtonElement>('button[class*="time-anchor-btn"]')
      );
      expect(stripButtons.length).toBeGreaterThan(0);
      const activeStripBtn = stripButtons.find((b) => b.getAttribute('aria-label')?.startsWith('1860:'));
      const inactiveStripBtn = stripButtons.find((b) => !b.getAttribute('aria-label')?.startsWith('1860:'));
      expect(activeStripBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(inactiveStripBtn?.getAttribute('aria-pressed')).toBe('false');

      const moreBtn = Array.from(scrubber.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('More years')
      );
      expect(moreBtn).not.toBeUndefined();
      act(() => {
        moreBtn?.click();
      });
      const overflowButtons = Array.from(
        scrubber.container.querySelectorAll<HTMLButtonElement>('button[class*="time-more-year-item"]')
      );
      expect(overflowButtons.length).toBeGreaterThan(0);
      for (const btn of overflowButtons) {
        expect(btn.getAttribute('aria-pressed')).toBe('false');
      }
    } finally {
      scrubber.unmount();
    }
  });

  it('wires aria-expanded and aria-controls to the scan figure in SourceInspectorDrawer', () => {
    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={buildTestArchive()}>
          <InspectorOpenTrigger />
          <SourceInspectorDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-inspector"]');
      act(() => {
        openBtn?.click();
      });

      const scanToggle = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('Preview Record Scan')
      );
      expect(scanToggle).not.toBeUndefined();
      expect(scanToggle?.getAttribute('aria-expanded')).toBe('false');
      const controlsId = scanToggle?.getAttribute('aria-controls');
      expect(controlsId).toBeTruthy();

      act(() => {
        scanToggle?.click();
      });

      expect(scanToggle?.getAttribute('aria-expanded')).toBe('true');
      const figure = controlsId ? container.querySelector(`figure#${CSS.escape(controlsId)}`) : null;
      expect(figure).not.toBeNull();
    } finally {
      unmount();
    }
  });

  it('sets aria-current="step" on active SVG circle stop pins in MapJourneyPlayer', async () => {
    const mapStory: MapStory = {
      schemaVersion: 1,
      id: 'story-map-aria',
      slug: 'sidney-river-map',
      personId: 'per_sidney',
      personName: 'Sidney Jones',
      title: 'Along the River',
      summary: 'Synthetic chronological stops.',
      format: 'map',
      citations: [{ id: 'c1', label: 'Synthetic Register' }],
      beats: [
        {
          id: 'm1',
          title: 'River Bend',
          date: '1850',
          year: 1850,
          placeLabel: 'River Bend, IL',
          coordinates: { lat: 39.8, lng: -89.6 },
          narrative: 'Early residence.',
          caption: '1850 River Bend',
          citationIds: ['c1'],
        },
        {
          id: 'm2',
          title: 'Cedar Crossing',
          date: '1880',
          year: 1880,
          placeLabel: 'Cedar Crossing, IL',
          coordinates: { lat: 40.1, lng: -89.2 },
          narrative: 'Later residence.',
          caption: '1880 Cedar Crossing',
          citationIds: ['c1'],
        },
      ],
    };
    const client = createStaticStoriesClient({ stories: [mapStory] });
    const { container, unmount } = mount(
      <MemoryRouter initialEntries={['/stories/sidney-river-map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={buildTestArchive()}>
          <StoriesPluginProvider
            client={client}
            basePath="/stories"
            pageTitle="Stories"
            pageDescription="Synthetic stories"
          >
            <Routes>
              <Route path="/stories/:slug" element={<StoryPlayerPage />} />
            </Routes>
          </StoriesPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const pins = Array.from(container.querySelectorAll<SVGCircleElement>('svg circle[role="button"]'));
      expect(pins).toHaveLength(2);
      expect(pins[0]?.getAttribute('aria-current')).toBe('step');
      expect(pins[1]?.hasAttribute('aria-current')).toBe(false);

      act(() => {
        pins[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(pins[0]?.hasAttribute('aria-current')).toBe(false);
      expect(pins[1]?.getAttribute('aria-current')).toBe('step');
    } finally {
      unmount();
    }
  });

  it('enforces tabIndex=-1, conditional aria-controls, synchronous Tab dismissal, and click selection in TreePersonSearch', () => {
    const bundle = buildTestArchive();
    const sidney = bundle.people[0];
    expect(sidney).toBeDefined();
    if (!sidney) {
      return;
    }
    const candidates = [
      {
        person: sidney,
        lifespanLabel: '1850–1920',
        genLabel: 'Gen 1',
        isOutsideCurrentBranch: false,
        branchId: 'root',
        branchLabel: null,
        isCollapsed: false,
        isOutsideCurrentMode: false,
        searchHaystack: 'sidney jones 1850 1920',
      },
    ];
    const onSelect = vi.fn();

    const { container, unmount } = mount(<TreeSearchHarness candidates={candidates} onSelect={onSelect} />);
    try {
      const desktopInput = container.querySelector<HTMLInputElement>('input[role="combobox"]');
      const nextToolbarBtn = container.querySelector<HTMLButtonElement>('[data-testid="next-toolbar-btn"]');
      expect(desktopInput).not.toBeNull();
      expect(desktopInput?.getAttribute('aria-expanded')).toBe('false');
      expect(desktopInput?.hasAttribute('aria-controls')).toBe(false);

      // Focus opens dropdown and wires aria-controls to mounted listbox
      act(() => {
        desktopInput?.focus();
      });
      expect(desktopInput?.getAttribute('aria-expanded')).toBe('true');
      const listboxId = desktopInput?.getAttribute('aria-controls');
      expect(listboxId).toBeTruthy();
      expect(listboxId ? document.getElementById(listboxId)?.getAttribute('role') : null).toBe('listbox');

      // Every option has tabIndex=-1
      const options = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(options).toHaveLength(1);
      for (const opt of options) {
        expect(opt.tabIndex).toBe(-1);
      }

      // Pressing Tab closes dropdown synchronously without preventDefault and lets focus move to next control
      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      act(() => {
        desktopInput?.dispatchEvent(tabEvent);
        nextToolbarBtn?.focus();
      });
      expect(tabEvent.defaultPrevented).toBe(false);
      expect(desktopInput?.getAttribute('aria-expanded')).toBe('false');
      expect(desktopInput?.hasAttribute('aria-controls')).toBe(false);
      expect(document.activeElement).toBe(nextToolbarBtn);

      // Reopen and click option: mousedown prevents blur and click commits selection
      act(() => {
        desktopInput?.focus();
      });
      const optionAfterReopen = container.querySelector<HTMLButtonElement>('[role="option"]');
      const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      act(() => {
        optionAfterReopen?.dispatchEvent(md);
        optionAfterReopen?.click();
      });
      expect(md.defaultPrevented).toBe(true);
      expect(onSelect).toHaveBeenCalledWith(sidney);

      // Mobile search options also have tabIndex=-1
      const mobileToggle = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Find person in tree"]'
      );
      act(() => {
        mobileToggle?.click();
      });
      const mobileOptions = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(mobileOptions).toHaveLength(1);
      for (const opt of mobileOptions) {
        expect(opt.tabIndex).toBe(-1);
      }
    } finally {
      unmount();
    }
  });

  it('enforces tabIndex=-1 and keeps depth controls reachable in TreeAnchorPicker', () => {
    const bundle = buildTestArchive();
    const sidney = bundle.people[0];
    expect(sidney).toBeDefined();
    if (!sidney) {
      return;
    }
    const candidates = [
      {
        person: sidney,
        lifespanLabel: '1850–1920',
        genLabel: 'Gen 1',
        isOutsideCurrentBranch: false,
        branchId: 'root',
        branchLabel: null,
        isCollapsed: false,
        isOutsideCurrentMode: false,
        searchHaystack: 'sidney jones 1850 1920',
      },
    ];
    const onSelectAnchor = vi.fn();
    const onMaxGenerationsChange = vi.fn();

    const { container, unmount } = mount(
      <AnchorHarness
        candidates={candidates}
        onSelectAnchor={onSelectAnchor}
        onMaxGenerationsChange={onMaxGenerationsChange}
      />
    );
    try {
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
      act(() => {
        trigger?.click();
      });

      const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
      expect(input?.getAttribute('aria-expanded')).toBe('true');
      const listboxId = input?.getAttribute('aria-controls');
      expect(listboxId ? document.getElementById(listboxId)?.getAttribute('role') : null).toBe('listbox');

      const options = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(options).toHaveLength(1);
      for (const opt of options) {
        expect(opt.tabIndex).toBe(-1);
      }

      // Tab does not close anchor picker popover so user can tab to generation depth buttons
      act(() => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(container.querySelector('dialog')).not.toBeNull();

      // Enter selects active candidate
      act(() => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(onSelectAnchor).toHaveBeenCalledWith(sidney);
    } finally {
      unmount();
    }
  });

  it('omits aria-controls on empty/no-result GlobalSearchModal and sets tabIndex=-1 on all options', () => {
    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={buildTestArchive()}>
          <OpenGlobalSearchHarness />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-global-search"]');
      act(() => {
        openBtn?.click();
      });

      const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
      expect(input).not.toBeNull();
      expect(input?.getAttribute('aria-expanded')).toBe('false');
      expect(input?.hasAttribute('aria-controls')).toBe(false);

      // Type a query with matching results
      const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      act(() => {
        if (input) {
          setNativeValue?.call(input, 'Sidney');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });

      expect(input?.getAttribute('aria-expanded')).toBe('true');
      const listboxId = input?.getAttribute('aria-controls');
      expect(listboxId).toBeTruthy();
      expect(listboxId ? document.getElementById(listboxId)?.getAttribute('role') : null).toBe('listbox');

      const options = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(options.length).toBeGreaterThan(0);
      for (const opt of options) {
        expect(opt.tabIndex).toBe(-1);
      }

      // Type a query with 0 results: aria-controls must be omitted again
      act(() => {
        if (input) {
          setNativeValue?.call(input, 'zzzznomatch');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      expect(input?.getAttribute('aria-expanded')).toBe('false');
      expect(input?.hasAttribute('aria-controls')).toBe(false);
    } finally {
      unmount();
    }
  });
});

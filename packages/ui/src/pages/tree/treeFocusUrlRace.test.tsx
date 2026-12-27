/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, Person, Place } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import { act, type RefObject, useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { NavigationType, type SetURLSearchParams } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTreeDerivedModel } from './useTreeDerivedModel.js';
import { useTreePageActions } from './useTreePageActions.js';
import { useTreeViewportTransform } from './useTreeViewportTransform.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Garcia Historical Archive',
    familyName: 'Garcia',
    gedcomSourceName: 'GARCIA_TEST',
  },
  theme: { accent: '#7a4612' },
  branches: [{ id: 'garcia_line', label: 'Garcia Line', supportsDirectMode: true }],
});

function makePerson(id: string, fullName: string, slug: string): Person {
  const [givenName = fullName, ...rest] = fullName.split(' ');
  return {
    id,
    slug,
    full_name: fullName,
    given_name: givenName,
    surname: rest.join(' '),
    alt_names: [],
    sex: 'U',
    birth_edtf: '1840',
    birth_year: 1840,
    death_edtf: '1905',
    death_year: 1905,
    is_living: false,
    branch: 'garcia_line',
    lineage_group: 'ancestor',
    portrait_url: null,
    event_count: 1,
    primary_place_id: null,
  };
}

const PERSON_ALEX = makePerson('per_alex', 'Alex Garcia', 'alex-garcia');
const PERSON_ZHANG = makePerson('per_zhang', 'Zhang Wei', 'zhang-wei');

const TEST_BUNDLE: ArchiveBundle = {
  meta: {
    generated_at: '2026-01-01T00:00:00.000Z',
    build_mode: 'public',
    counts: {
      people: 2,
      living_redacted: 0,
      events: 0,
      residence_spans: 0,
      places: 0,
      sources: 0,
      media: 0,
      narratives: 0,
    },
  },
  people: [PERSON_ALEX, PERSON_ZHANG],
  places: [],
  events: [],
  residence_spans: [],
  place_ancestors: {},
  sources: [],
  media: [],
  narratives: [],
  kinship: [{ from: PERSON_ALEX.id, to: PERSON_ZHANG.id, relation: 'parent' }],
};

const EMPTY_PLACES = new Map<string, Place>();

interface HarnessSnapshot {
  selectedPersonId: string | null;
  hasPendingSearchCommits: () => boolean;
  selectPerson: (person: Person) => void;
  clearFocus: () => void;
}

interface DeferredRouterHarnessProps {
  readonly searchParams: URLSearchParams;
  readonly locationKey: string;
  readonly navigationType: NavigationType;
  readonly setSearchParams: SetURLSearchParams;
  readonly snapshotRef: RefObject<HarnessSnapshot | null>;
}

function DeferredRouterHarness({
  searchParams,
  locationKey,
  navigationType,
  setSearchParams,
  snapshotRef,
}: DeferredRouterHarnessProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLElement | null>(null);
  const didDragMoveRef = useRef(false);

  const state = useTreeDerivedModel({
    bundle: TEST_BUNDLE,
    siteConfig: SITE_CONFIG,
    placesById: EMPTY_PLACES,
    searchParams,
    setSearchParams,
    locationKey,
    navigationType,
  });
  const viewport = useTreeViewportTransform({
    diagramLayout: state.diagramLayout,
    containerRef,
    stageRef,
    toolbarRef,
    controlsRef,
    minimapRef,
  });
  const actions = useTreePageActions({
    bundle: TEST_BUNDLE,
    isReady: true,
    searchParams,
    state,
    viewport,
    didDragMoveRef,
    containerRef,
    createPersonOpen: false,
    wallPrintOpen: false,
    onboarding: null,
    setMobileSearchOpen: () => {},
  });

  useLayoutEffect(() => {
    snapshotRef.current = {
      selectedPersonId: state.selectedPersonId,
      hasPendingSearchCommits: state.hasPendingSearchCommits,
      selectPerson: (person) => actions.handleSelectPerson(person, true),
      clearFocus: actions.handleClearFocus,
    };
  });
  return null;
}

describe('TreePage deferred URL searchParams focus race', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.restoreAllMocks();
  });

  function mountDeferredRouterHarness(initialSearch: string) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
      document.documentElement.classList.remove('tree-viewport-lock');
    };

    const queuedUrlWrites: string[] = [];
    const setSearchParams: SetURLSearchParams = vi.fn((nextInit) => {
      const next =
        nextInit instanceof URLSearchParams
          ? nextInit.toString()
          : new URLSearchParams(String(nextInit)).toString();
      queuedUrlWrites.push(next);
    });

    const latest: { current: HarnessSnapshot | null } = { current: null };

    const renderWithRouterState = (
      search: string,
      locationKey: string,
      navigationType: NavigationType
    ): void => {
      act(() => {
        root.render(
          <DeferredRouterHarness
            searchParams={new URLSearchParams(search)}
            locationKey={locationKey}
            navigationType={navigationType}
            setSearchParams={setSearchParams}
            snapshotRef={latest}
          />
        );
      });
    };

    renderWithRouterState(initialSearch, 'k0', NavigationType.Pop);
    return { latest, queuedUrlWrites, renderWithRouterState };
  }

  it('keeps TreeFocusDrawer closed when Escape clears focus before the prior select startTransition commits', () => {
    const { latest, queuedUrlWrites, renderWithRouterState } = mountDeferredRouterHarness(
      'surface=fan&anchor=zhang-wei'
    );

    act(() => {
      latest.current?.selectPerson(PERSON_ALEX);
    });
    expect(latest.current?.selectedPersonId).toBe(PERSON_ALEX.id);
    expect(queuedUrlWrites).toEqual(['surface=fan&anchor=zhang-wei&focus=alex-garcia']);

    // Clear focus via Escape before React Router's startTransition commits the select URL
    act(() => {
      latest.current?.clearFocus();
    });
    expect(latest.current?.selectedPersonId).toBeNull();
    expect(queuedUrlWrites).toEqual([
      'surface=fan&anchor=zhang-wei&focus=alex-garcia',
      'surface=fan&anchor=zhang-wei',
    ]);

    // Stale transition from select commits first: must NOT re-open Alex Garcia
    renderWithRouterState('surface=fan&anchor=zhang-wei&focus=alex-garcia', 'k1', NavigationType.Push);
    expect(latest.current?.selectedPersonId).toBeNull();
    expect(latest.current?.hasPendingSearchCommits()).toBe(true);

    // Clear transition commits second: drains queue and keeps drawer closed
    renderWithRouterState('surface=fan&anchor=zhang-wei', 'k2', NavigationType.Push);
    expect(latest.current?.selectedPersonId).toBeNull();
    expect(latest.current?.hasPendingSearchCommits()).toBe(false);
  });

  it('drains pending commits when React coalesces A -> B -> A so later browser Back navigation works', () => {
    const { latest, queuedUrlWrites, renderWithRouterState } = mountDeferredRouterHarness(
      'surface=fan&anchor=zhang-wei'
    );

    act(() => {
      latest.current?.selectPerson(PERSON_ALEX);
    });
    act(() => {
      latest.current?.clearFocus();
    });
    expect(queuedUrlWrites).toHaveLength(2);

    // Coalesced transition skips k1 and commits k2 with the original query string
    renderWithRouterState('surface=fan&anchor=zhang-wei', 'k2', NavigationType.Push);
    expect(latest.current?.selectedPersonId).toBeNull();
    expect(latest.current?.hasPendingSearchCommits()).toBe(false);

    // Subsequent browser Back navigation to ?focus=alex-garcia re-opens Alex Garcia
    renderWithRouterState('surface=fan&anchor=zhang-wei&focus=alex-garcia', 'k3', NavigationType.Pop);
    expect(latest.current?.selectedPersonId).toBe(PERSON_ALEX.id);
  });
});

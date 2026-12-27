/** @vitest-environment jsdom */
import type { KinshipEdge, Person } from '@kinloom/core';
import type React from 'react';
import { act, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ArchivalTreeModel,
  LineageSpotlight,
  TreeFamilyUnit,
  TreeUnion,
} from '../../lib/archivalTreeModel.js';
import type { KinshipLoomLabelPlacement, KinshipLoomLayout } from '../../lib/tree/kinshipLoomModel.js';
import { TreeFanChart } from './TreeFanChart.js';
import { TreePedigreeRoll } from './TreePedigreeRoll.js';
import { LOOM_MAX_ZOOM, LOOM_MIN_ZOOM, LOOM_ZOOM_STEP } from './treeKinshipLoomHelpers.js';
import { type KinshipLoomViewportState, useKinshipLoomViewport } from './useKinshipLoomViewport.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePerson(overrides: Partial<Person> & { id: string; slug: string; full_name: string }): Person {
  const parts = overrides.full_name.trim().split(/\s+/);
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts[parts.length - 1] ?? 'Jones',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1850',
    death_edtf: '1920',
    birth_year: 1850,
    death_year: 1920,
    primary_place_id: null,
    event_count: 1,
    portrait_url: null,
    ...overrides,
  };
}

function makeSpotlight(
  selectedPersonId: string,
  highlightedPersonIds: readonly string[],
  highlightedUnionIds: readonly string[] = []
): LineageSpotlight {
  return {
    selectedPersonId,
    highlightedPersonIds: new Set(highlightedPersonIds),
    ancestorIds: new Set(),
    descendantIds: new Set(),
    immediateSpouseIds: new Set(),
    immediateChildIds: new Set(),
    immediateParentIds: new Set(),
    highlightedUnionIds: new Set(highlightedUnionIds),
    breadcrumb: [],
    relationshipToPivot: null,
    pivotName: null,
  };
}

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('TreePedigreeRoll uncovered branches', () => {
  function buildRemarriedRollModel(expanded = false): {
    readonly model: ArchivalTreeModel;
    readonly anchor: Person;
    readonly spouseOne: Person;
    readonly spouseTwo: Person;
    readonly earlyWithFull: Person;
    readonly earlyNoGiven: Person;
    readonly siblingOne: Person;
    readonly siblingTwo: Person;
    readonly singlePerson: Person;
  } {
    const anchor = makePerson({
      id: 'p_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      branch: 'garcia',
      birth_year: 1840,
      death_year: 1912,
      birth_edtf: '1840',
      death_edtf: '1912',
    });
    const spouseOne = makePerson({
      id: 'p_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      branch: 'jones',
      birth_year: 1842,
      death_year: 1875,
      birth_edtf: '1842',
      death_edtf: '1875',
    });
    const spouseTwo = makePerson({
      id: 'p_zhang',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      branch: 'wei',
      birth_year: 1850,
      death_year: 1922,
      birth_edtf: '1850',
      death_edtf: '1922',
    });
    const earlyWithFull = makePerson({
      id: 'p_early_1',
      slug: 'early-one',
      full_name: 'Taylor Brown',
      given_name: 'Taylor',
      surname: 'Brown',
      birth_year: 1865,
      death_year: 1867,
      birth_edtf: '1865',
      death_edtf: '1867',
    });
    const earlyNoGiven = makePerson({
      id: 'p_early_2',
      slug: 'early-two',
      full_name: 'Morgan Lee',
      given_name: '',
      surname: 'Lee',
      birth_year: 1868,
      death_year: 1868,
      birth_edtf: '1868',
      death_edtf: '1868',
    });
    const siblingOne = makePerson({
      id: 'p_sib_1',
      slug: 'sib-one',
      full_name: 'Relative One',
      birth_year: 1870,
      death_year: 1940,
      birth_edtf: '1870',
      death_edtf: '1940',
      portrait_url: '/media/sib-one.jpg',
    });
    const siblingTwo = makePerson({
      id: 'p_sib_2',
      slug: 'sib-two',
      full_name: 'Relative Two',
      birth_year: 1872,
      death_year: 1944,
      birth_edtf: '1872',
      death_edtf: '1944',
    });
    const partnerA = makePerson({
      id: 'p_partner_a',
      slug: 'partner-a',
      full_name: 'Partner Alpha',
    });
    const partnerB = makePerson({
      id: 'p_partner_b',
      slug: 'partner-b',
      full_name: 'Partner Beta',
    });
    const singlePerson = makePerson({
      id: 'p_single',
      slug: 'single-relative',
      full_name: 'Solo Ancestor',
      branch: 'unmapped-branch',
      birth_year: 1880,
      death_year: 1950,
      birth_edtf: '1880',
      death_edtf: '1950',
    });

    const unionOne: TreeUnion = {
      id: 'u_first',
      kind: 'couple',
      primaryPartnerId: anchor.id,
      secondaryPartnerId: spouseOne.id,
      partnerIds: [anchor.id, spouseOne.id],
      marriageOrder: 1,
      totalMarriagesForPrimary: 2,
      gen: 0,
      isDirect: true,
      allChildIds: [earlyWithFull.id, earlyNoGiven.id],
      visibleChildIds: [],
      hangingChildIds: [],
      collapsedSiblingIds: [],
      earlyLossChildIds: [earlyWithFull.id, earlyNoGiven.id],
      isExpanded: expanded,
    };
    const unionTwo: TreeUnion = {
      id: 'u_second',
      kind: 'couple',
      primaryPartnerId: anchor.id,
      secondaryPartnerId: spouseTwo.id,
      partnerIds: [anchor.id, spouseTwo.id],
      marriageOrder: 2,
      totalMarriagesForPrimary: 2,
      gen: 0,
      isDirect: true,
      allChildIds: [siblingOne.id, siblingTwo.id],
      visibleChildIds: [],
      hangingChildIds: [siblingOne.id, siblingTwo.id],
      collapsedSiblingIds: expanded ? [] : [siblingOne.id, siblingTwo.id],
      earlyLossChildIds: [],
      isExpanded: expanded,
    };
    const unionThreeNoPartner: TreeUnion = {
      id: 'u_no_partner',
      kind: 'single_parent',
      primaryPartnerId: anchor.id,
      secondaryPartnerId: null,
      partnerIds: [anchor.id],
      marriageOrder: 1,
      totalMarriagesForPrimary: 1,
      gen: 0,
      isDirect: false,
      allChildIds: [siblingOne.id],
      visibleChildIds: [],
      hangingChildIds: [],
      collapsedSiblingIds: [siblingOne.id],
      earlyLossChildIds: [],
      isExpanded: false,
    };
    const singleUnitUnion: TreeUnion = {
      id: 'u_single_empty',
      kind: 'single_parent',
      primaryPartnerId: singlePerson.id,
      secondaryPartnerId: null,
      partnerIds: [singlePerson.id],
      marriageOrder: 1,
      totalMarriagesForPrimary: 1,
      gen: 1,
      isDirect: false,
      allChildIds: [],
      visibleChildIds: [],
      hangingChildIds: [],
      collapsedSiblingIds: [],
      earlyLossChildIds: [],
      isExpanded: false,
    };

    // Place spouseOne left of anchor (hubAfterMember), spouseTwo right of anchor (hubBeforeMember)
    const remarriedUnit: TreeFamilyUnit = {
      id: 'unit_remarried',
      gen: 0,
      anchorId: anchor.id,
      orderedMemberIds: [spouseOne.id, anchor.id, spouseTwo.id],
      unionIds: [unionOne.id, unionTwo.id, unionThreeNoPartner.id],
      isDirect: true,
    };
    const singleUnit: TreeFamilyUnit = {
      id: 'unit_single',
      gen: 1,
      anchorId: singlePerson.id,
      orderedMemberIds: [singlePerson.id],
      unionIds: [singleUnitUnion.id],
      isDirect: false,
    };
    const unmappedBranchUnit: TreeFamilyUnit = {
      id: 'unit_unmapped',
      gen: 0,
      anchorId: singlePerson.id,
      orderedMemberIds: [singlePerson.id],
      unionIds: [singleUnitUnion.id],
      isDirect: false,
    };

    const allPeople = [
      anchor,
      spouseOne,
      spouseTwo,
      earlyWithFull,
      earlyNoGiven,
      siblingOne,
      siblingTwo,
      partnerA,
      partnerB,
      singlePerson,
    ];
    const peopleById = new Map(allPeople.map((p) => [p.id, p]));
    const unions = [unionOne, unionTwo, unionThreeNoPartner, singleUnitUnion];
    const unionsById = new Map(unions.map((u) => [u.id, u]));
    const unitsById = new Map([
      [remarriedUnit.id, remarriedUnit],
      [singleUnit.id, singleUnit],
      [unmappedBranchUnit.id, unmappedBranchUnit],
    ]);

    const model: ArchivalTreeModel = {
      mode: 'full',
      effectiveMode: 'full',
      peopleById,
      visiblePeople: allPeople,
      totalVisibleCount: allPeople.length,
      directSpineCount: 3,
      generations: [
        {
          gen: 0,
          label: 'Gen I',
          yearRange: '1840–1850',
          units: [remarriedUnit, unmappedBranchUnit],
          unions: [unionOne, unionTwo, unionThreeNoPartner],
          personIds: [spouseOne.id, anchor.id, spouseTwo.id, singlePerson.id],
        },
        {
          gen: 1,
          label: 'Gen II',
          yearRange: '1880',
          units: [singleUnit],
          unions: [singleUnitUnion],
          personIds: [singlePerson.id],
        },
      ],
      unions,
      unionsById,
      unitsById,
      genByPersonId: new Map(),
      parentMap: new Map(),
      childMap: new Map(),
      spouseMap: new Map([
        [siblingOne.id, [partnerA.id]],
        [siblingTwo.id, [partnerA.id, partnerB.id]],
      ]),
      earlyLossIds: new Set([earlyWithFull.id, earlyNoGiven.id]),
      directPersonIds: new Set([anchor.id, spouseOne.id, spouseTwo.id]),
      pivotPersonId: anchor.id,
      anchorPersonId: anchor.id,
    };

    return {
      model,
      anchor,
      spouseOne,
      spouseTwo,
      earlyWithFull,
      earlyNoGiven,
      siblingOne,
      siblingTwo,
      singlePerson,
    };
  }

  it('renders remarried units with Roman union hubs, marriage captions, branch labels, and spine anchor marker', () => {
    const { model, anchor, spouseOne } = buildRemarriedRollModel(false);
    const onSelectPerson = vi.fn();
    const onToggleUnionSiblings = vi.fn();

    const container = mountEl(
      <TreePedigreeRoll
        model={model}
        spotlight={null}
        selectedPersonId={anchor.id}
        anchorPersonId={anchor.id}
        personThumbMap={new Map()}
        baseUrl="/"
        familyLabel="Garcia"
        branchLabelsById={new Map([['garcia', 'Garcia Line']])}
        showBranchLabels={true}
        onSelectPerson={onSelectPerson}
        onToggleUnionSiblings={onToggleUnionSiblings}
      />
    );

    // Branch label uses mapped label for gen 0 unit and falls back to raw branch name when unmapped
    const branchCaptions = [...container.querySelectorAll('.tree-roll-branch-caption')].map((el) =>
      el.textContent?.trim()
    );
    expect(branchCaptions).toEqual(['Garcia Line', 'unmapped-branch']);

    // Spine anchor badge and attribute
    const anchorCard = container.querySelector<HTMLButtonElement>(`button[data-person-id="${anchor.id}"]`);
    expect(anchorCard?.getAttribute('data-anchor')).toBe('true');
    expect(anchorCard?.getAttribute('aria-pressed')).toBe('true');
    expect(anchorCard?.textContent).toContain('Spine anchor');

    // Both left (hubAfterMember) and right (hubBeforeMember) partner pairs render Roman numeral hubs
    const hubs = [...container.querySelectorAll('.tree-roll-union-hub')];
    expect(hubs.map((h) => h.textContent?.trim())).toEqual(['I', 'II']);
    expect(hubs[0]?.getAttribute('title')).toContain('I');
    expect(hubs[1]?.getAttribute('title')).toContain('II');

    // Marriage captions include partner names for couple unions and fallback Roman caption when no partner
    const unionCaptions = [...container.querySelectorAll('.tree-roll-union-caption')].map((el) =>
      el.textContent?.trim()
    );
    expect(unionCaptions).toContain('Marriage I · Sidney Jones');
    expect(unionCaptions).toContain('Marriage II · Zhang Wei');
    expect(unionCaptions).toContain('Marriage III');

    // Clicking a card invokes onSelectPerson with the matching person
    const spouseCard = container.querySelector<HTMLButtonElement>(`button[data-person-id="${spouseOne.id}"]`);
    act(() => {
      spouseCard?.click();
    });
    expect(onSelectPerson).toHaveBeenCalledWith(spouseOne);
  });

  it('handles early-loss chip selection, collapsed/expanded siblings toggle, spouse labels, and spotlight dimming', () => {
    const { model, anchor, earlyWithFull, earlyNoGiven, siblingOne, siblingTwo } =
      buildRemarriedRollModel(true);
    const onSelectPerson = vi.fn();
    const onToggleUnionSiblings = vi.fn();
    const spotlight = makeSpotlight(anchor.id, [anchor.id, earlyWithFull.id, siblingOne.id], ['u_first']);

    const container = mountEl(
      <TreePedigreeRoll
        model={model}
        spotlight={spotlight}
        selectedPersonId={earlyWithFull.id}
        personThumbMap={new Map([[siblingTwo.id, '/media/custom-thumb.png']])}
        baseUrl="/archive/"
        familyLabel="Garcia"
        onSelectPerson={onSelectPerson}
        onToggleUnionSiblings={onToggleUnionSiblings}
      />
    );

    // Early-loss chips: one uses given_name with full_name aria suffix, one falls back to full_name
    const earlyChip1 = container.querySelector<HTMLButtonElement>(
      `button.tree-early-chip[data-person-id="${earlyWithFull.id}"]`
    );
    const earlyChip2 = container.querySelector<HTMLButtonElement>(
      `button.tree-early-chip[data-person-id="${earlyNoGiven.id}"]`
    );
    expect(earlyChip1?.classList.contains('is-selected')).toBe(true);
    expect(earlyChip1?.classList.contains('is-lit')).toBe(true);
    expect(earlyChip1?.getAttribute('aria-label')).toContain('Taylor Brown');
    expect(earlyChip2?.classList.contains('is-dimmed')).toBe(true);
    expect(earlyChip2?.textContent).toContain('Morgan Lee');

    act(() => {
      earlyChip1?.click();
    });
    expect(onSelectPerson).toHaveBeenCalledWith(earlyWithFull);

    // Expanded hanging siblings list shows chevron ▾, spouse labels (1 spouse and 2 spouses), and dimmed state
    const toggleBtn = container.querySelector<HTMLButtonElement>('button.tree-sibling-pill.is-expanded');
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(toggleBtn?.textContent).toContain('▾');
    act(() => {
      toggleBtn?.click();
    });
    expect(onToggleUnionSiblings).toHaveBeenCalledWith('u_second');

    const hangingGrid = container.querySelector('ul.tree-hanging-grid');
    expect(hangingGrid?.textContent).toContain('m. Partner Alpha');
    expect(hangingGrid?.textContent).toContain('m. Partner Alpha (+1)');

    const sib2Btn = hangingGrid?.querySelector<HTMLButtonElement>(
      `button[data-person-id="${siblingTwo.id}"]`
    );
    expect(sib2Btn?.classList.contains('is-dimmed')).toBe(true);
    act(() => {
      sib2Btn?.click();
    });
    expect(onSelectPerson).toHaveBeenCalledWith(siblingTwo);

    // Lit union hub and dimmed non-matching unit
    const hubs = [...container.querySelectorAll('.tree-roll-union-hub')];
    expect(hubs[0]?.classList.contains('is-lit')).toBe(true);
    expect(hubs[1]?.classList.contains('is-lit')).toBe(false);
    const units = [...container.querySelectorAll('.tree-roll-unit')];
    expect(units.some((u) => u.classList.contains('is-dimmed'))).toBe(true);

    // Single-marriage couple unit renders bullet hub '•'
    const p1 = makePerson({ id: 's1', slug: 's1', full_name: 'Alex Garcia' });
    const p2 = makePerson({ id: 's2', slug: 's2', full_name: 'Sidney Jones' });
    const singleMarriage: TreeUnion = {
      id: 'u_single_marriage',
      kind: 'couple',
      primaryPartnerId: p1.id,
      secondaryPartnerId: p2.id,
      partnerIds: [p1.id, p2.id],
      marriageOrder: 1,
      totalMarriagesForPrimary: 1,
      gen: 0,
      isDirect: true,
      allChildIds: [],
      visibleChildIds: [],
      hangingChildIds: [],
      collapsedSiblingIds: [],
      earlyLossChildIds: [],
      isExpanded: false,
    };
    const singleCoupleUnit: TreeFamilyUnit = {
      id: 'unit_couple',
      gen: 0,
      anchorId: p1.id,
      orderedMemberIds: [p1.id, p2.id],
      unionIds: [singleMarriage.id],
      isDirect: true,
    };
    const simpleModel: ArchivalTreeModel = {
      ...model,
      peopleById: new Map([
        [p1.id, p1],
        [p2.id, p2],
      ]),
      visiblePeople: [p1, p2],
      generations: [
        {
          gen: 0,
          label: 'Gen I',
          yearRange: '1850',
          units: [singleCoupleUnit],
          unions: [singleMarriage],
          personIds: [p1.id, p2.id],
        },
      ],
      unions: [singleMarriage],
      unionsById: new Map([[singleMarriage.id, singleMarriage]]),
      unitsById: new Map([[singleCoupleUnit.id, singleCoupleUnit]]),
    };
    const simpleContainer = mountEl(
      <TreePedigreeRoll
        model={simpleModel}
        spotlight={null}
        selectedPersonId={null}
        personThumbMap={new Map()}
        baseUrl="/"
        familyLabel="Garcia"
        onSelectPerson={vi.fn()}
        onToggleUnionSiblings={vi.fn()}
      />
    );
    expect(simpleContainer.querySelector('.tree-roll-union-hub')?.textContent?.trim()).toBe('•');
    expect(simpleContainer.querySelector('.tree-roll-attachments')).toBeNull();
    expect(simpleContainer.querySelector('nav.tree-gen-jump-bar')).toBeNull();
  });

  it('shows generation jump bar for 4+ generations and computes desktop, mobile-autohide, clamp, and scrollIntoView fallback offsets', () => {
    const people = [0, 1, 2, 3].map((idx) =>
      makePerson({
        id: `pg_${idx}`,
        slug: `gen-${idx}`,
        full_name: `Relative ${idx}`,
        birth_year: 1800 + idx * 25,
        death_year: 1870 + idx * 25,
      })
    );
    const generations = people.map((p, idx) => {
      const unit: TreeFamilyUnit = {
        id: `ug_${idx}`,
        gen: idx,
        anchorId: p.id,
        orderedMemberIds: [p.id],
        unionIds: [],
        isDirect: true,
      };
      return {
        gen: idx,
        label: `Gen ${idx + 1}`,
        yearRange: `${p.birth_year}`,
        units: [unit],
        unions: [],
        personIds: [p.id],
      };
    });
    const model: ArchivalTreeModel = {
      mode: 'full',
      effectiveMode: 'full',
      peopleById: new Map(people.map((p) => [p.id, p])),
      visiblePeople: people,
      totalVisibleCount: people.length,
      directSpineCount: people.length,
      generations,
      unions: [],
      unionsById: new Map(),
      unitsById: new Map(generations.flatMap((g) => g.units.map((u) => [u.id, u] as const))),
      genByPersonId: new Map(),
      parentMap: new Map(),
      childMap: new Map(),
      spouseMap: new Map(),
      earlyLossIds: new Set(),
      directPersonIds: new Set(people.map((p) => p.id)),
      pivotPersonId: people[0]?.id ?? null,
      anchorPersonId: people[0]?.id ?? null,
    };

    const origWidth = window.innerWidth;
    const origScrollY = window.scrollY;
    const origScrollTo = window.scrollTo;
    const scrollToSpy = vi.fn();

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 50 });
      Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollToSpy });

      const container = mountEl(
        <TreePedigreeRoll
          model={model}
          spotlight={null}
          selectedPersonId={null}
          personThumbMap={new Map()}
          baseUrl="/"
          familyLabel="Garcia"
          onSelectPerson={vi.fn()}
          onToggleUnionSiblings={vi.fn()}
        />
      );

      const jumpBtns = [...container.querySelectorAll<HTMLButtonElement>('button.tree-gen-jump-chip')];
      expect(jumpBtns).toHaveLength(4);

      const gen3El = container.querySelector<HTMLLIElement>('#tree-roll-gen-3');
      const gen0El = container.querySelector<HTMLLIElement>('#tree-roll-gen-0');
      const heading3 = container.querySelector<HTMLHeadingElement>('#tree-roll-gen-heading-3');
      const focusSpy = vi.spyOn(heading3 as HTMLHeadingElement, 'focus');

      if (gen3El) {
        vi.spyOn(gen3El, 'getBoundingClientRect').mockReturnValue({
          top: 500,
          bottom: 600,
          left: 0,
          right: 400,
          width: 400,
          height: 100,
          x: 0,
          y: 500,
          toJSON: () => ({}),
        });
      }
      if (gen0El) {
        vi.spyOn(gen0El, 'getBoundingClientRect').mockReturnValue({
          top: -20,
          bottom: 80,
          left: 0,
          right: 400,
          width: 400,
          height: 100,
          x: 0,
          y: -20,
          toJSON: () => ({}),
        });
      }

      // Desktop uses visible offset 148: (500 + 50) - 148 = 402
      act(() => {
        jumpBtns[3]?.click();
      });
      expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 402 }));
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

      // Negative target clamps to 0
      act(() => {
        jumpBtns[0]?.click();
      });
      expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));

      // Mobile autohide scrolling down past threshold uses offset 56: (500 + 50) - 56 = 494
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
      act(() => {
        jumpBtns[3]?.click();
      });
      expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 494 }));

      // When window.scrollTo is unavailable, falls back to element.scrollIntoView
      Object.defineProperty(window, 'scrollTo', { configurable: true, value: undefined });
      const scrollIntoViewSpy = vi.fn();
      if (gen3El) {
        gen3El.scrollIntoView = scrollIntoViewSpy;
      }
      act(() => {
        jumpBtns[3]?.click();
      });
      expect(scrollIntoViewSpy).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }));
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'scrollY', { configurable: true, value: origScrollY });
      Object.defineProperty(window, 'scrollTo', { configurable: true, value: origScrollTo });
    }
  });
});

describe('TreeFanChart uncovered branches', () => {
  it('returns null when there are no people', () => {
    const container = mountEl(
      <TreeFanChart
        people={[]}
        kinship={[]}
        focalPersonId={null}
        selectedPersonId={null}
        familyLabel="Jones"
        onSelectPerson={vi.fn()}
        onChangeFocalPerson={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('handles single-person fan with long hub names, keyboard hub activation, and mobile default ring count', () => {
    const origWidth = window.innerWidth;
    const onSelectPerson = vi.fn();

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
      const longSingleWord = makePerson({
        id: 'p_long',
        slug: 'long-name',
        full_name: 'Superlongsinglewordname',
        birth_edtf: '',
        death_edtf: '',
        birth_year: null,
        death_year: null,
      });

      const container = mountEl(
        <TreeFanChart
          people={[longSingleWord]}
          kinship={[]}
          focalPersonId={longSingleWord.id}
          selectedPersonId={null}
          familyLabel="Jones"
          onSelectPerson={onSelectPerson}
          onChangeFocalPerson={vi.fn()}
        />
      );

      expect(container.textContent).toContain('No parents recorded yet');
      expect(container.querySelector('.fan-family-strip')).toBeNull();
      // Mobile initializes ring count to 3
      const ring3 = [...container.querySelectorAll<HTMLButtonElement>('button.fan-chart-depth-btn')].find(
        (b) => b.textContent?.trim() === '3'
      );
      expect(ring3?.getAttribute('aria-pressed')).toBe('true');

      // Long single-word name truncated with ellipsis on a single line
      const hubNameTexts = [...container.querySelectorAll('text.fan-hub-name')].map((el) => el.textContent);
      expect(hubNameTexts).toHaveLength(1);
      expect(hubNameTexts[0]).toContain('…');

      const hub = container.querySelector<SVGGElement>('g.fan-hub-group');
      act(() => {
        hub?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        hub?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        hub?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        hub?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onSelectPerson).toHaveBeenCalledTimes(3);
      expect(onSelectPerson).toHaveBeenNthCalledWith(1, longSingleWord, false);
      expect(onSelectPerson).toHaveBeenNthCalledWith(2, longSingleWord, true);
      expect(onSelectPerson).toHaveBeenNthCalledWith(3, longSingleWord, true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    }
  });

  it('supports multi-gen selection, double-click recenter, keyboard activation, hover spotlight dimming, depth toggles, and family chips', () => {
    const focal = makePerson({
      id: 'p_focal',
      slug: 'alex-garcia',
      full_name: 'Verylongfirst Alex Garcia Extra',
      surname: 'Garcia',
      birth_year: 1920,
      death_year: 1995,
    });
    const father = makePerson({
      id: 'p_father',
      slug: 'father',
      full_name: 'Sidney Jones',
      surname: 'Garcia',
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    });
    const mother = makePerson({
      id: 'p_mother',
      slug: 'mother',
      full_name: 'Zhang Wei',
      surname: 'Wei',
      birth_year: 1892,
      death_year: 1965,
    });
    const patGrand = makePerson({
      id: 'p_pg',
      slug: 'pat-grand',
      full_name: 'Taylor Brown',
      surname: 'Garcia',
      birth_year: 1860,
      death_year: 1930,
    });
    const spouse1 = makePerson({
      id: 'p_sp1',
      slug: 'sp-1',
      full_name: 'Morgan Lee',
      birth_year: 1922,
      death_year: 2000,
    });
    const spouse2 = makePerson({
      id: 'p_sp2',
      slug: 'sp-2',
      full_name: 'Relative Two',
      birth_year: 1924,
      death_year: 2002,
    });
    const child = makePerson({
      id: 'p_child',
      slug: 'child',
      full_name: 'Relative One',
      birth_year: 1950,
      death_year: 2020,
    });

    const kinship: KinshipEdge[] = [
      { from: father.id, to: focal.id, relation: 'parent' },
      { from: mother.id, to: focal.id, relation: 'parent' },
      { from: patGrand.id, to: father.id, relation: 'parent' },
      { from: focal.id, to: spouse1.id, relation: 'spouse' },
      { from: focal.id, to: spouse2.id, relation: 'spouse' },
      { from: focal.id, to: child.id, relation: 'parent' },
    ];

    const onSelectPerson = vi.fn();
    const onChangeFocalPerson = vi.fn();

    const container = mountEl(
      <TreeFanChart
        people={[focal, father, mother, patGrand, spouse1, spouse2, child]}
        kinship={kinship}
        focalPersonId={focal.id}
        selectedPersonId={father.id}
        familyLabel="Garcia"
        onSelectPerson={onSelectPerson}
        onChangeFocalPerson={onChangeFocalPerson}
      />
    );

    // Multi-word long focal name splits into 2 truncated lines
    const hubLines = [...container.querySelectorAll('text.fan-hub-name')].map((el) => el.textContent);
    expect(hubLines).toHaveLength(2);
    expect(hubLines[0]).toContain('…');

    expect(container.textContent).toContain('3 documented ancestors across 2 generations');
    expect(container.textContent).toContain('Spouses');
    expect(container.textContent).toContain('Children (1)');
    const hintText = container.querySelector('.fan-chart-hint')?.textContent?.trim() ?? '';
    expect(hintText).toBe(
      'Select any ancestor to inspect details, then choose Center fan here in the details drawer.'
    );
    expect(hintText).not.toMatch(/click|double-click|twice/i);

    // Ring toggle switches depth buttons
    const depthButtons = [...container.querySelectorAll<HTMLButtonElement>('button.fan-chart-depth-btn')];
    const ring4Btn = depthButtons.find((b) => b.textContent?.trim() === '4');
    act(() => {
      ring4Btn?.click();
    });
    expect(ring4Btn?.getAttribute('aria-pressed')).toBe('true');

    // Interactive ancestor wedges
    const fatherWedge = container.querySelector<SVGGElement>('g.fan-wedge[aria-label^="Sidney Jones,"]');
    const motherWedge = container.querySelector<SVGGElement>('g.fan-wedge[aria-label^="Zhang Wei,"]');
    expect(fatherWedge?.classList.contains('is-selected')).toBe(true);

    // Click, double-click, keyboard Enter/Space/ignored key
    act(() => {
      fatherWedge?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      fatherWedge?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      fatherWedge?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      fatherWedge?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      fatherWedge?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(onSelectPerson).toHaveBeenCalledTimes(3);
    expect(onChangeFocalPerson).toHaveBeenCalledWith(father);

    // Hover highlights ancestor path and dims unrelated wedges; mouseout clears
    act(() => {
      fatherWedge?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(fatherWedge?.classList.contains('is-path-lit')).toBe(true);
    expect(motherWedge?.classList.contains('is-dimmed')).toBe(true);
    act(() => {
      fatherWedge?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(motherWedge?.classList.contains('is-dimmed')).toBe(false);

    // Family strip chips recenter on spouse/child
    const chips = [...container.querySelectorAll<HTMLButtonElement>('button.fan-family-chip')];
    const spouseChip = chips.find((c) => c.textContent?.includes('Morgan Lee'));
    const childChip = chips.find((c) => c.textContent?.includes('Relative One'));
    act(() => {
      spouseChip?.click();
      childChip?.click();
    });
    expect(onChangeFocalPerson).toHaveBeenCalledWith(spouse1);
    expect(onChangeFocalPerson).toHaveBeenCalledWith(child);
  });

  it('uses singular wording when exactly one ancestor exists across one generation', () => {
    const focal = makePerson({ id: 'solo_c', slug: 'solo-c', full_name: 'Alex Garcia' });
    const parent = makePerson({ id: 'solo_p', slug: 'solo-p', full_name: 'Sidney Jones' });
    const container = mountEl(
      <TreeFanChart
        people={[focal, parent]}
        kinship={[{ from: parent.id, to: focal.id, relation: 'parent' }]}
        focalPersonId={focal.id}
        selectedPersonId={null}
        familyLabel="Garcia"
        onSelectPerson={vi.fn()}
        onChangeFocalPerson={vi.fn()}
      />
    );
    expect(container.textContent).toContain('1 documented ancestor across 1 generation');
    expect(container.textContent).not.toContain('Spouse');
  });
});

interface ViewportHarnessProps {
  readonly layout: KinshipLoomLayout;
  readonly selectedPersonId?: string | null;
  readonly focusedPersonId?: string | null;
  readonly labelPlacements?: ReadonlyMap<string, KinshipLoomLabelPlacement>;
  readonly onState: (state: KinshipLoomViewportState) => void;
  readonly attachRefs?: (refs: { wrap: HTMLDivElement | null; svg: SVGSVGElement | null }) => void;
}

const ViewportHarness: React.FC<ViewportHarnessProps> = ({
  layout,
  selectedPersonId = null,
  focusedPersonId = null,
  labelPlacements,
  onState,
  attachRefs,
}) => {
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const placementsRef = useRef<ReadonlyMap<string, KinshipLoomLabelPlacement>>(labelPlacements ?? new Map());
  const state = useKinshipLoomViewport({
    layout,
    selectedPersonId,
    focusedPersonId,
    labelPlacementsRef: placementsRef,
    scrollWrapRef,
    svgRef,
  });
  useEffect(() => {
    onState(state);
  });
  return (
    <div
      ref={(el) => {
        scrollWrapRef.current = el;
        attachRefs?.({ wrap: el, svg: svgRef.current });
      }}
      data-testid="wrap"
      onTouchStart={state.handleTouchStart}
      onTouchMove={state.handleTouchMove}
      onTouchEnd={state.handleTouchEnd}
    >
      <svg
        ref={(el) => {
          svgRef.current = el;
          attachRefs?.({ wrap: scrollWrapRef.current, svg: el });
        }}
        data-testid="svg"
        style={state.svgStyle}
      />
    </div>
  );
};

describe('useKinshipLoomViewport uncovered branches', () => {
  function makeLayout(width = 960, height = 640): KinshipLoomLayout {
    const p1 = makePerson({ id: 'node_1', slug: 'node-1', full_name: 'Alex Garcia' });
    return {
      nodes: [
        {
          person: p1,
          x: 880,
          y: 590,
          effectiveYear: 1900,
          isEstimatedYear: false,
          branchKey: 'garcia',
          generation: 0,
          isAnchor: true,
        },
      ],
      threads: [],
      decadeTicks: [],
      branchOrder: ['garcia'],
      minYear: 1900,
      maxYear: 1950,
      width,
      height,
    };
  }

  it('handles zoom in/out clamping, fit toggle, window resize, and ResizeObserver scaling', () => {
    const origWidth = window.innerWidth;
    const origResizeObserver = globalThis.ResizeObserver;
    let observerCallback: (() => void) | null = null;
    const disconnectSpy = vi.fn();

    class MockResizeObserver {
      constructor(cb: () => void) {
        observerCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        disconnectSpy();
      }
    }

    const latest: { current: KinshipLoomViewportState | null } = { current: null };
    try {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 1200,
      });
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: MockResizeObserver,
      });

      const container = mountEl(
        <ViewportHarness
          layout={makeLayout(1000, 600)}
          onState={(s) => {
            latest.current = s;
          }}
        />
      );
      const svg = container.querySelector<SVGSVGElement>('svg[data-testid="svg"]');
      expect(latest.current).not.toBeNull();
      expect(latest.current?.zoomMode).toBe('auto');
      expect(latest.current?.isCompactViewport).toBe(false);
      expect(latest.current?.svgStyle).toEqual({ width: '1000px', height: '600px' });

      // Zoom in multiple times clamps at LOOM_MAX_ZOOM
      for (let i = 0; i < 8; i += 1) {
        act(() => {
          latest.current?.handleZoomIn();
        });
      }
      expect(latest.current?.zoomMode).toBe('custom');
      expect(latest.current?.zoomScale).toBe(LOOM_MAX_ZOOM);

      // Zoom out multiple times clamps at LOOM_MIN_ZOOM
      for (let i = 0; i < 12; i += 1) {
        act(() => {
          latest.current?.handleZoomOut();
        });
      }
      expect(latest.current?.zoomScale).toBe(LOOM_MIN_ZOOM);

      // Fit mode clears inline svgStyle and resets zoomScale to 1
      act(() => {
        latest.current?.handleToggleFit();
      });
      expect(latest.current?.isFitMode).toBe(true);
      expect(latest.current?.zoomScale).toBe(1);
      expect(latest.current?.svgStyle).toBeUndefined();

      // ResizeObserver updates measuredSvgScale and recalculates hitRadius in fit mode
      if (svg) {
        vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
          top: 0,
          bottom: 300,
          left: 0,
          right: 500,
          width: 500,
          height: 300,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
      }
      act(() => {
        observerCallback?.();
      });
      expect(latest.current?.hitRadius).toBe(34);

      // Resize window crosses compact breakpoint
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 480 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(latest.current?.isCompactViewport).toBe(true);

      // Toggle fit back to auto
      act(() => {
        latest.current?.handleToggleFit();
      });
      expect(latest.current?.zoomMode).toBe('auto');
      expect(latest.current?.svgStyle).toEqual({ width: '1000px', height: '600px' });

      // Single-step zoom in matches LOOM_ZOOM_STEP
      act(() => {
        latest.current?.handleZoomIn();
      });
      expect(latest.current?.zoomScale).toBe(LOOM_ZOOM_STEP);

      // Unmount disconnects ResizeObserver
      cleanups.pop()?.();
      expect(disconnectSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: origResizeObserver,
      });
    }
  });

  it('handles pinch-to-zoom touch start/move/end gestures and ignores single-touch gestures', () => {
    const latest: { current: KinshipLoomViewportState | null } = { current: null };
    mountEl(
      <ViewportHarness
        layout={makeLayout(960, 640)}
        onState={(s) => {
          latest.current = s;
        }}
      />
    );

    const makeTouchEvent = (points: ReadonlyArray<{ clientX: number; clientY: number }>) => {
      const touches = points.map((p) => ({
        clientX: p.clientX,
        clientY: p.clientY,
      })) as unknown as React.TouchList;
      return { touches } as React.TouchEvent<HTMLDivElement>;
    };

    // Single touch ignored
    act(() => {
      latest.current?.handleTouchStart(makeTouchEvent([{ clientX: 10, clientY: 10 }]));
      latest.current?.handleTouchMove(makeTouchEvent([{ clientX: 100, clientY: 100 }]));
    });
    expect(latest.current?.zoomMode).toBe('auto');
    expect(latest.current?.zoomScale).toBe(1);

    // Two-finger spread doubles distance (initial 100px -> 150px => 1.5x)
    act(() => {
      latest.current?.handleTouchStart(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 100, clientY: 0 },
        ])
      );
      latest.current?.handleTouchMove(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 150, clientY: 0 },
        ])
      );
    });
    expect(latest.current?.zoomMode).toBe('custom');
    expect(latest.current?.zoomScale).toBe(1.5);

    // TouchEnd with 2 fingers still down keeps pinch active
    act(() => {
      latest.current?.handleTouchEnd(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 150, clientY: 0 },
        ])
      );
      latest.current?.handleTouchMove(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 200, clientY: 0 },
        ])
      );
    });
    expect(latest.current?.zoomScale).toBe(2);

    // TouchEnd with < 2 fingers clears pinch state so subsequent move is ignored
    act(() => {
      latest.current?.handleTouchEnd(makeTouchEvent([{ clientX: 0, clientY: 0 }]));
      latest.current?.handleTouchMove(
        makeTouchEvent([
          { clientX: 0, clientY: 0 },
          { clientX: 50, clientY: 0 },
        ])
      );
    });
    expect(latest.current?.zoomScale).toBe(2);
  });

  it('skips ResizeObserver gracefully when absent or width is 0, and scrolls focused person into view', () => {
    const origResizeObserver = globalThis.ResizeObserver;
    try {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      const scrollToSpy = vi.fn();
      const wrapRefHolder: { wrap: HTMLDivElement | null; svg: SVGSVGElement | null } = {
        wrap: null,
        svg: null,
      };
      const placements = new Map<string, KinshipLoomLabelPlacement>([
        [
          'node_1',
          {
            personId: 'node_1',
            x: 840,
            y: 590,
            textAnchor: 'end',
            boxX: 760,
            boxY: 578,
            width: 80,
            height: 24,
            hasLeader: false,
          },
        ],
      ]);

      mountEl(<ViewportHarness layout={makeLayout(0, 0)} onState={() => {}} />);

      mountEl(
        <ViewportHarness
          layout={makeLayout(960, 640)}
          focusedPersonId="node_1"
          labelPlacements={placements}
          onState={() => {}}
          attachRefs={(refs) => {
            wrapRefHolder.wrap = refs.wrap;
            wrapRefHolder.svg = refs.svg;
            if (refs.wrap) {
              refs.wrap.scrollTo = scrollToSpy;
              Object.defineProperty(refs.wrap, 'clientWidth', { configurable: true, value: 400 });
              Object.defineProperty(refs.wrap, 'clientHeight', { configurable: true, value: 300 });
              Object.defineProperty(refs.wrap, 'scrollWidth', { configurable: true, value: 960 });
              Object.defineProperty(refs.wrap, 'scrollHeight', { configurable: true, value: 640 });
              refs.wrap.getBoundingClientRect = () => ({
                top: 0,
                bottom: 300,
                left: 0,
                right: 400,
                width: 400,
                height: 300,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              });
            }
            if (refs.svg) {
              refs.svg.getBoundingClientRect = () => ({
                top: 0,
                bottom: 640,
                left: 0,
                right: 960,
                width: 960,
                height: 640,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              });
            }
          }}
        />
      );
      expect(scrollToSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: origResizeObserver,
      });
    }
  });
});

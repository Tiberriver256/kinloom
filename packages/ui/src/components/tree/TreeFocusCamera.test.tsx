/** @vitest-environment jsdom */
import type { ArchiveBundle, KinshipEdge, Person } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { buildArchivalTreeModel } from '../../lib/archivalTreeModel.js';
import { TreePage } from '../../pages/TreePage.js';
import { TreeKinshipLoom } from './TreeKinshipLoom.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePerson(overrides: Partial<Person> & { id: string; slug: string; full_name: string }): Person {
  const parts = overrides.full_name.split(' ');
  return {
    given_name: parts[0] ?? overrides.full_name,
    surname: parts[parts.length - 1] ?? 'Alder',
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

describe('Tree focus camera, two-color SVG focus rings, and Kinship Loom keyboard focus', () => {
  it('renders two-color non-scaling SVG focus rings on diagram cards, early-loss chips, and sibling toggles and pans offscreen focused nodes into the safe viewport', () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    try {
      const siteConfig = parseKinloomConfig({
        site: {
          title: 'Alder Archive',
          familyName: 'Alder',
          gedcomSourceName: 'ALDER_ARCHIVE',
          footerCredit: 'Alder Archive',
        },
      });

      const people: Person[] = [
        makePerson({
          id: 'p_root',
          slug: 'william-alder',
          full_name: 'William Alder',
          branch: 'alder',
          birth_year: 1780,
          birth_edtf: '1780',
          death_year: 1850,
          death_edtf: '1850',
        }),
        makePerson({
          id: 'p_spouse',
          slug: 'hannah-mercer',
          full_name: 'Hannah Mercer',
          surname: 'Mercer',
          branch: 'alder',
          birth_year: 1784,
          birth_edtf: '1784',
          death_year: 1855,
          death_edtf: '1855',
        }),
        makePerson({
          id: 'p_child_direct',
          slug: 'thomas-alder',
          full_name: 'Thomas Alder',
          branch: 'alder',
          birth_year: 1810,
          birth_edtf: '1810',
          death_year: 1880,
          death_edtf: '1880',
          lineage_group: 'pivot_ancestor',
        }),
        makePerson({
          id: 'p_early_loss',
          slug: 'baby-alder',
          full_name: 'Baby Alder',
          branch: 'alder',
          birth_year: 1812,
          birth_edtf: '1812',
          death_year: 1813,
          death_edtf: '1813',
        }),
        makePerson({
          id: 'p_sib_1',
          slug: 'sarah-alder',
          full_name: 'Sarah Alder',
          branch: 'alder',
          birth_year: 1814,
          birth_edtf: '1814',
          death_year: 1888,
          death_edtf: '1888',
        }),
        makePerson({
          id: 'p_sib_2',
          slug: 'james-alder',
          full_name: 'James Alder',
          branch: 'alder',
          birth_year: 1816,
          birth_edtf: '1816',
          death_year: 1890,
          death_edtf: '1890',
        }),
        makePerson({
          id: 'p_sib_3',
          slug: 'mary-alder',
          full_name: 'Mary Alder',
          branch: 'alder',
          birth_year: 1818,
          birth_edtf: '1818',
          death_year: 1892,
          death_edtf: '1892',
        }),
        makePerson({
          id: 'p_grandchild',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          branch: 'alder',
          birth_year: 1840,
          birth_edtf: '1840',
          death_year: 1910,
          death_edtf: '1910',
          lineage_group: 'descendant',
        }),
      ];

      const kinship: KinshipEdge[] = [
        { from: 'p_root', to: 'p_spouse', relation: 'spouse' },
        { from: 'p_root', to: 'p_child_direct', relation: 'parent' },
        { from: 'p_spouse', to: 'p_child_direct', relation: 'parent' },
        { from: 'p_root', to: 'p_early_loss', relation: 'parent' },
        { from: 'p_spouse', to: 'p_early_loss', relation: 'parent' },
        { from: 'p_root', to: 'p_sib_1', relation: 'parent' },
        { from: 'p_spouse', to: 'p_sib_1', relation: 'parent' },
        { from: 'p_root', to: 'p_sib_2', relation: 'parent' },
        { from: 'p_spouse', to: 'p_sib_2', relation: 'parent' },
        { from: 'p_root', to: 'p_sib_3', relation: 'parent' },
        { from: 'p_spouse', to: 'p_sib_3', relation: 'parent' },
        { from: 'p_child_direct', to: 'p_grandchild', relation: 'parent' },
      ];

      const { bundle }: { bundle: ArchiveBundle } = compileArchive({
        siteConfig,
        mode: 'public',
        places: [],
        sources: [],
        people: people.map((p) => ({
          id: p.id,
          slug: p.slug,
          full_name: p.full_name,
          given_name: p.given_name,
          surname: p.surname,
          alt_names: [],
          sex: p.sex,
          is_living: false,
          lineage_group: p.lineage_group,
          branch: p.branch,
          birth_edtf: p.birth_edtf,
          death_edtf: p.death_edtf,
          portrait_url: null,
        })),
        events: [],
        kinship,
      });

      const container = mountEl(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=spine&anchor=clara-alder']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const main = container.querySelector<HTMLElement>('main#main-content');
      expect(main).not.toBeNull();

      // Verify two-color non-scaling SVG focus rings on cards, early-loss chips, and sibling toggles
      const cards = [
        ...container.querySelectorAll<SVGGElement>('.tree-node-card:not(.tree-diagram-early-chip)'),
      ];
      expect(cards.length).toBeGreaterThan(0);
      for (const card of cards) {
        const halo = card.querySelector('.tree-focus-ring-halo');
        const stroke = card.querySelector('.tree-focus-ring-stroke');
        expect(halo).not.toBeNull();
        expect(stroke).not.toBeNull();
        expect(halo?.getAttribute('vector-effect')).toBe('non-scaling-stroke');
        expect(stroke?.getAttribute('vector-effect')).toBe('non-scaling-stroke');
      }

      const earlyChips = [...container.querySelectorAll<SVGGElement>('.tree-diagram-early-chip')];
      expect(earlyChips.length).toBeGreaterThan(0);
      expect(earlyChips[0]?.querySelector('.tree-focus-ring-stroke')).not.toBeNull();

      const siblingToggles = [...container.querySelectorAll<SVGGElement>('.tree-diagram-sibling-btn')];
      expect(siblingToggles.length).toBeGreaterThan(0);
      expect(siblingToggles[0]?.querySelector('.tree-focus-ring-stroke')).not.toBeNull();

      // Zoom in multiple times so nodes move outside the safe viewport, then focus a card
      const zoomInBtn = container.querySelector<HTMLButtonElement>(
        '.tree-zoom-controls button[aria-label="Zoom in"]'
      );
      expect(zoomInBtn).not.toBeNull();
      for (let i = 0; i < 4; i += 1) {
        act(() => {
          zoomInBtn?.click();
        });
      }

      // Pan far left via keyboard arrow so a card is offscreen
      for (let i = 0; i < 8; i += 1) {
        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
      }
      const panBefore = {
        x: Number(main?.dataset['panX']),
        y: Number(main?.dataset['panY']),
      };

      const origMatches = Element.prototype.matches;
      let simulateFocusVisible = false;
      vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        if (selector === ':focus-visible') {
          return simulateFocusVisible;
        }
        return origMatches.call(this, selector);
      });

      // 1. Pointer-initiated focus (not :focus-visible) must NEVER trigger a focus camera pan
      simulateFocusVisible = false;
      act(() => {
        cards[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      expect(Number(main?.dataset['panX'])).toBe(panBefore.x);
      expect(Number(main?.dataset['panY'])).toBe(panBefore.y);

      // 2. Active drag/pan state must NEVER trigger a focus camera pan even if :focus-visible is true
      simulateFocusVisible = true;
      main?.classList.add('is-dragging');
      act(() => {
        cards[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      expect(Number(main?.dataset['panX'])).toBe(panBefore.x);
      expect(Number(main?.dataset['panY'])).toBe(panBefore.y);

      main?.classList.remove('is-dragging');
      main?.classList.add('is-panning');
      act(() => {
        cards[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      expect(Number(main?.dataset['panX'])).toBe(panBefore.x);
      expect(Number(main?.dataset['panY'])).toBe(panBefore.y);
      main?.classList.remove('is-panning');

      // 3. Keyboard :focus-visible on an offscreen card pans minimally into safe viewport immediately (reduced motion)
      simulateFocusVisible = true;
      act(() => {
        cards[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      const panAfterFocus = {
        x: Number(main?.dataset['panX']),
        y: Number(main?.dataset['panY']),
      };
      expect(panAfterFocus.x !== panBefore.x || panAfterFocus.y !== panBefore.y).toBe(true);

      // Re-focusing the same card now that it is inside the safe viewport should NOT move the camera
      act(() => {
        cards[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      expect(Number(main?.dataset['panX'])).toBe(panAfterFocus.x);
      expect(Number(main?.dataset['panY'])).toBe(panAfterFocus.y);

      // Focusing an early-loss chip and sibling toggle invokes focus camera without errors
      act(() => {
        earlyChips[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        siblingToggles[0]?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('resets pointerInteractionRef on global Tab in TreeKinshipLoom so sibling label pill and dot receive two-color focus rings', () => {
    const people: Person[] = [
      makePerson({
        id: 'p_a',
        slug: 'william-alder',
        full_name: 'William Alder',
        branch: 'alder',
        birth_year: 1790,
        birth_edtf: '1790',
      }),
      makePerson({
        id: 'p_b',
        slug: 'thomas-alder',
        full_name: 'Thomas Alder',
        branch: 'alder',
        birth_year: 1825,
        birth_edtf: '1825',
      }),
    ];
    const model = buildArchivalTreeModel({
      people,
      kinship: [{ from: 'p_a', to: 'p_b', relation: 'parent' }],
      mode: 'full',
    });

    const container = mountEl(
      <TreeKinshipLoom model={model} selectedPersonId={null} familyLabel="Alder" onSelectPerson={vi.fn()} />
    );

    const svg = container.querySelector<SVGSVGElement>('svg');
    const firstNode = container.querySelector<SVGGElement>('[data-person-id="p_a"]');
    expect(svg).not.toBeNull();
    expect(firstNode).not.toBeNull();

    // Simulate a prior mouse pointerdown on the SVG (sets pointerInteractionRef = true)
    act(() => {
      svg?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });

    // Without keyboard navigation, pointer focus does not activate keyboard focus preview
    act(() => {
      firstNode?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    expect(firstNode?.getAttribute('data-keyboard-focus')).toBeNull();

    // Global Tab keydown outside SVG resets pointerInteractionRef
    act(() => {
      firstNode?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      firstNode?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });

    // Both the SVG dot and sibling label pill in KinshipLoomLabelsLayer receive keyboard focus state & SvgFocusRing
    expect(firstNode?.getAttribute('data-keyboard-focus')).toBe('true');
    expect(firstNode?.querySelector('.tree-focus-ring-stroke')).not.toBeNull();

    const siblingLabel = container.querySelector<SVGGElement>('[data-label-person-id="p_a"]');
    expect(siblingLabel?.getAttribute('data-keyboard-focus')).toBe('true');
    expect(siblingLabel?.querySelector('.kinship-loom-label-bg.is-keyboard-focus')).not.toBeNull();
    expect(siblingLabel?.querySelector('.tree-focus-ring-stroke')).not.toBeNull();
  });
});

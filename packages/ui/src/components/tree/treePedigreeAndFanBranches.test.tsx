/** @vitest-environment jsdom */
import type { KinshipEdge, Person } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TreeFanChart } from './TreeFanChart.js';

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

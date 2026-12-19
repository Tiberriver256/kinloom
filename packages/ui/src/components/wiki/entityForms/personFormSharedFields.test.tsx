/** @vitest-environment jsdom */
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseNaturalHistoricalDate } from './personFormAssist.js';
import {
  PersonLivingStatusFieldset,
  PersonOptionalDetails,
  PersonVitalDateField,
} from './personFormSharedFields.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function assertAllIdsUniqueAndDescribedByValid(container: HTMLElement): void {
  const ids = Array.from(container.querySelectorAll('[id]')).map((el) => el.id);
  expect(new Set(ids).size).toBe(ids.length);

  for (const label of container.querySelectorAll('label')) {
    const htmlFor = label.getAttribute('for');
    expect(htmlFor).toBeTruthy();
    expect(container.ownerDocument.getElementById(htmlFor!)).not.toBeNull();
  }

  for (const ctrl of container.querySelectorAll('[aria-describedby]')) {
    const refs = (ctrl.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    for (const ref of refs) {
      expect(container.ownerDocument.getElementById(ref)).not.toBeNull();
    }
  }
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('personFormSharedFields accessibility and control contracts', () => {
  it('uses explicit label htmlFor and avoids dangling aria-describedby on valid dates with chronology warnings', () => {
    const onChange = vi.fn();
    const onBlur = vi.fn();
    const chronologyId = 'chrono-warn-test';
    const warning = 'Death date is earlier than birth date.';

    const c = mountEl(
      <div>
        <PersonVitalDateField
          label="Birth date (optional)"
          helperText="Year, full date, or “about 1842”."
          placeholder="1845"
          value="1900"
          fullWidth={false}
          parsed={parseNaturalHistoricalDate('1900')}
          showInvalid={false}
          chronologyWarning={warning}
          chronologyId={chronologyId}
          uiStyles={{}}
          onChange={onChange}
          onBlur={onBlur}
        />
        <div id={chronologyId} role="alert">
          {warning}
        </div>
      </div>
    );

    assertAllIdsUniqueAndDescribedByValid(c);
    const label = c.querySelector('label')!;
    const input = c.querySelector('input')!;
    expect(label.textContent).toBe('Birth date (optional)');
    expect(input.id).toBe(label.getAttribute('for'));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')?.split(/\s+/)).toContain(chronologyId);
    expect(c.querySelector('.wiki-date-feedback.is-valid')).toBeNull();

    setControlValue(input, '1845');
    expect(onChange).toHaveBeenCalledWith('1845');
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it('renders invalid alert feedback and disabled state cleanly in PersonVitalDateField', () => {
    const parsed = parseNaturalHistoricalDate('not-a-date');
    const c = mountEl(
      <PersonVitalDateField
        label="Death date (optional)"
        helperText="Leave blank if unknown."
        placeholder="1915"
        value="not-a-date"
        fullWidth
        parsed={parsed}
        showInvalid
        chronologyWarning={null}
        chronologyId="chrono-unused"
        disabled
        uiStyles={{}}
        onChange={() => {}}
        onBlur={() => {}}
      />
    );

    assertAllIdsUniqueAndDescribedByValid(c);
    const input = c.querySelector('input')!;
    const alert = c.querySelector('[role="alert"]')!;
    expect(input.disabled).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')?.split(/\s+/)).toContain(alert.id);
    expect(alert.textContent).toBe(parsed.hint);
  });

  it('keeps unique IDs and radio groups when multiple shared field sets render together', () => {
    const onToggleA = vi.fn();
    const onToggleB = vi.fn();
    const onChangeSex = vi.fn();
    const onChangeLineage = vi.fn();

    const c = mountEl(
      <div>
        <PersonLivingStatusFieldset
          isLiving={false}
          uiStyles={{}}
          privacyNoticeSuffix="You can leave the birth date blank if you prefer."
          onToggleLiving={onToggleA}
        />
        <PersonLivingStatusFieldset
          isLiving
          disabled
          uiStyles={{}}
          privacyNoticeSuffix="Saving as living will clear the recorded death date."
          onToggleLiving={onToggleB}
        />
        <PersonOptionalDetails
          sex="M"
          lineageGroup="ancestor"
          uiStyles={{}}
          onChangeSex={onChangeSex}
          onChangeLineageGroup={onChangeLineage}
        />
        <PersonOptionalDetails
          sex="U"
          lineageGroup="collateral"
          disabled
          uiStyles={{}}
          onChangeSex={() => {}}
          onChangeLineageGroup={() => {}}
        />
      </div>
    );

    assertAllIdsUniqueAndDescribedByValid(c);
    const fieldsets = c.querySelectorAll('fieldset');
    const groupA = fieldsets[0]!.querySelector<HTMLInputElement>('input[type="radio"]')!.name;
    const groupB = fieldsets[1]!.querySelector<HTMLInputElement>('input[type="radio"]')!.name;
    expect(groupA).not.toBe(groupB);

    const livingRadioA = Array.from(fieldsets[0]!.querySelectorAll('label'))
      .find((el) => el.textContent?.includes('Living person'))!
      .querySelector<HTMLInputElement>('input[type="radio"]')!;
    act(() => {
      livingRadioA.click();
    });
    expect(onToggleA).toHaveBeenCalledWith(true);

    expect(fieldsets[0]!.querySelector('[data-testid="living-privacy-shield"]')).toBeNull();
    const shieldB = fieldsets[1]!.querySelector('[data-testid="living-privacy-shield"]')!;
    expect(shieldB.textContent).toContain('Saving as living will clear the recorded death date.');
    for (const r of fieldsets[1]!.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
      expect(r.disabled).toBe(true);
    }

    const selects = Array.from(c.querySelectorAll<HTMLSelectElement>('select'));
    setControlValue(selects[0]!, 'F');
    setControlValue(selects[1]!, 'collateral');
    expect(onChangeSex).toHaveBeenCalledWith('F');
    expect(onChangeLineage).toHaveBeenCalledWith('collateral');
    expect(selects[2]!.disabled).toBe(true);
    expect(selects[3]!.disabled).toBe(true);
  });
});

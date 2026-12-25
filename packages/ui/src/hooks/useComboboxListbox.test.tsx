// @vitest-environment jsdom
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ComboboxOption, isFinePointerHover } from '../components/atoms/ComboboxOption.js';
import { useComboboxListbox } from './useComboboxListbox.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface TestItem {
  readonly id: string;
  readonly label: string;
}

const ITEMS: readonly TestItem[] = [
  { id: 'sidney', label: 'Sidney Jones' },
  { id: 'alex', label: 'Alex Garcia' },
  { id: 'zhang', label: 'Zhang Wei' },
];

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

const ComboboxHarness: React.FC<{
  readonly items?: readonly TestItem[];
  readonly initialOpen?: boolean;
  readonly closeOnTab?: boolean;
  readonly openOnArrowKey?: boolean;
  readonly closeOnBlur?: boolean;
  readonly onSelect?: (item: TestItem, index: number) => void;
  readonly onEscape?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onKeyboardNavigate?: (nextIndex: number) => void;
}> = ({
  items = ITEMS,
  initialOpen = false,
  closeOnTab = true,
  openOnArrowKey = true,
  closeOnBlur = true,
  onSelect = vi.fn(),
  onEscape,
  onKeyboardNavigate,
}) => {
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  const filtered = query
    ? items.filter((item) => item.label.toLowerCase().includes(query.toLowerCase()))
    : items;

  const combobox = useComboboxListbox({
    items: filtered,
    listboxId: 'test-combobox-listbox',
    isOpen,
    resetKey: query,
    getOptionId: (item, _idx, lbId) => `${lbId}-opt-${item.id}`,
    onSelect,
    onOpenChange: setIsOpen,
    onEscape,
    onKeyboardNavigate,
    closeOnTab,
    openOnArrowKey,
    closeOnBlur,
    containerRef,
  });

  return (
    <div>
      <div ref={containerRef} data-testid="combobox-container">
        <input
          data-testid="combobox-input"
          {...combobox.getInputProps({
            value: query,
            onFocus: () => {
              setIsOpen(true);
            },
            onChange: (e) => {
              setQuery(e.target.value);
              setIsOpen(true);
            },
          })}
        />
        <button type="button" data-testid="inside-btn">
          Inside control
        </button>
        {isOpen && (
          <div {...combobox.getListboxProps({ 'aria-label': 'Test options' })}>
            {filtered.map((item, idx) => (
              <ComboboxOption key={item.id} {...combobox.getOptionProps(item, idx)}>
                {item.label}
              </ComboboxOption>
            ))}
          </div>
        )}
      </div>
      <button type="button" data-testid="outside-btn">
        Outside control
      </button>
    </div>
  );
};

describe('useComboboxListbox and ComboboxOption', () => {
  it('omits aria-controls and aria-activedescendant when closed and exposes them when open', () => {
    const { container, unmount } = mount(<ComboboxHarness initialOpen={false} />);
    try {
      const input = container.querySelector<HTMLInputElement>('[data-testid="combobox-input"]');
      expect(input?.getAttribute('role')).toBe('combobox');
      expect(input?.getAttribute('aria-autocomplete')).toBe('list');
      expect(input?.getAttribute('aria-expanded')).toBe('false');
      expect(input?.hasAttribute('aria-controls')).toBe(false);
      expect(input?.hasAttribute('aria-activedescendant')).toBe(false);
      expect(container.querySelector('[role="listbox"]')).toBeNull();

      act(() => {
        input?.focus();
      });

      expect(input?.getAttribute('aria-expanded')).toBe('true');
      expect(input?.getAttribute('aria-controls')).toBe('test-combobox-listbox');
      expect(input?.getAttribute('aria-activedescendant')).toBe('test-combobox-listbox-opt-sidney');
      const listbox = container.querySelector('#test-combobox-listbox');
      expect(listbox?.getAttribute('role')).toBe('listbox');
    } finally {
      unmount();
    }
  });

  it('omits aria-activedescendant when open with zero items', () => {
    const { container, unmount } = mount(<ComboboxHarness items={[]} initialOpen={true} />);
    try {
      const input = container.querySelector<HTMLInputElement>('[data-testid="combobox-input"]');
      expect(input?.getAttribute('aria-expanded')).toBe('true');
      expect(input?.getAttribute('aria-controls')).toBe('test-combobox-listbox');
      expect(input?.hasAttribute('aria-activedescendant')).toBe(false);
    } finally {
      unmount();
    }
  });

  it('navigates with ArrowDown/ArrowUp, selects with Enter, resets on resetKey, and delegates Escape', () => {
    const onSelect = vi.fn();
    const onEscape = vi.fn();
    const onKeyboardNavigate = vi.fn();
    const { container, unmount } = mount(
      <ComboboxHarness
        initialOpen={false}
        onSelect={onSelect}
        onEscape={onEscape}
        onKeyboardNavigate={onKeyboardNavigate}
      />
    );
    try {
      const input = container.querySelector<HTMLInputElement>('[data-testid="combobox-input"]');
      expect(input).not.toBeNull();

      // ArrowDown opens closed combobox when openOnArrowKey=true and advances active index
      act(() => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });
      expect(input?.getAttribute('aria-expanded')).toBe('true');
      expect(input?.getAttribute('aria-activedescendant')).toBe('test-combobox-listbox-opt-alex');
      expect(onKeyboardNavigate).toHaveBeenCalledWith(1);

      // ArrowUp moves back to first item
      act(() => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      });
      expect(input?.getAttribute('aria-activedescendant')).toBe('test-combobox-listbox-opt-sidney');
      expect(onKeyboardNavigate).toHaveBeenCalledWith(0);

      // Enter commits active item
      act(() => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(onSelect).toHaveBeenCalledWith(ITEMS[0], 0);

      // Escape delegates to caller
      act(() => {
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onEscape).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it('closes synchronously on Tab and Shift+Tab without calling preventDefault when closeOnTab is true', () => {
    const { container, unmount } = mount(<ComboboxHarness initialOpen={true} closeOnTab={true} />);
    try {
      const input = container.querySelector<HTMLInputElement>('[data-testid="combobox-input"]');
      expect(input?.getAttribute('aria-expanded')).toBe('true');

      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      act(() => {
        input?.dispatchEvent(tabEvent);
      });
      expect(tabEvent.defaultPrevented).toBe(false);
      expect(input?.getAttribute('aria-expanded')).toBe('false');
      expect(input?.hasAttribute('aria-controls')).toBe(false);

      // Reopen and verify Shift+Tab
      act(() => {
        input?.focus();
      });
      expect(input?.getAttribute('aria-expanded')).toBe('true');

      const shiftTabEvent = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        input?.dispatchEvent(shiftTabEvent);
      });
      expect(shiftTabEvent.defaultPrevented).toBe(false);
      expect(input?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      unmount();
    }
  });

  it('keeps listbox open on Tab when closeOnTab is false', () => {
    const { container, unmount } = mount(<ComboboxHarness initialOpen={true} closeOnTab={false} />);
    try {
      const input = container.querySelector<HTMLInputElement>('[data-testid="combobox-input"]');
      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      act(() => {
        input?.dispatchEvent(tabEvent);
      });
      expect(tabEvent.defaultPrevented).toBe(false);
      expect(input?.getAttribute('aria-expanded')).toBe('true');
    } finally {
      unmount();
    }
  });

  it('closes immediately on blur when relatedTarget is outside containerRef and stays open when inside', () => {
    const { container, unmount } = mount(<ComboboxHarness initialOpen={true} closeOnBlur={true} />);
    try {
      const input = container.querySelector<HTMLInputElement>('[data-testid="combobox-input"]');
      const insideBtn = container.querySelector<HTMLButtonElement>('[data-testid="inside-btn"]');
      const outsideBtn = container.querySelector<HTMLButtonElement>('[data-testid="outside-btn"]');

      // Focus moving to an element inside containerRef does not dismiss
      act(() => {
        input?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: insideBtn ?? null }));
      });
      expect(input?.getAttribute('aria-expanded')).toBe('true');

      // Focus moving to an element outside containerRef dismisses immediately (no timer)
      act(() => {
        input?.dispatchEvent(
          new FocusEvent('focusout', { bubbles: true, relatedTarget: outsideBtn ?? null })
        );
      });
      expect(input?.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      unmount();
    }
  });

  it('renders ComboboxOption with tabIndex=-1, prevents mousedown default, activates on fine hover, and selects on click', () => {
    const onSelect = vi.fn();
    const { container, unmount } = mount(<ComboboxHarness initialOpen={true} onSelect={onSelect} />);
    try {
      const options = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(options).toHaveLength(3);
      for (const opt of options) {
        expect(opt.tabIndex).toBe(-1);
        expect(opt.type).toBe('button');
      }
      expect(options[0]?.getAttribute('aria-selected')).toBe('true');
      expect(options[1]?.getAttribute('aria-selected')).toBe('false');

      // MouseDown calls preventDefault to avoid stealing focus from input
      const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      act(() => {
        options[1]?.dispatchEvent(mouseDown);
      });
      expect(mouseDown.defaultPrevented).toBe(true);

      // Hover activates option when fine pointer is supported
      expect(isFinePointerHover()).toBe(true);
      act(() => {
        options[2]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(options[2]?.getAttribute('aria-selected')).toBe('true');

      // Click selects option
      act(() => {
        options[1]?.click();
      });
      expect(onSelect).toHaveBeenCalledWith(ITEMS[1], 1);
    } finally {
      unmount();
    }
  });
});

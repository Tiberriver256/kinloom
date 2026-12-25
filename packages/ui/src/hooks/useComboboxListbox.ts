import type React from 'react';
import { useCallback, useId, useMemo, useState } from 'react';
import type { ComboboxOptionProps } from '../components/atoms/ComboboxOption.js';
import { searchNavNext, searchNavPrev, searchNavReset } from '../lib/searchNavigation.js';

export type ComboboxInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'role' | 'aria-autocomplete' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant'
> & {
  readonly role: 'combobox';
  readonly 'aria-autocomplete': 'list';
  readonly 'aria-expanded': boolean;
  readonly 'aria-controls': string | undefined;
  readonly 'aria-activedescendant': string | undefined;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onBlur: (event: React.FocusEvent<HTMLInputElement>) => void;
};

export type ComboboxListboxProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'id' | 'role'> & {
  readonly id: string;
  readonly role: 'listbox';
};

export type ComboboxOptionBindingProps = Omit<ComboboxOptionProps, 'children'>;

export interface UseComboboxListboxOptions<T> {
  readonly items: readonly T[];
  readonly listboxId?: string | undefined;
  readonly isOpen: boolean;
  readonly isListboxMounted?: boolean | undefined;
  readonly resetKey?: string | undefined;
  readonly getOptionId: (item: T, index: number, listboxId: string) => string;
  readonly onSelect: (item: T, index: number) => void;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onEscape?: ((event: React.KeyboardEvent<HTMLInputElement>) => void) | undefined;
  readonly onKeyboardNavigate?: ((nextIndex: number) => void) | undefined;
  readonly closeOnTab?: boolean | undefined;
  readonly openOnArrowKey?: boolean | undefined;
  readonly closeOnBlur?: boolean | undefined;
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
}

export interface UseComboboxListboxResult<T> {
  readonly listboxId: string;
  readonly activeIndex: number;
  readonly activeItem: T | undefined;
  readonly activeOptionId: string | undefined;
  readonly setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly moveNext: () => void;
  readonly movePrev: () => void;
  readonly getInputProps: (
    overrides?: Omit<
      React.InputHTMLAttributes<HTMLInputElement>,
      'role' | 'aria-autocomplete' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant'
    >
  ) => ComboboxInputProps;
  readonly getListboxProps: (
    overrides?: Omit<React.HTMLAttributes<HTMLDivElement>, 'id' | 'role'>
  ) => ComboboxListboxProps;
  readonly getOptionProps: (
    item: T,
    index: number,
    overrides?: Omit<ComboboxOptionProps, 'id' | 'isActive' | 'onActivate' | 'onSelect' | 'children'>
  ) => ComboboxOptionBindingProps;
}

/**
 * Shared WAI-ARIA APG Combobox with Listbox Popup hook.
 * Enforces conditional `aria-controls`, `aria-expanded`, and `aria-activedescendant`,
 * Arrow/Enter/Escape navigation, synchronous Tab dismissal without `preventDefault()`,
 * and containment-checked blur dismissal.
 */
export function useComboboxListbox<T>({
  items,
  listboxId: providedListboxId,
  isOpen,
  isListboxMounted,
  resetKey,
  getOptionId,
  onSelect,
  onOpenChange,
  onEscape,
  onKeyboardNavigate,
  closeOnTab = false,
  openOnArrowKey = false,
  closeOnBlur = false,
  containerRef,
}: UseComboboxListboxOptions<T>): UseComboboxListboxResult<T> {
  const generatedListboxId = useId();
  const listboxId = providedListboxId ?? generatedListboxId;
  const resolvedMounted = isListboxMounted ?? isOpen;

  const [rawActiveIdx, setRawActiveIdx] = useState(searchNavReset);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);

  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    setRawActiveIdx(searchNavReset());
  }

  const activeIndex = useMemo(() => {
    if (items.length === 0) {
      return -1;
    }
    return Math.max(0, Math.min(rawActiveIdx, items.length - 1));
  }, [rawActiveIdx, items.length]);

  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
  const activeOptionId =
    activeItem !== undefined ? getOptionId(activeItem, activeIndex, listboxId) : undefined;

  const moveNext = useCallback((): void => {
    const clampedPrev = activeIndex < 0 ? 0 : activeIndex;
    const next = searchNavNext(clampedPrev, items.length);
    setRawActiveIdx(next);
    onKeyboardNavigate?.(next);
  }, [activeIndex, items.length, onKeyboardNavigate]);

  const movePrev = useCallback((): void => {
    const clampedPrev = activeIndex < 0 ? 0 : activeIndex;
    const next = searchNavPrev(clampedPrev);
    setRawActiveIdx(next);
    onKeyboardNavigate?.(next);
  }, [activeIndex, onKeyboardNavigate]);

  const getInputProps: UseComboboxListboxResult<T>['getInputProps'] = useCallback(
    (overrides) => {
      const userOnKeyDown = overrides?.onKeyDown;
      const userOnBlur = overrides?.onBlur;

      return {
        ...overrides,
        role: 'combobox',
        'aria-autocomplete': 'list',
        'aria-expanded': resolvedMounted,
        'aria-controls': resolvedMounted ? listboxId : undefined,
        'aria-activedescendant': resolvedMounted ? activeOptionId : undefined,
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>): void => {
          if (event.key === 'ArrowDown') {
            if (openOnArrowKey || items.length > 0) {
              event.preventDefault();
              if (openOnArrowKey && !isOpen) {
                onOpenChange?.(true);
              }
              moveNext();
            }
          } else if (event.key === 'ArrowUp') {
            if (openOnArrowKey || items.length > 0) {
              event.preventDefault();
              if (openOnArrowKey && !isOpen) {
                onOpenChange?.(true);
              }
              movePrev();
            }
          } else if (event.key === 'Enter' && resolvedMounted && activeItem !== undefined) {
            event.preventDefault();
            onSelect(activeItem, activeIndex);
          } else if (event.key === 'Escape' && onEscape) {
            onEscape(event);
          } else if (
            event.key === 'Tab' &&
            closeOnTab &&
            isOpen &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey
          ) {
            onOpenChange?.(false);
          }
          userOnKeyDown?.(event);
        },
        onBlur: (event: React.FocusEvent<HTMLInputElement>): void => {
          if (closeOnBlur && isOpen) {
            const nextFocus = event.relatedTarget;
            if (!(nextFocus instanceof Node && containerRef?.current?.contains(nextFocus))) {
              onOpenChange?.(false);
            }
          }
          userOnBlur?.(event);
        },
      };
    },
    [
      activeIndex,
      activeItem,
      activeOptionId,
      closeOnBlur,
      closeOnTab,
      containerRef,
      isOpen,
      items.length,
      listboxId,
      moveNext,
      movePrev,
      onEscape,
      onOpenChange,
      onSelect,
      openOnArrowKey,
      resolvedMounted,
    ]
  );

  const getListboxProps: UseComboboxListboxResult<T>['getListboxProps'] = useCallback(
    (overrides) => ({
      ...overrides,
      id: listboxId,
      role: 'listbox',
    }),
    [listboxId]
  );

  const getOptionProps: UseComboboxListboxResult<T>['getOptionProps'] = useCallback(
    (item, index, overrides) => ({
      ...overrides,
      id: getOptionId(item, index, listboxId),
      isActive: index === activeIndex,
      onActivate: () => {
        setRawActiveIdx(index);
      },
      onSelect: () => {
        onSelect(item, index);
      },
    }),
    [activeIndex, getOptionId, listboxId, onSelect]
  );

  return {
    listboxId,
    activeIndex,
    activeItem,
    activeOptionId,
    setActiveIndex: setRawActiveIdx,
    moveNext,
    movePrev,
    getInputProps,
    getListboxProps,
    getOptionProps,
  };
}

export type FieldErrorMap<K extends string = string> = Readonly<Partial<Record<K, string>>>;

export type MutableFieldErrorMap<K extends string = string> = Partial<Record<K, string>>;

export interface FieldAriaProps {
  readonly 'aria-invalid'?: 'true';
  readonly 'aria-describedby'?: string;
}

export interface BuildFieldAriaOptions {
  readonly errorId: string;
  readonly hasError: boolean;
  readonly describedBy?: readonly (string | null | undefined | false)[];
}

/**
 * Returns true when at least one field in the map has a non-empty error string.
 */
export function hasFieldErrors<K extends string>(errors: FieldErrorMap<K>): boolean {
  for (const value of Object.values(errors)) {
    if (typeof value === 'string' && value.length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the first non-empty error string in the map, or null if none exist.
 */
export function getFirstFieldError<K extends string>(errors: FieldErrorMap<K>): string | null {
  for (const value of Object.values(errors)) {
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return null;
}

/**
 * Returns a copy of the error map with the given key removed, or the original
 * map reference when the key was not present.
 */
export function clearFieldError<K extends string>(errors: FieldErrorMap<K>, key: K): FieldErrorMap<K> {
  if (!errors[key]) {
    return errors;
  }
  const next: MutableFieldErrorMap<K> = { ...errors };
  delete next[key];
  return next;
}

/**
 * Returns a copy of the error map with all specified keys removed, or the
 * original map reference when none of the keys were present.
 */
export function clearFieldErrors<K extends string>(
  errors: FieldErrorMap<K>,
  keys: readonly K[]
): FieldErrorMap<K> {
  let changed = false;
  const next: MutableFieldErrorMap<K> = { ...errors };
  for (const key of keys) {
    if (next[key]) {
      delete next[key];
      changed = true;
    }
  }
  return changed ? next : errors;
}

/**
 * Builds WCAG-compliant `aria-invalid` and `aria-describedby` props while
 * omitting undefined properties to satisfy `exactOptionalPropertyTypes`.
 */
export function buildFieldAriaProps(options: BuildFieldAriaOptions): FieldAriaProps {
  const ids: string[] = [];
  if (options.describedBy) {
    for (const id of options.describedBy) {
      if (id) {
        ids.push(id);
      }
    }
  }
  if (options.hasError) {
    ids.push(options.errorId);
  }
  const result: { 'aria-invalid'?: 'true'; 'aria-describedby'?: string } = {};
  if (options.hasError) {
    result['aria-invalid'] = 'true';
  }
  if (ids.length > 0) {
    result['aria-describedby'] = ids.join(' ');
  }
  return result;
}

/**
 * Moves keyboard focus to the first descendant control marked with
 * `aria-invalid="true"` inside the given container.
 */
export function focusFirstInvalidControl(container: ParentNode | null): HTMLElement | null {
  const firstInvalid = container?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? null;
  if (firstInvalid) {
    if (typeof firstInvalid.scrollIntoView === 'function') {
      firstInvalid.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    firstInvalid.focus();
  }
  return firstInvalid;
}

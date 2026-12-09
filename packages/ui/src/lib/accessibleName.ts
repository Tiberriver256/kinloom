/**
 * Shared accessible naming helpers implementing WCAG 2.2 SC 2.5.3 (Label in Name)
 * Technique G208: include the exact visible label text at the start of the
 * accessible name before any supplemental screen-reader context.
 */

export type AccessibleLabelToken = string | number | null | undefined | false;

export interface AccessibleNameOptions {
  /** Separator inserted between visible label and supplemental context. Defaults to `' — '`. */
  readonly separator?: string;
}

/**
 * Normalizes whitespace (including non-breaking spaces) into single ASCII spaces
 * and trims leading/trailing whitespace.
 */
export function normalizeAccessibleText(text: string): string {
  return text.replace(/[\s\u00A0]+/g, ' ').trim();
}

/**
 * Joins one or more visible label tokens into a normalized string, omitting
 * nullish, boolean false, or blank tokens.
 */
export function formatVisibleLabel(parts: string | readonly AccessibleLabelToken[]): string {
  if (typeof parts === 'string') {
    return normalizeAccessibleText(parts);
  }
  const normalized: string[] = [];
  for (const part of parts) {
    if (part === null || part === undefined || part === false) {
      continue;
    }
    const text = normalizeAccessibleText(String(part));
    if (text.length > 0) {
      normalized.push(text);
    }
  }
  return normalized.join(' ');
}

/**
 * Builds an accessible name prefixed with the exact visible label text,
 * followed by optional supplemental context for screen readers.
 *
 * - Returns `visible` unchanged when `context` is empty or matches `visible`
 *   case-insensitively.
 * - Falls back to `context` when `visible` is empty.
 */
export function buildAccessibleName(
  visibleLabel: string | readonly AccessibleLabelToken[],
  context?: string | readonly AccessibleLabelToken[],
  options?: AccessibleNameOptions
): string {
  const visible = formatVisibleLabel(visibleLabel);
  const extra = context === undefined ? '' : formatVisibleLabel(context);

  if (visible.length === 0) {
    return extra;
  }
  if (extra.length === 0) {
    return visible;
  }
  if (extra.toLowerCase() === visible.toLowerCase()) {
    return visible;
  }

  const separator = options?.separator ?? ' — ';
  return `${visible}${separator}${extra}`;
}

/**
 * Verifies that the normalized visible label text is contained within the
 * normalized accessible name (case-insensitive), per WCAG 2.2 SC 2.5.3.
 */
export function hasVisibleLabelInName(visibleLabel: string, accessibleName: string): boolean {
  const normalizedVisible = normalizeAccessibleText(visibleLabel).toLowerCase();
  if (normalizedVisible.length === 0) {
    return true;
  }
  const normalizedName = normalizeAccessibleText(accessibleName).toLowerCase();
  return normalizedName.includes(normalizedVisible);
}

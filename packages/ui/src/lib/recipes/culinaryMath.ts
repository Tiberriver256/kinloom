import { UI_RECIPE_COURSE_LABELS, type UiRecipeCourse, type UiRecipeIngredient } from './schemas.js';

export function formatRecipeCourseLabel(course: UiRecipeCourse): string {
  return UI_RECIPE_COURSE_LABELS[course];
}

export function formatRecipeDuration(minutes: number | null): string | null {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) {
    return null;
  }
  const rounded = Math.trunc(minutes);
  if (rounded === 0) {
    return '0 min';
  }
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hours === 0) {
    return `${mins} min`;
  }
  if (mins === 0) {
    return `${hours} hr`;
  }
  return `${hours} hr ${mins} min`;
}

export function formatTotalRecipeDuration(
  prepMinutes: number | null,
  cookMinutes: number | null
): string | null {
  if (prepMinutes === null && cookMinutes === null) {
    return null;
  }
  return formatRecipeDuration((prepMinutes ?? 0) + (cookMinutes ?? 0));
}

/**
 * Joins numeric quantities and short culinary/count units with `\u00A0` so numbers and units
 * never orphan across line breaks (`45\u00A0min`, `1\u00A0hr\u00A035\u00A0min`, `8\u00A0cakes`).
 */
export function formatWithNonBreakingUnits(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  return raw.replace(/(\d|[¼½¾⅓⅔⅛⅜⅝⅞])\s+([a-zA-Z]+)/g, '$1\u00A0$2');
}

export const RECIPE_SCALE_FACTORS = [0.5, 1, 2, 3] as const;
export type RecipeScaleFactor = (typeof RECIPE_SCALE_FACTORS)[number];

const UNICODE_FRACTIONS: Readonly<Record<string, number>> = {
  '⅛': 0.125,
  '¼': 0.25,
  '⅓': 1 / 3,
  '⅜': 0.375,
  '½': 0.5,
  '⅝': 0.625,
  '⅔': 2 / 3,
  '¾': 0.75,
  '⅞': 0.875,
};

const DISPLAY_FRACTIONS: readonly { readonly value: number; readonly glyph: string }[] = [
  { value: 0.125, glyph: '⅛' },
  { value: 0.25, glyph: '¼' },
  { value: 1 / 3, glyph: '⅓' },
  { value: 0.375, glyph: '⅜' },
  { value: 0.5, glyph: '½' },
  { value: 0.625, glyph: '⅝' },
  { value: 2 / 3, glyph: '⅔' },
  { value: 0.75, glyph: '¾' },
  { value: 0.875, glyph: '⅞' },
];

export function parseSingleCulinaryQuantity(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed in UNICODE_FRACTIONS) {
    return UNICODE_FRACTIONS[trimmed] ?? null;
  }
  const mixedUnicode = /^(\d+)\s*([⅛¼⅓⅜½⅝⅔¾⅞])$/.exec(trimmed);
  if (mixedUnicode) {
    const whole = Number(mixedUnicode[1]);
    const frac = UNICODE_FRACTIONS[mixedUnicode[2] ?? ''] ?? 0;
    return whole + frac;
  }
  const mixedSlash = /^(\d+)\s+(\d+)\/(\d+)$/.exec(trimmed);
  if (mixedSlash) {
    const whole = Number(mixedSlash[1]);
    const num = Number(mixedSlash[2]);
    const den = Number(mixedSlash[3]);
    return den > 0 ? whole + num / den : null;
  }
  const simpleSlash = /^(\d+)\/(\d+)$/.exec(trimmed);
  if (simpleSlash) {
    const num = Number(simpleSlash[1]);
    const den = Number(simpleSlash[2]);
    return den > 0 ? num / den : null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return null;
}

function formatScaledNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '0';
  }
  const roundedNearInt = Math.round(value);
  if (Math.abs(value - roundedNearInt) < 0.02) {
    return String(roundedNearInt);
  }
  const whole = Math.floor(value + 0.01);
  const remainder = value - whole;
  for (const candidate of DISPLAY_FRACTIONS) {
    if (Math.abs(remainder - candidate.value) < 0.01) {
      return whole > 0 ? `${whole}${candidate.glyph}` : candidate.glyph;
    }
  }
  return Number(value.toFixed(2)).toString();
}

export interface CulinaryRangeParts {
  readonly left: string;
  readonly separator: '-' | '–';
  readonly right: string;
}

/**
 * Splits a trimmed culinary quantity range (e.g. `"4-5"` or `"1 – 1½"`) at its
 * first hyphen or en-dash separator in linear time without regex backtracking.
 */
export function splitCulinaryRange(trimmed: string): CulinaryRangeParts | null {
  const hyphenIndex = trimmed.indexOf('-', 1);
  const enDashIndex = trimmed.indexOf('–', 1);
  let separatorIndex = -1;
  if (hyphenIndex !== -1 && enDashIndex !== -1) {
    separatorIndex = Math.min(hyphenIndex, enDashIndex);
  } else {
    separatorIndex = hyphenIndex !== -1 ? hyphenIndex : enDashIndex;
  }
  if (separatorIndex <= 0 || separatorIndex >= trimmed.length - 1) {
    return null;
  }
  const left = trimmed.slice(0, separatorIndex).trim();
  const right = trimmed.slice(separatorIndex + 1).trim();
  if (!left || !right) {
    return null;
  }
  return {
    left,
    separator: trimmed[separatorIndex] === '–' ? '–' : '-',
    right,
  };
}

export function scaleRecipeQuantity(quantity: string, factor: number): string {
  const trimmed = quantity.trim();
  if (!trimmed || !Number.isFinite(factor) || factor <= 0 || factor === 1) {
    return trimmed;
  }
  const range = splitCulinaryRange(trimmed);
  if (range) {
    const left = parseSingleCulinaryQuantity(range.left);
    const right = parseSingleCulinaryQuantity(range.right);
    if (left !== null && right !== null) {
      return `${formatScaledNumber(left * factor)}${range.separator}${formatScaledNumber(right * factor)}`;
    }
  }
  const single = parseSingleCulinaryQuantity(trimmed);
  if (single !== null) {
    return formatScaledNumber(single * factor);
  }
  return trimmed;
}

export function scaleRecipeIngredient(ingredient: UiRecipeIngredient, factor: number): UiRecipeIngredient {
  if (factor === 1) {
    return ingredient;
  }
  return {
    ...ingredient,
    quantity: scaleRecipeQuantity(ingredient.quantity, factor),
  };
}

export interface RecipeServingsFormatOptions {
  readonly inflectUnit?: ((unit: string, quantity: string) => string) | undefined;
}

const LEADING_SERVINGS_QUANTITY_RE = /^(\d+(?:\s+\d+\/\d+|[⅛¼⅓⅜½⅝⅔¾⅞]|\.\d+|\/\d+)?|[⅛¼⅓⅜½⅝⅔¾⅞])\s+/;

export function scaleRecipeServingsLabel(
  servings: string,
  factor: number,
  options: RecipeServingsFormatOptions = {}
): string {
  const trimmed = servings.trim();
  if (!trimmed) {
    return '';
  }
  const shouldScale = Number.isFinite(factor) && factor > 0 && factor !== 1;
  if (!shouldScale && !options.inflectUnit) {
    return formatWithNonBreakingUnits(trimmed) ?? trimmed;
  }
  const leadMatch = LEADING_SERVINGS_QUANTITY_RE.exec(trimmed);
  if (leadMatch) {
    const rawQty = leadMatch[1] ?? '';
    const rawNoun = trimmed.slice(leadMatch[0].length).trim();
    const scaledQty = shouldScale ? scaleRecipeQuantity(rawQty, factor) : rawQty;
    const noun = options.inflectUnit ? options.inflectUnit(rawNoun, scaledQty) : rawNoun;
    return `${scaledQty}\u00A0${noun}`;
  }
  return formatWithNonBreakingUnits(trimmed) ?? trimmed;
}

export interface RecipeIngredientGroup {
  readonly group: string;
  readonly items: readonly UiRecipeIngredient[];
}

/**
 * Groups ingredients by their `group` heading while preserving original declaration order.
 */
export function groupRecipeIngredients(
  ingredients: readonly UiRecipeIngredient[]
): readonly RecipeIngredientGroup[] {
  const groups: Array<{ group: string; items: UiRecipeIngredient[] }> = [];
  const byName = new Map<string, { group: string; items: UiRecipeIngredient[] }>();
  for (const ingredient of ingredients) {
    const key = ingredient.group.trim();
    let bucket = byName.get(key);
    if (!bucket) {
      bucket = { group: key, items: [] };
      byName.set(key, bucket);
      groups.push(bucket);
    }
    bucket.items.push(ingredient);
  }
  return groups;
}

export interface RecipeIngredientParts {
  readonly measure: string;
  readonly rest: string;
}

export interface RecipeIngredientFormatOptions {
  readonly inflectUnit?: ((unit: string, quantity: string) => string) | undefined;
}

export function assembleRecipeIngredientParts(
  ingredient: UiRecipeIngredient,
  options: RecipeIngredientFormatOptions = {}
): RecipeIngredientParts {
  const qty = ingredient.quantity.trim();
  const rawUnit = ingredient.unit.trim();
  const unit = options.inflectUnit ? options.inflectUnit(rawUnit, qty) : rawUnit;
  const measure = [qty, unit].filter(Boolean).join(' ');
  const tail = ingredient.note.trim() ? `, ${ingredient.note.trim()}` : '';
  return {
    measure,
    rest: `${ingredient.item.trim()}${tail}`,
  };
}

export function formatRecipeIngredientLine(
  ingredient: UiRecipeIngredient,
  options: RecipeIngredientFormatOptions = {}
): string {
  const { measure, rest } = assembleRecipeIngredientParts(ingredient, options);
  return measure ? `${measure} ${rest}` : rest;
}

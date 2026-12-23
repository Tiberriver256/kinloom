import {
  assembleRecipeIngredientParts,
  formatRecipeIngredientLine,
  parseSingleCulinaryQuantity,
  type RecipeIngredientParts,
  scaleRecipeServingsLabel,
  splitCulinaryRange,
} from '../../lib/recipes/culinaryMath.js';
import type { UiRecipeCardSide, UiRecipeIngredient } from '../../lib/recipes/schemas.js';

const CULINARY_SINGULAR_PLURAL_PAIRS: readonly (readonly [string, string])[] = [
  ['cup', 'cups'],
  ['teaspoon', 'teaspoons'],
  ['tablespoon', 'tablespoons'],
  ['ounce', 'ounces'],
  ['fluid ounce', 'fluid ounces'],
  ['pound', 'pounds'],
  ['pint', 'pints'],
  ['quart', 'quarts'],
  ['gallon', 'gallons'],
  ['pinch', 'pinches'],
  ['dash', 'dashes'],
  ['clove', 'cloves'],
  ['slice', 'slices'],
  ['loaf', 'loaves'],
  ['sprig', 'sprigs'],
  ['stalk', 'stalks'],
  ['can', 'cans'],
  ['jar', 'jars'],
  ['quart jar', 'quart jars'],
  ['pint jar', 'pint jars'],
  ['stick', 'sticks'],
  ['piece', 'pieces'],
  ['sheet', 'sheets'],
  ['head', 'heads'],
  ['bunch', 'bunches'],
  ['ear', 'ears'],
  ['drop', 'drops'],
  ['cake', 'cakes'],
  ['biscuit', 'biscuits'],
  ['roll', 'rolls'],
  ['cookie', 'cookies'],
  ['muffin', 'muffins'],
  ['scone', 'scones'],
  ['pie', 'pies'],
  ['tart', 'tarts'],
  ['serving', 'servings'],
  ['portion', 'portions'],
  ['batch', 'batches'],
  ['egg', 'eggs'],
  ['egg white', 'egg whites'],
  ['egg yolk', 'egg yolks'],
];

const TO_SINGULAR = new Map<string, string>();
const TO_PLURAL = new Map<string, string>();

for (const [singular, plural] of CULINARY_SINGULAR_PLURAL_PAIRS) {
  TO_SINGULAR.set(singular, singular);
  TO_SINGULAR.set(plural, singular);
  TO_PLURAL.set(singular, plural);
  TO_PLURAL.set(plural, plural);
}

function matchCapitalization(source: string, target: string): string {
  if (!source || !target) {
    return target;
  }
  if (source === source.toUpperCase() && source !== source.toLowerCase()) {
    return target.toUpperCase();
  }
  const first = source[0];
  if (first && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return target.charAt(0).toUpperCase() + target.slice(1);
  }
  return target;
}

/**
 * Parses a culinary quantity string (including ranges like `4-5` or `1–1½`)
 * and returns the governing numeric amount used for singular/plural agreement.
 */
export function parseCulinaryAmountForAgreement(quantity: string): number | null {
  const trimmed = quantity.trim();
  if (!trimmed) {
    return null;
  }
  const range = splitCulinaryRange(trimmed);
  if (range) {
    const right = parseSingleCulinaryQuantity(range.right);
    if (right !== null) {
      return right;
    }
  }
  return parseSingleCulinaryQuantity(trimmed);
}

/**
 * Inflects known full-word culinary units (`cup` <-> `cups`, `loaf` <-> `loaves`, etc.)
 * based on numeric quantity (`0 < amount <= 1` singular; `amount > 1` plural),
 * while leaving abbreviations (`tsp`, `tbsp`, `oz`, `g`, `ml`) untouched.
 */
export function inflectCulinaryUnit(unit: string, quantity: string): string {
  const trimmedUnit = unit.trim();
  if (!trimmedUnit) {
    return '';
  }
  const amount = parseCulinaryAmountForAgreement(quantity);
  if (amount === null || amount <= 0) {
    return trimmedUnit;
  }
  const lower = trimmedUnit.toLowerCase();
  const isSingularAmount = amount <= 1.0001;
  const mapped = isSingularAmount ? TO_SINGULAR.get(lower) : TO_PLURAL.get(lower);
  if (!mapped) {
    return trimmedUnit;
  }
  return matchCapitalization(trimmedUnit, mapped);
}

export type FormattedCulinaryIngredientParts = RecipeIngredientParts;

export function formatCulinaryIngredientParts(
  ingredient: UiRecipeIngredient
): FormattedCulinaryIngredientParts {
  return assembleRecipeIngredientParts(ingredient, { inflectUnit: inflectCulinaryUnit });
}

export function formatCulinaryIngredientLine(ingredient: UiRecipeIngredient): string {
  return formatRecipeIngredientLine(ingredient, { inflectUnit: inflectCulinaryUnit });
}

/**
 * Scales a recipe's yield/servings string (`"8 cakes"`, `"2 loaves"`, `"1 cake"`)
 * with proper singular/plural noun agreement and non-breaking `\u00A0` glue.
 */
export function formatCulinaryServingsLabel(servings: string, factor: number): string {
  return scaleRecipeServingsLabel(servings, factor, { inflectUnit: inflectCulinaryUnit });
}

const RECIPE_PHOTO_ALT_PHRASE: Readonly<Record<UiRecipeCardSide, (title: string) => string>> = {
  front: (title) => `${title} recipe card, front side`,
  back: (title) => `${title} recipe card, back side`,
  page: (title) => `${title} cookbook page`,
  dish: (title) => `Prepared ${title}`,
  other: (title) => `${title} recipe archive item`,
};

/**
 * Builds concise, non-uppercase `alt` text for a recipe photograph without
 * "Image of..."/"Photo of..." lead-ins and without duplicating the visible caption.
 */
export function formatRecipePhotoAlt(
  recipeTitle: string,
  cardSide: UiRecipeCardSide,
  visibleCaption?: string
): string {
  const cleanTitle = recipeTitle.trim() || 'Family recipe';
  const candidate = RECIPE_PHOTO_ALT_PHRASE[cardSide](cleanTitle);
  if (visibleCaption) {
    const normCandidate = candidate.replace(/\.$/, '').trim().toLowerCase();
    const normCaption = visibleCaption.trim().replace(/\.$/, '').trim().toLowerCase();
    if (normCandidate === normCaption) {
      return '';
    }
  }
  return candidate;
}

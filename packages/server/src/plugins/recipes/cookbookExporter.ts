import { scrubLivingNames } from '@kinloom/core';
import { z } from 'zod';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { deflateBytes, inflateBytes, type PreparedPdfImage, preparePdfImage } from './pdfImages.js';
import {
  buildPdfCidWidthsArray,
  buildToUnicodeCmapStream,
  decodeHexToBytes,
  encodePdfUtf16BeHex,
  isCjkCodePoint,
  measureUnicodeTextWidth,
  type ParsedTrueTypeFont,
  parseTrueTypeFont,
  type SubsetFontResult,
  subsetTrueTypeFont,
} from './pdfTrueType.js';
import type { PublicRecipeAncestorRef } from './presenters.js';
import {
  type RecipeCommentRecord,
  type RecipeCourse,
  RecipeCourseSchema,
  type RecipePhotoRecord,
  type RecipeRecord,
  redactLivingRecipeAttribution,
} from './schemas.js';

/** Hard upper bound on recipes compiled in a single cookbook export job to prevent memory exhaustion. */
export const MAX_COOKBOOK_RECIPES = 150 as const;
/** Maximum pixel edge for embedded cookbook photos. */
export const MAX_COOKBOOK_PHOTO_EDGE_PX = 1200 as const;
/** Maximum byte size for any single embedded cookbook photo (1.5 MiB). */
export const MAX_COOKBOOK_PHOTO_BYTES = 1_572_864 as const;
/** Maximum cumulative byte budget for all embedded photos in a single cookbook export (15 MiB). */
export const MAX_COOKBOOK_TOTAL_PHOTO_BYTES = 15 * 1024 * 1024;

export const COOKBOOK_EXPORT_FORMATS = ['pdf', 'epub', 'json'] as const;
export type CookbookExportFormat = (typeof COOKBOOK_EXPORT_FORMATS)[number];
export const CookbookExportFormatSchema = z.enum(COOKBOOK_EXPORT_FORMATS);

export const COOKBOOK_EXPORT_SCOPES = ['all', 'favorites', 'filtered'] as const;
export type CookbookExportScope = (typeof COOKBOOK_EXPORT_SCOPES)[number];
export const CookbookExportScopeSchema = z.enum(COOKBOOK_EXPORT_SCOPES);

export const COOKBOOK_GROUP_BY_MODES = ['course', 'ancestor'] as const;
export type CookbookGroupByMode = (typeof COOKBOOK_GROUP_BY_MODES)[number];
export const CookbookGroupByModeSchema = z.enum(COOKBOOK_GROUP_BY_MODES);

export const CookbookExportFiltersSchema = z.object({
  q: z.string().trim().max(120).optional(),
  course: RecipeCourseSchema.optional(),
  era: z.string().trim().max(60).optional(),
  tag: z.string().trim().max(40).optional(),
  attributed_person_id: z.string().trim().max(64).optional(),
});
export type CookbookExportFilters = z.infer<typeof CookbookExportFiltersSchema>;

export const CookbookExportRequestSchema = z.object({
  scope: CookbookExportScopeSchema.default('all'),
  format: CookbookExportFormatSchema.default('pdf'),
  title: z.string().trim().min(1).max(140).optional(),
  dedication: z.string().trim().max(800).optional(),
  group_by: CookbookGroupByModeSchema.default('course'),
  include_photos: z.boolean().default(true),
  include_stories: z.boolean().default(true),
  filters: CookbookExportFiltersSchema.optional(),
});
export type CookbookExportRequest = z.infer<typeof CookbookExportRequestSchema>;

export const RECIPE_COURSE_DISPLAY_LABELS: Readonly<Record<RecipeCourse, string>> = {
  breakfast: 'Breakfast & Morning Fare',
  appetizer: 'Appetizers & Small Plates',
  soup_salad: 'Soups & Salads',
  main: 'Main Courses',
  side: 'Side Dishes',
  bread: 'Breads & Baking',
  dessert: 'Desserts & Sweets',
  beverage: 'Beverages',
  preserve: 'Preserves & Pantry',
  other: 'Family Specialties',
};

const COURSE_ORDER: readonly RecipeCourse[] = [
  'breakfast',
  'appetizer',
  'soup_salad',
  'main',
  'side',
  'bread',
  'dessert',
  'beverage',
  'preserve',
  'other',
];

export interface CookbookExportPhotoAsset {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly bytes: Uint8Array;
  readonly width: number | null;
  readonly height: number | null;
  readonly caption: string;
}

export interface CookbookExportComment {
  readonly id: string;
  readonly authorName: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface CookbookExportRecipe {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly storyParagraphs: readonly string[];
  readonly course: RecipeCourse;
  readonly courseLabel: string;
  readonly sourceEra: string;
  readonly servings: string;
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly provenanceNote: string;
  readonly attributedAncestor: PublicRecipeAncestorRef | null;
  readonly ingredients: RecipeRecord['ingredients'];
  readonly steps: RecipeRecord['steps'];
  readonly photos: readonly CookbookExportPhotoAsset[];
  readonly comments: readonly CookbookExportComment[];
}

export interface CookbookExportGroup {
  readonly id: string;
  readonly romanNumeral: string;
  readonly title: string;
  readonly recipes: readonly CookbookExportRecipe[];
}

export interface CompiledCookbookDocument {
  readonly schemaVersion: '1.0.0';
  readonly title: string;
  readonly dedication: string;
  readonly familyName: string;
  readonly groupBy: CookbookGroupByMode;
  readonly includePhotos: boolean;
  readonly includeStories: boolean;
  readonly generatedAt: string;
  readonly privacyNotice: string;
  readonly totalRecipes: number;
  readonly truncated: boolean;
  readonly skippedPhotosCount: number;
  readonly groups: readonly CookbookExportGroup[];
}

export type CookbookTypstPdfCompiler = (
  typstSource: string,
  assets: ReadonlyMap<string, Uint8Array>
) => Promise<Uint8Array>;

const UTF8_ENCODER = new TextEncoder();
const VALID_DOS_TIME = 0x0000;
const VALID_DOS_DATE = 0x5821;

export function toRomanNumeralUpper(value: number): string {
  const num = Math.max(1, Math.trunc(value));
  const pairs: ReadonlyArray<readonly [number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let remaining = num;
  let out = '';
  for (const [val, sym] of pairs) {
    while (remaining >= val) {
      out += sym;
      remaining -= val;
    }
  }
  return out;
}

export function deriveCaseInsensitiveLivingPattern(pattern: RegExp | null): RegExp | null {
  if (!pattern) {
    return null;
  }
  return new RegExp(pattern.source, 'giu');
}

/**
 * Scrubs living-person names from arbitrary cookbook text fields using the compiled
 * living-name pattern (case-insensitive) so free-text stories, notes, and comments
 * never leak living relatives into exported PDF, EPUB, or JSON cookbooks.
 */
export function scrubCookbookText(text: string, livingPattern: RegExp | null): string {
  if (!text || !livingPattern) {
    return text;
  }
  return scrubLivingNames(text, livingPattern, '[Redacted]');
}

function splitMarkdownParagraphs(markdown: string): readonly string[] {
  if (!markdown.trim()) {
    return [];
  }
  return markdown
    .split(/\r?\n\s*\r?\n+/)
    .map((para) =>
      para
        .replaceAll(/^[#>*\-\s]+/gm, '')
        .replaceAll(/\s+/g, ' ')
        .trim()
    )
    .filter((para) => para.length > 0);
}

/**
 * Applies mandatory living-person redaction to a recipe record, its photos, and its comments
 * before inclusion in any standalone cookbook export (PDF, EPUB, or JSON).
 */
export function redactRecipeForCookbookExport(params: {
  readonly recipe: RecipeRecord;
  readonly livingIds: ReadonlySet<string>;
  readonly livingPattern: RegExp | null;
  readonly ancestorRef: PublicRecipeAncestorRef | null;
  readonly includeStories: boolean;
  readonly photos?: readonly CookbookExportPhotoAsset[] | undefined;
  readonly comments?: readonly RecipeCommentRecord[] | undefined;
}): CookbookExportRecipe {
  const ciPattern = deriveCaseInsensitiveLivingPattern(params.livingPattern);
  const safeRecipe = redactLivingRecipeAttribution(params.recipe, params.livingIds);
  const safeAncestor =
    safeRecipe.attributed_person_id !== null &&
    params.ancestorRef &&
    !params.livingIds.has(params.ancestorRef.id)
      ? params.ancestorRef
      : null;

  const scrub = (val: string): string => scrubCookbookText(val, ciPattern);

  const safeIngredients = safeRecipe.ingredients.map((ing) => ({
    ...ing,
    quantity: scrub(ing.quantity),
    unit: scrub(ing.unit),
    item: scrub(ing.item),
    note: scrub(ing.note),
    group: scrub(ing.group),
  }));

  const safeSteps = safeRecipe.steps.map((step) => ({
    ...step,
    instruction: scrub(step.instruction),
    note: scrub(step.note),
  }));

  const safePhotos = (params.photos ?? []).map((photo) => ({
    ...photo,
    caption: scrub(photo.caption),
  }));

  const safeComments: CookbookExportComment[] = params.includeStories
    ? (params.comments ?? [])
        .filter((comment) => comment.deleted_at === null && comment.body_md.trim().length > 0)
        .map((comment) => ({
          id: comment.id,
          authorName: 'Family Contributor',
          body: scrub(comment.body_md),
          createdAt: comment.created_at,
        }))
    : [];

  return {
    id: safeRecipe.id,
    slug: safeRecipe.slug,
    title: scrub(safeRecipe.title),
    summary: scrub(safeRecipe.summary),
    storyParagraphs: params.includeStories ? splitMarkdownParagraphs(scrub(safeRecipe.story_md)) : [],
    course: safeRecipe.course,
    courseLabel: RECIPE_COURSE_DISPLAY_LABELS[safeRecipe.course],
    sourceEra: scrub(safeRecipe.source_era),
    servings: scrub(safeRecipe.servings),
    prepMinutes: safeRecipe.prep_minutes,
    cookMinutes: safeRecipe.cook_minutes,
    provenanceNote: params.includeStories ? scrub(safeRecipe.provenance_note) : '',
    attributedAncestor: safeAncestor,
    ingredients: safeIngredients,
    steps: safeSteps,
    photos: safePhotos,
    comments: safeComments,
  };
}

/**
 * Checks whether a stored recipe photo fits within cookbook memory/resolution bounds
 * and is an EPUB/PDF-safe raster format (JPEG or PNG; WebP is skipped for Kindle/EPUB safety).
 */
export function isPhotoEligibleForCookbook(
  photo: Pick<RecipePhotoRecord, 'mime_type' | 'size_bytes' | 'width' | 'height'>,
  currentTotalPhotoBytes: number
): boolean {
  if (photo.mime_type !== 'image/jpeg' && photo.mime_type !== 'image/png') {
    return false;
  }
  if (photo.size_bytes <= 0 || photo.size_bytes > MAX_COOKBOOK_PHOTO_BYTES) {
    return false;
  }
  if (currentTotalPhotoBytes + photo.size_bytes > MAX_COOKBOOK_TOTAL_PHOTO_BYTES) {
    return false;
  }
  if (
    (photo.width !== null && photo.width > MAX_COOKBOOK_PHOTO_EDGE_PX) ||
    (photo.height !== null && photo.height > MAX_COOKBOOK_PHOTO_EDGE_PX)
  ) {
    return false;
  }
  return true;
}

/**
 * Groups privacy-redacted recipes into ordered chapters by Course or by Ancestor.
 */
export function buildCookbookDocument(params: {
  readonly title: string;
  readonly dedication?: string | undefined;
  readonly familyName: string;
  readonly groupBy: CookbookGroupByMode;
  readonly includePhotos: boolean;
  readonly includeStories: boolean;
  readonly generatedAt: string;
  readonly livingPattern: RegExp | null;
  readonly recipes: readonly CookbookExportRecipe[];
  readonly truncated?: boolean | undefined;
  readonly skippedPhotosCount?: number | undefined;
}): CompiledCookbookDocument {
  const ciPattern = deriveCaseInsensitiveLivingPattern(params.livingPattern);
  const cleanTitle = scrubCookbookText(params.title.trim() || `${params.familyName} Cookbook`, ciPattern);
  const cleanDedication = scrubCookbookText((params.dedication ?? '').trim(), ciPattern);
  const cleanFamilyName = scrubCookbookText(params.familyName.trim() || 'Family Archive', ciPattern);

  const boundedRecipes = params.recipes.slice(0, MAX_COOKBOOK_RECIPES);
  const truncated = Boolean(params.truncated || params.recipes.length > MAX_COOKBOOK_RECIPES);

  const groupMap = new Map<
    string,
    { readonly title: string; readonly sortKey: string; recipes: CookbookExportRecipe[] }
  >();

  for (const recipe of boundedRecipes) {
    if (params.groupBy === 'course') {
      const courseIdx = COURSE_ORDER.indexOf(recipe.course);
      const key = `course:${recipe.course}`;
      const existing = groupMap.get(key);
      if (existing) {
        existing.recipes.push(recipe);
      } else {
        groupMap.set(key, {
          title: recipe.courseLabel,
          sortKey: `${String(courseIdx >= 0 ? courseIdx : 99).padStart(2, '0')}:${recipe.courseLabel}`,
          recipes: [recipe],
        });
      }
    } else {
      const ancestorName = recipe.attributedAncestor?.full_name ?? 'Family Kitchen & Shared Traditions';
      const key = recipe.attributedAncestor
        ? `ancestor:${recipe.attributedAncestor.id}`
        : 'ancestor:__shared__';
      const existing = groupMap.get(key);
      if (existing) {
        existing.recipes.push(recipe);
      } else {
        groupMap.set(key, {
          title: ancestorName,
          sortKey: recipe.attributedAncestor ? `0:${ancestorName.toLowerCase()}` : '1:zzz',
          recipes: [recipe],
        });
      }
    }
  }

  const sortedEntries = [...groupMap.entries()].toSorted((a, b) => a[1].sortKey.localeCompare(b[1].sortKey));
  const groups: CookbookExportGroup[] = sortedEntries.map(([key, bucket], idx) => ({
    id: `grp-${idx + 1}-${key.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
    romanNumeral: toRomanNumeralUpper(idx + 1),
    title: bucket.title,
    recipes: [...bucket.recipes].toSorted((a, b) => a.title.localeCompare(b.title)),
  }));

  return {
    schemaVersion: '1.0.0',
    title: cleanTitle,
    dedication: cleanDedication,
    familyName: cleanFamilyName,
    groupBy: params.groupBy,
    includePhotos: params.includePhotos,
    includeStories: params.includeStories,
    generatedAt: params.generatedAt,
    privacyNotice:
      'Living relatives are automatically redacted from ancestor attributions, family stories, and kitchen notes.',
    totalRecipes: boundedRecipes.length,
    truncated,
    skippedPhotosCount: params.skippedPhotosCount ?? 0,
    groups,
  };
}

function escapeTypst(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('/', '\\/')
    .replaceAll('#', '\\#')
    .replaceAll('$', '\\$')
    .replaceAll('@', '\\@')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('`', '\\`')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('~', '\\~')
    .replaceAll('=', '\\=');
}

function escapeTypstPathLiteral(raw: string): string {
  return raw.replaceAll('\\', '/').replaceAll('"', '\\"');
}

function formatRecipeTimingLine(recipe: CookbookExportRecipe): string {
  const parts: string[] = [];
  if (recipe.prepMinutes !== null) {
    parts.push(`Prep: ${recipe.prepMinutes} min`);
  }
  if (recipe.cookMinutes !== null) {
    parts.push(`Cook: ${recipe.cookMinutes} min`);
  }
  if (recipe.servings) {
    parts.push(`Yield: ${recipe.servings}`);
  }
  if (recipe.sourceEra) {
    parts.push(`Era: ${recipe.sourceEra}`);
  }
  return parts.join(' · ');
}

function formatIngredientLine(ing: RecipeRecord['ingredients'][number]): string {
  const qtyUnit = [ing.quantity, ing.unit].filter(Boolean).join(' ');
  const main = qtyUnit ? `${qtyUnit} ${ing.item}` : ing.item;
  return ing.note ? `${main} (${ing.note})` : main;
}

/**
 * Emits a 6×9 in archival folio Typst source document for the compiled family cookbook,
 * including Cover Page, Dedication, Table of Contents, grouped recipe chapters, and Colophon.
 */
export function emitCookbookTypstSource(doc: CompiledCookbookDocument): string {
  const lines: string[] = [
    '// Generated by Kinloom Heirloom Press — Family Cookbook Exporter',
    '#let navy = rgb("#041534")',
    '#let gold = rgb("#745b24")',
    '#let ink = rgb("#1c1c17")',
    '#let muted = rgb("#45464e")',
    '#let rule-color = rgb("#c5c6cf")',
    '#let paper = rgb("#fdf9f1")',
    '#set page(',
    '  width: 6in,',
    '  height: 9in,',
    '  margin: (inside: 0.85in, outside: 0.7in, top: 0.8in, bottom: 0.85in),',
    '  fill: paper,',
    '  header: context {',
    '    if counter(page).get().first() > 2 {',
    `      set text(size: 7.5pt, fill: muted, tracking: 0.08em)`,
    `      align(center)[${escapeTypst(doc.title.toUpperCase())}]`,
    '      line(length: 100%, stroke: 0.4pt + rule-color)',
    '    }',
    '  },',
    '  footer: context {',
    '    if counter(page).get().first() > 1 {',
    '      set text(size: 8pt, fill: muted)',
    '      align(center)[#counter(page).display()]',
    '    }',
    '  },',
    ')',
    '#set text(font: ("Caladea", "Georgia", "Liberation Serif"), size: 10pt, fill: ink)',
    '#set par(leading: 0.65em, justify: true)',
    '',
    '// Cover Page',
    '#align(center + horizon)[',
    '  #box(stroke: 0.8pt + rule-color, inset: 6pt, width: 100%)[',
    '    #box(stroke: 0.5pt + gold, inset: 28pt, width: 100%)[',
    '      #text(size: 8.5pt, tracking: 0.14em, fill: gold)[KINLOOM HEIRLOOM PRESS]',
    '      #v(18pt)',
    `      #text(size: 24pt, weight: "bold", fill: navy)[${escapeTypst(doc.title)}]`,
    '      #v(10pt)',
    `      #text(size: 9pt, tracking: 0.08em, fill: muted)[${doc.totalRecipes} HEIRLOOM ${doc.totalRecipes === 1 ? 'RECIPE' : 'RECIPES'} · GROUPED BY ${doc.groupBy === 'course' ? 'COURSE' : 'ANCESTOR'}]`,
  ];

  if (doc.dedication) {
    lines.push(
      '      #v(24pt)',
      '      #line(length: 40%, stroke: 0.5pt + gold)',
      '      #v(14pt)',
      `      #emph[#text(size: 11pt, fill: muted)["${escapeTypst(doc.dedication)}"]]`,
      '      #v(14pt)',
      '      #line(length: 40%, stroke: 0.5pt + gold)'
    );
  }

  lines.push(
    '      #v(32pt)',
    `      #text(size: 8.5pt, fill: muted)[${escapeTypst(doc.familyName)} · ${escapeTypst(doc.generatedAt.slice(0, 4))}]`,
    '    ]',
    '  ]',
    ']',
    '',
    '// Table of Contents',
    '#pagebreak()',
    '#text(size: 8pt, tracking: 0.14em, fill: gold)[CONTENTS]',
    '#v(4pt)',
    '#text(size: 18pt, weight: "bold", fill: navy)[Table of Contents]',
    '#v(6pt)',
    '#line(length: 100%, stroke: 0.6pt + rule-color)',
    '#v(10pt)'
  );

  for (const group of doc.groups) {
    lines.push(
      `#block(below: 8pt)[`,
      `  #text(size: 11pt, weight: "bold", fill: navy)[${escapeTypst(group.romanNumeral)}. ${escapeTypst(group.title)}] #h(1fr) #text(size: 9pt, fill: muted)[(${group.recipes.length})]`,
      `]`
    );
    for (const recipe of group.recipes) {
      const attr = recipe.attributedAncestor ? ` — ${escapeTypst(recipe.attributedAncestor.full_name)}` : '';
      lines.push(
        `#block(inset: (left: 12pt), below: 4pt)[#text(size: 9.5pt)[${escapeTypst(recipe.title)}]#text(size: 8.5pt, fill: muted)[${attr}]]`
      );
    }
  }

  for (const group of doc.groups) {
    lines.push(
      '',
      `// Chapter ${group.romanNumeral}: ${group.title.replaceAll(/[\r\n]+/g, ' ')}`,
      '#pagebreak()',
      '#align(center)[',
      `  #text(size: 8.5pt, tracking: 0.14em, fill: gold)[CHAPTER ${escapeTypst(group.romanNumeral)}]`,
      '  #v(6pt)',
      `  #text(size: 20pt, weight: "bold", fill: navy)[${escapeTypst(group.title)}]`,
      '  #v(6pt)',
      `  #text(size: 9pt, fill: muted)[${group.recipes.length} ${group.recipes.length === 1 ? 'Heirloom Recipe' : 'Heirloom Recipes'}]`,
      '  #v(10pt)',
      '  #line(length: 50%, stroke: 0.6pt + gold)',
      ']',
      '#v(14pt)'
    );

    for (const recipe of group.recipes) {
      lines.push(
        `#block(above: 10pt, below: 14pt, inset: (bottom: 10pt), stroke: (bottom: 0.4pt + rule-color))[`,
        `  #text(size: 14pt, weight: "bold", fill: navy)[${escapeTypst(recipe.title)}]`
      );
      const metaBits: string[] = [recipe.courseLabel];
      if (recipe.attributedAncestor) {
        metaBits.push(`From ${recipe.attributedAncestor.full_name}`);
      }
      const timing = formatRecipeTimingLine(recipe);
      if (timing) {
        metaBits.push(timing);
      }
      lines.push('  #v(3pt)', `  #text(size: 8.5pt, fill: muted)[${escapeTypst(metaBits.join(' · '))}]`);

      if (recipe.summary) {
        lines.push('  #v(6pt)', `  #emph[${escapeTypst(recipe.summary)}]`);
      }

      if (doc.includePhotos && recipe.photos.length > 0) {
        const firstPhoto = recipe.photos[0];
        if (firstPhoto) {
          lines.push(
            '  #v(6pt)',
            `  #align(center)[#image("${escapeTypstPathLiteral(firstPhoto.filename)}", width: 70%)]`,
            ...(firstPhoto.caption
              ? [`  #align(center)[#text(size: 8pt, fill: muted)[${escapeTypst(firstPhoto.caption)}]]`]
              : [])
          );
        }
      }

      if (recipe.ingredients.length > 0) {
        lines.push('  #v(8pt)', '  #text(size: 9pt, weight: "bold", fill: gold)[INGREDIENTS]');
        for (const ing of recipe.ingredients) {
          lines.push(`  - ${escapeTypst(formatIngredientLine(ing))}`);
        }
      }

      if (recipe.steps.length > 0) {
        lines.push('  #v(8pt)', '  #text(size: 9pt, weight: "bold", fill: gold)[PREPARATION]');
        recipe.steps.forEach((step, idx) => {
          const noteSuffix = step.note ? ` (${step.note})` : '';
          lines.push(`  ${idx + 1}. ${escapeTypst(`${step.instruction}${noteSuffix}`)}`);
        });
      }

      if (doc.includeStories && (recipe.storyParagraphs.length > 0 || recipe.provenanceNote)) {
        lines.push('  #v(8pt)', '  #text(size: 9pt, weight: "bold", fill: gold)[FAMILY STORY & NOTES]');
        for (const para of recipe.storyParagraphs) {
          lines.push(`  #par[${escapeTypst(para)}]`);
        }
        if (recipe.provenanceNote) {
          lines.push(
            `  #emph[#text(size: 8.5pt, fill: muted)[Provenance: ${escapeTypst(recipe.provenanceNote)}]]`
          );
        }
      }

      if (doc.includeStories && recipe.comments.length > 0) {
        lines.push('  #v(6pt)', '  #text(size: 8.5pt, weight: "bold", fill: gold)[KITCHEN NOTES]');
        for (const comment of recipe.comments) {
          lines.push(`  - *${escapeTypst(comment.authorName)}:* ${escapeTypst(comment.body)}`);
        }
      }

      lines.push(']');
    }
  }

  lines.push(
    '',
    '// Colophon',
    '#pagebreak()',
    '#align(center + horizon)[',
    '  #text(size: 8.5pt, tracking: 0.14em, fill: gold)[COLOPHON]',
    '  #v(10pt)',
    `  #text(size: 9.5pt, fill: muted)[${escapeTypst(doc.privacyNotice)}]`,
    '  #v(8pt)',
    `  #text(size: 8.5pt, fill: muted)[Typeset by Kinloom Heirloom Press (${escapeTypst(KINLOOM_SERVER_VERSION)}) · ${escapeTypst(doc.generatedAt.slice(0, 10))}]`,
    ']'
  );

  return lines.join('\n');
}

// ============================================================================
// Pure-TS 6x9 in Folio PDF 1.4 Renderer (Worker & Node compatible)
// Supports Unicode Type0 CIDFonts (Identity-H + ToUnicode), JPEG/PNG images,
// and two-pass Table of Contents with dotted leaders and exact page numbers.
// ============================================================================

type PdfSerifKey = 'F1' | 'F2' | 'F3';

let cachedBaseFont: ParsedTrueTypeFont | null = null;

async function loadCookbookBaseFont(): Promise<ParsedTrueTypeFont> {
  if (cachedBaseFont) {
    return cachedBaseFont;
  }
  const { COOKBOOK_SERIF_REGULAR_DEFLATED_HEX } = await import('./cookbookFontData.js');
  const regBytes = await inflateBytes(decodeHexToBytes(COOKBOOK_SERIF_REGULAR_DEFLATED_HEX));
  const loaded = parseTrueTypeFont(regBytes, { italic: false });
  cachedBaseFont = loaded;
  return loaded;
}

type PdfPageOp =
  | { readonly kind: 'raw'; readonly cmd: string }
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly font: PdfSerifKey;
      readonly size: number;
      readonly x: number;
      readonly y: number;
      readonly rgb: readonly [number, number, number];
    };

interface FolioPageBuilder {
  readonly ops: PdfPageOp[];
  readonly imageNames: Set<string>;
  y: number;
}

interface EmbeddedPdfImageEntry {
  readonly name: string;
  readonly prepared: PreparedPdfImage;
}

function normalizeTextForPdf(raw: string): string {
  return raw.replaceAll(/[\r\n\t]+/g, ' ').trim();
}

function wrapLineByWidth(
  font: ParsedTrueTypeFont,
  text: string,
  fontSize: number,
  maxWidthPt: number
): string[] {
  const cleaned = text.replaceAll(/\s+/g, ' ').trim();
  if (!cleaned) {
    return [];
  }
  const words = cleaned.split(' ');
  const out: string[] = [];
  let cur = '';

  const pushWord = (word: string): void => {
    if (!cur) {
      if (measureUnicodeTextWidth(font, word, fontSize) <= maxWidthPt) {
        cur = word;
        return;
      }
      // Break long unbroken words (e.g. CJK sequences or long tokens) by codepoint
      let chunk = '';
      for (const ch of word) {
        const next = chunk + ch;
        if (chunk && measureUnicodeTextWidth(font, next, fontSize) > maxWidthPt) {
          out.push(chunk);
          chunk = ch;
        } else {
          chunk = next;
        }
      }
      cur = chunk;
      return;
    }
    const candidate = `${cur} ${word}`;
    if (measureUnicodeTextWidth(font, candidate, fontSize) <= maxWidthPt) {
      cur = candidate;
    } else {
      out.push(cur);
      cur = '';
      pushWord(word);
    }
  };

  for (const word of words) {
    pushWord(word);
  }
  if (cur) {
    out.push(cur);
  }
  return out;
}

function truncateTextToWidth(
  font: ParsedTrueTypeFont,
  text: string,
  fontSize: number,
  maxWidthPt: number
): string {
  const cleaned = normalizeTextForPdf(text);
  if (measureUnicodeTextWidth(font, cleaned, fontSize) <= maxWidthPt) {
    return cleaned;
  }
  const ellipsis = '…';
  const ellipsisW = measureUnicodeTextWidth(font, ellipsis, fontSize);
  let out = '';
  for (const ch of cleaned) {
    const next = out + ch;
    if (measureUnicodeTextWidth(font, next, fontSize) + ellipsisW > maxWidthPt) {
      break;
    }
    out = next;
  }
  return `${out.trimEnd()}${ellipsis}`;
}

interface TextRun {
  readonly fontKey: PdfSerifKey | 'F4';
  readonly codepoints: number[];
}

function splitTextIntoFontRuns(
  text: string,
  serifKey: PdfSerifKey,
  serifFont: ParsedTrueTypeFont
): TextRun[] {
  const runs: TextRun[] = [];
  const pushCp = (fontKey: PdfSerifKey | 'F4', cp: number): void => {
    const last = runs[runs.length - 1];
    if (last && last.fontKey === fontKey) {
      last.codepoints.push(cp);
    } else {
      runs.push({ fontKey, codepoints: [cp] });
    }
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      continue;
    }
    if (cp === 0x0a || cp === 0x0d || cp === 0x09) {
      pushCp(serifKey, 0x20);
      continue;
    }
    if (serifFont.cmap.has(cp)) {
      pushCp(serifKey, cp);
      continue;
    }
    if (isCjkCodePoint(cp)) {
      pushCp('F4', cp);
      continue;
    }
    // Attempt NFKD decomposition for rare precomposed Latin/symbol glyphs
    const decomposed = ch.normalize('NFKD');
    let matchedAny = false;
    for (const dch of decomposed) {
      const dcp = dch.codePointAt(0);
      if (dcp !== undefined && serifFont.cmap.has(dcp)) {
        pushCp(serifKey, dcp);
        matchedAny = true;
      }
    }
    if (!matchedAny && cp > 0xffff) {
      // Non-BMP symbols (e.g. emoji) are omitted cleanly rather than corrupting UTF-16BE streams
      continue;
    }
    if (!matchedAny && serifFont.cmap.has(0x3f)) {
      pushCp(serifKey, 0x3f);
    }
  }
  return runs;
}

function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function encodeAscii(str: string): Uint8Array {
  return UTF8_ENCODER.encode(str);
}

async function renderPureTsCookbookPdf(doc: CompiledCookbookDocument): Promise<{
  readonly bytes: Uint8Array;
  readonly embeddedPhotosCount: number;
  readonly skippedPhotosCount: number;
}> {
  const baseFont = await loadCookbookBaseFont();
  const baseFonts = { F1: baseFont, F2: baseFont, F3: baseFont } as const;

  // 6 x 9 inches in points (72 pt/in)
  const PAGE_W = 432;
  const PAGE_H = 648;
  const LEFT = 56;
  const RIGHT = PAGE_W - 50;
  const TOP = PAGE_H - 58;
  const BOTTOM = 58;
  const CONTENT_W = RIGHT - LEFT;

  const usedSerifCodepoints = new Set<number>([0x20]);
  const usedCjkCodepoints = new Set<number>();

  const recordTextCodepoints = (text: string, font: PdfSerifKey): void => {
    const runs = splitTextIntoFontRuns(text, font, baseFont);
    for (const run of runs) {
      if (run.fontKey === 'F4') {
        for (const cp of run.codepoints) {
          usedCjkCodepoints.add(cp);
        }
      } else {
        for (const cp of run.codepoints) {
          usedSerifCodepoints.add(cp);
        }
      }
    }
  };

  const drawText = (
    page: FolioPageBuilder,
    text: string,
    font: PdfSerifKey,
    size: number,
    x: number,
    y: number,
    rgb: readonly [number, number, number] = [0.11, 0.11, 0.09]
  ): void => {
    if (!text) {
      return;
    }
    recordTextCodepoints(text, font);
    page.ops.push({ kind: 'text', text, font, size, x, y, rgb });
  };

  const drawDottedLeader = (page: FolioPageBuilder, x1: number, x2: number, y: number): void => {
    if (x2 - x1 < 8) {
      return;
    }
    page.ops.push({
      kind: 'raw',
      cmd: `q 0.68 0.62 0.52 RG 0.6 w [1.1 2.4] 0 d ${x1.toFixed(1)} ${(y + 2.2).toFixed(1)} m ${x2.toFixed(1)} ${(y + 2.2).toFixed(1)} l S Q`,
    });
  };

  const startPage = (pageNum: number, showHeader: boolean): FolioPageBuilder => {
    const page: FolioPageBuilder = {
      ops: [{ kind: 'raw', cmd: `q 0.992 0.976 0.945 rg 0 0 ${PAGE_W} ${PAGE_H} re f Q` }],
      imageNames: new Set<string>(),
      y: TOP,
    };
    if (showHeader) {
      const headerText = truncateTextToWidth(baseFonts.F1, doc.title.toUpperCase(), 7.5, CONTENT_W);
      drawText(page, headerText, 'F1', 7.5, LEFT, PAGE_H - 34, [0.35, 0.35, 0.38]);
      page.ops.push({
        kind: 'raw',
        cmd: `0.77 0.78 0.81 RG 0.4 w ${LEFT} ${PAGE_H - 40} m ${RIGHT} ${PAGE_H - 40} l S`,
      });
    }
    if (pageNum > 1) {
      const numStr = String(pageNum);
      const numW = measureUnicodeTextWidth(baseFonts.F1, numStr, 8.5);
      drawText(page, numStr, 'F1', 8.5, (PAGE_W - numW) / 2, 32, [0.35, 0.35, 0.38]);
    }
    return page;
  };

  // Pre-prepare all primary recipe images with bounded concurrency while keeping deterministic XObject order
  const PDF_IMAGE_PREP_CONCURRENCY = 4;
  const recipeImages = new Map<string, { readonly entry: EmbeddedPdfImageEntry; readonly caption: string }>();
  const allImages: EmbeddedPdfImageEntry[] = [];
  let unparseablePhotosCount = 0;

  if (doc.includePhotos) {
    const photoTasks: Array<{ readonly recipeId: string; readonly photo: CookbookExportPhotoAsset }> = [];
    for (const group of doc.groups) {
      for (const recipe of group.recipes) {
        const firstPhoto = recipe.photos[0];
        if (firstPhoto) {
          photoTasks.push({ recipeId: recipe.id, photo: firstPhoto });
        }
      }
    }
    if (photoTasks.length > 0) {
      const preparedResults = new Array<PreparedPdfImage | null>(photoTasks.length).fill(null);
      let nextIndex = 0;
      const workerCount = Math.min(PDF_IMAGE_PREP_CONCURRENCY, photoTasks.length);
      const workers = Array.from({ length: workerCount }, async () => {
        for (;;) {
          const idx = nextIndex;
          nextIndex += 1;
          const task = photoTasks[idx];
          if (!task) {
            return;
          }
          try {
            preparedResults[idx] = await preparePdfImage(task.photo);
          } catch {
            preparedResults[idx] = null;
          }
        }
      });
      await Promise.all(workers);

      for (let i = 0; i < photoTasks.length; i += 1) {
        const task = photoTasks[i];
        const prepared = preparedResults[i];
        if (!task) {
          continue;
        }
        if (!prepared) {
          unparseablePhotosCount += 1;
          continue;
        }
        const name = `Im${allImages.length + 1}`;
        const entry: EmbeddedPdfImageEntry = { name, prepared };
        allImages.push(entry);
        recipeImages.set(task.recipeId, { entry, caption: task.photo.caption });
      }
    }
  }

  // Page 1: Cover Page
  const cover = startPage(1, false);
  cover.ops.push({
    kind: 'raw',
    cmd: [
      'q',
      '0.77 0.78 0.81 RG 0.8 w',
      `${LEFT - 10} ${BOTTOM - 10} ${CONTENT_W + 20} ${TOP - BOTTOM + 20} re S`,
      '0.455 0.357 0.141 RG 0.5 w',
      `${LEFT - 4} ${BOTTOM - 4} ${CONTENT_W + 8} ${TOP - BOTTOM + 8} re S`,
      'Q',
    ].join('\n'),
  });
  const pressLabel = 'KINLOOM HEIRLOOM PRESS';
  const pressW = measureUnicodeTextWidth(baseFonts.F1, pressLabel, 9);
  drawText(cover, pressLabel, 'F1', 9, (PAGE_W - pressW) / 2, TOP - 70, [0.455, 0.357, 0.141]);
  let cy = TOP - 140;
  for (const line of wrapLineByWidth(baseFonts.F2, doc.title, 22, CONTENT_W - 40)) {
    const lineW = measureUnicodeTextWidth(baseFonts.F2, line, 22);
    drawText(cover, line, 'F2', 22, (PAGE_W - lineW) / 2, cy, [0.016, 0.082, 0.204]);
    cy -= 28;
  }
  const sub = `${doc.totalRecipes} HEIRLOOM ${doc.totalRecipes === 1 ? 'RECIPE' : 'RECIPES'} · GROUPED BY ${doc.groupBy === 'course' ? 'COURSE' : 'ANCESTOR'}`;
  const subW = measureUnicodeTextWidth(baseFonts.F1, sub, 8.5);
  drawText(cover, sub, 'F1', 8.5, Math.max(LEFT + 12, (PAGE_W - subW) / 2), cy - 8, [0.27, 0.27, 0.31]);
  if (doc.dedication) {
    let dy = cy - 52;
    for (const dLine of wrapLineByWidth(baseFonts.F3, `"${doc.dedication}"`, 11, CONTENT_W - 48)) {
      const dW = measureUnicodeTextWidth(baseFonts.F3, dLine, 11);
      drawText(cover, dLine, 'F3', 11, Math.max(LEFT + 16, (PAGE_W - dW) / 2), dy, [0.27, 0.27, 0.31]);
      dy -= 16;
    }
  }
  const coverFooter = `${doc.familyName} · ${doc.generatedAt.slice(0, 4)}`;
  const cfW = measureUnicodeTextWidth(baseFonts.F1, coverFooter, 8.5);
  drawText(
    cover,
    coverFooter,
    'F1',
    8.5,
    Math.max(LEFT + 12, (PAGE_W - cfW) / 2),
    BOTTOM + 24,
    [0.35, 0.35, 0.38]
  );

  // Helper to render TOC pages given page-number maps (used for both Pass 1 count and Pass 2 final TOC)
  const buildTocPages = (
    chapterPagesMap: ReadonlyMap<string, number>,
    recipePagesMap: ReadonlyMap<string, number>,
    recordMetrics: boolean
  ): FolioPageBuilder[] => {
    const tocPages: FolioPageBuilder[] = [];
    let cur = startPage(2, false);
    const ensureTocSpace = (neededPt: number): void => {
      if (cur.y - neededPt < BOTTOM + 12) {
        tocPages.push(cur);
        cur = startPage(2 + tocPages.length, false);
      }
    };

    if (recordMetrics) {
      drawText(cur, 'TABLE OF CONTENTS', 'F2', 16, LEFT, cur.y, [0.016, 0.082, 0.204]);
    }
    cur.y -= 18;
    cur.ops.push({
      kind: 'raw',
      cmd: `0.77 0.78 0.81 RG 0.5 w ${LEFT} ${cur.y} m ${RIGHT} ${cur.y} l S`,
    });
    cur.y -= 18;

    for (const group of doc.groups) {
      ensureTocSpace(22);
      if (recordMetrics) {
        const pageStr = String(chapterPagesMap.get(group.id) ?? 0);
        const pageW = measureUnicodeTextWidth(baseFonts.F2, pageStr, 10);
        const maxLabelW = CONTENT_W - pageW - 22;
        const chapterLabel = truncateTextToWidth(
          baseFonts.F2,
          `${group.romanNumeral}. ${group.title}`,
          11,
          maxLabelW
        );
        const labelW = measureUnicodeTextWidth(baseFonts.F2, chapterLabel, 11);
        drawText(cur, chapterLabel, 'F2', 11, LEFT, cur.y, [0.016, 0.082, 0.204]);
        drawDottedLeader(cur, LEFT + labelW + 6, RIGHT - pageW - 6, cur.y);
        drawText(cur, pageStr, 'F2', 10, RIGHT - pageW, cur.y, [0.455, 0.357, 0.141]);
      }
      cur.y -= 15;
      for (const recipe of group.recipes) {
        ensureTocSpace(14);
        if (recordMetrics) {
          const pageStr = String(recipePagesMap.get(recipe.id) ?? 0);
          const pageW = measureUnicodeTextWidth(baseFonts.F1, pageStr, 9);
          const indentX = LEFT + 14;
          const maxLabelW = RIGHT - indentX - pageW - 18;
          const attr = recipe.attributedAncestor ? ` — ${recipe.attributedAncestor.full_name}` : '';
          const recipeLabel = truncateTextToWidth(baseFonts.F1, `${recipe.title}${attr}`, 9.5, maxLabelW);
          const labelW = measureUnicodeTextWidth(baseFonts.F1, recipeLabel, 9.5);
          drawText(cur, recipeLabel, 'F1', 9.5, indentX, cur.y);
          drawDottedLeader(cur, indentX + labelW + 5, RIGHT - pageW - 5, cur.y);
          drawText(cur, pageStr, 'F1', 9, RIGHT - pageW, cur.y, [0.35, 0.35, 0.38]);
        }
        cur.y -= 13;
      }
      cur.y -= 6;
    }
    tocPages.push(cur);
    return tocPages;
  };

  // Pass 1a: Measure exact TOC page count
  const tocPageCount = buildTocPages(new Map(), new Map(), false).length;

  // Pass 1b: Layout Recipe Chapters starting at page (2 + tocPageCount) and record exact page numbers
  const chapterPages: FolioPageBuilder[] = [];
  const chapterStartPage = new Map<string, number>();
  const recipeStartPage = new Map<string, number>();
  const firstChapterPageNum = 2 + tocPageCount;

  const currentChapterPageNum = (): number => firstChapterPageNum + chapterPages.length;

  for (const group of doc.groups) {
    let cur = startPage(currentChapterPageNum(), true);
    chapterStartPage.set(group.id, currentChapterPageNum());

    const ensureSpace = (neededPt: number): void => {
      if (cur.y - neededPt < BOTTOM + 12) {
        chapterPages.push(cur);
        cur = startPage(currentChapterPageNum(), true);
      }
    };

    drawText(cur, `CHAPTER ${group.romanNumeral}`, 'F1', 8.5, LEFT, cur.y, [0.455, 0.357, 0.141]);
    cur.y -= 20;
    for (const chLine of wrapLineByWidth(baseFonts.F2, group.title, 18, CONTENT_W)) {
      drawText(cur, chLine, 'F2', 18, LEFT, cur.y, [0.016, 0.082, 0.204]);
      cur.y -= 20;
    }
    cur.y += 6;
    cur.ops.push({
      kind: 'raw',
      cmd: `0.455 0.357 0.141 RG 0.6 w ${LEFT} ${cur.y} m ${RIGHT} ${cur.y} l S`,
    });
    cur.y -= 20;

    for (const recipe of group.recipes) {
      ensureSpace(64);
      recipeStartPage.set(recipe.id, currentChapterPageNum());

      for (const tLine of wrapLineByWidth(baseFonts.F2, recipe.title, 13, CONTENT_W)) {
        drawText(cur, tLine, 'F2', 13, LEFT, cur.y, [0.016, 0.082, 0.204]);
        cur.y -= 16;
      }
      const metaBits: string[] = [recipe.courseLabel];
      if (recipe.attributedAncestor) {
        metaBits.push(`From ${recipe.attributedAncestor.full_name}`);
      }
      const timing = formatRecipeTimingLine(recipe);
      if (timing) {
        metaBits.push(timing);
      }
      for (const mLine of wrapLineByWidth(baseFonts.F3, metaBits.join(' · '), 8.5, CONTENT_W)) {
        ensureSpace(13);
        drawText(cur, mLine, 'F3', 8.5, LEFT, cur.y, [0.35, 0.35, 0.38]);
        cur.y -= 12;
      }

      if (recipe.summary) {
        cur.y -= 3;
        for (const sLine of wrapLineByWidth(baseFonts.F3, recipe.summary, 9.5, CONTENT_W)) {
          ensureSpace(13);
          drawText(cur, sLine, 'F3', 9.5, LEFT, cur.y, [0.22, 0.22, 0.24]);
          cur.y -= 13;
        }
      }

      const photoEntry = recipeImages.get(recipe.id);
      if (photoEntry) {
        const { width: imgW, height: imgH } = photoEntry.entry.prepared;
        const maxImgW = CONTENT_W * 0.74;
        const maxImgH = 180;
        const scale = Math.min(maxImgW / imgW, maxImgH / imgH);
        const drawW = Math.max(24, imgW * scale);
        const drawH = Math.max(18, imgH * scale);
        const captionLines = photoEntry.caption
          ? wrapLineByWidth(baseFonts.F3, photoEntry.caption, 8, CONTENT_W - 24)
          : [];
        const captionH = captionLines.length > 0 ? captionLines.length * 11 + 6 : 0;
        ensureSpace(drawH + captionH + 18);

        cur.y -= 6;
        const imgX = LEFT + (CONTENT_W - drawW) / 2;
        const imgY = cur.y - drawH;
        cur.imageNames.add(photoEntry.entry.name);
        cur.ops.push({
          kind: 'raw',
          cmd: [
            'q',
            '0.77 0.78 0.81 RG 0.6 w',
            `${(imgX - 3).toFixed(1)} ${(imgY - 3).toFixed(1)} ${(drawW + 6).toFixed(1)} ${(drawH + 6).toFixed(1)} re S`,
            `${drawW.toFixed(1)} 0 0 ${drawH.toFixed(1)} ${imgX.toFixed(1)} ${imgY.toFixed(1)} cm`,
            `/${photoEntry.entry.name} Do`,
            'Q',
          ].join('\n'),
        });
        cur.y = imgY - 8;
        for (const capLine of captionLines) {
          const capW = measureUnicodeTextWidth(baseFonts.F3, capLine, 8);
          drawText(cur, capLine, 'F3', 8, Math.max(LEFT, (PAGE_W - capW) / 2), cur.y, [0.35, 0.35, 0.38]);
          cur.y -= 11;
        }
        cur.y -= 4;
      }

      if (recipe.ingredients.length > 0) {
        cur.y -= 6;
        ensureSpace(16);
        drawText(cur, 'INGREDIENTS', 'F2', 8.5, LEFT, cur.y, [0.455, 0.357, 0.141]);
        cur.y -= 13;
        for (const ing of recipe.ingredients) {
          for (const iLine of wrapLineByWidth(
            baseFonts.F1,
            `• ${formatIngredientLine(ing)}`,
            9.5,
            CONTENT_W - 10
          )) {
            ensureSpace(12);
            drawText(cur, iLine, 'F1', 9.5, LEFT + 8, cur.y);
            cur.y -= 12;
          }
        }
      }

      if (recipe.steps.length > 0) {
        cur.y -= 6;
        ensureSpace(16);
        drawText(cur, 'PREPARATION', 'F2', 8.5, LEFT, cur.y, [0.455, 0.357, 0.141]);
        cur.y -= 13;
        recipe.steps.forEach((step, sIdx) => {
          const noteSuffix = step.note ? ` (${step.note})` : '';
          for (const stLine of wrapLineByWidth(
            baseFonts.F1,
            `${sIdx + 1}. ${step.instruction}${noteSuffix}`,
            9.5,
            CONTENT_W - 10
          )) {
            ensureSpace(12);
            drawText(cur, stLine, 'F1', 9.5, LEFT + 8, cur.y);
            cur.y -= 12;
          }
        });
      }

      if (doc.includeStories && (recipe.storyParagraphs.length > 0 || recipe.provenanceNote)) {
        cur.y -= 6;
        ensureSpace(16);
        drawText(cur, 'FAMILY STORY & NOTES', 'F2', 8.5, LEFT, cur.y, [0.455, 0.357, 0.141]);
        cur.y -= 13;
        for (const para of recipe.storyParagraphs) {
          for (const pLine of wrapLineByWidth(baseFonts.F1, para, 9.2, CONTENT_W)) {
            ensureSpace(12);
            drawText(cur, pLine, 'F1', 9.2, LEFT, cur.y);
            cur.y -= 12;
          }
          cur.y -= 4;
        }
        if (recipe.provenanceNote) {
          for (const pLine of wrapLineByWidth(
            baseFonts.F3,
            `Provenance: ${recipe.provenanceNote}`,
            8.5,
            CONTENT_W
          )) {
            ensureSpace(12);
            drawText(cur, pLine, 'F3', 8.5, LEFT, cur.y, [0.35, 0.35, 0.38]);
            cur.y -= 12;
          }
        }
      }

      if (doc.includeStories && recipe.comments.length > 0) {
        cur.y -= 4;
        ensureSpace(16);
        drawText(cur, 'KITCHEN NOTES', 'F2', 8.5, LEFT, cur.y, [0.455, 0.357, 0.141]);
        cur.y -= 13;
        for (const comment of recipe.comments) {
          for (const cLine of wrapLineByWidth(
            baseFonts.F1,
            `${comment.authorName}: ${comment.body}`,
            9,
            CONTENT_W - 10
          )) {
            ensureSpace(12);
            drawText(cur, cLine, 'F1', 9, LEFT + 8, cur.y);
            cur.y -= 12;
          }
        }
      }

      cur.y -= 12;
      if (cur.y > BOTTOM + 24) {
        cur.ops.push({
          kind: 'raw',
          cmd: `0.85 0.85 0.87 RG 0.4 w ${LEFT} ${cur.y + 4} m ${RIGHT} ${cur.y + 4} l S`,
        });
        cur.y -= 10;
      }
    }
    chapterPages.push(cur);
  }

  // Pass 2: Render final Table of Contents with exact page numbers
  const tocPages = buildTocPages(chapterStartPage, recipeStartPage, true);

  // Final Colophon page
  const colophonPageNum = 1 + tocPages.length + chapterPages.length + 1;
  const colophon = startPage(colophonPageNum, false);
  const colTitle = 'COLOPHON';
  const colTitleW = measureUnicodeTextWidth(baseFonts.F2, colTitle, 10);
  drawText(colophon, colTitle, 'F2', 10, (PAGE_W - colTitleW) / 2, TOP - 180, [0.455, 0.357, 0.141]);
  let colY = TOP - 208;
  for (const line of wrapLineByWidth(baseFonts.F3, doc.privacyNotice, 9.5, CONTENT_W - 36)) {
    const lineW = measureUnicodeTextWidth(baseFonts.F3, line, 9.5);
    drawText(colophon, line, 'F3', 9.5, Math.max(LEFT + 18, (PAGE_W - lineW) / 2), colY, [0.35, 0.35, 0.38]);
    colY -= 14;
  }
  const colCredit = `Typeset by Kinloom Heirloom Press (${KINLOOM_SERVER_VERSION}) · ${doc.generatedAt.slice(0, 10)}`;
  const colCreditW = measureUnicodeTextWidth(baseFonts.F1, colCredit, 8.5);
  drawText(
    colophon,
    colCredit,
    'F1',
    8.5,
    Math.max(LEFT + 12, (PAGE_W - colCreditW) / 2),
    colY - 12,
    [0.35, 0.35, 0.38]
  );

  const allPages: FolioPageBuilder[] = [cover, ...tocPages, ...chapterPages, colophon];

  // Subset the embedded TrueType serif font to the exact glyphs used in this cookbook
  const serifSubset = subsetTrueTypeFont(baseFont, usedSerifCodepoints, 'KLRGAA');

  // Serialize structured page ops into PDF content streams with <HEX> CID glyph strings
  const serializePageOps = (page: FolioPageBuilder): string => {
    const lines: string[] = [];
    for (const op of page.ops) {
      if (op.kind === 'raw') {
        lines.push(op.cmd);
        continue;
      }
      const runs = splitTextIntoFontRuns(op.text, op.font, baseFont);
      if (runs.length === 0) {
        continue;
      }
      const isBold = op.font === 'F2';
      const isItalic = op.font === 'F3';
      const skew = isItalic ? '0.2125' : '0';
      if (isBold) {
        lines.push('q', `${(op.size * 0.032).toFixed(2)} w`, `${op.rgb[0]} ${op.rgb[1]} ${op.rgb[2]} RG`);
      }
      lines.push(
        'BT',
        `${op.rgb[0]} ${op.rgb[1]} ${op.rgb[2]} rg`,
        ...(isBold ? ['2 Tr'] : []),
        `1 0 ${skew} 1 ${op.x.toFixed(1)} ${op.y.toFixed(1)} Tm`
      );
      for (const run of runs) {
        let hex = '';
        if (run.fontKey === 'F4') {
          for (const cp of run.codepoints) {
            hex += cp.toString(16).toUpperCase().padStart(4, '0');
          }
          lines.push(`/F4 ${op.size} Tf`, `<${hex}> Tj`);
        } else {
          for (const cp of run.codepoints) {
            const oldGid = baseFont.cmap.get(cp) ?? 0;
            const newGid = serifSubset.oldToNewGid.get(oldGid) ?? 0;
            hex += newGid.toString(16).toUpperCase().padStart(4, '0');
          }
          lines.push(`/F1 ${op.size} Tf`, `<${hex}> Tj`);
        }
      }
      lines.push('ET');
      if (isBold) {
        lines.push('Q');
      }
    }
    return lines.join('\n');
  };

  // Assemble binary PDF 1.4 container
  const objects: Uint8Array[] = [];
  const addObject = (body: Uint8Array | string): number => {
    objects.push(typeof body === 'string' ? encodeAscii(body) : body);
    return objects.length;
  };
  const makeStreamObject = (dictEntries: string, streamData: Uint8Array): Uint8Array => {
    const header = encodeAscii(`<< ${dictEntries} /Length ${streamData.byteLength} >>\nstream\n`);
    const footer = encodeAscii('\nendstream');
    return concatUint8Arrays([header, streamData, footer]);
  };

  const catalogId = addObject('');
  const pagesId = addObject('');
  const infoId = addObject(
    `<< /Title ${encodePdfUtf16BeHex(doc.title)} /Author ${encodePdfUtf16BeHex(doc.familyName)} /Creator ${encodePdfUtf16BeHex(`Kinloom Heirloom Press ${KINLOOM_SERVER_VERSION}`)} >>`
  );

  // Embed subsetted Type0 CIDFonts (Identity-H + CIDFontType2 + FontFile2 + ToUnicode)
  const addSubsetType0Font = async (baseName: string, subset: SubsetFontResult): Promise<number> => {
    const compressedTtf = await deflateBytes(subset.subsetBytes);
    const fontFileId = addObject(
      makeStreamObject(`/Length1 ${subset.subsetBytes.byteLength} /Filter /FlateDecode`, compressedTtf)
    );
    const scale = 1000 / subset.metrics.unitsPerEm;
    const bbox = subset.metrics.bbox.map((v) => Math.round(v * scale)).join(' ');
    const fontName = `${subset.subsetTag}+${baseName}`;
    const descriptorId = addObject(
      `<< /Type /FontDescriptor /FontName /${fontName} /Flags ${subset.metrics.flags} /FontBBox [${bbox}] /ItalicAngle ${subset.metrics.italicAngle} /Ascent ${Math.round(subset.metrics.ascent * scale)} /Descent ${Math.round(subset.metrics.descent * scale)} /CapHeight ${Math.round(subset.metrics.capHeight * scale)} /StemV ${subset.metrics.stemV} /FontFile2 ${fontFileId} 0 R >>`
    );
    const cidFontId = addObject(
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${fontName} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptorId} 0 R /CIDToGIDMap /Identity /DW 1000 /W ${buildPdfCidWidthsArray(subset)} >>`
    );
    const toUnicodeData = encodeAscii(buildToUnicodeCmapStream(subset.newGidToUnicode));
    const toUnicodeId = addObject(makeStreamObject('', toUnicodeData));
    return addObject(
      `<< /Type /Font /Subtype /Type0 /BaseFont /${fontName} /Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`
    );
  };

  const f1Id = await addSubsetType0Font('LiberationSerif', serifSubset);

  const fontRefs: string[] = [`/F1 ${f1Id} 0 R`];
  if (usedCjkCodepoints.size > 0) {
    const cjkMap = new Map<number, number>();
    for (const cp of usedCjkCodepoints) {
      cjkMap.set(cp, cp);
    }
    const cjkDescId = addObject(
      '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-250 -250 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 70 >>'
    );
    const cjkCidId = addObject(
      `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor ${cjkDescId} 0 R /DW 1000 >>`
    );
    const cjkToUnicodeId = addObject(makeStreamObject('', encodeAscii(buildToUnicodeCmapStream(cjkMap))));
    const f4Id = addObject(
      `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [${cjkCidId} 0 R] /ToUnicode ${cjkToUnicodeId} 0 R >>`
    );
    fontRefs.push(`/F4 ${f4Id} 0 R`);
  }
  const fontDict = `<< ${fontRefs.join(' ')} >>`;

  // Embed prepared JPEG and PNG image XObjects
  const imageObjectIds = new Map<string, number>();
  for (const img of allImages) {
    let smaskRef = '';
    if (img.prepared.smask) {
      const smaskId = addObject(
        makeStreamObject(
          `/Type /XObject /Subtype /Image /Width ${img.prepared.smask.width} /Height ${img.prepared.smask.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
          img.prepared.smask.data
        )
      );
      smaskRef = ` /SMask ${smaskId} 0 R`;
    }
    const decodeParmsRef = img.prepared.decodeParms ? ` /DecodeParms ${img.prepared.decodeParms}` : '';
    const decodeRef = img.prepared.decodeArray ? ` /Decode ${img.prepared.decodeArray}` : '';
    const imgId = addObject(
      makeStreamObject(
        `/Type /XObject /Subtype /Image /Width ${img.prepared.width} /Height ${img.prepared.height} /ColorSpace ${img.prepared.colorSpace} /BitsPerComponent ${img.prepared.bitsPerComponent} /Filter ${img.prepared.filter}${decodeParmsRef}${decodeRef}${smaskRef}`,
        img.prepared.data
      )
    );
    imageObjectIds.set(img.name, imgId);
  }

  const pageIds: number[] = [];
  for (const page of allPages) {
    const streamBytes = encodeAscii(serializePageOps(page));
    const contentId = addObject(makeStreamObject('', streamBytes));
    const xObjectRefs = [...page.imageNames]
      .map((name) => {
        const objId = imageObjectIds.get(name);
        return objId !== undefined ? `/${name} ${objId} 0 R` : '';
      })
      .filter(Boolean);
    const xObjPart = xObjectRefs.length > 0 ? ` /XObject << ${xObjectRefs.join(' ')} >>` : '';
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font ${fontDict}${xObjPart} >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = encodeAscii(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  objects[pagesId - 1] = encodeAscii(
    `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`
  );

  const headerBytes = new Uint8Array([
    0x25,
    0x50,
    0x44,
    0x46,
    0x2d,
    0x31,
    0x2e,
    0x34,
    0x0a, // %PDF-1.4\n
    0x25,
    0xe2,
    0xe3,
    0xcf,
    0xd3,
    0x0a, // binary PDF marker
  ]);
  const binaryParts: Uint8Array[] = [headerBytes];
  const offsets: number[] = [0];
  let byteOffset = headerBytes.byteLength;

  for (let i = 0; i < objects.length; i += 1) {
    const prefix = encodeAscii(`${i + 1} 0 obj\n`);
    const body = objects[i] ?? new Uint8Array(0);
    const suffix = encodeAscii('\nendobj\n');
    offsets.push(byteOffset);
    binaryParts.push(prefix, body, suffix);
    byteOffset += prefix.byteLength + body.byteLength + suffix.byteLength;
  }

  const xrefStart = byteOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  binaryParts.push(encodeAscii(xrefLines.join('') + trailer));

  return {
    bytes: concatUint8Arrays(binaryParts),
    embeddedPhotosCount: allImages.length,
    skippedPhotosCount: doc.skippedPhotosCount + unparseablePhotosCount,
  };
}

export async function renderCookbookPdfBytes(
  doc: CompiledCookbookDocument,
  options?: { readonly compileTypstPdf?: CookbookTypstPdfCompiler | undefined }
): Promise<{
  readonly bytes: Uint8Array;
  readonly engine: 'typst' | 'pure-ts-folio';
  readonly typstSource: string;
  readonly embeddedPhotosCount: number;
  readonly skippedPhotosCount: number;
}> {
  const typstSource = emitCookbookTypstSource(doc);
  if (options?.compileTypstPdf) {
    const assets = new Map<string, Uint8Array>();
    if (doc.includePhotos) {
      for (const group of doc.groups) {
        for (const recipe of group.recipes) {
          for (const photo of recipe.photos) {
            assets.set(photo.filename, photo.bytes);
          }
        }
      }
    }
    const bytes = await options.compileTypstPdf(typstSource, assets);
    return {
      bytes,
      engine: 'typst',
      typstSource,
      embeddedPhotosCount: assets.size,
      skippedPhotosCount: doc.skippedPhotosCount,
    };
  }
  const rendered = await renderPureTsCookbookPdf(doc);
  return {
    bytes: rendered.bytes,
    engine: 'pure-ts-folio',
    typstSource,
    embeddedPhotosCount: rendered.embeddedPhotosCount,
    skippedPhotosCount: rendered.skippedPhotosCount,
  };
}

// ============================================================================
// Pure-TS EPUB 3.0 Cookbook Emitter (Zero external dependencies)
// ============================================================================

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.byteLength; i += 1) {
    c = (CRC32_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipFileEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

function buildUncompressedZip(entries: readonly ZipFileEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const data = entry.data;
    const checksum = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true); // store (uncompressed, valid for mimetype & EPUB)
    lv.setUint16(10, VALID_DOS_TIME, true);
    lv.setUint16(12, VALID_DOS_DATE, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, VALID_DOS_TIME, true);
    cv.setUint16(14, VALID_DOS_DATE, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.byteLength + data.byteLength;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

function wrapCookbookXhtml(title: string, bodyHtml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

/**
 * Emits a valid EPUB 3.0 `.epub` binary for the compiled family cookbook,
 * including Cover Page, Table of Contents (`nav.xhtml` + `toc.ncx`),
 * grouped recipe chapters, optional bounded photos, and privacy colophon.
 */
export function emitCookbookEpubBytes(doc: CompiledCookbookDocument): Uint8Array {
  const modifiedIso = `${doc.generatedAt.slice(0, 19)}Z`;
  const bookUid = `urn:kinloom:cookbook:${doc.generatedAt.slice(0, 10)}:${doc.totalRecipes}`;

  const css = `body { font-family: Georgia, serif; color: #1c1c17; background: #fdf9f1; line-height: 1.55; margin: 1.2em; }
h1, h2, h3 { color: #041534; font-weight: 600; }
.kicker { font-family: monospace; font-size: 0.75em; text-transform: uppercase; letter-spacing: 0.12em; color: #745b24; }
.cover { border: 1px solid #c5c6cf; padding: 1.8em; text-align: center; }
.dedication { font-style: italic; color: #45464e; margin: 1.4em 0; }
.recipe-card { border-bottom: 1px solid #c5c6cf; padding-bottom: 1.4em; margin-bottom: 1.6em; }
.recipe-meta { font-size: 0.88em; color: #45464e; margin-bottom: 0.6em; }
.recipe-photo { max-width: 100%; height: auto; border: 1px solid #c5c6cf; margin: 0.8em 0; }
.section-label { font-family: monospace; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.08em; color: #745b24; margin-top: 1em; }
.colophon { text-align: center; color: #45464e; margin-top: 2.5em; font-size: 0.9em; }`;

  const spineItems: Array<{
    readonly id: string;
    readonly href: string;
    readonly title: string;
    readonly xhtml: string;
  }> = [];
  const embeddedImages: Array<{
    readonly id: string;
    readonly href: string;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
  }> = [];
  const seenImageHrefs = new Set<string>();

  // Cover page
  const coverBody = `<section class="cover">
  <p class="kicker">Kinloom Heirloom Press</p>
  <h1>${escapeXml(doc.title)}</h1>
  <p class="recipe-meta">${doc.totalRecipes} Heirloom ${doc.totalRecipes === 1 ? 'Recipe' : 'Recipes'} · Grouped by ${doc.groupBy === 'course' ? 'Course' : 'Ancestor'}</p>
  ${doc.dedication ? `<p class="dedication">&#8220;${escapeXml(doc.dedication)}&#8221;</p>` : ''}
  <p class="recipe-meta">${escapeXml(doc.familyName)} · ${escapeXml(doc.generatedAt.slice(0, 4))}</p>
</section>`;
  spineItems.push({
    id: 'cover',
    href: 'cover.xhtml',
    title: doc.title,
    xhtml: wrapCookbookXhtml(doc.title, coverBody),
  });

  // Table of Contents HTML page
  const tocListHtml = doc.groups
    .map(
      (g, idx) =>
        `<li><a href="chapter-${idx + 1}.xhtml">${escapeXml(g.romanNumeral)}. ${escapeXml(g.title)} (${g.recipes.length})</a></li>`
    )
    .join('\n');
  spineItems.push({
    id: 'toc-page',
    href: 'toc.xhtml',
    title: 'Table of Contents',
    xhtml: wrapCookbookXhtml(
      'Table of Contents',
      `<section><p class="kicker">Contents</p><h1>Table of Contents</h1><ol>${tocListHtml}</ol></section>`
    ),
  });

  // Chapters
  doc.groups.forEach((group, groupIdx) => {
    const chapterHref = `chapter-${groupIdx + 1}.xhtml`;
    const recipesHtml = group.recipes
      .map((recipe) => {
        const metaBits: string[] = [recipe.courseLabel];
        if (recipe.attributedAncestor) metaBits.push(`From ${recipe.attributedAncestor.full_name}`);
        const timing = formatRecipeTimingLine(recipe);
        if (timing) metaBits.push(timing);

        let photoHtml = '';
        if (doc.includePhotos && recipe.photos.length > 0) {
          const firstPhoto = recipe.photos[0];
          if (firstPhoto) {
            const imgHref = `images/${firstPhoto.filename}`;
            if (!seenImageHrefs.has(imgHref)) {
              seenImageHrefs.add(imgHref);
              embeddedImages.push({
                id: `img-${embeddedImages.length + 1}`,
                href: imgHref,
                mediaType: firstPhoto.mimeType,
                bytes: firstPhoto.bytes,
              });
            }
            photoHtml = `<figure><img class="recipe-photo" src="${escapeXml(imgHref)}" alt="${escapeXml(firstPhoto.caption || recipe.title)}" />${
              firstPhoto.caption ? `<figcaption>${escapeXml(firstPhoto.caption)}</figcaption>` : ''
            }</figure>`;
          }
        }

        const ingHtml =
          recipe.ingredients.length > 0
            ? `<h3 class="section-label">Ingredients</h3><ul>${recipe.ingredients
                .map((ing) => `<li>${escapeXml(formatIngredientLine(ing))}</li>`)
                .join('')}</ul>`
            : '';

        const stepsHtml =
          recipe.steps.length > 0
            ? `<h3 class="section-label">Preparation</h3><ol>${recipe.steps
                .map(
                  (step) =>
                    `<li>${escapeXml(step.instruction)}${step.note ? ` <em>(${escapeXml(step.note)})</em>` : ''}</li>`
                )
                .join('')}</ol>`
            : '';

        const storyHtml =
          doc.includeStories && (recipe.storyParagraphs.length > 0 || recipe.provenanceNote)
            ? `<h3 class="section-label">Family Story &amp; Notes</h3>${recipe.storyParagraphs
                .map((para) => `<p>${escapeXml(para)}</p>`)
                .join('')}${
                recipe.provenanceNote
                  ? `<p class="recipe-meta"><em>Provenance: ${escapeXml(recipe.provenanceNote)}</em></p>`
                  : ''
              }`
            : '';

        const commentsHtml =
          doc.includeStories && recipe.comments.length > 0
            ? `<h3 class="section-label">Kitchen Notes</h3><ul>${recipe.comments
                .map((c) => `<li><strong>${escapeXml(c.authorName)}:</strong> ${escapeXml(c.body)}</li>`)
                .join('')}</ul>`
            : '';

        return `<article class="recipe-card" id="recipe-${escapeXml(recipe.id)}">
  <h2>${escapeXml(recipe.title)}</h2>
  <p class="recipe-meta">${escapeXml(metaBits.join(' · '))}</p>
  ${recipe.summary ? `<p><em>${escapeXml(recipe.summary)}</em></p>` : ''}
  ${photoHtml}
  ${ingHtml}
  ${stepsHtml}
  ${storyHtml}
  ${commentsHtml}
</article>`;
      })
      .join('\n');

    spineItems.push({
      id: `ch-${groupIdx + 1}`,
      href: chapterHref,
      title: `${group.romanNumeral}. ${group.title}`,
      xhtml: wrapCookbookXhtml(
        group.title,
        `<section><p class="kicker">Chapter ${escapeXml(group.romanNumeral)}</p><h1>${escapeXml(group.title)}</h1>\n${recipesHtml}\n</section>`
      ),
    });
  });

  // Colophon
  spineItems.push({
    id: 'colophon',
    href: 'colophon.xhtml',
    title: 'Colophon',
    xhtml: wrapCookbookXhtml(
      'Colophon',
      `<section class="colophon"><p class="kicker">Colophon</p><p>${escapeXml(doc.privacyNotice)}</p><p>Typeset by Kinloom Heirloom Press (${escapeXml(KINLOOM_SERVER_VERSION)}) · ${escapeXml(doc.generatedAt.slice(0, 10))}</p></section>`
    ),
  });

  const navLi = spineItems
    .map((item) => `      <li><a href="${escapeXml(item.href)}">${escapeXml(item.title)}</a></li>`)
    .join('\n');
  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head>
  <meta charset="utf-8" />
  <title>Navigation</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
${navLi}
    </ol>
  </nav>
</body>
</html>`;

  const ncxNavPoints = spineItems
    .map(
      (item, idx) => `    <navPoint id="navPoint-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapeXml(item.title)}</text></navLabel>
      <content src="${escapeXml(item.href)}" />
    </navPoint>`
    )
    .join('\n');
  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookUid)}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>${escapeXml(doc.title)}</text></docTitle>
  <navMap>
${ncxNavPoints}
  </navMap>
</ncx>`;

  const manifestItems = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
    '    <item id="css" href="styles.css" media-type="text/css" />',
    ...spineItems.map(
      (item) =>
        `    <item id="${escapeXml(item.id)}" href="${escapeXml(item.href)}" media-type="application/xhtml+xml" />`
    ),
    ...embeddedImages.map(
      (img) =>
        `    <item id="${escapeXml(img.id)}" href="${escapeXml(img.href)}" media-type="${escapeXml(img.mediaType)}" />`
    ),
  ].join('\n');

  const spineRefs = spineItems.map((item) => `    <itemref idref="${escapeXml(item.id)}" />`).join('\n');

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(bookUid)}</dc:identifier>
    <dc:title>${escapeXml(doc.title)}</dc:title>
    <dc:creator>${escapeXml(doc.familyName)}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${escapeXml(modifiedIso)}</meta>
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine toc="ncx">
${spineRefs}
  </spine>
</package>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

  const entries: ZipFileEntry[] = [
    { name: 'mimetype', data: UTF8_ENCODER.encode('application/epub+zip') },
    { name: 'META-INF/container.xml', data: UTF8_ENCODER.encode(containerXml) },
    { name: 'OEBPS/content.opf', data: UTF8_ENCODER.encode(contentOpf) },
    { name: 'OEBPS/nav.xhtml', data: UTF8_ENCODER.encode(navXhtml) },
    { name: 'OEBPS/toc.ncx', data: UTF8_ENCODER.encode(tocNcx) },
    { name: 'OEBPS/styles.css', data: UTF8_ENCODER.encode(css) },
    ...spineItems.map((item) => ({
      name: `OEBPS/${item.href}`,
      data: UTF8_ENCODER.encode(item.xhtml),
    })),
    ...embeddedImages.map((img) => ({
      name: `OEBPS/${img.href}`,
      data: img.bytes,
    })),
  ];

  return buildUncompressedZip(entries);
}

/**
 * Serializes a compiled, privacy-scrubbed cookbook into a portable JSON archive payload.
 */
export function serializeCookbookJson(doc: CompiledCookbookDocument): Record<string, unknown> {
  return {
    schema_version: doc.schemaVersion,
    title: doc.title,
    dedication: doc.dedication,
    family_name: doc.familyName,
    group_by: doc.groupBy,
    include_photos: doc.includePhotos,
    include_stories: doc.includeStories,
    generated_at: doc.generatedAt,
    privacy_notice: doc.privacyNotice,
    total_recipes: doc.totalRecipes,
    truncated: doc.truncated,
    skipped_photos_count: doc.skippedPhotosCount,
    chapters: doc.groups.map((group) => ({
      id: group.id,
      roman_numeral: group.romanNumeral,
      title: group.title,
      recipe_count: group.recipes.length,
      recipes: group.recipes.map((recipe) => ({
        id: recipe.id,
        slug: recipe.slug,
        title: recipe.title,
        summary: recipe.summary,
        course: recipe.course,
        course_label: recipe.courseLabel,
        source_era: recipe.sourceEra,
        servings: recipe.servings,
        prep_minutes: recipe.prepMinutes,
        cook_minutes: recipe.cookMinutes,
        attributed_ancestor: recipe.attributedAncestor,
        ingredients: recipe.ingredients,
        steps: recipe.steps,
        ...(doc.includeStories
          ? {
              story_paragraphs: recipe.storyParagraphs,
              provenance_note: recipe.provenanceNote,
              comments: recipe.comments,
            }
          : {}),
        ...(doc.includePhotos
          ? {
              photos: recipe.photos.map((photo) => ({
                id: photo.id,
                filename: photo.filename,
                mime_type: photo.mimeType,
                width: photo.width,
                height: photo.height,
                caption: photo.caption,
              })),
            }
          : {}),
      })),
    })),
  };
}

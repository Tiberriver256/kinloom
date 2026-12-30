import type React from 'react';
import type { UiCookbookExportFormat, UiCookbookGroupBy } from '../../adapters/recipesClient.js';
import { cx } from '../../lib/cx.js';
import type { UiRecipeSummary } from '../../lib/recipes/schemas.js';
import recipeStyles from './Recipes.module.css';

const COURSE_ORDER: readonly string[] = [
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

const COURSE_LABELS: Readonly<Record<string, string>> = {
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

const FALLBACK_ANCESTOR_CHAPTER = 'Family Kitchen & Shared Traditions';

const ROMAN_CHAPTERS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'] as const;

export interface CookbookFolioPreviewProps {
  readonly title: string;
  readonly dedication: string;
  readonly familyName: string;
  readonly groupBy: UiCookbookGroupBy;
  readonly format: UiCookbookExportFormat;
  readonly recipeCount: number;
  readonly includePhotos: boolean;
  readonly includeStories: boolean;
  readonly sampleRecipes: readonly UiRecipeSummary[];
}

interface PreviewTocRow {
  readonly numeral: string;
  readonly label: string;
  readonly count: number;
}

function buildPreviewTocRows(
  sampleRecipes: readonly UiRecipeSummary[],
  groupBy: UiCookbookGroupBy
): readonly PreviewTocRow[] {
  if (groupBy === 'course') {
    const countsByCourse = new Map<string, number>();
    for (const recipe of sampleRecipes) {
      const key = COURSE_LABELS[recipe.course] ? recipe.course : 'other';
      countsByCourse.set(key, (countsByCourse.get(key) ?? 0) + 1);
    }
    const orderedCourses = COURSE_ORDER.filter((course) => (countsByCourse.get(course) ?? 0) > 0);
    if (orderedCourses.length === 0) {
      return [
        { numeral: 'I', label: 'Main Courses', count: 0 },
        { numeral: 'II', label: 'Breads & Baking', count: 0 },
        { numeral: 'III', label: 'Desserts & Sweets', count: 0 },
      ];
    }
    return orderedCourses.slice(0, 5).map((course, idx) => ({
      numeral: ROMAN_CHAPTERS[idx] ?? String(idx + 1),
      label: COURSE_LABELS[course] ?? 'Family Specialties',
      count: countsByCourse.get(course) ?? 0,
    }));
  }

  const countsByAncestor = new Map<string, number>();
  for (const recipe of sampleRecipes) {
    const label = recipe.attributed_person?.full_name || FALLBACK_ANCESTOR_CHAPTER;
    countsByAncestor.set(label, (countsByAncestor.get(label) ?? 0) + 1);
  }
  const entries = [...countsByAncestor.entries()].sort((a, b) => {
    if (a[0] === FALLBACK_ANCESTOR_CHAPTER) {
      return 1;
    }
    if (b[0] === FALLBACK_ANCESTOR_CHAPTER) {
      return -1;
    }
    return a[0].localeCompare(b[0]);
  });
  if (entries.length === 0) {
    return [{ numeral: 'I', label: FALLBACK_ANCESTOR_CHAPTER, count: 0 }];
  }
  return entries.slice(0, 5).map(([label, count], idx) => ({
    numeral: ROMAN_CHAPTERS[idx] ?? String(idx + 1),
    label,
    count,
  }));
}

function formatSpecBadge(format: UiCookbookExportFormat): string {
  if (format === 'epub') {
    return 'EPUB 3.0 · Reflowable';
  }
  if (format === 'json') {
    return 'Portable JSON · Recipe backup';
  }
  return '6 × 9 in · Print PDF';
}

export const CookbookFolioPreview: React.FC<CookbookFolioPreviewProps> = ({
  title,
  dedication,
  familyName,
  groupBy,
  format,
  recipeCount,
  includePhotos,
  includeStories,
  sampleRecipes,
}) => {
  const displayTitle = title.trim() || `${familyName} Family Cookbook`;
  const cleanDedication = dedication.trim();
  const tocRows = buildPreviewTocRows(sampleRecipes, groupBy);
  const metaPills: string[] = [
    `${recipeCount} ${recipeCount === 1 ? 'recipe' : 'recipes'}`,
    includePhotos ? (format === 'json' ? 'Photo metadata' : 'With photos') : 'Text edition',
    includeStories ? 'Stories, notes & comments' : 'Ingredients & steps',
  ];

  return (
    <aside className={cx(recipeStyles, 'cookbook-preview-pane')} aria-label="Sample cookbook layout preview">
      <div className={cx(recipeStyles, 'cookbook-preview-header')}>
        <span className={cx(recipeStyles, 'cookbook-preview-eyebrow')}>Sample Layout Preview</span>
        <span className={cx(recipeStyles, 'cookbook-preview-spec')}>{formatSpecBadge(format)}</span>
      </div>

      <p className={cx(recipeStyles, 'recipe-editor-hint')}>
        Illustrative layout from the current page. Exact chapters and pagination are computed on export.
      </p>

      <div className={cx(recipeStyles, 'cookbook-folio-sheet')}>
        <div className={cx(recipeStyles, 'cookbook-folio-inner-frame')}>
          <div className={cx(recipeStyles, 'cookbook-folio-top-rule')}>
            <span className={cx(recipeStyles, 'cookbook-folio-kicker')}>
              {familyName.toUpperCase()} ARCHIVAL EDITION
            </span>
          </div>

          <div className={cx(recipeStyles, 'cookbook-folio-title-block')}>
            <h3 className={cx(recipeStyles, 'cookbook-folio-title')}>{displayTitle}</h3>
            {cleanDedication && (
              <p className={cx(recipeStyles, 'cookbook-folio-dedication')}>&ldquo;{cleanDedication}&rdquo;</p>
            )}
          </div>

          <div className={cx(recipeStyles, 'cookbook-folio-toc')}>
            <div className={cx(recipeStyles, 'cookbook-folio-toc-heading')}>
              Contents · Grouped by {groupBy === 'ancestor' ? 'Ancestor' : 'Course'}
            </div>
            <ol className={cx(recipeStyles, 'cookbook-folio-toc-list')}>
              {tocRows.map((row) => (
                <li key={row.label} className={cx(recipeStyles, 'cookbook-folio-toc-row')}>
                  <span className={cx(recipeStyles, 'cookbook-folio-toc-roman')}>{row.numeral}.</span>
                  <span className={cx(recipeStyles, 'cookbook-folio-toc-label')}>{row.label}</span>
                  <span className={cx(recipeStyles, 'cookbook-folio-toc-dots')} aria-hidden="true" />
                  <span className={cx(recipeStyles, 'cookbook-folio-toc-count')}>
                    {row.count > 0 ? row.count : '—'}
                  </span>
                </li>
              ))}
            </ol>
          </div>

          <div className={cx(recipeStyles, 'cookbook-folio-footer')}>
            <span>{metaPills.join(' · ')}</span>
          </div>
        </div>
      </div>
    </aside>
  );
};

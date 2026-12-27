import type React from 'react';
import type { UiCookbookExportFormat, UiCookbookGroupBy } from '../../adapters/recipesClient.js';
import { cx } from '../../lib/cx.js';
import type { UiRecipeSummary } from '../../lib/recipes/schemas.js';
import recipeStyles from './Recipes.module.css';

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
  const counts = new Map<string, number>();
  for (const recipe of sampleRecipes) {
    const label =
      groupBy === 'ancestor'
        ? recipe.attributed_person?.full_name || 'Shared Family Kitchen'
        : (COURSE_LABELS[recipe.course] ?? 'Family Specialties');
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (entries.length === 0) {
    return groupBy === 'ancestor'
      ? [{ numeral: 'I', label: 'Shared Family Kitchen', count: 0 }]
      : [
          { numeral: 'I', label: 'Main Courses', count: 0 },
          { numeral: 'II', label: 'Breads & Baking', count: 0 },
          { numeral: 'III', label: 'Desserts & Sweets', count: 0 },
        ];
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
    includePhotos ? 'With photos' : 'Text edition',
    includeStories ? 'Stories & notes' : 'Ingredients & steps',
  ];

  return (
    <aside className={cx(recipeStyles, 'cookbook-preview-pane')} aria-label="Live cookbook folio preview">
      <div className={cx(recipeStyles, 'cookbook-preview-header')}>
        <span className={cx(recipeStyles, 'cookbook-preview-eyebrow')}>Live Folio Preview</span>
        <span className={cx(recipeStyles, 'cookbook-preview-spec')}>{formatSpecBadge(format)}</span>
      </div>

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

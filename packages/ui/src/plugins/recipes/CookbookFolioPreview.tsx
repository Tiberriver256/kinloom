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
  readonly estimatedPage: number;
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
      ? [{ numeral: 'I', label: 'Shared Family Kitchen', count: 0, estimatedPage: 4 }]
      : [
          { numeral: 'I', label: 'Main Courses', count: 0, estimatedPage: 4 },
          { numeral: 'II', label: 'Breads & Baking', count: 0, estimatedPage: 18 },
          { numeral: 'III', label: 'Desserts & Sweets', count: 0, estimatedPage: 31 },
        ];
  }
  let pageCursor = 4;
  return entries.slice(0, 5).map(([label, count], idx) => {
    const row: PreviewTocRow = {
      numeral: ROMAN_CHAPTERS[idx] ?? String(idx + 1),
      label,
      count,
      estimatedPage: pageCursor,
    };
    pageCursor += Math.max(2, count * 2);
    return row;
  });
}

function formatSpecBadge(format: UiCookbookExportFormat): string {
  if (format === 'epub') {
    return 'EPUB 3.0 · Reflowable';
  }
  if (format === 'json') {
    return 'Portable JSON · Schema v1';
  }
  return '6 × 9 in · Archival PDF Folio';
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
  const previewPhotoUrl = sampleRecipes.find((r) => Boolean(r.cover_photo_url))?.cover_photo_url ?? null;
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
            {includePhotos && (
              <div className={cx(recipeStyles, 'cookbook-folio-photo-frame')} aria-hidden="true">
                {previewPhotoUrl ? (
                  <img
                    src={previewPhotoUrl}
                    alt=""
                    className={cx(recipeStyles, 'cookbook-folio-photo-img')}
                  />
                ) : (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 180 96"
                    className={cx(recipeStyles, 'cookbook-folio-photo-svg')}
                    focusable="false"
                  >
                    <rect x="0" y="0" width="180" height="96" rx="2" fill="#f5efe2" />
                    <rect
                      x="10"
                      y="9"
                      width="160"
                      height="78"
                      rx="2"
                      fill="#fcf9f2"
                      stroke="#c8b89a"
                      strokeWidth="1"
                    />
                    <line x1="22" y1="24" x2="158" y2="24" stroke="#d8cab0" strokeWidth="1" />
                    <line x1="22" y1="38" x2="146" y2="38" stroke="#e2d6c0" strokeWidth="1" />
                    <line x1="22" y1="50" x2="152" y2="50" stroke="#e2d6c0" strokeWidth="1" />
                    <line x1="22" y1="62" x2="132" y2="62" stroke="#e2d6c0" strokeWidth="1" />
                    <line x1="22" y1="74" x2="118" y2="74" stroke="#e2d6c0" strokeWidth="1" />
                    <text
                      x="90"
                      y="20"
                      textAnchor="middle"
                      fill="#745a3a"
                      fontSize="8"
                      fontFamily="serif"
                      fontStyle="italic"
                    >
                      Heirloom Recipe Card
                    </text>
                  </svg>
                )}
              </div>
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
                    {format === 'pdf' ? `p. ${row.estimatedPage}` : row.count > 0 ? row.count : '—'}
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

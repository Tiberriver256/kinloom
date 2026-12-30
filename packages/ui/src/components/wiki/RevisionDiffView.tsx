import type { EntityDiffSummary, EntityPayload, FieldDiff, Person, SourceRecord } from '@kinloom/core';
import { computeEntityDiff } from '@kinloom/core';
import type React from 'react';
import { memo, useMemo, useState } from 'react';
import { cx } from '../../lib/cx.js';
import { formatFieldLabel, formatRevisionDiffValue } from '../../lib/revisionFieldFormat.js';
import wikiPanelStyles from './WikiPanels.module.css';

export interface RevisionDiffViewProps {
  before?: EntityPayload | null | undefined;
  after?: EntityPayload | null | undefined;
  diff?: EntityDiffSummary | undefined;
  beforeLabel?: string | undefined;
  afterLabel?: string | undefined;
  compact?: boolean | undefined;
  peopleById?: ReadonlyMap<string, Person> | undefined;
  sourcesById?: ReadonlyMap<string, SourceRecord> | undefined;
}

interface FormattedDiffRow {
  readonly path: string;
  readonly kind: FieldDiff['kind'];
  readonly glyph: string;
  readonly glyphLabel: string;
  readonly fieldLabel: string;
  readonly beforeText: string;
  readonly afterText: string;
}

const EMPTY_FORMATTED_ROWS: readonly FormattedDiffRow[] = [];

function symbolForKind(kind: FieldDiff['kind']): { glyph: string; label: string } {
  if (kind === 'added') {
    return { glyph: '+', label: 'Added' };
  }
  if (kind === 'removed') {
    return { glyph: '−', label: 'Removed' };
  }
  return { glyph: '~', label: 'Changed' };
}

function formatEntityAwareDiffValue(
  path: string,
  value: unknown,
  mode: 'readable' | 'raw',
  peopleById?: ReadonlyMap<string, Person>,
  sourcesById?: ReadonlyMap<string, SourceRecord>
): string {
  if (value === undefined) {
    return '—';
  }
  if (mode === 'readable' && typeof value === 'string' && value.length > 0) {
    if (
      path === 'from' ||
      path === 'to' ||
      path === 'person_id' ||
      path.endsWith('.from') ||
      path.endsWith('.to') ||
      path.endsWith('.person_id')
    ) {
      const person = peopleById?.get(value);
      if (person && person.full_name !== 'Living') {
        return person.full_name;
      }
    }
    if (path === 'source_id' || path.endsWith('.source_id')) {
      const source = sourcesById?.get(value);
      if (source) {
        return source.citation;
      }
    }
  }
  return formatRevisionDiffValue(path, value, mode, { peopleById, sourcesById });
}

/**
 * Side-by-side visual field diff table using WCAG AAA/AA `--diff-add-*` and `--diff-del-*` tokens
 * with non-color prefix glyphs (`+`, `−`, `~`), human-readable field labels, and a Raw JSON toggle.
 */
const RevisionDiffViewComponent: React.FC<RevisionDiffViewProps> = ({
  before = null,
  after = null,
  diff: providedDiff,
  beforeLabel = 'Before',
  afterLabel = 'After',
  compact = false,
  peopleById,
  sourcesById,
}) => {
  const [mode, setMode] = useState<'readable' | 'raw'>('readable');
  const summary = useMemo(
    () => providedDiff ?? computeEntityDiff(before, after),
    [providedDiff, before, after]
  );

  const formattedRows = useMemo<readonly FormattedDiffRow[]>(() => {
    if (!summary.hasChanges || summary.fields.length === 0) {
      return EMPTY_FORMATTED_ROWS;
    }
    return summary.fields.map((field) => {
      const sym = symbolForKind(field.kind);
      return {
        path: field.path,
        kind: field.kind,
        glyph: sym.glyph,
        glyphLabel: sym.label,
        fieldLabel: mode === 'raw' ? field.path : formatFieldLabel(field.path),
        beforeText:
          field.kind === 'added'
            ? '—'
            : formatEntityAwareDiffValue(field.path, field.before, mode, peopleById, sourcesById),
        afterText:
          field.kind === 'removed'
            ? '—'
            : formatEntityAwareDiffValue(field.path, field.after, mode, peopleById, sourcesById),
      };
    });
  }, [summary, mode, peopleById, sourcesById]);

  if (!summary.hasChanges || formattedRows.length === 0) {
    return (
      <div className={cx(wikiPanelStyles, 'wiki-diff-empty')}>
        No visible field differences between {beforeLabel.toLowerCase()} and {afterLabel.toLowerCase()} (some
        fields may be hidden by living-person privacy rules).
      </div>
    );
  }

  return (
    <div className={cx(wikiPanelStyles, `wiki-diff-wrap${compact ? ' is-compact' : ''}`)}>
      <div className={cx(wikiPanelStyles, 'wiki-diff-summary-bar')}>
        <div className={cx(wikiPanelStyles, 'wiki-diff-stats')}>
          <span className={cx(wikiPanelStyles, 'wiki-diff-stat wiki-diff-stat-add')}>
            +{summary.addedCount} added
          </span>
          <span className={cx(wikiPanelStyles, 'wiki-diff-stat wiki-diff-stat-del')}>
            −{summary.removedCount} removed
          </span>
          <span className={cx(wikiPanelStyles, 'wiki-diff-stat wiki-diff-stat-chg')}>
            ~{summary.changedCount} changed
          </span>
        </div>
        <button
          type="button"
          className={cx(wikiPanelStyles, 'wiki-diff-mode-btn')}
          aria-pressed={mode === 'raw'}
          onClick={() => {
            setMode((prev) => (prev === 'readable' ? 'raw' : 'readable'));
          }}
        >
          {mode === 'raw' ? 'Readable diff' : 'Raw JSON'}
        </button>
      </div>

      <div
        className={cx(wikiPanelStyles, 'wiki-diff-table-region')}
        role="region"
        aria-label="Field differences"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: horizontally scrollable region needs keyboard focus
        tabIndex={0}
      >
        <table className={cx(wikiPanelStyles, 'wiki-diff-table')}>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">{beforeLabel}</th>
              <th scope="col">{afterLabel}</th>
            </tr>
          </thead>
          <tbody>
            {formattedRows.map((row) => (
              <tr key={row.path} className={`wiki-diff-row kind-${row.kind}`}>
                <th scope="row" className={cx(wikiPanelStyles, 'wiki-diff-field-cell')}>
                  <span
                    className={cx(wikiPanelStyles, 'wiki-diff-glyph')}
                    role="img"
                    aria-label={row.glyphLabel}
                  >
                    {row.glyph}
                  </span>
                  {mode === 'raw' ? (
                    <code className={cx(wikiPanelStyles, 'wiki-diff-raw-key')}>{row.fieldLabel}</code>
                  ) : (
                    <span>{row.fieldLabel}</span>
                  )}
                </th>
                <td
                  data-label={beforeLabel}
                  className={cx(
                    wikiPanelStyles,
                    row.kind === 'added' ? 'wiki-diff-cell-empty' : 'wiki-diff-cell-del'
                  )}
                >
                  {row.kind !== 'added' && (
                    <span className={'wiki-diff-prefix'} aria-hidden="true">
                      −{' '}
                    </span>
                  )}
                  <span className={cx(wikiPanelStyles, 'wiki-diff-value')}>{row.beforeText}</span>
                </td>
                <td
                  data-label={afterLabel}
                  className={cx(
                    wikiPanelStyles,
                    row.kind === 'removed' ? 'wiki-diff-cell-empty' : 'wiki-diff-cell-add'
                  )}
                >
                  {row.kind !== 'removed' && (
                    <span className={'wiki-diff-prefix'} aria-hidden="true">
                      +{' '}
                    </span>
                  )}
                  <span className={cx(wikiPanelStyles, 'wiki-diff-value')}>{row.afterText}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const RevisionDiffView: React.FC<RevisionDiffViewProps> = memo(RevisionDiffViewComponent);

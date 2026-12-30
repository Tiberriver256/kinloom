import type { EvidenceTier, SourceRecord } from '@kinloom/core';
import { buildLibrarianCitation, formatSourceTypeLabel } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import citationStyles from '../../styles/Citations.module.css';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import evidenceStyles from '../EvidencePage.module.css';

type LibrarianCitation = ReturnType<typeof buildLibrarianCitation>;
const librarianCitationCache = new WeakMap<SourceRecord, LibrarianCitation>();

function getCachedLibrarianCitation(source: SourceRecord): LibrarianCitation {
  let cached = librarianCitationCache.get(source);
  if (!cached) {
    cached = buildLibrarianCitation(source);
    librarianCitationCache.set(source, cached);
  }
  return cached;
}

const GPS_SOURCE_TIER_LABELS: Readonly<Record<EvidenceTier, string>> = {
  primary: 'Original Source',
  published: 'Authored / Published Source',
  family: 'Authored / Family Account',
  derivative: 'Derivative Source',
  unverified: 'Citation Needed',
};

const MANUSCRIPT_CODE_EXPANSIONS: Readonly<Record<string, string>> = {
  als: 'Autograph Letter Signed (ALS)',
  autograph_letter_signed: 'Autograph Letter Signed (ALS)',
  ls: 'Letter Signed (LS)',
  letter_signed: 'Letter Signed (LS)',
  al: 'Autograph Letter (AL)',
  autograph_letter: 'Autograph Letter (AL)',
  an: 'Autograph Note (AN)',
  autograph_note: 'Autograph Note (AN)',
};

function formatDacsSourceTypeLabel(sourceType?: string): string {
  const normalized = (sourceType || '').trim().toLowerCase();
  if (!normalized) {
    return 'Archival record';
  }
  const expanded = MANUSCRIPT_CODE_EXPANSIONS[normalized];
  if (expanded) {
    return expanded;
  }
  const raw = formatSourceTypeLabel(sourceType);
  return raw.replace(/\b(Papers|Records|Collection)\b/g, (word) => word.toLowerCase());
}

export interface EvidenceSourcesTabProps {
  readonly totalSourceCount: number;
  readonly canEdit?: boolean;
  readonly filteredSources: readonly SourceRecord[];
  readonly sourceLimit?: number;
  readonly sourceQuery: string;
  readonly sourceUsageCounts: ReadonlyMap<string, number>;
  readonly readableSourceIds: ReadonlySet<string>;
  readonly onSourceQueryChange: (value: string) => void;
  readonly onLoadMoreSources?: () => void;
  readonly onOpenSourceInspector: (params: { sourceId: string }) => void;
  readonly onOpenSourceReader: (params: { sourceId: string }) => void;
}

export const EvidenceSourcesTab: React.FC<EvidenceSourcesTabProps> = ({
  totalSourceCount,
  canEdit = false,
  filteredSources,
  sourceLimit,
  sourceQuery,
  sourceUsageCounts,
  readableSourceIds,
  onSourceQueryChange,
  onLoadMoreSources,
  onOpenSourceInspector,
  onOpenSourceReader,
}) => {
  const effectiveSourceLimit = sourceLimit ?? filteredSources.length;
  const visibleSources = filteredSources.slice(0, effectiveSourceLimit);
  const remainingSources = Math.max(0, filteredSources.length - visibleSources.length);

  return (
    <section className={cx(layoutStyles, 'place-map-box')} style={{ marginBottom: 0 }}>
      <div className={cx(evidenceStyles, 'evidence-section-header')}>
        <h2 className={cx(evidenceStyles, 'evidence-section-title')}>
          {KINLOOM_VOCABULARY.evidence.sourceRegistryHeading} ({filteredSources.length})
        </h2>
        <input
          type="search"
          spellCheck={false}
          className={cx(controlStyles, 'search-input')}
          placeholder="Filter sources or repositories…"
          value={sourceQuery}
          onChange={(e) => {
            onSourceQueryChange(e.target.value);
          }}
          aria-label="Filter archival sources"
        />
      </div>
      <div className={cx(evidenceStyles, 'evidence-source-list')}>
        {filteredSources.length === 0 ? (
          <EmptyStateNotice
            eyebrow={totalSourceCount === 0 ? 'Source Registry' : undefined}
            title={
              totalSourceCount === 0 ? 'No sources have been cataloged yet.' : 'No sources match that filter.'
            }
            body={
              totalSourceCount === 0
                ? 'Catalog original census, vital, and archival sources so every milestone links back to verifiable evidence.'
                : `No cataloged sources matched “${sourceQuery.trim()}”.`
            }
            action={
              sourceQuery.trim() ? (
                <button
                  type="button"
                  className={cx(controlStyles, 'pill-btn')}
                  onClick={() => {
                    onSourceQueryChange('');
                  }}
                >
                  Clear filter
                </button>
              ) : totalSourceCount === 0 && canEdit ? (
                <Link to="/" className={cx(controlStyles, 'pill-btn active')}>
                  Browse People to add a source
                </Link>
              ) : undefined
            }
          />
        ) : (
          <>
            {visibleSources.map((s) => {
              const count = sourceUsageCounts.get(s.id) || 0;
              const readable = readableSourceIds.has(s.id);
              const cit = getCachedLibrarianCitation(s);
              return (
                <div key={s.id} className={cx(evidenceStyles, 'evidence-source-row')}>
                  <div>
                    <div className={cx(evidenceStyles, 'evidence-source-meta')}>
                      <span className={cx(citationStyles, `evidence-tier-badge tier-${cit.tier}`)}>
                        {GPS_SOURCE_TIER_LABELS[cit.tier]}
                      </span>
                      {cit.author && (
                        <span className={cx(evidenceStyles, 'evidence-source-author')}>{cit.author}</span>
                      )}
                      <span className={cx(evidenceStyles, 'evidence-source-count')}>
                        {count} event citation{count === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className={cx(evidenceStyles, 'evidence-source-title')}>{cit.title}</div>
                    <div className={cx(evidenceStyles, 'evidence-source-repo')}>
                      {cit.repository ? `Repository: ${cit.repository} · ` : ''}
                      {formatDacsSourceTypeLabel(s.source_type)}
                    </div>
                  </div>
                  <div className={cx(evidenceStyles, 'evidence-source-actions')}>
                    <button
                      type="button"
                      className={cx(citationStyles, 'source-action-btn primary')}
                      onClick={() => {
                        onOpenSourceInspector({ sourceId: s.id });
                      }}
                    >
                      Inspect Source →
                    </button>
                    {readable && (
                      <button
                        type="button"
                        className={cx(citationStyles, 'source-action-btn')}
                        onClick={() => {
                          onOpenSourceReader({ sourceId: s.id });
                        }}
                      >
                        {KINLOOM_VOCABULARY.sources.openReaderCta}
                      </button>
                    )}
                    {s.url && (
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={cx(citationStyles, 'source-action-btn')}
                      >
                        Open Archive ↗
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
            {remainingSources > 0 && onLoadMoreSources && (
              <div className={cx(evidenceStyles, 'evidence-pagination-bar')}>
                <span className={cx(evidenceStyles, 'evidence-pagination-count')}>
                  Showing {visibleSources.length} of {filteredSources.length}
                </span>
                <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onLoadMoreSources}>
                  Show more ({remainingSources} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};

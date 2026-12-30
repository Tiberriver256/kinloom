import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { FieldError, RequiredMark } from '../../components/FormValidationPrimitives.js';
import { Select } from '../../components/Select.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { useRovingTabIndex } from '../../hooks/keyboardNav.js';
import {
  formatBookByteSize,
  formatBookTimestampLabel,
  UI_BOOK_BINDINGS,
  UI_BOOK_PAPER_STOCKS,
  UI_BOOK_TRIM_PRESETS,
  type UiBookBindingStyle,
  type UiBookCompileResponse,
  type UiBookEdition,
  type UiBookPaperStock,
  type UiBookStatusResponse,
  type UiBookTrimPresetId,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import { buildFieldAriaProps, type FieldErrorMap } from '../../lib/formValidation.js';
import styles from './BookPublishing.module.css';
import type { BookPublishingFieldKey, BookSpecFormState } from './bookPublishingAdminState.js';
import { type PrepressDiagramMode, PrepressSpreadDiagram } from './PrepressSpreadDiagram.js';
import { type LivePrepressPreviewMetrics, UI_PREPRESS_TRIM_SPECS } from './prepressPreview.js';

const EMPTY_FIELD_ERRORS: FieldErrorMap<BookPublishingFieldKey> = {};

interface BookPublishingKpiGridProps {
  readonly status: UiBookStatusResponse;
  readonly livePrepress: LivePrepressPreviewMetrics;
  readonly trimShortLabel: string;
}

function formatPdfRendererLabel(renderer: string): string {
  switch (renderer) {
    case 'cloudflare-browser-binding':
    case 'cloudflare-browser-rendering':
    case 'playwright-chromium':
    case 'typst':
      return 'Print-ready PDF active';
    case 'deterministic-pdf':
      return 'Basic text-only PDF active';
    case 'unconfigured':
      return 'PDF renderer not set up';
    default:
      return 'PDF renderer configured';
  }
}

function appendDownloadQueryParam(url: string): string {
  if (!url) {
    return url;
  }
  const hasDownloadParam = /(?:^|[?&])download=1(?:&|$)/.test(url);
  if (hasDownloadParam) {
    return url;
  }
  return url.includes('?') ? `${url}&download=1` : `${url}?download=1`;
}

export const BookPublishingKpiGrid: React.FC<BookPublishingKpiGridProps> = ({
  status,
  livePrepress,
  trimShortLabel,
}) => {
  const exceedsHardcoverLimit = status.readiness === null;
  return (
    <>
      <div className={cx(styles, 'bp-kpi-grid')}>
        <div className={cx(styles, 'bp-kpi-card')}>
          <span className={cx(styles, 'bp-kpi-label')}>Print Publisher</span>
          <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-active-publisher">
            {status.active_publisher}
          </span>
          <span className={cx(styles, 'bp-kpi-meta')} data-testid="bp-pdf-renderer-meta">
            {formatPdfRendererLabel(status.pdf_renderer)}
          </span>
        </div>
        <div className={cx(styles, 'bp-kpi-card')}>
          <span className={cx(styles, 'bp-kpi-label')}>Privacy Readiness</span>
          <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-included-people">
            {exceedsHardcoverLimit
              ? 'Exceeds 800-page hardcover limit'
              : `${status.readiness.included_people} people`}
          </span>
          <span className={cx(styles, 'bp-kpi-meta')}>
            {exceedsHardcoverLimit
              ? 'Select a single Family Branch below to compile or order'
              : `${status.readiness.excluded_living_people} living excluded by default`}
          </span>
        </div>
        <div className={cx(styles, 'bp-kpi-card')}>
          <span className={cx(styles, 'bp-kpi-label')}>
            {livePrepress.isExactCompiledCount ? 'Compiled Hardcover Length' : 'Est. Hardcover Length'}
          </span>
          <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-estimated-pages">
            {exceedsHardcoverLimit && !livePrepress.isExactCompiledCount
              ? '> 800 pp.'
              : `${livePrepress.estimatedPages}\u00A0pp.`}
          </span>
          <span className={cx(styles, 'bp-kpi-meta')} data-testid="bp-live-spine-meta">
            {exceedsHardcoverLimit && !livePrepress.isExactCompiledCount
              ? `Single hardcover maximum is 800 pp. · ${trimShortLabel}`
              : `Spine: ${livePrepress.spineWidthIn}\u00A0in. (${livePrepress.spineWidthMm}\u00A0mm) · ${trimShortLabel}`}
          </span>
        </div>
      </div>

      {(status.pdf_renderer === 'unconfigured' || status.pdf_renderer === 'deterministic-pdf') && (
        <div className={cx(styles, 'bp-warning-box')} role="status" data-testid="bp-fallback-renderer-notice">
          <p className={cx(styles, 'bp-notice-summary')}>
            {status.pdf_renderer === 'unconfigured' ? (
              <>
                <strong>Print-ready PDF rendering is not configured yet.</strong> PDF compilation and print
                orders are unavailable until you configure a PDF renderer in{' '}
                <strong>Plugins &amp; Publishing → Archival Book Publishing &amp; POD</strong>.
              </>
            ) : (
              <>
                <strong>Basic text-only PDF mode is active.</strong> Books currently render without archival
                fonts or portraits. Configure a print-ready PDF renderer in{' '}
                <strong>Plugins &amp; Publishing → Archival Book Publishing &amp; POD</strong> to include web
                fonts, portraits, and archival plates.
              </>
            )}
          </p>
          <details className={cx(styles, 'bp-tech-details')} data-testid="bp-fallback-renderer-tech-details">
            <summary className={cx(styles, 'bp-tech-summary')}>Technical setup details</summary>
            <p className={cx(styles, 'bp-tech-body')}>
              Active renderer: <code>{status.pdf_renderer}</code>. Bind{' '}
              <code>{'"browser": { "binding": "BROWSER" }'}</code> with{' '}
              <code>{'compatibility_date >= "2026-03-24"'}</code> in <code>wrangler.jsonc</code> (for{' '}
              {/* check-prose-disable-next-line -- Cloudflare Browser Rendering product name ("Quick Actions") */}
              <code>env.BROWSER</code> Quick Actions), or add your <strong>Cloudflare Account ID</strong> and{' '}
              <strong>Cloudflare Browser Rendering API Token</strong> in{' '}
              <strong>Plugins &amp; Publishing → Archival Book Publishing &amp; POD</strong>.
            </p>
          </details>
        </div>
      )}

      {status.pdf_renderer === 'cloudflare-browser-binding' && (
        <div
          className={cx(styles, 'bp-info-box')}
          role="status"
          data-testid="bp-native-browser-binding-notice"
        >
          <p className={cx(styles, 'bp-notice-summary')}>
            Print-ready PDF rendering is active. Books include archival fonts, portraits, and full-bleed
            covers.
          </p>
          <details className={cx(styles, 'bp-tech-details')} data-testid="bp-native-browser-tech-details">
            <summary className={cx(styles, 'bp-tech-summary')}>Technical setup details</summary>
            <p className={cx(styles, 'bp-tech-body')}>
              Native Worker Browser binding active (<code>env.BROWSER</code>). Print-ready PDFs render
              directly
              {/* check-prose-disable-next-line -- Cloudflare Browser Rendering product name ("Quick Actions") */}
              through Cloudflare Browser Run Quick Actions (
              <code>{"env.BROWSER.quickAction('pdf', ...)"}</code>,{' '}
              <code>{'compatibility_date >= "2026-03-24"'}</code>) — no API token configuration required.
              Renderer: <code>{status.pdf_renderer}</code>.
            </p>
          </details>
        </div>
      )}
    </>
  );
};

const CompiledArtifactTechDetails: React.FC<{
  readonly contentHash?: string | undefined;
  readonly renderer?: string | undefined;
}> = ({ contentHash, renderer }) => {
  if (!contentHash && !renderer) {
    return null;
  }
  return (
    <details className={cx(styles, 'bp-tech-details')} data-testid="bp-compiled-tech-details">
      <summary className={cx(styles, 'bp-tech-summary')}>Technical details</summary>
      <p className={cx(styles, 'bp-tech-body')}>
        {contentHash ? (
          <>
            Content hash: <code>{contentHash.slice(0, 8)}</code>
            {renderer ? ' · ' : ''}
          </>
        ) : null}
        {renderer ? (
          <>
            Renderer: <code>{renderer}</code>
          </>
        ) : null}
      </p>
    </details>
  );
};

const CompiledArtifactPreview: React.FC<{
  readonly compiled: UiBookCompileResponse;
  readonly isCachedRenderUpToDate: boolean;
  readonly archiveContentChanged: boolean;
}> = ({ compiled, isCachedRenderUpToDate, archiveContentChanged }) => {
  const compiledTimeLabel = formatBookTimestampLabel(compiled.compiled_at);
  const statusLabel = isCachedRenderUpToDate
    ? 'Up to Date'
    : archiveContentChanged
      ? 'Archive Changed'
      : 'Settings Changed';

  return (
    <div className={cx(styles, 'bp-artifact-box')} data-testid="bp-compiled-preview">
      <div className={cx(styles, 'bp-artifact-header')}>
        <strong>
          {compiled.report.title} — {compiled.report.counts.finalPageCount} pages (
          {compiled.report.coverDimensions.totalWidthIn} × {compiled.report.coverDimensions.totalHeightIn} in
          cover, spine {compiled.report.coverDimensions.spineWidthIn} in)
        </strong>
        <span
          className={cx(
            styles,
            isCachedRenderUpToDate ? 'bp-cache-pill bp-cache-pill-fresh' : 'bp-cache-pill bp-cache-pill-stale'
          )}
          data-testid="bp-cache-status-pill"
        >
          {statusLabel}
        </span>
      </div>
      <p className={cx(styles, 'bp-job-meta')}>
        SKU: {compiled.report.coverDimensions.providerSku} · Living excluded:{' '}
        {compiled.report.counts.excludedLivingPeople} · Spine text:{' '}
        {compiled.report.coverDimensions.allowSpineText
          ? 'Enabled'
          : 'Omitted (requires ≥\u00A080\u00A0pp. and ≥\u00A00.375\u00A0in. spine)'}
        {compiled.compiled_at && compiledTimeLabel ? (
          <>
            {' '}
            · Compiled{' '}
            <time dateTime={compiled.compiled_at} title={compiled.compiled_at} data-testid="bp-compiled-time">
              {compiledTimeLabel}
            </time>
          </>
        ) : null}
      </p>
      <div className={cx(styles, 'bp-artifact-links')}>
        <a
          href={appendDownloadQueryParam(compiled.artifacts.interior_pdf_url)}
          download="kinloom-hardcover-interior.pdf"
          className={cx(styles, 'bp-download-link')}
          data-testid="bp-download-interior"
        >
          Download Interior PDF ({formatBookByteSize(compiled.artifacts.interior_bytes)})
        </a>
        <a
          href={appendDownloadQueryParam(compiled.artifacts.cover_pdf_url)}
          download="kinloom-hardcover-cover.pdf"
          className={cx(styles, 'bp-download-link bp-download-link-secondary')}
          data-testid="bp-download-cover"
        >
          Download Cover PDF ({formatBookByteSize(compiled.artifacts.cover_bytes)})
        </a>
      </div>
      {isCachedRenderUpToDate ? (
        <p className={cx(styles, 'bp-cache-note')} data-testid="bp-cache-up-to-date-note">
          Saved PDFs match the current archive content. Regeneration unlocks automatically if archive content
          or book settings change.
        </p>
      ) : (
        <p className={cx(styles, 'bp-cache-note')} data-testid="bp-cache-stale-note">
          {archiveContentChanged
            ? 'Archive content changed since this render — regenerate PDFs to include the latest records.'
            : 'Book specification changed — regenerate PDFs to update pagination and cover spine.'}
        </p>
      )}
      <CompiledArtifactTechDetails contentHash={compiled.content_hash} renderer={compiled.renderer} />
    </div>
  );
};

const PREPRESS_DIAGRAM_MODES: readonly PrepressDiagramMode[] = ['spread', 'cover'];
const PREPRESS_DIAGRAM_TABS: ReadonlyArray<{
  readonly mode: PrepressDiagramMode;
  readonly label: string;
}> = [
  { mode: 'spread', label: 'Interior Spread' },
  { mode: 'cover', label: 'Casewrap Cover' },
];

const LivePrepressPreviewCard: React.FC<{ readonly livePrepress: LivePrepressPreviewMetrics }> = ({
  livePrepress,
}) => {
  const [diagramMode, setDiagramMode] = useState<PrepressDiagramMode>('spread');
  const tabBaseId = useId();
  const panelId = `${tabBaseId}-panel`;
  const activeTabId = `${tabBaseId}-tab-${diagramMode}`;
  const { getTabIndex, setItemRef, onKeyDown } = useRovingTabIndex({
    items: PREPRESS_DIAGRAM_MODES,
    activeId: diagramMode,
    onSelect: setDiagramMode,
    orientation: 'horizontal',
  });

  return (
    <div className={cx(styles, 'bp-previewer')} data-testid="bp-spread-previewer">
      <div className={cx(styles, 'bp-preview-head')}>
        <div className={cx(styles, 'bp-preview-title-group')}>
          <h3 className={cx(styles, 'bp-preview-title')}>Live Prepress Spread &amp; Casewrap Geometry</h3>
          <p className={cx(styles, 'bp-preview-caption')} data-testid="bp-live-sku">
            Lulu SKU: {livePrepress.providerSku} ·{' '}
            {livePrepress.allowSpineText
              ? 'Spine title active (≥\u00A080\u00A0pp. and ≥\u00A00.375\u00A0in. spine)'
              : 'Spine blank (requires ≥\u00A080\u00A0pp. and ≥\u00A00.375\u00A0in. spine)'}
          </p>
        </div>
        <div
          className={cx(styles, 'bp-preview-tabs')}
          role="tablist"
          aria-label="Prepress diagram view"
          onKeyDown={onKeyDown}
        >
          {PREPRESS_DIAGRAM_TABS.map(({ mode, label }) => {
            const isSelected = diagramMode === mode;
            return (
              <button
                key={mode}
                id={`${tabBaseId}-tab-${mode}`}
                ref={setItemRef(mode)}
                type="button"
                role="tab"
                tabIndex={getTabIndex(mode)}
                aria-selected={isSelected}
                aria-controls={panelId}
                className={cx(styles, isSelected ? 'bp-preview-tab bp-preview-tab-active' : 'bp-preview-tab')}
                onClick={() => setDiagramMode(mode)}
                data-testid={`bp-preview-tab-${mode}`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={activeTabId}
        className={cx(styles, 'bp-preview-stage')}
      >
        <PrepressSpreadDiagram metrics={livePrepress} mode={diagramMode} />
      </div>

      <div className={cx(styles, 'bp-spec-ledger')}>
        <div className={cx(styles, 'bp-spec-item')}>
          <span className={cx(styles, 'bp-spec-key')}>300&nbsp;DPI Bleed Leaf</span>
          <span className={cx(styles, 'bp-spec-val')}>
            {livePrepress.bleedWidthIn} × {livePrepress.bleedHeightIn}&nbsp;in. (
            {livePrepress.bleedWidthPx300} × {livePrepress.bleedHeightPx300}&nbsp;px)
          </span>
        </div>
        <div className={cx(styles, 'bp-spec-item')}>
          <span className={cx(styles, 'bp-spec-key')}>Mirrored Verso / Recto Margins</span>
          <span className={cx(styles, 'bp-spec-val')}>
            In {livePrepress.insideGutterIn}″ · Out {livePrepress.outsideMarginIn}″ · Top{' '}
            {livePrepress.topMarginIn}″ · Foot {livePrepress.bottomMarginIn}″
          </span>
        </div>
        <div className={cx(styles, 'bp-spec-item')}>
          <span className={cx(styles, 'bp-spec-key')}>Casewrap Total &amp; Spine</span>
          <span className={cx(styles, 'bp-spec-val')}>
            {livePrepress.coverTotalWidthIn} × {livePrepress.coverTotalHeightIn}&nbsp;in. · Spine{' '}
            {livePrepress.spineWidthIn}″ ({livePrepress.spineWidthMm}&nbsp;mm)
          </span>
        </div>
      </div>
    </div>
  );
};

interface BookPublishingSpecFieldsetProps {
  readonly idPrefix: string;
  readonly status: UiBookStatusResponse;
  readonly specForm: BookSpecFormState;
  readonly livePrepress: LivePrepressPreviewMetrics;
  readonly compiled: UiBookCompileResponse | null;
  readonly compiling: boolean;
  readonly isCachedRenderUpToDate: boolean;
  readonly archiveContentChanged: boolean;
  readonly fieldErrors?: FieldErrorMap<BookPublishingFieldKey>;
  readonly onUpdateSpec: (patch: Partial<BookSpecFormState>) => void;
  readonly onCompile: () => void;
}

export const BookPublishingSpecFieldset: React.FC<BookPublishingSpecFieldsetProps> = ({
  idPrefix,
  status,
  specForm,
  livePrepress,
  compiled,
  compiling,
  isCachedRenderUpToDate,
  archiveContentChanged,
  fieldErrors = EMPTY_FIELD_ERRORS,
  onUpdateSpec,
  onCompile,
}) => {
  const trimShortLabel = UI_PREPRESS_TRIM_SPECS[specForm.trimPreset].shortLabel;
  const compileButtonLabel = compiling
    ? 'Compiling PDFs…'
    : compiled
      ? 'Regenerate Book PDFs'
      : 'Generate Book PDFs';
  const privateWarningId = `${idPrefix}-private-edition-warning`;
  const isPrivateEdition = specForm.edition === 'private';
  const {
    message: editionAnnouncement,
    announce: announceEdition,
    clear: clearEdition,
  } = useStatusAnnouncement();
  const prevPrivateEditionRef = useRef<boolean>(isPrivateEdition);

  useEffect(() => {
    const wasPrivate = prevPrivateEditionRef.current;
    prevPrivateEditionRef.current = isPrivateEdition;
    if (isPrivateEdition && !wasPrivate) {
      announceEdition(
        'Private Family Edition Warning: This edition includes living relatives and is not for public distribution. Confirmation required.'
      );
    } else if (!isPrivateEdition && wasPrivate) {
      clearEdition();
    }
  }, [isPrivateEdition, announceEdition, clearEdition]);

  return (
    <fieldset className={cx(styles, 'bp-fieldset')}>
      <legend className={cx(styles, 'bp-legend')}>1. Edition, Scope &amp; Prepress Specification</legend>
      <StatusAnnouncer message={editionAnnouncement} />
      <div className={cx(styles, 'bp-grid')}>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-title`} className={cx(styles, 'bp-label')}>
            Book Title (Optional Override)
          </label>
          <input
            id={`${idPrefix}-title`}
            type="text"
            className={cx(styles, 'bp-input')}
            placeholder="Defaults to archive title"
            value={specForm.title}
            onChange={(e) => onUpdateSpec({ title: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-subtitle`} className={cx(styles, 'bp-label')}>
            Subtitle
          </label>
          <input
            id={`${idPrefix}-subtitle`}
            type="text"
            className={cx(styles, 'bp-input')}
            placeholder="Optional archival subtitle"
            value={specForm.subtitle}
            onChange={(e) => onUpdateSpec({ subtitle: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-trim`} className={cx(styles, 'bp-label')}>
            Trim Size
          </label>
          <Select
            id={`${idPrefix}-trim`}
            value={specForm.trimPreset}
            onChange={(e) => onUpdateSpec({ trimPreset: e.target.value as UiBookTrimPresetId })}
          >
            {UI_BOOK_TRIM_PRESETS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-binding`} className={cx(styles, 'bp-label')}>
            Hardcover Binding
          </label>
          <Select
            id={`${idPrefix}-binding`}
            value={specForm.binding}
            onChange={(e) => onUpdateSpec({ binding: e.target.value as UiBookBindingStyle })}
          >
            {UI_BOOK_BINDINGS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-paper`} className={cx(styles, 'bp-label')}>
            Paper Stock
          </label>
          <Select
            id={`${idPrefix}-paper`}
            value={specForm.paperStock}
            onChange={(e) => onUpdateSpec({ paperStock: e.target.value as UiBookPaperStock })}
          >
            {UI_BOOK_PAPER_STOCKS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-branch`} className={cx(styles, 'bp-label')}>
            Lineage Scope
          </label>
          <Select
            id={`${idPrefix}-branch`}
            value={specForm.branchId}
            onChange={(e) => onUpdateSpec({ branchId: e.target.value })}
          >
            <option value="">Entire Archive</option>
            {status.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </Select>
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-edition`} className={cx(styles, 'bp-label')}>
            Privacy Edition
          </label>
          <Select
            id={`${idPrefix}-edition`}
            value={specForm.edition}
            onChange={(e) =>
              onUpdateSpec({
                edition: e.target.value as UiBookEdition,
                confirmPrivateLiving: false,
              })
            }
          >
            <option value="public">Public Redacted Edition (Default Safe)</option>
            <option value="private">Private Family Edition (Includes Living)</option>
          </Select>
        </div>
      </div>

      <div className={cx(styles, 'bp-field bp-field-spaced')}>
        <label htmlFor={`${idPrefix}-dedication`} className={cx(styles, 'bp-label')}>
          Dedication Page Note (Optional)
        </label>
        <textarea
          id={`${idPrefix}-dedication`}
          className={cx(styles, 'bp-textarea')}
          placeholder="For future generations of the family…"
          value={specForm.dedication}
          onChange={(e) => onUpdateSpec({ dedication: e.target.value })}
        />
      </div>

      <LivePrepressPreviewCard livePrepress={livePrepress} />

      {isPrivateEdition && (
        <div className={cx(styles, 'bp-warning-box')}>
          <span id={privateWarningId}>
            <strong>Private Family Edition Warning:</strong> This edition includes living relatives and stamps
            “Private Family Edition. Not for Public Distribution.” on the colophon.
          </span>
          <label className={cx(styles, 'bp-checkbox-row')}>
            <input
              id={`${idPrefix}-confirm-private`}
              type="checkbox"
              required
              className={cx(styles, 'bp-checkbox-input')}
              checked={specForm.confirmPrivateLiving}
              {...buildFieldAriaProps({
                errorId: `${idPrefix}-confirm-private-error`,
                hasError: Boolean(fieldErrors.confirmPrivateLiving),
                describedBy: [privateWarningId],
              })}
              onChange={(e) => onUpdateSpec({ confirmPrivateLiving: e.target.checked })}
              data-testid="bp-confirm-private-checkbox"
            />
            <span>
              I confirm this book is strictly for private family distribution. <RequiredMark />
            </span>
          </label>
          <FieldError id={`${idPrefix}-confirm-private-error`} message={fieldErrors.confirmPrivateLiving} />
        </div>
      )}

      {(status.readiness?.review_flags_detected ?? 0) > 0 && specForm.edition === 'public' && (
        <label className={cx(styles, 'bp-checkbox-row')}>
          <input
            type="checkbox"
            required
            className={cx(styles, 'bp-checkbox-input')}
            checked={specForm.acknowledgeReviewFlags}
            onChange={(e) => onUpdateSpec({ acknowledgeReviewFlags: e.target.checked })}
          />
          <span>
            Acknowledge {status.readiness?.review_flags_detected} living-person mention review flag(s) to
            enable Public Edition compilation (flagged names are automatically scrubbed). <RequiredMark />
          </span>
        </label>
      )}

      {compiling && (
        <div
          className={cx(styles, 'bp-progress-box')}
          role="status"
          aria-live="polite"
          data-testid="bp-compile-progress"
        >
          {isPrivateEdition ? (
            <>
              <strong>Typesetting {trimShortLabel} Private Family Edition…</strong> Stripping living portraits
              and private events, paginating mirrored verso/recto leaves, and rendering interior and casewrap
              PDFs.
            </>
          ) : (
            <>
              <strong>Typesetting {trimShortLabel} hardcover volume…</strong> Redacting living relatives,
              paginating mirrored verso/recto leaves, and rendering interior and casewrap PDFs.
            </>
          )}
        </div>
      )}

      {!isCachedRenderUpToDate && (
        <div className={cx(styles, 'bp-actions-row')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            disabled={compiling}
            onClick={onCompile}
            data-testid="bp-compile-btn"
          >
            {compileButtonLabel}
          </button>
        </div>
      )}

      {compiled && (
        <CompiledArtifactPreview
          compiled={compiled}
          isCachedRenderUpToDate={isCachedRenderUpToDate}
          archiveContentChanged={archiveContentChanged}
        />
      )}
    </fieldset>
  );
};

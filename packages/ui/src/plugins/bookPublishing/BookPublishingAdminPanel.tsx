import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import {
  BOOK_PUBLISHING_SERVER_PLUGIN_ID,
  doesBookSpecMatchForm,
  formatBookByteSize,
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  formatBookTimestampLabel,
  UI_BOOK_BINDINGS,
  UI_BOOK_PAPER_STOCKS,
  UI_BOOK_SHIPPING_LEVELS,
  UI_BOOK_TRIM_PRESETS,
  type UiBookBindingStyle,
  type UiBookCompileResponse,
  type UiBookEdition,
  type UiBookEstimateResponse,
  type UiBookPaperStock,
  type UiBookPrintJob,
  type UiBookShippingLevel,
  type UiBookStatusResponse,
  type UiBookTrimPresetId,
  validateUiShippingAddress,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import { useKinloomPlugins } from '../PluginContext.js';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';
import {
  computeLivePrepressMetrics,
  type LivePrepressPreviewMetrics,
  UI_PREPRESS_TRIM_SPECS,
} from './prepressPreview.js';

type ActionFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

type PrepressDiagramMode = 'spread' | 'cover';

const PrepressSpreadDiagram: React.FC<{
  readonly metrics: LivePrepressPreviewMetrics;
  readonly mode: PrepressDiagramMode;
}> = ({ metrics, mode }) => {
  if (mode === 'cover') {
    const svgH = 196;
    const aspect = metrics.coverTotalWidthIn / metrics.coverTotalHeightIn;
    const svgW = Math.round(Math.min(580, Math.max(250, svgH * aspect)));
    const padX = 14;
    const padY = 14;
    const drawW = svgW - padX * 2;
    const drawH = svgH - padY * 2;
    const scaleX = drawW / metrics.coverTotalWidthIn;
    const scaleY = drawH / metrics.coverTotalHeightIn;

    const wrapW = metrics.wrapAllowanceIn * scaleX;
    const wrapH = metrics.wrapAllowanceIn * scaleY;
    const panelW = metrics.trimWidthIn * scaleX;
    const spineW = Math.max(6, metrics.spineWidthIn * scaleX);
    const hingeW = metrics.hingeWidthIn * scaleX;
    const spineX = padX + wrapW + panelW;
    const frontX = spineX + spineW;
    const boardY = padY + wrapH;
    const boardH = drawH - wrapH * 2;

    return (
      <svg
        className={cx(styles, 'bp-preview-svg')}
        viewBox={`0 0 ${svgW} ${svgH}`}
        role="img"
        aria-label={`Hardcover casewrap layout ${metrics.coverTotalWidthIn} by ${metrics.coverTotalHeightIn} inches with ${metrics.spineWidthIn} inch spine`}
        data-testid="bp-preview-svg-cover"
      >
        <title>Hardcover casewrap layout diagram</title>
        <rect x={padX} y={padY} width={drawW} height={drawH} className={cx(styles, 'bp-svg-bleed')} />
        <rect
          x={padX + wrapW}
          y={boardY}
          width={drawW - wrapW * 2}
          height={boardH}
          className={cx(styles, 'bp-svg-cover-board')}
        />
        <rect x={spineX} y={boardY} width={spineW} height={boardH} className={cx(styles, 'bp-svg-gutter')} />
        <line
          x1={spineX - hingeW}
          y1={boardY}
          x2={spineX - hingeW}
          y2={boardY + boardH}
          className={cx(styles, 'bp-svg-live-box')}
        />
        <line
          x1={frontX + hingeW}
          y1={boardY}
          x2={frontX + hingeW}
          y2={boardY + boardH}
          className={cx(styles, 'bp-svg-live-box')}
        />
        <line x1={spineX} y1={padY} x2={spineX} y2={padY + drawH} className={cx(styles, 'bp-svg-fold')} />
        <line x1={frontX} y1={padY} x2={frontX} y2={padY + drawH} className={cx(styles, 'bp-svg-fold')} />
        <text
          x={padX + wrapW + panelW * 0.5}
          y={boardY + boardH * 0.46}
          textAnchor="middle"
          className={cx(styles, 'bp-svg-label-strong')}
        >
          BACK COVER
        </text>
        <text
          x={padX + wrapW + panelW * 0.5}
          y={boardY + boardH * 0.58}
          textAnchor="middle"
          className={cx(styles, 'bp-svg-label-mono')}
        >
          {metrics.trimWidthIn} × {metrics.trimHeightIn}&nbsp;in.
        </text>
        <rect
          x={spineX - Math.min(panelW * 0.34, 42) - 8}
          y={boardY + boardH - 22}
          width={Math.min(panelW * 0.34, 42)}
          height={15}
          className={cx(styles, 'bp-svg-trim')}
        />
        <text
          x={frontX + panelW * 0.5}
          y={boardY + boardH * 0.46}
          textAnchor="middle"
          className={cx(styles, 'bp-svg-label-strong')}
        >
          FRONT COVER
        </text>
        <text
          x={frontX + panelW * 0.5}
          y={boardY + boardH * 0.58}
          textAnchor="middle"
          className={cx(styles, 'bp-svg-label-mono')}
        >
          0.75&nbsp;in. wrap
        </text>
        <text
          x={spineX + spineW * 0.5}
          y={padY - 3}
          textAnchor="middle"
          className={cx(styles, 'bp-svg-label-mono')}
        >
          {metrics.spineWidthIn}″
        </text>
      </svg>
    );
  }

  const spreadWIn = metrics.bleedWidthIn * 2;
  const spreadHIn = metrics.bleedHeightIn;
  const svgH = 196;
  const aspect = spreadWIn / spreadHIn;
  const svgW = Math.round(Math.min(580, Math.max(240, svgH * aspect)));
  const padX = 14;
  const padY = 12;
  const drawW = svgW - padX * 2;
  const drawH = svgH - padY * 2;
  const leafW = drawW / 2;
  const scaleX = leafW / metrics.bleedWidthIn;
  const scaleY = drawH / metrics.bleedHeightIn;

  const bleedPxX = metrics.bleedIn * scaleX;
  const bleedPxY = metrics.bleedIn * scaleY;
  const gutterPx = metrics.insideGutterIn * scaleX;
  const outerPx = metrics.outsideMarginIn * scaleX;
  const topPx = metrics.topMarginIn * scaleY;
  const bottomPx = metrics.bottomMarginIn * scaleY;
  const foldX = padX + leafW;

  const versoLiveX = padX + bleedPxX + outerPx;
  const versoLiveW = Math.max(16, leafW - bleedPxX * 2 - outerPx - gutterPx);
  const rectoLiveX = foldX + bleedPxX + gutterPx;
  const rectoLiveW = versoLiveW;
  const liveY = padY + bleedPxY + topPx;
  const liveH = Math.max(24, drawH - bleedPxY * 2 - topPx - bottomPx);

  return (
    <svg
      className={cx(styles, 'bp-preview-svg')}
      viewBox={`0 0 ${svgW} ${svgH}`}
      role="img"
      aria-label={`Facing verso and recto interior spread for ${metrics.trimWidthIn} by ${metrics.trimHeightIn} inch trim with mirrored ${metrics.insideGutterIn} inch binding gutter`}
      data-testid="bp-preview-svg-spread"
    >
      <title>Facing verso and recto interior spread diagram</title>
      <rect x={padX} y={padY} width={drawW} height={drawH} className={cx(styles, 'bp-svg-bleed')} />
      <rect
        x={padX + bleedPxX}
        y={padY + bleedPxY}
        width={drawW - bleedPxX * 2}
        height={drawH - bleedPxY * 2}
        className={cx(styles, 'bp-svg-trim')}
      />
      <rect
        x={foldX - bleedPxX - gutterPx}
        y={padY + bleedPxY}
        width={(bleedPxX + gutterPx) * 2}
        height={drawH - bleedPxY * 2}
        className={cx(styles, 'bp-svg-gutter')}
      />
      <rect
        x={versoLiveX}
        y={liveY}
        width={versoLiveW}
        height={liveH}
        className={cx(styles, 'bp-svg-live-box')}
      />
      <rect
        x={rectoLiveX}
        y={liveY}
        width={rectoLiveW}
        height={liveH}
        className={cx(styles, 'bp-svg-live-box')}
      />
      <line x1={foldX} y1={padY} x2={foldX} y2={padY + drawH} className={cx(styles, 'bp-svg-fold')} />

      {/* Verso Opening + Consecutive 1.35em Indented Prose Rhythm */}
      <rect
        x={versoLiveX + 4}
        y={liveY + 5}
        width={Math.max(12, versoLiveW * 0.56)}
        height={5}
        className={cx(styles, 'bp-svg-heading-bar')}
      />
      <line
        x1={versoLiveX + 4}
        y1={liveY + 17}
        x2={versoLiveX + versoLiveW - 5}
        y2={liveY + 17}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={versoLiveX + 4}
        y1={liveY + 24}
        x2={versoLiveX + versoLiveW - 9}
        y2={liveY + 24}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={versoLiveX + 13}
        y1={liveY + 32}
        x2={versoLiveX + versoLiveW - 5}
        y2={liveY + 32}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={versoLiveX + 4}
        y1={liveY + 39}
        x2={versoLiveX + versoLiveW - 12}
        y2={liveY + 39}
        className={cx(styles, 'bp-svg-prose-line')}
      />

      {/* Recto Continuation Rhythm */}
      <rect
        x={rectoLiveX + 4}
        y={liveY + 5}
        width={Math.max(12, rectoLiveW * 0.48)}
        height={5}
        className={cx(styles, 'bp-svg-heading-bar')}
      />
      <line
        x1={rectoLiveX + 4}
        y1={liveY + 17}
        x2={rectoLiveX + rectoLiveW - 5}
        y2={liveY + 17}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={rectoLiveX + 4}
        y1={liveY + 24}
        x2={rectoLiveX + rectoLiveW - 8}
        y2={liveY + 24}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={rectoLiveX + 13}
        y1={liveY + 32}
        x2={rectoLiveX + rectoLiveW - 5}
        y2={liveY + 32}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={rectoLiveX + 4}
        y1={liveY + 39}
        x2={rectoLiveX + rectoLiveW - 11}
        y2={liveY + 39}
        className={cx(styles, 'bp-svg-prose-line')}
      />

      {/* Mirrored Outer-Edge Tabular Folios */}
      <text
        x={versoLiveX + 2}
        y={padY + drawH - bleedPxY - 5}
        textAnchor="start"
        className={cx(styles, 'bp-svg-label-strong')}
      >
        2
      </text>
      <text
        x={rectoLiveX + rectoLiveW - 2}
        y={padY + drawH - bleedPxY - 5}
        textAnchor="end"
        className={cx(styles, 'bp-svg-label-strong')}
      >
        3
      </text>
      <text
        x={foldX}
        y={padY + drawH - bleedPxY - 5}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-mono')}
      >
        GUTTER
      </text>
    </svg>
  );
};

export const BookPublishingAdminPanel: React.FC = () => {
  const { client } = useBookPublishingContext();
  const { subscribePluginSettings } = useKinloomPlugins();
  const idPrefix = useId();

  const [status, setStatus] = useState<UiBookStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [endpointDisabled, setEndpointDisabled] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState<string>('');
  const [subtitle, setSubtitle] = useState<string>('');
  const [dedication, setDedication] = useState<string>('');
  const [trimPreset, setTrimPreset] = useState<UiBookTrimPresetId>('us-letter-landscape');
  const [binding, setBinding] = useState<UiBookBindingStyle>('hardcover-casewrap-glossy');
  const [paperStock, setPaperStock] = useState<UiBookPaperStock>('80lb-coated-white-color');
  const [branchId, setBranchId] = useState<string>('');
  const [edition, setEdition] = useState<UiBookEdition>('public');
  const [confirmPrivateLiving, setConfirmPrivateLiving] = useState<boolean>(false);
  const [acknowledgeReviewFlags, setAcknowledgeReviewFlags] = useState<boolean>(false);
  const [diagramMode, setDiagramMode] = useState<PrepressDiagramMode>('spread');

  const [compiled, setCompiled] = useState<UiBookCompileResponse | null>(null);
  const [compiling, setCompiling] = useState<boolean>(false);

  const [recipientName, setRecipientName] = useState<string>('');
  const [street1, setStreet1] = useState<string>('');
  const [city, setCity] = useState<string>('');
  const [stateCode, setStateCode] = useState<string>('');
  const [postalCode, setPostalCode] = useState<string>('');
  const [countryCode, setCountryCode] = useState<string>('US');
  const [phoneNumber, setPhoneNumber] = useState<string>('');
  const [quantity, setQuantity] = useState<number>(1);
  const [shippingLevel, setShippingLevel] = useState<UiBookShippingLevel>('ground');
  const [confirmProductionOrder, setConfirmProductionOrder] = useState<boolean>(false);

  const [estimate, setEstimate] = useState<UiBookEstimateResponse | null>(null);
  const [estimating, setEstimating] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [jobs, setJobs] = useState<readonly UiBookPrintJob[]>([]);
  const [refreshingJobId, setRefreshingJobId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'idle' });

  const loadStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const result = await client.getStatus(signal ? { signal } : {});
        if (signal?.aborted) {
          return;
        }
        if (result === null) {
          setEndpointDisabled(true);
          setStatus(null);
        } else {
          setEndpointDisabled(false);
          setStatus(result);
          if (result.cached_render) {
            const cachedSpec = result.cached_render.spec;
            setTitle(cachedSpec.title);
            setSubtitle(cachedSpec.subtitle);
            setDedication(cachedSpec.dedication);
            setTrimPreset(cachedSpec.trimPreset);
            setBinding(cachedSpec.binding);
            setPaperStock(cachedSpec.paperStock);
            setBranchId(cachedSpec.branchId);
            setEdition(cachedSpec.edition);
            setConfirmPrivateLiving(cachedSpec.edition === 'private' && cachedSpec.includeLiving);
            setCompiled({
              cached: true,
              content_hash: result.cached_render.content_hash,
              compiled_at: result.cached_render.compiled_at,
              spec: result.cached_render.spec,
              renderer: result.cached_render.renderer,
              report: result.cached_render.report,
              artifacts: result.cached_render.artifacts,
            });
          } else {
            setTrimPreset(result.defaults.trim_preset);
            setBinding(result.defaults.binding);
            setPaperStock(result.defaults.paper_stock);
          }
          setShippingLevel(result.defaults.shipping_level);
          setJobs(result.jobs);
        }
      } catch (err) {
        if (signal?.aborted) {
          return;
        }
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [client]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadStatus]);

  useEffect(() => {
    return subscribePluginSettings(BOOK_PUBLISHING_SERVER_PLUGIN_ID, (evt) => {
      if (evt.source === 'plugin-settings-section') {
        void loadStatus();
      }
    });
  }, [subscribePluginSettings, loadStatus]);

  const isProductionMode = status?.publisher_provider === 'lulu' && status?.environment === 'production';

  const currentFormSpec = {
    title,
    subtitle,
    dedication,
    trimPreset,
    binding,
    paperStock,
    edition,
    includeLiving: edition === 'private' ? confirmPrivateLiving : false,
    branchId,
  };
  const archiveContentChanged = status?.content_changed === true;
  const specMatchesCompiled = compiled?.spec
    ? doesBookSpecMatchForm(compiled.spec, currentFormSpec)
    : compiled
      ? compiled.report.edition === edition
      : false;
  const isCachedRenderUpToDate = Boolean(compiled && !archiveContentChanged && specMatchesCompiled);

  const livePrepress = useMemo(
    () =>
      computeLivePrepressMetrics({
        trimPreset,
        binding,
        paperStock,
        edition,
        includeLiving: edition === 'private' ? confirmPrivateLiving : false,
        branchId,
        status,
        exactCompiledPages: specMatchesCompiled ? compiled?.report.counts.finalPageCount : null,
        exactCompiledSpineIn: specMatchesCompiled ? compiled?.report.coverDimensions.spineWidthIn : null,
      }),
    [
      trimPreset,
      binding,
      paperStock,
      edition,
      confirmPrivateLiving,
      branchId,
      status,
      specMatchesCompiled,
      compiled,
    ]
  );

  const effectivePages = livePrepress.estimatedPages;

  const handleCompile = async (): Promise<void> => {
    if (compiling) {
      return;
    }
    if (edition === 'private' && !confirmPrivateLiving) {
      setFeedback({
        kind: 'error',
        message: 'Confirm the Private Family Edition living-relatives notice before compiling.',
      });
      return;
    }
    setFeedback({ kind: 'idle' });
    setCompiling(true);
    try {
      const result = await client.compileBook({
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(subtitle.trim() ? { subtitle: subtitle.trim() } : {}),
        ...(dedication.trim() ? { dedication: dedication.trim() } : {}),
        trimPreset,
        binding,
        paperStock,
        edition,
        includeLiving: edition === 'private' ? confirmPrivateLiving : false,
        acknowledgeReviewFlags,
        ...(branchId ? { branchId } : {}),
      });
      setCompiled(result);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              content_changed: false,
              ...(result.content_hash ? { current_content_hash: result.content_hash } : {}),
              cached_render: result.content_hash
                ? {
                    content_hash: result.content_hash,
                    compiled_at: result.compiled_at ?? '',
                    renderer: result.renderer,
                    up_to_date: true,
                    spec: result.spec ?? {
                      ...currentFormSpec,
                      allowLivingPortraits: false,
                      rootPersonId: '',
                      proofMarks: false,
                    },
                    report: result.report,
                    artifacts: result.artifacts,
                  }
                : (prev.cached_render ?? null),
            }
          : prev
      );
      setFeedback({
        kind: 'success',
        message: result.cached
          ? `Loaded cached ${result.report.counts.finalPageCount}-page ${result.report.edition} hardcover book PDFs (content unchanged).`
          : `Compiled ${result.report.counts.finalPageCount}-page ${result.report.edition} hardcover book PDFs.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setCompiling(false);
    }
  };

  const buildShippingAddress = () => ({
    name: recipientName.trim(),
    street1: street1.trim(),
    city: city.trim(),
    ...(stateCode.trim() ? { stateCode: stateCode.trim() } : {}),
    countryCode: countryCode.trim().toUpperCase(),
    postalCode: postalCode.trim(),
    phoneNumber: phoneNumber.trim(),
  });

  const handleEstimate = async (): Promise<void> => {
    if (estimating) {
      return;
    }
    const address = buildShippingAddress();
    const validationErr = validateUiShippingAddress(address);
    if (validationErr) {
      setFeedback({ kind: 'error', message: validationErr });
      return;
    }
    setFeedback({ kind: 'idle' });
    setEstimating(true);
    try {
      const result = await client.estimateCost({
        trimPreset,
        binding,
        paperStock,
        interiorPageCount: effectivePages,
        quantity,
        shippingLevel,
        shippingAddress: address,
      });
      setEstimate(result);
      setFeedback({
        kind: 'success',
        message: `Estimated total: ${formatBookCurrencyCents(result.quote.totalCostCents, result.quote.currency)} (${result.quote.providerSku}).`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setEstimating(false);
    }
  };

  const handleSubmitJob = async (): Promise<void> => {
    if (submitting) {
      return;
    }
    if (edition === 'private' && !confirmPrivateLiving) {
      setFeedback({
        kind: 'error',
        message: 'Confirm the Private Family Edition notice before submitting.',
      });
      return;
    }
    if (isProductionMode && !confirmProductionOrder) {
      setFeedback({
        kind: 'error',
        message: 'Confirm the paid production print order checkbox before submitting.',
      });
      return;
    }
    const address = buildShippingAddress();
    const validationErr = validateUiShippingAddress(address);
    if (validationErr) {
      setFeedback({ kind: 'error', message: validationErr });
      return;
    }
    setFeedback({ kind: 'idle' });
    setSubmitting(true);
    try {
      const result = await client.submitPrintJob({
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(subtitle.trim() ? { subtitle: subtitle.trim() } : {}),
        ...(dedication.trim() ? { dedication: dedication.trim() } : {}),
        trimPreset,
        binding,
        paperStock,
        edition,
        includeLiving: edition === 'private' ? confirmPrivateLiving : false,
        acknowledgeReviewFlags,
        ...(branchId ? { branchId } : {}),
        quantity,
        shippingLevel,
        shippingAddress: address,
        confirmProduction: isProductionMode ? confirmProductionOrder : false,
      });
      setJobs((prev) => [result.job, ...prev.filter((j) => j.jobId !== result.job.jobId)]);
      setFeedback({
        kind: 'success',
        message: `Submitted print job ${result.job.jobId} (${formatBookJobStatusLabel(result.job.status)}).`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefreshJob = async (jobId: string): Promise<void> => {
    setRefreshingJobId(jobId);
    try {
      const updated = await client.getJobStatus(jobId);
      setJobs((prev) => prev.map((j) => (j.jobId === jobId ? updated : j)));
    } catch (err) {
      setFeedback({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setRefreshingJobId(null);
    }
  };

  const headingId = `${idPrefix}-book-pub-heading`;
  const compiledTimeLabel = formatBookTimestampLabel(compiled?.compiled_at);
  const trimShortLabel = UI_PREPRESS_TRIM_SPECS[trimPreset].shortLabel;

  return (
    <section
      className={cx(layoutStyles, 'place-map-box')}
      aria-labelledby={headingId}
      data-testid="admin-book-publishing-panel"
    >
      <div className={cx(styles, 'bp-header')}>
        <div>
          <h2 id={headingId} className={cx(wikiPanelStyles, 'wiki-section-title')}>
            Archival Hardcover Book Publishing
          </h2>
          <p className={cx(styles, 'bp-subtitle')}>
            Compile print-ready hardcover interior and wraparound cover PDFs with mandatory living-person
            privacy redaction, estimate Lulu Print API shipping costs, and track print jobs.
          </p>
        </div>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          disabled={loading}
          onClick={() => {
            void loadStatus();
          }}
        >
          {loading ? 'Loading…' : 'Refresh Readiness'}
        </button>
      </div>

      {loadError && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>Could not load book publishing status: {loadError}</p>
        </div>
      )}

      {endpointDisabled && !loadError && (
        <div
          className={cx(wikiPanelStyles, 'wiki-status-banner')}
          role="status"
          data-testid="bp-disabled-banner"
        >
          <p>
            Server book publishing endpoints are not registered on this instance. Register{' '}
            <code>createBookPublishingServerPlugin()</code> in <code>@kinloom/server</code> to enable book
            compilation and print-on-demand fulfillment.
          </p>
        </div>
      )}

      {status && (
        <>
          <div className={cx(styles, 'bp-kpi-grid')}>
            <div className={cx(styles, 'bp-kpi-card')}>
              <span className={cx(styles, 'bp-kpi-label')}>Publisher Adapter</span>
              <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-active-publisher">
                {status.active_publisher}
              </span>
              <span className={cx(styles, 'bp-kpi-meta')} data-testid="bp-pdf-renderer-meta">
                Renderer:{' '}
                {status.pdf_renderer === 'cloudflare-browser-binding'
                  ? 'Native Worker Browser binding (env.BROWSER)'
                  : status.pdf_renderer}
              </span>
            </div>
            <div className={cx(styles, 'bp-kpi-card')}>
              <span className={cx(styles, 'bp-kpi-label')}>Redacted Readiness</span>
              <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-included-people">
                {status.readiness?.included_people ?? 0} people
              </span>
              <span className={cx(styles, 'bp-kpi-meta')}>
                {status.readiness?.excluded_living_people ?? 0} living excluded by default
              </span>
            </div>
            <div className={cx(styles, 'bp-kpi-card')}>
              <span className={cx(styles, 'bp-kpi-label')}>
                {livePrepress.isExactCompiledCount ? 'Compiled Hardcover Length' : 'Est. Hardcover Length'}
              </span>
              <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-estimated-pages">
                {effectivePages}&nbsp;pp.
              </span>
              <span className={cx(styles, 'bp-kpi-meta')} data-testid="bp-live-spine-meta">
                Spine: {livePrepress.spineWidthIn}&nbsp;in. ({livePrepress.spineWidthMm}&nbsp;mm) ·{' '}
                {trimShortLabel}
              </span>
            </div>
          </div>

          {(status.pdf_renderer === 'unconfigured' || status.pdf_renderer === 'deterministic-pdf') && (
            <div
              className={cx(styles, 'bp-warning-box')}
              role="status"
              data-testid="bp-fallback-renderer-notice"
            >
              <strong>
                {status.pdf_renderer === 'unconfigured'
                  ? 'Browser PDF renderer not configured:'
                  : 'Text-only fallback PDF renderer active (deterministic-pdf):'}
              </strong>{' '}
              Bind <code>{'"browser": { "binding": "BROWSER" }'}</code> with{' '}
              <code>{'compatibility_date >= "2026-03-24"'}</code> in <code>wrangler.jsonc</code> (for{' '}
              <code>env.BROWSER</code> Quick Actions), or add your <strong>Cloudflare Account ID</strong> and{' '}
              <strong>Cloudflare Browser Rendering API Token</strong> in{' '}
              <strong>Plugins &amp; Publishing → Archival Book Publishing</strong> to compile print-ready
              hardcover PDFs with web fonts, portraits, and archival plates.
            </div>
          )}

          {status.pdf_renderer === 'cloudflare-browser-binding' && (
            <div
              className={cx(styles, 'bp-info-box')}
              role="status"
              data-testid="bp-native-browser-binding-notice"
            >
              <strong>Native Worker Browser binding active (env.BROWSER):</strong> Print-ready PDFs render
              directly through Cloudflare Browser Run Quick Actions (
              <code>{"env.BROWSER.quickAction('pdf', ...)"}</code>,{' '}
              <code>{'compatibility_date >= "2026-03-24"'}</code>) — no API token configuration required.
            </div>
          )}

          <fieldset className={cx(styles, 'bp-fieldset')}>
            <legend className={cx(styles, 'bp-legend')}>
              1. Edition, Scope &amp; Prepress Specification
            </legend>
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
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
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
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-trim`} className={cx(styles, 'bp-label')}>
                  Trim Size
                </label>
                <select
                  id={`${idPrefix}-trim`}
                  className={cx(styles, 'bp-select')}
                  value={trimPreset}
                  onChange={(e) => setTrimPreset(e.target.value as UiBookTrimPresetId)}
                >
                  {UI_BOOK_TRIM_PRESETS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-binding`} className={cx(styles, 'bp-label')}>
                  Hardcover Binding
                </label>
                <select
                  id={`${idPrefix}-binding`}
                  className={cx(styles, 'bp-select')}
                  value={binding}
                  onChange={(e) => setBinding(e.target.value as UiBookBindingStyle)}
                >
                  {UI_BOOK_BINDINGS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-paper`} className={cx(styles, 'bp-label')}>
                  Paper Stock
                </label>
                <select
                  id={`${idPrefix}-paper`}
                  className={cx(styles, 'bp-select')}
                  value={paperStock}
                  onChange={(e) => setPaperStock(e.target.value as UiBookPaperStock)}
                >
                  {UI_BOOK_PAPER_STOCKS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-branch`} className={cx(styles, 'bp-label')}>
                  Lineage Scope
                </label>
                <select
                  id={`${idPrefix}-branch`}
                  className={cx(styles, 'bp-select')}
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                >
                  <option value="">Entire Archive</option>
                  {status.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-edition`} className={cx(styles, 'bp-label')}>
                  Privacy Edition
                </label>
                <select
                  id={`${idPrefix}-edition`}
                  className={cx(styles, 'bp-select')}
                  value={edition}
                  onChange={(e) => {
                    setEdition(e.target.value as UiBookEdition);
                    setConfirmPrivateLiving(false);
                  }}
                >
                  <option value="public">Public Redacted Edition (Default Safe)</option>
                  <option value="private">Private Family Edition (Includes Living)</option>
                </select>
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
                value={dedication}
                onChange={(e) => setDedication(e.target.value)}
              />
            </div>

            {/* Live Prepress Spread & Hardcover Casewrap Previewer */}
            <div className={cx(styles, 'bp-previewer')} data-testid="bp-spread-previewer">
              <div className={cx(styles, 'bp-preview-head')}>
                <div className={cx(styles, 'bp-preview-title-group')}>
                  <h3 className={cx(styles, 'bp-preview-title')}>
                    Live Prepress Spread &amp; Casewrap Geometry
                  </h3>
                  <p className={cx(styles, 'bp-preview-caption')} data-testid="bp-live-sku">
                    Lulu SKU: {livePrepress.providerSku} ·{' '}
                    {livePrepress.allowSpineText
                      ? 'Spine title active (≥\u00A080\u00A0pp.)'
                      : 'Spine blank (<\u00A080\u00A0pp. POD rule)'}
                  </p>
                </div>
                <div
                  className={cx(styles, 'bp-preview-tabs')}
                  role="tablist"
                  aria-label="Prepress diagram view"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={diagramMode === 'spread'}
                    className={cx(
                      styles,
                      diagramMode === 'spread' ? 'bp-preview-tab bp-preview-tab-active' : 'bp-preview-tab'
                    )}
                    onClick={() => setDiagramMode('spread')}
                    data-testid="bp-preview-tab-spread"
                  >
                    Interior Spread
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={diagramMode === 'cover'}
                    className={cx(
                      styles,
                      diagramMode === 'cover' ? 'bp-preview-tab bp-preview-tab-active' : 'bp-preview-tab'
                    )}
                    onClick={() => setDiagramMode('cover')}
                    data-testid="bp-preview-tab-cover"
                  >
                    Casewrap Cover
                  </button>
                </div>
              </div>

              <div className={cx(styles, 'bp-preview-stage')}>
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

            {edition === 'private' && (
              <div className={cx(styles, 'bp-warning-box')} role="alert">
                <strong>Private Family Edition Warning:</strong> This edition includes living relatives and
                stamps “Private Family Edition. Not for Public Distribution.” on the colophon.
                <label className={cx(styles, 'bp-checkbox-row')}>
                  <input
                    type="checkbox"
                    className={cx(styles, 'bp-checkbox-input')}
                    checked={confirmPrivateLiving}
                    onChange={(e) => setConfirmPrivateLiving(e.target.checked)}
                    data-testid="bp-confirm-private-checkbox"
                  />
                  <span>I confirm this book is strictly for private family distribution.</span>
                </label>
              </div>
            )}

            {(status.readiness?.review_flags_detected ?? 0) > 0 && edition === 'public' && (
              <label className={cx(styles, 'bp-checkbox-row')}>
                <input
                  type="checkbox"
                  className={cx(styles, 'bp-checkbox-input')}
                  checked={acknowledgeReviewFlags}
                  onChange={(e) => setAcknowledgeReviewFlags(e.target.checked)}
                />
                <span>
                  Acknowledge {status.readiness?.review_flags_detected} living-person mention review flag(s)
                  (names are scrubbed in public edition).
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
                <strong>Typesetting {trimShortLabel} hardcover volume…</strong> Redacting living records,
                paginating mirrored verso/recto leaves, and rendering 300 DPI interior &amp; casewrap PDFs.
              </div>
            )}

            {!isCachedRenderUpToDate && (
              <div className={cx(styles, 'bp-actions-row')}>
                <button
                  type="button"
                  className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                  disabled={compiling}
                  onClick={() => {
                    void handleCompile();
                  }}
                  data-testid="bp-compile-btn"
                >
                  {compiling ? 'Compiling PDFs…' : compiled ? 'Regenerate Book PDFs' : 'Generate Book PDFs'}
                </button>
              </div>
            )}

            {compiled && (
              <div className={cx(styles, 'bp-artifact-box')} data-testid="bp-compiled-preview">
                <div className={cx(styles, 'bp-artifact-header')}>
                  <strong>
                    {compiled.report.title} — {compiled.report.counts.finalPageCount} pages (
                    {compiled.report.coverDimensions.totalWidthIn} ×{' '}
                    {compiled.report.coverDimensions.totalHeightIn} in cover, spine{' '}
                    {compiled.report.coverDimensions.spineWidthIn} in)
                  </strong>
                  <span
                    className={cx(
                      styles,
                      isCachedRenderUpToDate
                        ? 'bp-cache-pill bp-cache-pill-fresh'
                        : 'bp-cache-pill bp-cache-pill-stale'
                    )}
                    data-testid="bp-cache-status-pill"
                  >
                    {isCachedRenderUpToDate
                      ? 'Up to Date'
                      : archiveContentChanged
                        ? 'Archive Changed'
                        : 'Settings Changed'}
                    {compiled.content_hash ? ` · ${compiled.content_hash.slice(0, 8)}` : ''}
                  </span>
                </div>
                <p className={cx(styles, 'bp-job-meta')}>
                  SKU: {compiled.report.coverDimensions.providerSku} · Living excluded:{' '}
                  {compiled.report.counts.excludedLivingPeople} · Spine text:{' '}
                  {compiled.report.coverDimensions.allowSpineText
                    ? 'Enabled'
                    : 'Omitted (<\u00A080\u00A0pp.)'}
                  {compiled.compiled_at && compiledTimeLabel ? (
                    <>
                      {' '}
                      · Compiled{' '}
                      <time
                        dateTime={compiled.compiled_at}
                        title={compiled.compiled_at}
                        data-testid="bp-compiled-time"
                      >
                        {compiledTimeLabel}
                      </time>
                    </>
                  ) : null}
                </p>
                <div className={cx(styles, 'bp-artifact-links')}>
                  <a
                    href={compiled.artifacts.interior_pdf_url}
                    target="_blank"
                    rel="noreferrer"
                    className={cx(styles, 'bp-download-link')}
                    data-testid="bp-download-interior"
                  >
                    Download Interior PDF ({formatBookByteSize(compiled.artifacts.interior_bytes)})
                  </a>
                  <a
                    href={compiled.artifacts.cover_pdf_url}
                    target="_blank"
                    rel="noreferrer"
                    className={cx(styles, 'bp-download-link bp-download-link-secondary')}
                    data-testid="bp-download-cover"
                  >
                    Download Cover PDF ({formatBookByteSize(compiled.artifacts.cover_bytes)})
                  </a>
                </div>
                {isCachedRenderUpToDate ? (
                  <p className={cx(styles, 'bp-cache-note')} data-testid="bp-cache-up-to-date-note">
                    Saved PDFs match the current archive content. Regeneration unlocks automatically if
                    archive content or book settings change.
                  </p>
                ) : (
                  <p className={cx(styles, 'bp-cache-note')} data-testid="bp-cache-stale-note">
                    {archiveContentChanged
                      ? 'Archive content changed since this render — regenerate PDFs to include the latest records.'
                      : 'Book specification changed — regenerate PDFs to update pagination and cover spine.'}
                  </p>
                )}
              </div>
            )}
          </fieldset>

          <fieldset className={cx(styles, 'bp-fieldset')}>
            <legend className={cx(styles, 'bp-legend')}>
              2. Print-on-Demand Quote &amp; Order Submission
            </legend>
            <div className={cx(styles, 'bp-grid')}>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-name`} className={cx(styles, 'bp-label')}>
                  Recipient Name
                </label>
                <input
                  id={`${idPrefix}-ship-name`}
                  type="text"
                  autoComplete="name"
                  className={cx(styles, 'bp-input')}
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-street`} className={cx(styles, 'bp-label')}>
                  Street Address
                </label>
                <input
                  id={`${idPrefix}-ship-street`}
                  type="text"
                  autoComplete="street-address"
                  className={cx(styles, 'bp-input')}
                  value={street1}
                  onChange={(e) => setStreet1(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-city`} className={cx(styles, 'bp-label')}>
                  City
                </label>
                <input
                  id={`${idPrefix}-ship-city`}
                  type="text"
                  autoComplete="address-level2"
                  className={cx(styles, 'bp-input')}
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-state`} className={cx(styles, 'bp-label')}>
                  State / Region
                </label>
                <input
                  id={`${idPrefix}-ship-state`}
                  type="text"
                  spellCheck={false}
                  autoComplete="address-level1"
                  className={cx(styles, 'bp-input')}
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-postal`} className={cx(styles, 'bp-label')}>
                  Postal Code
                </label>
                <input
                  id={`${idPrefix}-ship-postal`}
                  type="text"
                  spellCheck={false}
                  autoComplete="postal-code"
                  className={cx(styles, 'bp-input')}
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-country`} className={cx(styles, 'bp-label')}>
                  Country (ISO-2)
                </label>
                <input
                  id={`${idPrefix}-ship-country`}
                  type="text"
                  maxLength={2}
                  spellCheck={false}
                  autoCapitalize="characters"
                  autoComplete="country"
                  className={cx(styles, 'bp-input')}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-phone`} className={cx(styles, 'bp-label')}>
                  Phone Number
                </label>
                <input
                  id={`${idPrefix}-ship-phone`}
                  type="tel"
                  spellCheck={false}
                  autoComplete="tel"
                  className={cx(styles, 'bp-input')}
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-qty`} className={cx(styles, 'bp-label')}>
                  Quantity
                </label>
                <input
                  id={`${idPrefix}-qty`}
                  type="number"
                  min={1}
                  max={250}
                  inputMode="numeric"
                  className={cx(styles, 'bp-input')}
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
                />
              </div>
              <div className={cx(styles, 'bp-field')}>
                <label htmlFor={`${idPrefix}-ship-level`} className={cx(styles, 'bp-label')}>
                  Shipping Speed
                </label>
                <select
                  id={`${idPrefix}-ship-level`}
                  className={cx(styles, 'bp-select')}
                  value={shippingLevel}
                  onChange={(e) => setShippingLevel(e.target.value as UiBookShippingLevel)}
                >
                  {UI_BOOK_SHIPPING_LEVELS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {estimate && (
              <div className={cx(styles, 'bp-quote-grid')} data-testid="bp-quote-summary">
                <div className={cx(styles, 'bp-kpi-card')}>
                  <span className={cx(styles, 'bp-kpi-label')}>Manufacturing</span>
                  <span className={cx(styles, 'bp-kpi-value')}>
                    {formatBookCurrencyCents(estimate.quote.manufacturingCostCents, estimate.quote.currency)}
                  </span>
                </div>
                <div className={cx(styles, 'bp-kpi-card')}>
                  <span className={cx(styles, 'bp-kpi-label')}>Shipping</span>
                  <span className={cx(styles, 'bp-kpi-value')}>
                    {formatBookCurrencyCents(estimate.quote.shippingCostCents, estimate.quote.currency)}
                  </span>
                </div>
                <div className={cx(styles, 'bp-kpi-card')}>
                  <span className={cx(styles, 'bp-kpi-label')}>Tax &amp; Fees</span>
                  <span className={cx(styles, 'bp-kpi-value')}>
                    {formatBookCurrencyCents(
                      estimate.quote.taxCents + estimate.quote.fulfillmentFeeCents,
                      estimate.quote.currency
                    )}
                  </span>
                </div>
                <div className={cx(styles, 'bp-kpi-card')}>
                  <span className={cx(styles, 'bp-kpi-label')}>Estimated Total</span>
                  <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-quote-total">
                    {formatBookCurrencyCents(estimate.quote.totalCostCents, estimate.quote.currency)}
                  </span>
                </div>
              </div>
            )}

            {isProductionMode && (
              <div className={cx(styles, 'bp-warning-box')} role="alert">
                <strong>Production Mode Active:</strong> Submitting places a real paid hardcover print order
                with Lulu Print API
                {estimate
                  ? ` (${formatBookCurrencyCents(estimate.quote.totalCostCents, estimate.quote.currency)} to ${recipientName || 'recipient'})`
                  : ''}
                .
                <label className={cx(styles, 'bp-checkbox-row')}>
                  <input
                    type="checkbox"
                    className={cx(styles, 'bp-checkbox-input')}
                    checked={confirmProductionOrder}
                    onChange={(e) => setConfirmProductionOrder(e.target.checked)}
                    data-testid="bp-confirm-production-checkbox"
                  />
                  <span>I confirm this paid production print order and shipping address.</span>
                </label>
              </div>
            )}

            <div className={cx(styles, 'bp-actions-row')}>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
                disabled={estimating}
                onClick={() => {
                  void handleEstimate();
                }}
                data-testid="bp-estimate-btn"
              >
                {estimating ? 'Estimating…' : 'Estimate Print & Shipping Cost'}
              </button>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                disabled={submitting}
                onClick={() => {
                  void handleSubmitJob();
                }}
                data-testid="bp-submit-job-btn"
              >
                {submitting
                  ? 'Submitting…'
                  : isProductionMode
                    ? 'Submit Paid Print Order'
                    : 'Submit Sandbox Test Order'}
              </button>
            </div>
          </fieldset>

          {feedback.kind !== 'idle' && (
            <p
              role={feedback.kind === 'error' ? 'alert' : 'status'}
              aria-live="polite"
              className={cx(
                styles,
                feedback.kind === 'success' ? 'bp-feedback is-success' : 'bp-feedback is-error'
              )}
              data-testid="bp-feedback"
            >
              {feedback.message}
            </p>
          )}

          {jobs.length > 0 && (
            <fieldset className={cx(styles, 'bp-fieldset')}>
              <legend className={cx(styles, 'bp-legend')}>3. Print Job Status Tracker</legend>
              <div className={cx(styles, 'bp-job-list')} data-testid="bp-jobs-list">
                {jobs.map((job) => {
                  const jobUpdatedLabel = formatBookTimestampLabel(job.updatedAt);
                  return (
                    <div
                      key={job.jobId}
                      className={cx(styles, 'bp-job-row')}
                      data-testid={`bp-job-${job.jobId}`}
                    >
                      <div className={cx(styles, 'bp-job-info')}>
                        <strong>{job.title}</strong>{' '}
                        <span className={cx(styles, 'bp-status-pill')}>
                          {formatBookJobStatusLabel(job.status)}
                        </span>
                        <div className={cx(styles, 'bp-job-meta')}>
                          ID: {job.jobId} · Qty: {job.quantity} · {job.sandbox ? 'Sandbox' : 'Production'}
                          {job.updatedAt && jobUpdatedLabel ? (
                            <>
                              {' '}
                              · Updated{' '}
                              <time
                                dateTime={job.updatedAt}
                                title={job.updatedAt}
                                data-testid={`bp-job-time-${job.jobId}`}
                              >
                                {jobUpdatedLabel}
                              </time>
                            </>
                          ) : null}
                          {job.trackingUrls.length > 0 ? (
                            <>
                              {' '}
                              · Tracking:{' '}
                              {job.trackingUrls.map((url, idx) => (
                                <span key={url}>
                                  {idx > 0 ? ', ' : ''}
                                  <a
                                    href={url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={cx(styles, 'bp-tracking-link')}
                                  >
                                    {job.trackingUrls.length > 1 ? `Shipment ${idx + 1}` : 'Carrier Link'}
                                  </a>
                                </span>
                              ))}
                            </>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                        disabled={refreshingJobId === job.jobId}
                        onClick={() => {
                          void handleRefreshJob(job.jobId);
                        }}
                      >
                        {refreshingJobId === job.jobId ? 'Checking…' : 'Refresh Status'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          )}
        </>
      )}
    </section>
  );
};

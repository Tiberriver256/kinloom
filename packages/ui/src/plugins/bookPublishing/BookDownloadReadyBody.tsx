import type React from 'react';
import { useMemo } from 'react';
import { Select } from '../../components/Select.js';
import { StatusAnnouncer } from '../../components/StatusAnnouncer.js';
import { useRovingTabIndex } from '../../hooks/keyboardNav.js';
import type {
  UI_BOOK_DOWNLOAD_FORMATS,
  UiBookCompileProgress,
  UiBookCompileResponse,
  UiBookDownloadFormat,
  UiBookMemberStatusResponse,
  UiBookVolumePlan,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import { BookCompileErrorAlert, BookSingleCompileSection } from './BookDownloadArtifactsSection.js';
import type { BookPdfReaderSelection } from './BookPdfReaderModal.js';
import styles from './BookPublishing.module.css';
import { BookVolumeRosterSection } from './BookVolumeRosterSection.js';
import {
  formatEditionBadgeLabel,
  resolveAvailableFormats,
  type VolumeArtifactLookup,
} from './bookDownloadHelpers.js';
import { useBookCompileStatusAnnouncement } from './useBookDownloadController.js';

export const BookKpiGrid: React.FC<{
  readonly readiness: NonNullable<UiBookMemberStatusResponse['readiness']>;
  readonly selectedFormat: UiBookDownloadFormat;
  readonly selectedBranchId: string;
  readonly activeVolumePlan: UiBookVolumePlan | null;
  readonly activePageCount: number | null;
  readonly isExactCompiledCount: boolean;
}> = ({
  readiness,
  selectedFormat,
  selectedBranchId,
  activeVolumePlan,
  activePageCount,
  isExactCompiledCount,
}) => {
  const includedPeople = activeVolumePlan ? activeVolumePlan.total_people_count : readiness.included_people;
  const estimatedPages =
    activePageCount ?? activeVolumePlan?.total_estimated_pages ?? readiness.estimated_pages;
  const lengthMetric =
    selectedFormat === 'epub'
      ? isExactCompiledCount && activePageCount !== null
        ? { label: 'Chapters', value: String(activePageCount) }
        : { label: 'Format Layout', value: 'Reflowable e-book' }
      : {
          label: isExactCompiledCount ? 'Compiled Pages' : 'Estimated Pages',
          value: String(estimatedPages),
        };

  return (
    <div className={cx(styles, 'bp-kpi-grid')}>
      <div className={cx(styles, 'bp-kpi-card')}>
        <span className={cx(styles, 'bp-kpi-label')}>People Included</span>
        <strong className={cx(styles, 'bp-kpi-value')}>{includedPeople}</strong>
      </div>
      <div className={cx(styles, 'bp-kpi-card')}>
        <span className={cx(styles, 'bp-kpi-label')}>{lengthMetric.label}</span>
        <strong className={cx(styles, 'bp-kpi-value')}>{lengthMetric.value}</strong>
      </div>
      <div className={cx(styles, 'bp-kpi-card')}>
        <span className={cx(styles, 'bp-kpi-label')}>Privacy Protection</span>
        <strong className={cx(styles, 'bp-kpi-value')}>
          {readiness.excluded_living_people} living redacted
          {selectedBranchId !== '' ? ' (archive-wide)' : ''}
        </strong>
      </div>
    </div>
  );
};

export const BookFormatSelector: React.FC<{
  readonly status: UiBookMemberStatusResponse;
  readonly formatGroupId: string;
  readonly availableFormats: readonly (typeof UI_BOOK_DOWNLOAD_FORMATS)[number][];
  readonly selectedFormat: UiBookDownloadFormat;
  readonly selectedBranchId: string;
  readonly compiling: boolean;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
}> = ({
  status,
  formatGroupId,
  availableFormats,
  selectedFormat,
  selectedBranchId,
  compiling,
  onSelectFormat,
}) => {
  const formatIds = useMemo(() => availableFormats.map((fmt) => fmt.id), [availableFormats]);
  const { getTabIndex, setItemRef, onKeyDown } = useRovingTabIndex({
    items: formatIds,
    activeId: selectedFormat,
    onSelect: onSelectFormat,
    orientation: 'both',
    disabled: compiling,
  });

  return (
    <div className={cx(styles, 'bp-field')}>
      <span id={formatGroupId} className={cx(styles, 'bp-label')}>
        Edition Format
      </span>
      <div
        role="radiogroup"
        aria-labelledby={formatGroupId}
        className={cx(styles, 'bp-format-group')}
        data-testid="member-book-format-group"
        onKeyDown={onKeyDown}
      >
        {availableFormats.map((fmt) => {
          const isSelected = fmt.id === selectedFormat;
          const badge = formatEditionBadgeLabel(status, fmt.id, selectedBranchId);
          return (
            <button
              key={fmt.id}
              ref={setItemRef(fmt.id)}
              type="button"
              role="radio"
              tabIndex={getTabIndex(fmt.id)}
              aria-checked={isSelected}
              disabled={compiling}
              data-testid={`member-book-format-${fmt.id}`}
              className={cx(
                styles,
                isSelected ? 'bp-format-option bp-format-option-active' : 'bp-format-option'
              )}
              onClick={() => {
                onSelectFormat(fmt.id);
              }}
            >
              <span className={cx(styles, 'bp-format-header')}>
                <span className={cx(styles, 'bp-format-title')}>{fmt.label}</span>
                <span className={cx(styles, 'bp-format-badge')}>{badge}</span>
              </span>
              <span className={cx(styles, 'bp-format-desc')}>{fmt.description}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const BookDownloadReadyBody: React.FC<{
  readonly status: UiBookMemberStatusResponse;
  readonly formatGroupId: string;
  readonly branchSelectId: string;
  readonly selectedFormat: UiBookDownloadFormat;
  readonly selectedBranchId: string;
  readonly activeVolumePlan: UiBookVolumePlan | null;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly activeVolumeNumber: number | null;
  readonly compileProgress: UiBookCompileProgress | null;
  readonly elapsedSeconds: number;
  readonly compileError: string | null;
  readonly failedVolumeTitle: string | null;
  readonly activeArtifacts: UiBookCompileResponse['artifacts'] | null;
  readonly activePageCount: number | null;
  readonly isExactCompiledCount: boolean;
  readonly isArtifactsUpToDate: boolean;
  readonly getVolumeArtifacts: VolumeArtifactLookup;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
  readonly onSelectBranch: (branchId: string) => void;
  readonly onCompile: () => void;
  readonly onCompileVolume: (volNumber: number) => void;
  readonly onCompileAllVolumes: () => void;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({
  status,
  formatGroupId,
  branchSelectId,
  selectedFormat,
  selectedBranchId,
  activeVolumePlan,
  canCompile,
  compiling,
  activeVolumeNumber,
  compileProgress,
  elapsedSeconds,
  compileError,
  failedVolumeTitle,
  activeArtifacts,
  activePageCount,
  isExactCompiledCount,
  isArtifactsUpToDate,
  getVolumeArtifacts,
  onSelectFormat,
  onSelectBranch,
  onCompile,
  onCompileVolume,
  onCompileAllVolumes,
  onReadPdf,
}) => {
  const availableFormats = resolveAvailableFormats(status, canCompile);
  const isMultiVolume = Boolean(activeVolumePlan?.is_multi_volume && activeVolumePlan.volumes.length > 1);
  const epubAvailable = availableFormats.some((fmt) => fmt.id === 'epub');
  const hasReadyVolumes = Boolean(
    isMultiVolume && activeVolumePlan?.volumes.some((v) => Boolean(getVolumeArtifacts(v.volume_number)))
  );
  const isVolumeSetUpToDate = status.content_changed !== true;
  const compileStatusAnnouncement = useBookCompileStatusAnnouncement({
    compiling,
    stage: compileProgress?.stage ?? null,
    stageMessage: compileProgress?.message ?? null,
    compileError,
    selectedFormat,
  });

  return (
    <>
      <StatusAnnouncer message={compileStatusAnnouncement} />
      {status.readiness && (
        <BookKpiGrid
          readiness={status.readiness}
          selectedFormat={selectedFormat}
          selectedBranchId={selectedBranchId}
          activeVolumePlan={activeVolumePlan}
          activePageCount={activePageCount}
          isExactCompiledCount={isExactCompiledCount}
        />
      )}

      {availableFormats.length > 1 && (
        <BookFormatSelector
          status={status}
          formatGroupId={formatGroupId}
          availableFormats={availableFormats}
          selectedFormat={selectedFormat}
          selectedBranchId={selectedBranchId}
          compiling={compiling}
          onSelectFormat={onSelectFormat}
        />
      )}

      {canCompile && status.branches.length > 0 && (
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={branchSelectId} className={cx(styles, 'bp-label')}>
            Family Branch
          </label>
          <Select
            id={branchSelectId}
            disabled={compiling}
            value={selectedBranchId}
            onChange={(e) => {
              onSelectBranch(e.target.value);
            }}
          >
            <option value="">All Branches (Complete Archive)</option>
            {status.branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.label}
              </option>
            ))}
          </Select>
        </div>
      )}

      {isMultiVolume && activeVolumePlan ? (
        <BookVolumeRosterSection
          format={selectedFormat}
          volumePlan={activeVolumePlan}
          canCompile={canCompile}
          compiling={compiling}
          isUpToDate={isVolumeSetUpToDate}
          activeVolumeNumber={activeVolumeNumber}
          compileProgress={compileProgress}
          elapsedSeconds={elapsedSeconds}
          getVolumeArtifacts={getVolumeArtifacts}
          onCompileVolume={onCompileVolume}
          onCompileAllVolumes={onCompileAllVolumes}
          onReadPdf={onReadPdf}
        />
      ) : (
        <BookSingleCompileSection
          selectedFormat={selectedFormat}
          canCompile={canCompile}
          compiling={compiling}
          isArtifactsUpToDate={isArtifactsUpToDate}
          compileProgress={compileProgress}
          elapsedSeconds={elapsedSeconds}
          activeArtifacts={activeArtifacts}
          activePageCount={activePageCount}
          onCompile={onCompile}
          onReadPdf={onReadPdf}
        />
      )}

      {compileError && (
        <BookCompileErrorAlert
          selectedFormat={selectedFormat}
          compileError={compileError}
          failedVolumeTitle={failedVolumeTitle}
          hasReadyVolumes={hasReadyVolumes}
          epubAvailable={epubAvailable}
          onSelectFormat={onSelectFormat}
        />
      )}
    </>
  );
};

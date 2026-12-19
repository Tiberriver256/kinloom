import { EPISTEMIC_TIER_CATALOG, EPISTEMIC_TIER_ORDER, type EpistemicTier } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { cx } from '../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import styles from './EvidenceLegend.module.css';

const GPS_LEGEND_DESCRIPTIONS: Readonly<Record<EpistemicTier, string>> = {
  cited:
    'Supported by an original, authored, or derivative source (such as a census, vital register, or county history) providing direct or indirect evidence.',
  inferred:
    'Recorded from family memoir or oral tradition (secondary or indeterminate information), or inferred from neighboring dated records without an original source citation.',
  open_question:
    'Sources disagree on a date, place, or fact, or placement rests on a broad estimate (more than 6 years). We preserve conflicting claims side by side.',
};

export interface EvidenceLegendProps {
  readonly defaultOpen?: boolean;
  readonly showRegistryLink?: boolean;
  readonly className?: string;
}

export interface EvidenceLegendTriggerProps {
  readonly open: boolean;
  readonly panelId: string;
  readonly onToggle: () => void;
  readonly inline?: boolean;
  readonly className?: string;
  readonly triggerRef?: React.RefObject<HTMLButtonElement | null> | undefined;
}

export interface EvidenceLegendPanelProps {
  readonly panelId: string;
  readonly showRegistryLink?: boolean;
  readonly className?: string;
  readonly asDialog?: boolean;
  readonly onClose?: (() => void) | undefined;
  readonly closeButtonRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly dialogRef?: React.RefObject<HTMLDialogElement | null> | undefined;
}

const OPEN_QUESTION_NODES: ReadonlyArray<{ readonly id: string; readonly cx: string; readonly cy: string }> =
  [
    { id: 'left', cx: '4.5', cy: '3.5' },
    { id: 'right', cx: '11.5', cy: '3.5' },
    { id: 'bottom', cx: '8', cy: '12.5' },
  ];

const GPS_TAXONOMY_ROWS: ReadonlyArray<{ readonly term: string; readonly definition: string }> = [
  { term: 'Sources', definition: 'Original · Derivative · Authored' },
  { term: 'Information', definition: 'Primary (firsthand) · Secondary (hearsay) · Indeterminate' },
  { term: 'Evidence', definition: 'Direct · Indirect · Negative' },
  { term: 'Conclusions', definition: 'Proved · Probable · Possible · Not Proved · Disproved' },
];

const EpistemicSwatchGlyph: React.FC<{ readonly tier: EpistemicTier }> = ({ tier }) => {
  let glyphBody: React.ReactNode;
  if (tier === 'cited') {
    glyphBody = (
      <>
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M5.2 8.2L7.1 10.1L11.1 5.9"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    );
  } else if (tier === 'inferred') {
    glyphBody = (
      <>
        <path
          d="M3 13L5.6 12.2L12.6 5.2C13.1 4.7 13.1 3.9 12.6 3.4L12.5 3.3C12 2.8 11.2 2.8 10.7 3.3L3.7 10.3L3 13Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path d="M9.6 4.4L11.5 6.3" stroke="currentColor" strokeWidth="1.4" />
      </>
    );
  } else {
    glyphBody = (
      <>
        {OPEN_QUESTION_NODES.map((node) => (
          <circle key={node.id} cx={node.cx} cy={node.cy} r="1.75" stroke="currentColor" strokeWidth="1.4" />
        ))}
        <path
          d="M4.5 5.3V7C4.5 8.1 5.4 9 6.5 9H9.5C10.6 9 11.5 8.1 11.5 7V5.3M8 9V10.7"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </>
    );
  }

  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cx(styles, 'evidence-legend-glyph')}
    >
      {glyphBody}
    </svg>
  );
};

export const EvidenceLegendTrigger: React.FC<EvidenceLegendTriggerProps> = ({
  open,
  panelId,
  onToggle,
  inline = false,
  className,
  triggerRef,
}) => (
  <button
    ref={triggerRef}
    type="button"
    className={cx(
      styles,
      `evidence-legend-toggle${inline ? ' evidence-legend-toggle-inline' : ''} print-hide${className ? ` ${className}` : ''}`
    )}
    aria-expanded={open}
    aria-controls={panelId}
    onClick={onToggle}
  >
    <span className={cx(styles, 'evidence-legend-chevron')} aria-hidden="true">
      {open ? '▾' : '▸'}
    </span>
    <span className={cx(styles, 'evidence-legend-toggle-label')}>
      {KINLOOM_VOCABULARY.epistemic.legendTitle}
    </span>
  </button>
);

export const EvidenceLegendPanel: React.FC<EvidenceLegendPanelProps> = ({
  panelId,
  showRegistryLink = false,
  className,
  asDialog = false,
  onClose,
  closeButtonRef,
  dialogRef,
}) => {
  const titleId = `${panelId}-title`;
  const panelClassName = cx(styles, `evidence-legend-panel print-hide${className ? ` ${className}` : ''}`);
  const body = (
    <>
      {asDialog && (
        <div className={cx(styles, 'evidence-legend-sheet-header')}>
          <h2 id={titleId} className={cx(styles, 'evidence-legend-sheet-title')}>
            {KINLOOM_VOCABULARY.epistemic.legendTitle}
          </h2>
          {onClose && (
            <button
              ref={closeButtonRef}
              type="button"
              className={cx(styles, 'evidence-legend-sheet-close')}
              onClick={onClose}
            >
              Close
            </button>
          )}
        </div>
      )}
      <ul className={cx(styles, 'evidence-legend-grid')}>
        {EPISTEMIC_TIER_ORDER.map((tier) => {
          const descriptor = EPISTEMIC_TIER_CATALOG[tier];
          return (
            <li key={tier} className={cx(styles, `evidence-legend-item tier-${tier}`)}>
              <div className={cx(styles, 'evidence-legend-item-head')}>
                <EpistemicSwatchGlyph tier={tier} />
                <strong className={cx(styles, 'evidence-legend-label')}>{descriptor.label}</strong>
              </div>
              <p className={cx(styles, 'evidence-legend-desc')}>{GPS_LEGEND_DESCRIPTIONS[tier]}</p>
            </li>
          );
        })}
      </ul>
      <dl className={cx(styles, 'evidence-gps-taxonomy')}>
        {GPS_TAXONOMY_ROWS.map((row) => (
          <div key={row.term} className={cx(styles, 'evidence-gps-row')}>
            <dt>{row.term}</dt>
            <dd>{row.definition}</dd>
          </div>
        ))}
      </dl>
      {showRegistryLink && (
        <div className={cx(styles, 'evidence-legend-footer')}>
          <Link to="/evidence" className={cx(styles, 'evidence-legend-link')}>
            {KINLOOM_VOCABULARY.epistemic.inspectRegistryCta}
          </Link>
        </div>
      )}
    </>
  );

  if (asDialog) {
    return (
      <dialog
        ref={dialogRef}
        open
        id={panelId}
        aria-modal="true"
        aria-labelledby={titleId}
        className={panelClassName}
      >
        {body}
      </dialog>
    );
  }

  return (
    <section id={panelId} aria-label={KINLOOM_VOCABULARY.epistemic.legendTitle} className={panelClassName}>
      {body}
    </section>
  );
};

/**
 * Compact toggleable "How we weigh evidence" legend explaining Kinloom's 3-tier reader vocabulary
 * and the Genealogical Proof Standard (GPS) three-layer evidentiary taxonomy.
 */
export const EvidenceLegend: React.FC<EvidenceLegendProps> = ({
  defaultOpen = false,
  showRegistryLink = false,
  className,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();

  return (
    <div className={cx(styles, `evidence-legend print-hide${className ? ` ${className}` : ''}`)}>
      <EvidenceLegendTrigger
        open={open}
        panelId={panelId}
        onToggle={() => {
          setOpen((prev) => !prev);
        }}
      />
      {open && <EvidenceLegendPanel panelId={panelId} showRegistryLink={showRegistryLink} />}
    </div>
  );
};

import React from 'react';
import { joinClasses } from '../lib/cx.js';

type AccessibleTableNameProps =
  | {
      /** Accessible table name rendered as `<caption className="visually-hidden">` by default. */
      readonly caption: string;
      readonly ariaLabelledBy?: string | undefined;
    }
  | {
      readonly caption?: string | undefined;
      /** ID of an existing heading element naming both the scroll region and `<table>`. */
      readonly ariaLabelledBy: string;
    };

export type AccessibleTableProps = AccessibleTableNameProps & {
  /** Render the `<caption>` visibly instead of visually hidden. Defaults to `false`. */
  readonly captionVisible?: boolean | undefined;
  /** Optional override for the scroll region's `aria-label`. */
  readonly regionAriaLabel?: string | undefined;
  /** CSS class name(s) applied to the keyboard-focusable scroll region wrapper. */
  readonly wrapperClassName?: string | undefined;
  /** CSS class name(s) applied to the `<table>` element. */
  readonly tableClassName?: string | undefined;
  /** Optional CSS class name(s) applied to `<caption>`. */
  readonly captionClassName?: string | undefined;
  /**
   * Opt-in responsive stacked mode: adds explicit ARIA table roles (`table`, `rowgroup`, `row`,
   * `columnheader`, `rowheader`, `cell`) so `display: block` / `display: flex` on narrow viewports
   * does not strip table semantics in WebKit or Chromium.
   */
  readonly stacked?: boolean | undefined;
  readonly children: React.ReactNode;
};

interface TableElementProps {
  readonly role?: string | undefined;
  readonly scope?: string | undefined;
  readonly children?: React.ReactNode;
}

function annotateStackedTableChildren(nodes: React.ReactNode): React.ReactNode {
  return React.Children.map(nodes, (child) => {
    if (!React.isValidElement<TableElementProps>(child)) {
      return child;
    }

    if (child.type === React.Fragment) {
      return React.cloneElement(child, undefined, annotateStackedTableChildren(child.props.children));
    }

    if (typeof child.type !== 'string') {
      return child;
    }

    if (child.type === 'thead' || child.type === 'tbody' || child.type === 'tfoot') {
      return React.cloneElement(
        child,
        { role: child.props.role ?? 'rowgroup' },
        annotateStackedTableChildren(child.props.children)
      );
    }

    if (child.type === 'tr') {
      return React.cloneElement(
        child,
        { role: child.props.role ?? 'row' },
        annotateStackedTableChildren(child.props.children)
      );
    }

    if (child.type === 'th') {
      const inferredRole =
        child.props.scope === 'row' || child.props.scope === 'rowgroup' ? 'rowheader' : 'columnheader';
      return React.cloneElement(child, { role: child.props.role ?? inferredRole });
    }

    if (child.type === 'td') {
      return React.cloneElement(child, { role: child.props.role ?? 'cell' });
    }

    return child;
  });
}

/**
 * Shared accessible data table primitive pairing a keyboard-focusable scroll region
 * (`role="region"`, `tabIndex={0}`) with a programmatically named `<table>`
 * (via `<caption className="visually-hidden">` or `aria-labelledby`).
 */
export const AccessibleTable: React.FC<AccessibleTableProps> = ({
  caption,
  ariaLabelledBy,
  captionVisible = false,
  regionAriaLabel,
  wrapperClassName,
  tableClassName,
  captionClassName,
  stacked = false,
  children,
}) => {
  const trimmedCaption = caption?.trim();
  const regionLabel = regionAriaLabel ?? (!ariaLabelledBy && trimmedCaption ? trimmedCaption : undefined);
  const regionLabelledBy = regionAriaLabel ? undefined : ariaLabelledBy;
  const resolvedCaptionClass = captionVisible
    ? captionClassName
    : joinClasses('visually-hidden', captionClassName);

  return (
    <div
      // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
      tabIndex={0}
      role="region"
      aria-label={regionLabel}
      aria-labelledby={regionLabelledBy}
      className={wrapperClassName}
    >
      <table className={tableClassName} aria-labelledby={ariaLabelledBy} role={stacked ? 'table' : undefined}>
        {trimmedCaption ? (
          <caption className={resolvedCaptionClass || undefined}>{trimmedCaption}</caption>
        ) : null}
        {stacked ? annotateStackedTableChildren(children) : children}
      </table>
    </div>
  );
};

import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { useWebMcpState } from './WebMcpContext.js';
import styles from './webMcp.module.css';

/**
 * Quiet footer indicator rendered ONLY when WebMCP is enabled and supported by the browser.
 * Standard visitors on browsers without `document.modelContext` receive `null` (zero DOM nodes).
 */
export const WebMcpStatusPill: React.FC = () => {
  const state = useWebMcpState();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (wrapRef.current && event.target instanceof Node && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [open]);

  if (!state?.supported) {
    return null;
  }

  const label = state.paused
    ? 'Agent Tools Paused'
    : state.lastInvokedTool
      ? `Agent read: ${state.lastInvokedTool}`
      : `Agent Tools Ready (${state.activeTools.length})`;

  const handleClose = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <span ref={wrapRef} className={styles['pillWrap']}>
      <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {label}
      </span>
      <button
        ref={triggerRef}
        type="button"
        className={styles['pillButton']}
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className={state.paused ? `${styles['dot']} ${styles['dotPaused']}` : styles['dot']}
          aria-hidden="true"
        />
        <span>{label}</span>
      </button>
      {open && (
        <div
          id={popoverId}
          className={styles['popover']}
          role="region"
          aria-label="Browser AI assistant tools"
        >
          <p className={styles['popoverTitle']}>Browser AI Tools (Read-Only)</p>
          <p className={styles['popoverNote']}>
            Only deceased historical records are shared with browser assistants. Living people are never
            exposed.
          </p>
          {state.activeTools.length > 0 && (
            <ul className={styles['toolList']}>
              {state.activeTools.map((toolName) => (
                <li key={toolName}>{toolName}</li>
              ))}
            </ul>
          )}
          <div className={styles['actionRow']}>
            <button
              type="button"
              className={styles['actionButton']}
              onClick={() => state.setPaused(!state.paused)}
            >
              {state.paused ? 'Resume Agent Tools' : 'Pause Agent Tools for This Tab'}
            </button>
            <button type="button" className={styles['actionButton']} onClick={handleClose}>
              Close
            </button>
          </div>
        </div>
      )}
    </span>
  );
};

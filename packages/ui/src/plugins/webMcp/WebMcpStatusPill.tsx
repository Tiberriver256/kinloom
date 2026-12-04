import type React from 'react';
import { useState } from 'react';
import { useWebMcpState } from './WebMcpContext.js';
import styles from './webMcp.module.css';

/**
 * Quiet footer indicator rendered ONLY when WebMCP is enabled and supported by the browser.
 * Standard visitors on browsers without `document.modelContext` receive `null` (zero DOM nodes).
 */
export const WebMcpStatusPill: React.FC = () => {
  const state = useWebMcpState();
  const [open, setOpen] = useState(false);

  if (!state || !state.supported) {
    return null;
  }

  const label = state.paused
    ? 'Agent Tools Paused'
    : state.lastInvokedTool
      ? `Agent read: ${state.lastInvokedTool}`
      : `Agent Tools Ready (${state.activeTools.length})`;

  return (
    <span className={styles['pillWrap']}>
      <button
        type="button"
        className={styles['pillButton']}
        aria-expanded={open}
        aria-live="polite"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className={state.paused ? `${styles['dot']} ${styles['dotPaused']}` : styles['dot']}
          aria-hidden="true"
        />
        <span>{label}</span>
      </button>
      {open && (
        <div className={styles['popover']} role="region" aria-label="Browser AI assistant tools">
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
            <button type="button" className={styles['actionButton']} onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </span>
  );
};

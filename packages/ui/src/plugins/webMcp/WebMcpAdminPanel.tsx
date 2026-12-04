import type React from 'react';
import { Link } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useWebMcpState } from './WebMcpContext.js';
import styles from './webMcp.module.css';

/**
 * Compact Admin Settings card inside Admin → Plugins & Publishing (gated on canManageSite).
 */
export const WebMcpAdminPanel: React.FC = () => {
  const state = useWebMcpState();
  const { capabilities } = useArchiveData();

  if (!state) {
    return null;
  }

  return (
    <section className={styles['adminCard']} aria-label="Browser AI Assistant Tools">
      <div className={styles['adminHeader']}>
        <h3 className={styles['adminTitle']}>In-Browser AI Tools (WebMCP)</h3>
        <span className={styles['statusBadge']}>
          {!state.supported
            ? 'Browser Not Supported'
            : state.paused
              ? 'Paused in This Tab'
              : `Active (${state.activeTools.length} tools)`}
        </span>
      </div>
      <p className={styles['adminDesc']}>
        Allows AI assistants built into supported browsers to search deceased historical records and navigate
        this tab alongside you. Living people are strictly excluded, and visitors on other browsers see no
        extra controls.
      </p>
      <div className={styles['actionRow']}>
        {state.supported && (
          <button
            type="button"
            className={styles['actionButton']}
            onClick={() => state.setPaused(!state.paused)}
          >
            {state.paused ? 'Resume in This Tab' : 'Pause in This Tab'}
          </button>
        )}
        {capabilities.hasMcp && (
          <Link to="/ai-assistants" className={styles['actionButton']}>
            Preview Visitor Setup Guide
          </Link>
        )}
      </div>
      {state.activeTools.length > 0 && (
        <p className={styles['adminMeta']} style={{ marginTop: '0.65rem' }}>
          Registered tools: {state.activeTools.join(', ')}
        </p>
      )}
    </section>
  );
};

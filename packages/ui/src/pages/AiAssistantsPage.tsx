import type { ArchiveMcpAuthMode } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchivalBanner, ArchivalPageShell } from '../components/ArchivalLayout.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../hooks/useDocumentTitle.js';
import {
  type AiClientGuide,
  type AiClientGuideId,
  getAiClientGuides,
  resolveAiAssistantEndpointUrl,
} from '../lib/aiOnboardingModel.js';
import { cx } from '../lib/cx.js';
import layoutStyles from '../styles/Layout.module.css';
import styles from './AiAssistantsPage.module.css';

type CopyTarget = 'url' | 'message' | 'cli';

const COPY_SUCCESS_MESSAGES: Readonly<Record<CopyTarget, string>> = {
  url: 'Archive connection address copied to clipboard.',
  message: 'Setup message copied to clipboard.',
  cli: 'JSON configuration copied to clipboard.',
};

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

interface AiClientGuidePanelProps {
  readonly guide: AiClientGuide;
  readonly archiveTitle: string;
  readonly endpointUrl: string;
  readonly authMode: ArchiveMcpAuthMode;
  readonly copiedTarget: CopyTarget | null;
  readonly onCopy: (target: CopyTarget, text: string) => void;
}

const AiClientGuidePanel: React.FC<AiClientGuidePanelProps> = ({
  guide,
  archiveTitle,
  endpointUrl,
  authMode,
  copiedTarget,
  onCopy,
}) => {
  const chatMessage = guide.chatPastePrompt?.(archiveTitle, endpointUrl, authMode) ?? null;
  const cliSnippet = guide.cliSnippet?.(archiveTitle, endpointUrl, authMode) ?? null;

  return (
    <section
      id={`ai-client-panel-${guide.id}`}
      className={styles['guideCard']}
      role="tabpanel"
      aria-labelledby={`ai-client-tab-${guide.id}`}
    >
      <div className={styles['guideHeader']}>
        <h2 className={styles['guideName']}>{guide.name}</h2>
        <span className={styles['guideBadge']}>{guide.shortBadge}</span>
      </div>
      <p className={styles['guideSummary']}>{guide.summary}</p>
      <ol className={styles['stepList']}>
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>

      {chatMessage && (
        <div>
          <pre
            className={styles['snippetBox']}
            role="region"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region must be keyboard-focusable (WCAG 2.1.1)
            tabIndex={0}
            aria-label={`${guide.name} setup message`}
          >
            {chatMessage}
          </pre>
          <button
            type="button"
            className={styles['secondaryButton']}
            onClick={() => onCopy('message', chatMessage)}
          >
            {copiedTarget === 'message' ? 'Copied Setup Message' : 'Copy Setup Message'}
          </button>
        </div>
      )}

      {cliSnippet && (
        <div>
          <pre
            className={styles['snippetBox']}
            role="region"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region must be keyboard-focusable (WCAG 2.1.1)
            tabIndex={0}
            aria-label={`${guide.name} JSON configuration`}
          >
            {cliSnippet}
          </pre>
          <button
            type="button"
            className={styles['secondaryButton']}
            onClick={() => onCopy('cli', cliSnippet)}
          >
            {copiedTarget === 'cli' ? 'Copied JSON Config' : 'Copy JSON Config'}
          </button>
        </div>
      )}

      {guide.note && <p className={styles['note']}>{guide.note}</p>}
    </section>
  );
};

interface AiAssistantsDisabledBoxProps {
  readonly isSignedInAdmin: boolean;
}

const AiAssistantsDisabledBox: React.FC<AiAssistantsDisabledBoxProps> = ({ isSignedInAdmin }) => (
  <section className={styles['disabledBox']}>
    <p className={styles['disabledText']}>
      AI assistant connections are not currently enabled for this archive.
      {isSignedInAdmin ? (
        <>
          {' '}
          Turn this on under <Link to="/admin?tab=plugins">Admin → Plugins &amp; Publishing</Link>.
        </>
      ) : (
        ' Site administrators can enable this in archive settings.'
      )}
    </p>
  </section>
);

interface AiAssistantsAuthModeNoteProps {
  readonly authMode: ArchiveMcpAuthMode;
  readonly isSignedInAdmin: boolean;
}

const AiAssistantsAuthModeNote: React.FC<AiAssistantsAuthModeNoteProps> = ({ authMode, isSignedInAdmin }) => {
  if (authMode === 'bearer') {
    return (
      <p className={styles['note']}>
        <strong>Access token required:</strong> This archive uses a read-only <code>klm_</code> token (
        <code>read_backup</code> scope).{' '}
        {isSignedInAdmin ? (
          <>
            Mint one in <Link to="/admin">Admin → Agent &amp; Backup Tokens</Link>.
          </>
        ) : (
          'Ask your archive administrator for a read-only token.'
        )}
      </p>
    );
  }
  if (authMode === 'oauth') {
    return (
      <p className={styles['note']}>
        <strong>Archive sign-in required:</strong> Your AI assistant will prompt you to sign in with your
        normal Kinloom archive account — no manual access token is needed.
      </p>
    );
  }
  return (
    <p className={styles['note']}>
      <strong>Open public archive:</strong> No sign-in or access token is required. Anyone can connect
      read-only to ask about deceased historical records.
    </p>
  );
};

export const AiAssistantsPage: React.FC = () => {
  const { siteConfig, capabilities, session } = useArchiveData();
  const isSignedInAdmin = Boolean(
    capabilities.canManageSite &&
      session?.authenticated &&
      session.principal_kind === 'user' &&
      session.role === 'admin'
  );
  const [selectedClient, setSelectedClient] = useState<AiClientGuideId>('claude');
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<CopyTarget | null>(null);
  const [copyStatusMessage, setCopyStatusMessage] = useState('');
  const privacyPanelId = useId();
  const copyTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const tabRefs = useRef<Partial<Record<AiClientGuideId, HTMLButtonElement | null>>>({});

  const archiveTitle = siteConfig.site.title || 'Family Archive';
  const originFallback = typeof window !== 'undefined' ? window.location.origin : '';
  const endpointUrl = resolveAiAssistantEndpointUrl(capabilities.mcpEndpointUrl, originFallback);
  const authMode: ArchiveMcpAuthMode = capabilities.mcpAuthMode ?? 'bearer';
  const guides = getAiClientGuides(authMode);
  const activeGuide = guides.find((g) => g.id === selectedClient) ?? guides[0];

  useDocumentTitle('Use with an AI Assistant', { siteTitle: siteConfig.site.title });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  const selectClientTab = (clientId: AiClientGuideId) => {
    clearCopyTimer();
    setCopiedTarget(null);
    setSelectedClient(clientId);
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (guides.length === 0) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % guides.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + guides.length) % guides.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = guides.length - 1;
    }
    if (nextIndex === null) return;
    const nextGuide = guides[nextIndex];
    if (!nextGuide) return;
    event.preventDefault();
    selectClientTab(nextGuide.id);
    tabRefs.current[nextGuide.id]?.focus();
  };

  const handleCopy = (target: CopyTarget, text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!isMountedRef.current) return;
      if (!ok) {
        setCopyStatusMessage('Could not copy to clipboard. Please select and copy manually.');
        return;
      }
      clearCopyTimer();
      setCopiedTarget(target);
      setCopyStatusMessage(COPY_SUCCESS_MESSAGES[target]);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!isMountedRef.current) return;
        setCopiedTarget((curr) => (curr === target ? null : curr));
      }, 2000);
    });
  };

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <ArchivalPageShell density="compact" className={styles['page']}>
        <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
          {copyStatusMessage}
        </span>
        <ArchivalBanner density="compact" className={styles['banner']}>
          <div>
            <h1 className={styles['title']}>Use This Archive with an AI Assistant</h1>
            <p className={styles['lead']}>
              Connect this archive to supported AI assistants to ask historical questions in plain English.
            </p>
            <div className={styles['privacyDisclosure']}>
              <button
                type="button"
                className={styles['privacyToggle']}
                aria-expanded={privacyOpen}
                aria-controls={privacyPanelId}
                onClick={() => setPrivacyOpen((open) => !open)}
              >
                <span>Privacy guarantee</span>
                <svg
                  className={
                    privacyOpen
                      ? `${styles['privacyChevron']} ${styles['privacyChevronOpen']}`
                      : styles['privacyChevron']
                  }
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path d="M19 9l-7 7-7-7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <div id={privacyPanelId} className={styles['privacyPanel']} role="note" hidden={!privacyOpen}>
                Only deceased historical records are shared. Living family members stay private, and your AI
                assistant can only read — it cannot edit or delete anything in the archive.
              </div>
            </div>
          </div>
        </ArchivalBanner>

        {!capabilities.hasMcp ? (
          <AiAssistantsDisabledBox isSignedInAdmin={isSignedInAdmin} />
        ) : (
          <>
            <section className={styles['addressBox']} aria-label="Archive connection address">
              <span className={styles['addressLabel']}>Archive Connection Address</span>
              <div className={styles['addressRow']}>
                <code
                  className={styles['addressCode']}
                  role="region"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region must be keyboard-focusable (WCAG 2.1.1)
                  tabIndex={0}
                  aria-label="Archive connection address URL"
                >
                  {endpointUrl}
                </code>
                <button
                  type="button"
                  className={styles['primaryButton']}
                  onClick={() => handleCopy('url', endpointUrl)}
                >
                  {copiedTarget === 'url' ? 'Copied' : 'Copy Address'}
                </button>
              </div>
              <AiAssistantsAuthModeNote authMode={authMode} isSignedInAdmin={isSignedInAdmin} />
            </section>

            <div className={styles['tabList']} role="tablist" aria-label="Choose your AI assistant">
              {guides.map((guide, index) => {
                const isSelected = guide.id === selectedClient;
                return (
                  <button
                    key={guide.id}
                    ref={(node) => {
                      tabRefs.current[guide.id] = node;
                    }}
                    id={`ai-client-tab-${guide.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    aria-controls={`ai-client-panel-${guide.id}`}
                    tabIndex={isSelected ? 0 : -1}
                    className={isSelected ? `${styles['tab']} ${styles['tabActive']}` : styles['tab']}
                    onClick={() => selectClientTab(guide.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                  >
                    {guide.name}
                  </button>
                );
              })}
            </div>

            {activeGuide && (
              <AiClientGuidePanel
                guide={activeGuide}
                archiveTitle={archiveTitle}
                endpointUrl={endpointUrl}
                authMode={authMode}
                copiedTarget={copiedTarget}
                onCopy={handleCopy}
              />
            )}
          </>
        )}
      </ArchivalPageShell>
      <KinloomFooter />
    </div>
  );
};

import type { ArchiveMcpAuthMode } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import {
  type AiClientGuide,
  type AiClientGuideId,
  getAiClientGuides,
  resolveAiAssistantEndpointUrl,
} from '../lib/aiOnboardingModel.js';
import styles from './AiAssistantsPage.module.css';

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
  readonly copiedTarget: 'url' | 'message' | 'cli' | null;
  readonly onCopy: (target: 'url' | 'message' | 'cli', text: string) => void;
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
    <section className={styles['guideCard']} role="tabpanel" aria-label={guide.name}>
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
          <pre className={styles['snippetBox']}>{chatMessage}</pre>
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
          <pre className={styles['snippetBox']}>{cliSnippet}</pre>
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

export const AiAssistantsPage: React.FC = () => {
  const { siteConfig, capabilities } = useArchiveData();
  const [selectedClient, setSelectedClient] = useState<AiClientGuideId>('claude');
  const [copiedTarget, setCopiedTarget] = useState<'url' | 'message' | 'cli' | null>(null);

  const archiveTitle = siteConfig.site.title || 'Family Archive';
  const originFallback = typeof window !== 'undefined' ? window.location.origin : '';
  const endpointUrl = resolveAiAssistantEndpointUrl(capabilities.mcpEndpointUrl, originFallback);
  const authMode: ArchiveMcpAuthMode = capabilities.mcpAuthMode ?? 'bearer';
  const guides = getAiClientGuides(authMode);
  const activeGuide = guides.find((g) => g.id === selectedClient) ?? guides[0];

  const handleCopy = (target: 'url' | 'message' | 'cli', text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedTarget(target);
      window.setTimeout(() => {
        setCopiedTarget((curr) => (curr === target ? null : curr));
      }, 2000);
    });
  };

  return (
    <main className={styles['page']}>
      <Link to="/" className={styles['backLink']}>
        ← Back to {archiveTitle}
      </Link>
      <h1 className={styles['title']}>Use This Archive with an AI Assistant</h1>
      <p className={styles['lead']}>
        You can connect {archiveTitle} to Claude, ChatGPT, Grok, Meta Muse, or Gemini CLI to ask questions
        about ancestors, historical places, and primary sources in plain English.
      </p>

      <div className={styles['privacyCallout']} role="note">
        <strong>Privacy guarantee:</strong> Only deceased historical records are shared. Living family members
        stay private, and your AI assistant can only read — it cannot edit or delete anything in the archive.
      </div>

      {!capabilities.hasMcp ? (
        <section className={styles['disabledBox']}>
          <p style={{ margin: 0 }}>
            AI assistant connections are not currently enabled for this archive. Site administrators can turn
            this on under <strong>Admin → Plugins &amp; Publishing</strong>.
          </p>
        </section>
      ) : (
        <>
          <section className={styles['addressBox']} aria-label="Archive connection address">
            <span className={styles['addressLabel']}>Archive Connection Address</span>
            <div className={styles['addressRow']}>
              <code className={styles['addressCode']}>{endpointUrl}</code>
              <button
                type="button"
                className={styles['primaryButton']}
                onClick={() => handleCopy('url', endpointUrl)}
              >
                {copiedTarget === 'url' ? 'Copied' : 'Copy Address'}
              </button>
            </div>
            {authMode === 'bearer' && (
              <p className={styles['note']}>
                <strong>Access token required:</strong> This archive uses a read-only <code>klm_</code> token
                (<code>read_backup</code> scope).{' '}
                {capabilities.canManageSite ? (
                  <>
                    Mint one in <Link to="/admin">Admin → Agent &amp; Backup Tokens</Link>.
                  </>
                ) : (
                  'Ask your archive administrator for a read-only token.'
                )}
              </p>
            )}
          </section>

          <div className={styles['tabList']} role="tablist" aria-label="Choose your AI assistant">
            {guides.map((guide) => {
              const isSelected = guide.id === selectedClient;
              return (
                <button
                  key={guide.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={isSelected ? `${styles['tab']} ${styles['tabActive']}` : styles['tab']}
                  onClick={() => setSelectedClient(guide.id)}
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
    </main>
  );
};

import type { DiscussionLinkedSource, ResearchQueueItem, SourceRecord } from '@kinloom/core';
import { formatPublicCitation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { cx } from '../../lib/cx.js';
import {
  buildDiscussionEntityHref,
  formatDiscussionStatusLabel,
  formatDiscussionTimestamp,
  type ResearchQueueCounts,
  resolveDiscussionPermissions,
} from '../../lib/discussionModel.js';
import styles from './ResearchQueuePage.module.css';

type QueueFilterTab = 'all' | 'open' | 'in_progress' | 'answered';

const QUEUE_TABS: readonly { readonly id: QueueFilterTab; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'answered', label: 'Answered' },
];

const EMPTY_COUNTS: ResearchQueueCounts = {
  all: 0,
  open: 0,
  in_progress: 0,
  answered: 0,
};

function getTabCount(counts: ResearchQueueCounts, tab: QueueFilterTab): number {
  switch (tab) {
    case 'all':
      return counts.all;
    case 'open':
      return counts.open;
    case 'in_progress':
      return counts.in_progress;
    case 'answered':
      return counts.answered;
    default: {
      const _exhaustive: never = tab;
      return _exhaustive;
    }
  }
}

const RESEARCH_SUMMARY_MAX_LENGTH = 4000;
const RESEARCH_SUMMARY_COUNTER_THRESHOLD = 3600;

function formatCompletionEmailNotice(reason: string): string {
  switch (reason) {
    case 'delivery_failed':
      return 'Marked Answered, but the notification email failed to send. Tell the requester directly or check email settings.';
    case 'email_sender_unconfigured':
      return 'Marked Answered. No email was sent because archive email delivery is not configured.';
    case 'user_opted_out':
      return 'Marked Answered. No email was sent because the requester opted out of research emails.';
    case 'requester_disabled_notifications':
    case 'disabled_by_request':
      return 'Marked Answered. No email was sent because the requester turned off notifications on this request.';
    case 'requester_not_found':
      return 'Marked Answered. No email was sent because the requester account no longer exists.';
    case 'already_sent':
    case 'already_sending':
      return 'Marked Answered. A completion email was already sent.';
    default:
      return 'Marked Answered. No notification email was sent.';
  }
}

interface CompleteComposerProps {
  readonly item: ResearchQueueItem;
  readonly availableSources: readonly SourceRecord[];
  readonly busy: boolean;
  readonly onSubmit: (params: {
    readonly resolutionSummary: string;
    readonly linkedSources: readonly DiscussionLinkedSource[];
    readonly sendEmail: boolean;
  }) => Promise<void>;
  readonly onCancel: () => void;
}

const CompleteRequestComposer: React.FC<CompleteComposerProps> = ({
  item,
  availableSources,
  busy,
  onSubmit,
  onCancel,
}) => {
  const [resolutionSummary, setResolutionSummary] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [selectedSources, setSelectedSources] = useState<readonly DiscussionLinkedSource[]>([]);
  const [error, setError] = useState<string | null>(null);

  const selectedIds = useMemo(() => new Set(selectedSources.map((s) => s.id)), [selectedSources]);

  const matchingSources = useMemo(() => {
    const query = sourceFilter.trim().toLowerCase();
    return availableSources
      .filter((src) => {
        if (selectedIds.has(src.id)) {
          return false;
        }
        if (!query) {
          return true;
        }
        const label = formatPublicCitation(src.citation).toLowerCase();
        return label.includes(query) || src.id.toLowerCase().includes(query);
      })
      .slice(0, 6);
  }, [availableSources, selectedIds, sourceFilter]);

  const handleAddSource = (src: SourceRecord): void => {
    const title = formatPublicCitation(src.citation).slice(0, 220) || src.id;
    setSelectedSources((prev) => [...prev, { id: src.id, title, kind: 'source' }]);
    setSourceFilter('');
  };

  const handleRemoveSource = (sourceId: string): void => {
    setSelectedSources((prev) => prev.filter((src) => src.id !== sourceId));
  };

  const handleFormSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = resolutionSummary.trim();
    if (!trimmed || busy) {
      return;
    }
    setError(null);
    try {
      await onSubmit({
        resolutionSummary: trimmed,
        linkedSources: selectedSources,
        sendEmail: item.notify_on_complete,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete research request.');
    }
  };

  return (
    <form
      className={cx(styles, 'research-composer')}
      onSubmit={(event) => {
        void handleFormSubmit(event);
      }}
    >
      <label className={cx(styles, 'research-field-label')}>
        <span>Findings &amp; resolution summary</span>
        <textarea
          className={cx(styles, 'research-textarea')}
          maxLength={RESEARCH_SUMMARY_MAX_LENGTH}
          placeholder="Summarize what records showed and how this question was answered…"
          value={resolutionSummary}
          onChange={(event) => {
            setResolutionSummary(event.target.value);
          }}
        />
        {resolutionSummary.length >= RESEARCH_SUMMARY_COUNTER_THRESHOLD && (
          <span role="status" aria-live="polite">
            {RESEARCH_SUMMARY_MAX_LENGTH - resolutionSummary.length} characters remaining
          </span>
        )}
      </label>

      <div className={cx(styles, 'research-source-picker')}>
        <label className={cx(styles, 'research-field-label')}>
          <span>Linked Sources</span>
          <input
            type="search"
            className={cx(styles, 'research-input')}
            placeholder="Search archive sources to attach…"
            value={sourceFilter}
            onChange={(event) => {
              setSourceFilter(event.target.value);
            }}
          />
        </label>

        {selectedSources.length > 0 && (
          <div role="group" className={cx(styles, 'research-chips')} aria-label="Selected linked sources">
            {selectedSources.map((src) => (
              <span key={src.id} className={cx(styles, 'research-source-chip')}>
                <span>{src.title}</span>
                <button
                  type="button"
                  className={cx(styles, 'research-source-chip-remove')}
                  aria-label={`Remove ${src.title}`}
                  onClick={() => {
                    handleRemoveSource(src.id);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {matchingSources.length > 0 && (
          <ul className={cx(styles, 'research-source-options')} aria-label="Matching archive sources">
            {matchingSources.map((src) => {
              const title = formatPublicCitation(src.citation);
              return (
                <li key={src.id}>
                  <button
                    type="button"
                    className={cx(styles, 'research-source-option-btn')}
                    onClick={() => {
                      handleAddSource(src);
                    }}
                  >
                    + {title}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {error && (
        <p className={cx(styles, 'research-error-banner')} role="alert">
          {error}
        </p>
      )}

      <p className={cx(styles, 'research-lead')}>
        {item.notify_on_complete
          ? item.is_living_linked
            ? 'Marks this request Answered (cannot be reopened). Emails the requester a generic privacy-safe alert without your summary text (unless they opted out).'
            : 'Marks this request Answered (cannot be reopened). Emails your summary and linked sources to the requester (unless they opted out).'
          : 'Marks this request Answered (cannot be reopened). No email will be sent because the requester turned off notifications.'}
      </p>

      <div className={cx(styles, 'research-actions-row')}>
        <button
          type="submit"
          className={cx(styles, 'research-btn-primary')}
          disabled={!resolutionSummary.trim() || busy}
        >
          {busy ? 'Saving…' : item.notify_on_complete ? 'Complete & Send Email' : 'Mark Answered'}
        </button>
        <button
          type="button"
          className={cx(styles, 'research-btn-secondary')}
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
};

const ResearchQueueAccessGuard: React.FC<{ readonly isAvailable: boolean }> = ({ isAvailable }) => (
  <div>
    <ExplorerTopBar />
    <main id="main-content" className={cx(styles, 'research-page')}>
      <div className={cx(styles, 'research-restricted-box')}>
        <h1 className={cx(styles, 'research-title')}>Research Queue</h1>
        <p className={cx(styles, 'research-lead')}>
          {!isAvailable
            ? 'The Research Queue is available when connected to a live Kinloom archive.'
            : 'Sign in with an Editor or Admin account to review and answer family research requests.'}
        </p>
        <div>
          <Link to="/" className={cx(styles, 'research-btn-secondary')}>
            Return to People
          </Link>
        </div>
      </div>
    </main>
    <KinloomFooter />
  </div>
);

function getResearchStatusBadgeClass(status: ResearchQueueItem['status']): string {
  if (status === 'answered') {
    return 'research-badge research-badge-answered';
  }
  if (status === 'in_progress') {
    return 'research-badge research-badge-progress';
  }
  return 'research-badge research-badge-open';
}

const ResearchQueueResolutionBlock: React.FC<{ readonly item: ResearchQueueItem }> = ({ item }) => {
  if (item.status !== 'answered' || !item.resolution_summary) {
    return null;
  }
  return (
    <div className={cx(styles, 'research-resolution-summary')}>
      <strong>Resolution</strong>
      <p className={cx(styles, 'research-question')}>{item.resolution_summary}</p>
      {item.linked_sources.length > 0 && (
        <div className={cx(styles, 'research-chips')}>
          {item.linked_sources.map((src) => (
            <span key={src.id} className={cx(styles, 'research-source-chip')}>
              {src.title}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

const ResearchQueueCardActions: React.FC<{
  readonly item: ResearchQueueItem;
  readonly isBusy: boolean;
  readonly isCompleting: boolean;
  readonly onClaim: (threadId: string) => void;
  readonly onOpenComplete: (threadId: string) => void;
}> = ({ item, isBusy, isCompleting, onClaim, onOpenComplete }) => {
  if ((item.status !== 'open' && item.status !== 'in_progress') || isCompleting) {
    return null;
  }
  return (
    <div className={cx(styles, 'research-actions-row')}>
      {item.status === 'open' && (
        <button
          type="button"
          className={cx(styles, 'research-btn-secondary')}
          title="Marks this request In Progress under your name (cannot be unclaimed; any editor can still answer it)."
          disabled={isBusy}
          onClick={() => {
            onClaim(item.thread_id);
          }}
        >
          {isBusy ? 'Claiming…' : 'Claim Request'}
        </button>
      )}
      <button
        type="button"
        className={cx(styles, 'research-btn-primary')}
        disabled={isBusy}
        onClick={() => {
          onOpenComplete(item.thread_id);
        }}
      >
        {item.notify_on_complete ? 'Answer & Notify' : 'Answer Request'}
      </button>
    </div>
  );
};

const ResearchQueueCard: React.FC<{
  readonly item: ResearchQueueItem;
  readonly availableSources: readonly SourceRecord[];
  readonly isBusy: boolean;
  readonly isCompleting: boolean;
  readonly onClaim: (threadId: string) => void;
  readonly onOpenComplete: (threadId: string) => void;
  readonly onCancelComplete: () => void;
  readonly onComplete: (
    threadId: string,
    params: {
      readonly resolutionSummary: string;
      readonly linkedSources: readonly DiscussionLinkedSource[];
      readonly sendEmail: boolean;
    }
  ) => Promise<void>;
}> = ({
  item,
  availableSources,
  isBusy,
  isCompleting,
  onClaim,
  onOpenComplete,
  onCancelComplete,
  onComplete,
}) => {
  const statusBadgeClass = getResearchStatusBadgeClass(item.status);

  return (
    <li className={cx(styles, 'research-card')}>
      <div className={cx(styles, 'research-card-top')}>
        <Link to={buildDiscussionEntityHref(item)} className={cx(styles, 'research-entity-link')}>
          {item.entity_title}
        </Link>
        <div className={cx(styles, 'research-meta-row')}>
          <span className={cx(styles, statusBadgeClass)}>{formatDiscussionStatusLabel(item.status)}</span>
          <span className={cx(styles, 'research-badge')}>Rev #{item.revision_id}</span>
          {item.anchor.kind === 'media_region' && (
            <span className={cx(styles, 'research-badge')}>Photo region</span>
          )}
        </div>
      </div>

      {item.anchor.kind === 'text_quote' && (
        <blockquote className={cx(styles, 'research-anchor-preview')}>“{item.anchor.exact}”</blockquote>
      )}

      <div className={cx(styles, 'research-meta-row')}>
        <span>Requested by {item.author_name}</span>
        <time dateTime={item.created_at}>{formatDiscussionTimestamp(item.created_at)}</time>
        {item.claimed_by_name && <span>Claimed by {item.claimed_by_name}</span>}
      </div>

      <p className={cx(styles, 'research-question')}>
        {item.opening_comment_preview || item.comments[0]?.body_md || ''}
      </p>

      <ResearchQueueResolutionBlock item={item} />

      <ResearchQueueCardActions
        item={item}
        isBusy={isBusy}
        isCompleting={isCompleting}
        onClaim={onClaim}
        onOpenComplete={onOpenComplete}
      />

      {isCompleting && (
        <CompleteRequestComposer
          item={item}
          availableSources={availableSources}
          busy={isBusy}
          onCancel={onCancelComplete}
          onSubmit={(params) => onComplete(item.thread_id, params)}
        />
      )}
    </li>
  );
};

export const ResearchQueuePage: React.FC = () => {
  const { siteConfig, session, sourcesById } = useArchiveData();
  const { client, isAvailable, setOpenResearchCount } = useDiscussionsClient();
  const permissions = useMemo(
    () => resolveDiscussionPermissions(session, isAvailable),
    [isAvailable, session]
  );

  useDocumentTitle('Research Queue', { siteTitle: siteConfig.site.title });

  const [activeTab, setActiveTab] = useState<QueueFilterTab>('open');
  const activeTabRef = useRef<QueueFilterTab>(activeTab);
  const [items, setItems] = useState<readonly ResearchQueueItem[]>([]);
  const [counts, setCounts] = useState<ResearchQueueCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [busyThreadId, setBusyThreadId] = useState<string | null>(null);
  const [completingThreadId, setCompletingThreadId] = useState<string | null>(null);
  const tabRefs = useRef<Map<QueueFilterTab, HTMLButtonElement>>(new Map());
  const loadSeqRef = useRef(0);

  const availableSources = useMemo(() => Array.from(sourcesById.values()), [sourcesById]);

  const loadQueue = useCallback(
    async (filter: QueueFilterTab): Promise<void> => {
      if (!permissions.canManageResearch) {
        return;
      }
      const reqId = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await client.listResearchRequests(filter === 'all' ? undefined : filter);
        if (reqId !== loadSeqRef.current) {
          return;
        }
        if (!res) {
          setItems([]);
          setCounts(EMPTY_COUNTS);
          setOpenResearchCount(0);
        } else {
          setItems(res.items);
          setCounts(res.counts);
          setOpenResearchCount(res.counts.open);
        }
      } catch (err) {
        if (reqId === loadSeqRef.current) {
          setError(err instanceof Error ? err.message : 'Unable to load research requests.');
        }
      } finally {
        if (reqId === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [client, permissions.canManageResearch, setOpenResearchCount]
  );

  useEffect(() => {
    activeTabRef.current = activeTab;
    void loadQueue(activeTab);
  }, [activeTab, loadQueue]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number): void => {
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % QUEUE_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + QUEUE_TABS.length) % QUEUE_TABS.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = QUEUE_TABS.length - 1;
    }
    if (nextIdx !== null) {
      event.preventDefault();
      const targetTab = QUEUE_TABS[nextIdx];
      if (targetTab) {
        setActiveTab(targetTab.id);
        tabRefs.current.get(targetTab.id)?.focus();
      }
    }
  };

  const handleClaim = async (threadId: string): Promise<void> => {
    setBusyThreadId(threadId);
    setError(null);
    try {
      await client.claimResearchRequest(threadId);
      setStatusMessage('Research request claimed and moved to In Progress.');
      await loadQueue(activeTabRef.current);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to claim research request.');
    } finally {
      setBusyThreadId(null);
    }
  };

  const handleComplete = async (
    threadId: string,
    params: {
      readonly resolutionSummary: string;
      readonly linkedSources: readonly DiscussionLinkedSource[];
      readonly sendEmail: boolean;
    }
  ): Promise<void> => {
    setBusyThreadId(threadId);
    setError(null);
    try {
      const result = await client.completeResearchRequest(threadId, {
        resolution_summary: params.resolutionSummary,
        linked_sources: [...params.linkedSources],
        send_email: params.sendEmail,
      });
      setCompletingThreadId(null);
      if (result.email_sent) {
        setStatusMessage('Answered and emailed requester.');
      } else if (result.email_skipped_reason) {
        setStatusMessage(formatCompletionEmailNotice(result.email_skipped_reason));
      } else {
        setStatusMessage('Answered and recorded findings.');
      }
      await loadQueue(activeTabRef.current);
    } finally {
      setBusyThreadId(null);
    }
  };

  if (!permissions.canManageResearch) {
    return <ResearchQueueAccessGuard isAvailable={isAvailable} />;
  }

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" className={cx(styles, 'research-page')}>
        <header className={cx(styles, 'research-header')}>
          <h1 className={cx(styles, 'research-title')}>Research Queue</h1>
          <p className={cx(styles, 'research-lead')}>
            Track, claim, and answer family research questions with linked archival sources.
          </p>
        </header>

        <div
          role="tablist"
          aria-label="Filter research requests by status"
          className={cx(styles, 'research-tablist')}
        >
          {QUEUE_TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  if (el) {
                    tabRefs.current.set(tab.id, el);
                  } else {
                    tabRefs.current.delete(tab.id);
                  }
                }}
                id={`research-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={cx(styles, 'research-tab')}
                onClick={() => {
                  setActiveTab(tab.id);
                }}
                onKeyDown={(event) => {
                  handleTabKeyDown(event, idx);
                }}
              >
                <span>{tab.label}</span>
                <span className={cx(styles, 'research-tab-count')}>{getTabCount(counts, tab.id)}</span>
              </button>
            );
          })}
        </div>

        <output aria-live="polite" className={statusMessage ? cx(styles, 'research-status-live') : undefined}>
          {statusMessage}
        </output>

        {error && (
          <p className={cx(styles, 'research-error-banner')} role="alert">
            {error}
          </p>
        )}

        <div role="tabpanel" aria-labelledby={`research-tab-${activeTab}`}>
          {loading && items.length === 0 ? (
            <p className={cx(styles, 'research-lead')}>Loading research requests…</p>
          ) : items.length === 0 ? (
            <p className={cx(styles, 'research-lead')}>No research requests in this status.</p>
          ) : (
            <ul className={cx(styles, 'research-list')}>
              {items.map((item) => (
                <ResearchQueueCard
                  key={item.thread_id}
                  item={item}
                  availableSources={availableSources}
                  isBusy={busyThreadId === item.thread_id}
                  isCompleting={completingThreadId === item.thread_id}
                  onClaim={(id) => {
                    void handleClaim(id);
                  }}
                  onOpenComplete={setCompletingThreadId}
                  onCancelComplete={() => {
                    setCompletingThreadId(null);
                  }}
                  onComplete={handleComplete}
                />
              ))}
            </ul>
          )}
        </div>
      </main>
      <KinloomFooter />
    </div>
  );
};

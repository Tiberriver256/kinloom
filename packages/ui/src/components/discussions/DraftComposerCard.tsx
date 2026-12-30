import type { DiscussionThreadKind, MediaItem } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { cx } from '../../lib/cx.js';
import { DiscussionComposerForm, type DiscussionComposerSubmitPayload } from './DiscussionComposerForm.js';
import type { DiscussionDraftAnchor } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';
import { MediaRegionAnchorCard } from './MediaRegionAnchorCard.js';

export interface DraftComposerCardProps {
  readonly draft: DiscussionDraftAnchor;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly onThreadKindChange?: ((kind: DiscussionThreadKind) => void) | undefined;
  readonly onCancel: () => void;
  readonly onSubmit: (params: DiscussionComposerSubmitPayload) => Promise<void>;
}

export const DraftComposerCard: React.FC<DraftComposerCardProps> = ({
  draft,
  mediaById,
  baseUrl,
  onThreadKindChange,
  onCancel,
  onSubmit,
}) => {
  const [threadKind, setThreadKind] = useState<DiscussionThreadKind>(draft.threadKind);
  const isResearch = threadKind === 'research_request';

  return (
    <article
      className={cx(
        styles,
        isResearch
          ? 'discussion-card discussion-card-active discussion-card-research'
          : 'discussion-card discussion-card-active'
      )}
      aria-label="New discussion draft"
    >
      <div className={cx(styles, 'discussion-card-top')}>
        <span
          className={cx(
            styles,
            isResearch
              ? 'discussion-kind-chip discussion-kind-research'
              : 'discussion-kind-chip discussion-kind-comment'
          )}
        >
          {isResearch ? 'New Research Request' : 'New Comment'}
        </span>
        {draft.label && <span className={cx(styles, 'discussion-role-chip')}>{draft.label}</span>}
      </div>

      {draft.anchor.kind === 'text_quote' && (
        <blockquote className={cx(styles, 'discussion-quote-preview')}>“{draft.anchor.exact}”</blockquote>
      )}
      {draft.anchor.kind === 'media_region' && (
        <MediaRegionAnchorCard
          anchor={draft.anchor}
          media={mediaById.get(draft.anchor.media_id)}
          baseUrl={baseUrl}
          isResearch={isResearch}
        />
      )}

      <DiscussionComposerForm
        threadKind={threadKind}
        onThreadKindChange={(nextKind) => {
          setThreadKind(nextKind);
          onThreadKindChange?.(nextKind);
        }}
        modeGroupLabel="Note type"
        textareaLabel={isResearch ? 'Research question' : 'Family comment'}
        textareaPlaceholder={
          isResearch
            ? 'What should a family researcher verify or investigate?'
            : 'Share a family memory, detail, or note about this passage…'
        }
        submitLabel={isResearch ? 'Send Research Request' : 'Post Comment'}
        fallbackErrorMessage="Unable to save note."
        onCancel={onCancel}
        onSubmit={onSubmit}
      />
    </article>
  );
};

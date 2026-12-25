import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';
import type { ShareCardPreviewStatus } from './useShareCardPreview.js';

export interface ShareCardPreviewProps {
  readonly status: ShareCardPreviewStatus;
  readonly previewUrl: string | null;
  readonly altText: string;
  readonly isLiving: boolean;
  readonly onImageError: () => void;
}

export const ShareCardPreview: React.FC<ShareCardPreviewProps> = ({
  status,
  previewUrl,
  altText,
  isLiving,
  onImageError,
}) => {
  if (status === 'idle' || status === 'error') {
    return null;
  }

  const caption = isLiving
    ? 'Living family details and portraits stay hidden in link previews.'
    : 'Shown when this link is shared in messages.';

  return (
    <div className={cx(styles, 'share-card-preview')} data-testid="share-card-preview">
      <p className={cx(styles, 'share-card-label')}>Link preview</p>
      <div
        className={cx(styles, 'share-card-frame')}
        aria-busy={status === 'loading'}
        data-testid="share-card-frame"
      >
        {status === 'ready' && previewUrl ? (
          <img
            src={previewUrl}
            width={1200}
            height={630}
            alt={altText}
            className={cx(styles, 'share-card-img')}
            data-testid="share-card-image"
            onError={onImageError}
          />
        ) : (
          <div
            className={cx(styles, 'share-card-skeleton')}
            role="status"
            aria-label="Loading link preview"
            data-testid="share-card-loading"
          />
        )}
      </div>
      <p className={cx(styles, 'share-card-caption')} data-testid="share-card-caption">
        {caption}
      </p>
    </div>
  );
};

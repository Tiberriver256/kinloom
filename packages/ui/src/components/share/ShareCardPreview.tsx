import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ShareInviteModal.module.css';
import type { ShareCardPreviewStatus } from './useShareCardPreview.js';

export type ShareCardCaptionMode = 'default' | 'living' | 'private-invite' | 'private-generic';

export interface ShareCardPreviewProps {
  readonly status: ShareCardPreviewStatus;
  readonly previewUrl: string | null;
  readonly altText: string;
  readonly captionMode: ShareCardCaptionMode;
  readonly onImageError: () => void;
}

const CAPTION_BY_MODE: Readonly<Record<ShareCardCaptionMode, string>> = {
  living: 'Living family details and portraits stay hidden in link previews.',
  'private-invite':
    'Shown when this active invite link is shared in messages. Living family pages still keep previews generic.',
  'private-generic':
    'Private links to this page keep chat previews generic. Save or share this image to attach it directly.',
  default: 'Shown when this link is shared in messages.',
};

export const ShareCardPreview: React.FC<ShareCardPreviewProps> = ({
  status,
  previewUrl,
  altText,
  captionMode,
  onImageError,
}) => {
  if (status === 'idle' || status === 'error') {
    return null;
  }

  const caption = CAPTION_BY_MODE[captionMode];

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
            aria-hidden="true"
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

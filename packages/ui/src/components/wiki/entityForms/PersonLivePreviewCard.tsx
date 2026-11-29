import type React from 'react';
import { cx } from '../../../lib/cx.js';
import { initialsOf } from '../../Atoms.js';
import { CitationBadge } from '../WikiBadges.js';
import wikiFormStyles from '../WikiForms.module.css';
import type { RelativeCreateContext } from './fieldTypes.js';
import { formatPersonPreviewLifespan } from './personFormAssist.js';

export interface PersonLivePreviewCardProps {
  readonly fullName: string;
  readonly birthEdtf: string;
  readonly deathEdtf: string;
  readonly isLiving: boolean;
  readonly hasPrimarySource: boolean;
  readonly altNames?: readonly string[];
  readonly relativeContext?: RelativeCreateContext | undefined;
  readonly existingRelativeName?: string | undefined;
  readonly isLinkMode?: boolean | undefined;
}

export const PersonLivePreviewCard: React.FC<PersonLivePreviewCardProps> = ({
  fullName,
  birthEdtf,
  deathEdtf,
  isLiving,
  hasPrimarySource,
  altNames = [],
  relativeContext,
  existingRelativeName,
  isLinkMode = false,
}) => {
  const resolvedName = isLinkMode ? (existingRelativeName?.trim() ?? '') : fullName.trim();
  const isPlaceholder = !resolvedName;
  const displayName = resolvedName || (isLinkMode ? 'Choose a relative below' : 'New relative');
  const initials = isPlaceholder ? '?' : initialsOf(displayName);
  const lifespan =
    isLinkMode && isPlaceholder
      ? 'Select a person to preview this family connection'
      : formatPersonPreviewLifespan(birthEdtf, deathEdtf, isLiving);

  const renderRelationshipBadge = (): React.ReactNode => {
    if (!relativeContext) {
      return null;
    }
    const anchor = relativeContext.anchorPersonName;
    if (relativeContext.relation === 'parent') {
      return (
        <div className={cx(wikiFormStyles, 'wiki-relation-preview')} data-testid="relative-direction-preview">
          <span className={cx(wikiFormStyles, 'wiki-relation-node is-subject')}>{displayName}</span>
          <span className={cx(wikiFormStyles, 'wiki-relation-arrow')}>
            <span aria-hidden="true">→ </span>parent of<span aria-hidden="true"> →</span>
          </span>
          <span className={cx(wikiFormStyles, 'wiki-relation-node')}>{anchor}</span>
        </div>
      );
    }
    if (relativeContext.relation === 'child') {
      return (
        <div className={cx(wikiFormStyles, 'wiki-relation-preview')} data-testid="relative-direction-preview">
          <span className={cx(wikiFormStyles, 'wiki-relation-node is-subject')}>{displayName}</span>
          <span className={cx(wikiFormStyles, 'wiki-relation-arrow')}>
            <span aria-hidden="true">→ </span>child of<span aria-hidden="true"> →</span>
          </span>
          <span className={cx(wikiFormStyles, 'wiki-relation-node')}>{anchor}</span>
        </div>
      );
    }
    return (
      <div className={cx(wikiFormStyles, 'wiki-relation-preview')} data-testid="relative-direction-preview">
        <span className={cx(wikiFormStyles, 'wiki-relation-node is-subject')}>{displayName}</span>
        <span className={cx(wikiFormStyles, 'wiki-relation-arrow')}>
          <span aria-hidden="true">↔ </span>spouse of<span aria-hidden="true"> ↔</span>
        </span>
        <span className={cx(wikiFormStyles, 'wiki-relation-node')}>{anchor}</span>
      </div>
    );
  };

  return (
    <div
      className={cx(wikiFormStyles, `wiki-person-preview${isLiving ? ' is-living' : ''}`)}
      data-testid="person-live-preview"
    >
      <div className={cx(wikiFormStyles, 'wiki-person-preview-main')}>
        <span className={cx(wikiFormStyles, 'wiki-person-preview-avatar')} aria-hidden="true">
          {initials}
        </span>
        <div className={cx(wikiFormStyles, 'wiki-person-preview-copy')}>
          <div className={cx(wikiFormStyles, 'wiki-person-preview-title-row')}>
            <span
              className={cx(
                wikiFormStyles,
                `wiki-person-preview-name${isPlaceholder ? ' is-placeholder' : ''}`
              )}
            >
              {displayName}
            </span>
            <CitationBadge hasPrimarySource={hasPrimarySource} />
          </div>
          <div className={cx(wikiFormStyles, 'wiki-person-preview-meta')}>{lifespan}</div>
          {altNames.length > 0 && (
            <div className={cx(wikiFormStyles, 'wiki-person-preview-alts')}>
              Also known as: {altNames.join(', ')}
            </div>
          )}
        </div>
      </div>
      {renderRelationshipBadge()}
    </div>
  );
};

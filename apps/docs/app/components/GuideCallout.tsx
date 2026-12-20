import type React from 'react';

export interface GuideCalloutProps {
  readonly type?: 'tip' | 'note';
  readonly title?: string;
  readonly children: React.ReactNode;
}

export const GuideCallout: React.FC<GuideCalloutProps> = ({ type = 'note', title, children }) => {
  const heading = title ?? (type === 'tip' ? 'Tip' : 'Note');
  return (
    <aside className={`kl-guide-callout kl-guide-callout-${type}`} aria-label={heading}>
      <p className="kl-guide-callout-title">{heading}</p>
      <div className="kl-guide-callout-body">{children}</div>
    </aside>
  );
};

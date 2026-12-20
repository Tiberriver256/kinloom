import type React from 'react';

export interface OptionalFeatureProps {
  readonly label?: string;
}

export const OptionalFeature: React.FC<OptionalFeatureProps> = ({
  label = 'Optional archive feature — ask your archive administrator to turn it on if you do not see it in your archive.',
}) => (
  <p className="kl-optional-feature" role="note">
    {label}
  </p>
);

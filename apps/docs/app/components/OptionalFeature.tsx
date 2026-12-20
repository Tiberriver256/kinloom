import type React from 'react';

export interface OptionalFeatureProps {
  readonly label?: string;
}

export const OptionalFeature: React.FC<OptionalFeatureProps> = ({
  label = 'Optional archive feature — shown when enabled by your archive administrator.',
}) => (
  <p className="kl-optional-feature" role="note">
    {label}
  </p>
);

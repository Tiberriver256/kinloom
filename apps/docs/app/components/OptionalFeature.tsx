import type React from 'react';
import { DEFAULT_OPTIONAL_FEATURE_LABEL } from '../lib/guideChrome.mjs';

export interface OptionalFeatureProps {
  readonly label?: string;
}

export const OptionalFeature: React.FC<OptionalFeatureProps> = ({
  label = DEFAULT_OPTIONAL_FEATURE_LABEL,
}) => (
  <p className="kl-optional-feature" role="note">
    {label}
  </p>
);

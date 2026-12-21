import { type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';

export const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Kinloom Family Archive',
    familyName: 'Family',
    gedcomSourceName: 'KINLOOM_ARCHIVE',
    description: 'Family stories, places, and original records in one living archive.',
  },
  theme: {
    accent: '#7A4612',
  },
  privacy: {
    livingCutoffYears: 100,
  },
});

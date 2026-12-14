import type { KinloomSiteConfig } from '@kinloom/core';

export const siteConfig: KinloomSiteConfig = {
  id: 'kinloom-family-archive',
  title: 'Kinloom Family Archive',
  subtitle: 'Family stories, places, and original records in one living archive.',
  familyName: 'Family',
  accentColor: '#7A4612',
  privacy: {
    livingCutoffYears: 100,
    redactLivingInPublicMode: true,
  },
  branches: [],
  lineageSections: [],
};

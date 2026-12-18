import type { OnboardingSessionResponse } from '@kinloom/core';
import type React from 'react';
import type { DiscussionsClient } from '../lib/discussionModel.js';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import type { KinloomUiPlugin } from '../plugins/types.js';
import type { ArchiveDataProviderProps } from './ArchiveDataContext.js';
import { ArchiveDataProvider } from './ArchiveDataContext.js';
import { ArchiveUiProvider } from './ArchiveUiContext.js';
import { DiscussionsClientProvider } from './DiscussionsClientContext.js';
import { OnboardingProvider } from './OnboardingContext.js';

export interface ArchiveProviderProps extends ArchiveDataProviderProps {
  plugins?: readonly KinloomUiPlugin[] | undefined;
  initialOnboarding?: OnboardingSessionResponse | undefined;
  discussionsClient?: DiscussionsClient | undefined;
}

export const ArchiveProvider: React.FC<ArchiveProviderProps> = ({
  children,
  plugins,
  initialOnboarding,
  discussionsClient,
  ...dataProps
}) => (
  <ArchiveDataProvider {...dataProps}>
    <DiscussionsClientProvider discussionsClient={discussionsClient}>
      <KinloomPluginProvider plugins={plugins}>
        <ArchiveUiProvider>
          <OnboardingProvider initialOnboarding={initialOnboarding}>{children}</OnboardingProvider>
        </ArchiveUiProvider>
      </KinloomPluginProvider>
    </DiscussionsClientProvider>
  </ArchiveDataProvider>
);

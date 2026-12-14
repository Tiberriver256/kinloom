import type { OnboardingSessionResponse } from '@kinloom/core';
import type React from 'react';
import { KinloomPluginProvider, type KinloomPluginProviderHosting } from '../plugins/PluginContext.js';
import type { KinloomUiPlugin } from '../plugins/types.js';
import type { ArchiveDataProviderProps } from './ArchiveDataContext.js';
import { ArchiveDataProvider } from './ArchiveDataContext.js';
import { ArchiveUiProvider } from './ArchiveUiContext.js';
import { OnboardingProvider } from './OnboardingContext.js';

export interface ArchiveProviderProps extends ArchiveDataProviderProps {
  plugins?: readonly KinloomUiPlugin[] | undefined;
  pluginProviderHosting?: KinloomPluginProviderHosting | undefined;
  initialOnboarding?: OnboardingSessionResponse | undefined;
}

export const ArchiveProvider: React.FC<ArchiveProviderProps> = ({
  children,
  plugins,
  pluginProviderHosting,
  initialOnboarding,
  ...dataProps
}) => (
  <ArchiveDataProvider {...dataProps}>
    <KinloomPluginProvider plugins={plugins} providerHosting={pluginProviderHosting}>
      <ArchiveUiProvider>
        <OnboardingProvider initialOnboarding={initialOnboarding}>{children}</OnboardingProvider>
      </ArchiveUiProvider>
    </KinloomPluginProvider>
  </ArchiveDataProvider>
);

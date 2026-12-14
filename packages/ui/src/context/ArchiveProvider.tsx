import type { OnboardingSessionResponse } from '@kinloom/core';
import type React from 'react';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import type { KinloomUiPlugin } from '../plugins/types.js';
import type { ArchiveDataProviderProps } from './ArchiveDataContext.js';
import { ArchiveDataProvider } from './ArchiveDataContext.js';
import { ArchiveUiProvider } from './ArchiveUiContext.js';
import { DeferredOnboardingProvider } from './OnboardingShellProvider.js';

export interface ArchiveProviderProps extends ArchiveDataProviderProps {
  plugins?: readonly KinloomUiPlugin[] | undefined;
  initialOnboarding?: OnboardingSessionResponse | undefined;
}

export const ArchiveProvider: React.FC<ArchiveProviderProps> = ({
  children,
  plugins,
  initialOnboarding,
  ...dataProps
}) => (
  <ArchiveDataProvider {...dataProps}>
    <KinloomPluginProvider plugins={plugins}>
      <ArchiveUiProvider>
        <DeferredOnboardingProvider initialOnboarding={initialOnboarding}>
          {children}
        </DeferredOnboardingProvider>
      </ArchiveUiProvider>
    </KinloomPluginProvider>
  </ArchiveDataProvider>
);

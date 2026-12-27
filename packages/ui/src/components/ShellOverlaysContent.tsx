import type React from 'react';
import { Suspense } from 'react';
import { lazyImport } from './lazyImport.js';

const LazyGlobalSearchModal = lazyImport(async () => {
  const module = await import('./GlobalSearchModal.js');
  return { default: module.GlobalSearchModal };
});
const LazySourceReaderDrawer = lazyImport(async () => {
  const module = await import('./SourceReaderDrawer.js');
  return { default: module.SourceReaderDrawer };
});
const LazySourceInspectorDrawer = lazyImport(async () => {
  const module = await import('./SourceInspectorDrawer.js');
  return { default: module.SourceInspectorDrawer };
});
const LazyKeyboardShortcutsDialog = lazyImport(async () => {
  const module = await import('./GuideOverlays.js');
  return { default: module.KeyboardShortcutsDialog };
});
const LazyTutorialModal = lazyImport(async () => {
  const module = await import('./tutorials/TutorialModal.js');
  return { default: module.TutorialModal };
});
const LazyOnboardingChecklistDrawer = lazyImport(async () => {
  const module = await import('./OnboardingChecklistDrawer.js');
  return { default: module.OnboardingChecklistDrawer };
});

export interface ShellOverlaysContentProps {
  readonly searchOpen: boolean;
  readonly sourceReaderOpen: boolean;
  readonly sourceInspectorOpen: boolean;
  readonly checklistOpen: boolean;
  readonly shortcutsDialogOpen: boolean;
  readonly tutorialModalOpen: boolean;
}

export const ShellOverlaysContent: React.FC<ShellOverlaysContentProps> = ({
  searchOpen,
  sourceReaderOpen,
  sourceInspectorOpen,
  checklistOpen,
  shortcutsDialogOpen,
  tutorialModalOpen,
}) => (
  <Suspense fallback={null}>
    {searchOpen && <LazyGlobalSearchModal />}
    {sourceReaderOpen && <LazySourceReaderDrawer />}
    {sourceInspectorOpen && <LazySourceInspectorDrawer />}
    {checklistOpen && <LazyOnboardingChecklistDrawer />}
    {shortcutsDialogOpen && <LazyKeyboardShortcutsDialog />}
    {tutorialModalOpen && <LazyTutorialModal />}
  </Suspense>
);

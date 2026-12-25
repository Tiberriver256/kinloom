/**
 * Narrow, stable public Plugin SDK surface for `@kinloom/ui`.
 *
 * Extracted `@kinloom/plugin-*` UI packages should import plugin contracts, hooks,
 * non-CSS utilities, and semantic layout wrappers from `@kinloom/ui/plugin-sdk`
 * rather than importing internal CSS modules or unexported paths.
 *
 * `KinloomApp` never imports this module, preserving 0 B impact on initial bundles.
 */

export { ApiClientError } from './adapters/httpWikiDataSource.js';
export type { PluginApiClient } from './adapters/pluginApiClient.js';
export type { ArchivalFileDropzoneProps } from './components/ArchivalFileDropzone.js';
export { ArchivalFileDropzone } from './components/ArchivalFileDropzone.js';
export type {
  ArchivalBannerProps,
  ArchivalPageShellProps,
  ArchivalSectionProps,
} from './components/ArchivalLayout.js';
export { ArchivalBanner, ArchivalPageShell, ArchivalSection } from './components/ArchivalLayout.js';
export type { ArchivalLightboxItem, ArchivalLightboxProps } from './components/ArchivalLightbox.js';
export { ArchivalLightbox } from './components/ArchivalLightbox.js';
export type { ArchivalMarkdownProps } from './components/ArchivalMarkdown.js';
export { ArchivalMarkdown } from './components/ArchivalMarkdown.js';
export type {
  ArchivalEmptyStateProps,
  ArchivalOverlayProps,
  ArchivalToastProps,
} from './components/ArchivalPrimitives.js';
export { ArchivalEmptyState, ArchivalModal, ArchivalToast } from './components/ArchivalPrimitives.js';
export { initialsOf, resolveAssetUrl } from './components/Atoms.js';
export type { AudioScrubBarProps } from './components/AudioScrubBar.js';
export { AudioScrubBar } from './components/AudioScrubBar.js';
export { ExplorerTopBar } from './components/ExplorerTopBar.js';
export type { FieldErrorProps, RequiredMarkProps } from './components/FormValidationPrimitives.js';
export { FieldError, RequiredMark } from './components/FormValidationPrimitives.js';
export { KinloomFooter } from './components/KinloomFooter.js';
export { lazyImport } from './components/lazyImport.js';
export type { MediaPlayPauseIconProps } from './components/MediaTransportIcons.js';
export { MediaDownloadIcon, MediaPlayPauseIcon } from './components/MediaTransportIcons.js';
export {
  buildMediaDownloadHref,
  buildNarrativeAudioDownload,
  extractAudioExtension,
  type NarrativeAudioDownloadDescriptor,
  type NarrativeAudioDownloadInput,
  type NarrativeAudioDownloadKind,
  sanitizeAudioFilenameStem,
} from './components/mediaDownload.js';
export type {
  PluginAdminFeedbackBannerProps,
  PluginAdminFeedbackTone,
  PluginAdminFieldsetProps,
  PluginAdminPanelProps,
  PluginFooterLinkProps,
  PluginKpiGridProps,
  PluginKpiItem,
  PluginTopBarNavLinkProps,
} from './components/PluginSdkPrimitives.js';
export {
  PluginAdminFeedbackBanner,
  PluginAdminFieldset,
  PluginAdminPanel,
  PluginFooterLink,
  PluginKpiGrid,
  PluginTopBarNavLink,
} from './components/PluginSdkPrimitives.js';
export type { SelectProps, SelectVariant } from './components/Select.js';
export { Select } from './components/Select.js';
export type { SharePageButtonProps } from './components/SharePageButton.js';
export { SharePageButton } from './components/SharePageButton.js';
export type {
  AnnounceOptions,
  StatusAnnouncerProps,
  UseStatusAnnouncementOptions,
  UseStatusAnnouncementResult,
} from './components/StatusAnnouncer.js';
export { StatusAnnouncer, useStatusAnnouncement } from './components/StatusAnnouncer.js';
export type { SubscribePodcastModalProps } from './components/SubscribePodcastModal.js';
export { SubscribePodcastModal } from './components/SubscribePodcastModal.js';
export type { ShareContentKind } from './components/shareHelpers.js';
export type { SignInModalProps } from './components/wiki/SignInModal.js';
export { SignInModal } from './components/wiki/SignInModal.js';
export type { ArchiveDataContextValue } from './context/ArchiveDataContext.js';
export { useArchiveData, useOptionalArchiveData } from './context/ArchiveDataContext.js';
export type { ArchiveUiContextValue } from './context/ArchiveUiContext.js';
export { useArchiveUi, useOptionalArchiveUi } from './context/ArchiveUiContext.js';
export type { OnboardingContextValue } from './context/OnboardingContext.js';
export { useOptionalOnboarding } from './context/OnboardingContext.js';
export type {
  RovingOrientation,
  UseRovingTabIndexOptions,
  UseRovingTabIndexResult,
} from './hooks/keyboardNav.js';
export { focusTargetElement, useRovingTabIndex } from './hooks/keyboardNav.js';
export type { UseDialogFocusTrapOptions } from './hooks/useDialogFocusTrap.js';
export {
  focusPrimaryDialogInput,
  getFocusableElements,
  useDialogFocusTrap,
} from './hooks/useDialogFocusTrap.js';
export type { UseDocumentTitleOptions } from './hooks/useDocumentTitle.js';
export { formatDocumentTitle, useDocumentTitle } from './hooks/useDocumentTitle.js';
export type {
  BuildSafeMediaSessionArtworkOptions,
  MediaSessionActionHandlers,
  MediaSessionArtworkItem,
  SupportedMediaSessionAction,
  UseMediaSessionOptions,
} from './hooks/useMediaSession.js';
export { buildSafeMediaSessionArtwork, useMediaSession } from './hooks/useMediaSession.js';
export type { ManagedTimeout } from './hooks/useTransientFlag.js';
export { useManagedTimeout } from './hooks/useTransientFlag.js';
export { buildAccessibleName } from './lib/accessibleName.js';
export { cx, joinClasses } from './lib/cx.js';
export { formatDurationSeconds } from './lib/formatDuration.js';
export { formatArchivalTimestamp } from './lib/formatTimestamp.js';
export type {
  BuildFieldAriaOptions,
  FieldAriaProps,
  FieldErrorMap,
  MutableFieldErrorMap,
} from './lib/formValidation.js';
export {
  buildFieldAriaProps,
  clearFieldError,
  clearFieldErrors,
  focusFirstInvalidControl,
  getFirstFieldError,
  hasFieldErrors,
} from './lib/formValidation.js';
export { formatReaderLoadError } from './lib/vocabulary.js';
export type {
  CompiledKinloomOnboardingStep,
  CompiledKinloomTutorialChapter,
  KinloomPluginContextValue,
  KinloomPluginRuntimeContext,
  PluginSettingsListener,
  PluginSettingsSyncEvent,
} from './plugins/PluginContext.js';
export { useKinloomPluginContext, useKinloomPlugins } from './plugins/PluginContext.js';
export type {
  KinloomMediaRenderer,
  KinloomMediaRendererProps,
  KinloomOnboardingContext,
  KinloomOnboardingStep,
  KinloomOnboardingStepAction,
  KinloomTutorialContext,
  KinloomUiPlugin,
  KinloomUiPluginNavMinRole,
  KinloomUiPluginRoute,
  KinloomUiPluginRouteFooterLink,
  KinloomUiPluginRoutePrivateGateCopy,
  KinloomUiPluginSlotContext,
  KinloomUiPluginSlotName,
  KinloomUiPluginSlotRenderer,
  KinloomUiPluginSlots,
  OnboardingRole,
} from './plugins/types.js';

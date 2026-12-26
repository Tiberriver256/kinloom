// Browser compatibility shim (must run before any component, hook, or helper executes)
import { installBrowserCompat } from './browser/browserCompat.js';

installBrowserCompat();

// Root Application Shell

export type {
  BookPublishingClient,
  HttpBookPublishingClientOptions,
} from './adapters/bookPublishingClient.js';
export { createHttpBookPublishingClient } from './adapters/bookPublishingClient.js';
export type {
  AddDiscussionReplyResponse,
  ClaimResearchRequestResponse,
  CompleteResearchRequestResponse,
  CreateDiscussionThreadResponse,
  DeleteDiscussionCommentResponse,
  DiscussionEntityListResponse,
  DiscussionPreferencesResponse,
  DiscussionRequestOptions,
  DiscussionsClient,
  HttpDiscussionsClientOptions,
  ResearchQueueCountsResponse,
  ResearchQueueListResponse,
  RevisionSnapshotResponse,
} from './adapters/discussionsClient.js';
export {
  createHttpDiscussionsClient,
  createUnavailableDiscussionsClient,
} from './adapters/discussionsClient.js';
export type {
  CreatedAgentTokenResponse,
  CreatedInviteResponse,
  HttpWikiDataSourceOptions,
  PublicAgentTokenRecord,
} from './adapters/httpWikiDataSource.js';
// Data Transport Adapters
export {
  ApiClientError,
  createHttpWikiDataSource,
  HttpWikiDataSource,
} from './adapters/httpWikiDataSource.js';
export type {
  HttpObservabilityStatsClientOptions,
  ObservabilityStatsClient,
} from './adapters/observabilityStatsClient.js';
export { createHttpObservabilityStatsClient } from './adapters/observabilityStatsClient.js';
export type {
  HttpOpenFinanceClientOptions,
  OpenFinanceClient,
} from './adapters/openFinanceClient.js';
export { createHttpOpenFinanceClient } from './adapters/openFinanceClient.js';
export type {
  HttpPluginApiClientOptions,
  PluginApiClient,
} from './adapters/pluginApiClient.js';
export {
  createHttpPluginApiClient,
  resolvePluginRequestCredentials,
} from './adapters/pluginApiClient.js';
export type {
  HttpRecipesClientOptions,
  RecipesClient,
  StaticRecipesClientOptions,
  UpdateRecipePhotoPatch,
  UploadRecipePhotoInput,
} from './adapters/recipesClient.js';
export { createHttpRecipesClient, createStaticRecipesClient } from './adapters/recipesClient.js';
export {
  createStaticArchiveDataSource,
  StaticDemoDataSource,
} from './adapters/staticDemoDataSource.js';
export type {
  HttpStoriesClientOptions,
  StaticStoriesClientOptions,
  StoriesClient,
} from './adapters/storiesClient.js';
export { createHttpStoriesClient, createStaticStoriesClient } from './adapters/storiesClient.js';
export type {
  HttpWeeklyDigestClientOptions,
  WeeklyDigestClient,
  WeeklyDigestRequestOptions,
  WeeklyDigestRunStatus,
  WeeklyDigestRunSummary,
  WeeklyDigestRunTriggerKind,
  WeeklyDigestSendNowInput,
  WeeklyDigestSendNowResult,
  WeeklyDigestSendTestResult,
  WeeklyDigestSubscriptionState,
  WeeklyDigestSuppressionReason,
} from './adapters/weeklyDigestClient.js';
export { createHttpWeeklyDigestClient } from './adapters/weeklyDigestClient.js';
export * from './browser/archivalBasemapStyle.js';
export * from './browser/browserCompat.js';
export * from './browser/clientTelemetry.js';
export * from './browser/ohmStyle.js';
export * from './browser/registerServiceWorker.js';
export type { AppErrorBoundaryProps } from './components/AppErrorBoundary.js';
export { AppErrorBoundary } from './components/AppErrorBoundary.js';
export type { ArchivalFileDropzoneProps } from './components/ArchivalFileDropzone.js';
export { ArchivalFileDropzone } from './components/ArchivalFileDropzone.js';
export type {
  ArchivalBannerProps,
  ArchivalMediaGridProps,
  ArchivalMetricsProps,
  ArchivalPageShellProps,
  ArchivalSectionProps,
  ArchivalStoryCardProps,
} from './components/ArchivalLayout.js';
export {
  ArchivalBanner,
  ArchivalMediaGrid,
  ArchivalMetrics,
  ArchivalPageShell,
  ArchivalSection,
  ArchivalStoryCard,
} from './components/ArchivalLayout.js';
export type {
  ArchivalLightboxItem,
  ArchivalLightboxProps,
  LightboxInitialCallout,
} from './components/ArchivalLightbox.js';
export { ArchivalLightbox } from './components/ArchivalLightbox.js';
export type { ArchivalMarkdownProps, OpenMediaOptions } from './components/ArchivalMarkdown.js';
export {
  ArchivalMarkdown,
  formatNarrativeDateSpan,
  parseMarkdownBlocks,
} from './components/ArchivalMarkdown.js';
export type {
  ArchivalCardGridProps,
  ArchivalEmptyStateProps,
  ArchivalFilterBarProps,
  ArchivalOverlayProps,
  ArchivalTabItem,
  ArchivalTabPanelProps,
  ArchivalTabsProps,
  ArchivalTagPillProps,
  ArchivalToastProps,
  ArchivalToggleButtonProps,
} from './components/ArchivalPrimitives.js';
export {
  ArchivalCardGrid,
  ArchivalDrawer,
  ArchivalEmptyState,
  ArchivalFilterBar,
  ArchivalModal,
  ArchivalTabPanel,
  ArchivalTabs,
  ArchivalTagPill,
  ArchivalToast,
  ArchivalToggleButton,
  getArchivalTabId,
  getArchivalTabPanelId,
} from './components/ArchivalPrimitives.js';
export type {
  ArchivalImageProps,
  ArchivalImageStatus,
  PersonPortraitProps,
  PersonPortraitSize,
  PersonPortraitVariant,
} from './components/Atoms.js';
export {
  ArchivalImage,
  ArchivalPhotoFrame,
  CoordinatePill,
  DateStamp,
  initialsOf,
  PersonPortrait,
  RelativeAvatarChip,
  resolveAssetUrl,
  ScopeGlyph,
  SourceCitationTag,
} from './components/Atoms.js';
export type { AudioScrubBarProps } from './components/AudioScrubBar.js';
export { AudioScrubBar } from './components/AudioScrubBar.js';
export { BlankScreenWatchdog } from './components/BlankScreenWatchdog.js';
export type {
  CitationPopoverProps,
  PopoverAnchorRect,
  PopoverCoordinates,
} from './components/CitationPopover.js';
export {
  CitationPopover,
  computeCitationPopoverPosition,
} from './components/CitationPopover.js';
export * from './components/discussions/index.js';
// Core Explorer Components
export { ExplorerTopBar } from './components/ExplorerTopBar.js';
export { GlobalSearchModal } from './components/GlobalSearchModal.js';
export { KeyboardShortcutsDialog } from './components/GuideOverlays.js';
export type { InlineEntityMentionProps } from './components/InlineEntityMention.js';
export { InlineEntityMention } from './components/InlineEntityMention.js';
export { KinloomFooter, KinloomMark } from './components/KinloomFooter.js';
export type { LocalSurveyMapProps } from './components/LocalSurveyMap.js';
export { LocalSurveyMap } from './components/LocalSurveyMap.js';
export type { MediaPlayerProps } from './components/MediaPlayer.js';
export {
  formatDurationSeconds,
  isAudioMedia,
  isPdfMedia,
  isVideoMedia,
  MediaPlayer,
  supportsInlinePdfViewer,
} from './components/MediaPlayer.js';
export { MilestoneStoryCard } from './components/MilestoneStoryCard.js';
export type { OnboardingChecklistCardProps } from './components/OnboardingChecklistCard.js';
export { OnboardingChecklistCard } from './components/OnboardingChecklistCard.js';
export type { PronunciationBadgeProps } from './components/PronunciationBadge.js';
export { PronunciationBadge } from './components/PronunciationBadge.js';
export { ScrollMemory } from './components/ScrollMemory.js';
export type { SelectProps, SelectVariant } from './components/Select.js';
export { Select } from './components/Select.js';
export { SourceInspectorDrawer } from './components/SourceInspectorDrawer.js';
export { SourceReaderDrawer } from './components/SourceReaderDrawer.js';
export type { StatusAnnouncerProps } from './components/StatusAnnouncer.js';
export { StatusAnnouncer } from './components/StatusAnnouncer.js';
export type { TogglePillGroupProps, TogglePillOption } from './components/TogglePillGroup.js';
export { TogglePillGroup } from './components/TogglePillGroup.js';
export type { TreeFocusDrawerProps } from './components/tree/TreeFocusDrawer.js';
// Modular Tree Components
export { TreeFocusDrawer } from './components/tree/TreeFocusDrawer.js';
export type { TreeOrthogonalCanvasProps } from './components/tree/TreeOrthogonalCanvas.js';
export { TreeOrthogonalCanvas } from './components/tree/TreeOrthogonalCanvas.js';
export type { TreePedigreeRollProps } from './components/tree/TreePedigreeRoll.js';
export { TreePedigreeRoll } from './components/tree/TreePedigreeRoll.js';
export type { TreeToolbarProps } from './components/tree/TreeToolbar.js';
export { TreeToolbar } from './components/tree/TreeToolbar.js';
export type { TutorialMediaStageProps } from './components/tutorials/TutorialMediaStage.js';
export { TutorialMediaStage } from './components/tutorials/TutorialMediaStage.js';
export type { TutorialModalProps } from './components/tutorials/TutorialModal.js';
export { TutorialModal } from './components/tutorials/TutorialModal.js';
export type { WeeklyDigestOptInBannerProps } from './components/WeeklyDigestOptInBanner.js';
export { WeeklyDigestOptInBanner } from './components/WeeklyDigestOptInBanner.js';
export { AuthStatusBanner } from './components/wiki/AuthStatusBanner.js';
export type {
  AuthErrorCode,
  AuthErrorTone,
  AuthFeedback,
  AuthProviderKind,
  AuthUrlError,
  ParsedInviteInput,
} from './components/wiki/authErrorCopy.js';
export {
  consumeAuthErrorFromWindow,
  getCleanNextPath,
  normalizeAuthErrorCode,
  normalizeAuthProvider,
  parseInviteInput,
  readAuthErrorFromSearch,
  resolveAuthFeedback,
  resolveClientAuthError,
  stripAuthErrorParams,
  validateEmailInput,
} from './components/wiki/authErrorCopy.js';
export type { ConflictMergeDialogProps } from './components/wiki/ConflictMergeDialog.js';
export { ConflictMergeDialog } from './components/wiki/ConflictMergeDialog.js';
export type {
  CreatableKind,
  CreateEntityModalProps,
  PersonLineageGroup,
  PersonSex,
  RelativeCreateContext,
  RelativeRelation,
} from './components/wiki/CreateEntityModal.js';
export { buildUniquePersonIdentity, CreateEntityModal } from './components/wiki/CreateEntityModal.js';
export type { EntityEditDrawerProps } from './components/wiki/EntityEditDrawer.js';
export { EntityEditDrawer } from './components/wiki/EntityEditDrawer.js';
export type {
  BuildCreatePayloadResult,
  CreateEntityDraft,
  EntityCreateFieldProps,
  EntityCreateFormEntry,
  EntityEditFieldProps,
  EntityEditFormEntry,
} from './components/wiki/entityForms/fieldTypes.js';
export type { MediaUploaderModalProps } from './components/wiki/MediaUploaderModal.js';
export { MediaUploaderModal } from './components/wiki/MediaUploaderModal.js';
export type { PrivateArchiveGateProps } from './components/wiki/PrivateArchiveGate.js';
export { PrivateArchiveGate } from './components/wiki/PrivateArchiveGate.js';
export type { PronunciationEditorSectionProps } from './components/wiki/PronunciationEditorSection.js';
export { PronunciationEditorSection } from './components/wiki/PronunciationEditorSection.js';
export type { RevisionDiffViewProps } from './components/wiki/RevisionDiffView.js';
export { RevisionDiffView } from './components/wiki/RevisionDiffView.js';
export type { RevisionHistoryPanelProps } from './components/wiki/RevisionHistoryPanel.js';
export { RevisionHistoryPanel } from './components/wiki/RevisionHistoryPanel.js';
export type { SignInModalProps } from './components/wiki/SignInModal.js';
export { SignInModal } from './components/wiki/SignInModal.js';
export type { TalkPanelProps } from './components/wiki/TalkPanel.js';
export { TalkPanel } from './components/wiki/TalkPanel.js';
export type { WikiActionBarProps, WikiEntityTab } from './components/wiki/WikiActionBar.js';
export { WikiActionBar } from './components/wiki/WikiActionBar.js';
export type {
  AuthorPillProps,
  CitationBadgeProps,
  ConflictBadgeProps,
} from './components/wiki/WikiBadges.js';
// Wiki UI Components
export { AuthorPill, CitationBadge, ConflictBadge } from './components/wiki/WikiBadges.js';
export type {
  ArchiveCapabilities,
  ArchiveDataContextValue,
  ArchiveDataLoader,
  ArchiveDataProviderProps,
  ArchiveSession,
  InitialAuthState,
} from './context/ArchiveDataContext.js';
// Contexts & Hooks
export {
  ArchiveDataProvider,
  createStaticArchiveLoader,
  useArchiveData,
} from './context/ArchiveDataContext.js';
export type { ArchiveProviderProps } from './context/ArchiveProvider.js';
export { ArchiveProvider } from './context/ArchiveProvider.js';
export type {
  ArchiveUiActionsValue,
  ArchiveUiContextValue,
  ArchiveUiStateValue,
  PivotCrumb,
} from './context/ArchiveUiContext.js';
export {
  ArchiveUiProvider,
  useArchiveActiveYear,
  useArchiveUi,
  useArchiveUiActions,
  useArchiveUiState,
  useOptionalArchiveUi,
  useOptionalArchiveUiActions,
  useOptionalArchiveUiState,
} from './context/ArchiveUiContext.js';
export type {
  DiscussionsClientContextValue,
  DiscussionsClientProviderProps,
} from './context/DiscussionsClientContext.js';
export {
  DiscussionsClientProvider,
  useDiscussionsClient,
} from './context/DiscussionsClientContext.js';
export type {
  CloseTutorialOptions,
  OnboardingContextValue,
  OpenTutorialOptions,
  TutorialLauncher,
} from './context/OnboardingContext.js';
export { OnboardingProvider, useOnboarding, useOptionalOnboarding } from './context/OnboardingContext.js';
export type {
  RovingOrientation,
  UseRovingTabIndexOptions,
  UseRovingTabIndexResult,
} from './hooks/keyboardNav.js';
export { useRovingTabIndex } from './hooks/keyboardNav.js';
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
export type { ThemePreferenceState } from './hooks/useThemePreference.js';
export {
  applyThemeToDocument,
  readResolvedDarkMode,
  readStoredThemePreference,
  readSystemPrefersDark,
  subscribeResolvedDarkMode,
  useThemePreference,
} from './hooks/useThemePreference.js';
export type { KinloomAppProps } from './KinloomApp.js';
export { KinloomApp } from './KinloomApp.js';
export * from './lib/adminDiagnostics.js';
export * from './lib/archivalTreeModel.js';
export * from './lib/bookBackendModel.js';
export * from './lib/bookPublishingModel.js';
export * from './lib/coreTutorialChapters.js';
export * from './lib/discussionModel.js';
export type { AudioScrubUnit, FormatAudioScrubValueTextOptions } from './lib/formatDuration.js';
export { formatAudioScrubValueText, formatSpokenDurationSeconds } from './lib/formatDuration.js';
export * from './lib/lightboxModel.js';
export * from './lib/observabilityStatsModel.js';
export * from './lib/onboardingModel.js';
export * from './lib/openFinanceModel.js';
export * from './lib/pluginNav.js';
export * from './lib/pluginSettingsForm.js';
export * from './lib/recipes/apiParsers.js';
export * from './lib/recipes/apiSchemas.js';
export * from './lib/recipes/catalogFilter.js';
export * from './lib/recipes/comments.js';
export * from './lib/recipes/culinaryMath.js';
export * from './lib/recipes/editorDraft.js';
export * from './lib/recipes/schemas.js';
export * from './lib/scrollMemory.js';
export * from './lib/searchNavigation.js';
export * from './lib/sourceReaderNav.js';
export * from './lib/storiesModel.js';
export * from './lib/themeModel.js';
export * from './lib/timelineScroll.js';
export * from './lib/tokens.js';
export * from './lib/treeGestures.js';
export * from './lib/treeNodeDisplay.js';
export * from './lib/tutorialModel.js';
// UI-Only Helpers & Canonical Vocabulary
export * from './lib/vocabulary.js';
// XState v5 Statechart Actors
export * from './machines/index.js';
export type { AdminApiClient, AdminPageProps } from './pages/AdminPage.js';
export { AdminPage } from './pages/AdminPage.js';
export type { AdminSettingsShellProps } from './pages/admin/AdminSettingsShell.js';
export { AdminSettingsShell } from './pages/admin/AdminSettingsShell.js';
export type { PluginSettingsSectionProps } from './pages/admin/PluginSettingsSection.js';
export { PluginSettingsSection } from './pages/admin/PluginSettingsSection.js';
export type { SystemDiagnosticsSectionProps } from './pages/admin/SystemDiagnosticsSection.js';
export { SystemDiagnosticsSection } from './pages/admin/SystemDiagnosticsSection.js';
export type {
  WeeklyDigestDiagnosticsData,
  WeeklyDigestPanelProps,
  WeeklyDigestPreviewData,
} from './pages/admin/WeeklyDigestPanel.js';
export { WeeklyDigestPanel } from './pages/admin/WeeklyDigestPanel.js';
export { EvidencePage } from './pages/EvidencePage.js';
// Pages
export { IndexPage } from './pages/IndexPage.js';
export { KinshipPage } from './pages/KinshipPage.js';
export { MapPage } from './pages/MapPage.js';
export { NotFoundPage } from './pages/NotFoundPage.js';
export { PersonPage } from './pages/PersonPage.js';
export { PlacePage } from './pages/PlacePage.js';
export { PlacesIndexPage } from './pages/PlacesIndexPage.js';
export type { PrivacyPageProps } from './pages/PrivacyPage.js';
export { PrivacyPage } from './pages/PrivacyPage.js';
export type { RecentChangesPageProps } from './pages/RecentChangesPage.js';
export { RecentChangesPage } from './pages/RecentChangesPage.js';
export { ResearchQueuePage } from './pages/research/ResearchQueuePage.js';
export { TimePage } from './pages/TimePage.js';
export { TreePage } from './pages/TreePage.js';
export type { BookPublishingUiPluginOptions } from './plugins/bookPublishingPlugin.js';
export {
  BOOK_PUBLISHING_UI_PLUGIN_ID,
  createBookPublishingPlugin,
} from './plugins/bookPublishingPlugin.js';
export type {
  ActiveNarrativeAudioTrack,
  NarrativeAudioDownloadDescriptor,
  NarrativeAudioDownloadInput,
  NarrativeAudioKind,
  NarrativeAudioLabels,
  NarrativeAudioPluginOptions,
  NarrativeAudioTrackMeta,
} from './plugins/narrativeAudioPlugin.js';
export {
  buildNarrativeAudioDownload,
  createNarrativeAudioPlugin,
  extractAudioExtension,
  readNarrativeAudioMeta,
  resolveNarrativeAudioKind,
  resolveNarrativeAudioLabels,
  sanitizeAudioFilenameStem,
} from './plugins/narrativeAudioPlugin.js';
export type { ObservabilityStatsUiPluginOptions } from './plugins/observabilityStatsPlugin.js';
export {
  createObservabilityStatsPlugin,
  OBSERVABILITY_STATS_UI_PLUGIN_ID,
} from './plugins/observabilityStatsPlugin.js';
export type { OpenFinanceUiPluginOptions } from './plugins/openFinancePlugin.js';
export {
  createOpenFinancePlugin,
  OPEN_FINANCE_UI_PLUGIN_ID,
} from './plugins/openFinancePlugin.js';
export type {
  CompiledKinloomOnboardingStep,
  CompiledKinloomTutorialChapter,
  KinloomPluginContextValue,
  KinloomPluginProviderProps,
  KinloomPluginRuntimeContext,
  PluginSettingsListener,
  PluginSettingsSyncEvent,
  PluginSlotProps,
} from './plugins/PluginContext.js';
// Extension & Plugin Seam
export {
  KinloomPluginProvider,
  PluginSlot,
  useKinloomPluginContext,
  useKinloomPlugins,
} from './plugins/PluginContext.js';
export type { RecipesUiPluginOptions } from './plugins/recipesPlugin.js';
export { createRecipesUiPlugin, RECIPES_UI_PLUGIN_ID } from './plugins/recipesPlugin.js';
export type { StoriesUiPluginOptions } from './plugins/storiesPlugin.js';
export {
  createStoriesUiPlugin,
  STORIES_UI_PLUGIN_ID,
  storiesUiPlugin,
} from './plugins/storiesPlugin.js';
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
export {
  RESERVED_UI_ROUTE_PATHS,
  resolveDynamicPluginOnboardingSteps,
  resolveDynamicPluginTutorialChapters,
  validateAndCompileUiPlugins,
} from './plugins/validatePlugins.js';
export {
  createWebMcpPlugin,
  WEBMCP_UI_PLUGIN_ID,
  type WebMcpUiPluginOptions,
} from './plugins/webMcpPlugin.js';
export {
  createWeeklyDigestPlugin,
  WEEKLY_DIGEST_UI_PLUGIN_ID,
  type WeeklyDigestUiPluginOptions,
} from './plugins/weeklyDigestPlugin.js';
export { KINLOOM_UI_VERSION } from './version.js';

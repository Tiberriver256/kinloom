export {
  type AnnotateScreenshotOptions,
  type AnnotateScreenshotResult,
  annotateScreenshotBuffer,
  buildAnnotationSvg,
  DEFAULT_ANNOTATION_ACCENT,
  planCalloutPlacements,
  validateCalloutBoxes,
} from './annotateScreenshot.js';
export {
  type PreparedWelcomeArchive,
  type PreparePublicWelcomeArchiveOptions,
  patchSpaIndexHtmlForLoopback,
  pickFeaturedDeceasedPerson,
  preparePublicWelcomeArchive,
  type StartLoopbackServerOptions,
  startWelcomeGuideLoopbackServer,
  type WelcomeGuideLoopbackServer,
} from './loopbackServer.js';
export {
  type OfflinePrivacyValidationResult,
  type RenderWelcomeGuideInput,
  renderWelcomeGuideHtml,
  validateOfflineAndPrivacySafety,
} from './renderWelcomeGuide.js';
export type {
  AnnotatedCalloutTarget,
  BoundingBox,
  CalloutQuadrant,
  CapturedScreenArtifact,
  CapturedStepArtifact,
  PlannedCalloutGeometry,
  WelcomeGuideAction,
  WelcomeGuideAuthState,
  WelcomeGuideCalloutSpec,
  WelcomeGuideLocatorRole,
  WelcomeGuideReport,
  WelcomeGuideScreenSpec,
  WelcomeGuideStepFailure,
  WelcomeGuideStepSpec,
  WelcomeGuideTargetLocator,
  WelcomeGuideViewport,
} from './types.js';
export {
  countPdfPages,
  defaultWelcomeGuideBrowserFactory,
  formatWelcomeGuideSummary,
  resolveLocator,
  runWelcomeGuideCommand,
  type WelcomeGuideBrowserFactory,
  type WelcomeGuideBrowserHandle,
  type WelcomeGuideCommandOptions,
  type WelcomeGuideCommandResult,
  type WelcomeGuideContextHandle,
  type WelcomeGuideLocatorHandle,
  type WelcomeGuidePageHandle,
} from './welcomeGuideCommand.js';
export {
  DEFAULT_WELCOME_GUIDE_VIEWPORT,
  DEMO_INVITE_ROUTE,
  resolveWelcomeGuideRoute,
  selectWelcomeGuideSteps,
  WELCOME_GUIDE_STEPS,
} from './welcomeGuideSpec.js';

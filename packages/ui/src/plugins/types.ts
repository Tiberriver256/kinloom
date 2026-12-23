import type {
  ArchiveBundle,
  ArchiveCapabilities,
  ArchiveSessionState,
  ChangelogEntry,
  EntityType,
  KinloomSiteConfig,
  KinloomTutorialChapterInput,
  KinloomWebMcpToolContribution,
  MediaItem,
  Narrative,
  OnboardingRole,
  Person,
  Place,
  PluginDocumentation,
  PluginRuntimeStatus,
} from '@kinloom/core';
import type React from 'react';
import type {
  EntityCreateFormEntry,
  EntityEditFormEntry,
} from '../components/wiki/entityForms/fieldTypes.js';

export type { OnboardingRole };

export type KinloomUiPluginNavMinRole = 'public' | 'viewer' | 'editor' | 'admin';

export interface KinloomOnboardingContext {
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: KinloomSiteConfig;
  readonly baseUrl: string;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: ArchiveCapabilities;
  readonly role: OnboardingRole;
  readonly completedStepIds: ReadonlySet<string>;
}

export interface KinloomTutorialContext {
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: KinloomSiteConfig;
  readonly baseUrl: string;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: ArchiveCapabilities;
  readonly role: OnboardingRole;
}

export type KinloomOnboardingStepAction =
  | { readonly kind: 'route'; readonly to: string; readonly label: string }
  | { readonly kind: 'tutorial'; readonly chapterId: string; readonly label: string }
  | {
      readonly kind: 'callback';
      readonly label: string;
      readonly onActivate: (ctx: KinloomOnboardingContext) => void;
    };

export interface KinloomOnboardingStep {
  /** Globally unique stable identifier, namespaced as `<pluginId>:<step-slug>` (core uses `core:<role>:<slug>`). */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** Minimum role required to see this step. Defaults to `'viewer'`. */
  readonly minRole?: OnboardingRole;
  /** Restrict to exact roles instead of hierarchical minRole (e.g. `['admin']` or `['viewer']`). */
  readonly roles?: readonly OnboardingRole[];
  /** Sort order within the checklist. Core steps use 10..90; plugins default to 200. */
  readonly order?: number;
  /** Optional target route shortcut (shorthand when full `action` object is not needed). */
  readonly targetRoute?: string;
  /** Explicit action button descriptor; takes precedence over `targetRoute`. */
  readonly action?: KinloomOnboardingStepAction;
  /** Optional deep-link into an interactive tutorial chapter (#53). */
  readonly tutorialChapterId?: string;
  /** Optional predicate to hide a step when its prerequisite data is absent. */
  readonly isApplicable?: (ctx: KinloomOnboardingContext) => boolean;
  /** Optional pure predicate that marks the step completed automatically from live archive state. */
  readonly isComplete?: (ctx: KinloomOnboardingContext) => boolean;
}

export interface KinloomUiPluginRouteFooterLink {
  readonly label: string;
  /** When true, suppresses the core fallback link to a featured person's family stories section. */
  readonly replacesFeaturedStoriesFallback?: boolean | undefined;
}

export interface KinloomUiPluginRoutePrivateGateCopy {
  readonly description: string;
  readonly ctaLabel: string;
}

export interface KinloomUiPluginRoute {
  readonly path: string;
  /** Optional browser document title label for this route; falls back to `navLabel` when omitted. */
  readonly pageTitle?: string | undefined;
  readonly navLabel?: string | undefined;
  /** Prefix used to keep the top-bar nav pill active across nested sub-routes (for example '/recipes'). */
  readonly navMatchPrefix?: string | undefined;
  /** Optional short aria-hidden icon rendered next to navLabel. */
  readonly navIcon?: React.ReactNode | undefined;
  /** Optional numeric sort order among plugin nav items (ascending, ties preserve registration order). */
  readonly navOrder?: number | undefined;
  /** Optional minimum visibility role for showing this link in navigation chrome. Defaults to 'public'. */
  readonly navMinRole?: KinloomUiPluginNavMinRole | undefined;
  /** Optional declarative footer link rendered by KinloomFooter when the route is visible. */
  readonly footerLink?: KinloomUiPluginRouteFooterLink | undefined;
  /** Optional share-modal title override for this route. */
  readonly shareTitle?: string | undefined;
  /** Optional flag indicating whether this route supports Open Graph previews. */
  readonly ogPreviewable?: boolean | undefined;
  /** Optional private-archive sign-in gate copy for this route. */
  readonly privateGateCopy?: KinloomUiPluginRoutePrivateGateCopy | undefined;
  readonly component: React.ComponentType;
}

export interface KinloomUiPluginSlotContext {
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: KinloomSiteConfig;
  readonly baseUrl: string;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: ArchiveCapabilities;
  readonly person?: Person | undefined;
  readonly place?: Place | undefined;
  readonly narrative?: Narrative | undefined;
}

export type KinloomUiPluginSlotRenderer = (ctx: KinloomUiPluginSlotContext) => React.ReactNode;

export interface KinloomUiPluginSlots {
  readonly indexHero?: KinloomUiPluginSlotRenderer;
  /** Secondary widget shelf rendered on IndexPage below the people directory (preventing above-the-fold clutter and CLS). */
  readonly indexWidgets?: KinloomUiPluginSlotRenderer;
  readonly personDetail?: KinloomUiPluginSlotRenderer;
  /** Related-content panel rendered on PersonPage below PersonMediaSection (strictly deceased people only). */
  readonly personRelated?: KinloomUiPluginSlotRenderer;
  readonly narrativeHeader?: KinloomUiPluginSlotRenderer;
  readonly placeDetail?: KinloomUiPluginSlotRenderer;
  readonly sourceReaderFooter?: KinloomUiPluginSlotRenderer;
  readonly evidenceExtra?: KinloomUiPluginSlotRenderer;
  /** Persistent shell-level slot rendered as a sibling to routes (survives navigation). */
  readonly appShell?: KinloomUiPluginSlotRenderer;
  /** Optional inline slot inside the primary ExplorerTopBar navigation bar. */
  readonly topBarNav?: KinloomUiPluginSlotRenderer;
  /** Optional mobile menu item slot inside the ExplorerTopBar responsive Archive Menu. */
  readonly topBarMobileMenu?: KinloomUiPluginSlotRenderer;
  /** Optional signed-in member preferences slot inside the TopBarAccountMenu dropdown. */
  readonly topBarAccountPreferences?: KinloomUiPluginSlotRenderer;
  /** Optional inline slot inside the KinloomFooter navigation bar. */
  readonly footer?: KinloomUiPluginSlotRenderer;
  /** Admin-only settings slot rendered inside AdminSettingsShell alongside Core Application Settings. */
  readonly adminSettings?: KinloomUiPluginSlotRenderer;
}

export type KinloomUiPluginSlotName = keyof KinloomUiPluginSlots;

export interface KinloomMediaRendererProps {
  readonly media: MediaItem;
  readonly src: string;
}

export interface KinloomMediaRenderer {
  readonly match: (media: MediaItem) => boolean;
  readonly render: (props: KinloomMediaRendererProps) => React.ReactNode;
}

export interface KinloomUiPlugin {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly status?: PluginRuntimeStatus;
  readonly changelog?: readonly ChangelogEntry[];
  readonly documentation?: PluginDocumentation;
  /** Optional React provider wrapping the app shell so plugin slots share persistent state across routes. */
  readonly provider?: React.ComponentType<{ children: React.ReactNode }>;
  readonly routes?: readonly KinloomUiPluginRoute[];
  readonly slots?: KinloomUiPluginSlots;
  readonly mediaRenderers?: readonly KinloomMediaRenderer[];
  readonly entityEditForms?: Readonly<Partial<Record<EntityType, EntityEditFormEntry>>>;
  readonly entityCreateForms?: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>>;
  readonly onboardingSteps?: readonly KinloomOnboardingStep[];
  readonly getOnboardingSteps?: (ctx: KinloomOnboardingContext) => readonly KinloomOnboardingStep[];
  /** Static declarative tutorial chapters validated fail-fast at plugin startup. */
  readonly tutorialChapters?: readonly KinloomTutorialChapterInput[];
  /** Optional runtime resolver for chapters that depend on archive bundle or capabilities. */
  readonly getTutorialChapters?: (ctx: KinloomTutorialContext) => readonly KinloomTutorialChapterInput[];
  /** Optional declarative WebMCP tools contributed to the opt-in kinloom-webmcp-ui host. */
  readonly webMcpTools?: readonly KinloomWebMcpToolContribution[];
}

export type WelcomeGuideAuthState = 'invite-gate' | 'authenticated';

export type CalloutQuadrant =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right';

export type WelcomeGuideLocatorRole = 'button' | 'link' | 'heading' | 'textbox' | 'status';

export type WelcomeGuideTargetLocator =
  | {
      readonly kind: 'role';
      readonly role: WelcomeGuideLocatorRole;
      readonly name: string | RegExp;
      readonly index?: number | undefined;
    }
  | {
      readonly kind: 'css';
      readonly selector: string;
      readonly hasText?: string | RegExp | undefined;
      readonly index?: number | undefined;
    };

export type WelcomeGuideAction =
  | {
      readonly kind: 'fill';
      readonly locator: WelcomeGuideTargetLocator;
      readonly value: string;
    }
  | {
      readonly kind: 'click';
      readonly locator: WelcomeGuideTargetLocator;
    }
  | {
      readonly kind: 'waitFor';
      readonly locator: WelcomeGuideTargetLocator;
    }
  | {
      readonly kind: 'scrollIntoView';
      readonly locator: WelcomeGuideTargetLocator;
    };

export interface WelcomeGuideViewport {
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
}

export interface WelcomeGuideCalloutSpec {
  readonly number: number;
  readonly label: string;
  readonly detail: string;
  readonly locator: WelcomeGuideTargetLocator;
  readonly preferredQuadrant?: CalloutQuadrant | undefined;
  readonly optional?: boolean | undefined;
}

export interface WelcomeGuideScreenSpec {
  readonly id: string;
  readonly caption: string;
  readonly route: string;
  readonly authState: WelcomeGuideAuthState;
  readonly viewport: WelcomeGuideViewport;
  readonly waitFor: WelcomeGuideTargetLocator;
  readonly actions?: readonly WelcomeGuideAction[] | undefined;
  readonly callouts: readonly WelcomeGuideCalloutSpec[];
  readonly requiresBookPlugin?: boolean | undefined;
}

export interface WelcomeGuideStepSpec {
  readonly stepNumber: number;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly screens: readonly WelcomeGuideScreenSpec[];
}

export interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AnnotatedCalloutTarget {
  readonly number: number;
  readonly label: string;
  readonly detail: string;
  readonly box: BoundingBox;
  readonly preferredQuadrant?: CalloutQuadrant | undefined;
}

export interface PlannedCalloutGeometry {
  readonly target: AnnotatedCalloutTarget;
  readonly highlightBox: BoundingBox;
  readonly badgeCenter: { readonly x: number; readonly y: number };
  readonly badgeRadius: number;
  readonly arrowStart: { readonly x: number; readonly y: number };
  readonly arrowControl1: { readonly x: number; readonly y: number };
  readonly arrowControl2: { readonly x: number; readonly y: number };
  readonly arrowTip: { readonly x: number; readonly y: number };
  readonly arrowheadPoints: readonly { readonly x: number; readonly y: number }[];
}

export interface CapturedScreenArtifact {
  readonly id: string;
  readonly caption: string;
  readonly route: string;
  readonly authState: WelcomeGuideAuthState;
  readonly imageDataUri: string;
  readonly imageMimeType: 'image/png';
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly screenshotPath?: string | undefined;
  readonly callouts: readonly {
    readonly number: number;
    readonly label: string;
    readonly detail: string;
    readonly box: BoundingBox;
  }[];
}

export interface CapturedStepArtifact {
  readonly stepNumber: number;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly screens: readonly CapturedScreenArtifact[];
}

export interface WelcomeGuideStepFailure {
  readonly stepNumber: number;
  readonly stepId: string;
  readonly screenId: string;
  readonly reason: string;
}

export interface WelcomeGuideReport {
  readonly ok: boolean;
  readonly archiveTitle: string;
  readonly featuredPersonSlug: string;
  readonly featuredPersonName: string;
  readonly siteUrl: string | null;
  readonly steward: string | null;
  readonly stepsTotal: number;
  readonly stepsVerified: number;
  readonly screensVerified: number;
  readonly failedSteps: readonly WelcomeGuideStepFailure[];
  readonly consoleErrors: readonly string[];
  readonly livingLeaks: readonly string[];
  readonly htmlPath: string | null;
  readonly pdfPath: string | null;
  readonly reportPath: string | null;
  readonly pdfPages: number;
  readonly pdfBytes: number;
  readonly htmlBytes: number;
}

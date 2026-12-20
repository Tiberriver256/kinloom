export interface GuidePartMetadata {
  readonly kicker: string;
  readonly title: string;
  readonly fullTitle: string;
  readonly summary: string;
}

export interface AdminCoverTableRow {
  readonly section: string;
  readonly description: string;
}

export interface LegacyCapabilityDriftRule {
  readonly id: string;
  readonly pattern: RegExp;
  readonly reason: string;
}

export interface LegacyCapabilityDriftFinding {
  readonly ruleId: string;
  readonly match: string;
  readonly reason: string;
}

export declare const DEFAULT_OPTIONAL_FEATURE_LABEL: string;

export declare const PART_METADATA: Readonly<Record<1 | 2 | 3 | 4 | 5, GuidePartMetadata>>;

export declare const ADMIN_COVER_TABLE_ROWS: readonly AdminCoverTableRow[];

export declare const BANNED_LEGACY_CAPABILITY_RULES: readonly LegacyCapabilityDriftRule[];

export declare function findLegacyCapabilityDrift(text: string): LegacyCapabilityDriftFinding[];

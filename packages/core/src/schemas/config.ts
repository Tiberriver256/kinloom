import { z } from 'zod';
import { PronunciationSchema } from './entities.js';
import { SiteTutorialsConfigSchema } from './tutorials.js';

export {
  DEFAULT_ANCHOR_YEARS,
  DEFAULT_MIGRATION_ERAS,
  resolveDefaultBranchId,
} from './pureHelpers.js';

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected a 6-digit hex color such as #7A4612');

const CanonicalUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
    } catch {
      return false;
    }
  }, 'Canonical URL must use an http:// or https:// scheme');

export const SiteMetadataSchema = z.object({
  title: z.string().min(1),
  familyName: z.string().min(1),
  gedcomSourceName: z
    .string()
    .min(1)
    .regex(/^[A-Z0-9_]+$/, 'GEDCOM SOUR identifier must be uppercase alphanumeric with underscores'),
  description: z.string().optional(),
  canonicalUrl: CanonicalUrlSchema.optional(),
  footerCredit: z.string().default('Built with Kinloom'),
});

export const SiteThemeConfigSchema = z.object({
  accent: HexColorSchema.optional(),
  accentDark: HexColorSchema.optional(),
});

export const SiteBrandConfigSchema = z.object({
  siteName: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  subtitle: z.string().min(1).optional(),
  metadataLine: z.string().min(1).optional(),
  accent: HexColorSchema.optional(),
  surface: z.enum(['parchment', 'navy']).default('parchment'),
  themeColorLight: HexColorSchema.default('#F5EFE2'),
  themeColorDark: HexColorSchema.default('#171614'),
  ogImage: z.string().min(1).optional(),
  ogImageAlt: z.string().min(1).optional(),
  markSvg: z.string().min(1).optional(),
  vignetteImage: z.string().min(1).optional(),
  showFooterCredit: z.boolean().default(false),
  dynamicOg: z.boolean().default(false),
});

export const BranchConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  surnames: z.array(z.string().min(1)).default([]),
  lineageGroups: z.array(z.string().min(1)).default([]),
  supportsDirectMode: z.boolean().default(true),
});

export const LineageSectionConfigSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  lineageGroups: z.array(z.string().min(1)).default([]),
  branchId: z.string().optional(),
});

export const FeaturedKinshipPairSchema = z.object({
  fromId: z.string().min(1),
  toId: z.string().min(1),
  label: z.string().min(1),
  note: z.string().optional(),
});

export const MigrationEraConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  color: HexColorSchema.optional(),
  minLat: z.number().min(-90).max(90).optional(),
  maxLat: z.number().min(-90).max(90).optional(),
  minLng: z.number().min(-180).max(180).optional(),
  maxLng: z.number().min(-180).max(180).optional(),
  startYear: z.number().int().optional(),
  endYear: z.number().int().optional(),
});

export const MapDefaultsConfigSchema = z.object({
  centerLat: z.number().min(-90).max(90).default(38.5),
  centerLng: z.number().min(-180).max(180).default(-96.0),
  zoom: z.number().min(1).max(18).default(4),
  minSpanDeg: z.number().positive().default(1.2),
});

export const AnchorYearConfigSchema = z.object({
  year: z.number().int(),
  label: z.string().min(1),
});

export const PrivacyConfigSchema = z.object({
  livingCutoffYears: z.number().int().min(1).max(150).default(101),
  referenceYear: z.number().int().min(1900).max(2200).optional(),
  privateModeShowsBirthYear: z.boolean().default(true),
  privateModeShowsBirthDate: z.boolean().default(false),
  stripLivingPortraits: z.boolean().default(true),
  stripLivingResidenceSpans: z.boolean().default(true),
  markGedcomLivingConfidential: z.boolean().default(true),
});

export const WikiConfigSchema = z.object({
  allowTalk: z.boolean().default(true),
  allowWatchlists: z.boolean().default(false),
  maxUploadBytes: z
    .number()
    .int()
    .positive()
    .default(15 * 1024 * 1024),
});

export const BOOK_SEQUENCING_STRATEGIES = ['legacy-sections', 'progenitor', 'hourglass'] as const;
export const BookSequencingStrategySchema = z.enum(BOOK_SEQUENCING_STRATEGIES);

export const BOOK_NUMBERING_MODES = ['sequential', 'ngsq-modified-register'] as const;
export const BookNumberingModeSchema = z.enum(BOOK_NUMBERING_MODES);

export const BookAnchorConfigSchema = z.object({
  primaryPersonId: z.string().min(1).optional(),
  partnerPersonId: z.string().min(1).optional(),
});

export const BookAlliedTrackConfigSchema = z.object({
  id: z.string().min(1),
  prefix: z
    .string()
    .min(1)
    .regex(/^[A-Z][A-Z0-9]*-?$/, 'Track prefix must be uppercase alphanumeric with optional trailing dash'),
  label: z.string().min(1),
  subtitle: z.string().optional(),
  rootPersonId: z.string().min(1).optional(),
  branchId: z.string().min(1).optional(),
  lineageGroups: z.array(z.string().min(1)).default([]),
});

export const BookAlliedLinesConfigSchema = z.object({
  mode: z.enum(['auto', 'explicit']).default('auto'),
  tracks: z.array(BookAlliedTrackConfigSchema).default([]),
});

export const BookVolumesConfigSchema = z.object({
  targetPagesPortrait: z.number().int().min(40).max(800).optional(),
  maxPagesPortrait: z.number().int().min(60).max(1000).optional(),
  targetPagesLandscape: z.number().int().min(40).max(800).optional(),
  maxPagesLandscape: z.number().int().min(60).max(1000).optional(),
  minContinuationPages: z.number().int().min(10).max(400).optional(),
});

export const BookConfigSchema = z.object({
  strategy: BookSequencingStrategySchema.optional(),
  numbering: BookNumberingModeSchema.optional(),
  ledgerPath: z.string().min(1).optional(),
  anchor: BookAnchorConfigSchema.optional(),
  modernQuickFinderPersonId: z.string().min(1).optional(),
  alliedLines: BookAlliedLinesConfigSchema.optional(),
  volumes: BookVolumesConfigSchema.optional(),
});

export const KinloomSiteConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  site: SiteMetadataSchema,
  theme: SiteThemeConfigSchema.optional(),
  brand: SiteBrandConfigSchema.optional(),
  defaultBranchId: z.string().min(1).optional(),
  focalPersonId: z.string().min(1).optional(),
  branches: z.array(BranchConfigSchema).default([]),
  lineageSections: z.array(LineageSectionConfigSchema).default([]),
  featuredDocumentId: z.string().min(1).optional(),
  featuredKinshipPairs: z.array(FeaturedKinshipPairSchema).default([]),
  migrationEras: z.array(MigrationEraConfigSchema).default([]),
  mapDefaults: MapDefaultsConfigSchema.prefault({}),
  anchorYears: z.array(AnchorYearConfigSchema).optional(),
  privacy: PrivacyConfigSchema.prefault({}),
  wiki: WikiConfigSchema.optional(),
  book: BookConfigSchema.optional(),
  tutorials: SiteTutorialsConfigSchema.optional(),
  pronunciations: z.record(z.string(), PronunciationSchema).optional(),
  plugins: z.array(z.string().min(1)).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

export type SiteMetadata = z.infer<typeof SiteMetadataSchema>;
export type SiteThemeConfig = z.infer<typeof SiteThemeConfigSchema>;
export type SiteBrandConfig = z.infer<typeof SiteBrandConfigSchema>;
export type BranchConfig = z.infer<typeof BranchConfigSchema>;
export type LineageSectionConfig = z.infer<typeof LineageSectionConfigSchema>;
export type FeaturedKinshipPair = z.infer<typeof FeaturedKinshipPairSchema>;
export type MigrationEraConfig = z.infer<typeof MigrationEraConfigSchema>;
export type MapDefaultsConfig = z.infer<typeof MapDefaultsConfigSchema>;
export type AnchorYearConfig = z.infer<typeof AnchorYearConfigSchema>;
export type PrivacyConfig = z.infer<typeof PrivacyConfigSchema>;
export type WikiConfig = z.infer<typeof WikiConfigSchema>;
export type BookSequencingStrategy = z.infer<typeof BookSequencingStrategySchema>;
export type BookNumberingMode = z.infer<typeof BookNumberingModeSchema>;
export type BookAnchorConfig = z.infer<typeof BookAnchorConfigSchema>;
export type BookAlliedTrackConfig = z.infer<typeof BookAlliedTrackConfigSchema>;
export type BookAlliedLinesConfig = z.infer<typeof BookAlliedLinesConfigSchema>;
export type BookVolumesConfig = z.infer<typeof BookVolumesConfigSchema>;
export type BookConfig = z.infer<typeof BookConfigSchema>;
export type KinloomSiteConfig = z.infer<typeof KinloomSiteConfigSchema>;
export type KinloomSiteConfigInput = z.input<typeof KinloomSiteConfigSchema>;

export function parseKinloomConfig(input: unknown): KinloomSiteConfig {
  return KinloomSiteConfigSchema.parse(input);
}

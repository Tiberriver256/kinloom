import { performance } from 'node:perf_hooks';
import { validateNarrativeCitations } from '@kinloom/core';
import {
  discoverSiteCliPlugins,
  type ExecutedPluginCheckResult,
  type KinloomVerifyCheckContext,
  resolvePluginCommands,
  runRegisteredCheck,
} from '../../plugins.js';
import { createPronunciationVerifyCheck } from './pronunciation-checks.js';
import {
  analyzeTreeHygiene,
  diffTreeHygieneWarnings,
  formatAuditHygieneWarningMessage,
  TREE_HYGIENE_CATEGORIES,
  type TreeHygieneCategory,
  type TreeHygieneSummary,
  type TreeHygieneWarning,
} from './tree-hygiene.js';
import {
  checkBrandkitManifest,
  extractExternalAssetHost,
  scanExternalMediaUrls,
  scanTrackedBinaryMedia,
} from './verify/assetChecks.js';
import {
  checkDuplicateEntityIds,
  checkUnknownYamlKeys,
  findDuplicateResidenceSpans,
  formatUnknownYamlKeyError,
  runDualCompileCheck,
  runDualCompileCheckWithArtifacts,
  scanPublicLivingNames,
  scanYamlFilesForSsns,
  validatePlaceCoordinates,
} from './verify/checks.js';
import { checkExtensionThemeTokens, scanCssForHardcodedColors } from './verify/extensionThemeTokens.js';
import { loadVerifyArchive } from './verify/loader.js';
import { findDuplicateNormalizedMediaFiles, verifyMediaFilesOnDisk } from './verify/mediaCheck.js';
import {
  buildVerifyErrorReport,
  collectVerifyDiagnostics,
  formatVerifyErrorText,
  formatVerifyTextReport,
} from './verify/report.js';
import type { VerifyCitationsResult, VerifyCommandOptions, VerifyCommandResult } from './verify/types.js';

export { VERIFY_HELP } from './help.js';
export type {
  VerifyBrandkitManifestResult,
  VerifyCitationsResult,
  VerifyCommandOptions,
  VerifyCommandResult,
  VerifyCompileResult,
  VerifyDuplicateIdsResult,
  VerifyDuplicateMediaFile,
  VerifyDuplicateMediaHash,
  VerifyErrorCode,
  VerifyErrorReport,
  VerifyExtensionColorHit,
  VerifyExtensionThemeTokensResult,
  VerifyExternalMediaHit,
  VerifyExternalMediaResult,
  VerifyInvalidPlace,
  VerifyLivingNamesResult,
  VerifyMediaFormatMismatch,
  VerifyMediaResult,
  VerifyMissingMediaFile,
  VerifyPlacesResult,
  VerifySsnHit,
  VerifySsnResult,
  VerifyTrackedBinaryExtension,
  VerifyTrackedMediaFile,
  VerifyTrackedMediaResult,
  VerifyUnknownKeyHit,
  VerifyUnknownKeysResult,
} from './verify/types.js';
export {
  analyzeTreeHygiene,
  buildVerifyErrorReport,
  checkBrandkitManifest,
  checkDuplicateEntityIds,
  checkExtensionThemeTokens,
  checkUnknownYamlKeys,
  diffTreeHygieneWarnings,
  extractExternalAssetHost,
  findDuplicateNormalizedMediaFiles,
  findDuplicateResidenceSpans,
  formatAuditHygieneWarningMessage,
  formatUnknownYamlKeyError,
  formatVerifyErrorText,
  formatVerifyTextReport,
  runDualCompileCheck,
  scanCssForHardcodedColors,
  scanExternalMediaUrls,
  scanPublicLivingNames,
  scanTrackedBinaryMedia,
  scanYamlFilesForSsns,
  TREE_HYGIENE_CATEGORIES,
  type TreeHygieneCategory,
  type TreeHygieneSummary,
  type TreeHygieneWarning,
  validatePlaceCoordinates,
  verifyMediaFilesOnDisk,
};

export async function runVerifyCommand(options: VerifyCommandOptions = {}): Promise<VerifyCommandResult> {
  const t0 = performance.now();
  const archive = await loadVerifyArchive(options.repoDir);
  const { repoDir, dataDir, siteConfig, people, events, places, sources, kinship, media, narratives } =
    archive;

  // 0. Reject duplicate entity IDs and unknown top-level YAML keys across all 6 entity collections.
  const duplicateIdsCheck = checkDuplicateEntityIds(archive);
  const unknownKeysCheck = checkUnknownYamlKeys(archive.yamlTexts, archive.parsedYamlCollections);

  // 1. Validate narrative inline citations against known source and media IDs.
  const sourceIds = new Set<string>();
  for (const src of sources) {
    sourceIds.add(src.id);
  }
  const mediaIds = new Set<string>();
  for (const item of media) {
    mediaIds.add(item.id);
  }
  const citationErrors = validateNarrativeCitations(narratives, sourceIds, mediaIds);
  const citations: VerifyCitationsResult = {
    ok: citationErrors.length === 0,
    narrativesChecked: narratives.length,
    errors: citationErrors,
  };

  // 2. Validate place coordinates.
  const placesCheck = validatePlaceCoordinates(places);

  // 3. Scan every data/*.yaml file for SSN patterns.
  const ssnCheck = scanYamlFilesForSsns(archive.yamlTexts);

  // 4. Run dual-mode compilation (private and public) via @kinloom/core.
  //    Input entities were just schema-validated by loadVerifyArchive and placesCheck validates coordinate bounds.
  const {
    result: compileCheck,
    publicNarratives,
    publicMedia,
    publicLivingIds,
    publicLivingNameMatcher,
  } = runDualCompileCheckWithArtifacts(archive, {
    skipBundleRevalidation: placesCheck.ok,
  });

  // 5. Verify every media.yaml file path exists on disk under archive-media/ or media/.
  const mediaCheck = verifyMediaFilesOnDisk(repoDir, media);

  // 6. Living names on text that public export keeps (reusing already-scrubbed public narratives, media,
  //    living classification, and compiled living-name matcher).
  const livingNames = scanPublicLivingNames({
    people,
    events,
    sources,
    media,
    narratives,
    privacy: siteConfig.privacy,
    precomputedPublicNarratives: publicNarratives,
    precomputedPublicMedia: publicMedia ?? [],
    precomputedLivingIds: publicLivingIds,
    precomputedLivingNameMatcher: publicLivingNameMatcher,
  });

  // 7. Non-breaking tree-hygiene diagnostics (fail only when --strict-hygiene is enabled).
  const strictHygiene = Boolean(options.strictHygiene);
  const strictPronunciation = Boolean(options.strictPronunciation);
  const strictExternalMedia = Boolean(options.strictExternalMedia);
  const strictTrackedMedia = Boolean(options.strictTrackedMedia);
  const strictBrandkit = Boolean(options.strictBrandkit);
  const strictExtensionCss = Boolean(options.strictExtensionCss);
  const hygiene = analyzeTreeHygiene({ people, events, kinship });

  // 8. Built-in pronunciation check + site plugin verifyChecks.
  const verifyCheckCtx: KinloomVerifyCheckContext = {
    repoDir,
    dataDir,
    siteConfig,
    people,
    events,
    places,
    sources,
    kinship,
    media,
    narratives,
    strictHygiene,
    strictPronunciation,
  };
  const pronunciationCheck = await runRegisteredCheck(
    'builtin',
    createPronunciationVerifyCheck(),
    verifyCheckCtx
  );

  // 9. External media/audio URL CSP check (warnings by default; fail with --strict-external-media or --strict).
  const externalMedia = scanExternalMediaUrls(archive);

  // 10. Tracked Git binary audio/video check (warnings by default; fail with --strict-tracked-media or --strict).
  const trackedMedia = scanTrackedBinaryMedia(repoDir);

  // 11. Brandkit manifest and asset drift check (warnings by default; fail with --strict-brandkit or --strict).
  const brandkitManifest = checkBrandkitManifest(repoDir, siteConfig);

  // 12. Extension stylesheet theme-token check (warnings by default; fail with --strict-extension-css or --strict).
  const extensionThemeTokens = checkExtensionThemeTokens(repoDir);

  let pluginDiscoveryWarnings: string[] = [];
  let resolvedPluginVerifyChecks = resolvePluginCommands(options.plugins ?? []);
  if (options.plugins === undefined) {
    const discovered = await discoverSiteCliPlugins(repoDir);
    resolvedPluginVerifyChecks = resolvePluginCommands(discovered.plugins);
    pluginDiscoveryWarnings = discovered.warnings;
  }
  const pluginChecks: ExecutedPluginCheckResult[] = [];
  for (const reg of resolvedPluginVerifyChecks.verifyChecks) {
    pluginChecks.push(await runRegisteredCheck(reg.pluginId, reg.check, verifyCheckCtx));
  }

  const { warnings, errors } = collectVerifyDiagnostics({
    duplicateIds: duplicateIdsCheck,
    unknownKeys: unknownKeysCheck,
    citations,
    places: placesCheck,
    ssn: ssnCheck,
    compile: compileCheck,
    media: mediaCheck,
    livingNames,
    hygiene,
    pronunciation: pronunciationCheck,
    externalMedia,
    trackedMedia,
    brandkitManifest,
    extensionThemeTokens,
    pluginDiscoveryWarnings,
    pluginChecks,
    strictHygiene,
    strictPronunciation,
    strictExternalMedia,
    strictTrackedMedia,
    strictBrandkit,
    strictExtensionCss,
  });

  const durationMs = Math.round(performance.now() - t0);
  const baseReport: Omit<VerifyCommandResult, 'rendered'> = {
    ok: errors.length === 0,
    repo: repoDir,
    duration_ms: durationMs,
    strictHygiene,
    strictPronunciation,
    strictExternalMedia,
    strictTrackedMedia,
    strictBrandkit,
    strictExtensionCss,
    checks: {
      duplicateIds: duplicateIdsCheck,
      unknownKeys: unknownKeysCheck,
      citations,
      places: placesCheck,
      ssn: ssnCheck,
      compile: compileCheck,
      media: mediaCheck,
      livingNames,
      pronunciation: pronunciationCheck,
      externalMedia,
      trackedMedia,
      brandkitManifest,
      extensionThemeTokens,
    },
    pluginChecks,
    hygiene,
    warnings,
    errors,
  };

  const rendered = options.json
    ? `${JSON.stringify(baseReport, null, 2)}\n`
    : formatVerifyTextReport(baseReport);

  return {
    ...baseReport,
    rendered,
  };
}

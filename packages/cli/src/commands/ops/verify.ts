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
import { analyzePortraitMediaHygiene } from './shared/portraitMediaAudit.js';
import { analyzeTreeHygiene } from './treeHygiene/checks.js';
import { diffTreeHygieneWarnings, formatAuditHygieneWarningMessage } from './treeHygiene/diff.js';
import {
  TREE_HYGIENE_CATEGORIES,
  type TreeHygieneCategory,
  type TreeHygieneSummary,
  type TreeHygieneWarning,
} from './treeHygiene/types.js';
import {
  checkBrandkitManifest,
  extractExternalAssetHost,
  scanExternalMediaUrls,
  scanTrackedBinaryMedia,
  scanTrackedBinaryMediaAsync,
} from './verify/assetChecks.js';
import {
  type BaseDiffFinding,
  type BaseDiffFindingKind,
  type BaseDiffSeverity,
  formatBaseDiffReportLine,
  type RunBaseMonotonicCheckOptions,
  runBaseMonotonicCheck,
  type VerifyBaseDiffResult,
} from './verify/baseDiffCheck.js';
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
import {
  checkMediaLifespan,
  findDuplicateNormalizedMediaFiles,
  formatMediaLifespanWarning,
  verifyMediaFilesOnDisk,
  verifyMediaFilesOnDiskAsync,
} from './verify/mediaCheck.js';
import {
  buildVerifyErrorReport,
  collectVerifyDiagnostics,
  formatVerifyErrorText,
  formatVerifyTextReport,
} from './verify/report.js';
import type {
  VerifyCommandOptions as BaseVerifyCommandOptions,
  VerifyCommandResult as BaseVerifyCommandResult,
  VerifyCitationsResult,
} from './verify/types.js';

export interface VerifyCommandOptions extends BaseVerifyCommandOptions {
  base?: string | undefined;
  allowDeletions?: boolean | undefined;
}

export interface VerifyCommandResult extends Omit<BaseVerifyCommandResult, 'checks'> {
  base?: string | undefined;
  allowDeletions?: boolean | undefined;
  checks: BaseVerifyCommandResult['checks'] & {
    baseDiff?: VerifyBaseDiffResult | undefined;
  };
}

export { VERIFY_HELP } from './help.js';
export type {
  VerifyBrandkitManifestResult,
  VerifyCitationsResult,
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
  VerifyMediaLifespanFinding,
  VerifyMediaResult,
  VerifyMissingMediaFile,
  VerifyPlacesResult,
  VerifyPortraitMediaResult,
  VerifySsnHit,
  VerifySsnResult,
  VerifyTrackedBinaryExtension,
  VerifyTrackedMediaFile,
  VerifyTrackedMediaResult,
  VerifyUnknownKeyHit,
  VerifyUnknownKeysResult,
} from './verify/types.js';
export type {
  BaseDiffFinding,
  BaseDiffFindingKind,
  BaseDiffSeverity,
  RunBaseMonotonicCheckOptions,
  VerifyBaseDiffResult,
};
export {
  analyzeTreeHygiene,
  buildVerifyErrorReport,
  checkBrandkitManifest,
  checkDuplicateEntityIds,
  checkExtensionThemeTokens,
  checkMediaLifespan,
  checkUnknownYamlKeys,
  diffTreeHygieneWarnings,
  extractExternalAssetHost,
  findDuplicateNormalizedMediaFiles,
  findDuplicateResidenceSpans,
  formatAuditHygieneWarningMessage,
  formatMediaLifespanWarning,
  formatUnknownYamlKeyError,
  formatVerifyErrorText,
  formatVerifyTextReport,
  runBaseMonotonicCheck,
  runDualCompileCheck,
  scanCssForHardcodedColors,
  scanExternalMediaUrls,
  scanPublicLivingNames,
  scanTrackedBinaryMedia,
  scanTrackedBinaryMediaAsync,
  scanYamlFilesForSsns,
  TREE_HYGIENE_CATEGORIES,
  type TreeHygieneCategory,
  type TreeHygieneSummary,
  type TreeHygieneWarning,
  validatePlaceCoordinates,
  verifyMediaFilesOnDisk,
  verifyMediaFilesOnDiskAsync,
};

export async function runVerifyCommand(options: VerifyCommandOptions = {}): Promise<VerifyCommandResult> {
  const t0 = performance.now();
  const archive = await loadVerifyArchive(options.repoDir);
  const { repoDir, dataDir, siteConfig, people, events, places, sources, kinship, media, narratives } =
    archive;

  // Kick off independent I/O-bound checks immediately so they overlap with synchronous CPU work.
  const mediaCheckPromise = verifyMediaFilesOnDiskAsync(repoDir, media);
  const trackedMediaPromise = scanTrackedBinaryMediaAsync(repoDir);
  const discoveredPluginsPromise =
    options.plugins === undefined ? discoverSiteCliPlugins(repoDir) : Promise.resolve(null);

  // Prevent unhandled rejection warnings if a synchronous check throws before Promise.all awaits these.
  const backgroundPromises: readonly Promise<unknown>[] = [
    mediaCheckPromise,
    trackedMediaPromise,
    discoveredPluginsPromise,
  ];
  for (const promise of backgroundPromises) {
    promise.catch(() => {});
  }

  let duplicateIdsCheck: ReturnType<typeof checkDuplicateEntityIds>;
  let unknownKeysCheck: ReturnType<typeof checkUnknownYamlKeys>;
  let citations: VerifyCitationsResult;
  let placesCheck: ReturnType<typeof validatePlaceCoordinates>;
  let ssnCheck: ReturnType<typeof scanYamlFilesForSsns>;
  let compileCheck: ReturnType<typeof runDualCompileCheckWithArtifacts>['result'];
  let mediaCheck: Awaited<typeof mediaCheckPromise>;
  let livingNames: ReturnType<typeof scanPublicLivingNames>;
  let hygiene: ReturnType<typeof analyzeTreeHygiene>;
  let pronunciationCheck: ExecutedPluginCheckResult;
  let externalMedia: ReturnType<typeof scanExternalMediaUrls>;
  let trackedMedia: Awaited<typeof trackedMediaPromise>;
  let brandkitManifest: ReturnType<typeof checkBrandkitManifest>;
  let extensionThemeTokens: ReturnType<typeof checkExtensionThemeTokens>;
  let portraitMedia: ReturnType<typeof analyzePortraitMediaHygiene>;
  let pluginDiscoveryWarnings: string[] = [];
  let pluginChecks: ExecutedPluginCheckResult[];

  const strictHygiene = Boolean(options.strictHygiene);
  const strictPronunciation = Boolean(options.strictPronunciation);
  const strictExternalMedia = Boolean(options.strictExternalMedia);
  const strictTrackedMedia = Boolean(options.strictTrackedMedia);
  const strictBrandkit = Boolean(options.strictBrandkit);
  const strictExtensionCss = Boolean(options.strictExtensionCss);
  const strictPortraitMedia = Boolean(options.strictPortraitMedia);

  try {
    // 0. Reject duplicate entity IDs and unknown top-level YAML keys across all 6 entity collections.
    duplicateIdsCheck = checkDuplicateEntityIds(archive);
    unknownKeysCheck = checkUnknownYamlKeys(archive.yamlTexts, archive.parsedYamlCollections);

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
    citations = {
      ok: citationErrors.length === 0,
      narrativesChecked: narratives.length,
      errors: citationErrors,
    };

    // 2. Validate place coordinates.
    placesCheck = validatePlaceCoordinates(places);

    // 3. Scan every data/*.yaml file for SSN patterns.
    ssnCheck = scanYamlFilesForSsns(archive.yamlTexts);

    // 4. Run dual-mode compilation (private and public) via @kinloom/core.
    //    Input entities were just schema-validated by loadVerifyArchive and placesCheck validates coordinate bounds.
    const {
      result: dualCompileResult,
      privateBundle,
      publicNarratives,
      publicMedia,
      publicLivingIds,
      publicLivingNameMatcher,
    } = runDualCompileCheckWithArtifacts(archive, {
      skipBundleRevalidation: placesCheck.ok,
    });
    compileCheck = dualCompileResult;

    // 6. Living names on text that public export keeps (reusing already-scrubbed public narratives, media,
    //    living classification, and compiled living-name matcher).
    livingNames = scanPublicLivingNames({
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
    hygiene = analyzeTreeHygiene({ people, events, kinship });

    // 9. External media/audio URL CSP check (warnings by default; fail with --strict-external-media or --strict).
    externalMedia = scanExternalMediaUrls(archive);

    // 11. Brandkit manifest and asset drift check (warnings by default; fail with --strict-brandkit or --strict).
    brandkitManifest = checkBrandkitManifest(repoDir, siteConfig);

    // 12. Extension stylesheet theme-token check (warnings by default; fail with --strict-extension-css or --strict).
    extensionThemeTokens = checkExtensionThemeTokens(repoDir);

    // 15. Deterministic portrait & media hygiene check (errors fail always; warnings fail with --strict-portrait-media or --strict).
    portraitMedia = analyzePortraitMediaHygiene({
      people,
      media,
      kinship,
      sources,
      events,
      narratives,
      privacy: siteConfig.privacy,
      precomputedLivingIds: publicLivingIds,
    });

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
    let pronunciationsYamlText: string | null = null;
    for (let i = 0; i < archive.yamlTexts.length; i += 1) {
      const entry = archive.yamlTexts[i];
      if (entry && (entry.name === 'data/pronunciations.yaml' || entry.name === 'pronunciations.yaml')) {
        pronunciationsYamlText = entry.content;
        break;
      }
    }
    const pronunciationCheckPromise = runRegisteredCheck(
      'builtin',
      createPronunciationVerifyCheck({
        pronunciationsYamlText,
        livingIds: publicLivingIds,
      }),
      verifyCheckCtx
    );

    // 5, 8, 10, & plugin discovery: await all background I/O checks together.
    let discoveredPlugins: Awaited<typeof discoveredPluginsPromise>;
    [mediaCheck, trackedMedia, pronunciationCheck, discoveredPlugins] = await Promise.all([
      mediaCheckPromise,
      trackedMediaPromise,
      pronunciationCheckPromise,
      discoveredPluginsPromise,
    ]);
    mediaCheck = {
      ...mediaCheck,
      lifespanFindings: checkMediaLifespan(privateBundle),
    };

    let resolvedPluginVerifyChecks = resolvePluginCommands(options.plugins ?? []);
    if (discoveredPlugins !== null) {
      resolvedPluginVerifyChecks = resolvePluginCommands(discoveredPlugins.plugins);
      pluginDiscoveryWarnings = discoveredPlugins.warnings;
    }

    pluginChecks = await Promise.all(
      resolvedPluginVerifyChecks.verifyChecks.map((reg) =>
        runRegisteredCheck(reg.pluginId, reg.check, verifyCheckCtx)
      )
    );
  } catch (error) {
    await Promise.allSettled(backgroundPromises);
    throw error;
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
    portraitMedia,
    pluginDiscoveryWarnings,
    pluginChecks,
    strictHygiene,
    strictPronunciation,
    strictExternalMedia,
    strictTrackedMedia,
    strictBrandkit,
    strictExtensionCss,
    strictPortraitMedia,
  });

  const allowDeletions = Boolean(options.allowDeletions);
  const baseDiff =
    options.base !== undefined ? runBaseMonotonicCheck(repoDir, options.base, { allowDeletions }) : undefined;

  if (baseDiff) {
    for (const warning of baseDiff.warnings) {
      warnings.push(`[base-diff] ${warning}`);
    }
    for (const error of baseDiff.errors) {
      errors.push(`base-diff: ${error}`);
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  const baseReport: Omit<VerifyCommandResult, 'rendered'> = {
    ok: errors.length === 0,
    repo: repoDir,
    duration_ms: durationMs,
    ...(baseDiff ? { base: baseDiff.baseRef, allowDeletions } : {}),
    strictHygiene,
    strictPronunciation,
    strictExternalMedia,
    strictTrackedMedia,
    strictBrandkit,
    strictExtensionCss,
    strictPortraitMedia,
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
      portraitMedia,
      ...(baseDiff ? { baseDiff } : {}),
    },
    pluginChecks,
    hygiene,
    warnings,
    errors,
  };

  const rendered = options.json
    ? `${JSON.stringify(baseReport, null, 2)}\n`
    : baseDiff
      ? formatVerifyTextReport(baseReport).replace(
          /^( {2}15\. Portrait & media hygiene:[^\n]*)/m,
          `$1\n${formatBaseDiffReportLine(baseDiff)}`
        )
      : formatVerifyTextReport(baseReport);

  return {
    ...baseReport,
    rendered,
  };
}

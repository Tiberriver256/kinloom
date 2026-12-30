import { formatDuplicateEntityIdError } from '@kinloom/core';
import { ZodError } from 'zod';
import { CliValidationError } from '../../../errors.js';
import type { ExecutedPluginCheckResult } from '../../../plugins.js';
import { ArchiveLoadError, type ArchiveLoadIssue } from '../../dataFiles.js';
import { TREE_HYGIENE_CATEGORIES, type TreeHygieneSummary } from '../treeHygiene/types.js';
import { formatUnknownYamlKeyError } from './checks.js';
import { formatMediaLifespanWarning } from './mediaCheck.js';
import type {
  VerifyBrandkitManifestResult,
  VerifyCitationsResult,
  VerifyCommandResult,
  VerifyCompileResult,
  VerifyDuplicateIdsResult,
  VerifyErrorCode,
  VerifyErrorReport,
  VerifyExtensionThemeTokensResult,
  VerifyExternalMediaResult,
  VerifyLivingNamesResult,
  VerifyMediaResult,
  VerifyPlacesResult,
  VerifyPortraitMediaResult,
  VerifySsnResult,
  VerifyTrackedMediaResult,
  VerifyUnknownKeysResult,
} from './types.js';

export function collectVerifyDiagnostics(input: {
  duplicateIds: VerifyDuplicateIdsResult;
  unknownKeys: VerifyUnknownKeysResult;
  citations: VerifyCitationsResult;
  places: VerifyPlacesResult;
  ssn: VerifySsnResult;
  compile: VerifyCompileResult;
  media: VerifyMediaResult;
  livingNames: VerifyLivingNamesResult;
  hygiene: TreeHygieneSummary;
  pronunciation: ExecutedPluginCheckResult;
  externalMedia: VerifyExternalMediaResult;
  trackedMedia: VerifyTrackedMediaResult;
  brandkitManifest: VerifyBrandkitManifestResult;
  extensionThemeTokens: VerifyExtensionThemeTokensResult;
  portraitMedia: VerifyPortraitMediaResult;
  pluginDiscoveryWarnings: readonly string[];
  pluginChecks: readonly ExecutedPluginCheckResult[];
  strictHygiene: boolean;
  strictPronunciation: boolean;
  strictExternalMedia: boolean;
  strictTrackedMedia: boolean;
  strictBrandkit: boolean;
  strictExtensionCss: boolean;
  strictPortraitMedia: boolean;
}): { warnings: string[]; errors: string[] } {
  const warnings = [
    ...input.hygiene.warnings.map((warning) => `[${warning.category}] ${warning.message}`),
    ...(input.media.duplicateHashes ?? []).map(
      (dup) =>
        `[duplicate-sha256] ${dup.files.join(', ')} (${dup.mediaIds.join(', ')}) share identical SHA-256 ${dup.sha256.slice(0, 12)} (${dup.byteSize} bytes).`
    ),
    ...(input.media.lifespanFindings ?? []).map((finding) => formatMediaLifespanWarning(finding)),
    ...input.pronunciation.warnings.map((w) => `[pronunciation] ${w}`),
    ...input.externalMedia.hits.map(
      (hit) =>
        `[external-media] ${hit.file} (${hit.entityId}) ${hit.field} points to external host '${hit.host}' (${hit.url}); self-host under /media/ to satisfy 'self' CSP.`
    ),
    ...input.trackedMedia.files.map(
      (file) =>
        `[tracked-media] ${file.path} (${file.extension}) is tracked in Git; host audio/video binaries in R2 instead of committing them.`
    ),
    ...input.brandkitManifest.warnings.map((w) => `[brandkit-manifest] ${w}`),
    ...input.extensionThemeTokens.hits.map(
      (hit) =>
        `[extension-theme-tokens] ${hit.file}:${hit.line} uses hardcoded color '${hit.literal}'; use @kinloom/tokens CSS variables (e.g. var(--bg-primary), var(--text-primary)) or add /* kinloom-allow-color */ for intentional media backdrops.`
    ),
    ...input.portraitMedia.warnings.map((w) => `[portrait-media:${w.category}] ${w.message}`),
    ...input.pluginDiscoveryWarnings.map((w) => `[plugin] ${w}`),
    ...input.pluginChecks.flatMap((pc) => pc.warnings.map((w) => `[plugin:${pc.id}] ${w}`)),
  ];

  const errors: string[] = [
    ...input.duplicateIds.duplicates.map((dup) => `duplicate-id: ${formatDuplicateEntityIdError(dup)}`),
    ...input.unknownKeys.hits.map((hit) => `unknown-key: ${formatUnknownYamlKeyError(hit)}`),
    ...input.citations.errors.map((e) => `citations: ${e}`),
    ...input.places.invalidPlaces.map((p) => `places: '${p.id}' ${p.reason}`),
    ...input.ssn.hits.map((h) => `ssn: ${h.file}:${h.line} matched '${h.match}'`),
    ...input.compile.privateReviewFlags.map((f) => `compile(private): review flag: ${f}`),
    ...input.compile.publicReviewFlags.map((f) => `compile(public): review flag: ${f}`),
    ...input.compile.privateLivingLeaks.map((l) => `compile(private): living leak: ${l}`),
    ...input.compile.publicLivingLeaks.map((l) => `compile(public): living leak: ${l}`),
    ...input.compile.duplicateResidenceSpans.map((d) => `compile: duplicate residence_span: ${d}`),
    ...input.media.missingFiles.map((m) => `media: '${m.id}' (${m.file}) ${m.reason} at ${m.expectedPath}`),
    ...input.media.duplicateFiles.map(
      (dup) =>
        `media: duplicate file '${dup.file}' on ${dup.mediaIds.join(', ')}. Run 'kinloom media dedupe' to preview a safe merge plan (pass '--apply' to write).`
    ),
    ...(input.media.formatMismatches ?? []).map(
      (mismatch) =>
        `media: '${mismatch.id}' (${mismatch.file}) contains ${mismatch.detectedFormat.toUpperCase()} bytes; rename to '${mismatch.expectedExtension}' or re-encode to match extension so Typst PDF compilation does not fail`
    ),
    ...input.livingNames.hits.map((hit) => `living-name: ${hit.location} matched '${hit.match}'`),
    ...input.portraitMedia.errors.map((e) => `portrait-media(${e.category}): ${e.message}`),
    ...input.pronunciation.errors.map((e) => `pronunciation: ${e}`),
    ...input.pluginChecks.flatMap((pc) => pc.errors.map((e) => `plugin(${pc.id}): ${e}`)),
    ...(input.strictHygiene
      ? input.hygiene.warnings.map((warning) => `hygiene(${warning.category}): ${warning.message}`)
      : []),
    ...(input.strictPronunciation
      ? input.pronunciation.strictFailures.map((f) => `pronunciation: ${f}`)
      : []),
    ...(input.strictExternalMedia
      ? input.externalMedia.hits.map(
          (hit) =>
            `external-media: ${hit.file} (${hit.entityId}) ${hit.field} points to external host '${hit.host}' (${hit.url})`
        )
      : []),
    ...(input.strictTrackedMedia
      ? input.trackedMedia.files.map(
          (file) => `tracked-media: ${file.path} (${file.extension}) is tracked in Git`
        )
      : []),
    ...(input.strictBrandkit ? input.brandkitManifest.warnings.map((w) => `brandkit-manifest: ${w}`) : []),
    ...(input.strictExtensionCss
      ? input.extensionThemeTokens.hits.map(
          (hit) =>
            `extension-theme-tokens: ${hit.file}:${hit.line} uses hardcoded color '${hit.literal}'; use @kinloom/tokens CSS variables or add /* kinloom-allow-color */.`
        )
      : []),
    ...(input.strictPortraitMedia
      ? input.portraitMedia.warnings.map((w) => `portrait-media(${w.category}): ${w.message}`)
      : []),
    ...(input.strictHygiene || input.strictPronunciation
      ? input.pluginChecks.flatMap((pc) => pc.strictFailures.map((f) => `plugin(${pc.id}): ${f}`))
      : []),
  ];

  return { warnings, errors };
}

export function formatVerifyTextReport(report: Omit<VerifyCommandResult, 'rendered'>): string {
  const status = report.ok ? 'PASS' : 'FAIL';
  const hygieneWarningCount = report.hygiene.warnings.length;
  const hygieneStatus = hygieneWarningCount === 0 ? 'PASS' : report.strictHygiene ? 'FAIL' : 'WARN';
  const hygieneCountDetail = TREE_HYGIENE_CATEGORIES.filter((category) => report.hygiene.counts[category] > 0)
    .map((category) => `${category}=${report.hygiene.counts[category]}`)
    .join(', ');
  const hygieneSuffix = hygieneCountDetail ? ` (${hygieneCountDetail})` : '';
  const externalMediaStatus =
    report.checks.externalMedia.hits.length === 0 ? 'PASS' : report.strictExternalMedia ? 'FAIL' : 'WARN';
  const trackedMediaStatus =
    report.checks.trackedMedia.files.length === 0 ? 'PASS' : report.strictTrackedMedia ? 'FAIL' : 'WARN';
  const brandkitManifestStatus = report.checks.brandkitManifest.ok
    ? 'PASS'
    : report.strictBrandkit
      ? 'FAIL'
      : 'WARN';
  const extensionThemeTokensStatus = report.checks.extensionThemeTokens.ok
    ? 'PASS'
    : report.strictExtensionCss
      ? 'FAIL'
      : 'WARN';
  const mediaLifespanCount = report.checks.media.lifespanFindings?.length ?? 0;
  const mediaDiskStatus = !report.checks.media.ok ? 'FAIL' : mediaLifespanCount > 0 ? 'WARN' : 'PASS';
  const portraitMediaStatus = !report.checks.portraitMedia.ok
    ? 'FAIL'
    : report.checks.portraitMedia.warnings.length > 0
      ? report.strictPortraitMedia
        ? 'FAIL'
        : 'WARN'
      : 'PASS';

  const lines: string[] = [
    `Verify [${status}] ${report.repo} (${report.duration_ms} ms)`,
    `  1. Citations: ${report.checks.citations.ok ? 'PASS' : 'FAIL'} | narratives=${report.checks.citations.narrativesChecked} errors=${report.checks.citations.errors.length}`,
    `  2. Places: ${report.checks.places.ok ? 'PASS' : 'FAIL'} | checked=${report.checks.places.placesChecked} invalid=${report.checks.places.invalidPlaces.length}`,
    `  3. SSN scan: ${report.checks.ssn.ok ? 'PASS' : 'FAIL'} | files=${report.checks.ssn.filesScanned} hits=${report.checks.ssn.hits.length}`,
    `  4. Dual compile: ${report.checks.compile.ok ? 'PASS' : 'FAIL'} | private(people=${report.checks.compile.privateCounts.people}, events=${report.checks.compile.privateCounts.events}, spans=${report.checks.compile.privateCounts.residence_spans}, flags=${report.checks.compile.privateReviewFlags.length}, leaks=${report.checks.compile.privateLivingLeaks.length}) public(people=${report.checks.compile.publicCounts.people}, living_redacted=${report.checks.compile.publicCounts.living_redacted}, flags=${report.checks.compile.publicReviewFlags.length}, leaks=${report.checks.compile.publicLivingLeaks.length}) dupSpans=${report.checks.compile.duplicateResidenceSpans.length}`,
    `  5. Media disk: ${mediaDiskStatus} | layout=${report.checks.media.mediaLayout} checked=${report.checks.media.checkedCount} missing=${report.checks.media.missingFiles.length} duplicates=${report.checks.media.duplicateFiles.length} dupHashes=${report.checks.media.duplicateHashes?.length ?? 0} formatMismatches=${report.checks.media.formatMismatches?.length ?? 0} lifespanWarnings=${mediaLifespanCount}`,
    `  6. Living names: ${report.checks.livingNames.ok ? 'PASS' : 'FAIL'} | hits=${report.checks.livingNames.hits.length}`,
    `  7. Tree hygiene: ${hygieneStatus} | warnings=${hygieneWarningCount}${hygieneSuffix}`,
    `  8. Pronunciation: ${
      !report.checks.pronunciation.ok
        ? 'FAIL'
        : report.checks.pronunciation.warnings.length > 0
          ? report.strictPronunciation
            ? 'FAIL'
            : 'WARN'
          : 'PASS'
    } | errors=${report.checks.pronunciation.errors.length} warnings=${report.checks.pronunciation.warnings.length}`,
    `  9. External media CSP: ${externalMediaStatus} | checked=${report.checks.externalMedia.checkedCount} hits=${report.checks.externalMedia.hits.length}`,
    `  10. Tracked binary media: ${trackedMediaStatus} | git=${report.checks.trackedMedia.isGitRepo ? 'yes' : 'no'} tracked=${report.checks.trackedMedia.trackedCount} hits=${report.checks.trackedMedia.files.length}`,
    `  11. Brandkit manifest: ${brandkitManifestStatus} | present=${report.checks.brandkitManifest.manifestExists ? 'yes' : 'no'} name=${report.checks.brandkitManifest.manifestName ?? 'none'} warnings=${report.checks.brandkitManifest.warnings.length}`,
    `  12. Extension theme tokens: ${extensionThemeTokensStatus} | files=${report.checks.extensionThemeTokens.filesScanned} hits=${report.checks.extensionThemeTokens.hits.length}`,
    `  13. Duplicate entity IDs: ${report.checks.duplicateIds.ok ? 'PASS' : 'FAIL'} | duplicates=${report.checks.duplicateIds.duplicates.length}`,
    `  14. Unknown YAML keys: ${report.checks.unknownKeys.ok ? 'PASS' : 'FAIL'} | files=${report.checks.unknownKeys.filesChecked} entries=${report.checks.unknownKeys.entriesChecked} hits=${report.checks.unknownKeys.hits.length}`,
    `  15. Portrait & media hygiene: ${portraitMediaStatus} | errors=${report.checks.portraitMedia.errors.length} warnings=${report.checks.portraitMedia.warnings.length} advisories=${report.checks.portraitMedia.advisories.length}`,
    ...report.pluginChecks.map((pc) => {
      const pcStatus = !pc.ok ? 'FAIL' : pc.warnings.length > 0 || !pc.strictOk ? 'WARN' : 'PASS';
      return `  Plugin [${pc.pluginId}/${pc.id}] ${pc.name}: ${pcStatus} (${pc.durationMs} ms) | errors=${pc.errors.length} warnings=${pc.warnings.length}`;
    }),
  ];

  for (const err of report.errors.slice(0, 30)) {
    lines.push(`  ERROR: ${err}`);
  }
  if (report.errors.length > 30) {
    lines.push(`  ... and ${report.errors.length - 30} more error(s).`);
  }

  const hygieneWarningsText = report.hygiene.warnings.map(
    (warning) => `[${warning.category}] ${warning.message}`
  );
  const nonHygieneWarnings = report.warnings.slice(hygieneWarningsText.length);

  if (hygieneWarningsText.length > 0) {
    lines.push(`Tree hygiene warnings (${hygieneWarningsText.length}):`);
    for (const warning of hygieneWarningsText.slice(0, 30)) {
      lines.push(`  WARN: ${warning}`);
    }
    if (hygieneWarningsText.length > 30) {
      lines.push(`  ... and ${hygieneWarningsText.length - 30} more warning(s).`);
    }
  }

  if (nonHygieneWarnings.length > 0) {
    lines.push(`Pronunciation, media & plugin warnings (${nonHygieneWarnings.length}):`);
    for (const warning of nonHygieneWarnings.slice(0, 30)) {
      lines.push(`  WARN: ${warning}`);
    }
    if (nonHygieneWarnings.length > 30) {
      lines.push(`  ... and ${nonHygieneWarnings.length - 30} more warning(s).`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function formatVerifyLoadIssueError(issue: ArchiveLoadIssue): string {
  const prefix =
    issue.kind === 'yaml_syntax' ? 'yaml-syntax' : issue.kind === 'schema' ? 'schema' : 'archive-load';
  const pathSuffix = issue.path ? ` [${issue.path}]` : '';
  return `${prefix}: ${issue.file}${pathSuffix}: ${issue.message}`;
}

export function buildVerifyErrorReport(err: unknown, repoDir: string, durationMs: number): VerifyErrorReport {
  const safeDurationMs = Math.max(0, Math.round(durationMs));
  if (err instanceof ArchiveLoadError) {
    const hasYamlSyntax = err.issues.some((issue) => issue.kind === 'yaml_syntax');
    const hasSchema = err.issues.some((issue) => issue.kind === 'schema');
    const errorCode: VerifyErrorCode = hasYamlSyntax
      ? 'YAML_SYNTAX_ERROR'
      : hasSchema
        ? 'SCHEMA_VALIDATION_ERROR'
        : 'ARCHIVE_LOAD_ERROR';
    const errors = err.issues.map(formatVerifyLoadIssueError);
    return {
      ok: false,
      repo: repoDir,
      duration_ms: safeDurationMs,
      error_code: errorCode,
      message: err.message,
      issues: err.issues,
      errors: errors.length > 0 ? errors : [`archive-load: ${err.message}`],
      warnings: [],
    };
  }

  if (err instanceof ZodError) {
    const issues: ArchiveLoadIssue[] = err.issues.map((issue) => ({
      file: 'archive',
      kind: 'schema',
      path: issue.path.map(String).join('.'),
      code: issue.code,
      message: issue.message,
    }));
    const errors = issues.length > 0 ? issues.map(formatVerifyLoadIssueError) : [`schema: ${err.message}`];
    return {
      ok: false,
      repo: repoDir,
      duration_ms: safeDurationMs,
      error_code: 'SCHEMA_VALIDATION_ERROR',
      message: `Schema validation failed (${issues.length} issue${issues.length === 1 ? '' : 's'})`,
      issues,
      errors,
      warnings: [],
    };
  }

  if (err instanceof CliValidationError) {
    const errors = err.issues.length > 0 ? [err.message, ...err.issues] : [err.message];
    return {
      ok: false,
      repo: repoDir,
      duration_ms: safeDurationMs,
      error_code: 'INVALID_ARGUMENT',
      message: err.message,
      issues: [],
      errors,
      warnings: [],
    };
  }

  const message = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    repo: repoDir,
    duration_ms: safeDurationMs,
    error_code: 'VERIFY_ERROR',
    message,
    issues: [],
    errors: [message],
    warnings: [],
  };
}

export function formatVerifyErrorText(report: VerifyErrorReport): string {
  const lines = [`Verify [FAIL] ${report.repo} (${report.duration_ms} ms)`];
  for (const err of report.errors.slice(0, 30)) {
    lines.push(`  ERROR: ${err}`);
  }
  if (report.errors.length > 30) {
    lines.push(`  ... and ${report.errors.length - 30} more error(s).`);
  }
  return lines.join('\n');
}

import fs from 'node:fs';
import path from 'node:path';
import {
  compileArchive,
  DEFAULT_MIGRATION_GAP_MIN_KM,
  detectMigrationGaps,
  type KinloomSiteConfig,
  type MigrationGap,
  parseKinloomConfig,
} from '@kinloom/core';
import { CliValidationError } from '../../errors.js';
import { type LoadedLocalArchiveRepo, loadLocalArchiveRepo } from '../dataFiles.js';

export { MIGRATION_GAPS_HELP } from './help.js';

export interface MigrationGapsCommandOptions {
  readonly dir?: string | undefined;
  readonly minKm?: number | undefined;
  readonly personId?: string | undefined;
  readonly json?: boolean | undefined;
}

export interface MigrationGapsReport {
  readonly repo: string;
  readonly dataDir: string;
  readonly minKm: number;
  readonly personId: string | null;
  readonly privacyFilter: 'public';
  readonly count: number;
  readonly counts: {
    readonly intraLife: number;
    readonly generational: number;
  };
  readonly gaps: readonly MigrationGap[];
}

export interface MigrationGapsCommandResult extends MigrationGapsReport {
  readonly rendered: string;
}

const DEFAULT_FALLBACK_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Kinloom Archive',
    familyName: 'Archive',
    gedcomSourceName: 'KINLOOM',
  },
});

function loadArchiveForMigrationGaps(rawDir?: string): Promise<LoadedLocalArchiveRepo> {
  const resolvedDir = path.resolve(rawDir?.trim() || process.cwd());
  const dataSubdir = path.join(resolvedDir, 'data');
  if (fs.statSync(dataSubdir, { throwIfNoEntry: false })?.isDirectory()) {
    return loadLocalArchiveRepo(resolvedDir, { requireConfig: false });
  }
  const directPeopleFile = path.join(resolvedDir, 'people.yaml');
  if (fs.statSync(directPeopleFile, { throwIfNoEntry: false })?.isFile()) {
    return loadLocalArchiveRepo(path.dirname(resolvedDir), {
      dataDirOverride: resolvedDir,
      requireConfig: false,
    });
  }
  return loadLocalArchiveRepo(resolvedDir, { requireConfig: false });
}

function formatGapYearBounds(fromYear: number | null, toYear: number | null): string {
  if (fromYear !== null && toYear !== null) {
    return `${fromYear}..${toYear}`;
  }
  if (fromYear !== null) {
    return `${fromYear}..`;
  }
  if (toYear !== null) {
    return `..${toYear}`;
  }
  return 'undated';
}

export function formatMigrationGapsTextReport(report: MigrationGapsReport): string {
  const personPart = report.personId ? ` | person=${report.personId}` : '';
  const lines: string[] = [
    `Migration Gaps (${report.count}) | dir=${report.repo} | minKm=${report.minKm}${personPart} | privacy=${report.privacyFilter}`,
  ];

  if (report.gaps.length === 0) {
    lines.push(`No unexplained migration gaps found above ${report.minKm} km.`);
    return `${lines.join('\n')}\n`;
  }

  lines.push(`Summary: intra_life=${report.counts.intraLife} generational=${report.counts.generational}`);

  for (const gap of report.gaps) {
    const bounds = formatGapYearBounds(gap.fromYear, gap.toYear);
    const subject =
      gap.kind === 'generational' && gap.relatedPersonId !== null
        ? `${gap.personName} (${gap.personId}) -> child ${gap.relatedPersonName ?? gap.relatedPersonId} (${gap.relatedPersonId})`
        : `${gap.personName} (${gap.personId})`;
    lines.push(`- [${gap.kind}] [${gap.epistemicStatus}] ${subject}`);
    lines.push(
      `  ${gap.fromPlace.name} -> ${gap.toPlace.name} | ${gap.distanceKm} km | ${bounds} | ${gap.windowLabel} | anchors: ${gap.fromAnchor.label} -> ${gap.toAnchor.label}`
    );
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Compiles a local archive in fail-closed `'public'` mode (strictly excluding living people)
 * and runs {@link detectMigrationGaps} from `@kinloom/core`.
 *
 * @remarks
 * Privacy state: accepts raw local archive YAML on disk and compiles with `mode: 'public'`
 * before migration-gap detection so living people are excluded fail-closed from all outputs.
 */
export async function runMigrationGapsCommand(
  options: MigrationGapsCommandOptions = {}
): Promise<MigrationGapsCommandResult> {
  const minKm = options.minKm ?? DEFAULT_MIGRATION_GAP_MIN_KM;
  if (!Number.isFinite(minKm) || minKm < 0) {
    throw new CliValidationError('Option `--min-km` must be a non-negative finite number.');
  }

  const normalizedPersonId = options.personId?.trim() || null;
  if (options.personId !== undefined && normalizedPersonId === null) {
    throw new CliValidationError('Option `--person` must be a non-empty person ID.');
  }

  const loaded = await loadArchiveForMigrationGaps(options.dir);
  const siteConfig = loaded.siteConfig ?? DEFAULT_FALLBACK_SITE_CONFIG;

  const { bundle } = compileArchive({
    people: loaded.people,
    events: loaded.events,
    places: loaded.places,
    sources: loaded.sources,
    kinship: loaded.kinship,
    media: loaded.media,
    narratives: loaded.narratives,
    siteConfig,
    mode: 'public',
  });

  const gaps = detectMigrationGaps(bundle, {
    minDistanceKm: minKm,
    ...(normalizedPersonId ? { personId: normalizedPersonId } : {}),
  });

  let intraLife = 0;
  let generational = 0;
  for (const gap of gaps) {
    if (gap.kind === 'intra_life') {
      intraLife += 1;
    } else {
      generational += 1;
    }
  }

  const report: MigrationGapsReport = {
    repo: loaded.repoDir,
    dataDir: loaded.dataDir,
    minKm,
    personId: normalizedPersonId,
    privacyFilter: 'public',
    count: gaps.length,
    counts: {
      intraLife,
      generational,
    },
    gaps,
  };

  const rendered = options.json
    ? `${JSON.stringify(report, null, 2)}\n`
    : formatMigrationGapsTextReport(report);

  return {
    ...report,
    rendered,
  };
}

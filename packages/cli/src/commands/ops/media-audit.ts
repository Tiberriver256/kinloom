import fs from 'node:fs';
import path from 'node:path';
import { type KinloomSiteConfig, parseKinloomConfigYaml } from '@kinloom/core';
import { loadLocalArchiveRepoSync } from '../dataFiles.js';
import {
  analyzePortraitMediaHygiene,
  PORTRAIT_MEDIA_FINDING_CATEGORIES,
  type PortraitMediaAuditSummary,
  type PortraitMediaFinding,
  type PortraitMediaFindingCategory,
} from './shared/portraitMediaAudit.js';

export interface MediaAuditCommandOptions {
  readonly repoDir?: string | undefined;
  readonly strict?: boolean | undefined;
  readonly json?: boolean | undefined;
}

export interface MediaAuditCommandResult extends PortraitMediaAuditSummary {
  readonly repo: string;
  readonly strict: boolean;
  readonly rendered: string;
}

const CATEGORY_LABELS: Readonly<Record<PortraitMediaFindingCategory, string>> = {
  non_person_portrait_url: 'Non-person portrait_url (error)',
  portrait_url_person_mismatch: 'Portrait URL person mismatch (error)',
  living_portrait_assigned: 'Living portrait assigned (error)',
  headstone_portrait_has_real_photo: 'Headstone portrait has real photo (warning)',
  non_person_family_photo: 'Non-person family_photo/portrait (warning)',
  multi_person_solo_portrait: 'Multi-person solo portrait (warning)',
  obituary_descendant_gap: 'Obituary descendant gap (advisory)',
};

function readOptionalConfigFromDataDir(dataDir: string): KinloomSiteConfig | null {
  const fallbackConfigPath = path.join(dataDir, 'kinloom.config.yaml');
  try {
    const raw = fs.readFileSync(fallbackConfigPath, 'utf8');
    return parseKinloomConfigYaml(raw);
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

function formatFindingsSection(
  heading: string,
  tag: string,
  items: readonly PortraitMediaFinding[]
): string[] {
  if (items.length === 0) {
    return [];
  }
  const lines: string[] = ['', `${heading} (${items.length}):`];
  for (const item of items) {
    lines.push(`  ${tag} [${item.category}] ${item.message}`);
  }
  return lines;
}

export function formatMediaAuditTextReport(result: Omit<MediaAuditCommandResult, 'rendered'>): string {
  const passed = result.strict ? result.strictOk : result.ok;
  const status = !passed ? 'FAIL' : result.warnings.length > 0 ? 'WARN' : 'PASS';
  const lines: string[] = [
    `Media audit [${status}] ${result.repo}`,
    `  Checked: people=${result.peopleChecked} media=${result.mediaChecked} sources=${result.sourcesChecked} stripLivingPortraits=${result.stripLivingPortraits ? 'true' : 'false'}`,
    `  Summary: errors=${result.errors.length} warnings=${result.warnings.length} advisories=${result.advisories.length}`,
    '',
    '  Category                                       Count',
    '  ---------------------------------------------  -----',
  ];

  for (const category of PORTRAIT_MEDIA_FINDING_CATEGORIES) {
    const label = CATEGORY_LABELS[category];
    const count = result.counts[category];
    lines.push(`  ${label.padEnd(45)}  ${String(count).padStart(5)}`);
  }

  lines.push(...formatFindingsSection('Errors', 'ERROR', result.errors));
  lines.push(...formatFindingsSection('Warnings', 'WARN', result.warnings));
  lines.push(...formatFindingsSection('Advisory obituary descendant gaps', 'INFO', result.advisories));

  return `${lines.join('\n')}\n`;
}

export async function runMediaAuditCommand(
  options: MediaAuditCommandOptions = {}
): Promise<MediaAuditCommandResult> {
  const loaded = loadLocalArchiveRepoSync(options.repoDir, {
    requireConfig: false,
  });
  const siteConfig = loaded.siteConfig ?? readOptionalConfigFromDataDir(loaded.dataDir);
  const strict = Boolean(options.strict);

  const summary = analyzePortraitMediaHygiene({
    people: loaded.people,
    media: loaded.media,
    kinship: loaded.kinship,
    sources: loaded.sources,
    events: loaded.events,
    narratives: loaded.narratives,
    privacy: siteConfig?.privacy,
  });

  const baseResult: Omit<MediaAuditCommandResult, 'rendered'> = {
    ...summary,
    repo: loaded.repoDir,
    strict,
  };

  const rendered = options.json
    ? `${JSON.stringify(baseResult, null, 2)}\n`
    : formatMediaAuditTextReport(baseResult);

  return {
    ...baseResult,
    rendered,
  };
}

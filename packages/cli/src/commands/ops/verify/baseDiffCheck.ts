import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fastLocaleCompare, parseYaml } from '@kinloom/core';

const GIT_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

const UNCERTAIN_KINSHIP_STATUSES = new Set([
  'uncertain',
  'possible',
  'unconfirmed',
  'speculative',
  'tentative',
  'inferred',
  'candidate',
  'hypothesized',
]);

export type BaseDiffFindingKind =
  | 'dropped_person'
  | 'dropped_source'
  | 'dropped_kinship_edge'
  | 'dropped_alt_name'
  | 'dropped_media_file'
  | 'invalid_base_ref';

export type BaseDiffSeverity = 'error' | 'warning';

export interface BaseDiffFinding {
  readonly kind: BaseDiffFindingKind;
  readonly severity: BaseDiffSeverity;
  readonly entityId: string;
  readonly detail?: string | undefined;
  readonly message: string;
}

export interface RunBaseMonotonicCheckOptions {
  readonly allowDeletions?: boolean | undefined;
}

export interface VerifyBaseDiffResult {
  readonly ok: boolean;
  readonly baseRef: string;
  readonly resolvedBaseCommit: string | null;
  readonly allowDeletions: boolean;
  readonly findings: readonly BaseDiffFinding[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

interface PersonSnapshot {
  readonly id: string;
  readonly fullName: string;
  readonly altNames: ReadonlySet<string>;
}

interface ParentChildEdgeSnapshot {
  readonly from: string;
  readonly to: string;
  readonly relation: 'parent' | 'child';
  readonly confirmed: boolean;
}

type GitCommandResult =
  { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly stderr: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractGitErrorDetail(error: unknown): string {
  if (isPlainRecord(error) && typeof error['stderr'] === 'string' && error['stderr'].trim().length > 0) {
    return error['stderr'].trim();
  }
  return error instanceof Error ? error.message : String(error);
}

function runGitSync(repoRoot: string, args: readonly string[]): GitCommandResult {
  try {
    const stdout = execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    });
    return { ok: true, stdout };
  } catch (error: unknown) {
    return { ok: false, stderr: extractGitErrorDetail(error) };
  }
}

function resolveBaseCommit(
  repoRoot: string,
  rawBaseRef: string
):
  | { readonly ok: true; readonly ref: string; readonly commit: string }
  | { readonly ok: false; readonly ref: string; readonly message: string } {
  const trimmed = rawBaseRef.trim();
  if (trimmed.length === 0 || trimmed.startsWith('-')) {
    return {
      ok: false,
      ref: rawBaseRef,
      message: `Invalid git base ref '${rawBaseRef}'. Provide a valid commit, branch, or tag (for example 'origin/main' or 'HEAD~1').`,
    };
  }
  const revParse = runGitSync(repoRoot, ['rev-parse', '--verify', `${trimmed}^{commit}`]);
  if (!revParse.ok) {
    return {
      ok: false,
      ref: trimmed,
      message: `Unable to resolve git base ref '${trimmed}' in '${repoRoot}': ${revParse.stderr}`,
    };
  }
  return { ok: true, ref: trimmed, commit: revParse.stdout.trim() };
}

function readGitFileAtRef(repoRoot: string, baseRef: string, relPath: string): string | null {
  const res = runGitSync(repoRoot, ['show', `${baseRef}:${relPath}`]);
  return res.ok ? res.stdout : null;
}

function readWorkingTreeFile(repoRoot: string, relPath: string): string | null {
  const filePath = path.join(repoRoot, ...relPath.split('/'));
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error: unknown) {
    if (isPlainRecord(error) && error['code'] === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function listTrackedMediaAtRef(repoRoot: string, baseRef: string): readonly string[] {
  const res = runGitSync(repoRoot, [
    '-c',
    'core.quotepath=false',
    'ls-tree',
    '-r',
    '--name-only',
    baseRef,
    'media/',
  ]);
  const stdout = res.ok ? res.stdout : '';
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort(fastLocaleCompare);
}

function parseYamlRecords(yamlText: string | null): readonly Record<string, unknown>[] {
  if (yamlText === null || yamlText.trim().length === 0) {
    return [];
  }
  const parsed: unknown = parseYaml(yamlText);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter(isPlainRecord);
}

function extractPeopleSnapshot(yamlText: string | null): ReadonlyMap<string, PersonSnapshot> {
  const people = new Map<string, PersonSnapshot>();
  for (const record of parseYamlRecords(yamlText)) {
    const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
    if (id.length === 0) {
      continue;
    }
    const fullName = typeof record['full_name'] === 'string' ? record['full_name'].trim() : '';
    const altNames = new Set<string>();
    const rawAltNames = record['alt_names'];
    if (Array.isArray(rawAltNames)) {
      for (const entry of rawAltNames) {
        if (typeof entry === 'string') {
          const trimmed = entry.trim();
          if (trimmed.length > 0) {
            altNames.add(trimmed);
          }
        }
      }
    }
    people.set(id, { id, fullName, altNames });
  }
  return people;
}

function extractSourceIds(yamlText: string | null): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const record of parseYamlRecords(yamlText)) {
    const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
    if (id.length > 0) {
      ids.add(id);
    }
  }
  return ids;
}

function isConfirmedKinshipStatus(rawStatus: unknown): boolean {
  if (typeof rawStatus !== 'string') {
    return true;
  }
  const normalized = rawStatus.trim().toLowerCase();
  if (normalized.length === 0 || normalized === 'confirmed') {
    return true;
  }
  return !UNCERTAIN_KINSHIP_STATUSES.has(normalized);
}

function extractParentChildEdges(yamlText: string | null): ReadonlyMap<string, ParentChildEdgeSnapshot> {
  const edges = new Map<string, ParentChildEdgeSnapshot>();
  for (const record of parseYamlRecords(yamlText)) {
    const from = typeof record['from'] === 'string' ? record['from'].trim() : '';
    const to = typeof record['to'] === 'string' ? record['to'].trim() : '';
    const relation = record['relation'];
    if (from.length === 0 || to.length === 0 || (relation !== 'parent' && relation !== 'child')) {
      continue;
    }
    const key = `${from}\0${relation}\0${to}`;
    edges.set(key, {
      from,
      to,
      relation,
      confirmed: isConfirmedKinshipStatus(record['status']),
    });
  }
  return edges;
}

export function runBaseMonotonicCheck(
  repoRoot: string,
  baseRef: string,
  options: RunBaseMonotonicCheckOptions = {}
): VerifyBaseDiffResult {
  const allowDeletions = Boolean(options.allowDeletions);
  const resolved = resolveBaseCommit(repoRoot, baseRef);
  if (!resolved.ok) {
    const finding: BaseDiffFinding = {
      kind: 'invalid_base_ref',
      severity: 'error',
      entityId: resolved.ref,
      message: resolved.message,
    };
    return {
      ok: false,
      baseRef: resolved.ref,
      resolvedBaseCommit: null,
      allowDeletions,
      findings: [finding],
      errors: [finding.message],
      warnings: [],
    };
  }

  const severity: BaseDiffSeverity = allowDeletions ? 'warning' : 'error';
  const findings: BaseDiffFinding[] = [];

  const basePeople = extractPeopleSnapshot(readGitFileAtRef(repoRoot, resolved.ref, 'data/people.yaml'));
  const currentPeople = extractPeopleSnapshot(readWorkingTreeFile(repoRoot, 'data/people.yaml'));

  for (const [id, basePerson] of [...basePeople.entries()].sort(([a], [b]) => fastLocaleCompare(a, b))) {
    const currentPerson = currentPeople.get(id);
    if (!currentPerson) {
      const label = basePerson.fullName ? `'${id}' (${basePerson.fullName})` : `'${id}'`;
      findings.push({
        kind: 'dropped_person',
        severity,
        entityId: id,
        message: `Person ${label} disappeared from data/people.yaml compared to '${resolved.ref}'.`,
      });
      continue;
    }
    for (const altName of [...basePerson.altNames].sort(fastLocaleCompare)) {
      if (!currentPerson.altNames.has(altName)) {
        findings.push({
          kind: 'dropped_alt_name',
          severity,
          entityId: id,
          detail: altName,
          message: `Person '${id}' dropped alt_names entry '${altName}' in data/people.yaml compared to '${resolved.ref}'.`,
        });
      }
    }
  }

  const baseSources = extractSourceIds(readGitFileAtRef(repoRoot, resolved.ref, 'data/sources.yaml'));
  const currentSources = extractSourceIds(readWorkingTreeFile(repoRoot, 'data/sources.yaml'));

  for (const id of [...baseSources].sort(fastLocaleCompare)) {
    if (!currentSources.has(id)) {
      findings.push({
        kind: 'dropped_source',
        severity,
        entityId: id,
        message: `Source '${id}' disappeared from data/sources.yaml compared to '${resolved.ref}'.`,
      });
    }
  }

  const baseEdges = extractParentChildEdges(readGitFileAtRef(repoRoot, resolved.ref, 'data/kinship.yaml'));
  const currentEdges = extractParentChildEdges(readWorkingTreeFile(repoRoot, 'data/kinship.yaml'));

  for (const [key, edge] of [...baseEdges.entries()].sort(([a], [b]) => fastLocaleCompare(a, b))) {
    if (!edge.confirmed) {
      continue;
    }
    if (!currentEdges.has(key)) {
      findings.push({
        kind: 'dropped_kinship_edge',
        severity,
        entityId: `${edge.from}->${edge.to}`,
        detail: edge.relation,
        message: `Confirmed kinship ${edge.relation} edge '${edge.from}' -> '${edge.to}' disappeared from data/kinship.yaml compared to '${resolved.ref}'.`,
      });
    }
  }

  const baseMediaPaths = listTrackedMediaAtRef(repoRoot, resolved.ref);
  for (const relPath of baseMediaPaths) {
    const diskPath = path.join(repoRoot, ...relPath.split('/'));
    if (!fs.existsSync(diskPath)) {
      findings.push({
        kind: 'dropped_media_file',
        severity,
        entityId: relPath,
        message: `Tracked media file '${relPath}' disappeared compared to '${resolved.ref}'.`,
      });
    }
  }

  const errors = findings.filter((f) => f.severity === 'error').map((f) => f.message);
  const warnings = findings.filter((f) => f.severity === 'warning').map((f) => f.message);

  return {
    ok: errors.length === 0,
    baseRef: resolved.ref,
    resolvedBaseCommit: resolved.commit,
    allowDeletions,
    findings,
    errors,
    warnings,
  };
}

export function formatBaseDiffReportLine(baseDiff: VerifyBaseDiffResult): string {
  const status = !baseDiff.ok ? 'FAIL' : baseDiff.warnings.length > 0 ? 'WARN' : 'PASS';
  return `  16. Base monotonic diff (${baseDiff.baseRef}): ${status} | findings=${baseDiff.findings.length} allowDeletions=${baseDiff.allowDeletions ? 'yes' : 'no'}`;
}

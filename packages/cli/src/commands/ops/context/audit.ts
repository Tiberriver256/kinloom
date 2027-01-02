import fs from 'node:fs';
import path from 'node:path';
import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { hashFileSha256 } from '../shared/mediaFiles.js';
import {
  lintMarkdownProse,
  lintYamlBiographyProse,
  loadStyleAuditConfig,
  type StyleAuditConfig,
  type StyleAuditFinding,
} from '../shared/styleAuditCore.js';
import { buildChronologyAudit } from './auditChronology.js';
import { eventHasLivingParticipant } from './graph.js';
import { isEffectiveLivingRecord } from './privacy.js';
import type {
  ArchiveYamlBlocks,
  ContextAuditBundle,
  ContextAuditLocations,
  ContextDuplicateMediaWarning,
  ContextMediaResolutionResult,
  ContextNameHygieneIssue,
  ContextNameHygieneResult,
  ContextPrivacyScanHit,
  ContextPrivacyScanResult,
  ContextResolvedMediaItem,
  ContextStyleAuditResult,
  ContextYamlLocation,
  LivingPrivacyState,
  LooseYamlRecord,
  RelativeIdGroups,
} from './types.js';
import {
  asNonEmptyString,
  extractRawYamlBlockById,
  indexYamlBlockLocations,
  parseMatchingYamlBlocks,
} from './yamlScanner.js';

const GENERATION_SUFFIX_RE = /^(?:Jr\.?|Sr\.?|II|III|IV|V|VI|2nd|3rd|4th|Esq\.?)$/i;
const TRAILING_SUFFIX_RE = /\s+(Jr\.?|Sr\.?|II|III|IV|V|VI|2nd|3rd|4th|Esq\.?)$/i;
const EXTERNAL_URL_RE = /^https?:\/\//i;
const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const GENERIC_SKIPPED_NAMES = new Set(['living', 'unknown', 'unnamed', 'private']);

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeNameForMatch(raw: string): string {
  return raw.trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

export function checkNameHygiene(targetPerson: LooseYamlRecord): ContextNameHygieneResult {
  const issues: ContextNameHygieneIssue[] = [];
  const surname = asNonEmptyString(targetPerson['surname']);
  if (surname) {
    if (GENERATION_SUFFIX_RE.test(surname)) {
      issues.push({
        code: 'suffix-as-surname',
        field: 'surname',
        value: surname,
        detectedSuffix: surname,
        message: `Surname '${surname}' is a generational or honorific suffix rather than a family surname.`,
      });
    } else {
      const trailMatch = TRAILING_SUFFIX_RE.exec(surname);
      if (trailMatch?.[1]) {
        issues.push({
          code: 'trailing-suffix-in-surname',
          field: 'surname',
          value: surname,
          detectedSuffix: trailMatch[1],
          message: `Surname '${surname}' contains trailing suffix '${trailMatch[1]}'; store generational suffixes separately from surname.`,
        });
      }
    }
  }
  return {
    ok: issues.length === 0,
    issues,
  };
}

function resolveSingleLocalMediaPath(
  repoDir: string,
  kind: 'portrait' | 'media',
  id: string,
  rawUrl: string
): ContextResolvedMediaItem {
  const url = rawUrl.trim();
  if (EXTERNAL_URL_RE.test(url)) {
    return {
      kind,
      id,
      url,
      exists: false,
      resolvedPath: null,
      reason: 'external URL (not a local file)',
    };
  }

  const strippedQuery = url.split(/[?#]/)[0] ?? url;
  if (PATH_TRAVERSAL_RE.test(strippedQuery)) {
    return {
      kind,
      id,
      url,
      exists: false,
      resolvedPath: null,
      reason: 'path traversal rejected',
    };
  }

  const rel = strippedQuery.replace(/^\/+/, '');
  if (!rel) {
    return {
      kind,
      id,
      url,
      exists: false,
      resolvedPath: null,
      reason: 'file not found on disk',
    };
  }

  const candidates: string[] = [];
  const addCandidate = (cand: string): void => {
    const normalized = path.normalize(cand);
    if (!candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  addCandidate(path.join('archive-media', rel));
  if (!rel.startsWith('media/')) {
    addCandidate(path.join('archive-media', 'media', rel));
  }
  addCandidate(rel);
  if (!rel.startsWith('media/')) {
    addCandidate(path.join('media', rel));
  }
  if (!rel.startsWith('public/')) {
    addCandidate(path.join('public', rel));
  }

  let emptyMatchPath: string | null = null;
  for (const candidate of candidates) {
    const abs = path.resolve(repoDir, candidate);
    const relToRepo = path.relative(repoDir, abs);
    if (!relToRepo || relToRepo.startsWith('..') || path.isAbsolute(relToRepo)) {
      continue;
    }
    try {
      const stat = fs.statSync(abs);
      if (stat.isFile()) {
        if (stat.size > 0) {
          return {
            kind,
            id,
            url,
            exists: true,
            resolvedPath: abs,
            byteSize: stat.size,
          };
        }
        if (emptyMatchPath === null) {
          emptyMatchPath = abs;
        }
      }
    } catch {
      // Candidate does not exist; try next candidate.
    }
  }

  if (emptyMatchPath !== null) {
    return {
      kind,
      id,
      url,
      exists: false,
      resolvedPath: emptyMatchPath,
      byteSize: 0,
      reason: 'file is empty (0 bytes)',
    };
  }

  return {
    kind,
    id,
    url,
    exists: false,
    resolvedPath: null,
    reason: 'file not found on disk',
  };
}

function detectAuditDuplicateMediaWarnings(params: {
  repoDir: string;
  items: readonly ContextResolvedMediaItem[];
  allMediaBlocks: readonly string[] | undefined;
  sha256Cache: Map<string, string>;
}): ContextDuplicateMediaWarning[] {
  const existingItems = params.items.filter(
    (item): item is ContextResolvedMediaItem & { resolvedPath: string; byteSize: number } =>
      item.exists && item.resolvedPath !== null && typeof item.byteSize === 'number'
  );
  if (existingItems.length === 0 || !params.allMediaBlocks || params.allMediaBlocks.length === 0) {
    return [];
  }

  const targetSizes = new Set<number>();
  for (const item of existingItems) {
    targetSizes.add(item.byteSize);
  }

  const allMediaRecords = parseMatchingYamlBlocks(params.allMediaBlocks);
  const candidatesBySize = new Map<
    number,
    Array<{ id: string; url: string; resolvedPath: string; byteSize: number }>
  >();

  for (const record of allMediaRecords) {
    const fileVal = asNonEmptyString(record['file']);
    if (!fileVal) {
      continue;
    }
    const mediaId = asNonEmptyString(record['id']) || '(unknown)';
    const resolved = resolveSingleLocalMediaPath(params.repoDir, 'media', mediaId, fileVal);
    if (
      !resolved.exists ||
      resolved.resolvedPath === null ||
      typeof resolved.byteSize !== 'number' ||
      !targetSizes.has(resolved.byteSize)
    ) {
      continue;
    }
    let bucket = candidatesBySize.get(resolved.byteSize);
    if (!bucket) {
      bucket = [];
      candidatesBySize.set(resolved.byteSize, bucket);
    }
    bucket.push({
      id: mediaId,
      url: resolved.url,
      resolvedPath: resolved.resolvedPath,
      byteSize: resolved.byteSize,
    });
  }

  const warnings: ContextDuplicateMediaWarning[] = [];
  for (const item of existingItems) {
    const sizeGroup = candidatesBySize.get(item.byteSize);
    if (!sizeGroup || sizeGroup.length === 0) {
      continue;
    }
    const potentialMatches = sizeGroup.filter((entry) =>
      item.kind === 'portrait'
        ? entry.resolvedPath !== item.resolvedPath
        : entry.id !== item.id || entry.resolvedPath !== item.resolvedPath
    );
    if (potentialMatches.length === 0) {
      continue;
    }
    const sha256 = hashFileSha256(item.resolvedPath, params.sha256Cache);
    const matches = potentialMatches.filter(
      (entry) => hashFileSha256(entry.resolvedPath, params.sha256Cache) === sha256
    );
    if (matches.length === 0) {
      continue;
    }
    const matchingMediaIds = [...new Set(matches.map((m) => m.id))].toSorted((a, b) => a.localeCompare(b));
    const matchingFiles = [...new Set(matches.map((m) => m.url))].toSorted((a, b) => a.localeCompare(b));
    warnings.push({
      kind: 'duplicate_sha256',
      code: 'duplicate_media',
      mediaId: item.id,
      url: item.url,
      resolvedPath: item.resolvedPath,
      sha256,
      byteSize: item.byteSize,
      matchingMediaIds,
      matchingFiles,
      message: `${item.kind} '${item.id}' (${item.url}) shares SHA-256 ${sha256.slice(0, 12)} with ${matchingMediaIds.join(', ')} (${matchingFiles.join(', ')}).`,
    });
  }

  return warnings;
}

export function resolveAuditMediaPaths(params: {
  repoDir: string;
  personId: string;
  targetPerson: LooseYamlRecord;
  personMedia: readonly LooseYamlRecord[];
  allMediaBlocks?: readonly string[];
}): ContextMediaResolutionResult {
  const sha256Cache = new Map<string, string>();
  const items: ContextResolvedMediaItem[] = [];
  const portraitUrl = asNonEmptyString(params.targetPerson['portrait_url']);
  if (portraitUrl) {
    items.push(resolveSingleLocalMediaPath(params.repoDir, 'portrait', params.personId, portraitUrl));
  }

  for (const media of params.personMedia) {
    const fileVal = asNonEmptyString(media['file']);
    if (!fileVal) {
      continue;
    }
    const mediaId = asNonEmptyString(media['id']) || '(unknown)';
    items.push(resolveSingleLocalMediaPath(params.repoDir, 'media', mediaId, fileVal));
  }

  const duplicateMediaWarnings = detectAuditDuplicateMediaWarnings({
    repoDir: params.repoDir,
    items,
    allMediaBlocks: params.allMediaBlocks,
    sha256Cache,
  });

  const existingCount = items.filter((item) => item.exists).length;
  const missingCount = items.length - existingCount;
  return {
    ok: missingCount === 0,
    total: items.length,
    existingCount,
    missingCount,
    items,
    duplicateMediaWarnings,
  };
}

function buildRecordLocationMap(
  allLocations: ReadonlyMap<string, ContextYamlLocation>,
  records: readonly LooseYamlRecord[]
): Record<string, ContextYamlLocation> {
  const out: Record<string, ContextYamlLocation> = {};
  for (const record of records) {
    const id = asNonEmptyString(record['id']);
    if (!id) {
      continue;
    }
    const loc = allLocations.get(id);
    if (loc) {
      out[id] = loc;
    }
  }
  return out;
}

export function buildAuditLocations(params: {
  personId: string;
  blocks: ArchiveYamlBlocks;
  events: readonly LooseYamlRecord[];
  places: readonly LooseYamlRecord[];
  sources: readonly LooseYamlRecord[];
  media: readonly LooseYamlRecord[];
  narratives: readonly LooseYamlRecord[];
}): ContextAuditLocations {
  const raw = params.blocks.rawTexts;
  const peopleLocs = indexYamlBlockLocations(
    raw ? raw.peopleText : params.blocks.peopleBlocks.join('\n'),
    'data/people.yaml'
  );
  const eventLocs = indexYamlBlockLocations(
    raw ? raw.eventsText : params.blocks.eventBlocks.join('\n'),
    'data/events.yaml'
  );
  const placeLocs = indexYamlBlockLocations(
    raw ? raw.placesText : params.blocks.placeBlocks.join('\n'),
    'data/places.yaml'
  );
  const sourceLocs = indexYamlBlockLocations(
    raw ? raw.sourcesText : params.blocks.sourceBlocks.join('\n'),
    'data/sources.yaml'
  );
  const mediaLocs = indexYamlBlockLocations(
    raw ? raw.mediaText : params.blocks.mediaBlocks.join('\n'),
    'data/media.yaml'
  );
  const narrativeLocs = indexYamlBlockLocations(
    raw ? raw.narrativesText : params.blocks.narrativeBlocks.join('\n'),
    'data/narratives.yaml'
  );

  return {
    person: peopleLocs.get(params.personId) ?? null,
    events: buildRecordLocationMap(eventLocs, params.events),
    places: buildRecordLocationMap(placeLocs, params.places),
    sources: buildRecordLocationMap(sourceLocs, params.sources),
    media: buildRecordLocationMap(mediaLocs, params.media),
    narratives: buildRecordLocationMap(narrativeLocs, params.narratives),
  };
}

function buildExcerpt(text: string, matchStart: number, matchLen: number): string {
  const start = Math.max(0, matchStart - 30);
  const end = Math.min(text.length, matchStart + matchLen + 30);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  return `${prefix}${text.slice(start, end).replaceAll(/\s+/g, ' ').trim()}${suffix}`;
}

/**
 * Runs a living-person privacy scan over RAW pre-scrubbed public text attached to `personId`.
 *
 * Privacy-filter state: `'raw-pre-scrub'` — scans raw archive text BEFORE `scrubDeep` runs
 * so real living-person name leaks in `data/*.yaml` are reported with exact locations,
 * while the surrounding `PersonContextPayload` remains scrubbed.
 */
export function runAuditLivingPrivacyScan(params: {
  personId: string;
  blocks: ArchiveYamlBlocks;
  privacyState: LivingPrivacyState;
  rawTargetPerson: LooseYamlRecord;
  rawPersonEvents: readonly LooseYamlRecord[];
  rawPersonMedia: readonly LooseYamlRecord[];
  rawPersonNarratives: readonly LooseYamlRecord[];
  locations: ContextAuditLocations;
}): ContextPrivacyScanResult {
  const allPeople = parseMatchingYamlBlocks(params.blocks.peopleBlocks);
  const deceasedExactNames = new Set<string>();
  const livingPeople: LooseYamlRecord[] = [];

  for (const person of allPeople) {
    const id = asNonEmptyString(person['id']);
    if (!id) {
      continue;
    }
    const isLiving =
      params.privacyState.livingIds.has(id) ||
      isEffectiveLivingRecord(person, [], params.privacyState.privacy);
    if (isLiving) {
      if (id !== params.personId) {
        livingPeople.push(person);
      }
    } else {
      const fullName = normalizeNameForMatch(asNonEmptyString(person['full_name']));
      if (fullName) {
        deceasedExactNames.add(fullName);
      }
      if (Array.isArray(person['alt_names'])) {
        for (const alt of person['alt_names']) {
          if (typeof alt === 'string') {
            const normAlt = normalizeNameForMatch(alt);
            if (normAlt) {
              deceasedExactNames.add(normAlt);
            }
          }
        }
      }
    }
  }

  const nameToOwner = new Map<string, { displayName: string; livingPersonId: string }>();
  for (const person of livingPeople) {
    const livingPersonId = asNonEmptyString(person['id']);
    const fullName = asNonEmptyString(person['full_name']);
    const normFull = normalizeNameForMatch(fullName);
    if (
      normFull.length >= 2 &&
      !GENERIC_SKIPPED_NAMES.has(normFull) &&
      !deceasedExactNames.has(normFull) &&
      !nameToOwner.has(normFull)
    ) {
      nameToOwner.set(normFull, { displayName: fullName, livingPersonId });
    }

    if (Array.isArray(person['alt_names'])) {
      for (const alt of person['alt_names']) {
        if (typeof alt !== 'string') {
          continue;
        }
        const trimmedAlt = alt.trim();
        const normAlt = normalizeNameForMatch(trimmedAlt);
        const isMultiWord = /\s+/.test(normAlt);
        if (
          isMultiWord &&
          !GENERIC_SKIPPED_NAMES.has(normAlt) &&
          !deceasedExactNames.has(normAlt) &&
          !nameToOwner.has(normAlt)
        ) {
          nameToOwner.set(normAlt, { displayName: trimmedAlt, livingPersonId });
        }
      }
    }
  }

  if (nameToOwner.size === 0) {
    return {
      ok: true,
      privacyFilterState: 'raw-pre-scrub',
      livingPeopleChecked: livingPeople.length,
      hitCount: 0,
      hits: [],
    };
  }

  // Sort longest names first so multi-word variants match ahead of shorter substrings.
  const sortedNames = [...nameToOwner.keys()].toSorted((a, b) => b.length - a.length || a.localeCompare(b));
  const patternParts = sortedNames.map((normName) =>
    normName
      .split(' ')
      .map((token) => escapeRegExp(token))
      .join('\\s+')
  );
  const combinedRegex = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${patternParts.join('|')})(?![\\p{L}\\p{N}])`,
    'giu'
  );

  const hits: ContextPrivacyScanHit[] = [];
  const scanField = (location: string, rawText: unknown): void => {
    if (typeof rawText !== 'string' || rawText.trim().length === 0) {
      return;
    }
    combinedRegex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = combinedRegex.exec(rawText)) !== null) {
      const matchedRaw = match[0];
      const normMatched = normalizeNameForMatch(matchedRaw);
      const owner = nameToOwner.get(normMatched);
      if (!owner) {
        continue;
      }
      hits.push({
        location,
        matchedName: matchedRaw,
        livingPersonId: owner.livingPersonId,
        excerpt: buildExcerpt(rawText, match.index, matchedRaw.length),
      });
    }
  };

  // 1. people.yaml fields
  const personLine = params.locations.person?.line ?? 1;
  for (const field of ['summary', 'research_notes', 'bio', 'biography', 'notes'] as const) {
    scanField(`data/people.yaml:${personLine} (${params.personId}.${field})`, params.rawTargetPerson[field]);
  }

  // 2. linked narratives (narratives.yaml)
  for (const nar of params.rawPersonNarratives) {
    const narId = asNonEmptyString(nar['id']) || '(unknown)';
    const narLine = params.locations.narratives[narId]?.line ?? 1;
    for (const field of ['title', 'summary', 'body_md', 'body'] as const) {
      scanField(`data/narratives.yaml:${narLine} (${narId}.${field})`, nar[field]);
    }
  }

  // 3. linked public events (excluding events with any living participant)
  for (const ev of params.rawPersonEvents) {
    if (eventHasLivingParticipant(ev, params.privacyState.livingIds)) {
      continue;
    }
    const evId = asNonEmptyString(ev['id']) || '(unknown)';
    const evLine = params.locations.events[evId]?.line ?? 1;
    for (const field of ['title', 'summary', 'description', 'notes'] as const) {
      scanField(`data/events.yaml:${evLine} (${evId}.${field})`, ev[field]);
    }
  }

  // 4. linked media (media.yaml)
  for (const med of params.rawPersonMedia) {
    const medId = asNonEmptyString(med['id']) || '(unknown)';
    const medLine = params.locations.media[medId]?.line ?? 1;
    for (const field of ['caption', 'description', 'provenance', 'notes'] as const) {
      scanField(`data/media.yaml:${medLine} (${medId}.${field})`, med[field]);
    }
  }

  return {
    ok: hits.length === 0,
    privacyFilterState: 'raw-pre-scrub',
    livingPeopleChecked: livingPeople.length,
    hitCount: hits.length,
    hits,
  };
}

function extractResearchNotesFieldFromBlock(
  blockText: string
): { readonly text: string; readonly startLine: number } | null {
  const lineCounter = new LineCounter();
  const doc = parseDocument(blockText, { lineCounter });
  if (doc.errors.length > 0) {
    return null;
  }
  const root = doc.contents;
  const firstItem = isSeq(root) ? root.items[0] : root;
  if (!isMap(firstItem)) {
    return null;
  }
  for (const item of firstItem.items) {
    if (!isPair(item) || !isScalar(item.key)) {
      continue;
    }
    const keyStr = String(item.key.value ?? '').toLowerCase();
    if (keyStr !== 'research_notes') {
      continue;
    }
    if (isScalar(item.value) && typeof item.value.value === 'string') {
      const rangeStart = item.value.range?.[0] ?? 0;
      const pos = lineCounter.linePos(rangeStart);
      const rawSlice = blockText.slice(rangeStart, item.value.range?.[1] ?? rangeStart);
      const isBlockScalar = /^[|>][+-]?\d*\s*\r?\n/.test(rawSlice);
      return {
        text: item.value.value,
        startLine: isBlockScalar ? pos.line + 1 : pos.line,
      };
    }
  }
  return null;
}

function offsetFindingLine(
  finding: StyleAuditFinding,
  lineOffset: number,
  fieldPathOverride?: string
): StyleAuditFinding {
  return {
    ...finding,
    line: finding.line + lineOffset,
    ...(fieldPathOverride ? { fieldPath: fieldPathOverride } : {}),
  };
}

export function runScopedStyleAudit(params: {
  repoDir: string;
  personId: string;
  blocks: ArchiveYamlBlocks;
  locations: ContextAuditLocations;
  rawPersonEvents: readonly LooseYamlRecord[];
  livingIds: ReadonlySet<string>;
  personMedia: readonly LooseYamlRecord[];
  personNarratives: readonly LooseYamlRecord[];
}): ContextStyleAuditResult {
  let config: StyleAuditConfig = {};
  try {
    config = loadStyleAuditConfig(params.repoDir).config;
  } catch {
    config = {};
  }

  const findings: StyleAuditFinding[] = [];

  const auditBlock = (blockText: string | null, relFile: string, startLine: number): void => {
    if (!blockText) {
      return;
    }
    const blockFindings = lintYamlBiographyProse(blockText, relFile, {
      profile: 'biography',
      config,
    });
    const offset = startLine - 1;
    for (const f of blockFindings) {
      findings.push(offsetFindingLine(f, offset));
    }
  };

  // 1. Target person block in data/people.yaml (+ research_notes)
  const personBlock = extractRawYamlBlockById(params.blocks.peopleBlocks, params.personId);
  const personStartLine = params.locations.person?.line ?? 1;
  auditBlock(personBlock, 'data/people.yaml', personStartLine);

  if (personBlock) {
    const researchNotes = extractResearchNotesFieldFromBlock(personBlock);
    if (researchNotes && researchNotes.text.trim().length > 0) {
      const noteFindings = lintMarkdownProse(researchNotes.text, 'data/people.yaml', {
        profile: 'biography',
        config,
        proseScope: 'research-note',
      });
      const noteOffset = researchNotes.startLine - 1 + (personStartLine - 1);
      for (const f of noteFindings) {
        findings.push(offsetFindingLine(f, noteOffset, '[0].research_notes'));
      }
    }
  }

  // 2. Linked narratives in data/narratives.yaml
  for (const nar of params.personNarratives) {
    const narId = asNonEmptyString(nar['id']);
    if (!narId) {
      continue;
    }
    const block = extractRawYamlBlockById(params.blocks.narrativeBlocks, narId);
    const startLine = params.locations.narratives[narId]?.line ?? 1;
    auditBlock(block, 'data/narratives.yaml', startLine);
  }

  // 3. Linked public events in data/events.yaml (exclude living-participant events)
  for (const ev of params.rawPersonEvents) {
    if (eventHasLivingParticipant(ev, params.livingIds)) {
      continue;
    }
    const evId = asNonEmptyString(ev['id']);
    if (!evId) {
      continue;
    }
    const block = extractRawYamlBlockById(params.blocks.eventBlocks, evId);
    const startLine = params.locations.events[evId]?.line ?? 1;
    auditBlock(block, 'data/events.yaml', startLine);
  }

  // 4. Linked media in data/media.yaml
  for (const med of params.personMedia) {
    const medId = asNonEmptyString(med['id']);
    if (!medId) {
      continue;
    }
    const block = extractRawYamlBlockById(params.blocks.mediaBlocks, medId);
    const startLine = params.locations.media[medId]?.line ?? 1;
    auditBlock(block, 'data/media.yaml', startLine);
  }

  const sortedFindings = findings.toSorted(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      (a.column ?? 0) - (b.column ?? 0) ||
      a.rule.localeCompare(b.rule)
  );

  let errorCount = 0;
  let warningCount = 0;
  for (const f of sortedFindings) {
    if (f.severity === 'error') {
      errorCount += 1;
    } else {
      warningCount += 1;
    }
  }

  return {
    ok: sortedFindings.length === 0,
    counts: {
      error: errorCount,
      warning: warningCount,
      total: sortedFindings.length,
    },
    findings: sortedFindings,
  };
}

export interface BuildContextAuditBundleParams {
  repoDir: string;
  personId: string;
  blocks: ArchiveYamlBlocks;
  relativeIds: RelativeIdGroups;
  peopleById: ReadonlyMap<string, LooseYamlRecord>;
  privacyState: LivingPrivacyState;
  rawTargetPerson: LooseYamlRecord;
  rawPersonEvents: readonly LooseYamlRecord[];
  rawPersonMedia: readonly LooseYamlRecord[];
  rawPersonNarratives: readonly LooseYamlRecord[];
  personEvents: readonly LooseYamlRecord[];
  referencedPlaces: readonly LooseYamlRecord[];
  referencedSources: readonly LooseYamlRecord[];
  personMedia: readonly LooseYamlRecord[];
  personNarratives: readonly LooseYamlRecord[];
}

export function buildContextAuditBundle(params: BuildContextAuditBundleParams): ContextAuditBundle {
  const locations = buildAuditLocations({
    personId: params.personId,
    blocks: params.blocks,
    events: params.personEvents,
    places: params.referencedPlaces,
    sources: params.referencedSources,
    media: params.personMedia,
    narratives: params.personNarratives,
  });

  const nameHygiene = checkNameHygiene(params.rawTargetPerson);
  const mediaResolution = resolveAuditMediaPaths({
    repoDir: params.repoDir,
    personId: params.personId,
    targetPerson: params.rawTargetPerson,
    personMedia: params.personMedia,
    allMediaBlocks: params.blocks.mediaBlocks,
  });
  const chronology = buildChronologyAudit({
    personId: params.personId,
    targetPerson: params.rawTargetPerson,
    relativeIds: params.relativeIds,
    peopleById: params.peopleById,
    livingIds: params.privacyState.livingIds,
    personEvents: params.personEvents,
    locations,
  });
  const privacyScan = runAuditLivingPrivacyScan({
    personId: params.personId,
    blocks: params.blocks,
    privacyState: params.privacyState,
    rawTargetPerson: params.rawTargetPerson,
    rawPersonEvents: params.rawPersonEvents,
    rawPersonMedia: params.rawPersonMedia,
    rawPersonNarratives: params.rawPersonNarratives,
    locations,
  });
  const styleAudit = runScopedStyleAudit({
    repoDir: params.repoDir,
    personId: params.personId,
    blocks: params.blocks,
    locations,
    rawPersonEvents: params.rawPersonEvents,
    livingIds: params.privacyState.livingIds,
    personMedia: params.personMedia,
    personNarratives: params.personNarratives,
  });

  return {
    ok: nameHygiene.ok && mediaResolution.ok && chronology.ok && privacyScan.ok && styleAudit.ok,
    locations,
    nameHygiene,
    mediaResolution,
    chronology,
    privacyScan,
    styleAudit,
  };
}

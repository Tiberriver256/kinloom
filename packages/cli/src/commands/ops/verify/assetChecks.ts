import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fastLocaleCompare, type KinloomSiteConfig, parseYaml } from '@kinloom/core';
import {
  checkFaviconLightAccentDrift,
  checkServiceWorkerAccentDrift,
  checkWebManifestDrift,
  resolveExpectedBrandkitProfile,
} from '../shared/brandkitDrift.js';
import type {
  LoadedVerifyArchive,
  VerifyBrandkitManifestResult,
  VerifyExternalMediaHit,
  VerifyExternalMediaResult,
  VerifyTrackedBinaryExtension,
  VerifyTrackedMediaFile,
  VerifyTrackedMediaResult,
} from './types.js';

const EXTERNAL_SCHEME_RE = /^(?:https?:)?\/\//i;
const FALLBACK_HOST_RE = /^(?:https?:)?\/\/([^/?#]+)/i;

const RENDERED_ASSET_EXTENSION_KEYS = new Set([
  'audio_url',
  'token_audio_urls',
  'portrait_url',
  'thumb_url',
  'photo_url',
  'poster_url',
  'file',
  'thumb_file',
]);

const RAW_TOKEN_AUDIO_YAML_FILES = new Set(['people.yaml', 'places.yaml', 'media.yaml', 'narratives.yaml']);

const TRACKED_BINARY_EXTENSIONS = new Set<VerifyTrackedBinaryExtension>(['.mp3', '.wav', '.mp4']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractExternalAssetHost(rawValue: unknown): { url: string; host: string } | null {
  if (typeof rawValue !== 'string') {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed || !EXTERNAL_SCHEME_RE.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(normalized);
    if (parsed.hostname) {
      return { url: trimmed, host: parsed.hostname.toLowerCase() };
    }
  } catch {
    // Fall through to regex extraction for malformed URLs with an external scheme.
  }
  const match = FALLBACK_HOST_RE.exec(trimmed);
  const authority = match?.[1] ?? '';
  const hostPort = authority.includes('@') ? (authority.split('@').at(-1) ?? '') : authority;
  const host = (hostPort.split(':')[0] ?? '').toLowerCase();
  return { url: trimmed, host: host || 'unknown' };
}

function compareExternalMediaHits(a: VerifyExternalMediaHit, b: VerifyExternalMediaHit): number {
  return (
    fastLocaleCompare(a.file, b.file) ||
    fastLocaleCompare(a.entityId, b.entityId) ||
    fastLocaleCompare(a.field, b.field) ||
    fastLocaleCompare(a.url, b.url)
  );
}

export function scanExternalMediaUrls(
  archive: Pick<
    LoadedVerifyArchive,
    | 'repoDir'
    | 'siteConfig'
    | 'people'
    | 'places'
    | 'events'
    | 'media'
    | 'narratives'
    | 'enrichments'
    | 'yamlTexts'
  >
): VerifyExternalMediaResult {
  const hits: VerifyExternalMediaHit[] = [];
  const seen = new Set<string>();
  let checkedCount = 0;

  const inspectUrl = (file: string, entityId: string, field: string, rawValue: unknown): void => {
    if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
      return;
    }
    checkedCount += 1;
    const external = extractExternalAssetHost(rawValue);
    if (!external) {
      return;
    }
    const dedupeKey = `${file}\0${entityId}\0${field}\0${external.url}`;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    hits.push({
      file,
      entityId,
      field,
      url: external.url,
      host: external.host,
    });
  };

  const inspectTokenAudioArray = (
    file: string,
    entityId: string,
    fieldPrefix: string,
    rawArray: unknown
  ): void => {
    if (!Array.isArray(rawArray)) {
      return;
    }
    for (let i = 0; i < rawArray.length; i += 1) {
      inspectUrl(file, entityId, `${fieldPrefix}[${i}]`, rawArray[i]);
    }
  };

  const inspectPronunciation = (file: string, entityId: string, pron: unknown, fieldPrefix: string): void => {
    if (!isPlainRecord(pron)) {
      return;
    }
    inspectUrl(file, entityId, `${fieldPrefix}.audio_url`, pron['audio_url']);
    inspectTokenAudioArray(file, entityId, `${fieldPrefix}.token_audio_urls`, pron['token_audio_urls']);
    const variants = pron['variants'];
    if (Array.isArray(variants)) {
      for (let i = 0; i < variants.length; i += 1) {
        const variant = variants[i];
        if (!isPlainRecord(variant)) {
          continue;
        }
        inspectUrl(file, entityId, `${fieldPrefix}.variants[${i}].audio_url`, variant['audio_url']);
        inspectTokenAudioArray(
          file,
          entityId,
          `${fieldPrefix}.variants[${i}].token_audio_urls`,
          variant['token_audio_urls']
        );
      }
    }
  };

  const inspectExtensions = (file: string, entityId: string, value: unknown, fieldPrefix: string): void => {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        inspectExtensions(file, entityId, value[i], `${fieldPrefix}[${i}]`);
      }
      return;
    }
    if (!isPlainRecord(value)) {
      return;
    }
    for (const [key, entry] of Object.entries(value)) {
      const nextPrefix = `${fieldPrefix}.${key}`;
      if (RENDERED_ASSET_EXTENSION_KEYS.has(key)) {
        if (key === 'token_audio_urls') {
          inspectTokenAudioArray(file, entityId, nextPrefix, entry);
        } else {
          inspectUrl(file, entityId, nextPrefix, entry);
        }
      } else if (Array.isArray(entry) || isPlainRecord(entry)) {
        inspectExtensions(file, entityId, entry, nextPrefix);
      }
    }
  };

  // 1. data/media.yaml
  for (const item of archive.media) {
    inspectUrl('data/media.yaml', item.id, 'file', item.file);
    inspectUrl('data/media.yaml', item.id, 'thumb_file', item.thumb_file);
    inspectUrl('data/media.yaml', item.id, 'poster_url', item.poster_url);
    inspectUrl('data/media.yaml', item.id, 'transcript_url', item.transcript_url);
    if (item.extensions) {
      inspectExtensions('data/media.yaml', item.id, item.extensions, 'extensions');
    }
  }

  // 2. data/people.yaml
  for (const person of archive.people) {
    inspectUrl('data/people.yaml', person.id, 'portrait_url', person.portrait_url);
    inspectUrl('data/people.yaml', person.id, 'thumb_url', person.thumb_url);
    inspectPronunciation('data/people.yaml', person.id, person.pronunciation, 'pronunciation');
    if (person.extensions) {
      inspectExtensions('data/people.yaml', person.id, person.extensions, 'extensions');
    }
  }

  // 3. data/places.yaml
  for (const place of archive.places) {
    inspectUrl('data/places.yaml', place.id, 'photo_url', place.photo_url);
    inspectPronunciation('data/places.yaml', place.id, place.pronunciation, 'pronunciation');
    if (place.extensions) {
      inspectExtensions('data/places.yaml', place.id, place.extensions, 'extensions');
    }
  }

  // 4. data/events.yaml (photo_url and extensions only; source_url is a citation URL)
  for (const event of archive.events) {
    inspectUrl('data/events.yaml', event.id, 'photo_url', event.photo_url);
    if (event.extensions) {
      inspectExtensions('data/events.yaml', event.id, event.extensions, 'extensions');
    }
  }

  // 5. data/narrative-enrichments.yaml
  for (const enrichment of archive.enrichments) {
    const entityId = 'override_event_id' in enrichment ? enrichment.override_event_id : enrichment.id;
    inspectUrl('data/narrative-enrichments.yaml', entityId, 'photo_url', enrichment.photo_url);
  }

  // 6. data/narratives.yaml (extensions only; body_md citations are prose links, not rendered media fields)
  for (const narrative of archive.narratives) {
    if (narrative.extensions) {
      inspectExtensions('data/narratives.yaml', narrative.id, narrative.extensions, 'extensions');
    }
  }

  // 7. kinloom.config.yaml pronunciations
  if (archive.siteConfig.pronunciations) {
    for (const [key, pron] of Object.entries(archive.siteConfig.pronunciations)) {
      inspectPronunciation('kinloom.config.yaml', key, pron, `pronunciations.${key}`);
    }
  }

  // 8. Optional data/pronunciations.yaml lexicon (reuse already-loaded yamlTexts when present)
  let rawPronunciationsYaml: string | null = null;
  let foundPronunciationsInYamlTexts = false;
  for (let i = 0; i < archive.yamlTexts.length; i += 1) {
    const entry = archive.yamlTexts[i];
    if (entry && (entry.name === 'data/pronunciations.yaml' || entry.name === 'pronunciations.yaml')) {
      rawPronunciationsYaml = entry.content;
      foundPronunciationsInYamlTexts = true;
      break;
    }
  }
  if (!foundPronunciationsInYamlTexts) {
    const pronunciationsYamlPath = path.join(archive.repoDir, 'data', 'pronunciations.yaml');
    try {
      rawPronunciationsYaml = fs.readFileSync(pronunciationsYamlPath, 'utf8');
    } catch {
      rawPronunciationsYaml = null;
    }
  }
  if (rawPronunciationsYaml !== null) {
    try {
      const parsed = parseYaml(rawPronunciationsYaml);
      if (isPlainRecord(parsed)) {
        for (const [key, val] of Object.entries(parsed)) {
          if (isPlainRecord(val)) {
            inspectPronunciation('data/pronunciations.yaml', key, val, key);
          }
        }
      }
    } catch {
      // Malformed optional data/pronunciations.yaml is handled elsewhere.
    }
  }

  // 9. Raw token_audio_urls in entity YAML files (Zod strips unknown token_audio_urls on PronunciationSchema)
  for (const yamlFile of archive.yamlTexts) {
    if (!RAW_TOKEN_AUDIO_YAML_FILES.has(yamlFile.name) || !yamlFile.content.includes('token_audio_urls')) {
      continue;
    }
    try {
      const parsed = parseYaml(yamlFile.content);
      if (!Array.isArray(parsed)) {
        continue;
      }
      const relFile = `data/${yamlFile.name}`;
      for (const entry of parsed) {
        if (!isPlainRecord(entry)) {
          continue;
        }
        const entityId =
          typeof entry['id'] === 'string' && entry['id'].trim() ? entry['id'].trim() : 'unknown';
        inspectTokenAudioArray(relFile, entityId, 'token_audio_urls', entry['token_audio_urls']);
        if (isPlainRecord(entry['pronunciation'])) {
          inspectPronunciation(relFile, entityId, entry['pronunciation'], 'pronunciation');
        }
      }
    } catch {
      // Malformed YAML is already reported by archive loader.
    }
  }

  hits.sort(compareExternalMediaHits);
  return {
    ok: hits.length === 0,
    checkedCount,
    hits,
  };
}

const execFileAsync = promisify(execFile);
const GIT_LS_FILES_MAX_BUFFER = 64 * 1024 * 1024;

function defaultExecGitLsFiles(cwd: string): string {
  return execFileSync('git', ['ls-files', '-z'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: GIT_LS_FILES_MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function defaultExecGitLsFilesAsync(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['ls-files', '-z'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: GIT_LS_FILES_MAX_BUFFER,
  });
  return stdout;
}

function isTrackedBinaryExtension(ext: string): ext is VerifyTrackedBinaryExtension {
  return TRACKED_BINARY_EXTENSIONS.has(ext as VerifyTrackedBinaryExtension);
}

function parseTrackedBinaryMediaOutput(stdout: string): VerifyTrackedMediaResult {
  const trackedPaths = stdout.split('\0').filter((entry) => entry.length > 0);
  const files: VerifyTrackedMediaFile[] = [];

  for (const rawPath of trackedPaths) {
    const normalizedPath = rawPath.replaceAll('\\', '/');
    const ext = path.posix.extname(normalizedPath).toLowerCase();
    if (isTrackedBinaryExtension(ext)) {
      files.push({
        path: normalizedPath,
        extension: ext,
      });
    }
  }

  files.sort((a, b) => fastLocaleCompare(a.path, b.path));
  return {
    ok: files.length === 0,
    isGitRepo: true,
    trackedCount: trackedPaths.length,
    files,
  };
}

function matchTrackedBinaryExtension(rawPath: string): VerifyTrackedBinaryExtension | null {
  const len = rawPath.length;
  if (len < 5 || rawPath.charCodeAt(len - 4) !== 46) {
    return null;
  }
  const c1 = rawPath.charCodeAt(len - 3) | 32;
  const c2 = rawPath.charCodeAt(len - 2) | 32;
  const c3 = rawPath.charCodeAt(len - 1) | 32;
  // .mp3 (m=109, p=112, '3'=51)
  if (c1 === 109 && c2 === 112 && rawPath.charCodeAt(len - 1) === 51) {
    return '.mp3';
  }
  // .mp4 (m=109, p=112, '4'=52)
  if (c1 === 109 && c2 === 112 && rawPath.charCodeAt(len - 1) === 52) {
    return '.mp4';
  }
  // .wav (w=119, a=97, v=118)
  if (c1 === 119 && c2 === 97 && c3 === 118) {
    return '.wav';
  }
  return null;
}

type GitRepoDetection = 'not-git' | 'root-git-dir' | 'fallback';

function detectGitRepoContext(repoDir: string): GitRepoDetection {
  if (process.env['GIT_DIR'] || process.env['GIT_WORK_TREE'] || process.env['GIT_CEILING_DIRECTORIES']) {
    return 'fallback';
  }
  const resolved = path.resolve(repoDir);
  const rootGitStat = fs.statSync(path.join(resolved, '.git'), { throwIfNoEntry: false });
  if (rootGitStat) {
    return rootGitStat.isDirectory() ? 'root-git-dir' : 'fallback';
  }
  let dir = path.dirname(resolved);
  while (true) {
    const stat = fs.statSync(path.join(dir, '.git'), { throwIfNoEntry: false });
    if (stat) {
      return 'fallback';
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return 'not-git';
    }
    dir = parent;
  }
}

const KNOWN_SAFE_GIT_INDEX_EXTENSIONS = new Set(['TREE', 'REUC', 'UNTR', 'FSMN', 'EOIE', 'IEOT']);

function tryParseGitIndexV2V3(buf: Buffer): VerifyTrackedMediaResult | null {
  // Minimum v2/v3 index: 12-byte DIRC header + 20-byte SHA-1 trailer.
  if (buf.length < 32) {
    return null;
  }
  // Magic "DIRC" (0x44495243)
  if (buf.readUInt32BE(0) !== 0x44495243) {
    return null;
  }
  const version = buf.readUInt32BE(4);
  if (version !== 2 && version !== 3) {
    return null;
  }
  const entryCount = buf.readUInt32BE(8);
  const files: VerifyTrackedMediaFile[] = [];
  let offset = 12;
  const maxContentEnd = buf.length - 20;

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 62 >= maxContentEnd) {
      return null;
    }
    const mode = buf.readUInt32BE(offset + 24);
    // Bail to git ls-files on submodules / gitlinks (mode 0160000).
    if ((mode & 0o170000) === 0o160000) {
      return null;
    }
    const flags = buf.readUInt16BE(offset + 60);
    // Bail on non-zero merge stage or v3 extended flags (skip-worktree / intent-to-add).
    if ((flags & 0x7000) !== 0) {
      return null;
    }
    const pathStart = offset + 62;
    const nulIdx = buf.indexOf(0, pathStart);
    if (nulIdx === -1 || nulIdx >= maxContentEnd) {
      return null;
    }
    const pathLen = nulIdx - pathStart;
    const nameLenFlag = flags & 0x0fff;
    if (nameLenFlag < 0x0fff && pathLen !== nameLenFlag) {
      return null;
    }
    const rawPath = buf.toString('utf8', pathStart, nulIdx);
    const ext = matchTrackedBinaryExtension(rawPath);
    if (ext !== null) {
      files.push({
        path: rawPath.includes('\\') ? rawPath.replaceAll('\\', '/') : rawPath,
        extension: ext,
      });
    }
    const entryLen = nulIdx - offset;
    const pad = 8 - (entryLen & 7);
    offset = nulIdx + pad;
  }

  // Validate trailing extensions: bail to git ls-files on split-index ('link'), sparse ('sdir'),
  // or any unrecognized extension so we remain fail-closed against non-standard index semantics.
  while (offset + 8 <= maxContentEnd) {
    const sig = buf.toString('ascii', offset, offset + 4);
    const extSize = buf.readUInt32BE(offset + 4);
    if (!KNOWN_SAFE_GIT_INDEX_EXTENSIONS.has(sig) || offset + 8 + extSize > maxContentEnd) {
      return null;
    }
    offset += 8 + extSize;
  }

  const trailerLen = buf.length - offset;
  if (trailerLen !== 20 && trailerLen !== 32) {
    return null;
  }

  files.sort((a, b) => fastLocaleCompare(a.path, b.path));
  return {
    ok: files.length === 0,
    isGitRepo: true,
    trackedCount: entryCount,
    files,
  };
}

export function scanTrackedBinaryMedia(
  repoDir: string,
  options?: { execGitLsFiles?: (cwd: string) => string }
): VerifyTrackedMediaResult {
  if (!options?.execGitLsFiles) {
    const gitCtx = detectGitRepoContext(repoDir);
    if (gitCtx === 'not-git') {
      return {
        ok: true,
        isGitRepo: false,
        trackedCount: 0,
        files: [],
      };
    }
    if (gitCtx === 'root-git-dir') {
      try {
        const indexBuf = fs.readFileSync(path.join(path.resolve(repoDir), '.git', 'index'));
        const fast = tryParseGitIndexV2V3(indexBuf);
        if (fast !== null) {
          return fast;
        }
      } catch {
        // Fall through to git ls-files (e.g. brand-new repo with no .git/index yet).
      }
    }
  }
  const runner = options?.execGitLsFiles ?? defaultExecGitLsFiles;
  let stdout: string;
  try {
    stdout = runner(repoDir);
  } catch {
    return {
      ok: true,
      isGitRepo: false,
      trackedCount: 0,
      files: [],
    };
  }

  return parseTrackedBinaryMediaOutput(stdout);
}

export async function scanTrackedBinaryMediaAsync(
  repoDir: string,
  options?: { execGitLsFiles?: (cwd: string) => Promise<string> | string }
): Promise<VerifyTrackedMediaResult> {
  if (!options?.execGitLsFiles) {
    const gitCtx = detectGitRepoContext(repoDir);
    if (gitCtx === 'not-git') {
      return {
        ok: true,
        isGitRepo: false,
        trackedCount: 0,
        files: [],
      };
    }
    if (gitCtx === 'root-git-dir') {
      try {
        const indexBuf = await fs.promises.readFile(path.join(path.resolve(repoDir), '.git', 'index'));
        const fast = tryParseGitIndexV2V3(indexBuf);
        if (fast !== null) {
          return fast;
        }
      } catch {
        // Fall through to git ls-files (e.g. brand-new repo with no .git/index yet).
      }
    }
  }
  const runner = options?.execGitLsFiles ?? defaultExecGitLsFilesAsync;
  let stdout: string;
  try {
    stdout = await runner(repoDir);
  } catch {
    return {
      ok: true,
      isGitRepo: false,
      trackedCount: 0,
      files: [],
    };
  }

  return parseTrackedBinaryMediaOutput(stdout);
}

function readOptionalUtf8(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function checkBrandkitManifest(
  repoDir: string,
  siteConfig: KinloomSiteConfig
): VerifyBrandkitManifestResult {
  const expected = resolveExpectedBrandkitProfile(siteConfig);
  const warnings: string[] = [];

  const manifestRaw = readOptionalUtf8(path.join(repoDir, 'public', 'site.webmanifest'));
  let manifestName: string | null = null;
  let manifestShortName: string | null = null;
  if (manifestRaw !== null) {
    const manifestDrift = checkWebManifestDrift(manifestRaw, expected);
    manifestName = manifestDrift.manifestName;
    manifestShortName = manifestDrift.manifestShortName;
    if (manifestDrift.driftMessage) {
      warnings.push(`public/${manifestDrift.driftMessage}`);
    }
  }

  const faviconLightRaw = readOptionalUtf8(path.join(repoDir, 'public', 'favicon-light.svg'));
  let faviconLightAccent: string | null = null;
  if (faviconLightRaw !== null) {
    const faviconDrift = checkFaviconLightAccentDrift(faviconLightRaw, expected);
    faviconLightAccent = faviconDrift.actualAccent;
    if (faviconDrift.driftMessage) {
      warnings.push(`public/${faviconDrift.driftMessage}`);
    }
  }

  const swRaw = readOptionalUtf8(path.join(repoDir, 'public', 'sw.js'));
  let swAccent: string | null = null;
  if (swRaw !== null) {
    const swDrift = checkServiceWorkerAccentDrift(swRaw, expected);
    swAccent = swDrift.actualAccent;
    if (swDrift.driftMessage) {
      warnings.push(`public/${swDrift.driftMessage}`);
    }
  }

  return {
    ok: warnings.length === 0,
    manifestPath: 'public/site.webmanifest',
    manifestExists: manifestRaw !== null,
    configuredTitle: expected.siteTitle,
    expectedAccent: expected.expectedAccent,
    manifestName,
    manifestShortName,
    faviconLightAccent,
    swAccent,
    warnings,
  };
}

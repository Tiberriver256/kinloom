import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  extractYamlBlockId,
  isPlainYamlRecord,
  parseBlocksById,
  parseMatchingYamlBlocks,
  splitTopLevelYamlList,
} from '../shared/yamlScanner.js';
import type { ArchiveYamlBlocks, ContextYamlLocation, LooseYamlRecord } from './types.js';

export { extractYamlBlockId, parseBlocksById, parseMatchingYamlBlocks, splitTopLevelYamlList };

function stripYamlQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractAnyYamlBlockId(block: string): string | null {
  const fast = extractYamlBlockId(block);
  if (fast) {
    return fast;
  }
  const match = /^\s+id:\s*(.*)$/m.exec(block);
  if (!match?.[1]) {
    return null;
  }
  const cleaned = stripYamlQuotes(match[1]);
  return cleaned.length > 0 ? cleaned : null;
}

export function extractRawYamlBlockById(blocks: readonly string[], id: string): string | null {
  if (!id) {
    return null;
  }
  for (const block of blocks) {
    if (extractAnyYamlBlockId(block) === id) {
      return block;
    }
  }
  return null;
}

export function indexYamlBlockLocations(
  text: string | null,
  relFile: string
): Map<string, ContextYamlLocation> {
  const locations = new Map<string, ContextYamlLocation>();
  if (!text) {
    return locations;
  }
  const normalized = text.includes('\r') ? text.replaceAll('\r\n', '\n') : text;
  const lines = normalized.split('\n');
  const blockStarts: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]?.startsWith('- ')) {
      blockStarts.push(i);
    }
  }

  for (let b = 0; b < blockStarts.length; b += 1) {
    const startIdx = blockStarts[b];
    if (startIdx === undefined) {
      continue;
    }
    const nextStart = blockStarts[b + 1] ?? lines.length;
    let endIdx = nextStart - 1;
    while (endIdx > startIdx) {
      const candidate = lines[endIdx] ?? '';
      if (candidate.trim().length === 0 || candidate.startsWith('#')) {
        endIdx -= 1;
      } else {
        break;
      }
    }
    const blockSlice = lines.slice(startIdx, endIdx + 1).join('\n');
    const id = extractAnyYamlBlockId(blockSlice);
    if (id && !locations.has(id)) {
      locations.set(id, {
        file: relFile,
        line: startIdx + 1,
        endLine: endIdx + 1,
      });
    }
  }

  return locations;
}

export function isPlainRecord(value: unknown): value is LooseYamlRecord {
  return isPlainYamlRecord(value);
}

export function asNonEmptyString(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).trim();
}

export function extractNumericXref(xref: unknown): string | null {
  if (typeof xref !== 'string') {
    return null;
  }
  const match = /(\d{6,})/.exec(xref);
  return match?.[1] ?? null;
}

export function formatLifespan(person: LooseYamlRecord): string {
  const birth = asNonEmptyString(person['birth_edtf']) || '?';
  const death = asNonEmptyString(person['death_edtf']) || '?';
  return `${birth} - ${death}`;
}

export async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export async function loadArchiveYamlBlocks(repoDir: string, dataDir: string): Promise<ArchiveYamlBlocks> {
  const [
    configText,
    peopleText,
    kinshipText,
    eventsText,
    placesText,
    sourcesText,
    mediaText,
    narrativesText,
  ] = await Promise.all([
    readOptionalUtf8(path.join(repoDir, 'kinloom.config.yaml')).then(
      (text) => text || readOptionalUtf8(path.join(dataDir, 'kinloom.config.yaml'))
    ),
    readOptionalUtf8(path.join(dataDir, 'people.yaml')),
    readOptionalUtf8(path.join(dataDir, 'kinship.yaml')),
    readOptionalUtf8(path.join(dataDir, 'events.yaml')),
    readOptionalUtf8(path.join(dataDir, 'places.yaml')),
    readOptionalUtf8(path.join(dataDir, 'sources.yaml')),
    readOptionalUtf8(path.join(dataDir, 'media.yaml')),
    readOptionalUtf8(path.join(dataDir, 'narratives.yaml')),
  ]);

  return {
    configText,
    rawTexts: {
      peopleText,
      kinshipText,
      eventsText,
      placesText,
      sourcesText,
      mediaText,
      narrativesText,
    },
    peopleBlocks: splitTopLevelYamlList(peopleText),
    kinshipBlocks: splitTopLevelYamlList(kinshipText),
    eventBlocks: splitTopLevelYamlList(eventsText),
    placeBlocks: splitTopLevelYamlList(placesText),
    sourceBlocks: splitTopLevelYamlList(sourcesText),
    mediaBlocks: splitTopLevelYamlList(mediaText),
    narrativeBlocks: splitTopLevelYamlList(narrativesText),
  };
}

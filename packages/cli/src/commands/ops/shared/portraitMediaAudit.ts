import path from 'node:path';
import {
  extractLatestEdtfYear,
  fastLocaleCompare,
  getCurrentReferenceYear,
  getMediaPersonIds,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type PrivacyConfig,
  type RawEvent,
  type RawPerson,
  resolveEffectiveLiving,
  type SourceRecord,
} from '@kinloom/core';
import { normalizeMediaFilePath } from './mediaFiles.js';

export const PORTRAIT_MEDIA_FINDING_CATEGORIES = [
  'non_person_portrait_url',
  'portrait_url_person_mismatch',
  'headstone_portrait_has_real_photo',
  'non_person_family_photo',
  'multi_person_solo_portrait',
  'living_portrait_assigned',
  'obituary_descendant_gap',
] as const;

export type PortraitMediaFindingCategory = (typeof PORTRAIT_MEDIA_FINDING_CATEGORIES)[number];

export type PortraitMediaFindingSeverity = 'error' | 'warning' | 'info';

export type NonPersonSubjectKind =
  'document_or_record' | 'gravestone_or_headstone' | 'object_or_artifact' | 'place_or_building';

export interface NonPersonSubjectMatch {
  readonly subjectKind: NonPersonSubjectKind;
  readonly matchedIn: 'file' | 'caption';
  readonly token: string;
}

export interface PortraitMediaFinding {
  readonly category: PortraitMediaFindingCategory;
  readonly severity: PortraitMediaFindingSeverity;
  readonly entityType: 'person' | 'media';
  readonly entityId: string;
  readonly personId?: string | undefined;
  readonly mediaId?: string | undefined;
  readonly file?: string | undefined;
  readonly detail?: string | undefined;
  readonly candidateMediaIds?: readonly string[] | undefined;
  readonly sourceIds?: readonly string[] | undefined;
  readonly recordedChildrenCount?: number | undefined;
  readonly deathYear?: number | undefined;
  readonly message: string;
}

export interface PortraitMediaAuditInput {
  readonly people: readonly RawPerson[];
  readonly media: readonly MediaItem[];
  readonly kinship: readonly KinshipEdge[];
  readonly sources: readonly SourceRecord[];
  readonly events?: readonly RawEvent[] | undefined;
  readonly narratives?: readonly Narrative[] | undefined;
  readonly privacy?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly precomputedLivingIds?: ReadonlySet<string> | undefined;
}

export interface PortraitMediaAuditSummary {
  readonly ok: boolean;
  readonly strictOk: boolean;
  /** Documents that analysis inspects raw, pre-filtered archive YAML without redacting inputs. */
  readonly privacyFilter: 'raw';
  readonly stripLivingPortraits: boolean;
  readonly peopleChecked: number;
  readonly mediaChecked: number;
  readonly sourcesChecked: number;
  readonly counts: Readonly<Record<PortraitMediaFindingCategory, number>>;
  readonly findings: readonly PortraitMediaFinding[];
  readonly advisories: readonly PortraitMediaFinding[];
  readonly errors: readonly PortraitMediaFinding[];
  readonly warnings: readonly PortraitMediaFinding[];
}

export const OBITUARY_AUDIT_MIN_DEATH_YEAR = 1980;

const NON_PERSON_PORTRAIT_MEDIA_KINDS: ReadonlySet<MediaItem['kind']> = new Set([
  'milestone',
  'document_scan',
  'record_scan',
  'video_story',
  'audio_oral_history',
]);

const DOCUMENT_OR_RECORD_FILE_RE =
  /(?:^|[/_-])(?:scan|document|record|census|clipping|newspaper|certificate|manifest|deed|probate|will|draft[-_]?card|passenger[-_]?list|register|ledger|transcript|diploma|license|licence)(?:$|[/_.-])/i;

const OBITUARY_FILE_RE = /(?:^|[/_-])(?:obituary|obit)(?:$|[/_.-])/i;

const OBITUARY_PORTRAIT_FILE_CUE_RE = /(?:^|[/_-])(?:portrait|headshot|photo(?:graph)?)(?:$|[/_.-])/i;

const OBITUARY_DOCUMENT_FILE_CUE_RE = /(?:^|[/_-])(?:notice|text|article)(?:$|[/_.-])/i;

const DOCUMENT_OR_RECORD_CAPTION_RE =
  /\b(?:newspaper\s+clipping|press\s+clipping|obituary\s+clipping|census\s+(?:schedule|sheet|page|record|enumeration|return)|death\s+certificate|birth\s+certificate|marriage\s+(?:certificate|license|bond|return|register)|baptism(?:al)?\s+(?:record|register|certificate)|draft\s+(?:registration\s+)?card|passenger\s+(?:manifest|list)|land\s+(?:deed|patent|grant)|probate\s+(?:record|packet|file)|will\s+book|document\s+scan|record\s+scan|front\s+page\s+of)\b/i;

const GRAVESTONE_FILE_RE =
  /(?:^|[/_-])(?:headstone|gravestone|tombstone|grave[-_]?marker|gravemarker|monument|tomb|burial[-_]?marker|memorial[-_]?stone)(?:$|[/_.-])/i;

const GRAVESTONE_CAPTION_RE =
  /\b(?:headstone|gravestone|tombstone|grave\s+marker|burial\s+marker|cemetery\s+monument|granite\s+marker|memorial\s+stone)\b/i;

const OBJECT_OR_ARTIFACT_FILE_RE =
  /(?:^|[/_-])(?:medallion|watch[-_]?fob|watchfob|fob|veteran[-_]?star|gar[-_]?star|bronze[-_]?star|flag[-_]?holder|medal|badge|plaque|trophy|bible|heirloom|artifact|crest|coat[-_]?of[-_]?arms|emblem|coin)(?:$|[/_.-])/i;

const OBJECT_OR_ARTIFACT_CAPTION_RE =
  /\b(?:medallion|watch\s+fob|fob|veteran(?:'s|s)?\s+star|g\.?a\.?r\.?\s+star|grave\s+flag\s+holder|bronze\s+star\s+marker|family\s+bible|bible\s+page|bronze\s+plaque|memorial\s+plaque|coat\s+of\s+arms|commemorative\s+(?:medal|coin|token|badge)|service\s+medal)\b/i;

const PLACE_OR_BUILDING_FILE_RE =
  /(?:^|[/_-])(?:place|church|meetinghouse|meeting[-_]?house|cathedral|chapel|synagogue|mosque|temple|courthouse|depot|train[-_]?station|railroad[-_]?station|skyline|streetscape|downtown|main[-_]?street|hotel|motel|lobby|river|creek|riverfront|harbor|harbour|canal|dike|dyke|levee|bridge|homestead|farmstead|farmhouse|barn|schoolhouse|mill|warehouse|building|storefront|cemetery[-_]?(?:lawn|view|gate|entrance)|unmarked[-_]?(?:grave|cemetery|plot))(?:$|[/_.-])/i;

const PLACE_OR_BUILDING_CAPTION_RE =
  /\b(?:church|meeting\s*house|meetinghouse|cathedral|chapel|synagogue|courthouse|railroad\s+depot|train\s+depot|train\s+station|depot|skyline|streetscape|hotel\s+lobby|hotel\s+exterior|historic\s+hotel|hotel|river\s+bank|riverfront|river\s+view|river|dike|dyke|levee|stone\s+homestead|historic\s+homestead|farmstead|schoolhouse|building\s+exterior|brick\s+building|unmarked\s+(?:cemetery|grave|plot)|cemetery\s+lawn|cemetery\s+view|cemetery\s+gate|aerial\s+view|street\s+view|exterior\s+view|interior\s+view|main\s+street)\b/gi;

const INANIMATE_SUBJECT_CUE_RE =
  /\b(?:(?:exterior|interior|front|facade|aerial|street|panoramic|historic)\s+view\s+of|exterior\s+of|interior\s+of|facade\s+of|lobby\s+of|close[- ]up\s+of|photograph\s+of\s+(?:the\s+|a\s+|an\s+)?(?:historic\s+|old\s+|bronze\s+|brass\s+|stone\s+|brick\s+|wooden\s+)?(?:church|meeting\s*house|meetinghouse|courthouse|depot|station|hotel|river|dike|dyke|building|homestead|medallion|watch\s+fob|fob|star|bible|cemetery|headstone|gravestone|monument)|(?:built|erected|constructed)\s+(?:in\s+)?\d{4})\b/i;

const PERSON_PORTRAIT_CUE_RE =
  /\b(?:(?:studio|outdoor|formal|candid|family|group|wedding|graduation|military|daguerreotype|tintype|ambrotype|cabinet[- ]card|school|childhood|youth|senior|bridal|obituary|obit)\s+(?:portrait|photo(?:graph)?|snapshot|picture)|(?:studio\s+)?cabinet[- ]card|carte\s+de\s+visite|daguerreotype|tintype|ambrotype|portrait\s+(?:of|from)|headshot(?:\s+(?:of|from))?|likeness\s+of|family\s+gathering)\b/i;

const PERSON_POSE_OR_ATTIRE_CUE_RE =
  /\b(?:seated|standing\s+(?:in\s+front|outside|beside|by|next|with|on|near|at|holding|wearing)|posing|posed|smiling|wearing|dressed\s+in|holding\s+(?:a|an|her|his|their))\b/i;

const SETTING_PREPOSITION_BEFORE_RE =
  /\b(?:in\s+front\s+of|outside|beside|next\s+to|near|behind|on\s+the\s+steps\s+of|along|at|by|from)\s+(?:the\s+|a\s+|an\s+|their\s+|his\s+|her\s+)?(?:[A-Z][a-z.'-]+\s+){0,4}$/;

const OBITUARY_SOURCE_TYPE_RE = /\b(?:obituar(?:y|ies)|obit)\b/i;
const OBITUARY_SOURCE_ID_RE = /(?:^|[_-])(?:obituary|obit)(?:$|[_-])/i;
const OBITUARY_TEXT_RE = /\b(?:obituar(?:y|ies)|funeral\s+notice|death\s+notice)\b/i;

const OBITUARY_OMITS_LIVING_RE =
  /\b(?:(?:omits?|omitted|omitting|withholds?|withheld|withholding|redacts?|redacted|excludes?|excluded|suppresses?|suppressed)\b[^.\n;]{0,60}\b(?:living|survivors?|surviving|relatives?|children|family\s+members?)|living\s+(?:survivors?|relatives?|children)\s+(?:omitted|withheld|redacted|excluded))\b/i;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getFileBasename(filePath: string): string {
  const normalized = normalizeMediaFilePath(filePath);
  if (!normalized) {
    return '';
  }
  return path.posix.basename(normalized);
}

function areAllPlaceCaptionMatchesSettingOnly(caption: string): boolean {
  PLACE_OR_BUILDING_CAPTION_RE.lastIndex = 0;
  let foundAny = false;
  let match = PLACE_OR_BUILDING_CAPTION_RE.exec(caption);
  while (match !== null) {
    foundAny = true;
    const prefix = caption.slice(0, match.index);
    if (!SETTING_PREPOSITION_BEFORE_RE.test(prefix)) {
      return false;
    }
    match = PLACE_OR_BUILDING_CAPTION_RE.exec(caption);
  }
  return foundAny;
}

function firstPlaceCaptionMatch(caption: string): string | null {
  PLACE_OR_BUILDING_CAPTION_RE.lastIndex = 0;
  const match = PLACE_OR_BUILDING_CAPTION_RE.exec(caption);
  return match ? match[0] : null;
}

/**
 * Classifies whether a media file path and caption strongly indicate a non-person visual
 * subject (document/record scan, gravestone, inanimate object, or place/building) while
 * guarding against false positives on portraits or photos that merely mention a setting or attire.
 */
export function classifyNonPersonMediaSubject(input: {
  readonly file: string;
  readonly caption?: string | undefined;
  readonly includeHeadstones: boolean;
}): NonPersonSubjectMatch | null {
  const basename = getFileBasename(input.file);
  const caption = (input.caption ?? '').trim();

  // 1. Document, clipping, or record scans are never portraits or family photos.
  const docFile = DOCUMENT_OR_RECORD_FILE_RE.exec(basename);
  if (docFile) {
    return {
      subjectKind: 'document_or_record',
      matchedIn: 'file',
      token: docFile[0].replace(/^[/_-]+|[/_.-]+$/g, ''),
    };
  }
  const docCaption = caption ? DOCUMENT_OR_RECORD_CAPTION_RE.exec(caption) : null;
  if (docCaption) {
    return {
      subjectKind: 'document_or_record',
      matchedIn: 'caption',
      token: docCaption[0],
    };
  }
  const obitFile = OBITUARY_FILE_RE.exec(basename);
  if (obitFile) {
    const hasObitDocCue = OBITUARY_DOCUMENT_FILE_CUE_RE.test(basename);
    const hasObitPortraitCue =
      !hasObitDocCue &&
      (OBITUARY_PORTRAIT_FILE_CUE_RE.test(basename) ||
        (caption.length > 0 && PERSON_PORTRAIT_CUE_RE.test(caption)));
    if (!hasObitPortraitCue) {
      return {
        subjectKind: 'document_or_record',
        matchedIn: 'file',
        token: obitFile[0].replace(/^[/_-]+|[/_.-]+$/g, ''),
      };
    }
  }

  // 2. Headstones / gravestones are flagged when auditing portrait/family_photo media kinds,
  //    but allowed when auditing person.portrait_url fallback assignments.
  if (input.includeHeadstones) {
    const graveFile = GRAVESTONE_FILE_RE.exec(basename);
    if (graveFile) {
      return {
        subjectKind: 'gravestone_or_headstone',
        matchedIn: 'file',
        token: graveFile[0].replace(/^[/_-]+|[/_.-]+$/g, ''),
      };
    }
    const graveCaption = caption ? GRAVESTONE_CAPTION_RE.exec(caption) : null;
    if (graveCaption) {
      return {
        subjectKind: 'gravestone_or_headstone',
        matchedIn: 'caption',
        token: graveCaption[0],
      };
    }
  }

  const hasInanimateCue = caption.length > 0 && INANIMATE_SUBJECT_CUE_RE.test(caption);
  const hasPersonCue =
    caption.length > 0 &&
    !hasInanimateCue &&
    (PERSON_PORTRAIT_CUE_RE.test(caption) || PERSON_POSE_OR_ATTIRE_CUE_RE.test(caption));

  // 3. Inanimate objects and artifacts (watch fobs, medallions, veteran stars, bibles).
  if (!hasPersonCue) {
    const objFile = OBJECT_OR_ARTIFACT_FILE_RE.exec(basename);
    if (objFile) {
      return {
        subjectKind: 'object_or_artifact',
        matchedIn: 'file',
        token: objFile[0].replace(/^[/_-]+|[/_.-]+$/g, ''),
      };
    }
    const objCaption = caption ? OBJECT_OR_ARTIFACT_CAPTION_RE.exec(caption) : null;
    if (objCaption) {
      return {
        subjectKind: 'object_or_artifact',
        matchedIn: 'caption',
        token: objCaption[0],
      };
    }
  }

  // 4. Historic places, buildings, skylines, rivers, dikes, and unmarked cemetery lawns.
  const isSettingOnlyCaption =
    caption.length > 0 && !hasInanimateCue && areAllPlaceCaptionMatchesSettingOnly(caption);
  const hasExplicitPlaceFilePrefix =
    /^(?:place|scene|streetscape|skyline|cemetery[-_](?:lawn|view|gate)|unmarked[-_])/i.test(basename);

  if (!hasPersonCue) {
    const placeFile = PLACE_OR_BUILDING_FILE_RE.exec(basename);
    if (placeFile && (!isSettingOnlyCaption || hasExplicitPlaceFilePrefix)) {
      return {
        subjectKind: 'place_or_building',
        matchedIn: 'file',
        token: placeFile[0].replace(/^[/_-]+|[/_.-]+$/g, ''),
      };
    }
    if (caption) {
      const placeToken = firstPlaceCaptionMatch(caption);
      if (placeToken !== null && (hasInanimateCue || !isSettingOnlyCaption)) {
        return {
          subjectKind: 'place_or_building',
          matchedIn: 'caption',
          token: placeToken,
        };
      }
    }
  }

  return null;
}

export function isObituarySourceRecord(source: SourceRecord): boolean {
  return (
    OBITUARY_SOURCE_TYPE_RE.test(source.source_type) ||
    OBITUARY_SOURCE_ID_RE.test(source.id) ||
    OBITUARY_TEXT_RE.test(source.citation)
  );
}

export function obituaryCitationOmitsLiving(text: string): boolean {
  return OBITUARY_OMITS_LIVING_RE.test(text);
}

function buildChildrenByParentMap(kinship: readonly KinshipEdge[]): Map<string, Set<string>> {
  const childrenByParent = new Map<string, Set<string>>();
  const addChild = (parentId: string, childId: string): void => {
    let set = childrenByParent.get(parentId);
    if (!set) {
      set = new Set<string>();
      childrenByParent.set(parentId, set);
    }
    set.add(childId);
  };
  for (const edge of kinship) {
    if (edge.relation === 'parent') {
      addChild(edge.from, edge.to);
    } else if (edge.relation === 'child') {
      addChild(edge.to, edge.from);
    }
  }
  return childrenByParent;
}

function createEmptyCategoryCounts(): Record<PortraitMediaFindingCategory, number> {
  return {
    non_person_portrait_url: 0,
    portrait_url_person_mismatch: 0,
    headstone_portrait_has_real_photo: 0,
    non_person_family_photo: 0,
    multi_person_solo_portrait: 0,
    living_portrait_assigned: 0,
    obituary_descendant_gap: 0,
  };
}

const SEVERITY_SORT_RANK: Readonly<Record<PortraitMediaFindingSeverity, number>> = {
  error: 0,
  warning: 1,
  info: 2,
};

function compareFindings(a: PortraitMediaFinding, b: PortraitMediaFinding): number {
  return (
    SEVERITY_SORT_RANK[a.severity] - SEVERITY_SORT_RANK[b.severity] ||
    fastLocaleCompare(a.category, b.category) ||
    fastLocaleCompare(a.entityId, b.entityId) ||
    fastLocaleCompare(a.mediaId ?? '', b.mediaId ?? '') ||
    fastLocaleCompare(a.file ?? '', b.file ?? '')
  );
}

/**
 * Pure, deterministic auditor for portrait/media hygiene and modern obituary descendant
 * coverage across local archive YAML data.
 *
 * Privacy note: Operates on raw, pre-filtered YAML (`privacyFilter: 'raw'`). Findings for
 * effective-living people emit only `personId` (never names or birth dates) so living PII
 * cannot leak into audit output or CI logs.
 */
export function analyzePortraitMediaHygiene(input: PortraitMediaAuditInput): PortraitMediaAuditSummary {
  const referenceYear = input.referenceYear ?? input.privacy?.referenceYear ?? getCurrentReferenceYear();
  const stripLivingPortraits = input.privacy?.stripLivingPortraits !== false;

  const mediaByNormalizedFile = new Map<string, MediaItem[]>();
  const nonPersonMediaIds = new Set<string>();
  const realPortraitMediaByPersonId = new Map<string, MediaItem[]>();

  const errors: PortraitMediaFinding[] = [];
  const warnings: PortraitMediaFinding[] = [];
  const advisories: PortraitMediaFinding[] = [];

  // Pass 1: Audit media.yaml entries and build normalized file + real-portrait indices in a single pass.
  for (const item of input.media) {
    const normalizedFile = normalizeMediaFilePath(item.file);
    if (normalizedFile) {
      let list = mediaByNormalizedFile.get(normalizedFile);
      if (!list) {
        list = [];
        mediaByNormalizedFile.set(normalizedFile, list);
      }
      list.push(item);
    }

    const linkedPersonIds = getMediaPersonIds(item);

    if (item.kind === 'portrait' && linkedPersonIds.length > 1) {
      warnings.push({
        category: 'multi_person_solo_portrait',
        severity: 'warning',
        entityType: 'media',
        entityId: item.id,
        mediaId: item.id,
        file: item.file,
        detail: `${linkedPersonIds.length} linked people`,
        message: `media '${item.id}' (${item.file}) is kind 'portrait' with ${linkedPersonIds.length} linked people (${linkedPersonIds.join(', ')}); use kind 'family_photo' instead.`,
      });
    }

    let isNonPersonSubject = false;
    if (item.kind === 'family_photo' || item.kind === 'portrait') {
      const subjectMatch = classifyNonPersonMediaSubject({
        file: item.file,
        caption: item.caption,
        includeHeadstones: true,
      });
      if (subjectMatch !== null) {
        isNonPersonSubject = true;
        nonPersonMediaIds.add(item.id);
        const suggestedKind =
          subjectMatch.subjectKind === 'gravestone_or_headstone'
            ? 'headstone'
            : subjectMatch.subjectKind === 'document_or_record'
              ? 'record_scan'
              : 'milestone';
        warnings.push({
          category: 'non_person_family_photo',
          severity: 'warning',
          entityType: 'media',
          entityId: item.id,
          mediaId: item.id,
          file: item.file,
          detail: `${subjectMatch.subjectKind} (${subjectMatch.matchedIn}: '${subjectMatch.token}')`,
          message: `media '${item.id}' (${item.file}) has kind '${item.kind}' but ${subjectMatch.matchedIn} matches ${subjectMatch.subjectKind} ('${subjectMatch.token}'); reclassify as '${suggestedKind}' so it is not rendered as a person avatar.`,
        });
      }
    }

    if (item.kind === 'portrait' && !isNonPersonSubject) {
      for (const personId of linkedPersonIds) {
        let list = realPortraitMediaByPersonId.get(personId);
        if (!list) {
          list = [];
          realPortraitMediaByPersonId.set(personId, list);
        }
        list.push(item);
      }
    }
  }

  // Pass 2: Audit people.yaml portrait_url assignments and living-portrait policy.
  const effectiveLivingIds: ReadonlySet<string> =
    input.precomputedLivingIds ??
    (() => {
      const computed = new Set<string>();
      for (const person of input.people) {
        if (resolveEffectiveLiving(person, input.privacy, referenceYear)) {
          computed.add(person.id);
        }
      }
      return computed;
    })();

  for (const person of input.people) {
    const isLiving = effectiveLivingIds.has(person.id);

    const portraitUrl = person.portrait_url?.trim() ?? '';
    if (!portraitUrl) {
      continue;
    }

    if (isLiving && stripLivingPortraits) {
      errors.push({
        category: 'living_portrait_assigned',
        severity: 'error',
        entityType: 'person',
        entityId: person.id,
        personId: person.id,
        file: portraitUrl,
        detail: 'stripLivingPortraits=true',
        message: `person '${person.id}' is effective-living with portrait_url '${portraitUrl}' while privacy.stripLivingPortraits is enabled; clear portrait_url or set privacy.stripLivingPortraits: false for private archives.`,
      });
    }

    const normalizedPortrait = normalizeMediaFilePath(portraitUrl);
    const matchingMedia = normalizedPortrait ? (mediaByNormalizedFile.get(normalizedPortrait) ?? []) : [];

    if (matchingMedia.length > 0) {
      // Check wrong-person portrait/headstone linkage.
      const unionLinkedPeople = new Set<string>();
      for (const item of matchingMedia) {
        for (const pid of getMediaPersonIds(item)) {
          unionLinkedPeople.add(pid);
        }
      }
      if (unionLinkedPeople.size > 0 && !unionLinkedPeople.has(person.id)) {
        const linkedSorted = [...unionLinkedPeople].toSorted(fastLocaleCompare);
        const mediaIds = matchingMedia.map((m) => m.id).toSorted(fastLocaleCompare);
        errors.push({
          category: 'portrait_url_person_mismatch',
          severity: 'error',
          entityType: 'person',
          entityId: person.id,
          personId: person.id,
          mediaId: mediaIds[0],
          file: portraitUrl,
          detail: `linked to ${linkedSorted.join(', ')}`,
          message: `person '${person.id}' portrait_url '${portraitUrl}' matches ${mediaIds.join(', ')} linked to ${linkedSorted.join(', ')} rather than '${person.id}'.`,
        });
      }

      const hasAllowedPersonOrHeadstoneKind = matchingMedia.some(
        (m) => m.kind === 'portrait' || m.kind === 'family_photo' || m.kind === 'headstone'
      );
      const isHeadstoneOnly = matchingMedia.every((m) => m.kind === 'headstone') && matchingMedia.length > 0;

      if (!hasAllowedPersonOrHeadstoneKind) {
        const kinds = [...new Set(matchingMedia.map((m) => m.kind))].toSorted(fastLocaleCompare);
        const mediaIds = matchingMedia.map((m) => m.id).toSorted(fastLocaleCompare);
        errors.push({
          category: 'non_person_portrait_url',
          severity: 'error',
          entityType: 'person',
          entityId: person.id,
          personId: person.id,
          mediaId: mediaIds[0],
          file: portraitUrl,
          detail: `kind=${kinds.join(',')}`,
          message: `person '${person.id}' portrait_url '${portraitUrl}' points to non-person media ${mediaIds.join(', ')} (kind: ${kinds.join(', ')}); use a real portrait, family photo, or headstone fallback.`,
        });
      } else if (!isHeadstoneOnly) {
        // Non-headstone media: still verify filename/caption does not depict a non-person subject.
        let subjectMatch: NonPersonSubjectMatch | null = null;
        let matchedMediaId: string | undefined;
        for (const m of matchingMedia) {
          if (m.kind === 'headstone' || NON_PERSON_PORTRAIT_MEDIA_KINDS.has(m.kind)) {
            continue;
          }
          const candidate = classifyNonPersonMediaSubject({
            file: portraitUrl,
            caption: m.caption,
            includeHeadstones: false,
          });
          if (candidate !== null) {
            subjectMatch = candidate;
            matchedMediaId = m.id;
            break;
          }
        }
        if (subjectMatch !== null) {
          errors.push({
            category: 'non_person_portrait_url',
            severity: 'error',
            entityType: 'person',
            entityId: person.id,
            personId: person.id,
            mediaId: matchedMediaId,
            file: portraitUrl,
            detail: `${subjectMatch.subjectKind} (${subjectMatch.matchedIn}: '${subjectMatch.token}')`,
            message: `person '${person.id}' portrait_url '${portraitUrl}' appears to be a non-person ${subjectMatch.subjectKind} (${subjectMatch.matchedIn}: '${subjectMatch.token}'); clear portrait_url or replace with a portrait or headstone.`,
          });
        }
      } else {
        // Headstone fallback IS allowed — warn if a genuine kind: portrait also exists for this person.
        const realPortraits = realPortraitMediaByPersonId.get(person.id) ?? [];
        if (realPortraits.length > 0) {
          const candidateIds = realPortraits.map((m) => m.id).toSorted(fastLocaleCompare);
          const candidateFiles = realPortraits.map((m) => m.file).toSorted(fastLocaleCompare);
          warnings.push({
            category: 'headstone_portrait_has_real_photo',
            severity: 'warning',
            entityType: 'person',
            entityId: person.id,
            personId: person.id,
            mediaId: matchingMedia[0]?.id,
            file: portraitUrl,
            candidateMediaIds: candidateIds,
            detail: `upgrade to ${candidateIds.join(', ')}`,
            message: `person '${person.id}' uses headstone fallback '${portraitUrl}' even though real portrait media exists (${candidateIds.join(', ')}: ${candidateFiles.join(', ')}); prefer the real portrait.`,
          });
        }
      }
    } else {
      // Uncatalogued portrait_url path: still check filename for obvious non-person assets
      // (allowing headstone filenames as valid fallbacks).
      const subjectMatch = classifyNonPersonMediaSubject({
        file: portraitUrl,
        includeHeadstones: false,
      });
      if (subjectMatch !== null) {
        errors.push({
          category: 'non_person_portrait_url',
          severity: 'error',
          entityType: 'person',
          entityId: person.id,
          personId: person.id,
          file: portraitUrl,
          detail: `${subjectMatch.subjectKind} (${subjectMatch.matchedIn}: '${subjectMatch.token}')`,
          message: `person '${person.id}' portrait_url '${portraitUrl}' appears to be a non-person ${subjectMatch.subjectKind} (${subjectMatch.matchedIn}: '${subjectMatch.token}'); clear portrait_url or replace with a portrait or headstone.`,
        });
      }
    }
  }

  // Pass 3: Advisory obituary descendant coverage audit for modern decedents (died >= 1980).
  const obituarySourceById = new Map<string, SourceRecord>();
  const obituarySources: SourceRecord[] = [];
  for (const src of input.sources) {
    if (isObituarySourceRecord(src)) {
      obituarySourceById.set(src.id, src);
      obituarySources.push(src);
    }
  }

  const obituaryEvidenceByPersonId = new Map<
    string,
    { sourceIds: Set<string>; omitsLiving: boolean; omissionEvidence: string[] }
  >();

  const recordObituaryForPerson = (personId: string, sourceId: string, textToInspect: string): void => {
    let bucket = obituaryEvidenceByPersonId.get(personId);
    if (!bucket) {
      bucket = { sourceIds: new Set<string>(), omitsLiving: false, omissionEvidence: [] };
      obituaryEvidenceByPersonId.set(personId, bucket);
    }
    bucket.sourceIds.add(sourceId);
    if (obituaryCitationOmitsLiving(textToInspect)) {
      bucket.omitsLiving = true;
      bucket.omissionEvidence.push(sourceId);
    }
  };

  let allSourcesById: Map<string, SourceRecord> | null = null;
  const getSourceById = (sourceId: string): SourceRecord | undefined => {
    if (allSourcesById === null) {
      allSourcesById = new Map<string, SourceRecord>();
      for (const src of input.sources) {
        allSourcesById.set(src.id, src);
      }
    }
    return allSourcesById.get(sourceId);
  };

  const hasAnyObituarySource = obituarySourceById.size > 0;

  for (const event of input.events ?? []) {
    if (event.participants.length === 0 || event.sources.length === 0) {
      continue;
    }
    for (const ref of event.sources) {
      const obitSrc = hasAnyObituarySource ? obituarySourceById.get(ref.source_id) : undefined;
      const detail = ref.citation_detail ?? '';
      const isObit = obitSrc !== undefined || (detail.length >= 7 && OBITUARY_TEXT_RE.test(detail));
      if (!isObit) {
        continue;
      }
      const src = obitSrc ?? getSourceById(ref.source_id);
      const combinedText = src ? `${src.citation}\n${detail}` : detail;
      for (const participant of event.participants) {
        recordObituaryForPerson(participant.person_id, ref.source_id, combinedText);
      }
    }
  }

  if (hasAnyObituarySource) {
    for (const item of input.media) {
      if (!item.source_id) {
        continue;
      }
      const src = obituarySourceById.get(item.source_id);
      if (!src) {
        continue;
      }
      const combinedText = `${src.citation}\n${item.caption}`;
      for (const personId of getMediaPersonIds(item)) {
        recordObituaryForPerson(personId, src.id, combinedText);
      }
    }

    for (const narrative of input.narratives ?? []) {
      const targetPersonId =
        narrative.subject_person_id ??
        (narrative.person_ids.length === 1 ? narrative.person_ids[0] : undefined);
      if (!targetPersonId || narrative.source_ids.length === 0) {
        continue;
      }
      for (const sourceId of narrative.source_ids) {
        const src = obituarySourceById.get(sourceId);
        if (src) {
          recordObituaryForPerson(targetPersonId, src.id, src.citation);
        }
      }
    }
  }

  if (obituaryEvidenceByPersonId.size > 0 || obituarySources.length > 0) {
    const childrenByParent = buildChildrenByParentMap(input.kinship);

    for (const person of input.people) {
      if (effectiveLivingIds.has(person.id)) {
        continue;
      }
      const deathYear = extractLatestEdtfYear(person.death_edtf);
      if (deathYear === null || deathYear < OBITUARY_AUDIT_MIN_DEATH_YEAR) {
        continue;
      }

      // Fallback: match unlinked obituary sources that explicitly name this modern decedent.
      if (obituarySources.length > 0 && person.full_name.trim().length > 0) {
        const namePattern = new RegExp(`\\b${escapeRegexLiteral(person.full_name.trim())}\\b`, 'i');
        for (const src of obituarySources) {
          if (namePattern.test(src.citation)) {
            recordObituaryForPerson(person.id, src.id, src.citation);
          }
        }
      }

      const evidence = obituaryEvidenceByPersonId.get(person.id);
      if (!evidence || evidence.sourceIds.size === 0) {
        continue;
      }

      const recordedChildrenCount = childrenByParent.get(person.id)?.size ?? 0;
      if (!evidence.omitsLiving && recordedChildrenCount > 0) {
        continue;
      }

      const sourceIds = [...evidence.sourceIds].toSorted(fastLocaleCompare);
      const reasons: string[] = [];
      if (evidence.omitsLiving) {
        reasons.push('obituary citation notes omitted/withheld living survivors');
      }
      if (recordedChildrenCount === 0) {
        reasons.push('0 recorded children in data/kinship.yaml');
      }
      const detail = reasons.join('; ');
      advisories.push({
        category: 'obituary_descendant_gap',
        severity: 'info',
        entityType: 'person',
        entityId: person.id,
        personId: person.id,
        sourceIds,
        recordedChildrenCount,
        deathYear,
        detail,
        message: `person '${person.id}' (${person.full_name}, died ${deathYear}) has obituary source(s) [${sourceIds.join(', ')}] with ${detail}; review for living-family coverage.`,
      });
    }
  }

  errors.sort(compareFindings);
  warnings.sort(compareFindings);
  advisories.sort(compareFindings);

  const findings: PortraitMediaFinding[] = [...errors, ...warnings].toSorted(compareFindings);
  const counts = createEmptyCategoryCounts();
  for (const finding of findings) {
    counts[finding.category] += 1;
  }
  for (const advisory of advisories) {
    counts[advisory.category] += 1;
  }

  return {
    ok: errors.length === 0,
    strictOk: errors.length === 0 && warnings.length === 0,
    privacyFilter: 'raw',
    stripLivingPortraits,
    peopleChecked: input.people.length,
    mediaChecked: input.media.length,
    sourcesChecked: input.sources.length,
    counts,
    findings,
    advisories,
    errors,
    warnings,
  };
}

import {
  type ArchiveBundle,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type MediaItem,
  type Person,
  type Place,
  renderKinloomMarkPaths,
  resolveBrandSpec,
  resolveEffectiveLiving,
  type SourceRecord,
} from '@kinloom/core';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import {
  packPhotoPlateChunks,
  paginateGazetteerByRowHeight,
  paginateIndexSectionsBalanced,
  paginateScholarlyEndnotes,
  stripHtmlToPlainText,
} from './bookBackMatter.js';
import {
  buildAhnentafelPedigreeCharts,
  type ContinuationPagePlan,
  computeArchiveYearSpan,
  computeGenerationalModel,
  deduplicateChronologicalEvents,
  type ImageDimensions,
  paginateBiographyContinuationPages,
  parseImageDataUriDimensions,
  type SelectedInlineProofExhibit,
  selectInlineBiographyProofMedia,
  selectPersonNarratives,
  sortEventsChronologically,
} from './bookDataModel.js';
import {
  buildPersonIndexName,
  cleanArchivalCaptionText,
  cleanPersonDisplayName,
  cleanPlateTitle,
  compressPageRanges,
  escapeHtml,
  formatArchivalDate,
  formatBindingProse,
  formatCompactNoteRefs,
  formatConfidenceBadge,
  formatCoordinates,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatLongProseDate,
  formatPaperStockProse,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  isRenderableImageUri,
  pluralize,
  type RenderedNarrativeBlock,
  renderMarkdownBlocksWithProofs,
  restoreNordicPlaceDiacritics,
  stripMarkdownToPlain,
  toRomanLower,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import { packPedigreeChartsIntoPlates } from './bookPedigreeLayout.js';
import {
  renderAhnentafelPedigreePlateSvg,
  renderBookMigrationAtlasSvg,
  renderBookTimelineSvg,
} from './bookPlates.js';
import { buildBookInteriorCss, renderBookCoverHtml } from './bookStyles.js';
import {
  BOOK_TRIM_PRESETS,
  computeCoverDimensionsOffline,
  computeInteriorGeometry,
  evaluateImageDpi,
  normalizeBookPageCount,
  resolveLuluPodPackageId,
} from './geometry.js';
import { type RedactedBookArchive, runBookPrivacyGate } from './privacyGate.js';
import type {
  BookBindingStyle,
  BookBuildReport,
  BookBuildWarning,
  BookChapterSummary,
  BookCompiledPage,
  BookCompileOptions,
  BookImageDpiAudit,
  BookIndexEntry,
  BookPageKind,
  BookPaperStock,
  BookPhysicalSpec,
  BookTrimPresetId,
  CompiledBookDocument,
} from './types.js';
import { buildChronologicalChapters } from './volumePlanner.js';

export { renderBookCoverHtml } from './bookStyles.js';

const DEFAULT_TRIM_PRESET: BookTrimPresetId = 'us-letter-landscape';
const DEFAULT_BINDING: BookBindingStyle = 'hardcover-casewrap-glossy';
const DEFAULT_PAPER_STOCK: BookPaperStock = '80lb-coated-white-color';
const DEFAULT_PHOTO_BOX_WIDTH_IN = 4.5;
const DEFAULT_PHOTO_BOX_HEIGHT_IN = 3.25;

type BundleKinshipEdge = ArchiveBundle['kinship'][number];

function isPersonArray(value: unknown): value is readonly Person[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'object' && item !== null && 'id' in item && 'full_name' in item)
  );
}

function isKinshipEdgeArray(value: unknown): value is readonly BundleKinshipEdge[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === 'object' && item !== null && 'from' in item && 'to' in item && 'relation' in item
    )
  );
}

function extractFullArchiveAncestralContext(
  bundle: ArchiveBundle,
  opts: BookCompileOptions
): {
  readonly rawFullPeople: readonly Person[];
  readonly rawFullKinship: readonly BundleKinshipEdge[];
} {
  let rawFullPeople: readonly Person[] | undefined;
  let rawFullKinship: readonly BundleKinshipEdge[] | undefined;

  if (
    'ancestralContext' in bundle &&
    typeof bundle.ancestralContext === 'object' &&
    bundle.ancestralContext !== null
  ) {
    const ctx = bundle.ancestralContext;
    if ('people' in ctx && isPersonArray(ctx.people)) {
      rawFullPeople = ctx.people;
    } else if ('fullPeople' in ctx && isPersonArray(ctx.fullPeople)) {
      rawFullPeople = ctx.fullPeople;
    }
    if ('kinship' in ctx && isKinshipEdgeArray(ctx.kinship)) {
      rawFullKinship = ctx.kinship;
    } else if ('fullKinship' in ctx && isKinshipEdgeArray(ctx.fullKinship)) {
      rawFullKinship = ctx.fullKinship;
    }
  }

  if (
    (!rawFullPeople || !rawFullKinship) &&
    'ancestralContext' in opts &&
    typeof opts.ancestralContext === 'object' &&
    opts.ancestralContext !== null
  ) {
    const ctx = opts.ancestralContext;
    if (!rawFullPeople && 'people' in ctx && isPersonArray(ctx.people)) {
      rawFullPeople = ctx.people;
    } else if (!rawFullPeople && 'fullPeople' in ctx && isPersonArray(ctx.fullPeople)) {
      rawFullPeople = ctx.fullPeople;
    }
    if (!rawFullKinship && 'kinship' in ctx && isKinshipEdgeArray(ctx.kinship)) {
      rawFullKinship = ctx.kinship;
    } else if (!rawFullKinship && 'fullKinship' in ctx && isKinshipEdgeArray(ctx.fullKinship)) {
      rawFullKinship = ctx.fullKinship;
    }
  }

  if (!rawFullPeople && 'fullArchivePeople' in opts && isPersonArray(opts.fullArchivePeople)) {
    rawFullPeople = opts.fullArchivePeople;
  }
  if (!rawFullKinship && 'fullArchiveKinship' in opts && isKinshipEdgeArray(opts.fullArchiveKinship)) {
    rawFullKinship = opts.fullArchiveKinship;
  }

  return {
    rawFullPeople: rawFullPeople ?? bundle.people,
    rawFullKinship: rawFullKinship ?? bundle.kinship,
  };
}

/**
 * Simulates CSS word-boundary and `overflow-wrap: break-word` wrapping so narrow
 * rail cells, kinship entries, captions, and event rows never underestimate line wraps.
 */
function countWrappedTextLines(text: string, charsPerLine: number): number {
  const cap = Math.max(6, Math.floor(charsPerLine));
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return 1;
  }
  const words = cleaned.split(' ');
  let lines = 1;
  let curLen = 0;

  for (const word of words) {
    const wLen = word.length;
    if (curLen === 0) {
      if (wLen <= cap) {
        curLen = wLen;
      } else {
        const fullChunks = Math.floor(wLen / cap);
        const rem = wLen % cap;
        lines += rem === 0 ? fullChunks - 1 : fullChunks;
        curLen = rem === 0 ? cap : rem;
      }
      continue;
    }
    if (curLen + 1 + wLen <= cap) {
      curLen += 1 + wLen;
    } else {
      lines += 1;
      if (wLen <= cap) {
        curLen = wLen;
      } else {
        const fullChunks = Math.floor(wLen / cap);
        const rem = wLen % cap;
        lines += rem === 0 ? fullChunks - 1 : fullChunks;
        curLen = rem === 0 ? cap : rem;
      }
    }
  }

  return Math.max(1, lines);
}

/**
 * Enforces a strict maximum character length at a clean clause/word boundary while
 * keeping parentheses balanced (preventing unclosed parentheticals or uncapped run-ons).
 */
function trimTextToClauseBoundary(raw: string, maxChars: number, ensureTrailingPeriod: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length <= maxChars) {
    return trimmed;
  }
  let slice = trimmed.slice(0, maxChars);
  const clauseMatch = Math.max(
    slice.lastIndexOf('; '),
    slice.lastIndexOf(' · '),
    slice.lastIndexOf(', '),
    slice.lastIndexOf(' — '),
    slice.lastIndexOf(' – ')
  );
  if (clauseMatch >= Math.floor(maxChars * 0.55)) {
    slice = slice.slice(0, clauseMatch);
  } else {
    const spIdx = slice.lastIndexOf(' ');
    if (spIdx >= Math.floor(maxChars * 0.5)) {
      slice = slice.slice(0, spIdx);
    }
  }
  const openParens = (slice.match(/\(/g) ?? []).length;
  const closeParens = (slice.match(/\)/g) ?? []).length;
  if (openParens > closeParens) {
    const lastOpen = slice.lastIndexOf('(');
    if (lastOpen >= 24) {
      slice = slice.slice(0, lastOpen);
    }
  }
  const clean = slice
    .replace(/[,;·:\s–—-]+$/g, '')
    .replace(/\.+$/g, '')
    .trim();
  if (!clean) {
    return trimmed.slice(0, maxChars).trim();
  }
  return ensureTrailingPeriod ? `${clean}.` : clean;
}

/**
 * Strips raw URLs, pipe-delimited asset links, long hex hashes, and raw Markdown
 * emphasis wrappers from left-rail cameo captions/provenance so narrow `.dossier-rail`
 * blocks never overflow horizontally or waste vertical lines on URLs.
 */
function sanitizePortraitRailText(raw: string): string {
  return raw
    .replace(/\s*\|\s*https?:\/\/\S+/gi, '')
    .replace(/\(\s*https?:\/\/[^\s)]+\s*\)/gi, '')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/,?\s*\b(?:IO_)?[0-9a-f]{24,}\b/gi, '')
    .replace(/\s*->\s*/g, ' — ')
    .replace(/\*+([^*]+)\*+/g, '$1')
    .replace(/\*+/g, '')
    .replace(/\s*[|;]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Separates YAML single-newline full paragraphs (where two consecutive >=160-char prose
 * lines end with terminal sentence punctuation + optional footnotes and begin a new
 * capitalized paragraph) while leaving short hard-wrapped Markdown lines untouched.
 */
function normalizeSingleNewlineMarkdownParagraphs(md: string): string {
  const lines = md.split('\n');
  if (lines.length <= 1) {
    return md;
  }
  const isProseLine = (ln: string): boolean => {
    const t = ln.trim();
    return t.length > 0 && !/^#{1,6}\s/.test(t) && !/^>\s?/.test(t) && !/^[-*+]\s/.test(t);
  };
  const endsCompleteParagraph = (ln: string): boolean =>
    /[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s*$/.test(ln.trim());
  const startsNewParagraph = (ln: string): boolean => /^(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ]/.test(ln.trim());

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const cur = lines[i] ?? '';
    out.push(cur);
    const nxt = lines[i + 1];
    if (
      nxt !== undefined &&
      isProseLine(cur) &&
      isProseLine(nxt) &&
      cur.trim().length >= 160 &&
      endsCompleteParagraph(cur) &&
      startsNewParagraph(nxt)
    ) {
      out.push('');
    }
  }
  return out.join('\n');
}

/**
 * Splits an oversized opening Markdown prose paragraph at a clean, balanced sentence
 * boundary (keeping trailing `[^source|media]` tokens attached to their sentence and
 * preserving balanced parentheses, brackets, and bold/italic markers) so Paragraph 1
 * never overflows `.dossier-main` on compact or narrow trims.
 */
function splitOversizedOpeningMarkdownParagraph(md: string, maxPlainChars: number): string {
  const normalized = md
    .replace(/\r\n/g, '\n')
    .replace(/(?:^|\n)[ \t]*(#{1,6}[ \t]+[^\n]+)(?=\n|$)/g, '\n\n$1\n\n')
    .trim();
  if (!normalized) {
    return md;
  }
  const blocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  let targetIdx = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i] ?? '';
    if (/^#\s+/.test(b) && i === 0) continue;
    if (/^#{1,6}\s+/.test(b) || /^>\s?/.test(b)) continue;
    targetIdx = i;
    break;
  }
  if (targetIdx < 0) {
    return normalized;
  }
  const para = blocks[targetIdx] ?? '';
  const totalPlainLen = stripMarkdownToPlain(para).length;
  if (totalPlainLen <= maxPlainChars) {
    return normalized;
  }

  const minPlainPart1 = Math.max(200, Math.floor(maxPlainChars * 0.4));
  const minPlainPart2 = 120;
  const sentenceBreakRe =
    /(?<!\b[A-Z])(?<!\b(?:St|Dr|Sr|Jr|Mr|Mrs|Ms|Rev|Hon|Capt|Col|Lt|Gen|Gov|Prof|No|Nos|Ed|Vol|pp|p|ca|c|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|approx|vs|etc))[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s+(?=(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ0-9])/g;

  const isBalancedMarkdownPrefix = (prefix: string): boolean => {
    const openP = (prefix.match(/\(/g) ?? []).length;
    const closeP = (prefix.match(/\)/g) ?? []).length;
    if (openP !== closeP) return false;
    const openB = (prefix.match(/\[/g) ?? []).length;
    const closeB = (prefix.match(/\]/g) ?? []).length;
    if (openB !== closeB) return false;
    const doubleStars = (prefix.match(/\*\*/g) ?? []).length;
    if (doubleStars % 2 !== 0) return false;
    const singleStars = (prefix.replace(/\*\*/g, '').match(/\*/g) ?? []).length;
    if (singleStars % 2 !== 0) return false;
    return true;
  };

  let bestCut = -1;
  let fallbackValidCut = -1;
  for (const m of para.matchAll(sentenceBreakRe)) {
    const matchStart = m.index ?? 0;
    const matchText = m[0] ?? '';
    const trimmedMatch = matchText.trimEnd();
    const cutIdx = matchStart + trimmedMatch.length;
    const prefix = para.slice(0, cutIdx).trim();
    const suffix = para.slice(cutIdx).trim();
    if (!prefix || !suffix) continue;
    if (!isBalancedMarkdownPrefix(prefix)) continue;
    const p1Len = stripMarkdownToPlain(prefix).length;
    const p2Len = stripMarkdownToPlain(suffix).length;
    if (p2Len < minPlainPart2) continue;
    if (fallbackValidCut < 0 && p1Len >= 140) {
      fallbackValidCut = cutIdx;
    }
    if (p1Len <= maxPlainChars && p1Len >= minPlainPart1) {
      bestCut = cutIdx;
    }
  }

  const chosenCut = bestCut > 0 ? bestCut : fallbackValidCut <= maxPlainChars ? fallbackValidCut : -1;
  if (chosenCut <= 0) {
    return normalized;
  }

  const part1 = para.slice(0, chosenCut).trim();
  const part2 = para.slice(chosenCut).trim();
  if (!part1 || !part2) {
    return normalized;
  }
  blocks.splice(targetIdx, 1, part1, part2);
  return blocks.join('\n\n');
}

function selectScopedPeople(
  archive: RedactedBookArchive,
  siteConfig: KinloomSiteConfig,
  branchId?: string,
  rootPersonId?: string
): readonly Person[] {
  let people = [...archive.people];

  if (branchId?.trim()) {
    const normalizedBranch = branchId.trim().toLowerCase();
    const configuredBranch = siteConfig.branches.find((b) => b.id.toLowerCase() === normalizedBranch);
    const allowedGroups = new Set((configuredBranch?.lineageGroups ?? []).map((g) => g.toLowerCase()));
    const allowedSurnames = new Set((configuredBranch?.surnames ?? []).map((s) => s.toLowerCase()));

    people = people.filter((person) => {
      if (person.branch?.toLowerCase() === normalizedBranch) {
        return true;
      }
      if (person.lineage_group.toLowerCase() === normalizedBranch) {
        return true;
      }
      if (allowedGroups.has(person.lineage_group.toLowerCase())) {
        return true;
      }
      if (allowedSurnames.has(person.surname.toLowerCase())) {
        return true;
      }
      return false;
    });
  }

  if (rootPersonId?.trim()) {
    const targetId = rootPersonId.trim();
    const parentsByChild = new Map<string, string[]>();
    for (const edge of archive.kinship) {
      if (edge.relation === 'parent') {
        const list = parentsByChild.get(edge.to) ?? [];
        list.push(edge.from);
        parentsByChild.set(edge.to, list);
      }
    }
    const ancestorIds = new Set<string>([targetId]);
    const queue = [targetId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) {
        continue;
      }
      for (const parentId of parentsByChild.get(current) ?? []) {
        if (!ancestorIds.has(parentId)) {
          ancestorIds.add(parentId);
          queue.push(parentId);
        }
      }
    }
    people = people.filter((p) => ancestorIds.has(p.id));
  }

  return people.toSorted(
    (a, b) =>
      (a.birth_edtf ?? '9999').localeCompare(b.birth_edtf ?? '9999') || a.full_name.localeCompare(b.full_name)
  );
}

interface ChapterGroup {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly people: readonly Person[];
}

function groupPeopleIntoChapters(
  people: readonly Person[],
  siteConfig: KinloomSiteConfig
): readonly ChapterGroup[] {
  const chapters: ChapterGroup[] = [];
  const assigned = new Set<string>();

  for (const section of siteConfig.lineageSections) {
    const sectionGroups = new Set(section.lineageGroups.map((g) => g.toLowerCase()));
    const sectionBranch = section.branchId?.toLowerCase();
    const members = people.filter((p) => {
      if (assigned.has(p.id)) {
        return false;
      }
      const pGroup = p.lineage_group.toLowerCase();
      const pBranch = p.branch?.toLowerCase();
      if (sectionGroups.size > 0) {
        if (!sectionGroups.has(pGroup)) {
          return false;
        }
        const groupSharedAcrossBranches = Boolean(
          sectionBranch &&
            siteConfig.lineageSections.some(
              (other) =>
                other.id !== section.id &&
                other.branchId?.toLowerCase() &&
                other.branchId.toLowerCase() !== sectionBranch &&
                other.lineageGroups.some((g) => g.toLowerCase() === pGroup)
            )
        );
        if (groupSharedAcrossBranches && pBranch && pBranch !== sectionBranch) {
          return false;
        }
        return true;
      }
      return Boolean(sectionBranch && pBranch === sectionBranch);
    });
    if (members.length > 0) {
      for (const member of members) {
        assigned.add(member.id);
      }
      chapters.push({
        id: section.id,
        title: typographize(section.title.replace(/\s*->\s*/g, ' → ')),
        subtitle: typographize(section.subtitle ?? 'Biographical dossiers and archival records'),
        people: members,
      });
    }
  }

  const remaining = people.filter((p) => !assigned.has(p.id));
  if (remaining.length > 0) {
    chapters.push({
      id: chapters.length === 0 ? 'chronicle' : 'collateral-and-additional',
      title: chapters.length === 0 ? 'Documented Family Lineage' : 'Additional & Collateral Relatives',
      subtitle: 'Biographical dossiers, kinship ties, and original records',
      people: remaining,
    });
  }

  return chapters;
}

function buildKinshipIndex(archive: RedactedBookArchive, people: readonly Person[]) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const parentsOf = new Map<string, Person[]>();
  const spousesOf = new Map<string, Person[]>();
  const childrenOf = new Map<string, Person[]>();

  for (const edge of archive.kinship) {
    const fromP = byId.get(edge.from);
    const toP = byId.get(edge.to);
    if (!fromP || !toP) {
      continue;
    }
    if (edge.relation === 'parent') {
      const pList = parentsOf.get(toP.id) ?? [];
      if (!pList.some((x) => x.id === fromP.id)) {
        pList.push(fromP);
        parentsOf.set(toP.id, pList);
      }
      const cList = childrenOf.get(fromP.id) ?? [];
      if (!cList.some((x) => x.id === toP.id)) {
        cList.push(toP);
        childrenOf.set(fromP.id, cList);
      }
    } else if (edge.relation === 'spouse') {
      const sList = spousesOf.get(fromP.id) ?? [];
      if (!sList.some((x) => x.id === toP.id)) {
        sList.push(toP);
        spousesOf.set(fromP.id, sList);
      }
    }
  }

  // Topological generation number (1-indexed)
  const genNum = new Map<string, number>();
  const computeGen = (id: string, visiting = new Set<string>()): number => {
    const cached = genNum.get(id);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(id)) {
      return 1;
    }
    visiting.add(id);
    const parents = parentsOf.get(id) ?? [];
    if (parents.length === 0) {
      genNum.set(id, 1);
      return 1;
    }
    const maxP = Math.max(...parents.map((p) => computeGen(p.id, visiting)));
    const g = maxP + 1;
    genNum.set(id, g);
    return g;
  };
  for (const p of people) {
    computeGen(p.id);
  }
  for (const p of people) {
    if ((parentsOf.get(p.id) ?? []).length === 0) {
      for (const sp of spousesOf.get(p.id) ?? []) {
        const spGen = genNum.get(sp.id) ?? 1;
        if (spGen > (genNum.get(p.id) ?? 1)) {
          genNum.set(p.id, spGen);
        }
      }
    }
  }

  return { parentsOf, spousesOf, childrenOf, genNum };
}

export interface CompileArchivalBookParams {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: BookCompileOptions;
}

/**
 * Compiles a Kinloom ArchiveBundle into a museum-quality hardcover book document
 * (CMOS 17th Ed. anatomy, Bringhurst typography, Müller-Brockmann modular grids,
 * NGSQ/Evidence Explained dossiers & citations, Birdsall exhibition photo plates,
 * Tufte cartography & lineage plates, and Lulu/IngramSpark prepress compliance).
 */
export function compileArchivalBook(params: CompileArchivalBookParams): CompiledBookDocument {
  const opts = params.options ?? {};
  const edition = opts.edition ?? 'public';
  const trimPreset = opts.trimPreset ?? DEFAULT_TRIM_PRESET;
  const binding = opts.binding ?? DEFAULT_BINDING;
  const paperStock = opts.paperStock ?? DEFAULT_PAPER_STOCK;
  const proofMarks = Boolean(opts.proofMarks);
  const generatedAt = opts.generatedAtIso ?? new Date().toISOString();
  const editionYear = generatedAt.slice(0, 4) || '2026';
  const humanCompiledDate = formatLongProseDate(generatedAt);
  const referenceYear = opts.referenceYear ?? 2026;

  const redacted = runBookPrivacyGate({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    edition,
    includeLiving: opts.includeLiving,
    allowLivingPortraits: opts.allowLivingPortraits,
    acknowledgeReviewFlags: opts.acknowledgeReviewFlags,
    referenceYear,
    dedication: opts.dedication,
  });

  const brand = resolveBrandSpec(params.siteConfig);
  const rawFamilyName = typographize(params.siteConfig.site.familyName || 'Family Archive');
  const titleFamilyMatch = opts.title?.trim() ? /^The\s+(.+?)\s+Family\b/i.exec(opts.title.trim()) : null;
  const familyName = titleFamilyMatch ? typographize(`${titleFamilyMatch[1]} Family`) : rawFamilyName;
  const title = typographize(
    opts.title?.trim() || params.siteConfig.site.title || `${familyName} Family Archive`
  );
  const lifeSpanForSubtitle = computeArchiveYearSpan(
    [],
    params.bundle.people.filter((p) => !p.is_living)
  );
  const subtitle = typographize(
    opts.subtitle?.trim() ||
      params.siteConfig.site.description ||
      (lifeSpanForSubtitle.earliestYear !== '—'
        ? `Documented Lives, Lineage & Original Records, ${lifeSpanForSubtitle.earliestYear}–${lifeSpanForSubtitle.latestYear}`
        : `An Archival Monograph of the ${familyName} Lineage`)
  );

  const scopedPeople = selectScopedPeople(redacted, params.siteConfig, opts.branchId, opts.rootPersonId);
  const scopedPersonIds = new Set(scopedPeople.map((p) => p.id));
  const personById = new Map<string, Person>(scopedPeople.map((p) => [p.id, p]));
  const placeById = new Map<string, Place>(redacted.places.map((p) => [p.id, p]));
  const sourceById = new Map<string, SourceRecord>(redacted.sources.map((s) => [s.id, s]));

  const scopedEvents = sortEventsChronologically(
    redacted.events.filter(
      (ev) => ev.participants.length === 0 || ev.participants.some((p) => scopedPersonIds.has(p.person_id))
    )
  );

  const scopedMedia = redacted.media.filter((m) => !m.person_id || scopedPersonIds.has(m.person_id));
  const scopedNarratives = redacted.narratives.filter(
    (n) =>
      (!n.subject_person_id || scopedPersonIds.has(n.subject_person_id)) &&
      (n.person_ids.length === 0 || n.person_ids.some((id) => scopedPersonIds.has(id)))
  );

  // Pre-index events, media, and narratives by person ID in O(E + M + N) to eliminate O(P * (E + M + N)) scans
  const eventsByPersonId = new Map<string, (typeof scopedEvents)[number][]>();
  for (const ev of scopedEvents) {
    const seenInEvent = new Set<string>();
    for (const pt of ev.participants) {
      if (seenInEvent.has(pt.person_id)) continue;
      seenInEvent.add(pt.person_id);
      const list = eventsByPersonId.get(pt.person_id);
      if (list) list.push(ev);
      else eventsByPersonId.set(pt.person_id, [ev]);
    }
  }
  const mediaByPersonId = new Map<string, MediaItem[]>();
  for (const m of scopedMedia) {
    if (!m.person_id) continue;
    const list = mediaByPersonId.get(m.person_id);
    if (list) list.push(m);
    else mediaByPersonId.set(m.person_id, [m]);
  }
  const dedicatedNarrativesByPersonId = new Map<string, (typeof scopedNarratives)[number][]>();
  const sharedNarrativesByPersonId = new Map<string, (typeof scopedNarratives)[number][]>();
  for (const n of scopedNarratives) {
    if (n.subject_person_id) {
      const list = dedicatedNarrativesByPersonId.get(n.subject_person_id);
      if (list) list.push(n);
      else dedicatedNarrativesByPersonId.set(n.subject_person_id, [n]);
    } else {
      for (const pid of n.person_ids) {
        const list = sharedNarrativesByPersonId.get(pid);
        if (list) list.push(n);
        else sharedNarrativesByPersonId.set(pid, [n]);
      }
    }
  }

  // Build image DPI audits & warnings
  const isAllowedImageUri = (uri?: string | null): boolean => isRenderableImageUri(uri, opts.mediaBaseUrl);
  const imageAudits: BookImageDpiAudit[] = [];
  const warnings: BookBuildWarning[] = [];
  if (redacted.reviewFlagsAcknowledged && redacted.reviewFlags.length > 0) {
    warnings.push({
      code: 'privacy_review_acknowledged',
      message: `${pluralize(redacted.reviewFlags.length, 'living-privacy review flag')} acknowledged for private edition compilation.`,
    });
  }

  for (const media of scopedMedia) {
    const dim = opts.imageDimensionsByFile?.[media.file];
    if (dim) {
      const audit = evaluateImageDpi({
        mediaId: media.id,
        file: media.file,
        widthPx: dim.widthPx,
        heightPx: dim.heightPx,
        placedWidthIn: DEFAULT_PHOTO_BOX_WIDTH_IN,
        placedHeightIn: DEFAULT_PHOTO_BOX_HEIGHT_IN,
      });
      imageAudits.push(audit);
      if (audit.status === 'low') {
        warnings.push({
          code: 'low_resolution_image',
          entityId: media.id,
          message: `Media "${media.caption}" resolves to ${audit.effectiveDpi} DPI at ${audit.placedWidthIn}×${audit.placedHeightIn} in; recommended max ${audit.recommendedWidthIn}×${audit.recommendedHeightIn} in.`,
        });
      } else if (audit.status === 'warn') {
        warnings.push({
          code: 'medium_resolution_image',
          entityId: media.id,
          message: `Media "${media.caption}" resolves to ${audit.effectiveDpi} DPI (below 300 DPI ideal print sharpness).`,
        });
      }
    }
  }

  // Memoize Evidence Explained citation formatting per source ID (eliminating 4-6x redundant regex passes per source)
  const formattedSourcePlainCache = new Map<string, { readonly text: string; readonly html: string }>();
  const formattedSourceHtmlCache = new Map<string, { readonly text: string; readonly html: string }>();
  const getFormattedSource = (
    src: SourceRecord,
    asHtml = false
  ): { readonly text: string; readonly html: string } => {
    const cache = asHtml ? formattedSourceHtmlCache : formattedSourcePlainCache;
    const cached = cache.get(src.id);
    if (cached) return cached;
    const computed = formatEvidenceExplainedSource(src, asHtml);
    cache.set(src.id, computed);
    if (asHtml && !formattedSourcePlainCache.has(src.id)) {
      formattedSourcePlainCache.set(src.id, { text: computed.text, html: computed.text });
    }
    return computed;
  };

  // Citations registry (filters out draft demo placeholders & deduplicates identical canonical records)
  const citedSourceNumbers = new Map<string, number>();
  const citedSourceNumByCanonicalKey = new Map<string, number>();
  const citedSourcesOrdered: SourceRecord[] = [];
  const canonicalSourceKey = (src: SourceRecord): string => {
    const formatted = getFormattedSource(src).text.toLowerCase().replace(/\s+/g, ' ').trim();
    const naidImg = /naid\s+(\d+)[^;.]*image\s+(\d+)/i.exec(formatted);
    if (naidImg?.[1] && naidImg[2]) {
      return `naid:${naidImg[1]}:img:${naidImg[2]}`;
    }
    const iaLeaf = /\(([a-z0-9]{8,})\)/i.exec(formatted);
    const leafNum = /leaf\s+(n?\d+)/i.exec(formatted);
    if (iaLeaf?.[1] && leafNum?.[1]) {
      return `ia:${iaLeaf[1]}:leaf:${leafNum[1]}`;
    }
    return formatted;
  };
  const registerSource = (sourceId: string): number | null => {
    const src = sourceById.get(sourceId);
    if (!src || isDraftPlaceholderSource(src)) {
      return null;
    }
    const existing = citedSourceNumbers.get(sourceId);
    if (existing !== undefined) {
      return existing;
    }
    const key = canonicalSourceKey(src);
    const dupNum = citedSourceNumByCanonicalKey.get(key);
    if (dupNum !== undefined) {
      citedSourceNumbers.set(sourceId, dupNum);
      const prevSrc = citedSourcesOrdered[dupNum - 1];
      if (prevSrc && getFormattedSource(src).text.length > getFormattedSource(prevSrc).text.length) {
        citedSourcesOrdered[dupNum - 1] = src;
      }
      return dupNum;
    }
    const next = citedSourcesOrdered.length + 1;
    citedSourceNumbers.set(sourceId, next);
    citedSourceNumByCanonicalKey.set(key, next);
    citedSourcesOrdered.push(src);
    return next;
  };

  // Detect homonymous people so the index disambiguates them by lifespan (NGSQ standard)
  const baseNameCounts = new Map<string, number>();
  for (const person of scopedPeople) {
    const key = person.surname
      ? `${person.surname.toLowerCase()}::${cleanPersonDisplayName(person.given_name).toLowerCase()}`
      : cleanPersonDisplayName(person.full_name).toLowerCase();
    baseNameCounts.set(key, (baseNameCounts.get(key) ?? 0) + 1);
  }
  const hasHomonym = (person: Person): boolean => {
    const key = person.surname
      ? `${person.surname.toLowerCase()}::${cleanPersonDisplayName(person.given_name).toLowerCase()}`
      : cleanPersonDisplayName(person.full_name).toLowerCase();
    return (baseNameCounts.get(key) ?? 0) > 1;
  };

  const kinship = buildKinshipIndex(redacted, scopedPeople);
  const chapters =
    opts.chapterGrouping === 'chronological'
      ? buildChronologicalChapters(scopedPeople, redacted.kinship, redacted.events)
      : groupPeopleIntoChapters(scopedPeople, params.siteConfig);

  // Full-archive ancestral context for sliced multi-volume generation depth & pedigree plates
  // while strictly enforcing public-edition living-person privacy redaction!
  const includeLiving = edition === 'private' && opts.includeLiving === true;
  const { rawFullPeople, rawFullKinship } = extractFullArchiveAncestralContext(params.bundle, opts);
  const redactedFullLivingIds = new Set<string>(
    includeLiving
      ? []
      : rawFullPeople
          .filter((p) => p.is_living || resolveEffectiveLiving(p, params.siteConfig.privacy, referenceYear))
          .map((p) => p.id)
  );
  const safeFullPersonById = new Map<string, Person>();
  for (const fp of rawFullPeople) {
    if (!redactedFullLivingIds.has(fp.id)) {
      safeFullPersonById.set(fp.id, fp);
    }
  }
  const safeFullParentsOf = new Map<string, Person[]>();
  const safeFullChildrenOf = new Map<string, Person[]>();
  for (const edge of rawFullKinship) {
    if (edge.relation !== 'parent') continue;
    const parentP = safeFullPersonById.get(edge.from);
    const childP = safeFullPersonById.get(edge.to);
    if (!parentP || !childP) continue;
    const pArr = safeFullParentsOf.get(childP.id) ?? [];
    if (!pArr.some((x) => x.id === parentP.id)) {
      pArr.push(parentP);
      safeFullParentsOf.set(childP.id, pArr);
    }
    const cArr = safeFullChildrenOf.get(parentP.id) ?? [];
    if (!cArr.some((x) => x.id === childP.id)) {
      cArr.push(childP);
      safeFullChildrenOf.set(parentP.id, cArr);
    }
  }
  const mentioningSubjectNarrativesByPersonId = new Map<string, (typeof scopedNarratives)[number][]>();
  for (const n of scopedNarratives) {
    if (!n.subject_person_id) continue;
    for (const pid of n.person_ids) {
      if (pid === n.subject_person_id) continue;
      const arr = mentioningSubjectNarrativesByPersonId.get(pid);
      if (arr) arr.push(n);
      else mentioningSubjectNarrativesByPersonId.set(pid, [n]);
    }
  }
  const associatedStubMediaByPersonId = new Map<string, MediaItem[]>();
  for (const m of scopedMedia) {
    const pids = new Set<string>();
    if (m.person_id) pids.add(m.person_id);
    for (const pid of m.person_ids ?? []) {
      if (pid) pids.add(pid);
    }
    for (const pid of pids) {
      const arr = associatedStubMediaByPersonId.get(pid);
      if (arr) arr.push(m);
      else associatedStubMediaByPersonId.set(pid, [m]);
    }
  }

  // Precompute visual plates
  const generationalModel = computeGenerationalModel({
    fullPeople: rawFullPeople,
    fullKinship: rawFullKinship,
    scopedPeople,
    scopedKinship: redacted.kinship,
  });
  const timelineSvg = renderBookTimelineSvg(scopedPeople, params.siteConfig, { trimPreset });
  const pedigreeChartsSet = buildAhnentafelPedigreeCharts({
    fullPeople: rawFullPeople,
    fullKinship: rawFullKinship,
    scopedPeople,
    scopedKinship: redacted.kinship,
    redactedLivingIds: redactedFullLivingIds,
    places: redacted.places,
    events: redacted.events,
    siteConfig: params.siteConfig,
    rootPersonId: opts.rootPersonId,
    maxCharts: 10,
  });
  const pedigreePlates = packPedigreeChartsIntoPlates(pedigreeChartsSet.charts, { trimPreset });
  const totalGenerations = Math.max(1, generationalModel.generationCount);
  const migrationPlate = renderBookMigrationAtlasSvg(redacted, scopedPeople, params.siteConfig, {
    trimPreset,
  });

  // Index tracking (using display Arabic page numbers for body/back matter)
  const indexPageMap = new Map<
    string,
    { term: string; category: 'person' | 'place'; pages: Set<number>; principalPages: Set<number> }
  >();
  const recordIndexTerm = (
    category: 'person' | 'place',
    term: string,
    bodyPageNumber: number,
    isPrincipal = false
  ): void => {
    const cleaned = typographize(term.trim());
    if (!cleaned) {
      return;
    }
    const key = `${category}::${cleaned.toLowerCase()}`;
    const existing = indexPageMap.get(key);
    if (existing) {
      existing.pages.add(bodyPageNumber);
      if (isPrincipal) {
        existing.principalPages.add(bodyPageNumber);
      }
    } else {
      indexPageMap.set(key, {
        term: cleaned,
        category,
        pages: new Set([bodyPageNumber]),
        principalPages: isPrincipal ? new Set([bodyPageNumber]) : new Set(),
      });
    }
  };

  // Page builder with automatic CMOS Recto/Verso parity & Roman -> Arabic folio transition
  const pages: BookCompiledPage[] = [];
  let inFrontMatter = true;
  let bodyPageCounter = 0;

  interface PushPageInput {
    readonly kind: BookPageKind;
    readonly sectionTitle: string;
    readonly heading: string;
    readonly subtitle?: string | undefined;
    readonly lines: readonly string[];
    readonly footnotes: readonly string[];
    readonly suppressRunningHead?: boolean;
    readonly suppressFolio?: boolean;
    readonly isDropFolio?: boolean;
    readonly htmlContent?: string | undefined;
    readonly imageDataUri?: string | undefined;
    readonly imageCaption?: string | undefined;
  }

  const pushPage = (
    input: PushPageInput
  ): { readonly physicalPage: number; readonly displayFolio: string; readonly bodyNum: number } => {
    const physicalPage = pages.length + 1;
    let displayFolio: string;
    let bodyNum = physicalPage;
    if (inFrontMatter) {
      displayFolio = toRomanLower(physicalPage);
    } else {
      bodyPageCounter += 1;
      bodyNum = bodyPageCounter;
      displayFolio = String(bodyPageCounter);
    }
    pages.push({
      pageNumber: physicalPage,
      kind: input.kind,
      sectionTitle: typographize(input.sectionTitle),
      heading: typographize(input.heading),
      subtitle: input.subtitle ? typographize(input.subtitle) : undefined,
      lines: input.lines,
      footnotes: input.footnotes,
      displayFolio,
      suppressRunningHead: input.suppressRunningHead,
      suppressFolio: input.suppressFolio,
      isDropFolio: input.isDropFolio,
      htmlContent: input.htmlContent,
      imageDataUri: input.imageDataUri,
      imageCaption: input.imageCaption,
    });
    return { physicalPage, displayFolio, bodyNum };
  };

  const ensureNextIsRecto = (): void => {
    // Next page index is pages.length + 1. Recto is odd (1, 3, 5...).
    // If pages.length is odd, next page would be even (verso), so insert a blind blank verso.
    if (pages.length % 2 === 1) {
      pushPage({
        kind: 'blank-verso',
        sectionTitle: '',
        heading: '',
        lines: [],
        footnotes: [],
        suppressRunningHead: true,
        suppressFolio: true,
      });
    }
  };

  // =========================================================================
  // PART I: FRONT MATTER (CMOS 17th Ed., Ch. 1 — Lowercase Roman Folios)
  // =========================================================================

  // p. i (Recto): Half-Title — main title ONLY, blind folio, no running head
  pushPage({
    kind: 'half-title',
    sectionTitle: '',
    heading: title,
    lines: [title],
    footnotes: [],
    suppressRunningHead: true,
    suppressFolio: true,
    htmlContent: `<div class="display-half-title">
      <h1>${escapeHtml(title)}</h1>
      <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
    </div>`,
  });

  // p. ii (Verso): Frontispiece (portrait/milestone/family_photo first, falling back to archival place/headstone/scan plates) or Blank Verso
  const isAnnotatedGroupPhoto = (m: MediaItem): boolean =>
    /moomey-sr-family|albert moomey \(seated left\)|annotated|labeled|marked/i.test(
      `${m.id} ${m.caption} ${m.provenance ?? ''}`
    );
  const isArchivalFallbackFrontispieceKind = (m: MediaItem): boolean => {
    const kindStr: string = m.kind;
    return (
      kindStr === 'place' || m.kind === 'headstone' || m.kind === 'document_scan' || m.kind === 'record_scan'
    );
  };
  const frontispieceMedia =
    scopedMedia.find(
      (m) =>
        isAllowedImageUri(m.file) &&
        !isAnnotatedGroupPhoto(m) &&
        (m.kind === 'portrait' || m.kind === 'milestone' || m.kind === 'family_photo')
    ) ??
    scopedMedia.find(
      (m) =>
        isAllowedImageUri(m.file) &&
        (m.kind === 'family_photo' || m.kind === 'milestone' || m.kind === 'portrait')
    ) ??
    scopedMedia.find(
      (m) => isAllowedImageUri(m.file) && !isAnnotatedGroupPhoto(m) && isArchivalFallbackFrontispieceKind(m)
    ) ??
    scopedMedia.find((m) => isAllowedImageUri(m.file) && !isAnnotatedGroupPhoto(m));
  if (frontispieceMedia) {
    const fpMeta = formatUniquePlateMeta(
      frontispieceMedia.caption,
      frontispieceMedia.date_edtf,
      frontispieceMedia.provenance
    );
    const fpExtDims =
      opts.imageDimensionsByFile?.[frontispieceMedia.file] ??
      opts.imageDimensionsByFile?.[frontispieceMedia.file.split('?')[0]?.split('/').pop() ?? ''];
    const fpDims = fpExtDims
      ? {
          width: fpExtDims.widthPx,
          height: fpExtDims.heightPx,
          aspectRatio: Number((fpExtDims.widthPx / Math.max(1, fpExtDims.heightPx)).toFixed(2)),
        }
      : parseImageDataUriDimensions(frontispieceMedia.file);
    // Size frontispiece dynamically to maintain >= 255 PPI print resolution (Lulu/IngramSpark safe)
    const fpMaxWidthIn = fpDims
      ? Math.min(5.2, Math.max(2.35, Number((fpDims.width / 260).toFixed(2))))
      : 2.86;
    const fpDesc = cleanArchivalCaptionText(frontispieceMedia.caption).replace(/\.+$/, '');
    const fpMetaParts = fpMeta
      ? fpMeta
          .split(' · ')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const fpPrimaryPersonId = frontispieceMedia.person_ids?.[0] ?? (frontispieceMedia.person_id || undefined);
    const fpSeeToken = fpPrimaryPersonId ? `see p.\u00A0{{PERSON_PG:${fpPrimaryPersonId}}}` : '';
    const fpProvParts = [...fpMetaParts, fpSeeToken].filter(Boolean);
    const fpCaption = fpProvParts.length > 0 ? `${fpDesc}. ${fpProvParts.join(' · ')}.` : `${fpDesc}.`;
    const fpCaptionHtml =
      fpProvParts.length > 0
        ? `${escapeHtml(fpDesc)}.<br />${fpProvParts.map((s) => escapeHtml(s)).join('<span class="middot">·</span>')}.`
        : `${escapeHtml(fpDesc)}.`;
    pushPage({
      kind: 'frontispiece',
      sectionTitle: '',
      heading: '',
      lines: [fpCaption],
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
      imageDataUri: frontispieceMedia.file,
      imageCaption: fpCaption,
      htmlContent: `<div class="frontispiece-wrap">
        <div class="frontispiece-mat ${/captioned\s+[‘'""]/i.test(frontispieceMedia.caption) ? 'crop-bottom-label' : ''}">
          <img src="${escapeHtml(frontispieceMedia.file)}" alt="${escapeHtml(typographize(frontispieceMedia.caption))}" style="width: ${fpMaxWidthIn}in; max-width: ${fpMaxWidthIn}in;" />
        </div>
        <div class="frontispiece-caption">${fpCaptionHtml}</div>
      </div>`,
    });
  } else {
    pushPage({
      kind: 'blank-verso',
      sectionTitle: '',
      heading: '',
      lines: [],
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
    });
  }

  // p. iii (Recto): Full Title Page — blind folio, no running head
  pushPage({
    kind: 'title',
    sectionTitle: '',
    heading: title,
    subtitle,
    lines: [
      `${familyName} Archival Monograph`,
      title,
      subtitle,
      'Kinloom Archival Press',
      `${edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition'} · ${editionYear}`,
    ],
    footnotes: [],
    suppressRunningHead: true,
    suppressFolio: true,
    htmlContent: `<div class="display-title-page">
      <div class="display-title-inner">
        <div class="display-title-eyebrow">${escapeHtml(familyName.toUpperCase())} · ARCHIVAL MONOGRAPH</div>
        <div>
          <h1 class="display-title-main">${escapeHtml(title)}</h1>
          <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
          <p class="display-title-sub">${escapeHtml(subtitle)}</p>
        </div>
        <div class="display-title-imprint">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">${renderKinloomMarkPaths('#1B2A4A', '#B08D57')}</svg>
          <div class="display-title-imprint-name">Kinloom Archival Press</div>
          <div class="display-title-imprint-meta">${escapeHtml(edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition')}<span class="middot">·</span>${escapeHtml(editionYear)}</div>
        </div>
      </div>
    </div>`,
  });

  // p. iv (Verso): Copyright, Imprint & Privacy Notice — blind folio, no running head
  const editionLabel =
    edition === 'public' ? 'Public Archival Edition (Living Redacted)' : 'Private Family Edition';
  pushPage({
    kind: 'copyright',
    sectionTitle: '',
    heading: 'Copyright & Archival Notice',
    lines: [
      title,
      `Family Archive: ${familyName}`,
      `Edition: ${editionLabel}`,
      `Compiled: ${humanCompiledDate}`,
      redacted.colophonNotice,
      'Typeset and compiled by Kinloom Archival Press following Chicago Manual of Style (17th ed.) and National Genealogical Society documentation standards.',
    ],
    footnotes: [],
    suppressRunningHead: true,
    suppressFolio: true,
    htmlContent: `<div class="copyright-wrap">
      <p class="copyright-title">${escapeHtml(title)}</p>
      <p>${escapeHtml(subtitle)}</p>
      <div class="copyright-rule"></div>
      <p><strong>Archive:</strong> ${escapeHtml(familyName)}<br />
      <strong>Edition:</strong> ${escapeHtml(editionLabel)}<br />
      <strong>Compiled:</strong> ${escapeHtml(formatArchivalDate(generatedAt) || humanCompiledDate)}</p>
      <p>© ${escapeHtml(editionYear)} ${escapeHtml(familyName)} Archive. Published by Kinloom Archival Press, United States. First Archival Edition. Historical public-domain photographs and records remain in the public domain as credited in the endnotes.</p>
      <p>Compiled and typeset in accordance with <em>The Chicago Manual of Style</em> (17th edition) and the Genealogical Proof Standard of the Board for Certification of Genealogists.</p>
    </div>`,
  });

  // p. v (Recto, optional): Dedication — NO "Dedication" heading (CMOS 1.36), blind folio, no running head
  if (redacted.dedication.trim()) {
    const dedText = typographize(redacted.dedication.trim());
    pushPage({
      kind: 'dedication',
      sectionTitle: '',
      heading: '',
      lines: [dedText],
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
      htmlContent: `<div class="dedication-wrap">
        <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
        <p class="dedication-text">${escapeHtml(dedText)}</p>
        <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
      </div>`,
    });
    ensureNextIsRecto();
  }

  // Table of Contents (Recto) — placeholder populated once all page folios are known
  const tocPageIndex = pages.length;
  pushPage({
    kind: 'toc',
    sectionTitle: 'Contents',
    heading: 'Table of Contents',
    subtitle: 'Chapters, ancestor charts, and archival reference matter',
    lines: [],
    footnotes: [],
    suppressRunningHead: true,
    isDropFolio: true,
  });

  // Compute reconciled Gazetteer & Citation counts up front so Preface matches 100%
  const gazetteerPlaces = redacted.places
    .filter((p) => p.place_type !== 'country')
    .toSorted((a, b) => a.full_name.localeCompare(b.full_name));
  const validSourceCount = redacted.sources.filter((s) => !isDraftPlaceholderSource(s)).length;

  // Archival Preface & Methodology
  const prefaceRef = pushPage({
    kind: 'preface',
    sectionTitle: 'Archival Preface',
    heading: 'Archival Preface & Methodology',
    subtitle: 'Genealogical Proof Standard, privacy safeguards, and editorial conventions',
    lines: [
      `This monograph preserves ${pluralize(scopedPeople.length, 'documented ancestor')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} archive, supported by ${pluralize(scopedEvents.length, 'chronological event')}, ${pluralize(gazetteerPlaces.length, 'historic locality', 'historic localities')}, ${pluralize(scopedMedia.length, 'archival plate')}, and ${pluralize(validSourceCount, 'archival source')}.`,
      redacted.colophonNotice,
      'Editorial Conventions: Dates follow day–month–year archival notation (e.g., 25 February 1924); approximate dates are prefixed with c.; historical place jurisdictions reflect contemporary usage where documented.',
      'Confidence Tiers: Confirmed — directly corroborated by original records; Inferred — reasoned from converging indirect evidence; Possible — provisional research lead retained for verification.',
    ],
    footnotes: [],
    suppressRunningHead: true,
    isDropFolio: true,
    htmlContent: `<div class="preface-grid">
      <div class="preface-prose">
        <p class="bio-para-opening">This archival monograph preserves ${escapeHtml(pluralize(scopedPeople.length, 'documented individual'))} across ${escapeHtml(pluralize(totalGenerations, 'generation'))} of the ${escapeHtml(familyName)} lineage. Every biographical dossier, visual plate, and cartographic stop has been compiled directly from structured archival and documentary citations and historical place records.</p>
        <p>${
          edition === 'public'
            ? escapeHtml(
                `In keeping with archival privacy standards, ${pluralize(redacted.excludedLivingPeopleCount, 'living relative')} and private contemporary media have been withheld from this public edition.`
              )
            : 'This private family edition preserves documented records across both historic and contemporary generations for family archival stewardship.'
        }</p>
        <p><strong>Editorial &amp; Dating Conventions.</strong> Dates are standardized in genealogical day–month–year order (for example, 25 February 1924), with approximate dates denoted by <em>c.</em> and pre-1752 colonial entries reflecting historical parish and town records. Biographical dossiers present vital records, structured parent–spouse–child kinship blocks, continuous narrative prose, and chronological life timelines linked to numbered back-of-book endnotes.</p>
        <p><strong>Genealogical Proof Standard.</strong> In keeping with the Board for Certification of Genealogists (BCG) Genealogical Proof Standard, citations distinguish original, derivative, and authored sources, and each documented life event carries an explicit evidentiary tier distinguishing direct documentary confirmation from indirect evidence or working hypotheses.</p>
      </div>
      <aside class="preface-aside">
        <div class="preface-aside-block">
          <div class="rail-section-label">Archive Inventory</div>
          <table class="metrics-ledger">
            <thead>
              <tr><th scope="col">Category</th><th scope="col">Count</th></tr>
            </thead>
            <tbody>
              <tr><td>Documented Generations</td><td>${totalGenerations}</td></tr>
              <tr><td>Included Ancestors</td><td>${scopedPeople.length}</td></tr>
              <tr><td>Excluded Living Individuals</td><td>${redacted.excludedLivingPeopleCount}</td></tr>
              <tr><td>Chronological Life Events</td><td>${scopedEvents.length}</td></tr>
              <tr><td>Documented Historic Localities</td><td>${gazetteerPlaces.length}</td></tr>
              <tr><td>Archival &amp; Documentary Sources</td><td>${validSourceCount}</td></tr>
              <tr><td>Archival Plates &amp; Portraits</td><td>${scopedMedia.length}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="preface-aside-block">
          <div class="rail-section-label">Evidentiary Confidence Tiers</div>
          <ul class="confidence-list">
            <li><span class="conf-badge conf-confirmed">Confirmed</span><span>Directly corroborated by contemporary vital, census, probate, or parish records.</span></li>
            <li><span class="conf-badge conf-inferred">Inferred</span><span>Reasoned conclusion supported by converging indirect evidence and kinship context.</span></li>
            <li><span class="conf-badge conf-possible">Possible</span><span>Provisional lead retained transparently for future archival verification.</span></li>
          </ul>
        </div>
      </aside>
    </div>`,
  });

  // Family Overview & Synoptic Timeline
  const minLineageYear = Number(lifeSpanForSubtitle.earliestYear);
  const datedEvents = scopedEvents.filter((e) => {
    if (!e.edtf_date) return false;
    const yr = Number(e.edtf_date.slice(0, 4));
    return Number.isFinite(minLineageYear) && Number.isFinite(yr) ? yr >= minLineageYear : true;
  });
  const { earliestYear, latestYear } = computeArchiveYearSpan(datedEvents, scopedPeople);

  // Trim-adaptive representative milestone sampling across the full documented timeline
  const targetMilestones =
    trimPreset === 'quarto-8.5x11'
      ? 12
      : trimPreset === 'trade-6x9'
        ? 8
        : trimPreset === 'small-9x7-landscape'
          ? 6
          : 9;
  const milestoneSample: typeof datedEvents = [];
  if (datedEvents.length <= targetMilestones) {
    milestoneSample.push(...datedEvents);
  } else {
    const stepDenom = Math.max(1, targetMilestones - 1);
    for (let i = 0; i < targetMilestones; i += 1) {
      const idx = Math.round((i * (datedEvents.length - 1)) / stepDenom);
      const item = datedEvents[idx];
      if (item && !milestoneSample.some((x) => x.id === item.id)) {
        milestoneSample.push(item);
      }
    }
  }

  const overviewLines =
    milestoneSample.length > 0
      ? [
          `Documented span: ${earliestYear}–${latestYear} (${pluralize(datedEvents.length, 'dated event')}).`,
          ...milestoneSample.map((ev) => {
            const place = ev.place_id ? placeById.get(ev.place_id)?.name : '';
            const evTitle = typographize(ev.title).replace(
              /\bresided in Rural\b/gi,
              'Resided in rural township'
            );
            const placeSuffix =
              place && !evTitle.toLowerCase().includes(place.toLowerCase())
                ? ` — ${typographize(place)}`
                : '';
            return `${formatArchivalDate(ev.edtf_date)} — ${evTitle}${placeSuffix}`;
          }),
        ]
      : ['No chronological family milestones recorded in this archive scope.'];

  const overviewHtml =
    milestoneSample.length > 0
      ? `<div class="overview-timeline-box">${timelineSvg}</div>
        <div class="milestone-ledger">
          ${milestoneSample
            .map((ev) => {
              const place = ev.place_id ? placeById.get(ev.place_id)?.name : '';
              let evTitle = restoreNordicPlaceDiacritics(
                typographize(ev.title)
                  .replace(/\s*\(Statutory Analysis\)/gi, '')
                  .replace(/\bResided in\b/g, 'resided in')
                  .replace(/\bGraduated from\b/g, 'graduated from')
                  .replace(/\bAttended\b/g, 'attended')
                  .trim()
              );
              const firstParticipant = ev.participants[0]?.person_id
                ? personById.get(ev.participants[0].person_id)
                : undefined;
              if (firstParticipant) {
                const pName = cleanPersonDisplayName(firstParticipant.full_name);
                const surname = (firstParticipant.surname || pName.split(/\s+/).at(-1) || '').toLowerCase();
                if (surname.length >= 3 && !evTitle.toLowerCase().includes(surname)) {
                  evTitle = `${pName}: ${evTitle}`;
                }
              }
              const cleanPlace = place
                ? restoreNordicPlaceDiacritics(typographize(place.replace(/\s*\([^)]*\)/g, '').trim()))
                : '';
              const showPlace = cleanPlace && !evTitle.toLowerCase().includes(cleanPlace.toLowerCase());
              return `<div class="milestone-item">
                <span class="milestone-year">${escapeHtml(ev.edtf_date?.slice(0, 4) ?? '')}</span>
                <span class="milestone-body">${escapeHtml(evTitle)}${showPlace ? ` <span class="milestone-place">(${escapeHtml(cleanPlace)})</span>` : ''}</span>
              </div>`;
            })
            .join('')}
        </div>`
      : `<p class="bio-para">No chronological family milestones recorded in this archive scope.</p>`;

  const overviewRef = pushPage({
    kind: 'overview',
    sectionTitle: 'Family Overview',
    suppressRunningHead: true,
    isDropFolio: true,
    heading: 'Family Overview & Synoptic Timeline',
    subtitle: `${lifeSpanForSubtitle.earliestYear !== '—' ? lifeSpanForSubtitle.earliestYear : earliestYear}–${latestYear} · ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')}`,
    lines: overviewLines,
    footnotes: [],
    htmlContent: overviewHtml,
  });

  // Classical 4-Generation Horizontal Ahnentafel Pedigree Charts
  let pedigreeRef: {
    readonly physicalPage: number;
    readonly displayFolio: string;
    readonly bodyNum: number;
  } | null = null;
  const pedigreePageIndices: number[] = [];
  const chartFolioByCode = new Map<string, string>();
  if (pedigreePlates.length > 0) {
    pedigreePlates.forEach((plate, idx) => {
      const isOpener = idx === 0;
      const plateSvg = renderAhnentafelPedigreePlateSvg(plate, pedigreeChartsSet.branchLegend, {
        trimPreset,
      });
      const pageIdx = pages.length;
      const ref = pushPage({
        kind: 'pedigree',
        sectionTitle: 'Ancestor Pedigree Charts',
        suppressRunningHead: isOpener,
        isDropFolio: isOpener,
        heading: plate.heading,
        subtitle: plate.subtitle.replaceAll(' · ', '  ·  '),
        lines: plate.charts.flatMap((chart) => [
          `${chart.title} (${chart.subtitle})`,
          ...chart.slots.map((s) => `#${s.ahnentafelNum} ${s.name}${s.lifespan ? ` (${s.lifespan})` : ''}`),
        ]),
        footnotes: [],
        htmlContent: `<div class="book-plate-frame">${plateSvg}</div>`,
      });
      pedigreePageIndices.push(pageIdx);
      for (const ch of plate.charts) {
        chartFolioByCode.set(ch.chartCode, ref.displayFolio);
      }
      if (isOpener) {
        pedigreeRef = ref;
      }
    });

    // Resolve all {{CHART_PG:Chart X}} cross-chart Roman folio tokens cleanly!
    for (const pIdx of pedigreePageIndices) {
      const pg = pages[pIdx];
      if (!pg?.htmlContent) continue;
      let resolved = pg.htmlContent.replace(
        /\{\{CHART_PG:([^}]+)\}\}–\{\{CHART_PG:([^}]+)\}\}/g,
        (_m, c1: string, c2: string) => {
          const f1 = chartFolioByCode.get(c1);
          const f2 = chartFolioByCode.get(c2);
          if (f1 && f2) return f1 === f2 ? `p.\u00A0${f1}` : `pp.\u00A0${f1}–${f2}`;
          return '';
        }
      );
      resolved = resolved.replace(/\{\{CHART_PG:([^}]+)\}\}/g, (_m, code: string) => {
        const f = chartFolioByCode.get(code);
        return f ? `p.\u00A0${f}` : '';
      });
      pages[pIdx] = { ...pg, htmlContent: resolved };
    }
  } else if (scopedPeople.length === 0) {
    pedigreeRef = pushPage({
      kind: 'pedigree',
      sectionTitle: 'Ancestor Pedigree Charts',
      suppressRunningHead: true,
      heading: 'Ancestor Pedigree Charts',
      subtitle: 'No documented ancestor relationships in this archive scope',
      lines: ['No documented ancestor relationships in this archive scope.'],
      footnotes: [],
      htmlContent: '<p class="bio-para">No documented ancestor relationships in this archive scope.</p>',
    });
  }

  // Ensure Chapter I begins on an odd RECTO and switches pagination from Roman to Arabic 1!
  ensureNextIsRecto();
  inFrontMatter = false;

  // =========================================================================
  // PART II: MAIN BODY — LINEAGE CHAPTERS (Arabic Folios starting at 1)
  // =========================================================================

  // Pre-track dossier page numbers by person ID (populated as we build dossiers;
  // we'll patch kinship cross-references after all chapter pages are placed!)
  const dossierBodyPageByPersonId = new Map<string, number>();
  const dossierPageIndicesByPersonId = new Map<string, number>();
  const placeBodyPagesMap = new Map<string, Set<number>>();
  const chapterSummaries: BookChapterSummary[] = [];
  const allDossierDisplayedMediaIds = new Set<string>();

  let globalDossierNum = 0;
  let globalPlateNum = 0;

  // Compute exact trim-aware live box geometry (matching bookStyles.ts gutter & rail predicates 1:1!)
  const presetDims = BOOK_TRIM_PRESETS[trimPreset];
  const isNarrowPortraitTrim = presetDims.trimWidthIn <= 6.8;
  const isMediumWidthTrim = presetDims.trimWidthIn <= 8.8;
  const isCompactLandscapeTrim = presetDims.trimHeightIn <= 7.5;
  const isTallPortraitTrim = presetDims.trimHeightIn >= 10.5;

  const conservativePageEstimate = Math.max(
    24,
    scopedPeople.length * (isNarrowPortraitTrim ? 15 : isCompactLandscapeTrim ? 14 : 9) + 48
  );
  const previewGeom = computeInteriorGeometry({
    trimPreset,
    binding,
    paperStock,
    interiorPageCount: conservativePageEstimate,
  });

  const innerMarginIn = Math.max(previewGeom.insideGutterIn, isNarrowPortraitTrim ? 0.65 : 0.875);
  const outerMarginIn = isNarrowPortraitTrim ? 0.55 : isMediumWidthTrim ? 0.68 : 0.825;
  const topMarginIn = isCompactLandscapeTrim ? 0.66 : isNarrowPortraitTrim ? 0.68 : 0.78;
  const bottomMarginIn = isCompactLandscapeTrim ? 0.82 : isNarrowPortraitTrim ? 0.84 : 0.96;

  const liveContentHeightPt = (previewGeom.trimHeightIn - topMarginIn - bottomMarginIn) * 72;
  const liveContentWidthPt = (previewGeom.trimWidthIn - innerMarginIn - outerMarginIn) * 72;

  const railOuterWidthIn = isNarrowPortraitTrim ? 1.58 : isMediumWidthTrim ? 2.36 : 3.04;
  const railPadRightIn = isNarrowPortraitTrim ? 0.14 : 0.24;
  const dossierGapIn = isNarrowPortraitTrim ? 0.18 : isMediumWidthTrim ? 0.28 : 0.36;

  const railInnerWidthPt = (railOuterWidthIn - railPadRightIn) * 72 - 0.6;
  const mainWidthPt = liveContentWidthPt - (railOuterWidthIn + dossierGapIn) * 72;
  const railGapPt = isNarrowPortraitTrim ? 6.0 : 9.0;
  const railLabelPt = isNarrowPortraitTrim ? 16.0 : 17.5;

  const railMaxBudgetPt = liveContentHeightPt - (isTallPortraitTrim ? 18.0 : 20.0);
  const mainMaxBudgetPt = liveContentHeightPt - (isTallPortraitTrim ? 20.0 : 22.0);

  const contColCount: 1 | 2 = isNarrowPortraitTrim ? 1 : 2;
  const contColGapPt = 0.36 * 72;
  const contColWidthPt = contColCount === 1 ? liveContentWidthPt : (liveContentWidthPt - contColGapPt) / 2;
  const continuationCharsPerLine = Math.max(24, Math.floor(contColWidthPt / 4.85));
  const contEventDescCharsPerLine = Math.max(
    18,
    Math.floor((liveContentWidthPt - (isNarrowPortraitTrim ? 112 : 148)) / 4.55)
  );
  const maxChapterRosterRows = isNarrowPortraitTrim
    ? 36
    : isCompactLandscapeTrim
      ? 36
      : isTallPortraitTrim
        ? 66
        : 48;

  const lookupMediaDims = (fileUri: string): ImageDimensions | null => {
    const map = opts.imageDimensionsByFile;
    if (map) {
      const direct = map[fileUri];
      if (direct && direct.widthPx > 0 && direct.heightPx > 0) {
        return {
          width: direct.widthPx,
          height: direct.heightPx,
          aspectRatio: Number((direct.widthPx / direct.heightPx).toFixed(3)),
        };
      }
      const cleanPath = fileUri.split('?')[0] ?? fileUri;
      const lastSlash = cleanPath.lastIndexOf('/');
      const rawBase = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : cleanPath;
      let decodedBase = rawBase;
      try {
        decodedBase = decodeURIComponent(rawBase);
      } catch {
        decodedBase = rawBase;
      }
      const byBase = map[decodedBase] ?? map[rawBase];
      if (byBase && byBase.widthPx > 0 && byBase.heightPx > 0) {
        return {
          width: byBase.widthPx,
          height: byBase.heightPx,
          aspectRatio: Number((byBase.widthPx / byBase.heightPx).toFixed(3)),
        };
      }
    }
    return parseImageDataUriDimensions(fileUri);
  };

  // Precompile O(1) given-name token lookup + single alternation regex for narrative place cross-references
  const givenNameTokenSet = new Set<string>();
  for (const sp of scopedPeople) {
    for (const tok of sp.given_name.toLowerCase().split(/\s+/)) {
      if (tok) givenNameTokenSet.add(tok);
    }
  }
  const searchablePlaceIdsByLowerName = new Map<string, string[]>();
  const escapedPlacePatterns: string[] = [];
  for (const pl of gazetteerPlaces) {
    if (pl.name.length < 5) continue;
    const low = pl.name.toLowerCase();
    if (givenNameTokenSet.has(low)) continue;
    const existingIds = searchablePlaceIdsByLowerName.get(low);
    if (existingIds) {
      existingIds.push(pl.id);
    } else {
      searchablePlaceIdsByLowerName.set(low, [pl.id]);
      escapedPlacePatterns.push(pl.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
  }
  escapedPlacePatterns.sort((a, b) => b.length - a.length);
  const combinedPlaceMentionRe =
    escapedPlacePatterns.length > 0 ? new RegExp(`\\b(?:${escapedPlacePatterns.join('|')})\\b`, 'gi') : null;

  // Map place photos for Gazetteer thumbnails via linked event places
  const eventById = new Map(scopedEvents.map((ev) => [ev.id, ev]));
  const placeMediaByPlaceId = new Map<string, MediaItem>();
  for (const m of scopedMedia) {
    const linkedPlaceId = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    if (
      linkedPlaceId &&
      m.kind === 'milestone' &&
      isAllowedImageUri(m.file) &&
      !/portrait|tomb|burial/i.test(m.caption) &&
      !placeMediaByPlaceId.has(linkedPlaceId)
    ) {
      placeMediaByPlaceId.set(linkedPlaceId, m);
    }
  }

  const mediaById = new Map<string, MediaItem>();
  const mediaBySourceId = new Map<string, MediaItem[]>();
  for (const m of scopedMedia) {
    mediaById.set(m.id, m);
    if (m.source_id) {
      const list = mediaBySourceId.get(m.source_id) ?? [];
      list.push(m);
      mediaBySourceId.set(m.source_id, list);
    }
  }

  const prepareProofExhibitText = (
    ex: SelectedInlineProofExhibit,
    variant: 'rail' | 'opener' | 'continuation'
  ): {
    readonly cleanCap: string;
    readonly metaLine: string;
    readonly figPlainText: string;
  } => {
    const maxCapChars =
      variant === 'rail'
        ? isNarrowPortraitTrim || isCompactLandscapeTrim
          ? 148
          : 205
        : variant === 'opener'
          ? isNarrowPortraitTrim
            ? 170
            : isCompactLandscapeTrim
              ? 195
              : 265
          : isNarrowPortraitTrim || isCompactLandscapeTrim
            ? 240
            : 320;
    const maxProvChars =
      variant === 'rail'
        ? isNarrowPortraitTrim || isCompactLandscapeTrim
          ? 86
          : 132
        : variant === 'opener'
          ? isNarrowPortraitTrim
            ? 96
            : 145
          : 185;

    const baseCap = formatInlineProofCaption(
      ex.media.caption || `${ex.media.kind.replaceAll('_', ' ')}`,
      maxCapChars
    );
    const cleanCap = trimTextToClauseBoundary(baseCap, maxCapChars + 12, true);

    const rawMeta = formatUniquePlateMeta(ex.media.caption, ex.media.date_edtf, ex.media.provenance)
      .replace(/,?\s*\b(?:IO_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
      .replace(/\b(leaves|pp\.?|pages|fols?\.?)\s+(\d+)-(\d+)\b/gi, '$1 $2–$3')
      .replace(/,\s*$/, '')
      .trim();
    const metaLine = trimTextToClauseBoundary(rawMeta, maxProvChars, false);
    const compactExNotes = formatCompactNoteRefs(ex.footnoteNums);
    const noteText =
      compactExNotes.length > 0
        ? ` · ${ex.footnoteNums.length === 1 ? 'Note' : 'Notes'} ${compactExNotes}`
        : '';
    const figPlainText = `Fig.\u00A0${ex.figNum}${noteText}`;

    return { cleanCap, metaLine, figPlainText };
  };

  const estimateRailProofExhibitPt = (ex: SelectedInlineProofExhibit): number => {
    const { cleanCap, metaLine, figPlainText } = prepareProofExhibitText(ex, 'rail');
    const innerW = Math.max(64, railInnerWidthPt - 14.0);
    const maxImgH = isCompactLandscapeTrim ? 104.4 : 131.04;
    const imgH = Math.min(maxImgH, innerW / Math.max(0.45, ex.aspectRatio)) + 1.0;
    const figPt = countWrappedTextLines(figPlainText, Math.max(10, Math.floor(innerW / 4.7))) * 9.2;
    const provPt = metaLine
      ? 1.5 + countWrappedTextLines(metaLine, Math.max(12, Math.floor(innerW / 3.95))) * 8.3
      : 0;
    const capPt = 3.5 + countWrappedTextLines(cleanCap, Math.max(12, Math.floor(innerW / 3.85))) * 10.5;
    return railGapPt + 14.5 + imgH + 9.5 + figPt + provPt + capPt;
  };

  const estimateOpenerMainProofExhibitPt = (ex: SelectedInlineProofExhibit): number => {
    const { cleanCap, metaLine, figPlainText } = prepareProofExhibitText(ex, 'opener');
    const marginTop = isNarrowPortraitTrim ? 5.5 : 8.0;
    if (ex.layout === 'portrait-card') {
      const padY = isNarrowPortraitTrim ? 11.0 : 14.0;
      const padX = isNarrowPortraitTrim ? 14.0 : 17.0;
      const gap = isNarrowPortraitTrim ? 7.0 : 10.0;
      const maxImgW = isNarrowPortraitTrim ? 93.6 : 154.8;
      const maxImgH = isNarrowPortraitTrim ? 77.76 : 106.56;
      const ar = Math.max(0.45, ex.aspectRatio);
      const scaleH = Math.min(maxImgH, maxImgW / ar);
      const imgH = scaleH + 1.0;
      const imgW = Math.min(maxImgW, scaleH * ar) + 1.0;
      const sideCapW = Math.max(68, mainWidthPt - padX - imgW - gap);
      const figPt = countWrappedTextLines(figPlainText, Math.max(10, Math.floor(sideCapW / 4.7))) * 9.2;
      const provPt = metaLine
        ? 1.5 + countWrappedTextLines(metaLine, Math.max(12, Math.floor(sideCapW / 3.95))) * 8.3
        : 0;
      const capPt = 3.5 + countWrappedTextLines(cleanCap, Math.max(12, Math.floor(sideCapW / 3.85))) * 10.5;
      const sideTextPt = figPt + provPt + 4.5 + capPt;
      return marginTop + padY + Math.max(imgH, sideTextPt);
    }

    const padY = isNarrowPortraitTrim ? 10.5 : 13.5;
    const padX = isNarrowPortraitTrim ? 14.0 : 17.0;
    const innerW = Math.max(96, mainWidthPt - padX);
    const maxImgH = isNarrowPortraitTrim ? 64.8 : isCompactLandscapeTrim ? 75.6 : 92.16;
    const imgH = Math.min(maxImgH, innerW / Math.max(0.65, ex.aspectRatio)) + 1.0;
    const figPt = countWrappedTextLines(figPlainText, Math.max(12, Math.floor(innerW / 4.7))) * 9.2;
    const provPt = metaLine
      ? 1.5 + countWrappedTextLines(metaLine, Math.max(14, Math.floor(innerW / 3.95))) * 8.3
      : 0;
    const capPt = 3.5 + countWrappedTextLines(cleanCap, Math.max(14, Math.floor(innerW / 3.85))) * 10.5;
    return marginTop + padY + imgH + 9.5 + figPt + provPt + capPt;
  };

  const renderInlineProofExhibitHtml = (
    ex: SelectedInlineProofExhibit,
    variant: 'rail' | 'opener' | 'continuation'
  ): string => {
    const { cleanCap, metaLine } = prepareProofExhibitText(ex, variant);
    const compactLabelNotes = formatCompactNoteRefs(ex.footnoteNums);
    const noteLabel =
      compactLabelNotes.length > 0
        ? ` · <span class="proof-exhibit-note">${ex.footnoteNums.length === 1 ? 'Note' : 'Notes'} ${compactLabelNotes}</span>`
        : '';
    const extraCls =
      variant === 'rail'
        ? 'proof-exhibit-rail'
        : variant === 'opener'
          ? ex.layout === 'portrait-card'
            ? 'proof-exhibit-opener proof-exhibit-opener-side'
            : 'proof-exhibit-opener'
          : ex.layout === 'panoramic-strip'
            ? 'proof-exhibit-panoramic'
            : ex.layout === 'portrait-card'
              ? 'proof-exhibit-portrait'
              : 'proof-exhibit-card';
    return `<figure class="proof-exhibit ${extraCls}">
      <div class="proof-exhibit-frame"><img src="${escapeHtml(ex.media.file)}" alt="${escapeHtml(cleanCap)}" /></div>
      <figcaption>
        <div class="proof-exhibit-meta">
          <span class="proof-exhibit-fig">Fig.\u00A0${ex.figNum}${noteLabel}</span>
          ${metaLine ? `<span class="proof-exhibit-prov">${escapeHtml(metaLine)}</span>` : ''}
        </div>
        <p class="proof-exhibit-caption">${escapeHtml(cleanCap)}</p>
      </figcaption>
    </figure>`;
  };

  for (let chIdx = 0; chIdx < chapters.length; chIdx += 1) {
    const chapter = chapters[chIdx];
    if (!chapter) continue;
    ensureNextIsRecto();

    const chapterRoman = toRomanUpper(chIdx + 1);
    const rosterLines = chapter.people.map((p) => {
      const life = formatDeceasedLifespan(p);
      return `${cleanPersonDisplayName(p.full_name)} (${life})`;
    });

    const formattedChapterTitleHtml = escapeHtml(chapter.title).replace(
      /\((\d{4}–\d{4})\)/g,
      '<span class="nowrap">($1)</span>'
    );

    // Dynamic height-solved `.chapter-opener` budget (accounts for trim height + wrapped chapter title & epigraph lines!)
    const chWrapPadTopPt = isCompactLandscapeTrim ? 32.4 : 51.84;
    const chHeroMarginBottomPt = isCompactLandscapeTrim ? 17.28 : 24.48;
    const chTitleFontPt = isNarrowPortraitTrim ? 21 : 28;
    const chTitleLinePt = chTitleFontPt * 1.16;
    const chTitleCpl = Math.max(14, Math.floor(liveContentWidthPt / (0.58 * chTitleFontPt)));
    const chTitleLines = countWrappedTextLines(chapter.title, chTitleCpl);
    const chEpigraphFontPt = isNarrowPortraitTrim ? 10 : 11;
    const chEpigraphLinePt = chEpigraphFontPt * 1.42;
    const chEpigraphMaxW = Math.min(liveContentWidthPt, 6.2 * 72);
    const chEpigraphCpl = Math.max(20, Math.floor(chEpigraphMaxW / (0.53 * chEpigraphFontPt)));
    const chEpigraphLines = countWrappedTextLines(chapter.subtitle, chEpigraphCpl);
    const chHeroAndBoxHeaderPt =
      chWrapPadTopPt +
      19.5 +
      chTitleLines * chTitleLinePt +
      34.4 +
      chEpigraphLines * chEpigraphLinePt +
      chHeroMarginBottomPt +
      31.0;
    const chapterRosterBudgetPt = Math.max(44, liveContentHeightPt - chHeroAndBoxHeaderPt - 16.0);

    const rosterColCount = isNarrowPortraitTrim ? 2 : 3;
    const extraChapterHeaderLines = Math.max(0, chTitleLines - 1) + Math.max(0, chEpigraphLines - 2);
    const editorialChapterRosterCap = isCompactLandscapeTrim
      ? Math.max(6, Math.min(maxChapterRosterRows, 14 - 2 * extraChapterHeaderLines))
      : isNarrowPortraitTrim
        ? Math.max(6, Math.min(maxChapterRosterRows, 18 - 2 * extraChapterHeaderLines))
        : isTallPortraitTrim
          ? Math.max(15, Math.min(maxChapterRosterRows, 54 - 3 * extraChapterHeaderLines))
          : Math.max(12, Math.min(maxChapterRosterRows, 33 - 3 * extraChapterHeaderLines));
    const rosterColWidthPt =
      (liveContentWidthPt - (rosterColCount - 1) * 20.16) / Math.max(1, rosterColCount);
    const rosterRowNameCpl = Math.max(12, Math.floor((rosterColWidthPt - 48) / 4.4));
    const avgRosterRowPt = (() => {
      const sample = chapter.people.slice(0, Math.min(chapter.people.length, editorialChapterRosterCap));
      if (sample.length === 0) return 15.5;
      const totalPt = sample.reduce((acc, p) => {
        const nm = cleanPersonDisplayName(p.full_name);
        const lns = countWrappedTextLines(nm, rosterRowNameCpl);
        return acc + lns * 12.6 + 2.8;
      }, 0);
      return Math.max(15.2, totalPt / sample.length);
    })();
    const needsOverflowFooterReserve = chapter.people.length > editorialChapterRosterCap ? 18.0 : 0;
    const budgetRowsPerCol = Math.max(
      2,
      Math.floor((chapterRosterBudgetPt - needsOverflowFooterReserve) / avgRosterRowPt)
    );
    const budgetChapterRosterCap = budgetRowsPerCol * rosterColCount;
    let dynamicMaxChapterRosterRows = Math.min(editorialChapterRosterCap, budgetChapterRosterCap);
    if (
      chapter.people.length > dynamicMaxChapterRosterRows &&
      needsOverflowFooterReserve === 0 &&
      Math.ceil(dynamicMaxChapterRosterRows / rosterColCount) * avgRosterRowPt + 18.0 > chapterRosterBudgetPt
    ) {
      dynamicMaxChapterRosterRows = Math.max(
        rosterColCount * 2,
        dynamicMaxChapterRosterRows - rosterColCount
      );
    }

    const buildSmallCohortCards = (
      includeNarrativeNote: boolean,
      singleCol: boolean
    ): { readonly html: string; readonly estPt: number } => {
      const cardColCount = isNarrowPortraitTrim || singleCol ? 1 : 2;
      const cardOuterW =
        cardColCount === 1 ? Math.min(liveContentWidthPt, 5.8 * 72) : (liveContentWidthPt - 16.0) / 2;
      const cardInnerW = Math.max(90, cardOuterW - 19.5);
      const headCpl = Math.max(16, Math.floor((cardInnerW - 58) / 5.0));
      const metaCpl = Math.max(18, Math.floor(cardInnerW / 4.2));

      const built = chapter.people.map((p, pIdx) => {
        const pName = cleanPersonDisplayName(p.full_name);
        const life = formatDeceasedLifespan(p).replace('Dates unknown', 'n.d.');
        const pGen = generationalModel.displayGenerationByPersonId.get(p.id) ?? 1;
        const pEvents = eventsByPersonId.get(p.id) ?? [];
        const pBirthYrMatch = p.birth_edtf ? /(\d{4})/.exec(p.birth_edtf) : null;
        const pBirthYr = pBirthYrMatch ? Number(pBirthYrMatch[1]) : null;
        const pOwnEvents = pBirthYr
          ? pEvents.filter((ev) => {
              const m = ev.edtf_date ? /(\d{4})/.exec(ev.edtf_date) : null;
              const y = m ? Number(m[1]) : ev.year;
              return !(typeof y === 'number' && y < pBirthYr - 1);
            })
          : pEvents;
        const pDedupedEvents = deduplicateChronologicalEvents(pOwnEvents);
        const pPlaceId = p.primary_place_id ?? pEvents.find((e) => e.place_id)?.place_id;
        const rawPlace = pPlaceId ? (placeById.get(pPlaceId)?.full_name ?? '') : '';
        const cleanPlace = rawPlace
          ? restoreNordicPlaceDiacritics(
              typographize(
                rawPlace.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim()
              )
            )
          : '';
        const pDedicatedNar = dedicatedNarrativesByPersonId.get(p.id)?.[0];
        const pSharedNar = sharedNarrativesByPersonId.get(p.id)?.[0];
        const pNar = pDedicatedNar ?? pSharedNar;
        let narNote = '';
        if (includeNarrativeNote) {
          if (pNar) {
            const colonIdx = pNar.title.indexOf(':');
            if (colonIdx > 0 && colonIdx + 1 < pNar.title.length) {
              narNote = trimTextToClauseBoundary(
                restoreNordicPlaceDiacritics(typographize(pNar.title.slice(colonIdx + 1).trim())),
                76,
                false
              );
            } else if (!pNar.title.toLowerCase().includes(pName.toLowerCase())) {
              narNote = trimTextToClauseBoundary(
                restoreNordicPlaceDiacritics(typographize(pNar.title)),
                76,
                false
              );
            } else {
              narNote = 'Biographical dossier & archival narrative';
            }
          } else if (
            'bio_summary' in p &&
            typeof p.bio_summary === 'string' &&
            p.bio_summary.trim().length > 0
          ) {
            narNote = 'Biographical summary';
          }
        }
        const metaSegments = [
          `Generation ${toRomanUpper(pGen)}`,
          ...(cleanPlace ? [cleanPlace] : []),
          ...(pDedupedEvents.length > 0 ? [pluralize(pDedupedEvents.length, 'documented event')] : []),
          ...(narNote ? [narNote] : []),
        ];
        const headPlain = `${globalDossierNum + pIdx + 1}. ${pName}`;
        const metaPlain = metaSegments.join(' · ');
        const headLines = countWrappedTextLines(headPlain, headCpl);
        const metaLines = countWrappedTextLines(metaPlain, metaCpl);
        const cardPt = 14.5 + headLines * 12.6 + 2.5 + metaLines * 11.2;
        const cardHtml = `<div class="roster-card">
                <div class="roster-card-head">
                  <span class="roster-name">${globalDossierNum + pIdx + 1}. ${escapeHtml(pName)}</span>
                  <span class="roster-dates">${escapeHtml(life)}<span class="kinship-pg">{{PG:${p.id}}}</span></span>
                </div>
                <div class="roster-card-meta">${metaSegments.map((seg) => escapeHtml(seg)).join('<span class="middot">·</span>')}</div>
              </div>`;
        return { cardHtml, cardPt };
      });

      let gridPt = 4.0;
      for (let i = 0; i < built.length; i += cardColCount) {
        const rowSlice = built.slice(i, i + cardColCount);
        const rowMax = Math.max(...rowSlice.map((c) => c.cardPt));
        gridPt += rowMax + (i > 0 ? 8.0 : 0);
      }
      return {
        html: `<div class="chapter-roster-cards${singleCol ? ' roster-cards-single' : ''}">
          ${built.map((b) => b.cardHtml).join('')}
        </div>`,
        estPt: gridPt,
      };
    };

    const selectedSmallCohortCards = (() => {
      if (chapter.people.length === 0 || chapter.people.length > 6) {
        return null;
      }
      const preferSingle = chapter.people.length <= (isCompactLandscapeTrim ? 2 : 3);
      if (preferSingle) {
        const singleFull = buildSmallCohortCards(true, true);
        if (singleFull.estPt <= chapterRosterBudgetPt) return singleFull.html;
      }
      if (!isNarrowPortraitTrim) {
        const twoColFull = buildSmallCohortCards(true, false);
        if (twoColFull.estPt <= chapterRosterBudgetPt) return twoColFull.html;
        const twoColCompact = buildSmallCohortCards(false, false);
        if (twoColCompact.estPt <= chapterRosterBudgetPt) return twoColCompact.html;
      } else {
        const narrowFull = buildSmallCohortCards(true, true);
        if (narrowFull.estPt <= chapterRosterBudgetPt) return narrowFull.html;
        const narrowCompact = buildSmallCohortCards(false, true);
        if (narrowCompact.estPt <= chapterRosterBudgetPt) return narrowCompact.html;
      }
      return null;
    })();

    const chapterRosterBodyHtml =
      selectedSmallCohortCards ??
      `<div class="chapter-roster-grid">
          ${chapter.people
            .slice(0, dynamicMaxChapterRosterRows)
            .map((p) => {
              const life = formatDeceasedLifespan(p).replace('Dates unknown', 'n.d.');
              return `<div class="roster-row">
                <span class="roster-name">${escapeHtml(cleanPersonDisplayName(p.full_name))}</span>
                <span class="roster-dates">${escapeHtml(life)}</span>
              </div>`;
            })
            .join('')}
        </div>
        ${
          chapter.people.length > dynamicMaxChapterRosterRows
            ? `<p style="margin:6pt 0 0;font-size:7.6pt;font-style:italic;color:#6B6458;text-indent:0;">…and ${pluralize(chapter.people.length - dynamicMaxChapterRosterRows, 'additional biographical dossier')} in this chapter.</p>`
            : ''
        }`;

    const openerRef = pushPage({
      kind: 'chapter-opener',
      sectionTitle: `Chapter ${chapterRoman} · ${chapter.title}`,
      heading: chapter.title,
      subtitle: chapter.subtitle,
      lines: rosterLines,
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
      htmlContent: `<div class="chapter-opener-wrap">
        <div class="chapter-opener-hero">
          <div class="chapter-kicker">Chapter ${chapterRoman}</div>
          <h2 class="chapter-title-main">${formattedChapterTitleHtml}</h2>
          <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
          <p class="chapter-epigraph">${escapeHtml(chapter.subtitle)}</p>
        </div>
        <div class="chapter-roster-box">
          <div class="chapter-roster-title">Biographical Dossiers in This Chapter (${pluralize(chapter.people.length, 'Individual')})</div>
          ${chapterRosterBodyHtml}
        </div>
      </div>`,
    });

    let chapterMediaCount = 0;

    for (const person of chapter.people) {
      globalDossierNum += 1;
      const cleanName = cleanPersonDisplayName(person.full_name);
      const lifespan = formatDeceasedLifespan(person);
      const gen = generationalModel.displayGenerationByPersonId.get(person.id) ?? 1;
      const personEvents = eventsByPersonId.get(person.id) ?? [];
      const dedicatedNars = dedicatedNarrativesByPersonId.get(person.id);
      const personNarratives =
        dedicatedNars && dedicatedNars.length > 0
          ? dedicatedNars
          : (sharedNarrativesByPersonId.get(person.id) ?? selectPersonNarratives(person.id, []));
      const personMedia = mediaByPersonId.get(person.id) ?? [];
      chapterMediaCount += personMedia.length;

      // Primary portrait cameo (portrait first, else renderable person.portrait_url)
      const cameoMedia =
        personMedia.find((m) => m.kind === 'portrait' && isAllowedImageUri(m.file)) ??
        (person.portrait_url && isAllowedImageUri(person.portrait_url)
          ? ({
              id: `portrait-${person.id}`,
              file: person.portrait_url,
              caption: `${cleanName}`,
              kind: 'portrait',
            } as MediaItem)
          : undefined);
      if (cameoMedia) {
        allDossierDisplayedMediaIds.add(cameoMedia.id);
        for (const sm of scopedMedia) {
          if (sm.file === cameoMedia.file) {
            allDossierDisplayedMediaIds.add(sm.id);
          }
        }
      }

      // Vital records extraction
      const nonSubjectRoles = new Set(['parent', 'spouse', 'child', 'sibling', 'household', 'witness']);
      const isPrimarySubject = (e: (typeof personEvents)[number]): boolean => {
        const myPt = e.participants.find((pt) => pt.person_id === person.id);
        if (myPt?.role) {
          if (myPt.role === 'principal' || myPt.role === 'subject' || myPt.role === 'primary') return true;
          if (nonSubjectRoles.has(myPt.role)) return false;
        }
        return e.title.toLowerCase().includes(cleanName.toLowerCase());
      };
      const birthEv = personEvents.find(
        (e) =>
          isPrimarySubject(e) &&
          ((e.category ?? '').toLowerCase() === 'birth' || /\b(?:birth|born|baptis)/i.test(e.title))
      );
      const deathEv = personEvents.find(
        (e) =>
          isPrimarySubject(e) &&
          ((e.category ?? '').toLowerCase() === 'death' ||
            /\b(?:death|died|burial|assassination)/i.test(e.title))
      );
      const birthPlace = birthEv?.place_id ? placeById.get(birthEv.place_id)?.full_name : '';
      const deathPlace = deathEv?.place_id ? placeById.get(deathEv.place_id)?.full_name : '';

      const firstPlaceId = personEvents.find((e) => e.place_id)?.place_id;
      const primaryPlace = firstPlaceId ? (placeById.get(firstPlaceId)?.full_name ?? '') : '';

      const birthLine = [formatArchivalDate(person.birth_edtf), birthPlace ? typographize(birthPlace) : '']
        .filter(Boolean)
        .join(' · ');
      const deathLine = [formatArchivalDate(person.death_edtf), deathPlace ? typographize(deathPlace) : '']
        .filter(Boolean)
        .join(' · ');

      // Compute exact `.dossier-banner` height (accounting for 2-line flex wrap on narrow/long names)
      const nameFontPt = isNarrowPortraitTrim ? 16 : 19;
      const nameLinePt = nameFontPt * 1.15;
      const lifeFontPt = isNarrowPortraitTrim ? 9.2 : 10.5;
      const lifeLinePt = lifeFontPt * 1.22;
      const bannerNamePlain = `${globalDossierNum}. ${cleanName}`;
      const bannerLifePlain = `Generation ${toRomanUpper(gen)} · ${lifespan}`;
      const estBannerNameW = bannerNamePlain.length * 0.53 * nameFontPt;
      const estBannerLifeW = bannerLifePlain.length * 0.49 * lifeFontPt;
      const bannerChromePt = (isNarrowPortraitTrim ? 4.5 + 6.5 : 6.0 + 9.0) + 0.75;
      const bannerPt =
        estBannerNameW + 10 + estBannerLifeW <= mainWidthPt
          ? nameLinePt + bannerChromePt
          : Math.max(1, Math.ceil(estBannerNameW / mainWidthPt)) * nameLinePt +
            4.0 +
            lifeLinePt +
            bannerChromePt;

      // Exact `.dossier-main` block height estimators (calibrated for ragged-right `text-wrap: pretty` + drop cap)
      const proseFontPt = isNarrowPortraitTrim ? 9.4 : 10.0;
      const proseLinePt = isNarrowPortraitTrim ? 14.15 : 15.05;
      const proseCpl = Math.max(22, Math.floor(mainWidthPt / (0.535 * proseFontPt)));
      const subheadCpl = Math.max(18, Math.floor(mainWidthPt / (0.62 * 8.6)));
      const quoteFontPt = isNarrowPortraitTrim ? 8.8 : 9.3;
      const quoteLinePt = isNarrowPortraitTrim ? 12.8 : 13.5;
      const quoteCpl = Math.max(18, Math.floor(Math.max(90, mainWidthPt - 22) / (0.5 * quoteFontPt)));

      const estimateSubheadPt = (text: string): number =>
        11.5 + countWrappedTextLines(text, subheadCpl) * 11.3;
      const estimateMainBlockPt = (blk: RenderedNarrativeBlock): number => {
        if (blk.kind === 'heading') {
          return estimateSubheadPt(blk.plainText);
        }
        if (blk.kind === 'blockquote') {
          return 11.5 + countWrappedTextLines(blk.plainText, quoteCpl) * quoteLinePt;
        }
        return countWrappedTextLines(`Indent ${blk.plainText}`, proseCpl) * proseLinePt;
      };

      // Collect bio_summary & narrative structured blocks
      const narrativeHtmlBlocks: string[] = [];
      const plainNarrativeLines: string[] = [];
      let usedDropCap = false;
      let bioSummaryPt = 0;

      const bioText =
        'bio_summary' in person && typeof person.bio_summary === 'string' ? person.bio_summary.trim() : '';
      if (bioText) {
        const bioStructured = renderMarkdownBlocksWithProofs(bioText, { dropCapFirst: true });
        narrativeHtmlBlocks.push(...bioStructured.map((b) => b.html));
        bioSummaryPt = bioStructured.reduce((acc, b) => acc + estimateMainBlockPt(b), 0);
        usedDropCap = bioStructured.length > 0;
        plainNarrativeLines.push(stripMarkdownToPlain(bioText));
      }

      // Parse primary narrative blocks FIRST so inline narrative footnotes register before event-only footnotes
      const primaryNar = personNarratives[0];
      let allNarStructuredBlocks: RenderedNarrativeBlock[] = [];
      if (primaryNar) {
        const citeNums = primaryNar.source_ids
          .map((sid) => registerSource(sid))
          .filter((n): n is number => n !== null);
        const citeSup = citeNums.length > 0 ? citeNums.toSorted((a, b) => a - b).join(',') : undefined;
        const rawFilteredMd = primaryNar.body_md
          .split(/\r?\n/)
          .filter((ln) => !/^\s*\|/.test(ln) && !/^\s*---+$/.test(ln))
          .join('\n');
        const unfusedMd = normalizeSingleNewlineMarkdownParagraphs(
          restoreNordicPlaceDiacritics(rawFilteredMd)
        );
        const preparedMd = (() => {
          if (primaryNar.subject_person_id !== person.id) {
            return unfusedMd;
          }
          const minEventReserveEstimatePt =
            personEvents.length === 0 ? 0 : isCompactLandscapeTrim ? 38.0 : 58.0;
          const availFirstParaPt = Math.max(
            120,
            mainMaxBudgetPt - bannerPt - bioSummaryPt - 36.0 - minEventReserveEstimatePt
          );
          const maxFirstParaLines = Math.max(7, Math.floor(availFirstParaPt / proseLinePt));
          const maxOpeningParaPlainChars = Math.max(320, (maxFirstParaLines - 1) * proseCpl);
          return splitOversizedOpeningMarkdownParagraph(unfusedMd, maxOpeningParaPlainChars);
        })();
        allNarStructuredBlocks = renderMarkdownBlocksWithProofs(preparedMd, {
          dropCapFirst: !usedDropCap,
          citeSuperscript: citeSup,
          resolveFootnote: (sid) => registerSource(sid),
          stripLeadingH1: true,
        });
      }

      // Pre-filter, deduplicate, and pre-format ALL chronological life events up front so exact wrapped
      // row heights and Full-Fit Override budgets match the rendered DOM 1-to-1!
      const birthYrMatch = person.birth_edtf ? /(\d{4})/.exec(person.birth_edtf) : null;
      const personBirthYear = birthYrMatch ? Number(birthYrMatch[1]) : null;
      const ownTimelineEvents = personBirthYear
        ? personEvents.filter((ev) => {
            const evStartMatch = ev.edtf_date ? /(\d{4})/.exec(ev.edtf_date) : null;
            const evStartYear = evStartMatch ? Number(evStartMatch[1]) : ev.year;
            if (typeof evStartYear === 'number' && evStartYear < personBirthYear - 1) return false;
            return true;
          })
        : personEvents;
      const dedupedEvents = deduplicateChronologicalEvents(ownTimelineEvents);

      const evDateColPt = isNarrowPortraitTrim ? 56.16 : 80.64;
      const evGapPt = isNarrowPortraitTrim ? 5.0 : 8.0;
      const evBadgeWidthPt = isNarrowPortraitTrim ? 45.0 : 53.0;
      const evDescWidthPt = Math.max(70, mainWidthPt - evDateColPt - 2 * evGapPt - evBadgeWidthPt);
      const evFontPt = isNarrowPortraitTrim ? 8.1 : 8.6;
      const evLinePt = isNarrowPortraitTrim ? 10.85 : 11.95;
      const evDescCpl = Math.max(12, Math.floor(evDescWidthPt / (0.52 * evFontPt)));
      const evDateCpl = isNarrowPortraitTrim ? 13 : 17;
      const evDateLinePt = isNarrowPortraitTrim ? 9.0 : 10.0;
      const evPadBorderPt = isNarrowPortraitTrim ? 6.2 : 7.6;
      const timelineHeadPt = 7.0 + railLabelPt;
      const overflowNoticePt =
        4.0 +
        countWrappedTextLines(
          'Additional life events continue on p. 999 (99 additional events recorded).',
          Math.max(20, Math.floor(mainWidthPt / 3.85))
        ) *
          10.4;

      const formattedEvents = dedupedEvents.map((ev) => {
        const dateStr = formatArchivalDate(ev.edtf_date) || 'Undated';
        const placeObj = ev.place_id ? placeById.get(ev.place_id) : undefined;
        const placeName = placeObj?.name ?? '';
        const cleanPlName = placeName ? typographize(placeName.replace(/\s*\([^)]*\)/g, '').trim()) : '';
        const baseCounty = cleanPlName.replace(/\s+County$/i, '').trim();
        let evTitle = typographize(ev.title)
          .replace(/\bresided in Rural\b/gi, 'resided in rural township')
          .replace(/\bResided in\b/g, 'resided in')
          .replace(/\bGraduated from\b/g, 'graduated from')
          .replace(/\bAttended\b/g, 'attended');
        if (
          cleanPlName &&
          baseCounty &&
          baseCounty !== cleanPlName &&
          evTitle.toLowerCase().endsWith(`in ${baseCounty.toLowerCase()}`)
        ) {
          evTitle = `${evTitle.slice(0, evTitle.length - baseCounty.length)}${cleanPlName}`;
        }
        const showPlace =
          Boolean(cleanPlName) &&
          !evTitle.toLowerCase().includes(cleanPlName.toLowerCase()) &&
          !(baseCounty && baseCounty.length >= 4 && evTitle.toLowerCase().includes(baseCounty.toLowerCase()));
        const citeNums = ev.sources
          .map((s) => registerSource(s.source_id))
          .filter((n): n is number => n !== null);
        const compactRefs = citeNums.length > 0 ? formatCompactNoteRefs(citeNums) : '';
        const badge = formatConfidenceBadge(ev.sources[0]?.confidence);
        const html = `<div class="event-row">
          <span class="event-date">${escapeHtml(dateStr)}</span>
          <span class="event-desc">${escapeHtml(evTitle)}${showPlace ? ` — <span class="event-place">${escapeHtml(cleanPlName)}</span>` : ''}${compactRefs ? `<sup class="cite-ref">${compactRefs}</sup>` : ''}</span>
          <span class="conf-badge conf-${badge.tier}">${badge.label}</span>
        </div>`;

        const plainTitle = typographize(ev.title);
        const plainSuffix =
          placeName && !plainTitle.toLowerCase().includes(placeName.toLowerCase())
            ? ` — ${typographize(placeName)}`
            : '';
        const plainLine = `• ${dateStr}: ${plainTitle}${plainSuffix}`;

        const fullDescForWrap = `${evTitle}${showPlace ? ` — ${cleanPlName}` : ''}${compactRefs ? ` ${compactRefs}` : ''}`;
        const descLines = countWrappedTextLines(fullDescForWrap, evDescCpl);
        const dateLines = countWrappedTextLines(dateStr, evDateCpl);
        const rowPt = Math.max(dateLines * evDateLinePt, descLines * evLinePt) + evPadBorderPt;

        return {
          html,
          plainLine,
          citeNums,
          rowPt,
        };
      });

      // Solve trim-aware `openingBlockCount` (up to 3 prose paragraphs on Quarto when short,
      // full-biography absorption when all prose + events fit, and stepping down to 1 paragraph on
      // compact trims when Paragraph 1 + Paragraph 2 would overflow!).
      let openingBlockCount = 0;
      let openingProsePt = bioSummaryPt;
      const continuationBioBlocks: RenderedNarrativeBlock[] = [];
      let continuationBioTitle = '';

      if (primaryNar && allNarStructuredBlocks.length > 0) {
        const titleDuplicatesPerson = primaryNar.title.toLowerCase().includes(cleanName.toLowerCase());
        const syntheticTitlePt =
          !titleDuplicatesPerson && allNarStructuredBlocks[0]?.kind !== 'heading'
            ? estimateSubheadPt(typographize(primaryNar.title))
            : 0;

        // Group blocks into atomic [optional-headings..., proseBlock] units so headings never orphan
        const atomicUnits: Array<{
          readonly endIndex: number;
          readonly unitPt: number;
          readonly plainLen: number;
        }> = [];
        {
          let pendingPt = 0;
          for (let bi = 0; bi < allNarStructuredBlocks.length; bi += 1) {
            const blk = allNarStructuredBlocks[bi];
            if (!blk) continue;
            const bPt = estimateMainBlockPt(blk);
            if (blk.kind === 'heading') {
              pendingPt += bPt;
            } else {
              atomicUnits.push({
                endIndex: bi + 1,
                unitPt: pendingPt + bPt,
                plainLen: blk.plainText.length,
              });
              pendingPt = 0;
            }
          }
        }

        const totalAllEventsPt =
          formattedEvents.length > 0
            ? timelineHeadPt + formattedEvents.reduce((acc, e) => acc + e.rowPt, 0)
            : 0;
        const totalAllBioProsePt =
          bioSummaryPt + syntheticTitlePt + atomicUnits.reduce((acc, u) => acc + u.unitPt, 0);
        const hasAnyInlineProofCandidate =
          allNarStructuredBlocks.some((b) => b.proofRefs.length > 0) ||
          personMedia.some(
            (m) => m.id !== cameoMedia?.id && m.kind !== 'portrait' && isAllowedImageUri(m.file)
          );

        if (
          atomicUnits.length > 0 &&
          !hasAnyInlineProofCandidate &&
          bannerPt + totalAllBioProsePt + totalAllEventsPt <= mainMaxBudgetPt
        ) {
          // Full-biography absorption override: every paragraph and every event fits on the opener!
          const lastUnit = atomicUnits[atomicUnits.length - 1];
          openingBlockCount = lastUnit ? lastUnit.endIndex : 0;
          openingProsePt = totalAllBioProsePt;
        } else if (atomicUnits.length > 0) {
          const minEventsReserveCount = Math.min(2, formattedEvents.length);
          const minTimelineReservePt =
            formattedEvents.length === 0
              ? 0
              : timelineHeadPt +
                formattedEvents.slice(0, minEventsReserveCount).reduce((acc, e) => acc + e.rowPt, 0) +
                (formattedEvents.length > minEventsReserveCount ? overflowNoticePt : 0);
          const hardProseMaxPt = mainMaxBudgetPt - bannerPt - minTimelineReservePt;
          const thirdParaTargetCapPt = formattedEvents.length > 4 ? 405 : 475;
          const maxProseUnits = isTallPortraitTrim ? 3 : 2;

          let curPt = bioSummaryPt + syntheticTitlePt;
          let acceptedUnits = 0;
          for (let ui = 0; ui < atomicUnits.length; ui += 1) {
            const unit = atomicUnits[ui];
            if (!unit) continue;
            if (acceptedUnits === 0) {
              if (bioSummaryPt > 0 && curPt + unit.unitPt > hardProseMaxPt) {
                break;
              }
              curPt += unit.unitPt;
              openingBlockCount = unit.endIndex;
              acceptedUnits += 1;
              continue;
            }
            if (acceptedUnits >= maxProseUnits) {
              break;
            }
            const unitCapPt =
              acceptedUnits >= 2 ? Math.min(hardProseMaxPt, thirdParaTargetCapPt) : hardProseMaxPt;
            if (curPt + unit.unitPt > unitCapPt) {
              break;
            }
            // Anti-orphan guard for 3rd paragraph on Quarto: never strand a single tiny trailing paragraph alone
            if (acceptedUnits === 2 && primaryNar.subject_person_id === person.id) {
              const remUnits = atomicUnits.slice(ui + 1);
              if (remUnits.length === 1 && (remUnits[0]?.plainLen ?? 0) < 380) {
                break;
              }
            }
            curPt += unit.unitPt;
            openingBlockCount = unit.endIndex;
            acceptedUnits += 1;
          }
          openingProsePt = acceptedUnits > 0 ? curPt : bioSummaryPt;
        } else {
          // Edge case: narrative contained only a heading
          openingBlockCount = bioSummaryPt === 0 ? Math.min(1, allNarStructuredBlocks.length) : 0;
        }

        while (openingBlockCount > 1 && allNarStructuredBlocks[openingBlockCount - 1]?.kind === 'heading') {
          openingBlockCount -= 1;
        }

        const openingBlocks = allNarStructuredBlocks.slice(0, openingBlockCount);
        if (openingBlocks.length > 0) {
          if (!titleDuplicatesPerson && openingBlocks[0]?.kind !== 'heading') {
            narrativeHtmlBlocks.push(
              `<h4 class="bio-subhead">${escapeHtml(typographize(primaryNar.title))}</h4>`
            );
            plainNarrativeLines.push(typographize(primaryNar.title));
          }
          narrativeHtmlBlocks.push(...openingBlocks.map((b) => b.html));
          usedDropCap = true;
          for (const b of openingBlocks) {
            if (b.plainText) {
              plainNarrativeLines.push(b.plainText);
            }
          }
        }
        if (primaryNar.subject_person_id === person.id && allNarStructuredBlocks.length > openingBlockCount) {
          continuationBioTitle = typographize(primaryNar.title);
          continuationBioBlocks.push(...allNarStructuredBlocks.slice(openingBlockCount));
        }
      }

      // Select & classify inline primary-source proof imagery linked to this biography's footnotes!
      const proofSelection = selectInlineBiographyProofMedia({
        personId: person.id,
        blocks: allNarStructuredBlocks,
        openingBlockCount,
        personMedia,
        mediaById,
        mediaBySourceId,
        cameoMediaId: cameoMedia?.id,
        hasPortraitCameo: Boolean(cameoMedia),
        isRenderableUri: isAllowedImageUri,
        maxContinuationExhibits: 2,
        imageDimensionsByFile: opts.imageDimensionsByFile,
      });

      // Exact `.dossier-rail` point-height solver: portrait cameo + wrapped vitals + wrapped kinship + rail exhibit
      const parents = kinship.parentsOf.get(person.id) ?? [];
      const spouses = kinship.spousesOf.get(person.id) ?? [];
      const children = (kinship.childrenOf.get(person.id) ?? []).toSorted((a, b) =>
        (a.birth_edtf ?? '9999').localeCompare(b.birth_edtf ?? '9999')
      );

      const maxCameoMetaChars = isNarrowPortraitTrim || isCompactLandscapeTrim ? 88 : 118;
      const maxCameoCapChars = isNarrowPortraitTrim || isCompactLandscapeTrim ? 138 : 176;
      const cameoMeta = cameoMedia
        ? trimTextToClauseBoundary(
            sanitizePortraitRailText(
              formatUniquePlateMeta(cameoMedia.caption, cameoMedia.date_edtf, cameoMedia.provenance).replace(
                /\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi,
                ''
              )
            ),
            maxCameoMetaChars,
            false
          )
        : '';
      const cleanCameoCap = cameoMedia
        ? trimTextToClauseBoundary(
            sanitizePortraitRailText(
              cleanArchivalCaptionText(cameoMedia.caption).replace(/\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi, '')
            ),
            maxCameoCapChars,
            false
          )
        : '';
      const portraitPt = (() => {
        if (!cameoMedia) return 0;
        const innerCameoW = Math.max(60, railInnerWidthPt - (isNarrowPortraitTrim ? 8.0 : 11.0));
        const maxCameoImgH = isNarrowPortraitTrim ? 87.84 : isCompactLandscapeTrim ? 118.8 : 147.6;
        const cameoDims = lookupMediaDims(cameoMedia.file);
        const cameoImgH =
          (cameoDims
            ? Math.min(maxCameoImgH, innerCameoW / Math.max(0.45, cameoDims.aspectRatio))
            : maxCameoImgH) + 1.0;
        const cameoCapFull = `${cleanCameoCap}${cameoMeta ? ` · ${cameoMeta}` : ''}.`;
        const capFontPt = isNarrowPortraitTrim ? 6.8 : 7.5;
        const capLinePt = isNarrowPortraitTrim ? 8.6 : 9.9;
        const capCpl = Math.max(12, Math.floor(innerCameoW / (0.5 * capFontPt)));
        const capLines = countWrappedTextLines(cameoCapFull, capCpl);
        return (
          (isNarrowPortraitTrim ? 8.0 : 11.0) +
          cameoImgH +
          (isNarrowPortraitTrim ? 3.0 : 4.0) +
          capLines * capLinePt
        );
      })();

      const vitalTdWidthPt = Math.max(48, railInnerWidthPt - (isNarrowPortraitTrim ? 36.0 : 44.64));
      const vitalFontPt = isNarrowPortraitTrim ? 7.7 : 8.3;
      const vitalLinePt = isNarrowPortraitTrim ? 10.0 : 11.4;
      const vitalCpl = Math.max(10, Math.floor(vitalTdWidthPt / (0.5 * vitalFontPt)));
      const activeVitalStrings: string[] = [];
      if (birthLine) activeVitalStrings.push(birthLine);
      if (deathLine) activeVitalStrings.push(deathLine);
      if (!birthLine && !deathLine) activeVitalStrings.push(lifespan);
      if (!birthLine && primaryPlace) activeVitalStrings.push(typographize(primaryPlace));
      const railVitalPt =
        railLabelPt +
        activeVitalStrings.reduce(
          (acc, s) => acc + countWrappedTextLines(s, vitalCpl) * vitalLinePt + 4.2,
          0
        );

      const kinFontPt = isNarrowPortraitTrim ? 7.6 : 8.2;
      const kinLinePt = isNarrowPortraitTrim ? 9.9 : 11.3;
      const kinItemMarginPt = isNarrowPortraitTrim ? 1.2 : 2.0;
      const kinGroupHeadPt = 11.2 + (isNarrowPortraitTrim ? 3.5 : 5.0);
      const kinCpl = Math.max(14, Math.floor(railInnerWidthPt / (0.5 * kinFontPt)));

      const estimateKinEntryPt = (rel: Person, prefix = ''): number => {
        const rName = cleanPersonDisplayName(rel.full_name);
        const rLife = formatDeceasedLifespan(rel).replace('Dates unknown', '');
        const pgSuffix = scopedPersonIds.has(rel.id) ? ' p.\u00A0999' : '';
        const plain = `${prefix ? `${prefix} ` : ''}${rName}${rLife ? ` (${rLife})` : ''}${pgSuffix}`;
        return countWrappedTextLines(plain, kinCpl) * kinLinePt + kinItemMarginPt;
      };

      const adoptParents = parents.filter((p) => (p.lineage_group ?? '').toLowerCase().includes('adopt'));
      const bioParents = parents.filter((p) => !(p.lineage_group ?? '').toLowerCase().includes('adopt'));
      const parentGroupCount =
        parents.length === 0 ? 0 : adoptParents.length > 0 && bioParents.length > 0 ? 2 : 1;
      const railParentsPt =
        parentGroupCount * kinGroupHeadPt + parents.reduce((acc, p) => acc + estimateKinEntryPt(p), 0);

      const spouseWithDates = spouses.map((s) => {
        const mEv = personEvents.find(
          (e) =>
            ((e.category ?? '').toLowerCase() === 'marriage' || /\bmarri/i.test(e.title)) &&
            (e.participants.some((pt) => pt.person_id === s.id) ||
              e.title.toLowerCase().includes(cleanPersonDisplayName(s.full_name).toLowerCase()))
        );
        const mDate = mEv?.edtf_date ? formatArchivalDate(mEv.edtf_date) : '';
        const marriagePt = mDate ? countWrappedTextLines(`m. ${mDate}`, kinCpl) * 9.8 : 0;
        return { spouse: s, mDate, itemPt: estimateKinEntryPt(s) + marriagePt };
      });
      const railSpousesPt =
        spouseWithDates.length > 0
          ? kinGroupHeadPt + spouseWithDates.reduce((acc, x) => acc + x.itemPt, 0)
          : 0;

      const childItemPts = children.map((c, ci) => estimateKinEntryPt(c, `${toRomanLower(ci + 1)}.`));
      const estimateChildrenGroupPt = (shownCount: number): number => {
        if (children.length === 0) return 0;
        let pt = kinGroupHeadPt;
        for (let i = 0; i < shownCount; i += 1) {
          pt += childItemPts[i] ?? 0;
        }
        if (shownCount < children.length) {
          const morePlain = `+${children.length - shownCount} additional children recorded`;
          pt += countWrappedTextLines(morePlain, kinCpl) * kinLinePt + kinItemMarginPt;
        }
        return pt;
      };

      const hasAnyKin = parents.length > 0 || spouses.length > 0 || children.length > 0;
      const railBaseBeforeChildrenPt =
        (cameoMedia ? portraitPt + railGapPt : 0) +
        railVitalPt +
        (hasAnyKin ? railGapPt + railLabelPt + railParentsPt + railSpousesPt : 0);

      const minChildrenWithRailProof = Math.min(
        children.length,
        isNarrowPortraitTrim ? 4 : isCompactLandscapeTrim ? 3 : 5
      );
      const railExhibitPt =
        !cameoMedia && proofSelection.openerRailExhibit
          ? estimateRailProofExhibitPt(proofSelection.openerRailExhibit)
          : Number.POSITIVE_INFINITY;
      const canFitOpenerRailProof =
        !cameoMedia &&
        Boolean(proofSelection.openerRailExhibit) &&
        railBaseBeforeChildrenPt + estimateChildrenGroupPt(minChildrenWithRailProof) + railExhibitPt <=
          railMaxBudgetPt;
      const activeOpenerRailExhibit =
        canFitOpenerRailProof && proofSelection.openerRailExhibit
          ? proofSelection.openerRailExhibit
          : undefined;

      // Solve dynamic `maxRailChildren` strictly within the remaining `.dossier-rail` point budget
      const remainingRailForChildrenPt =
        railMaxBudgetPt - railBaseBeforeChildrenPt - (activeOpenerRailExhibit ? railExhibitPt : 0);
      const editorialChildCap =
        isNarrowPortraitTrim || isCompactLandscapeTrim ? 7 : isTallPortraitTrim ? 14 : 9;
      let maxRailChildren = 0;
      let omitChildOverflowLine = false;
      if (children.length > 0) {
        let fitted = -1;
        for (let k = Math.min(children.length, editorialChildCap); k >= 0; k -= 1) {
          if (estimateChildrenGroupPt(k) <= remainingRailForChildrenPt) {
            fitted = k;
            break;
          }
        }
        if (fitted >= 0) {
          maxRailChildren = fitted;
        } else {
          maxRailChildren = 0;
          omitChildOverflowLine = true;
        }
      }

      // If rail exhibit couldn't fit in a tall left rail, promote it gracefully to the right main column!
      const candidateMainExhibit =
        proofSelection.openerMainExhibit ??
        (!canFitOpenerRailProof && !cameoMedia ? (proofSelection.openerRailExhibit ?? undefined) : undefined);

      const candidateMainExhibitPt = candidateMainExhibit
        ? estimateOpenerMainProofExhibitPt(candidateMainExhibit)
        : Number.POSITIVE_INFINITY;
      const minEventsForMainProofCount = Math.min(2, formattedEvents.length);
      const minEventsForMainProofPt =
        formattedEvents.length === 0
          ? 0
          : timelineHeadPt +
            formattedEvents.slice(0, minEventsForMainProofCount).reduce((acc, e) => acc + e.rowPt, 0) +
            (formattedEvents.length > minEventsForMainProofCount ? overflowNoticePt : 0);
      const canFitOpenerMainProof =
        Boolean(candidateMainExhibit) &&
        bannerPt + openingProsePt + proseLinePt + candidateMainExhibitPt + minEventsForMainProofPt <=
          mainMaxBudgetPt;
      const promotedMainToCont: SelectedInlineProofExhibit[] =
        !canFitOpenerMainProof && candidateMainExhibit && continuationBioBlocks.length > 0
          ? [
              {
                ...candidateMainExhibit,
                placement: 'continuation-inline',
                afterBlockIndex: openingBlockCount,
              },
            ]
          : [];
      let seqFig = 1;
      const renumberedRailExhibit = activeOpenerRailExhibit
        ? { ...activeOpenerRailExhibit, figNum: seqFig++ }
        : undefined;
      const activeOpenerMainExhibit =
        canFitOpenerMainProof && candidateMainExhibit
          ? { ...candidateMainExhibit, figNum: seqFig++ }
          : undefined;
      const renumberedContinuationExhibits = [
        ...promotedMainToCont,
        ...proofSelection.continuationExhibits,
      ].map((ex) => ({
        ...ex,
        figNum: seqFig++,
      }));
      const actuallyEmbeddedMediaIds = new Set<string>();
      if (renumberedRailExhibit) actuallyEmbeddedMediaIds.add(renumberedRailExhibit.media.id);
      if (activeOpenerMainExhibit) actuallyEmbeddedMediaIds.add(activeOpenerMainExhibit.media.id);
      for (const ex of renumberedContinuationExhibits) {
        actuallyEmbeddedMediaIds.add(ex.media.id);
      }
      for (const id of actuallyEmbeddedMediaIds) {
        allDossierDisplayedMediaIds.add(id);
      }

      // Dynamic `visibleEvents` solver with Full-Fit Override (keeps ALL events on the opener whenever
      // they physically fit, eliminating 1–3 event overflow runt pages!)
      const usedMainBeforeEventsPt =
        bannerPt + openingProsePt + (activeOpenerMainExhibit ? proseLinePt + candidateMainExhibitPt : 0);
      const remainingEventsBudgetPt = mainMaxBudgetPt - usedMainBeforeEventsPt;
      let maxVisibleEvents = 0;

      if (formattedEvents.length > 0) {
        const fullFitEventsPt = timelineHeadPt + formattedEvents.reduce((acc, e) => acc + e.rowPt, 0);
        if (fullFitEventsPt <= remainingEventsBudgetPt) {
          maxVisibleEvents = formattedEvents.length;
        } else {
          let runningRowsPt = 0;
          let kFit = 0;
          for (let i = 0; i < formattedEvents.length; i += 1) {
            const evItem = formattedEvents[i];
            if (!evItem) continue;
            if (timelineHeadPt + runningRowsPt + evItem.rowPt + overflowNoticePt > remainingEventsBudgetPt) {
              break;
            }
            runningRowsPt += evItem.rowPt;
            kFit = i + 1;
          }
          const splitHardCap = isTallPortraitTrim
            ? activeOpenerMainExhibit
              ? 9
              : 16
            : isCompactLandscapeTrim
              ? activeOpenerMainExhibit
                ? 4
                : 6
              : activeOpenerMainExhibit
                ? 5
                : 10;
          maxVisibleEvents = Math.min(kFit, splitHardCap);
          // Anti-runt tail split when there is no continuation prose to share the overflow leaf
          const remCount = formattedEvents.length - maxVisibleEvents;
          if (continuationBioBlocks.length === 0 && remCount > 0 && remCount < 4 && maxVisibleEvents > 3) {
            maxVisibleEvents = Math.max(3, formattedEvents.length - 4);
          }
        }
      }

      const visibleFormattedEvents = formattedEvents.slice(0, maxVisibleEvents);
      const overflowFormattedEvents = formattedEvents.slice(maxVisibleEvents);
      const eventRowsHtml = visibleFormattedEvents.map((e) => e.html);
      const overflowEventRowsHtml = overflowFormattedEvents.map((e) => e.html);
      const plainEventLines = visibleFormattedEvents.map((e) => e.plainLine);

      const pageFootnotes: string[] = [];
      const seenPageFn = new Set<number>();
      for (const e of visibleFormattedEvents) {
        for (const num of e.citeNums) {
          if (!seenPageFn.has(num)) {
            seenPageFn.add(num);
            const src = citedSourcesOrdered[num - 1];
            if (src) {
              pageFootnotes.push(`${num}. ${getFormattedSource(src).text}`);
            }
          }
        }
      }

      // Structured Kinship Block (with placeholder tokens `{{PG:personId}}` resolved after all chapters!)
      const renderKinshipEntry = (rel: Person, prefix = ''): string => {
        const rName = cleanPersonDisplayName(rel.full_name);
        const rLife = formatDeceasedLifespan(rel).replace('Dates unknown', '');
        return `<p class="kinship-item">${prefix ? `<em>${prefix}</em> ` : ''}${escapeHtml(rName)}${rLife ? ` (${escapeHtml(rLife)})` : ''}<span class="kinship-pg">{{PG:${rel.id}}}</span></p>`;
      };

      const kinshipHtml = hasAnyKin
        ? `<div>
              <div class="rail-section-label">Documented Kinship</div>
              ${(() => {
                if (parents.length === 0) return '';
                if (adoptParents.length > 0 && bioParents.length > 0) {
                  return `<div class="kinship-group"><span class="kinship-role">Biological Parents</span>${bioParents.map((p) => renderKinshipEntry(p)).join('')}</div>
                    <div class="kinship-group"><span class="kinship-role">Adoptive Parents</span>${adoptParents.map((p) => renderKinshipEntry(p)).join('')}</div>`;
                }
                return `<div class="kinship-group"><span class="kinship-role">Parents</span>${parents.map((p) => renderKinshipEntry(p)).join('')}</div>`;
              })()}
              ${
                spouseWithDates.length > 0
                  ? `<div class="kinship-group"><span class="kinship-role">${spouseWithDates.length === 1 ? 'Spouse' : 'Spouses'}</span>${spouseWithDates
                      .map(({ spouse: s, mDate }) => {
                        const entry = renderKinshipEntry(s);
                        return mDate
                          ? `${entry.slice(0, -4)}<span style="display:block;font-size:7.4pt;font-style:italic;color:#6B6458;margin-left:2pt;">m. ${escapeHtml(mDate)}</span></p>`
                          : entry;
                      })
                      .join('')}</div>`
                  : ''
              }
              ${(() => {
                if (children.length === 0) return '';
                if (omitChildOverflowLine && maxRailChildren === 0) {
                  return `<div class="kinship-group"><span class="kinship-role">Children (${children.length} recorded)</span></div>`;
                }
                return `<div class="kinship-group"><span class="kinship-role">Children (${children.length})</span>${children
                  .slice(0, maxRailChildren)
                  .map((c, ci) => renderKinshipEntry(c, `${toRomanLower(ci + 1)}.`))
                  .join('')}${
                  children.length > maxRailChildren
                    ? `<p class="kinship-item"><em>+${children.length - maxRailChildren} additional children recorded</em></p>`
                    : ''
                }</div>`;
              })()}
            </div>`
        : '';

      const portraitHtml = cameoMedia
        ? `<div class="portrait-bay">
            <div class="portrait-crop-frame"><img src="${escapeHtml(cameoMedia.file)}" alt="${escapeHtml(cleanCameoCap)}" /></div>
            <p class="portrait-caption" style="overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(cleanCameoCap)}${cameoMeta ? `<span class="middot">·</span>${escapeHtml(cameoMeta)}` : ''}.</p>
          </div>`
        : '';

      // Compute estimated single-page opener height to detect sparse stub-person dossiers (< 38% live height)
      const estRailUsedPt =
        railBaseBeforeChildrenPt +
        (children.length > 0
          ? omitChildOverflowLine && maxRailChildren === 0
            ? kinGroupHeadPt
            : estimateChildrenGroupPt(maxRailChildren)
          : 0) +
        (renumberedRailExhibit ? railExhibitPt : 0);
      const estVisibleEventsPt =
        visibleFormattedEvents.length > 0
          ? timelineHeadPt +
            visibleFormattedEvents.reduce((acc, e) => acc + e.rowPt, 0) +
            (overflowFormattedEvents.length > 0 ? overflowNoticePt : 0)
          : overflowFormattedEvents.length > 0 && remainingEventsBudgetPt >= 22
            ? overflowNoticePt
            : 0;
      const estMainUsedPt =
        bannerPt +
        openingProsePt +
        estVisibleEventsPt +
        (activeOpenerMainExhibit ? proseLinePt + candidateMainExhibitPt : 0);
      const estOpenerFillRatio = Math.max(estRailUsedPt, estMainUsedPt) / Math.max(1, liveContentHeightPt);

      let stubLeadParaHtml = '';
      let stubArchivalContextHtml = '';

      if (
        continuationBioBlocks.length === 0 &&
        overflowEventRowsHtml.length === 0 &&
        estOpenerFillRatio < 0.38
      ) {
        const fullParents = parents.length > 0 ? parents : (safeFullParentsOf.get(person.id) ?? []);
        const siblingMap = new Map<string, Person>();
        for (const par of fullParents) {
          for (const sib of kinship.childrenOf.get(par.id) ?? []) {
            if (sib.id !== person.id) siblingMap.set(sib.id, sib);
          }
          for (const sib of safeFullChildrenOf.get(par.id) ?? []) {
            if (sib.id !== person.id && !siblingMap.has(sib.id)) siblingMap.set(sib.id, sib);
          }
        }
        const sortedSiblings = [...siblingMap.values()].toSorted((a, b) =>
          (a.birth_edtf ?? '9999').localeCompare(b.birth_edtf ?? '9999')
        );

        const relatedNarratives = mentioningSubjectNarrativesByPersonId.get(person.id) ?? [];
        const relatedSubjects: Person[] = [];
        const seenRelatedSubjectIds = new Set<string>();
        for (const rn of relatedNarratives) {
          const sid = rn.subject_person_id;
          if (!sid || seenRelatedSubjectIds.has(sid)) continue;
          const sp = personById.get(sid) ?? safeFullPersonById.get(sid);
          if (sp) {
            seenRelatedSubjectIds.add(sid);
            relatedSubjects.push(sp);
          }
        }

        const associatedMedia = associatedStubMediaByPersonId.get(person.id) ?? [];
        const stubSourceIdsOrdered: string[] = [];
        const seenStubSourceIds = new Set<string>();
        const collectSourceId = (sid: string | null | undefined): void => {
          if (!sid || seenStubSourceIds.has(sid)) return;
          const srcObj = sourceById.get(sid);
          if (!srcObj || isDraftPlaceholderSource(srcObj)) return;
          seenStubSourceIds.add(sid);
          stubSourceIdsOrdered.push(sid);
        };
        for (const ev of personEvents) {
          for (const s of ev.sources) collectSourceId(s.source_id);
        }
        for (const m of associatedMedia) {
          collectSourceId(m.source_id);
        }
        if (stubSourceIdsOrdered.length < 2) {
          for (const rn of relatedNarratives) {
            for (const sid of rn.source_ids) {
              if (stubSourceIdsOrdered.length >= 3) break;
              collectSourceId(sid);
            }
          }
        }

        const hasGroundedStubContext =
          fullParents.length > 0 ||
          spouses.length > 0 ||
          children.length > 0 ||
          dedupedEvents.length > 0 ||
          stubSourceIdsOrdered.length > 0;

        if (hasGroundedStubContext) {
          let remainingStubPt = Math.max(0, mainMaxBudgetPt - estMainUsedPt - 8.0);
          const formatRelativeRefHtml = (rel: Person): string => {
            const rName = escapeHtml(cleanPersonDisplayName(rel.full_name));
            const rLife = formatDeceasedLifespan(rel).replace('Dates unknown', '');
            const rLifePart = rLife ? ` (${escapeHtml(rLife)})` : '';
            const rPgPart = scopedPersonIds.has(rel.id)
              ? `<span class="kinship-pg">{{PG:${rel.id}}}</span>`
              : '';
            return `${rName}${rLifePart}${rPgPart}`;
          };

          const altNamesClean = (person.alt_names ?? [])
            .map((a) => cleanPersonDisplayName(a))
            .filter((a) => a.length > 0 && a.toLowerCase() !== cleanName.toLowerCase());
          const recordedPlaceIds = new Set<string>();
          if (person.primary_place_id) recordedPlaceIds.add(person.primary_place_id);
          for (const ev of personEvents) {
            if (ev.place_id) recordedPlaceIds.add(ev.place_id);
          }
          const recordedPlaces = [...recordedPlaceIds]
            .map((pid) => placeById.get(pid)?.full_name ?? '')
            .filter(Boolean)
            .map((pl) =>
              restoreNordicPlaceDiacritics(
                typographize(pl.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim())
              )
            );

          if (narrativeHtmlBlocks.length === 0 && remainingStubPt >= 56) {
            const sentences: string[] = [];
            const altClause =
              altNamesClean.length > 0
                ? ` (also recorded in archival registers as ${altNamesClean.map((a) => escapeHtml(a)).join(' and ')})`
                : '';
            const spanClause = lifespan && lifespan !== 'Dates unknown' ? ` (${escapeHtml(lifespan)})` : '';
            const placeClause = recordedPlaces[0] ? ` in ${escapeHtml(recordedPlaces[0])}` : '';
            if (fullParents.length > 0) {
              const parentRefs = fullParents.map((par) => formatRelativeRefHtml(par)).join(' and ');
              sentences.push(
                `<strong>${escapeHtml(cleanName)}</strong>${altClause}${spanClause} is documented in Generation ${toRomanUpper(gen)} of <em>${escapeHtml(chapter.title)}</em>${placeClause} as the ${person.sex === 'F' ? 'daughter' : person.sex === 'M' ? 'son' : 'child'} of ${parentRefs}.`
              );
            } else {
              sentences.push(
                `<strong>${escapeHtml(cleanName)}</strong>${altClause}${spanClause} is documented in Generation ${toRomanUpper(gen)} of <em>${escapeHtml(chapter.title)}</em>${placeClause}.`
              );
            }
            if (sortedSiblings.length > 0) {
              const inScopeSibCount = sortedSiblings.filter((s) => scopedPersonIds.has(s.id)).length;
              sentences.push(
                `Archival kinship records place ${escapeHtml(person.given_name || cleanName)} within a documented sibling household of ${pluralize(sortedSiblings.length + 1, 'child', 'children')}${inScopeSibCount > 0 ? ` (${pluralize(inScopeSibCount, 'sibling dossier')} cross-referenced in this volume)` : ''}.`
              );
            }
            if (relatedSubjects.length > 0) {
              const relLinks = relatedSubjects
                .slice(0, 3)
                .map((sp) => formatRelativeRefHtml(sp))
                .join(' and ');
              sentences.push(
                `Extended household narrative and primary-record analysis appear in the biographical ${relatedSubjects.length === 1 ? 'dossier' : 'dossiers'} of ${relLinks}.`
              );
            }
            const leadInner = sentences.join(' ');
            const leadPlain = stripHtmlToPlainText(leadInner);
            const estLeadPt = countWrappedTextLines(leadPlain, proseCpl) * proseLinePt + 6.0;
            if (estLeadPt <= remainingStubPt) {
              stubLeadParaHtml = `<p class="bio-para bio-para-opening">${leadInner}</p>`;
              plainNarrativeLines.push(leadPlain);
              remainingStubPt -= estLeadPt;
            }
          }

          // Structured Archival Record & Kinship Context ledger rows
          const contextRows: Array<{
            readonly label: string;
            readonly valueHtml: string;
            readonly plain: string;
          }> = [];
          const lineageVal = `${escapeHtml(chapter.title)}<span class="middot">·</span>Generation ${toRomanUpper(gen)}${
            altNamesClean.length > 0
              ? `<span class="middot">·</span>Recorded variants: ${altNamesClean.map((a) => `<em>${escapeHtml(a)}</em>`).join(', ')}`
              : ''
          }`;
          contextRows.push({
            label: 'Lineage',
            valueHtml: lineageVal,
            plain: stripHtmlToPlainText(lineageVal),
          });

          if (fullParents.length > 0) {
            const pHtml = fullParents
              .map((par) => formatRelativeRefHtml(par))
              .join('<span class="middot">·</span>');
            contextRows.push({
              label: 'Parentage',
              valueHtml: pHtml,
              plain: stripHtmlToPlainText(pHtml),
            });
          }

          if (sortedSiblings.length > 0) {
            const maxShownSibs = isTallPortraitTrim ? 7 : 5;
            const shownSibs = sortedSiblings.slice(0, maxShownSibs);
            const remSibs = sortedSiblings.length - shownSibs.length;
            const sibHtml = `${shownSibs.map((s) => formatRelativeRefHtml(s)).join('<span class="middot">·</span>')}${
              remSibs > 0 ? ` <em>(+${pluralize(remSibs, 'additional documented sibling')})</em>` : ''
            }`;
            contextRows.push({
              label: 'Siblings',
              valueHtml: sibHtml,
              plain: stripHtmlToPlainText(sibHtml),
            });
          }

          if (spouses.length > 0 || children.length > 0) {
            const parts: string[] = [];
            if (spouses.length > 0) {
              parts.push(`Spouse: ${spouses.map((s) => formatRelativeRefHtml(s)).join(', ')}`);
            }
            if (children.length > 0) {
              const shownCh = children.slice(0, 5);
              parts.push(
                `Children (${children.length}): ${shownCh.map((c) => formatRelativeRefHtml(c)).join(', ')}${
                  children.length > 5 ? ` (+${children.length - 5} more)` : ''
                }`
              );
            }
            const famHtml = parts.join('<span class="middot">·</span>');
            contextRows.push({
              label: 'Household',
              valueHtml: famHtml,
              plain: stripHtmlToPlainText(famHtml),
            });
          }

          if (recordedPlaces.length > 0) {
            const locHtml = recordedPlaces
              .slice(0, 3)
              .map((pl) => escapeHtml(pl))
              .join('<span class="middot">·</span>');
            contextRows.push({
              label: 'Localities',
              valueHtml: locHtml,
              plain: recordedPlaces.slice(0, 3).join(' · '),
            });
          }

          const vitalCoverageNote =
            person.birth_edtf && person.death_edtf
              ? 'Birth and mortality dates documented in archival registers.'
              : person.birth_edtf && !person.death_edtf
                ? 'Birth date documented in civil/parish registers; subsequent death or marriage entry not yet located in extant records.'
                : !person.birth_edtf && person.death_edtf
                  ? 'Death/burial entry documented; birth register entry remains unlocated.'
                  : 'Vital dates unrecorded in extant indexed registers; identity established via kinship records.';
          const statusParts = [
            pluralize(dedupedEvents.length, 'chronological life event'),
            pluralize(stubSourceIdsOrdered.length, 'cited archival source'),
            ...(associatedMedia.length > 0
              ? [pluralize(associatedMedia.length, 'linked documentary record scan')]
              : []),
          ];
          const statusHtml = `${escapeHtml(statusParts.join(' · '))}. <em>${escapeHtml(vitalCoverageNote)}</em>`;
          contextRows.push({
            label: 'Status',
            valueHtml: statusHtml,
            plain: `${statusParts.join(' · ')}. ${vitalCoverageNote}`,
          });

          const ctxLabelWidthPt = isNarrowPortraitTrim ? 52.0 : 68.0;
          const ctxValWidthPt = Math.max(80, mainWidthPt - ctxLabelWidthPt - 8.0);
          const ctxFontPt = isNarrowPortraitTrim ? 7.9 : 8.4;
          const ctxLinePt = isNarrowPortraitTrim ? 11.1 : 12.0;
          const ctxValCpl = Math.max(16, Math.floor(ctxValWidthPt / (0.52 * ctxFontPt)));

          const acceptedCtxRowsHtml: string[] = [];
          let ctxBlockPt = 11.0 + railLabelPt;
          if (ctxBlockPt + 24.0 <= remainingStubPt) {
            for (const row of contextRows) {
              const rPt = countWrappedTextLines(row.plain, ctxValCpl) * ctxLinePt + 6.2;
              if (acceptedCtxRowsHtml.length > 0 && ctxBlockPt + rPt > remainingStubPt) {
                break;
              }
              if (ctxBlockPt + rPt <= remainingStubPt) {
                acceptedCtxRowsHtml.push(
                  `<tr style="border-bottom:0.5pt solid #E3DCCD;"><th style="text-align:left;vertical-align:top;padding:3pt 8pt 3pt 0;width:${isNarrowPortraitTrim ? '0.72in' : '0.94in'};font-size:7.3pt;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#5C5549;">${escapeHtml(row.label)}</th><td style="vertical-align:top;padding:3pt 0;color:#1A1D23;">${row.valueHtml}</td></tr>`
                );
                ctxBlockPt += rPt;
              }
            }
          }

          let sourcesSubBlockHtml = '';
          if (acceptedCtxRowsHtml.length > 0) {
            remainingStubPt -= ctxBlockPt;
            // Render formatted Evidence Explained source citations + linked documentary record notes within remaining budget
            const citCpl = Math.max(
              20,
              Math.floor(mainWidthPt / (0.51 * (isNarrowPortraitTrim ? 7.7 : 8.1)))
            );
            const citLinePt = isNarrowPortraitTrim ? 10.6 : 11.4;
            const citItemsHtml: string[] = [];
            let citUsedPt = 10.0 + railLabelPt;

            if (stubSourceIdsOrdered.length > 0 && citUsedPt + 22.0 <= remainingStubPt) {
              const maxStubCits = isTallPortraitTrim ? 5 : 3;
              for (const sid of stubSourceIdsOrdered.slice(0, maxStubCits)) {
                const srcObj = sourceById.get(sid);
                if (!srcObj) continue;
                const fnNum = registerSource(sid);
                const formattedSrc = getFormattedSource(srcObj, true);
                const prefixPlain = fnNum ? `Note ${fnNum} — ` : '';
                const itemPt =
                  countWrappedTextLines(`${prefixPlain}${formattedSrc.text}`, citCpl) * citLinePt + 4.8;
                if (citUsedPt + itemPt > remainingStubPt) {
                  break;
                }
                const noteBadgeHtml = fnNum
                  ? `<span style="font-family:'DejaVu Sans Mono',monospace;font-size:7.1pt;font-weight:600;color:#1B2A4A;margin-right:5pt;">Note ${fnNum}</span>`
                  : '';
                citItemsHtml.push(
                  `<div style="padding:2.4pt 0;border-bottom:0.45pt solid #EAE3D5;font-size:${isNarrowPortraitTrim ? '7.7pt' : '8.1pt'};line-height:1.38;color:#2B2F36;">${noteBadgeHtml}${formattedSrc.html}</div>`
                );
                citUsedPt += itemPt;
              }
            }

            if (associatedMedia.length > 0 && citUsedPt + 24.0 <= remainingStubPt) {
              for (const m of associatedMedia.slice(0, isTallPortraitTrim ? 2 : 1)) {
                const cleanDocCap = trimTextToClauseBoundary(
                  formatInlineProofCaption(m.caption || 'Archival record scan', 180),
                  185,
                  true
                );
                const mPt = countWrappedTextLines(`Exhibit Scan — ${cleanDocCap}`, citCpl) * citLinePt + 4.8;
                if (citUsedPt + mPt > remainingStubPt) break;
                citItemsHtml.push(
                  `<div style="padding:2.4pt 0;border-bottom:0.45pt solid #EAE3D5;font-size:${isNarrowPortraitTrim ? '7.6pt' : '8.0pt'};line-height:1.36;color:#3E3A34;"><span style="font-family:'DejaVu Sans Mono',monospace;font-size:7.0pt;font-weight:600;color:#8A6B3E;text-transform:uppercase;letter-spacing:0.06em;margin-right:5pt;">Archival Scan</span><em>${escapeHtml(cleanDocCap)}</em></div>`
                );
                citUsedPt += mPt;
              }
            }

            if (citItemsHtml.length > 0) {
              sourcesSubBlockHtml = `<div style="margin-top:10pt;">
                <div class="rail-section-label">Cited Archival Sources &amp; Documentary Evidence</div>
                ${citItemsHtml.join('\n')}
              </div>`;
            }

            stubArchivalContextHtml = `<div class="archival-context-ledger" style="margin-top:11pt;">
              <div class="rail-section-label">Archival Record &amp; Kinship Context</div>
              <table style="width:100%;border-collapse:collapse;font-size:${isNarrowPortraitTrim ? '7.9pt' : '8.4pt'};line-height:1.4;">
                ${acceptedCtxRowsHtml.join('\n')}
              </table>
              ${sourcesSubBlockHtml}
            </div>`;
          }
        }
      }

      const dossierHtml = `<div class="dossier-grid">
        <aside class="dossier-rail">
          ${portraitHtml}
          <div>
            <div class="rail-section-label">Vital Record Ledger</div>
            <table class="vital-table">
              ${birthLine ? `<tr><th>Born</th><td>${escapeHtml(birthLine)}</td></tr>` : ''}
              ${deathLine ? `<tr><th>Died</th><td>${escapeHtml(deathLine)}</td></tr>` : ''}
              ${!birthLine && !deathLine ? `<tr><th>Span</th><td>${escapeHtml(lifespan)}</td></tr>` : ''}
              ${!birthLine && primaryPlace ? `<tr><th>Place</th><td>${escapeHtml(typographize(primaryPlace))}</td></tr>` : ''}
            </table>
          </div>
          ${kinshipHtml}
          ${renumberedRailExhibit ? renderInlineProofExhibitHtml(renumberedRailExhibit, 'rail') : ''}
        </aside>
        <div class="dossier-main">
          <div class="dossier-banner">
            <h2 class="dossier-name">${globalDossierNum}. ${escapeHtml(cleanName)}</h2>
            <span class="dossier-lifespan">Generation ${toRomanUpper(gen)}<span class="middot">·</span>${escapeHtml(lifespan)}</span>
          </div>
          ${stubLeadParaHtml}
          ${(() => {
            if (!activeOpenerMainExhibit || narrativeHtmlBlocks.length === 0)
              return narrativeHtmlBlocks.join('\n');
            const tag = ` <span class="fig-callout">(see Fig.\u00A0${activeOpenerMainExhibit.figNum})</span>`;
            let placed = false;
            const out = narrativeHtmlBlocks.map((h) => {
              if (placed || !h.includes('<sup class="cite-ref">')) return h;
              for (const fn of activeOpenerMainExhibit.footnoteNums) {
                const reSup = new RegExp(`(<sup class="cite-ref">[^<]*\\b${fn}\\b[^<]*</sup>)`);
                if (reSup.test(h)) {
                  placed = true;
                  return h.replace(reSup, `$1${tag}`);
                }
              }
              return h;
            });
            return out.join('\n');
          })()}
          ${
            eventRowsHtml.length > 0
              ? `<div class="timeline-ledger-wrap">
                  <div class="rail-section-label">Chronological Life Events</div>
                  ${eventRowsHtml.join('\n')}
                  ${overflowFormattedEvents.length > 0 ? `<p style="margin:4pt 0 0;font-size:7.6pt;font-style:italic;color:#6B6458;">Additional life events continue on p.\u00A0{{EVENTS_PG}} (${pluralize(overflowFormattedEvents.length, 'additional event')} recorded).</p>` : ''}
                </div>`
              : overflowFormattedEvents.length > 0 && remainingEventsBudgetPt >= 22
                ? `<p style="margin:6pt 0 0;font-size:7.6pt;font-style:italic;color:#6B6458;">Chronological life events continue on p.\u00A0{{EVENTS_PG}} (${pluralize(overflowFormattedEvents.length, 'documented event')} recorded).</p>`
                : ''
          }
          ${activeOpenerMainExhibit ? renderInlineProofExhibitHtml(activeOpenerMainExhibit, 'opener') : ''}
          ${stubArchivalContextHtml}
        </div>
      </div>`;

      const dossierPageIdx = pages.length;
      const dossierRef = pushPage({
        kind: 'biography',
        sectionTitle: chapter.title,
        heading: `${globalDossierNum}. ${cleanName}`,
        subtitle: lifespan,
        lines: [
          `Lifespan: ${lifespan}`,
          ...(primaryPlace ? [`Primary Place: ${typographize(primaryPlace)}`] : []),
          ...(parents.length > 0
            ? [`Parents: ${parents.map((p) => cleanPersonDisplayName(p.full_name)).join(', ')}`]
            : []),
          ...(spouses.length > 0
            ? [`Spouse: ${spouses.map((s) => cleanPersonDisplayName(s.full_name)).join(', ')}`]
            : []),
          ...plainNarrativeLines,
          ...(plainEventLines.length > 0 ? ['', 'Chronological Life Events:', ...plainEventLines] : []),
        ],
        footnotes: [...pageFootnotes]
          .toSorted((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
          .slice(0, 5),
        htmlContent: dossierHtml,
        imageDataUri: cameoMedia?.file,
        imageCaption: cameoMedia?.caption,
      });

      dossierBodyPageByPersonId.set(person.id, dossierRef.bodyNum);
      dossierPageIndicesByPersonId.set(person.id, dossierPageIdx);

      // Paginate remaining paragraphs + inline proof exhibits into balanced 2-column archival continuation leaves
      if (continuationBioBlocks.length > 0 || overflowEventRowsHtml.length > 0) {
        // Anchor "(see Fig. n)" directly after the sentence/note that cites each continuation exhibit
        for (const ex of renumberedContinuationExhibits) {
          if (ex.afterBlockIndex === undefined) continue;
          const ci = ex.afterBlockIndex - openingBlockCount;
          const blk = continuationBioBlocks[ci];
          const closeTag =
            blk?.kind === 'paragraph' && blk.html.endsWith('</p>')
              ? '</p>'
              : blk?.kind === 'blockquote' && blk.html.endsWith('</blockquote>')
                ? '</blockquote>'
                : null;
          if (!blk || !closeTag) continue;
          const tag = ` <span class="fig-callout">(see Fig. ${ex.figNum})</span>`;
          let anchored = false;
          for (const fn of ex.footnoteNums) {
            const reSupG = new RegExp(`<sup class="cite-ref">[^<]*\\b${fn}\\b[^<]*</sup>`, 'g');
            const matches = [...blk.html.matchAll(reSupG)];
            const lastMatch = matches[matches.length - 1];
            if (lastMatch && lastMatch.index !== undefined) {
              const endIdx = lastMatch.index + lastMatch[0].length;
              continuationBioBlocks[ci] = {
                ...blk,
                html: `${blk.html.slice(0, endIdx)}${tag}${blk.html.slice(endIdx)}`,
              };
              anchored = true;
              break;
            }
          }
          if (!anchored) {
            const mergedHtml = `${blk.html.slice(0, -closeTag.length)}${tag}${closeTag}`.replace(
              /<span class="fig-callout">\(see Figs?\.\s*([0-9,\s–]+)\)<\/span>\s*<span class="fig-callout">\(see Fig\.\s*(\d+)\)<\/span>/g,
              '<span class="fig-callout">(see Figs. $1, $2)</span>'
            );
            continuationBioBlocks[ci] = {
              ...blk,
              html: mergedHtml,
            };
          }
        }
        const contBannerPt =
          cleanName.length > (isNarrowPortraitTrim ? 18 : 26)
            ? isNarrowPortraitTrim
              ? 50
              : 58
            : isNarrowPortraitTrim
              ? 33
              : 38;
        const contSafetyPt = isCompactLandscapeTrim ? 18 : isNarrowPortraitTrim ? 20 : 28;
        const contMaxVerticalPt = Math.max(140, liveContentHeightPt - contBannerPt - contSafetyPt);
        const overflowEventRowHeightsPt = overflowEventRowsHtml.map((rowHtml) => {
          const plainRow = stripHtmlToPlainText(rowHtml);
          const descChars = Math.max(1, plainRow.length - 18);
          const lines = Math.max(1, Math.ceil(descChars / contEventDescCharsPerLine));
          return 7.5 + lines * 10.6;
        });
        const contPlans = paginateBiographyContinuationPages({
          continuationBlocks: continuationBioBlocks,
          blockIndexOffset: openingBlockCount,
          continuationExhibits: renumberedContinuationExhibits,
          overflowEventCount: overflowEventRowsHtml.length,
          maxPages: 28,
          maxColPt: contMaxVerticalPt * contColCount,
          charsPerColLine: continuationCharsPerLine,
          colCount: contColCount,
          maxVerticalPt: contMaxVerticalPt,
          contentHeightPt: liveContentHeightPt,
          contentWidthPt: liveContentWidthPt,
          colWidthPt: contColWidthPt,
          bannerPt: contBannerPt,
          isCompactHeight: isCompactLandscapeTrim,
          isNarrowPortrait: isNarrowPortraitTrim,
          overflowEventRowHeightsPt,
        });
        const expandedPlans: Array<{
          readonly items: ContinuationPagePlan['items'];
          readonly eventRows: readonly string[];
        }> = contPlans.map((plan) => {
          const evStart = plan.eventStartIndex ?? 0;
          const evCount = plan.eventCount ?? (plan.includeOverflowEvents ? overflowEventRowsHtml.length : 0);
          return {
            items: plan.items,
            eventRows: evCount > 0 ? overflowEventRowsHtml.slice(evStart, evStart + evCount) : [],
          };
        });
        expandedPlans.forEach((plan, cIdx) => {
          const renderedItems = plan.items.map((item) =>
            item.type === 'block'
              ? item.block.html
              : renderInlineProofExhibitHtml(item.exhibit, 'continuation')
          );
          const plainItems = plan.items.map((item) =>
            item.type === 'block'
              ? item.block.plainText
              : `Fig.\u00A0${item.exhibit.figNum}: ${formatInlineProofCaption(item.exhibit.media.caption)}`
          );
          const appendEventsHtml =
            plan.eventRows.length > 0
              ? `<div class="timeline-ledger-wrap timeline-ledger-cont" style="margin-top:${renderedItems.length > 0 ? '10pt' : '2pt'};">
                  <div class="rail-section-label">Chronological Life Events (continued)</div>
                  ${plan.eventRows.join('\n')}
                </div>`
              : '';
          const contRef = pushPage({
            kind: 'biography',
            sectionTitle: chapter.title,
            heading: `${cleanName} — Biography (continued${expandedPlans.length > 1 ? ` · Part ${cIdx + 2}` : ''})`,
            subtitle: continuationBioTitle,
            lines: plainItems,
            footnotes: [],
            htmlContent: `<div class="dossier-banner">
              <h3 class="dossier-name">${escapeHtml(cleanName)} <span class="heading-continued">(continued)</span></h3>
              <span class="dossier-lifespan">Generation ${toRomanUpper(gen)}<span class="middot">·</span>${escapeHtml(lifespan)}</span>
            </div>
            ${renderedItems.length > 0 ? `<div class="bio-continuation-cols">${renderedItems.join('\n')}</div>` : ''}
            ${appendEventsHtml}`,
          });
          if (plan.eventRows.length > 0 && pages[dossierPageIdx]?.htmlContent?.includes('{{EVENTS_PG}}')) {
            const dp = pages[dossierPageIdx];
            if (dp?.htmlContent) {
              pages[dossierPageIdx] = {
                ...dp,
                htmlContent: dp.htmlContent.replaceAll('{{EVENTS_PG}}', String(contRef.bodyNum)),
              };
            }
          }
          recordIndexTerm(
            'person',
            buildPersonIndexName(person, lifespan, hasHomonym(person)),
            contRef.bodyNum,
            false
          );
        });
      }

      // Record person in Index (bold principal biography page!) + secondary kinship appearances
      const idxTerm = buildPersonIndexName(person, lifespan, hasHomonym(person));
      recordIndexTerm('person', idxTerm, dossierRef.bodyNum, true);
      for (const rel of [...parents, ...spouses, ...children]) {
        const relLife = formatDeceasedLifespan(rel);
        const relTerm = buildPersonIndexName(rel, relLife, hasHomonym(rel));
        recordIndexTerm('person', relTerm, dossierRef.bodyNum, false);
      }
      // Married-woman cross-reference under husband's surname (NGSQ Every-Name standard)
      if (person.sex === 'F' && spouses.length > 0) {
        const husbSurname = spouses[0]?.surname?.trim();
        const maidenClean = person.surname?.trim() ?? '';
        if (
          husbSurname &&
          maidenClean &&
          maidenClean.toLowerCase() !== 'unknown' &&
          maidenClean.toLowerCase() !== 'unk' &&
          husbSurname.toLowerCase() !== maidenClean.toLowerCase()
        ) {
          const marriedTerm = `${husbSurname}, ${cleanPersonDisplayName(person.given_name)} (${maidenClean})`;
          recordIndexTerm('person', marriedTerm, dossierRef.bodyNum, false);
        }
      }

      // Track place cross-references for Gazetteer (propagating up parent_id hierarchy)
      const recordPlaceRef = (startPlaceId: string | null | undefined) => {
        let curPlaceId: string | null | undefined = startPlaceId;
        const visitedPlaces = new Set<string>();
        while (curPlaceId && !visitedPlaces.has(curPlaceId)) {
          visitedPlaces.add(curPlaceId);
          const set = placeBodyPagesMap.get(curPlaceId) ?? new Set<number>();
          set.add(dossierRef.bodyNum);
          placeBodyPagesMap.set(curPlaceId, set);
          curPlaceId = placeById.get(curPlaceId)?.parent_id;
        }
      };
      for (const ev of personEvents) {
        recordPlaceRef(ev.place_id);
      }
      // Also capture localities mentioned in this person's biographical narrative in O(textLen) via precompiled alternation regex
      if (combinedPlaceMentionRe && personNarratives.length > 0) {
        const personNarPlain = personNarratives.map((n) => n.body_md).join(' ');
        if (personNarPlain.length > 0) {
          const seenMatchedLow = new Set<string>();
          for (const m of personNarPlain.matchAll(combinedPlaceMentionRe)) {
            const matchedLow = (m[0] ?? '').toLowerCase();
            if (!matchedLow || seenMatchedLow.has(matchedLow)) continue;
            seenMatchedLow.add(matchedLow);
            for (const pid of searchablePlaceIdsByLowerName.get(matchedLow) ?? []) {
              recordPlaceRef(pid);
            }
          }
        }
      }

      // Museum Exhibition Photo Plates (only for non-portrait or additional plates so we don't duplicate a lone cameo)
      const exhibitionPlates = personMedia.filter(
        (m) =>
          isAllowedImageUri(m.file) &&
          !actuallyEmbeddedMediaIds.has(m.id) &&
          (!cameoMedia || m.id !== cameoMedia.id) &&
          m.kind !== 'record_scan' &&
          m.kind !== 'document_scan' &&
          m.kind !== 'headstone'
      );
      for (const m of exhibitionPlates) {
        allDossierDisplayedMediaIds.add(m.id);
      }
      const packedPersonPlates = packPhotoPlateChunks(exhibitionPlates, previewGeom, {
        fallbackTitlePrefix: `${cleanName} Archival Plate`,
      });
      for (const [pChunkIdx, packedChunk] of packedPersonPlates.entries()) {
        const chunk = packedChunk.items;
        const isSingle = packedChunk.layout === 'hero-1up';
        const plateCardsHtml = packedChunk.cards
          .map((card) => {
            const m = card.item;
            globalPlateNum += 1;
            const plateTitle = card.title || cleanPlateTitle(m.caption || `${cleanName} Archival Plate`);
            const heroContext =
              card.context ||
              `Archival photographic and documentary record associated with ${cleanName} (${lifespan}).`;
            if (isSingle) {
              return `<div class="plate-hero-grid">
                <div class="plate-mat-frame">
                  <img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />
                </div>
                <div class="plate-label">
                  <div class="plate-num">Plate ${globalPlateNum}</div>
                  <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                  <p class="plate-context">${escapeHtml(heroContext)}</p>
                  ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
                  ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
                </div>
              </div>`;
            }
            return `<figure class="plate-card-inner">
              <div class="plate-mat-frame">
                <img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />
              </div>
              <figcaption class="plate-label">
                <div class="plate-num">Plate ${globalPlateNum}</div>
                <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                ${card.context ? `<p class="plate-context">${escapeHtml(card.context)}</p>` : ''}
                ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
                ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
              </figcaption>
            </figure>`;
          })
          .join('\n');

        const plateRef = pushPage({
          kind: 'photo-plate',
          sectionTitle: `${chapter.title} · Archival Plates`,
          heading: pChunkIdx === 0 ? `Archival Plates — ${cleanName}` : 'Archival Plates (Continued)',
          subtitle:
            pChunkIdx === 0
              ? pluralize(chunk.length, 'exhibition archival plate')
              : `${cleanName} · ${pluralize(chunk.length, 'exhibition archival plate')}`,
          lines: chunk.map((m, idx) => {
            const meta = [
              m.date_edtf ? formatArchivalDate(m.date_edtf) : '',
              m.provenance ? typographize(m.provenance) : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `Plate ${globalPlateNum - chunk.length + idx + 1}: ${typographize(m.caption)}${meta ? ` (${meta})` : ''}`;
          }),
          footnotes: [],
          imageDataUri: chunk[0]?.file,
          imageCaption: chunk[0]?.caption,
          htmlContent: isSingle ? plateCardsHtml : `<div class="plate-multi-grid">${plateCardsHtml}</div>`,
        });
        recordIndexTerm('person', idxTerm, plateRef.bodyNum);
      }
    }

    chapterSummaries.push({
      id: chapter.id,
      title: chapter.title,
      startPage: openerRef.physicalPage,
      displayStartFolio: openerRef.displayFolio,
      personCount: chapter.people.length,
      mediaCount: chapterMediaCount,
    });
  }

  // Resolve `{{PG:personId}}` dossier folio cross-reference placeholders across ALL pages (pedigree charts, chapter openers, dossiers)
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
    const p = pages[pageIdx];
    if (!p) continue;
    const hasHtmlToken = Boolean(p.htmlContent?.includes('{{PG:'));
    const hasLineToken = p.lines.some((ln) => ln.includes('{{PG:'));
    if (hasHtmlToken || hasLineToken) {
      const resolvedHtml = hasHtmlToken
        ? p.htmlContent?.replace(/\{\{PG:([^}]+)\}\}/g, (_match, targetId: string) => {
            const targetBodyPage = dossierBodyPageByPersonId.get(targetId);
            return targetBodyPage ? `p.\u00A0${targetBodyPage}` : '';
          })
        : p.htmlContent;
      const resolvedLines = hasLineToken
        ? p.lines.map((ln) =>
            ln.replace(/\{\{PG:([^}]+)\}\}/g, (_match, targetId: string) => {
              const targetBodyPage = dossierBodyPageByPersonId.get(targetId);
              return targetBodyPage ? ` (p.\u00A0${targetBodyPage})` : '';
            })
          )
        : p.lines;
      pages[pageIdx] = { ...p, htmlContent: resolvedHtml, lines: resolvedLines };
    }
  }

  // =========================================================================
  // PART III: BACK MATTER — GAZETTEER, ATLAS, ENDNOTES, INDEX, COLOPHON
  // =========================================================================

  // Archival Photographic & Documentary Plates Gallery (excludes media already displayed in frontispiece or dossiers,
  // falling back to a single documentary plate leaf only when the entire volume otherwise has zero exhibition plates)
  const candidateGalleryMedia = scopedMedia.filter(
    (m) =>
      isAllowedImageUri(m.file) &&
      m.kind !== 'portrait' &&
      m.id !== frontispieceMedia?.id &&
      !/lincoln tomb and oak ridge/i.test(m.caption)
  );
  const unplacedGalleryMedia = candidateGalleryMedia.filter((m) => !allDossierDisplayedMediaIds.has(m.id));
  const galleryMedia =
    unplacedGalleryMedia.length > 0 || globalPlateNum > 0
      ? unplacedGalleryMedia
      : candidateGalleryMedia.slice(0, 2);
  const backMatterGeom = computeInteriorGeometry({
    trimPreset,
    binding,
    paperStock,
    interiorPageCount: Math.max(24, pages.length + 60),
  });

  let platesStartFolio = '';
  if (galleryMedia.length > 0) {
    const gallerySlice = galleryMedia.slice(0, 8);
    const galleryChunks = packPhotoPlateChunks(gallerySlice, backMatterGeom, {
      firstPageIsSectionOpener: true,
      fallbackTitlePrefix: 'Archival Plate',
    });
    galleryChunks.forEach((packedChunk, chunkIdx) => {
      const chunk = packedChunk.items;
      const isFirst = chunkIdx === 0;
      const isSingle = packedChunk.layout === 'hero-1up';
      const cardsHtml = packedChunk.cards
        .map((card) => {
          const m = card.item;
          globalPlateNum += 1;
          const plateTitle = card.title || cleanPlateTitle(m.caption || `Archival Plate ${globalPlateNum}`);
          const needsNegativeCrop = /lccn|glass[- ]plate|gettysburg/i.test(
            `${m.caption} ${m.provenance ?? ''}`
          );
          const imgHtml = needsNegativeCrop
            ? `<span class="plate-crop-box"><img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" /></span>`
            : `<img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />`;
          if (isSingle) {
            return `<div class="plate-hero-grid">
              <div class="plate-mat-frame">${imgHtml}</div>
              <div class="plate-label">
                <div class="plate-num">Plate ${globalPlateNum}</div>
                <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                ${card.context ? `<p class="plate-context">${escapeHtml(card.context)}</p>` : ''}
                ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
                ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
              </div>
            </div>`;
          }
          return `<figure class="plate-card-inner">
            <div class="plate-mat-frame">${imgHtml}</div>
            <figcaption class="plate-label">
              <div class="plate-num">Plate ${globalPlateNum}</div>
              <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
              ${card.context ? `<p class="plate-context">${escapeHtml(card.context)}</p>` : ''}
              ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
              ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
            </figcaption>
          </figure>`;
        })
        .join('\n');

      const galRef = pushPage({
        kind: 'photo-plate',
        sectionTitle: 'Archival Plates',
        heading: isFirst ? 'Selected Archival Plates & Historic Sites' : 'Archival Plates (Continued)',
        subtitle: isFirst
          ? `${pluralize(gallerySlice.length, 'exhibition plate')} from the ${familyName} collection`
          : 'Exhibition plates',
        lines: chunk.map(
          (m, idx) => `Plate ${globalPlateNum - chunk.length + idx + 1}: ${typographize(m.caption)}`
        ),
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        imageDataUri: chunk[0]?.file,
        imageCaption: chunk[0]?.caption,
        htmlContent: isSingle ? cardsHtml : `<div class="plate-multi-grid">${cardsHtml}</div>`,
      });
      if (isFirst) {
        platesStartFolio = galRef.displayFolio;
      }
    });
  }

  // Historical Place Gazetteer (paginated by simulated 2- or 3-column CSS Grid row heights + tail rebalancing!)
  const formatGazetteerRefsLabel = (pl: Place): string => {
    const linkedPages = [...(placeBodyPagesMap.get(pl.id) ?? [])].toSorted((a, b) => a - b);
    if (linkedPages.length === 1) return `See p. ${linkedPages[0]}`;
    if (linkedPages.length > 1) return `See pp. ${compressPageRanges(linkedPages)}`;
    return '';
  };
  const gazetteerPages = paginateGazetteerByRowHeight(gazetteerPlaces, backMatterGeom, {
    hasThumbnail: (pl) => placeMediaByPlaceId.has(pl.id),
    getRefsLabel: formatGazetteerRefsLabel,
  });
  let gazetteerStartFolio = '';

  if (gazetteerPages.length === 0) {
    const ref = pushPage({
      kind: 'gazetteer',
      sectionTitle: 'Place Gazetteer',
      heading: 'Historical Place Gazetteer',
      subtitle: '0 documented localities',
      lines: ['No places documented in this archive scope.'],
      footnotes: [],
      suppressRunningHead: true,
      isDropFolio: true,
      htmlContent: '<p class="bio-para">No places documented in this archive scope.</p>',
    });
    gazetteerStartFolio = ref.displayFolio;
  } else {
    gazetteerPages.forEach((gazPage, chunkIdx) => {
      const chunk = gazPage.items;
      const isFirst = chunkIdx === 0;
      const cardsHtml = chunk
        .map((pl) => {
          const stopNum = migrationPlate.stopNumberByPlaceId.get(pl.id);
          const stopColor = migrationPlate.stopColorByPlaceId.get(pl.id) ?? '#1B2A4A';
          const coords = formatCoordinates(pl.lat, pl.lng);
          const thumb = placeMediaByPlaceId.get(pl.id);
          const refsLabel = formatGazetteerRefsLabel(pl);
          const typeLabel = pl.place_type.replaceAll('_', ' ').toUpperCase();
          const displayPlaceName = restoreNordicPlaceDiacritics(typographize(pl.full_name));
          const formattedPlaceNameHtml = escapeHtml(displayPlaceName).replace(
            /(?:United States|USA)$/,
            (m) => `<span class="nowrap">${m}</span>`
          );
          const cleanSummary = pl.summary
            ? restoreNordicPlaceDiacritics(typographize(pl.summary)).replace(
                /\b(Anders(?:\s+and\s+Christina)?|Carl\s+Erik)\s+Sjogren\b/g,
                '$1 Sjögren'
              )
            : '';
          return `<article class="gazetteer-card">
            <div class="gazetteer-head">
              ${stopNum ? `<span class="gazetteer-badge" style="background: ${stopColor};">${stopNum}</span>` : ''}
              <span class="gazetteer-name">${formattedPlaceNameHtml}</span>
            </div>
            <div class="gazetteer-meta">${escapeHtml(typeLabel)}<span class="middot">·</span>${escapeHtml(coords)}</div>
            ${thumb ? `<figure class="gazetteer-thumb-mat"><img class="gazetteer-thumb" src="${escapeHtml(thumb.file)}" alt="${escapeHtml(typographize(pl.full_name))}" /><figcaption class="gazetteer-thumb-cap">${escapeHtml(trimTextToClauseBoundary(cleanPlateTitle(thumb.caption || pl.name), isNarrowPortraitTrim ? 72 : 110, true))}</figcaption></figure>` : ''}
            ${cleanSummary ? `<p class="gazetteer-desc">${escapeHtml(cleanSummary)}</p>` : ''}
            ${refsLabel ? `<div class="gazetteer-refs">${escapeHtml(refsLabel)}</div>` : ''}
          </article>`;
        })
        .join('\n');

      const ref = pushPage({
        kind: 'gazetteer',
        sectionTitle: 'Place Gazetteer',
        heading: isFirst ? 'Historical Place Gazetteer' : 'Historical Place Gazetteer (Continued)',
        subtitle: isFirst
          ? `${pluralize(gazetteerPlaces.length, 'documented locality', 'documented localities')} · Numbered markers (1–${migrationPlate.stopCount}) correspond to the Migration Atlas (p. {{ATLAS_PG}})`
          : `${restoreNordicPlaceDiacritics(chunk[0]?.name ?? '')}–${restoreNordicPlaceDiacritics(chunk[chunk.length - 1]?.name ?? '')} · Localities ${gazPage.startNum}–${gazPage.endNum} of ${gazetteerPlaces.length}`,
        lines: chunk.map((pl) => {
          const stopNum = migrationPlate.stopNumberByPlaceId.get(pl.id);
          const coords = formatCoordinates(pl.lat, pl.lng);
          return `${stopNum ? `[${stopNum}] ` : ''}${typographize(pl.full_name)} (${coords})${pl.summary ? ` — ${typographize(pl.summary)}` : ''}`;
        }),
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: `<div class="gazetteer-grid">${cardsHtml}</div>`,
      });
      if (isFirst) {
        gazetteerStartFolio = ref.displayFolio;
      }
      for (const pl of chunk) {
        for (const bioPg of placeBodyPagesMap.get(pl.id) ?? []) {
          recordIndexTerm('place', pl.full_name, bioPg, false);
        }
        recordIndexTerm('place', pl.full_name, ref.bodyNum, true);
      }
    });
  }

  // Regional Migration Atlas Plate
  const mapRef = pushPage({
    kind: 'migration-map',
    sectionTitle: 'Migration Atlas',
    heading: 'Archival Migration Atlas',
    suppressRunningHead: true,
    isDropFolio: true,
    subtitle: `${migrationPlate.stopCount < migrationPlate.geolocatedPlaceCount ? `${migrationPlate.stopCount} primary migration hubs (of ${migrationPlate.geolocatedPlaceCount} geolocated localities)` : pluralize(migrationPlate.stopCount, 'mapped locality', 'mapped localities')} · ${pluralize(migrationPlate.segmentCount, 'recorded family journey', 'recorded family journeys')}`,
    lines: [
      `Documented migration corridors across ${pluralize(migrationPlate.stopCount, 'locality', 'localities')} and ${pluralize(migrationPlate.segmentCount, 'individual journey', 'individual journeys')}.`,
    ],
    footnotes: [],
    htmlContent: `<div class="book-plate-frame">${migrationPlate.svg}</div>`,
  });

  // Resolve {{ATLAS_PG}} in Gazetteer opener subtitle
  for (let i = 0; i < pages.length; i += 1) {
    const pg = pages[i];
    if (pg?.subtitle?.includes('{{ATLAS_PG}}')) {
      pages[i] = { ...pg, subtitle: pg.subtitle.replaceAll('{{ATLAS_PG}}', mapRef.displayFolio) };
    }
  }

  // Register any remaining non-placeholder sources so the full archive bibliography is complete
  for (const src of redacted.sources) {
    registerSource(src.id);
  }

  // Source Citations & Provenance Endnotes (word-wrap calibrated + clause-split mega-citations + tail rebalancing!)
  const scholarlyEndnotes = paginateScholarlyEndnotes(citedSourcesOrdered, backMatterGeom, (src) =>
    getFormattedSource(src, true)
  );
  let endnotesStartFolio = '';
  if (scholarlyEndnotes.pages.length === 0) {
    const ref = pushPage({
      kind: 'endnotes',
      sectionTitle: 'Source Endnotes',
      heading: 'Source Citations & Provenance Endnotes',
      subtitle: '0 archival source & documentary citations',
      lines: ['No archival sources recorded.'],
      footnotes: [],
      suppressRunningHead: true,
      isDropFolio: true,
      htmlContent: '<p class="bio-para">No archival sources recorded.</p>',
    });
    endnotesStartFolio = ref.displayFolio;
  } else {
    scholarlyEndnotes.pages.forEach((endnotePage) => {
      const isFirst = endnotePage.isFirstPage;
      const ref = pushPage({
        kind: 'endnotes',
        sectionTitle: 'Source Endnotes',
        heading: endnotePage.heading,
        subtitle: endnotePage.subtitle,
        lines: endnotePage.lines,
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: endnotePage.htmlContent,
      });
      if (isFirst) {
        endnotesStartFolio = ref.displayFolio;
      }
    });
  }

  // Back-of-Book Index (Dutch proclitic & street-address scholarly collation + Uniform K-Page Balanced Partitioning!)
  const rawIndexSnapshot: BookIndexEntry[] = [...indexPageMap.values()].map((entry) => ({
    term: entry.term,
    category: entry.category,
    pages: [...entry.pages].toSorted((a, b) => a - b),
    principalPages: [...entry.principalPages].toSorted((a, b) => a - b),
  }));
  const balancedIndex = paginateIndexSectionsBalanced(rawIndexSnapshot, backMatterGeom);
  const indexEntries: BookIndexEntry[] = [...balancedIndex.personEntries, ...balancedIndex.placeEntries].map(
    ({ letter: _letter, sortKey: _sortKey, ...rest }) => rest
  );

  let indexStartFolio = '';
  if (balancedIndex.pages.length === 0) {
    const ref = pushPage({
      kind: 'index',
      sectionTitle: 'Index',
      heading: 'Surname & Place Index',
      subtitle: '0 indexed entries',
      lines: ['No indexed entries.'],
      footnotes: [],
      suppressRunningHead: true,
      isDropFolio: true,
      htmlContent: '<p class="bio-para">No indexed entries.</p>',
    });
    indexStartFolio = ref.displayFolio;
  } else {
    balancedIndex.pages.forEach((idxPage) => {
      const isFirst = idxPage.isFirstIndexPage;
      const ref = pushPage({
        kind: 'index',
        sectionTitle: 'Index',
        heading: idxPage.heading,
        subtitle: idxPage.subtitle,
        lines: idxPage.lines,
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: idxPage.htmlContent,
      });
      if (isFirst) {
        indexStartFolio = ref.displayFolio;
      }
    });
  }

  // Colophon (human-readable archival prose — zero raw ISO timestamps or developer slugs!)
  const trimLabel = BOOK_TRIM_PRESETS[trimPreset].label;
  const bindingProse = formatBindingProse(binding);
  const paperProse = formatPaperStockProse(paperStock);
  const colophonRef = pushPage({
    kind: 'colophon',
    sectionTitle: 'Colophon',
    heading: 'Colophon',
    lines: [
      `This archival volume of ${title} was compiled for the ${familyName} archive on ${humanCompiledDate}.`,
      `Format: ${trimLabel}, bound in ${bindingProse.toLowerCase()} on ${paperProse.toLowerCase()}.`,
      `Typeset in classic archival book serif and tabular archival monospace by Kinloom Archival Press (Release ${KINLOOM_SERVER_VERSION}).`,
      redacted.colophonNotice,
    ],
    footnotes: [],
    suppressRunningHead: true,
    suppressFolio: true,
    htmlContent: `<div class="colophon-wrap">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">${renderKinloomMarkPaths('#1B2A4A', '#B08D57')}</svg>
      <div class="colophon-heading">Colophon</div>
      <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
      <p class="colophon-prose">This archival monograph of <em>${escapeHtml(title)}</em> was compiled on ${escapeHtml(formatArchivalDate(generatedAt) || humanCompiledDate)}. Produced in ${escapeHtml(trimLabel)} format, bound as a ${escapeHtml(bindingProse.toLowerCase())} on ${escapeHtml(paperProse.toLowerCase())}.</p>
      <p class="colophon-prose">Typeset in Caladea and DejaVu Sans Mono by Kinloom Archival Press.</p>
      <p class="colophon-spec-note">${edition === 'public' ? 'Public Archival Edition. Living relatives and private contemporary media have been withheld in accordance with archival privacy standards.' : escapeHtml(typographize(redacted.colophonNotice))}</p>
    </div>`,
  });

  // Populate Adaptive Editorial Table of Contents now that every Roman & Arabic folio is finalized!
  const frontTocItems = [
    { label: 'Archival Preface & Methodology', folio: prefaceRef.displayFolio },
    { label: 'Family Overview & Synoptic Timeline', folio: overviewRef.displayFolio },
    ...(pedigreeRef ? [{ label: 'Ancestor Pedigree Charts', folio: pedigreeRef.displayFolio }] : []),
  ];
  const chapterTocItems = chapterSummaries.map((ch, idx) => ({
    num: toRomanUpper(idx + 1),
    label: ch.title,
    subtitle: chapters[idx]?.subtitle ?? '',
    meta: pluralize(ch.personCount, 'dossier'),
    folio: ch.displayStartFolio ?? String(ch.startPage),
  }));
  const backTocItems = [
    ...(platesStartFolio
      ? [{ label: 'Selected Archival Plates & Historic Sites', folio: platesStartFolio }]
      : []),
    { label: 'Historical Place Gazetteer', folio: gazetteerStartFolio },
    { label: 'Archival Migration Atlas', folio: mapRef.displayFolio },
    { label: 'Source Citations & Provenance Endnotes', folio: endnotesStartFolio },
    { label: 'Surname & Place Index', folio: indexStartFolio },
    { label: 'Colophon', folio: colophonRef.displayFolio },
  ];

  const totalTocRows = frontTocItems.length + chapterTocItems.length + backTocItems.length;
  const useSingleColToc = isNarrowPortraitTrim || (isTallPortraitTrim && totalTocRows <= 20);
  const useSpaciousToc = isTallPortraitTrim && totalTocRows <= 16;
  const isSpaciousLandscapeTrim = !isNarrowPortraitTrim && !isCompactLandscapeTrim && !isTallPortraitTrim;
  const showTocChapterSubtitles =
    (isTallPortraitTrim && chapterTocItems.length <= 7) ||
    (isSpaciousLandscapeTrim && chapterTocItems.length <= 5);

  const renderTocRow = (
    label: string,
    folio: string,
    num?: string,
    meta?: string,
    chapterSub?: string
  ): string => {
    const rowHtml = `<div class="toc-row">
      ${num ? `<span class="toc-chapter-num">${escapeHtml(num)}</span>` : ''}
      <span class="toc-label">${escapeHtml(label)}${meta ? `<span class="toc-meta">(${escapeHtml(meta)})</span>` : ''}</span>
      <span class="toc-dots"></span>
      <span class="toc-folio">${escapeHtml(folio)}</span>
    </div>`;
    if (chapterSub?.trim()) {
      return `<div class="toc-row-block">
        ${rowHtml}
        <div class="toc-chapter-sub">${escapeHtml(chapterSub.trim())}</div>
      </div>`;
    }
    return rowHtml;
  };

  const tocGridClasses = [
    'toc-grid',
    ...(useSingleColToc ? ['toc-single-col'] : []),
    ...(useSpaciousToc ? ['toc-spacious'] : []),
  ].join(' ');

  const tocHtml = `<div class="${tocGridClasses}">
    <div>
      <div class="toc-group">
        <div class="toc-group-label">Front Matter</div>
        ${frontTocItems.map((it) => renderTocRow(it.label, it.folio)).join('')}
      </div>
      <div class="toc-group">
        <div class="toc-group-label">Lineage Chapters</div>
        ${chapterTocItems
          .map((it) =>
            renderTocRow(
              it.label,
              it.folio,
              it.num,
              it.meta,
              showTocChapterSubtitles ? it.subtitle : undefined
            )
          )
          .join('')}
      </div>
    </div>
    <div>
      <div class="toc-group">
        <div class="toc-group-label">Reference &amp; Back Matter</div>
        ${backTocItems.map((it) => renderTocRow(it.label, it.folio)).join('')}
      </div>
    </div>
  </div>`;

  const tocPlainLines: string[] = [
    ...frontTocItems.map((it) => `${it.label}  ${it.folio}`),
    ...chapterTocItems.map((it) => `Chapter ${it.num}: ${it.label}  ${it.folio}`),
    ...backTocItems.map((it) => `${it.label}  ${it.folio}`),
  ];

  // Resolve any {{PERSON_PG:<id>}} cross-reference tokens (e.g. Frontispiece dossier link)
  for (let i = 0; i < pages.length; i += 1) {
    const pg = pages[i];
    if (!pg) continue;
    const hasHtmlPersonToken = Boolean(pg.htmlContent?.includes('{{PERSON_PG:'));
    const hasLinePersonToken = pg.lines.some((ln) => ln.includes('{{PERSON_PG:'));
    if (hasHtmlPersonToken || hasLinePersonToken) {
      const resolvedHtml = hasHtmlPersonToken
        ? pg.htmlContent
            ?.replace(/\{\{PERSON_PG:([^}]+)\}\}/g, (_m, pid: string) => {
              const folio = dossierBodyPageByPersonId.get(pid);
              return folio ? String(folio) : '';
            })
            .replace(/<span class="middot">·<\/span>see p\. \./g, '.')
        : pg.htmlContent;
      const resolvedLines = hasLinePersonToken
        ? pg.lines.map((ln) =>
            ln
              .replace(/\{\{PERSON_PG:([^}]+)\}\}/g, (_m, pid: string) => {
                const folio = dossierBodyPageByPersonId.get(pid);
                return folio ? String(folio) : '';
              })
              .replace(/\s*·\s*see p\.\s*\.?$/, '')
          )
        : pg.lines;
      pages[i] = { ...pg, htmlContent: resolvedHtml, lines: resolvedLines };
    }
  }

  const existingTocPage = pages[tocPageIndex];
  if (existingTocPage) {
    pages[tocPageIndex] = {
      ...existingTocPage,
      lines: tocPlainLines,
      htmlContent: tocHtml,
    };
  }

  // Enforce hardcover minimum 24 pages & even page count (Lulu/IngramSpark POD gate)
  const rawContentPages = pages.length;
  const pageCountNorm = normalizeBookPageCount(rawContentPages, {
    allowExceedMaxPages: opts.allowExceedMaxPages,
  });
  for (let i = 0; i < pageCountNorm.ledgerPages; i += 1) {
    pushPage({
      kind: 'notes-ledger',
      sectionTitle: 'Family Notes Ledger',
      heading: 'Family Notes & Provenance Ledger',
      subtitle: 'Ruled archival leaf for handwritten annotations and family provenance',
      lines: [],
      footnotes: [],
      htmlContent: `<div class="ledger-lines">${Array.from({ length: 14 }, () => '<div class="ledger-rule"></div>').join('')}</div>`,
    });
  }
  if (pageCountNorm.versoPad) {
    pushPage({
      kind: 'blank-verso',
      sectionTitle: '',
      heading: '',
      lines: [],
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
    });
  }

  const spec: BookPhysicalSpec = {
    trimPreset,
    binding,
    paperStock,
    interiorPageCount: pageCountNorm.finalPages,
  };
  const interiorGeometry = computeInteriorGeometry(spec);
  const coverDimensions = computeCoverDimensionsOffline(spec, resolveLuluPodPackageId(spec));

  const renderPageHtml = (page: BookCompiledPage): string => {
    const isRecto = page.pageNumber % 2 === 1;
    const sideClass = isRecto ? 'is-recto' : 'is-verso';
    const noHeadClass = page.suppressRunningHead ? 'no-running-head' : '';
    const noFolioClass = page.suppressFolio ? 'no-folio' : '';
    const runningHeadText = isRecto ? page.sectionTitle : title;
    const displayFolio = page.displayFolio ?? String(page.pageNumber);

    const isFullCustomDisplay =
      page.kind === 'half-title' ||
      page.kind === 'frontispiece' ||
      page.kind === 'title' ||
      page.kind === 'copyright' ||
      page.kind === 'dedication' ||
      page.kind === 'chapter-opener' ||
      page.kind === 'biography' ||
      page.kind === 'colophon' ||
      page.kind === 'blank-verso';

    const headerMarkup =
      !isFullCustomDisplay && page.heading
        ? `<h2 class="book-page-heading">${escapeHtml(page.heading).replace(/\s*\(Continued\)$/i, ' <span class="heading-continued">(continued)</span>')}</h2>
           ${page.subtitle ? `<p class="book-page-subtitle">${escapeHtml(page.subtitle).replaceAll(' · ', '<span class="middot">·</span>')}</p>` : ''}
           <div class="book-heading-rule"></div>`
        : '';

    const contentMarkup =
      page.htmlContent ??
      page.lines
        .map((line) =>
          line === '' ? '<div class="book-spacer"></div>' : `<p class="bio-para">${escapeHtml(line)}</p>`
        )
        .join('\n');

    return `<section class="book-page book-page-${page.kind} ${sideClass} ${noHeadClass} ${noFolioClass}" data-page-number="${page.pageNumber}" data-display-folio="${escapeHtml(displayFolio)}">
      <header class="book-running-head"><span>${escapeHtml(runningHeadText)}</span></header>
      ${headerMarkup}
      <div class="book-page-content">${contentMarkup}</div>
      <div class="book-folio ${page.isDropFolio ? 'is-drop-folio' : ''}">${escapeHtml(displayFolio)}</div>
    </section>`;
  };

  const interiorHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} — Archival Interior</title>
  <style>${buildBookInteriorCss(interiorGeometry, proofMarks)}</style>
</head>
<body data-edition="${edition}" data-trim="${trimPreset}" data-pages="${pageCountNorm.finalPages}">
  ${pages.map(renderPageHtml).join('\n')}
</body>
</html>`;

  const coverHtml = renderBookCoverHtml({
    title,
    subtitle,
    familyName,
    colophonNotice: redacted.colophonNotice,
    coverDimensions,
    accentColor: brand.accent,
    proofMarks,
    editionYear,
    editorialSummary: `This hardcover archival monograph preserves ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} lineage (${lifeSpanForSubtitle.earliestYear !== '—' ? lifeSpanForSubtitle.earliestYear : earliestYear}–${latestYear}), uniting structured biographical dossiers, exhibition photographic plates, an archival migration atlas, and archival documentary provenance endnotes.`,
    stats: {
      generations: totalGenerations,
      people: scopedPeople.length,
      plates: scopedMedia.length,
      sources: citedSourcesOrdered.length,
    },
  });

  const report: BookBuildReport = {
    title,
    subtitle,
    familyName,
    edition,
    colophonNotice: redacted.colophonNotice,
    generatedAt,
    scope: {
      branchId: opts.branchId?.trim() || null,
      rootPersonId: opts.rootPersonId?.trim() || null,
    },
    counts: {
      includedPeople: scopedPeople.length,
      excludedLivingPeople: redacted.excludedLivingPeopleCount,
      includedEvents: scopedEvents.length,
      includedPlaces: gazetteerPlaces.length,
      includedSources: citedSourcesOrdered.length,
      includedMedia: scopedMedia.length,
      excludedLivingMedia: redacted.excludedLivingMediaCount,
      includedNarratives: scopedNarratives.length,
      rawContentPages,
      paddingPages: pageCountNorm.paddingPages,
      finalPageCount: pageCountNorm.finalPages,
    },
    spec,
    interiorGeometry,
    coverDimensions,
    chapters: chapterSummaries,
    imageAudits,
    warnings,
    privacy: {
      edition,
      livingPeopleExcluded: redacted.excludedLivingPeopleCount,
      livingMediaExcluded: redacted.excludedLivingMediaCount,
      reviewFlagsDetected: redacted.reviewFlags.length,
      reviewFlagsAcknowledged: redacted.reviewFlagsAcknowledged,
    },
  };

  return {
    report,
    pages,
    indexEntries,
    interiorHtml,
    coverHtml,
  };
}

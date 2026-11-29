import {
  type ArchiveBundle,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type MediaItem,
  type Person,
  type Place,
  renderKinloomMarkPaths,
  resolveBrandSpec,
  type SourceRecord,
} from '@kinloom/core';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import {
  buildPersonIndexName,
  cleanPersonDisplayName,
  cleanPlateTitle,
  compressPageRanges,
  escapeHtml,
  formatArchivalDate,
  formatBindingProse,
  formatConfidenceBadge,
  formatCoordinates,
  formatEvidenceExplainedSource,
  formatLongProseDate,
  formatPaperStockProse,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  isRenderableImageUri,
  pluralize,
  renderMarkdownParagraphsHtml,
  stripMarkdownToPlain,
  toRomanLower,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import {
  renderBookMigrationAtlasSvg,
  renderBookPedigreeSpreadSvgs,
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

export { renderBookCoverHtml } from './bookStyles.js';

const DEFAULT_TRIM_PRESET: BookTrimPresetId = 'us-letter-landscape';
const DEFAULT_BINDING: BookBindingStyle = 'hardcover-casewrap-glossy';
const DEFAULT_PAPER_STOCK: BookPaperStock = '80lb-coated-white-color';
const DEFAULT_PHOTO_BOX_WIDTH_IN = 4.5;
const DEFAULT_PHOTO_BOX_HEIGHT_IN = 3.25;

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
      if (sectionBranch && p.branch?.toLowerCase() === sectionBranch) {
        return true;
      }
      return sectionGroups.has(p.lineage_group.toLowerCase());
    });
    if (members.length > 0) {
      for (const member of members) {
        assigned.add(member.id);
      }
      chapters.push({
        id: section.id,
        title: typographize(section.title),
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
      subtitle: 'Biographical dossiers, kinship ties, and primary records',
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

function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (items.length === 0) {
    return [];
  }
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    result.push(items.slice(i, i + chunkSize));
  }
  return result;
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

  const redacted = runBookPrivacyGate({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    edition,
    includeLiving: opts.includeLiving,
    allowLivingPortraits: opts.allowLivingPortraits,
    acknowledgeReviewFlags: opts.acknowledgeReviewFlags,
    referenceYear: opts.referenceYear ?? 2026,
    dedication: opts.dedication,
  });

  const brand = resolveBrandSpec(params.siteConfig);
  const rawFamilyName = typographize(params.siteConfig.site.familyName || 'Family Archive');
  const titleFamilyMatch = opts.title?.trim() ? /^The\s+(.+?)\s+Family\b/i.exec(opts.title.trim()) : null;
  const familyName = titleFamilyMatch ? typographize(`${titleFamilyMatch[1]} Family`) : rawFamilyName;
  const title = typographize(
    opts.title?.trim() || params.siteConfig.site.title || `${familyName} Family Archive`
  );
  const subtitle = typographize(
    opts.subtitle?.trim() ||
      params.siteConfig.site.description ||
      `An Archival Monograph of the ${familyName} Lineage`
  );

  const scopedPeople = selectScopedPeople(redacted, params.siteConfig, opts.branchId, opts.rootPersonId);
  const scopedPersonIds = new Set(scopedPeople.map((p) => p.id));
  const placeById = new Map<string, Place>(redacted.places.map((p) => [p.id, p]));
  const sourceById = new Map<string, SourceRecord>(redacted.sources.map((s) => [s.id, s]));

  const scopedEvents = redacted.events
    .filter(
      (ev) => ev.participants.length === 0 || ev.participants.some((p) => scopedPersonIds.has(p.person_id))
    )
    .toSorted((a, b) => (a.edtf_date ?? '9999').localeCompare(b.edtf_date ?? '9999'));

  const scopedMedia = redacted.media.filter((m) => !m.person_id || scopedPersonIds.has(m.person_id));
  const scopedNarratives = redacted.narratives.filter(
    (n) =>
      (!n.subject_person_id || scopedPersonIds.has(n.subject_person_id)) &&
      (n.person_ids.length === 0 || n.person_ids.some((id) => scopedPersonIds.has(id)))
  );

  // Build image DPI audits & warnings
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

  // Citations registry (filters out draft demo placeholders from formal endnotes)
  const citedSourceNumbers = new Map<string, number>();
  const citedSourcesOrdered: SourceRecord[] = [];
  const registerSource = (sourceId: string): number | null => {
    const src = sourceById.get(sourceId);
    if (!src || isDraftPlaceholderSource(src)) {
      return null;
    }
    const existing = citedSourceNumbers.get(sourceId);
    if (existing !== undefined) {
      return existing;
    }
    const next = citedSourcesOrdered.length + 1;
    citedSourceNumbers.set(sourceId, next);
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
  const chapters = groupPeopleIntoChapters(scopedPeople, params.siteConfig);

  // Precompute visual plates
  const timelineSvg = renderBookTimelineSvg(scopedPeople);
  const pedigreeSpread = renderBookPedigreeSpreadSvgs(redacted, scopedPeople);
  const migrationPlate = renderBookMigrationAtlasSvg(redacted, scopedPeople, params.siteConfig);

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

  const ensureNextIsVerso = (): void => {
    // Next page index is pages.length + 1. Verso is even (2, 4, 6...).
    // If pages.length is even, next page would be odd (recto), so insert a blind blank leaf if needed.
    if (pages.length % 2 === 0) {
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

  // p. ii (Verso): Frontispiece (if a real archival plate exists) or Blank Verso
  const frontispieceMedia = scopedMedia.find(
    (m) =>
      isRenderableImageUri(m.file) &&
      (m.kind === 'family_photo' || m.kind === 'milestone' || m.kind === 'portrait')
  );
  if (frontispieceMedia) {
    const fpMeta = formatUniquePlateMeta(
      frontispieceMedia.caption,
      frontispieceMedia.date_edtf,
      frontispieceMedia.provenance
    );
    const fpCaption = [typographize(frontispieceMedia.caption), fpMeta].filter(Boolean).join(' · ');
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
        <div class="frontispiece-mat">
          <img src="${escapeHtml(frontispieceMedia.file)}" alt="${escapeHtml(typographize(frontispieceMedia.caption))}" />
        </div>
        <div class="frontispiece-caption">${escapeHtml(fpCaption)}</div>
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
          <div class="display-title-imprint-meta">${escapeHtml(edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition')} · ${escapeHtml(editionYear)}</div>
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
      <strong>Compiled:</strong> ${escapeHtml(humanCompiledDate)}</p>
      <p>${escapeHtml(typographize(redacted.colophonNotice))}</p>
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
    subtitle: 'Chapters, visual plates, and archival reference matter',
    lines: [],
    footnotes: [],
    suppressRunningHead: true,
    isDropFolio: true,
  });
  ensureNextIsRecto();

  // Compute reconciled Gazetteer & Citation counts up front so Preface matches 100%
  const gazetteerPlaces = redacted.places
    .filter((p) => p.place_type !== 'country')
    .toSorted((a, b) => a.full_name.localeCompare(b.full_name));
  const validSourceCount = redacted.sources.filter((s) => !isDraftPlaceholderSource(s)).length;

  // Archival Preface & Methodology (Recto)
  const prefaceRef = pushPage({
    kind: 'preface',
    sectionTitle: 'Archival Preface',
    heading: 'Archival Preface & Methodology',
    subtitle: 'Genealogical Proof Standard, privacy safeguards, and editorial conventions',
    lines: [
      `This monograph preserves ${pluralize(scopedPeople.length, 'documented ancestor')} across ${pluralize(pedigreeSpread.generationCount, 'generation')} of the ${familyName} archive, supported by ${pluralize(scopedEvents.length, 'chronological event')}, ${pluralize(gazetteerPlaces.length, 'historic locality', 'historic localities')}, ${pluralize(scopedMedia.length, 'archival plate')}, and ${pluralize(validSourceCount, 'primary source')}.`,
      redacted.colophonNotice,
      'Editorial Conventions: Dates follow day-month-year archival notation (e.g., 24 August 1622); approximate dates are prefixed with c. Historical place jurisdictions reflect contemporary usage where documented.',
      'Confidence Tiers: Confirmed — directly corroborated by primary records; Inferred — reasoned from multiple consistent indirect sources; Possible — provisional research lead retained for verification.',
    ],
    footnotes: [],
    suppressRunningHead: true,
    isDropFolio: true,
    htmlContent: `<div class="preface-grid">
      <div class="preface-prose">
        <p class="bio-para-opening">This archival monograph preserves ${escapeHtml(pluralize(scopedPeople.length, 'documented individual'))} across ${escapeHtml(pluralize(pedigreeSpread.generationCount, 'generation'))} of the ${escapeHtml(familyName)} lineage. Every biographical dossier, visual plate, and cartographic stop has been compiled directly from structured primary-source citations and historical place records.</p>
        <p>${escapeHtml(typographize(redacted.colophonNotice))}</p>
        <p><strong>Editorial &amp; Dating Conventions.</strong> Dates are standardized in genealogical day–month–year order (for example, 24 August 1622), with approximate dates denoted by <em>c.</em> and pre-1752 colonial entries reflecting historical parish and town records. Biographical dossiers present vital records, structured parent–spouse–child kinship blocks, continuous narrative prose, and chronological life timelines linked to numbered back-of-book endnotes.</p>
        <p><strong>Genealogical Proof Standard.</strong> In keeping with the Board for Certification of Genealogists (BCG) Genealogical Proof Standard, each documented life event carries an explicit evidentiary tier distinguishing primary confirmation from indirect inference or working hypotheses.</p>
      </div>
      <aside class="preface-aside">
        <div class="rail-section-label">Archive Inventory</div>
        <table class="metrics-ledger">
          <tr><td>Documented Generations</td><td>${pedigreeSpread.generationCount}</td></tr>
          <tr><td>Included Ancestors</td><td>${scopedPeople.length}</td></tr>
          <tr><td>Excluded Living Individuals</td><td>${redacted.excludedLivingPeopleCount}</td></tr>
          <tr><td>Chronological Life Events</td><td>${scopedEvents.length}</td></tr>
          <tr><td>Documented Historic Localities</td><td>${gazetteerPlaces.length}</td></tr>
          <tr><td>Primary Archival Sources</td><td>${validSourceCount}</td></tr>
          <tr><td>Archival Plates &amp; Portraits</td><td>${scopedMedia.length}</td></tr>
        </table>
        <div class="rail-section-label">Evidentiary Confidence Tiers</div>
        <ul class="confidence-list">
          <li><span class="conf-badge conf-confirmed">Confirmed</span><span>Directly corroborated by contemporary vital, census, probate, or parish records.</span></li>
          <li><span class="conf-badge conf-inferred">Inferred</span><span>Reasoned conclusion supported by converging indirect records and kinship context.</span></li>
          <li><span class="conf-badge conf-possible">Possible</span><span>Provisional lead retained transparently for future archival verification.</span></li>
        </ul>
      </aside>
    </div>`,
  });

  // Family Overview & Synoptic Timeline (Full 1622–1985 span!)
  const datedEvents = scopedEvents.filter((e) => Boolean(e.edtf_date));
  const earliestYear = datedEvents[0]?.edtf_date?.slice(0, 4) ?? '—';
  const latestYear = datedEvents[datedEvents.length - 1]?.edtf_date?.slice(0, 4) ?? '—';

  // Sample 9 representative milestones evenly across the ENTIRE documented timeline (not just first 12!)
  const milestoneSample: typeof datedEvents = [];
  if (datedEvents.length <= 9) {
    milestoneSample.push(...datedEvents);
  } else {
    for (let i = 0; i < 9; i += 1) {
      const idx = Math.round((i * (datedEvents.length - 1)) / 8);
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
            const evTitle = typographize(ev.title);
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
              const evTitle = typographize(ev.title);
              const cleanPlace = place ? typographize(place.replace(/\s*\([^)]*\)/g, '').trim()) : '';
              const showPlace = cleanPlace && !evTitle.toLowerCase().includes(cleanPlace.toLowerCase());
              return `<div class="milestone-item">
                <span class="milestone-year">${escapeHtml(ev.edtf_date?.slice(0, 4) ?? '')}</span>
                <span>${escapeHtml(evTitle)}</span>${showPlace ? ` <span class="milestone-place">(${escapeHtml(cleanPlace)})</span>` : ''}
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
    subtitle: `${earliestYear}–${latestYear} · ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(pedigreeSpread.generationCount, 'generation')}`,
    lines: overviewLines,
    footnotes: [],
    htmlContent: overviewHtml,
  });

  // Generational Pedigree Spread: MUST start on an even VERSO so Left Verso + Right Recto face each other!
  ensureNextIsVerso();
  const pedigreeRef = pushPage({
    kind: 'pedigree',
    sectionTitle: 'Generational Pedigree',
    suppressRunningHead: true,
    heading: 'Generational Pedigree — Early & Colonial Lineages',
    subtitle: `${pluralize(scopedPeople.length, 'relative')} · ${pluralize(redacted.kinship.length, 'documented kinship link')} (Left Verso)`,
    lines: [
      `Generational Pedigree — Left Spread (Early & Colonial Lineages).`,
      `${pluralize(scopedPeople.length, 'documented relative')} across ${pluralize(pedigreeSpread.generationCount, 'generation')}.`,
    ],
    footnotes: [],
    htmlContent: `<div class="book-plate-frame">${pedigreeSpread.leftSvg}</div>`,
  });

  pushPage({
    kind: 'pedigree',
    sectionTitle: 'Generational Pedigree',
    suppressRunningHead: true,
    heading: 'Generational Pedigree — Frontier & Modern Lineages',
    subtitle: 'Continuation across facing spread (Right Recto)',
    lines: [
      `Generational Pedigree — Right Spread (Frontier & Modern Lineages).`,
      ...scopedPeople.slice(0, 12).map((p) => {
        const life = formatDeceasedLifespan(p);
        return `${cleanPersonDisplayName(p.full_name)} (${life})`;
      }),
    ],
    footnotes: [],
    htmlContent: `<div class="book-plate-frame">${pedigreeSpread.rightSvg}</div>`,
  });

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

  let globalDossierNum = 0;
  let globalPlateNum = 0;

  // Map place photos for Gazetteer thumbnails via linked event places
  const eventById = new Map(scopedEvents.map((ev) => [ev.id, ev]));
  const placeMediaByPlaceId = new Map<string, MediaItem>();
  for (const m of scopedMedia) {
    const linkedPlaceId = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    if (
      linkedPlaceId &&
      m.kind === 'milestone' &&
      isRenderableImageUri(m.file) &&
      !/portrait|tomb|burial/i.test(m.caption) &&
      !placeMediaByPlaceId.has(linkedPlaceId)
    ) {
      placeMediaByPlaceId.set(linkedPlaceId, m);
    }
  }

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
          <div class="chapter-roster-grid">
            ${chapter.people
              .map((p) => {
                const life = formatDeceasedLifespan(p).replace('Dates unknown', 'n.d.');
                return `<div class="roster-row">
                  <span class="roster-name">${escapeHtml(cleanPersonDisplayName(p.full_name))}</span>
                  <span class="roster-dates">${escapeHtml(life)}</span>
                </div>`;
              })
              .join('')}
          </div>
        </div>
      </div>`,
    });

    let chapterMediaCount = 0;

    for (const person of chapter.people) {
      globalDossierNum += 1;
      const cleanName = cleanPersonDisplayName(person.full_name);
      const lifespan = formatDeceasedLifespan(person);
      const gen = kinship.genNum.get(person.id) ?? 1;
      const personEvents = scopedEvents.filter((ev) =>
        ev.participants.some((pt) => pt.person_id === person.id)
      );
      const personNarratives = scopedNarratives.filter(
        (n) => n.subject_person_id === person.id || n.person_ids.includes(person.id)
      );
      const personMedia = scopedMedia.filter((m) => m.person_id === person.id);
      chapterMediaCount += personMedia.length;

      // Primary portrait cameo (portrait first, else renderable photo)
      const cameoMedia =
        personMedia.find((m) => m.kind === 'portrait' && isRenderableImageUri(m.file)) ??
        (person.portrait_url && isRenderableImageUri(person.portrait_url)
          ? ({
              id: `portrait-${person.id}`,
              file: person.portrait_url,
              caption: `${cleanName}`,
              kind: 'portrait',
            } as MediaItem)
          : undefined);

      // Vital records extraction
      const isPrimarySubject = (e: (typeof personEvents)[number]): boolean =>
        e.participants.some(
          (pt) => pt.person_id === person.id && (pt.role === 'subject' || pt.role === 'primary')
        ) || e.title.toLowerCase().includes(cleanName.toLowerCase());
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

      // Collect narrative paragraphs & citations
      const narrativeHtmlBlocks: string[] = [];
      const plainNarrativeLines: string[] = [];
      let usedDropCap = false;

      const bioText =
        typeof (person as { readonly bio_summary?: unknown }).bio_summary === 'string'
          ? ((person as { readonly bio_summary?: string }).bio_summary ?? '').trim()
          : '';
      if (bioText) {
        const blocks = renderMarkdownParagraphsHtml(bioText, { dropCapFirst: true });
        narrativeHtmlBlocks.push(...blocks);
        usedDropCap = blocks.length > 0;
        plainNarrativeLines.push(stripMarkdownToPlain(bioText));
      }

      for (const nar of personNarratives.slice(0, 1)) {
        const citeNums = nar.source_ids
          .map((sid) => registerSource(sid))
          .filter((n): n is number => n !== null);
        const citeSup = citeNums.length > 0 ? citeNums.toSorted((a, b) => a - b).join(',') : undefined;
        // Include up to 2 concise paragraphs of the linked narrative in the dossier so it fits crisply
        const narBlocks = renderMarkdownParagraphsHtml(nar.body_md, {
          dropCapFirst: !usedDropCap,
          citeSuperscript: citeSup,
        }).slice(0, 3);
        if (narBlocks.length > 0) {
          narrativeHtmlBlocks.push(
            `<h4 class="bio-subhead">${escapeHtml(typographize(nar.title))}</h4>`,
            ...narBlocks
          );
          usedDropCap = true;
          const plainNar = stripMarkdownToPlain(nar.body_md);
          const firstPara = plainNar.split(/\n{2,}/)[0] ?? plainNar;
          plainNarrativeLines.push(typographize(nar.title), firstPara);
        }
      }

      // Chronological Life Events (capped cleanly at 8 per page so zero overflow!)
      const visibleEvents = personEvents.slice(0, 12);
      const pageFootnotes: string[] = [];
      const seenPageFn = new Set<number>();
      const eventRowsHtml = visibleEvents.map((ev) => {
        const dateStr = formatArchivalDate(ev.edtf_date) || 'Undated';
        const placeObj = ev.place_id ? placeById.get(ev.place_id) : undefined;
        const placeName = placeObj?.name ?? '';
        const evTitle = typographize(ev.title);
        const cleanPlName = placeName ? typographize(placeName.replace(/\s*\([^)]*\)/g, '').trim()) : '';
        const showPlace = cleanPlName && !evTitle.toLowerCase().includes(cleanPlName.toLowerCase());
        const citeNums = ev.sources
          .map((s) => registerSource(s.source_id))
          .filter((n): n is number => n !== null);
        for (const num of citeNums) {
          if (!seenPageFn.has(num)) {
            seenPageFn.add(num);
            const src = citedSourcesOrdered[num - 1];
            if (src) {
              pageFootnotes.push(`${num}. ${formatEvidenceExplainedSource(src).text}`);
            }
          }
        }
        const badge = formatConfidenceBadge(ev.sources[0]?.confidence);
        return `<div class="event-row">
          <span class="event-date">${escapeHtml(dateStr)}</span>
          <span class="event-desc">${escapeHtml(evTitle)}${showPlace ? ` — <span class="event-place">${escapeHtml(cleanPlName)}</span>` : ''}${citeNums.length > 0 ? `<sup class="cite-ref">${citeNums.toSorted((a, b) => a - b).join(',')}</sup>` : ''}</span>
          <span class="conf-badge conf-${badge.tier}">${badge.label}</span>
        </div>`;
      });

      const plainEventLines = visibleEvents.map((ev) => {
        const dateStr = formatArchivalDate(ev.edtf_date) || 'Undated';
        const placeName = ev.place_id ? placeById.get(ev.place_id)?.name : '';
        const evTitle = typographize(ev.title);
        const suffix =
          placeName && !evTitle.toLowerCase().includes(placeName.toLowerCase())
            ? ` — ${typographize(placeName)}`
            : '';
        return `• ${dateStr}: ${evTitle}${suffix}`;
      });

      // Structured Kinship Block (with placeholder tokens `{{PG:personId}}` resolved after all chapters!)
      const parents = kinship.parentsOf.get(person.id) ?? [];
      const spouses = kinship.spousesOf.get(person.id) ?? [];
      const children = (kinship.childrenOf.get(person.id) ?? []).toSorted((a, b) =>
        (a.birth_edtf ?? '9999').localeCompare(b.birth_edtf ?? '9999')
      );

      const renderKinshipEntry = (rel: Person, prefix = ''): string => {
        const rName = cleanPersonDisplayName(rel.full_name);
        const rLife = formatDeceasedLifespan(rel).replace('Dates unknown', '');
        return `<p class="kinship-item">${prefix ? `<em>${prefix}</em> ` : ''}${escapeHtml(rName)}${rLife ? ` (${escapeHtml(rLife)})` : ''}<span class="kinship-pg">{{PG:${rel.id}}}</span></p>`;
      };

      const kinshipHtml =
        parents.length > 0 || spouses.length > 0 || children.length > 0
          ? `<div>
              <div class="rail-section-label">Documented Kinship</div>
              ${
                parents.length > 0
                  ? `<div class="kinship-group"><span class="kinship-role">Parents</span>${parents.map((p) => renderKinshipEntry(p)).join('')}</div>`
                  : ''
              }
              ${
                spouses.length > 0
                  ? `<div class="kinship-group"><span class="kinship-role">${spouses.length === 1 ? 'Spouse' : 'Spouses'}</span>${spouses.map((s) => renderKinshipEntry(s)).join('')}</div>`
                  : ''
              }
              ${
                children.length > 0
                  ? `<div class="kinship-group"><span class="kinship-role">Children (${children.length})</span>${children
                      .slice(0, 6)
                      .map((c, ci) => renderKinshipEntry(c, `${toRomanLower(ci + 1)}.`))
                      .join(
                        ''
                      )}${children.length > 6 ? `<p class="kinship-item"><em>+${children.length - 6} additional children recorded</em></p>` : ''}</div>`
                  : ''
              }
            </div>`
          : '';

      const cameoMeta = cameoMedia
        ? formatUniquePlateMeta(cameoMedia.caption, cameoMedia.date_edtf, cameoMedia.provenance)
        : '';
      const portraitHtml = cameoMedia
        ? `<div class="portrait-bay">
            <img src="${escapeHtml(cameoMedia.file)}" alt="${escapeHtml(typographize(cameoMedia.caption))}" />
            <p class="portrait-caption">${escapeHtml(typographize(cameoMedia.caption))}${cameoMeta ? ` · ${escapeHtml(cameoMeta)}` : ''}</p>
          </div>`
        : '';

      const birthLine = [formatArchivalDate(person.birth_edtf), birthPlace ? typographize(birthPlace) : '']
        .filter(Boolean)
        .join(' · ');
      const deathLine = [formatArchivalDate(person.death_edtf), deathPlace ? typographize(deathPlace) : '']
        .filter(Boolean)
        .join(' · ');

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
        </aside>
        <div class="dossier-main">
          <div class="dossier-banner">
            <h2 class="dossier-name">${globalDossierNum}. ${escapeHtml(cleanName)}<sup class="dossier-gen-sup">${gen}</sup></h2>
            <span class="dossier-lifespan">${escapeHtml(lifespan)}</span>
          </div>
          ${narrativeHtmlBlocks.join('\n')}
          ${
            eventRowsHtml.length > 0
              ? `<div class="timeline-ledger-wrap">
                  <div class="rail-section-label">Chronological Life Events</div>
                  ${eventRowsHtml.join('\n')}
                </div>`
              : ''
          }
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
        if (husbSurname && person.surname && husbSurname.toLowerCase() !== person.surname.toLowerCase()) {
          const marriedTerm = `${husbSurname}, ${cleanPersonDisplayName(person.given_name)} (${person.surname})`;
          recordIndexTerm('person', marriedTerm, dossierRef.bodyNum, false);
        }
      }

      // Track place cross-references for Gazetteer
      for (const ev of personEvents) {
        if (ev.place_id) {
          const set = placeBodyPagesMap.get(ev.place_id) ?? new Set<number>();
          set.add(dossierRef.bodyNum);
          placeBodyPagesMap.set(ev.place_id, set);
        }
      }

      // Museum Exhibition Photo Plates (only for non-portrait or additional plates so we don't duplicate a lone cameo, OR all renderable plates when person has plates!)
      const exhibitionPlates = personMedia.filter(
        (m) =>
          isRenderableImageUri(m.file) && (!cameoMedia || m.id !== cameoMedia.id || personMedia.length > 1)
      );
      const plateChunks = chunkArray(exhibitionPlates, 2);
      for (const chunk of plateChunks) {
        const isSingle = chunk.length === 1;
        const plateCardsHtml = chunk
          .map((m) => {
            globalPlateNum += 1;
            const plateTitle = cleanPlateTitle(m.caption || `${cleanName} Archival Plate`);
            const metaLine = formatUniquePlateMeta(m.caption, m.date_edtf, m.provenance);
            const rightsLine = metaLine ? '' : 'Archival Family Collection';

            if (isSingle) {
              return `<div class="plate-hero-grid">
                <div class="plate-mat-frame">
                  <img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />
                </div>
                <div class="plate-label">
                  <div class="plate-num">Plate ${globalPlateNum}</div>
                  <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                  <p class="plate-context">Archival photographic and documentary record associated with ${escapeHtml(cleanName)} (${escapeHtml(lifespan)}).</p>
                  ${metaLine ? `<p class="plate-provenance">${escapeHtml(metaLine)}</p>` : ''}
                  ${rightsLine ? `<p class="plate-rights">${escapeHtml(rightsLine)}</p>` : ''}
                </div>
              </div>`;
            }
            return `<div>
              <div class="plate-mat-frame">
                <img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />
              </div>
              <div class="plate-label">
                <div class="plate-num">Plate ${globalPlateNum}</div>
                <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                ${metaLine ? `<p class="plate-provenance">${escapeHtml(metaLine)}</p>` : ''}
                ${rightsLine ? `<p class="plate-rights">${escapeHtml(rightsLine)}</p>` : ''}
              </div>
            </div>`;
          })
          .join('\n');

        const plateRef = pushPage({
          kind: 'photo-plate',
          sectionTitle: `${chapter.title} · Archival Plates`,
          heading: `Archival Plates — ${cleanName}`,
          subtitle: pluralize(chunk.length, 'exhibition archival plate'),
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

  // Resolve `{{PG:personId}}` kinship cross-reference placeholders across all biographical dossiers
  for (const [, pageIdx] of dossierPageIndicesByPersonId) {
    const p = pages[pageIdx];
    if (p?.htmlContent && p.htmlContent.includes('{{PG:')) {
      const resolvedHtml = p.htmlContent.replace(/\{\{PG:([^}]+)\}\}/g, (_match, targetId: string) => {
        const targetBodyPage = dossierBodyPageByPersonId.get(targetId);
        return targetBodyPage ? `p. ${targetBodyPage}` : '';
      });
      pages[pageIdx] = { ...p, htmlContent: resolvedHtml };
    }
  }

  // =========================================================================
  // PART III: BACK MATTER — GAZETTEER, ATLAS, ENDNOTES, INDEX, COLOPHON
  // =========================================================================

  // Archival Photographic & Documentary Plates Gallery (for milestone/family/document plates)
  const galleryMedia = scopedMedia.filter(
    (m) =>
      isRenderableImageUri(m.file) &&
      m.kind !== 'portrait' &&
      m.id !== frontispieceMedia?.id &&
      !/lincoln tomb and oak ridge/i.test(m.caption)
  );
  let platesStartFolio = '';
  if (galleryMedia.length > 0) {
    ensureNextIsRecto();
    const galleryChunks = chunkArray(galleryMedia.slice(0, 8), 2);
    galleryChunks.forEach((chunk, chunkIdx) => {
      const isFirst = chunkIdx === 0;
      const isSingle = chunk.length === 1;
      const cardsHtml = chunk
        .map((m) => {
          globalPlateNum += 1;
          const plateTitle = cleanPlateTitle(m.caption || `Archival Plate ${globalPlateNum}`);
          const metaLine = formatUniquePlateMeta(m.caption, m.date_edtf, m.provenance);
          const rightsLine = metaLine ? '' : 'Archival Family Collection';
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
                ${metaLine ? `<p class="plate-provenance">${escapeHtml(metaLine)}</p>` : ''}
                ${rightsLine ? `<p class="plate-rights">${escapeHtml(rightsLine)}</p>` : ''}
              </div>
            </div>`;
          }
          return `<figure class="plate-card-inner">
            <div class="plate-mat-frame">${imgHtml}</div>
            <figcaption class="plate-label">
              <div class="plate-num">Plate ${globalPlateNum}</div>
              <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
              ${metaLine ? `<p class="plate-provenance">${escapeHtml(metaLine)}</p>` : ''}
              ${rightsLine ? `<p class="plate-rights">${escapeHtml(rightsLine)}</p>` : ''}
            </figcaption>
          </figure>`;
        })
        .join('\n');

      const galRef = pushPage({
        kind: 'photo-plate',
        sectionTitle: 'Archival Plates',
        heading: isFirst ? 'Selected Archival Plates & Historic Sites' : 'Archival Plates (Continued)',
        subtitle: isFirst
          ? `${pluralize(Math.min(8, galleryMedia.length), 'exhibition plate')} from the ${familyName} collection`
          : `Exhibition plates`,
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

  // Historical Place Gazetteer (Recto, paginated cleanly at 9 places/page — zero truncation!)
  ensureNextIsRecto();
  const gazetteerChunks = chunkArray(gazetteerPlaces, 9);
  let gazetteerStartFolio = '';
  let gazetteerStartPhysical = pages.length + 1;

  if (gazetteerChunks.length === 0) {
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
    gazetteerStartPhysical = ref.physicalPage;
  } else {
    gazetteerChunks.forEach((chunk, chunkIdx) => {
      const isFirst = chunkIdx === 0;
      const cardsHtml = chunk
        .map((pl) => {
          const stopNum = migrationPlate.stopNumberByPlaceId.get(pl.id);
          const coords = formatCoordinates(pl.lat, pl.lng);
          const thumb = placeMediaByPlaceId.get(pl.id);
          const linkedPages = [...(placeBodyPagesMap.get(pl.id) ?? [])].toSorted((a, b) => a - b);
          const refsLabel =
            linkedPages.length === 1
              ? `See p. ${linkedPages[0]}`
              : linkedPages.length > 1
                ? `See pp. ${compressPageRanges(linkedPages)}`
                : '';
          const typeLabel = pl.place_type.replaceAll('_', ' ').toUpperCase();
          return `<article class="gazetteer-card">
            <div class="gazetteer-head">
              <span class="gazetteer-name">${stopNum ? `<span class="gazetteer-badge">${stopNum}</span>` : ''}${escapeHtml(typographize(pl.full_name))}</span>
            </div>
            <div class="gazetteer-meta">${escapeHtml(typeLabel)} · ${escapeHtml(coords)}</div>
            ${thumb ? `<figure class="gazetteer-thumb-mat"><img class="gazetteer-thumb" src="${escapeHtml(thumb.file)}" alt="${escapeHtml(typographize(pl.full_name))}" /><figcaption class="gazetteer-thumb-cap">${escapeHtml(typographize(thumb.caption || pl.name))}</figcaption></figure>` : ''}
            ${pl.summary ? `<p class="gazetteer-desc">${escapeHtml(typographize(pl.summary))}</p>` : ''}
            ${refsLabel ? `<div class="gazetteer-refs">${escapeHtml(refsLabel)}</div>` : ''}
          </article>`;
        })
        .join('\n');

      const ref = pushPage({
        kind: 'gazetteer',
        sectionTitle: 'Place Gazetteer',
        heading: isFirst ? 'Historical Place Gazetteer' : 'Historical Place Gazetteer (Continued)',
        subtitle: isFirst
          ? `${pluralize(gazetteerPlaces.length, 'documented locality', 'documented localities')} · Numbered markers correspond to the Migration Atlas`
          : `Localities ${chunkIdx * 9 + 1}–${chunkIdx * 9 + chunk.length} of ${gazetteerPlaces.length}`,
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
        gazetteerStartPhysical = ref.physicalPage;
      }
      for (const pl of chunk) {
        recordIndexTerm('place', pl.full_name, ref.bodyNum);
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
    subtitle: `${pluralize(migrationPlate.stopCount, 'mapped locality', 'mapped localities')} (of ${gazetteerPlaces.length} in Gazetteer) · ${pluralize(migrationPlate.segmentCount, 'recorded family journey', 'recorded family journeys')}`,
    lines: [
      `Documented migration corridors across ${pluralize(migrationPlate.stopCount, 'locality', 'localities')} and ${pluralize(migrationPlate.segmentCount, 'individual journey', 'individual journeys')}.`,
    ],
    footnotes: [],
    htmlContent: `<div class="book-plate-frame">${migrationPlate.svg}</div>`,
  });

  // Register any remaining non-placeholder sources so the full archive bibliography is complete
  for (const src of redacted.sources) {
    registerSource(src.id);
  }

  // Source Citations & Provenance Endnotes (Recto, paginated cleanly at 12 citations/page!)
  ensureNextIsRecto();
  const endnoteChunks = chunkArray(citedSourcesOrdered, 16);
  let endnotesStartFolio = '';
  if (endnoteChunks.length === 0) {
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
    endnoteChunks.forEach((chunk, chunkIdx) => {
      const isFirst = chunkIdx === 0;
      const startNum = chunkIdx * 16 + 1;
      const listItemsHtml = chunk
        .map((src, i) => {
          const num = startNum + i;
          const formatted = formatEvidenceExplainedSource(src, true);
          return `<li><span class="endnote-num">${num}.</span>${formatted.html}</li>`;
        })
        .join('\n');

      const ref = pushPage({
        kind: 'endnotes',
        sectionTitle: 'Source Endnotes',
        heading: isFirst
          ? 'Source Citations & Provenance Endnotes'
          : 'Source Citations & Endnotes (Continued)',
        subtitle: isFirst
          ? `${pluralize(citedSourcesOrdered.length, 'archival source & documentary citation')} formatted to Evidence Explained & CMOS standards`
          : `Citations ${startNum}–${startNum + chunk.length - 1} of ${citedSourcesOrdered.length}`,
        lines: chunk.map((src, i) => `${startNum + i}. ${formatEvidenceExplainedSource(src).text}`),
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: `<ol class="endnotes-list">${listItemsHtml}</ol>`,
      });
      if (isFirst) {
        endnotesStartFolio = ref.displayFolio;
      }
    });
  }

  // Back-of-Book Index (Recto, separated into Personal Names & Places, 3-column CSS dot leaders, zero (person)/(place) tags!)
  ensureNextIsRecto();
  const indexEntries: BookIndexEntry[] = [...indexPageMap.values()]
    .map((entry) => ({
      term: entry.term,
      category: entry.category,
      pages: [...entry.pages].toSorted((a, b) => a - b),
      principalPages: [...entry.principalPages].toSorted((a, b) => a - b),
    }))
    .toSorted((a, b) => a.category.localeCompare(b.category) || a.term.localeCompare(b.term));

  const personIndexEntries = indexEntries.filter((e) => e.category === 'person');
  const placeIndexEntries = indexEntries.filter((e) => e.category === 'place');

  let indexStartFolio = '';
  const buildIndexColumnsHtml = (entries: readonly BookIndexEntry[], sectionLabel: string): string => {
    if (entries.length === 0) {
      return '';
    }
    let lastLetter = '';
    const itemsHtml = entries
      .map((entry) => {
        const letter = (entry.term[0] ?? '#').toUpperCase();
        const letterHeader =
          letter !== lastLetter ? `<div class="index-letter">${escapeHtml(letter)}</div>` : '';
        lastLetter = letter;
        const principalSet = new Set(entry.principalPages ?? []);
        const rangeHtml = compressPageRanges(entry.pages, principalSet, true);
        const safeTermHtml = escapeHtml(entry.term).replace(
          /\(([^)]*\d{4}[^)]*)\)$/,
          '<span class="nowrap">($1)</span>'
        );
        return `${letterHeader}<div class="index-entry">
          <span>${safeTermHtml}</span>
          <span class="index-dots"></span>
          <span class="index-pages">${rangeHtml}</span>
        </div>`;
      })
      .join('\n');
    return `<div class="index-section-title">${escapeHtml(sectionLabel)}</div><div class="index-columns">${itemsHtml}</div>`;
  };

  const combinedIndexPages: Array<{ readonly label: string; readonly entries: readonly BookIndexEntry[] }> =
    [];
  for (const chunk of chunkArray(personIndexEntries, 54)) {
    combinedIndexPages.push({ label: 'Index of Personal Names', entries: chunk });
  }
  for (const chunk of chunkArray(placeIndexEntries, 54)) {
    combinedIndexPages.push({ label: 'Index of Historic Places', entries: chunk });
  }

  if (combinedIndexPages.length === 0) {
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
    combinedIndexPages.forEach((group, idx) => {
      const isFirst = idx === 0;
      const ref = pushPage({
        kind: 'index',
        sectionTitle: 'Index',
        heading: isFirst ? 'Surname & Place Index' : `${group.label} (Continued)`,
        subtitle: isFirst
          ? `${pluralize(personIndexEntries.length, 'personal name')} · ${pluralize(placeIndexEntries.length, 'historic place')} · Bold folios indicate principal dossiers`
          : `${pluralize(group.entries.length, 'indexed entry', 'indexed entries')}`,
        lines: group.entries.map((entry) => `${entry.term}  ${compressPageRanges(entry.pages)}`),
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: buildIndexColumnsHtml(group.entries, group.label),
      });
      if (isFirst) {
        indexStartFolio = ref.displayFolio;
      }
    });
  }

  // Colophon (Recto, human-readable archival prose — zero raw ISO timestamps or developer slugs!)
  ensureNextIsRecto();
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
      <p class="colophon-prose">This archival monograph of <em>${escapeHtml(title)}</em> was compiled for the ${escapeHtml(familyName)} archive on ${escapeHtml(humanCompiledDate)}. Produced in ${escapeHtml(trimLabel)} format, bound as a ${escapeHtml(bindingProse.toLowerCase())} on ${escapeHtml(paperProse.toLowerCase())}.</p>
      <p class="colophon-prose">Typeset in classical archival serif and tabular monospace by Kinloom Archival Press (Release ${escapeHtml(KINLOOM_SERVER_VERSION)}).</p>
      <p class="colophon-spec-note">${escapeHtml(typographize(redacted.colophonNotice))}</p>
    </div>`,
  });

  // Populate Table of Contents now that every Roman & Arabic folio is finalized!
  const frontTocItems = [
    { label: 'Archival Preface & Methodology', folio: prefaceRef.displayFolio },
    { label: 'Family Overview & Synoptic Timeline', folio: overviewRef.displayFolio },
    { label: 'Generational Pedigree Spread', folio: pedigreeRef.displayFolio },
  ];
  const chapterTocItems = chapterSummaries.map((ch, idx) => ({
    num: toRomanUpper(idx + 1),
    label: ch.title,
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

  const renderTocRow = (label: string, folio: string, num?: string, meta?: string): string =>
    `<div class="toc-row">
      ${num ? `<span class="toc-chapter-num">${escapeHtml(num)}</span>` : ''}
      <span class="toc-label">${escapeHtml(label)}${meta ? `<span class="toc-meta">(${escapeHtml(meta)})</span>` : ''}</span>
      <span class="toc-dots"></span>
      <span class="toc-folio">${escapeHtml(folio)}</span>
    </div>`;

  const tocHtml = `<div class="toc-grid">
    <div>
      <div class="toc-group">
        <div class="toc-group-label">Front Matter</div>
        ${frontTocItems.map((it) => renderTocRow(it.label, it.folio)).join('')}
      </div>
      <div class="toc-group">
        <div class="toc-group-label">Lineage Chapters</div>
        ${chapterTocItems.map((it) => renderTocRow(it.label, it.folio, it.num, it.meta)).join('')}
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
  const pageCountNorm = normalizeBookPageCount(rawContentPages);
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
        ? `<h2 class="book-page-heading">${escapeHtml(page.heading)}</h2>
           ${page.subtitle ? `<p class="book-page-subtitle">${escapeHtml(page.subtitle)}</p>` : ''}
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
    editorialSummary: `This hardcover archival monograph preserves ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(pedigreeSpread.generationCount, 'generation')} of the ${familyName} lineage (${earliestYear}–${latestYear}), uniting structured biographical dossiers, exhibition photographic plates, an offline migration atlas, and primary-source provenance endnotes.`,
    stats: {
      generations: pedigreeSpread.generationCount,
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

  // Ensure gazetteerStartPhysical is referenced cleanly
  void gazetteerStartPhysical;

  return {
    report,
    pages,
    indexEntries,
    interiorHtml,
    coverHtml,
  };
}

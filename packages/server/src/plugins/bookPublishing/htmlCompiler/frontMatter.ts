import { type MediaItem, renderKinloomMarkPaths } from '@kinloom/core';
import { computeArchiveYearSpan, parseImageDataUriDimensions } from '../bookDataModel.js';
import {
  cleanArchivalCaptionText,
  cleanPersonDisplayName,
  formatUniquePlateMeta,
  restoreNordicPlaceDiacritics,
} from '../bookArchivalText.js';
import {
  escapeHtml,
  formatArchivalDate,
  pluralize,
  typographize,
} from '../bookTypography.js';
import { renderAhnentafelPedigreePlateSvg } from '../bookPlates.js';
import type { HtmlBookCompileContext, PushedPageRef } from './context.js';

export interface HtmlFrontMatterResult {
  readonly frontispieceMedia: MediaItem | undefined;
  readonly tocPageIndex: number;
  readonly prefaceRef: PushedPageRef;
  readonly overviewRef: PushedPageRef;
  readonly pedigreeRef: PushedPageRef | null;
  readonly earliestYear: string;
  readonly latestYear: string;
}

function isAnnotatedGroupPhoto(m: MediaItem): boolean {
  return /moomey-sr-family|albert moomey \(seated left\)|annotated|labeled|marked/i.test(
    `${m.id} ${m.caption} ${m.provenance ?? ''}`
  );
}

function isArchivalFallbackFrontispieceKind(m: MediaItem): boolean {
  const kindStr: string = m.kind;
  return (
    kindStr === 'place' || m.kind === 'headstone' || m.kind === 'document_scan' || m.kind === 'record_scan'
  );
}

/**
 * Selects the frontispiece plate from scoped media (portrait/milestone/family_photo first,
 * falling back to archival place/headstone/scan plates while avoiding annotated group photos).
 */
export function selectFrontispieceMedia(
  scopedMedia: readonly MediaItem[],
  isAllowedImageUri: (uri?: string | null) => boolean
): MediaItem | undefined {
  return (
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
    scopedMedia.find((m) => isAllowedImageUri(m.file) && !isAnnotatedGroupPhoto(m))
  );
}

/**
 * Emits Part I front matter (CMOS 17th Ed., Ch. 1 — Lowercase Roman Folios):
 * half-title, frontispiece, title page, copyright, optional dedication, TOC placeholder,
 * archival preface, family overview & synoptic timeline, and Ahnentafel pedigree charts.
 */
export function emitHtmlFrontMatter(ctx: HtmlBookCompileContext): HtmlFrontMatterResult {
  const {
    opts,
    edition,
    trimPreset,
    generatedAt,
    editionYear,
    humanCompiledDate,
    archive,
    isAllowedImageUri,
    timelineSvg,
    pedigreeChartsSet,
    pedigreePlates,
    totalGenerations,
    gazetteerPlaces,
    validSourceCount,
    pages,
    pushPage,
    ensureNextIsRecto,
  } = ctx;
  const {
    redacted,
    familyName,
    title,
    subtitle,
    lifeSpanForSubtitle,
    scopedPeople,
    personById,
    placeById,
    scopedEvents,
    scopedMedia,
  } = archive;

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

  // p. ii (Verso): Frontispiece or Blank Verso
  const frontispieceMedia = selectFrontispieceMedia(scopedMedia, isAllowedImageUri);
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
  let pedigreeRef: PushedPageRef | null = null;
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
  ctx.beginMainBody();

  return {
    frontispieceMedia,
    tocPageIndex,
    prefaceRef,
    overviewRef,
    pedigreeRef,
    earliestYear,
    latestYear,
  };
}

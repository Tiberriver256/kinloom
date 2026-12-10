import {
  type ArchiveBundle,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrCitationRef,
  type BookIrEventItem,
  type BookIrGazetteerEntry,
  type BookIrMediaItem,
  type BookIrPersonDossier,
  type BookIrVolume,
  computeBookContentHash,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
} from '@kinloom/core';
import { formatArchivalDate } from './bookFormatting.js';
import { runBookPrivacyGate } from './privacyGate.js';
import type { BookEdition } from './types.js';

export interface CompileBookIrOptions {
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly dedication?: string | undefined;
  readonly edition?: BookEdition | undefined;
  readonly includeLiving?: boolean | undefined;
  readonly allowLivingPortraits?: boolean | undefined;
  readonly acknowledgeReviewFlags?: boolean | undefined;
  readonly branchId?: string | undefined;
  readonly referenceYear?: number | undefined;
  readonly generatedAtIso?: string | undefined;
  /** Target interior page budget per print volume before auto-splitting. Default: 320. */
  readonly targetPagesPerVolume?: number | undefined;
  /** Hard ceiling before starting a new volume (single giant biographies are never truncated). Default: 400. */
  readonly maxPagesPerVolume?: number | undefined;
}

const DEFAULT_TARGET_VOLUME_PAGES = 320;
const DEFAULT_MAX_VOLUME_PAGES = 400;
const LINES_PER_PAGE_ESTIMATE = 42;
const CHARS_PER_LINE_ESTIMATE = 78;

function extractSortYear(edtf: string | null | undefined): number | null {
  if (!edtf) {
    return null;
  }
  const match = /(-?\d{4})/.exec(edtf);
  if (!match?.[1]) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function splitMarkdownParagraphs(markdown: string): string[] {
  return markdown
    .replaceAll('\r\n', '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

function toRomanNumeral(num: number): string {
  if (num <= 0 || num > 3999) {
    return String(num);
  }
  const table: ReadonlyArray<readonly [number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rem = num;
  let out = '';
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

function estimateDossierLines(dossier: {
  readonly biographyParagraphs: readonly string[];
  readonly events: readonly BookIrEventItem[];
  readonly media: readonly BookIrMediaItem[];
}): number {
  let lines = 8;
  for (const para of dossier.biographyParagraphs) {
    lines += Math.max(1, Math.ceil(para.length / CHARS_PER_LINE_ESTIMATE)) + 1;
  }
  if (dossier.events.length > 0) {
    lines += 3 + dossier.events.length * 1.4;
  }
  if (dossier.media.length > 0) {
    lines += Math.min(dossier.media.length, 4) * 8;
  }
  return Math.ceil(lines);
}

function formatYearSpan(people: readonly BookIrPersonDossier[]): string {
  const years: number[] = [];
  for (const p of people) {
    if (p.birthYear !== null) {
      years.push(p.birthYear);
    }
    if (p.deathYear !== null) {
      years.push(p.deathYear);
    }
  }
  if (years.length === 0) {
    return 'Archival Record';
  }
  const minY = Math.min(...years);
  const maxY = Math.max(...years);
  return minY === maxY ? String(minY) : `${minY}–${maxY}`;
}

function formatPersonRange(people: readonly BookIrPersonDossier[]): string {
  if (people.length === 0) {
    return 'No recorded individuals';
  }
  const first = people[0];
  const last = people[people.length - 1];
  if (!first || !last || first.id === last.id) {
    return first?.displayName ?? '';
  }
  return `${first.displayName} to ${last.displayName}`;
}

function resolveMediaPersonIds(med: MediaItem): string[] {
  const out: string[] = [];
  if (med.person_id) {
    out.push(med.person_id);
  }
  for (const pid of med.person_ids ?? []) {
    if (pid && !out.includes(pid)) {
      out.push(pid);
    }
  }
  return out;
}

/**
 * Partitions chapters into print-safe volumes without EVER truncating or splitting
 * a single person's biography. Handles 0 people, 1 person, 5,000+ people, and
 * arbitrarily long single biographies cleanly.
 */
function partitionChaptersIntoVolumes(params: {
  readonly chapters: readonly BookIrChapter[];
  readonly photoPlates: readonly BookIrMediaItem[];
  readonly baseTitle: string;
  readonly targetPagesPerVolume: number;
  readonly maxPagesPerVolume: number;
}): readonly BookIrVolume[] {
  const { chapters, photoPlates, baseTitle, targetPagesPerVolume, maxPagesPerVolume } = params;

  interface MutableBucket {
    chapters: BookIrChapter[];
    estimatedLines: number;
  }

  const frontAndBackMatterLines = 14 * LINES_PER_PAGE_ESTIMATE;
  const maxContentLines = Math.max(
    LINES_PER_PAGE_ESTIMATE * 20,
    maxPagesPerVolume * LINES_PER_PAGE_ESTIMATE - frontAndBackMatterLines
  );
  const targetContentLines = Math.min(
    maxContentLines,
    Math.max(
      LINES_PER_PAGE_ESTIMATE * 16,
      targetPagesPerVolume * LINES_PER_PAGE_ESTIMATE - frontAndBackMatterLines
    )
  );

  const buckets: MutableBucket[] = [];
  let current: MutableBucket = { chapters: [], estimatedLines: 0 };

  for (const chapter of chapters) {
    const chapterHeaderLines = 18;
    let slicePeople: BookIrPersonDossier[] = [];
    let sliceLines = chapterHeaderLines;
    let partIndex = 0;

    const flushSlice = (finalForChapter: boolean): void => {
      if (slicePeople.length === 0) {
        return;
      }
      partIndex += 1;
      const suffix = !finalForChapter || partIndex > 1 ? ` (Part ${partIndex})` : '';
      current.chapters.push({
        id: partIndex === 1 && finalForChapter ? chapter.id : `${chapter.id}-pt${partIndex}`,
        number: chapter.number,
        title: `${chapter.title}${suffix}`,
        subtitle: chapter.subtitle,
        yearSpan: formatYearSpan(slicePeople),
        people: slicePeople,
      });
      current.estimatedLines += sliceLines;
      slicePeople = [];
      sliceLines = chapterHeaderLines;
    };

    for (const person of chapter.people) {
      const wouldExceed =
        (current.estimatedLines + sliceLines + person.estimatedLines > maxContentLines ||
          (current.estimatedLines + sliceLines >= targetContentLines && slicePeople.length > 0)) &&
        (current.chapters.length > 0 || slicePeople.length > 0);

      if (wouldExceed) {
        flushSlice(false);
        buckets.push(current);
        current = { chapters: [], estimatedLines: 0 };
      }

      slicePeople.push(person);
      sliceLines += person.estimatedLines;
    }
    flushSlice(true);
  }

  if (current.chapters.length > 0 || buckets.length === 0) {
    buckets.push(current);
  }

  const totalVolumes = buckets.length;
  const platesPerVolume =
    totalVolumes > 0 ? Math.ceil(photoPlates.length / totalVolumes) : photoPlates.length;

  return buckets.map((bucket, idx) => {
    const volumeNumber = idx + 1;
    const allPeople = bucket.chapters.flatMap((ch) => ch.people);
    const volumePlates = photoPlates.slice(idx * platesPerVolume, (idx + 1) * platesPerVolume);
    const plateLines = volumePlates.length * 16;
    const estimatedPages = Math.max(
      24,
      Math.ceil((bucket.estimatedLines + frontAndBackMatterLines + plateLines) / LINES_PER_PAGE_ESTIMATE)
    );
    const volumeTitle =
      totalVolumes === 1
        ? baseTitle
        : `${baseTitle} — Volume ${toRomanNumeral(volumeNumber)} of ${toRomanNumeral(totalVolumes)}`;

    return {
      volumeNumber,
      totalVolumes,
      volumeTitle,
      yearSpan: formatYearSpan(allPeople),
      personRangeLabel: formatPersonRange(allPeople),
      chapters: bucket.chapters,
      photoPlates: volumePlates,
      estimatedPages,
      personCount: allPeople.length,
    };
  });
}

/**
 * Single canonical Book Intermediate Representation (Book IR) compiler.
 * Feeds Portrait PDF (Typst), Landscape PDF (Typst), and EPUB 3.0 from one
 * unified, privacy-gated data model with zero arbitrary biography length limits.
 */
export async function compileBookIr(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: CompileBookIrOptions | undefined;
}): Promise<BookIntermediateRepresentation> {
  const opts = params.options ?? {};
  const edition: BookEdition = opts.edition ?? 'public';
  const generatedAt = opts.generatedAtIso ?? new Date().toISOString();
  const referenceYear = opts.referenceYear ?? Number.parseInt(generatedAt.slice(0, 4), 10);
  const familyName = params.siteConfig.site.title || 'Family Archive';
  const title = opts.title?.trim() || `${familyName} — Archival Family History`;
  const subtitle = opts.subtitle?.trim() || 'A Documented Genealogy & Biographical Chronicle';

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

  const contentHash = await computeBookContentHash(params.bundle, {
    edition,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
    title,
    subtitle,
    dedication: opts.dedication,
  });

  const placesById = new Map<string, Place>();
  for (const place of redacted.places) {
    placesById.set(place.id, place);
  }

  const peopleById = new Map<string, Person>();
  for (const person of redacted.people) {
    peopleById.set(person.id, person);
  }

  // Deduplicated numbered endnotes (1..N)
  const endnoteIndexBySourceId = new Map<string, number>();
  const endnotes: BookIrCitationRef[] = [];
  const registerSource = (sourceId: string): number | null => {
    const existing = endnoteIndexBySourceId.get(sourceId);
    if (existing !== undefined) {
      return existing;
    }
    const src = redacted.sources.find((s) => s.id === sourceId);
    if (!src) {
      return null;
    }
    const idx = endnotes.length + 1;
    endnoteIndexBySourceId.set(sourceId, idx);
    endnotes.push({
      index: idx,
      sourceId: src.id,
      title: src.citation,
      author: src.author ?? undefined,
      date: undefined,
      url: src.url ?? undefined,
    });
    return idx;
  };

  // Index narratives, events, media, and kinship by personId
  const narrativesByPerson = new Map<string, Narrative[]>();
  for (const nar of redacted.narratives) {
    const targetIds = nar.subject_person_id ? [nar.subject_person_id] : (nar.person_ids ?? []);
    for (const pid of targetIds) {
      const list = narrativesByPerson.get(pid) ?? [];
      list.push(nar);
      narrativesByPerson.set(pid, list);
    }
  }

  const eventsByPerson = new Map<string, (typeof redacted.events)[number][]>();
  for (const ev of redacted.events) {
    const participants = ev.participants ?? [];
    for (const part of participants) {
      const pid = part.person_id;
      const list = eventsByPerson.get(pid) ?? [];
      list.push(ev);
      eventsByPerson.set(pid, list);
    }
  }

  const mediaByPerson = new Map<string, MediaItem[]>();
  for (const med of redacted.media) {
    for (const pid of resolveMediaPersonIds(med)) {
      const list = mediaByPerson.get(pid) ?? [];
      list.push(med);
      mediaByPerson.set(pid, list);
    }
  }

  const parentsByPerson = new Map<string, string[]>();
  const childrenByPerson = new Map<string, string[]>();
  const spousesByPerson = new Map<string, string[]>();
  for (const edge of redacted.kinship) {
    if (edge.relation === 'parent') {
      const parentName = peopleById.get(edge.from)?.full_name;
      const childName = peopleById.get(edge.to)?.full_name;
      if (parentName) {
        const list = parentsByPerson.get(edge.to) ?? [];
        if (!list.includes(parentName)) list.push(parentName);
        parentsByPerson.set(edge.to, list);
      }
      if (childName) {
        const list = childrenByPerson.get(edge.from) ?? [];
        if (!list.includes(childName)) list.push(childName);
        childrenByPerson.set(edge.from, list);
      }
    } else if (edge.relation === 'child') {
      const childName = peopleById.get(edge.from)?.full_name;
      const parentName = peopleById.get(edge.to)?.full_name;
      if (parentName) {
        const list = parentsByPerson.get(edge.from) ?? [];
        if (!list.includes(parentName)) list.push(parentName);
        parentsByPerson.set(edge.from, list);
      }
      if (childName) {
        const list = childrenByPerson.get(edge.to) ?? [];
        if (!list.includes(childName)) list.push(childName);
        childrenByPerson.set(edge.to, list);
      }
    } else if (edge.relation === 'spouse') {
      const nameA = peopleById.get(edge.from)?.full_name;
      const nameB = peopleById.get(edge.to)?.full_name;
      if (nameB) {
        const list = spousesByPerson.get(edge.from) ?? [];
        if (!list.includes(nameB)) list.push(nameB);
        spousesByPerson.set(edge.from, list);
      }
      if (nameA) {
        const list = spousesByPerson.get(edge.to) ?? [];
        if (!list.includes(nameA)) list.push(nameA);
        spousesByPerson.set(edge.to, list);
      }
    }
  }

  const branchFilter = opts.branchId?.trim().toLowerCase();
  const includedPeople = branchFilter
    ? redacted.people.filter((p) => (p.lineage_group ?? '').toLowerCase() === branchFilter)
    : redacted.people;
  const includedPersonIdSet = new Set(includedPeople.map((p) => p.id));

  // Group into chapters by lineage_group, ordered chronologically inside each chapter
  const branchLabelById = new Map<string, string>();
  for (const br of params.siteConfig.branches) {
    branchLabelById.set(br.id, br.label);
  }
  const grouped = new Map<string, Person[]>();
  for (const person of includedPeople) {
    const key = person.lineage_group?.trim() || 'main-lineage';
    const list = grouped.get(key) ?? [];
    list.push(person);
    grouped.set(key, list);
  }
  const sortedGroups = Array.from(grouped.entries()).sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
  );

  const placePeopleCount = new Map<string, Set<string>>();
  const seenPlateIds = new Set<string>();
  const allPhotoPlates: BookIrMediaItem[] = [];

  const registerPhotoPlate = (med: MediaItem, fallbackTitle: string): void => {
    if (
      med.kind === 'portrait' ||
      med.kind === 'audio_oral_history' ||
      med.kind === 'video_story' ||
      seenPlateIds.has(med.id)
    ) {
      return;
    }
    seenPlateIds.add(med.id);
    allPhotoPlates.push({
      id: med.id,
      file: med.file,
      title: med.caption || fallbackTitle,
      caption: med.caption ?? undefined,
      dateLabel: med.date_edtf ? formatArchivalDate(med.date_edtf) : undefined,
      placeName: undefined,
      personIds: resolveMediaPersonIds(med),
    });
  };

  const chapters: BookIrChapter[] = sortedGroups.map(([groupKey, people], idx) => {
    const sortedPeople = [...people].sort((a, b) => {
      const ya = extractSortYear(a.birth_edtf) ?? 9999;
      const yb = extractSortYear(b.birth_edtf) ?? 9999;
      return ya - yb || a.full_name.localeCompare(b.full_name);
    });

    const dossiers: BookIrPersonDossier[] = sortedPeople.map((person) => {
      const pEventsRaw = [...(eventsByPerson.get(person.id) ?? [])].sort((a, b) => {
        const ya = extractSortYear(a.edtf_date) ?? 9999;
        const yb = extractSortYear(b.edtf_date) ?? 9999;
        return ya - yb || a.title.localeCompare(b.title);
      });

      const personCitations = new Set<number>();
      const irEvents: BookIrEventItem[] = pEventsRaw.map((ev) => {
        const placeName = ev.place_id ? placesById.get(ev.place_id)?.name : undefined;
        if (ev.place_id) {
          const set = placePeopleCount.get(ev.place_id) ?? new Set<string>();
          set.add(person.id);
          placePeopleCount.set(ev.place_id, set);
        }
        const evCites: number[] = [];
        for (const srcRef of ev.sources ?? []) {
          const num = registerSource(srcRef.source_id);
          if (num !== null) {
            evCites.push(num);
            personCitations.add(num);
          }
        }
        return {
          id: ev.id,
          kind: ev.category ?? ev.event_kind,
          dateLabel: formatArchivalDate(ev.edtf_date) || 'Undated',
          sortYear: extractSortYear(ev.edtf_date),
          placeName,
          description: ev.summary ?? ev.title,
          citationIndices: evCites,
        };
      });

      const birthEv = pEventsRaw.find((e) => e.category === 'birth');
      const deathEv = pEventsRaw.find((e) => e.category === 'death');

      // Full, untruncated biography paragraphs from narratives + person summary
      const pNarratives = narrativesByPerson.get(person.id) ?? [];
      const biographyParagraphs: string[] = [];
      for (const nar of pNarratives) {
        if (nar.title && pNarratives.length > 1) {
          biographyParagraphs.push(`**${nar.title}**`);
        }
        biographyParagraphs.push(...splitMarkdownParagraphs(nar.body_md));
      }

      const pMediaRaw = mediaByPerson.get(person.id) ?? [];
      const irMedia: BookIrMediaItem[] = pMediaRaw.map((med) => {
        registerPhotoPlate(med, person.full_name);
        return {
          id: med.id,
          file: med.file,
          title: med.caption || person.full_name,
          caption: med.caption ?? undefined,
          dateLabel: med.date_edtf ? formatArchivalDate(med.date_edtf) : undefined,
          placeName: undefined,
          personIds: resolveMediaPersonIds(med),
        };
      });

      const portrait = pMediaRaw.find((m) => m.kind === 'portrait');
      const dossierBase = {
        biographyParagraphs,
        events: irEvents,
        media: irMedia,
      };

      return {
        id: person.id,
        displayName: person.full_name,
        sortName: person.full_name,
        lifespan: formatDeceasedLifespan(person),
        birthYear: extractSortYear(person.birth_edtf ?? birthEv?.edtf_date),
        deathYear: extractSortYear(person.death_edtf ?? deathEv?.edtf_date),
        birthDateLabel: formatArchivalDate(person.birth_edtf ?? birthEv?.edtf_date) || undefined,
        birthPlace: birthEv?.place_id ? placesById.get(birthEv.place_id)?.name : undefined,
        deathDateLabel: formatArchivalDate(person.death_edtf ?? deathEv?.edtf_date) || undefined,
        deathPlace: deathEv?.place_id ? placesById.get(deathEv.place_id)?.name : undefined,
        parentNames: parentsByPerson.get(person.id) ?? [],
        spouseNames: spousesByPerson.get(person.id) ?? [],
        childNames: childrenByPerson.get(person.id) ?? [],
        portraitMediaId: portrait?.id,
        portraitFile: portrait?.file ?? person.portrait_url ?? undefined,
        biographyParagraphs,
        events: irEvents,
        media: irMedia,
        citationIndices: [...personCitations].sort((a, b) => a - b),
        estimatedLines: estimateDossierLines(dossierBase),
      };
    });

    const chapterTitle =
      sortedGroups.length === 1
        ? `${familyName} Biographical Chronicles`
        : (branchLabelById.get(groupKey) ?? groupKey);

    return {
      id: `chapter-${idx + 1}-${groupKey}`,
      number: idx + 1,
      title: chapterTitle,
      yearSpan: formatYearSpan(dossiers),
      people: dossiers,
    };
  });

  // Also include any unattached / place-level archival plates when unfiltered or matching included people
  for (const med of redacted.media) {
    const linked = resolveMediaPersonIds(med);
    if (!branchFilter || linked.length === 0 || linked.some((id) => includedPersonIdSet.has(id))) {
      registerPhotoPlate(med, familyName);
    }
  }

  // Register any remaining unreferenced sources so the Archive Source Directory is complete
  for (const src of redacted.sources) {
    registerSource(src.id);
  }

  const volumes = partitionChaptersIntoVolumes({
    chapters,
    photoPlates: allPhotoPlates,
    baseTitle: title,
    targetPagesPerVolume: opts.targetPagesPerVolume ?? DEFAULT_TARGET_VOLUME_PAGES,
    maxPagesPerVolume: opts.maxPagesPerVolume ?? DEFAULT_MAX_VOLUME_PAGES,
  });

  const gazetteer: BookIrGazetteerEntry[] = [...redacted.places]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((place) => ({
      id: place.id,
      name: place.name,
      summary: place.summary ?? undefined,
      latitude: place.lat ?? undefined,
      longitude: place.lng ?? undefined,
      linkedPeopleCount: placePeopleCount.get(place.id)?.size ?? 0,
    }));

  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash,
    title,
    subtitle,
    familyName,
    dedication: redacted.dedication || opts.dedication,
    edition,
    generatedAt,
    privacyNotice: redacted.colophonNotice,
    stats: {
      includedPeople: includedPeople.length,
      excludedLivingPeople: redacted.excludedLivingPeopleCount,
      includedEvents: redacted.events.length,
      includedPlaces: redacted.places.length,
      includedSources: redacted.sources.length,
      includedMedia: redacted.media.length,
      excludedLivingMedia: redacted.excludedLivingMediaCount,
    },
    volumes,
    gazetteer,
    endnotes,
  };
}

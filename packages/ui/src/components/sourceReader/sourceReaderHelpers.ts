import type { ArchiveBundle, Person, ReadingDocument, ReadingPage, ReadingsBundle } from '@kinloom/core';

export interface CitedByLinkItem {
  readonly key: string;
  readonly label: string;
  readonly to: string;
}

export function orderReadingDocs(
  readings: ReadingsBundle | null,
  featuredDocumentId: string | null
): ReadingDocument[] {
  if (!readings) {
    return [];
  }
  const entries = Object.values(readings.documents).filter((doc) => doc.pages.length > 0);
  return entries.toSorted((a, b) => {
    if (featuredDocumentId) {
      if (a.source_id === featuredDocumentId) {
        return -1;
      }
      if (b.source_id === featuredDocumentId) {
        return 1;
      }
    }
    return a.title.localeCompare(b.title);
  });
}

export function findMatchingPageIndices(currentDoc: ReadingDocument | null, searchTerm: string): number[] {
  if (!currentDoc) {
    return [];
  }
  const q = searchTerm.trim().toLowerCase();
  if (!q) {
    return currentDoc.pages.map((_, idx) => idx);
  }
  return currentDoc.pages
    .map((p, idx) => (p.text.toLowerCase().includes(q) ? idx : -1))
    .filter((idx) => idx >= 0);
}

export function buildCitedByLinks(params: {
  readonly readings: ReadingsBundle | null;
  readonly bundle: ArchiveBundle | null;
  readonly peopleById: Map<string, Person>;
  readonly currentDoc: ReadingDocument | null;
  readonly currentPage: ReadingPage | null;
}): CitedByLinkItem[] {
  const { readings, bundle, peopleById, currentDoc, currentPage } = params;
  if (!readings || !bundle || !currentDoc || !currentPage) {
    return [];
  }
  const items: CitedByLinkItem[] = [];
  const seen = new Set<string>();
  for (const ev of bundle.events) {
    const mappedPage = readings.event_page_map[ev.id]?.[currentDoc.source_id];
    if (mappedPage !== currentPage.page) {
      continue;
    }
    for (const participant of ev.participants) {
      const person = peopleById.get(participant.person_id);
      if (!person || (person.is_living && person.full_name.trim() === 'Living')) {
        continue;
      }
      const to = `/person/${person.slug}?event=${encodeURIComponent(ev.id)}`;
      const key = `${person.id}:${ev.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const dateSuffix = ev.display_date || ev.edtf_date ? ` (${ev.display_date || ev.edtf_date})` : '';
      items.push({
        key,
        label: `${person.full_name} — ${ev.title}${dateSuffix}`,
        to,
      });
    }
  }
  return items.slice(0, 8);
}

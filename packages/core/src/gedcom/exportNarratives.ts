import { partitionPersonNarratives } from '../domain/narratives.js';
import { collectLivingNames, compileLivingNamePattern } from '../privacy/policy.js';
import { isLivingOnlyNarrative, redactSingleNarrative } from '../privacy/redaction.js';
import type { KinloomSiteConfig } from '../schemas/config.js';
import type { ArchiveBundle, Narrative, Person } from '../schemas/entities.js';

export interface SelectGedcomExportNarrativesOptions {
  readonly people: readonly Person[];
  readonly bundle: ArchiveBundle;
  readonly siteConfig?: Pick<KinloomSiteConfig, 'site' | 'privacy'> | undefined;
  readonly includeRedactedLiving?: boolean | undefined;
}

export interface SelectedGedcomExportNarratives {
  readonly orderedNarratives: Narrative[];
  readonly narrativeXrefById: Map<string, string>;
  readonly snoteXrefsByPersonId: Map<string, string[]>;
}

/**
 * Formats a narrative into clean UTF-8 text for a GEDCOM 7.0 `SNOTE` payload,
 * combining `title`, optional `summary`, and `body_md` separated by blank lines.
 */
export function formatNarrativeSnotePayload(
  narrative: Pick<Narrative, 'title' | 'summary' | 'body_md'>
): string {
  const sections: string[] = [];
  const title = narrative.title.trim();
  if (title) {
    sections.push(title);
  }
  const summary = narrative.summary?.trim();
  if (summary) {
    sections.push(summary);
  }
  const body = narrative.body_md.trim();
  if (body) {
    sections.push(body);
  }
  return sections.join('\n\n');
}

/**
 * Selects, privacy-gates, deduplicates, and deterministically orders narratives for GEDCOM 7.0 `SNOTE` export.
 *
 * @remarks
 * Living-person privacy-filter state: accepts either pre-filtered (`'public'`) or raw (`'private'`)
 * {@link ArchiveBundle} data. When `includeRedactedLiving` is `false` (default) OR
 * `siteConfig.privacy.markGedcomLivingConfidential` is `true` (default), living-subject and
 * living-only narratives are omitted and shared narratives referencing living individuals alongside
 * deceased people have living person links removed and living names scrubbed via
 * {@link redactSingleNarrative}. Personal biographies are ordered before shared family stories per
 * person via {@link partitionPersonNarratives}.
 */
export function selectGedcomExportNarratives(
  options: SelectGedcomExportNarrativesOptions
): SelectedGedcomExportNarratives {
  const { people, bundle, siteConfig, includeRedactedLiving = false } = options;
  const markConfidential = siteConfig?.privacy.markGedcomLivingConfidential ?? true;
  const protectLivingNarratives = !includeRedactedLiving || markConfidential;

  const orderedPeople: Person[] = [];
  const seenIds = new Set<string>();
  for (const p of people) {
    if (!includeRedactedLiving && p.is_living && p.full_name === 'Living') {
      continue;
    }
    if (seenIds.has(p.id)) {
      continue;
    }
    seenIds.add(p.id);
    orderedPeople.push(p);
  }

  const rawNarratives = bundle.narratives ?? [];
  if (rawNarratives.length === 0 || orderedPeople.length === 0) {
    return {
      orderedNarratives: [],
      narrativeXrefById: new Map(),
      snoteXrefsByPersonId: new Map(),
    };
  }

  const allPeopleById = new Map<string, Person>();
  for (const p of bundle.people) {
    allPeopleById.set(p.id, p);
  }
  for (const p of people) {
    if (!allPeopleById.has(p.id)) {
      allPeopleById.set(p.id, p);
    }
  }
  const allPeople = [...allPeopleById.values()];
  const livingIds = new Set<string>();
  for (const p of allPeople) {
    if (p.is_living) {
      livingIds.add(p.id);
    }
  }

  let eligibleNarratives: Narrative[];
  if (protectLivingNarratives && livingIds.size > 0) {
    const livingPattern = compileLivingNamePattern(collectLivingNames(allPeople));
    const unlinkedLivingPattern = compileLivingNamePattern(
      collectLivingNames(allPeople, { excludeDeceasedNamesakes: true })
    );
    eligibleNarratives = [];
    for (const narrative of rawNarratives) {
      const hasLivingSubject = Boolean(
        narrative.subject_person_id && livingIds.has(narrative.subject_person_id)
      );
      if (hasLivingSubject || isLivingOnlyNarrative(narrative, livingIds)) {
        continue;
      }
      eligibleNarratives.push(
        redactSingleNarrative(narrative, livingIds, livingPattern, 'public', {
          unlinkedLivingPattern,
        })
      );
    }
  } else {
    eligibleNarratives = [...rawNarratives];
  }

  const orderedNarratives: Narrative[] = [];
  const narrativeXrefById = new Map<string, string>();
  const snoteXrefsByPersonId = new Map<string, string[]>();

  const registerNarrative = (narrative: Narrative): string => {
    const existing = narrativeXrefById.get(narrative.id);
    if (existing) {
      return existing;
    }
    const xref = `@N${orderedNarratives.length + 1}@`;
    narrativeXrefById.set(narrative.id, xref);
    orderedNarratives.push(narrative);
    return xref;
  };

  for (const p of orderedPeople) {
    const { biographies, familyStories } = partitionPersonNarratives(eligibleNarratives, p.id);
    const personNarratives = [...biographies, ...familyStories];
    if (personNarratives.length === 0) {
      continue;
    }
    const xrefs: string[] = [];
    for (const narrative of personNarratives) {
      const xref = registerNarrative(narrative);
      if (!xrefs.includes(xref)) {
        xrefs.push(xref);
      }
    }
    if (xrefs.length > 0) {
      snoteXrefsByPersonId.set(p.id, xrefs);
    }
  }

  return {
    orderedNarratives,
    narrativeXrefById,
    snoteXrefsByPersonId,
  };
}

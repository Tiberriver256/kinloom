import { getCurrentReferenceYear, parseIsoReferenceYear } from '../clock.js';
import { compileLivingNameRegex } from '../privacy/livingNameMatcher.js';
import {
  collectLivingNames,
  compileLivingNamePattern,
  resolveEffectiveLiving,
  scrubLivingNames,
} from '../privacy/policy.js';
import { isLivingOnlyNarrative, redactSingleNarrative } from '../privacy/redaction.js';
import type { KinloomSiteConfig } from '../schemas/config.js';
import type { ArchiveBundle, Narrative, Person } from '../schemas/entities.js';

export interface SelectGedcomExportNarrativesOptions {
  readonly people: readonly Person[];
  readonly bundle: ArchiveBundle;
  readonly siteConfig?: Pick<KinloomSiteConfig, 'site' | 'privacy'> | undefined;
  readonly exportDate?: Date | undefined;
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
  const title = narrative.title.replaceAll(/\r\n?|\n/g, ' ').trim();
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

function scrubNarrativeWithRegex(narrative: Narrative, pattern: RegExp | null): Narrative {
  if (!pattern) {
    return narrative;
  }
  const title = scrubLivingNames(narrative.title, pattern);
  const summary = narrative.summary !== undefined ? scrubLivingNames(narrative.summary, pattern) : undefined;
  const body_md = scrubLivingNames(narrative.body_md, pattern);
  if (title === narrative.title && summary === narrative.summary && body_md === narrative.body_md) {
    return narrative;
  }
  return {
    ...narrative,
    title,
    ...(summary !== undefined ? { summary } : {}),
    body_md,
  };
}

/**
 * Selects, privacy-gates, deduplicates, and deterministically orders narratives for GEDCOM 7.0 `SNOTE` export.
 *
 * @remarks
 * Living-person privacy-filter state: accepts either pre-filtered (`'public'`) or raw (`'private'`)
 * {@link ArchiveBundle} data. Living status is resolved via {@link resolveEffectiveLiving} (both
 * explicit `is_living` and birth-year cutoff without death date). When `includeRedactedLiving` is
 * `false` (default) OR `siteConfig.privacy.markGedcomLivingConfidential` is `true` (default),
 * living-subject and living-only narratives are omitted and shared or unlinked narratives have
 * living person links removed and living names scrubbed via {@link redactSingleNarrative} and
 * {@link compileLivingNameRegex}. Personal biographies are ordered before shared family stories per
 * person via {@link partitionPersonNarratives}.
 */
export function selectGedcomExportNarratives(
  options: SelectGedcomExportNarrativesOptions
): SelectedGedcomExportNarratives {
  const { people, bundle, siteConfig, exportDate, includeRedactedLiving = false } = options;
  const markConfidential = siteConfig?.privacy.markGedcomLivingConfidential ?? true;
  const protectLivingNarratives = !includeRedactedLiving || markConfidential;

  const referenceYear =
    siteConfig?.privacy.referenceYear ??
    exportDate?.getUTCFullYear() ??
    (bundle.meta?.generated_at ? parseIsoReferenceYear(bundle.meta.generated_at) : null) ??
    getCurrentReferenceYear();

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
  const effectivePeople: Person[] = [];
  const effectiveLivingPeople: Person[] = [];
  const effectiveDeceasedPeople: Person[] = [];

  for (const p of allPeople) {
    const isEffectiveLiving = resolveEffectiveLiving(
      {
        is_living: p.is_living,
        birth_edtf: p.birth_edtf || (p.birth_year !== null ? String(p.birth_year) : ''),
        death_edtf: p.death_edtf || (p.death_year !== null ? String(p.death_year) : ''),
      },
      siteConfig?.privacy,
      referenceYear
    );
    const normalized = isEffectiveLiving === p.is_living ? p : { ...p, is_living: true };
    effectivePeople.push(normalized);
    if (isEffectiveLiving) {
      livingIds.add(p.id);
      effectiveLivingPeople.push(normalized);
    } else {
      effectiveDeceasedPeople.push(normalized);
    }
  }

  const orderedPeople: Person[] = [];
  const seenIds = new Set<string>();
  for (const p of people) {
    const isEffectiveLiving = livingIds.has(p.id) || p.is_living;
    if (!includeRedactedLiving && isEffectiveLiving && p.full_name === 'Living') {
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

  let eligibleNarratives: Narrative[];
  if (protectLivingNarratives && livingIds.size > 0) {
    const livingPattern = compileLivingNamePattern(collectLivingNames(effectivePeople));
    const unlinkedLivingPattern = compileLivingNamePattern(
      collectLivingNames(effectivePeople, { excludeDeceasedNamesakes: true })
    );
    const deceasedNamesLower = new Set<string>();
    for (const d of effectiveDeceasedPeople) {
      const full = d.full_name.trim().toLowerCase();
      if (full) {
        deceasedNamesLower.add(full);
      }
      for (const alt of d.alt_names) {
        const trimmed = alt.trim().toLowerCase();
        if (trimmed) {
          deceasedNamesLower.add(trimmed);
        }
      }
    }
    const nonNamesakeLivingPeople = effectiveLivingPeople.filter((lp) => {
      const full = lp.full_name.trim().toLowerCase();
      return Boolean(full) && full !== 'living' && !deceasedNamesLower.has(full);
    });
    const linkedDerivedRegex = compileLivingNameRegex(effectiveLivingPeople, effectiveDeceasedPeople);
    const unlinkedDerivedRegex = compileLivingNameRegex(nonNamesakeLivingPeople, effectiveDeceasedPeople);

    eligibleNarratives = [];
    for (const narrative of rawNarratives) {
      const hasLivingSubject = Boolean(
        narrative.subject_person_id && livingIds.has(narrative.subject_person_id)
      );
      if (hasLivingSubject || isLivingOnlyNarrative(narrative, livingIds)) {
        continue;
      }
      const hadLivingLink = narrative.person_ids.some((pid) => livingIds.has(pid));
      const redacted = redactSingleNarrative(narrative, livingIds, livingPattern, 'public', {
        unlinkedLivingPattern,
      });
      const fullyScrubbed = scrubNarrativeWithRegex(
        redacted,
        hadLivingLink ? linkedDerivedRegex : unlinkedDerivedRegex
      );
      if (formatNarrativeSnotePayload(fullyScrubbed).length > 0) {
        eligibleNarratives.push(fullyScrubbed);
      }
    }
  } else {
    eligibleNarratives = rawNarratives.filter(
      (narrative) => formatNarrativeSnotePayload(narrative).length > 0
    );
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

  // Index eligible narratives by person in O(N * avgLinks) rather than rescanning all narratives
  // per person in O(P * N), matching partitionPersonNarratives ordering (biographies before stories).
  const biographiesByPersonId = new Map<string, Narrative[]>();
  const familyStoriesByPersonId = new Map<string, Narrative[]>();

  const appendNarrative = (index: Map<string, Narrative[]>, personId: string, narrative: Narrative): void => {
    const bucket = index.get(personId);
    if (bucket) {
      bucket.push(narrative);
    } else {
      index.set(personId, [narrative]);
    }
  };

  for (let i = 0; i < eligibleNarratives.length; i += 1) {
    const narrative = eligibleNarratives[i];
    if (!narrative) {
      continue;
    }
    if (narrative.subject_person_id) {
      appendNarrative(biographiesByPersonId, narrative.subject_person_id, narrative);
      continue;
    }
    if (
      narrative.subject_person_id === undefined &&
      narrative.kind === undefined &&
      narrative.person_ids.length === 1
    ) {
      const onlyPersonId = narrative.person_ids[0];
      if (onlyPersonId !== undefined) {
        appendNarrative(biographiesByPersonId, onlyPersonId, narrative);
      }
      continue;
    }
    if (narrative.kind !== 'biography' && !narrative.subject_person_id) {
      const seenPersonIds = narrative.person_ids.length > 1 ? new Set<string>() : null;
      for (let j = 0; j < narrative.person_ids.length; j += 1) {
        const pid = narrative.person_ids[j];
        if (!pid) {
          continue;
        }
        if (seenPersonIds) {
          if (seenPersonIds.has(pid)) {
            continue;
          }
          seenPersonIds.add(pid);
        }
        appendNarrative(familyStoriesByPersonId, pid, narrative);
      }
    }
  }

  for (const p of orderedPeople) {
    if (protectLivingNarratives && livingIds.has(p.id)) {
      continue;
    }
    const biographies = biographiesByPersonId.get(p.id);
    const familyStories = familyStoriesByPersonId.get(p.id);
    if (!biographies && !familyStories) {
      continue;
    }
    const xrefs: string[] = [];
    const seenXrefs = new Set<string>();
    if (biographies) {
      for (let i = 0; i < biographies.length; i += 1) {
        const narrative = biographies[i];
        if (!narrative) {
          continue;
        }
        const xref = registerNarrative(narrative);
        if (!seenXrefs.has(xref)) {
          seenXrefs.add(xref);
          xrefs.push(xref);
        }
      }
    }
    if (familyStories) {
      for (let i = 0; i < familyStories.length; i += 1) {
        const narrative = familyStories[i];
        if (!narrative) {
          continue;
        }
        const xref = registerNarrative(narrative);
        if (!seenXrefs.has(xref)) {
          seenXrefs.add(xref);
          xrefs.push(xref);
        }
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

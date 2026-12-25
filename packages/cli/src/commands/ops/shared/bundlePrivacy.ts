import {
  type ArchiveBundle,
  ArchiveBundleSchema,
  type BuildMode,
  type CompileArchiveInput,
  type CompileArchiveResult,
  compileArchiveDual,
  type PrivacyConfig,
  tryValidateArchiveBundle,
} from '@kinloom/core';

const YEAR_ONLY_RE = /^\d{4}$/;

/**
 * Audits a compiled archive bundle for living-person privacy leaks.
 *
 * Living-person privacy state: inspects compiled bundle entities against fail-closed defaults.
 * Optional `privacy` overrides apply ONLY to `'private'` bundles; `'public'` audits remain
 * unconditionally strict regardless of private-mode settings.
 */
export function auditBundlePrivacy(
  bundle: ArchiveBundle,
  mode: BuildMode,
  privacy?: Partial<PrivacyConfig>
): string[] {
  const livingPeople: ArchiveBundle['people'][number][] = [];
  const livingIds = new Set<string>();
  for (let i = 0; i < bundle.people.length; i += 1) {
    const p = bundle.people[i];
    if (p === undefined) continue;
    if (p.is_living) {
      livingPeople.push(p);
      livingIds.add(p.id);
    }
  }
  if (livingPeople.length === 0) {
    return [];
  }
  const allowPrivateBirthDate = mode === 'private' && privacy?.privateModeShowsBirthDate === true;
  const stripLivingPortraits = mode === 'public' || (privacy?.stripLivingPortraits ?? true);
  const stripLivingResidenceSpans = mode === 'public' || (privacy?.stripLivingResidenceSpans ?? true);
  const leaks: string[] = [];

  for (let i = 0; i < livingPeople.length; i += 1) {
    const person = livingPeople[i];
    if (person === undefined) continue;
    const birthEdtf = person.birth_edtf.trim();
    if (mode === 'public') {
      if (person.full_name !== 'Living') {
        leaks.push(`public:person:${person.id}:full_name`);
      }
      if (birthEdtf.length > 0) {
        leaks.push(`public:person:${person.id}:birth_edtf`);
      }
      if (person.alt_names.length > 0) {
        leaks.push(`public:person:${person.id}:alt_names`);
      }
    } else if (!allowPrivateBirthDate && birthEdtf.length > 0 && !YEAR_ONLY_RE.test(birthEdtf)) {
      leaks.push(`private:person:${person.id}:birth_edtf=${birthEdtf}`);
    }
    if (person.primary_place_id) {
      leaks.push(`${mode}:person:${person.id}:primary_place_id`);
    }
    if (stripLivingPortraits && (person.portrait_url || person.thumb_url)) {
      leaks.push(`${mode}:person:${person.id}:portrait`);
    }
    if (stripLivingPortraits && typeof person.media_count === 'number' && person.media_count > 0) {
      leaks.push(`${mode}:person:${person.id}:media_count=${person.media_count}`);
    }
  }

  const livingEventIds = new Set<string>();
  for (let i = 0; i < bundle.events.length; i += 1) {
    const ev = bundle.events[i];
    if (ev === undefined) continue;
    let hasLiving = false;
    for (const pt of ev.participants) {
      if (livingIds.has(pt.person_id)) {
        hasLiving = true;
        break;
      }
    }
    if (!hasLiving) {
      continue;
    }
    livingEventIds.add(ev.id);
    const edtfDate = ev.edtf_date.trim();
    if (mode === 'private' && edtfDate.length > 0 && !YEAR_ONLY_RE.test(edtfDate)) {
      leaks.push(`private:event:${ev.id}:edtf_date=${edtfDate}`);
    }
    if (ev.place_id) {
      leaks.push(`${mode}:event:${ev.id}:place_id`);
    }
    if (stripLivingPortraits && ev.photo_url) {
      leaks.push(`${mode}:event:${ev.id}:photo_url`);
    }
  }

  if (stripLivingResidenceSpans) {
    for (let i = 0; i < bundle.residence_spans.length; i += 1) {
      const span = bundle.residence_spans[i];
      if (span === undefined) continue;
      if (livingIds.has(span.person_id)) {
        leaks.push(`${mode}:residence_span:${span.id}`);
      }
    }
  }

  if (stripLivingPortraits) {
    const mediaList = bundle.media ?? [];
    for (let i = 0; i < mediaList.length; i += 1) {
      const item = mediaList[i];
      if (item === undefined) continue;
      let linkedLiving =
        Boolean(item.person_id && livingIds.has(item.person_id)) ||
        Boolean(item.event_id && livingEventIds.has(item.event_id));
      if (!linkedLiving && item.person_ids) {
        for (const pid of item.person_ids) {
          if (livingIds.has(pid)) {
            linkedLiving = true;
            break;
          }
        }
      }
      if (linkedLiving) {
        leaks.push(`${mode}:media:${item.id}`);
      }
    }
  }

  const narList = bundle.narratives ?? [];
  for (let i = 0; i < narList.length; i += 1) {
    const nar = narList[i];
    if (nar === undefined) continue;
    if (nar.subject_person_id && livingIds.has(nar.subject_person_id)) {
      leaks.push(`${mode}:narrative:${nar.id}:subject_person_id`);
    }
    for (const pid of nar.person_ids) {
      if (livingIds.has(pid)) {
        leaks.push(`${mode}:narrative:${nar.id}`);
        break;
      }
    }
  }

  return leaks;
}

export function compileAndAuditMergedArchive(
  compileBase: Omit<CompileArchiveInput, 'mode'>,
  options?: { skipBundleRevalidation?: boolean }
): {
  privateResult: CompileArchiveResult;
  publicResult: CompileArchiveResult;
  livingLeaks: number;
} {
  const { privateResult, publicResult } = compileArchiveDual(compileBase);

  if (!options?.skipBundleRevalidation) {
    if (!tryValidateArchiveBundle(privateResult.bundle)) {
      ArchiveBundleSchema.parse(privateResult.bundle);
    }
    if (!tryValidateArchiveBundle(publicResult.bundle)) {
      ArchiveBundleSchema.parse(publicResult.bundle);
    }
  }

  const privacy = compileBase.siteConfig.privacy;
  const privateLeaks = auditBundlePrivacy(privateResult.bundle, 'private', privacy);
  const publicLeaks = auditBundlePrivacy(publicResult.bundle, 'public', privacy);
  const allLeaks = [...privateLeaks, ...publicLeaks];

  if (allLeaks.length > 0) {
    throw new Error(`PRIVACY LEAK DETECTED (${allLeaks.length}): ${allLeaks.join('; ')}`);
  }
  if (privateResult.reviewFlags.length > 0 || publicResult.reviewFlags.length > 0) {
    throw new Error(
      `PRIVACY REVIEW FLAGS DETECTED (private=${privateResult.reviewFlags.length}, public=${publicResult.reviewFlags.length}): ${[
        ...privateResult.reviewFlags,
        ...publicResult.reviewFlags,
      ].join('; ')}`
    );
  }

  return {
    privateResult,
    publicResult,
    livingLeaks: allLeaks.length,
  };
}

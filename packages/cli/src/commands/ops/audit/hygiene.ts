import type { KinshipEdge, RawEvent, RawPerson } from '@kinloom/core';
import { applyKinshipRemovals } from '../shared/integrateEngine/kinship.js';
import type { RemoveKinshipEntry } from '../shared/integrateEngine/types.js';
import { analyzeTreeHygiene } from '../treeHygiene/checks.js';
import { isMarriageEvent } from '../treeHygiene/classifiers.js';
import { diffTreeHygieneWarnings } from '../treeHygiene/diff.js';
import type { TreeHygieneWarning } from '../treeHygiene/types.js';
import { asString, isPlainRecord, type LooseRecord, stringListField } from './types.js';

function isKinshipRelation(value: string): value is KinshipEdge['relation'] {
  return value === 'parent' || value === 'child' || value === 'spouse';
}

function toHygienePerson(record: LooseRecord): RawPerson | null {
  const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
  if (!id) {
    return null;
  }
  return {
    id,
    slug: typeof record['slug'] === 'string' && record['slug'].trim() ? record['slug'].trim() : id,
    full_name: asString(record['full_name']).trim() || id,
    given_name: asString(record['given_name']).trim(),
    surname: asString(record['surname']).trim(),
    alt_names: stringListField(record['alt_names']),
    sex: asString(record['sex']).trim() || 'U',
    is_living: record['is_living'] === true || record['living'] === true,
    lineage_group: asString(record['lineage_group']).trim() || 'extended',
    birth_edtf: asString(record['birth_edtf'] ?? record['birth_date']).trim(),
    death_edtf: asString(record['death_edtf'] ?? record['death_date']).trim(),
    portrait_url: typeof record['portrait_url'] === 'string' ? record['portrait_url'] : null,
    ...(isPlainRecord(record['extensions']) ? { extensions: { ...record['extensions'] } } : {}),
  };
}

function applyPersonFieldsForHygiene(existing: RawPerson, patchFields: LooseRecord): RawPerson {
  const next: RawPerson = {
    ...existing,
    ...(existing.extensions ? { extensions: { ...existing.extensions } } : {}),
  };
  if (typeof patchFields['full_name'] === 'string' && patchFields['full_name'].trim()) {
    next.full_name = patchFields['full_name'].trim();
  }
  if (typeof patchFields['sex'] === 'string' && patchFields['sex'].trim()) {
    next.sex = patchFields['sex'].trim();
  }
  if (typeof patchFields['lineage_group'] === 'string' && patchFields['lineage_group'].trim()) {
    next.lineage_group = patchFields['lineage_group'].trim();
  }
  if (patchFields['birth_edtf'] !== undefined || patchFields['birth_date'] !== undefined) {
    next.birth_edtf = asString(patchFields['birth_edtf'] ?? patchFields['birth_date']).trim();
  }
  if (patchFields['death_edtf'] !== undefined || patchFields['death_date'] !== undefined) {
    next.death_edtf = asString(patchFields['death_edtf'] ?? patchFields['death_date']).trim();
  }
  if (isPlainRecord(patchFields['extensions'])) {
    next.extensions = {
      ...next.extensions,
      ...patchFields['extensions'],
    };
  }
  return next;
}

function extractHygieneParticipants(raw: unknown): RawEvent['participants'] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: RawEvent['participants'] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue;
    }
    const personId = typeof item['person_id'] === 'string' ? item['person_id'].trim() : '';
    if (!personId) {
      continue;
    }
    out.push({
      person_id: personId,
      role: asString(item['role']).trim(),
    });
  }
  return out;
}

function mergeHygieneParticipants(
  existing: readonly RawEvent['participants'][number][],
  incoming: readonly RawEvent['participants'][number][]
): RawEvent['participants'] {
  const incomingPersonIds = new Set(incoming.map((participant) => participant.person_id));
  const out: RawEvent['participants'] = [];
  const seen = new Set<string>();
  const pushUnique = (participant: RawEvent['participants'][number]): void => {
    const key = `${participant.person_id}|${participant.role}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ person_id: participant.person_id, role: participant.role });
    }
  };
  for (const participant of existing) {
    if (!incomingPersonIds.has(participant.person_id)) {
      pushUnique(participant);
    }
  }
  for (const participant of incoming) {
    pushUnique(participant);
  }
  return out;
}

function toHygieneEvent(record: LooseRecord): RawEvent | null {
  const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
  if (!id) {
    return null;
  }
  return {
    id,
    title: asString(record['title']),
    scope: 'personal',
    event_kind: 'point_event',
    ...(typeof record['category'] === 'string' ? { category: record['category'] } : {}),
    edtf_date: asString(record['edtf_date']).trim(),
    place_id: typeof record['place_id'] === 'string' ? record['place_id'] : null,
    summary: asString(record['summary']),
    participants: extractHygieneParticipants(record['participants']),
    sources: [],
  };
}

function toHygieneRemoveKinship(record: LooseRecord): RemoveKinshipEntry | null {
  const from = typeof record['from'] === 'string' ? record['from'].trim() : '';
  const to = typeof record['to'] === 'string' ? record['to'].trim() : '';
  const rawRelation = typeof record['relation'] === 'string' ? record['relation'].trim() : '';
  if (!from || !to || !isKinshipRelation(rawRelation)) {
    return null;
  }
  const familyXref =
    typeof record['family_xref'] === 'string' && record['family_xref'].trim().length > 0
      ? record['family_xref'].trim()
      : undefined;
  const symmetric = typeof record['symmetric'] === 'boolean' ? record['symmetric'] : true;
  return {
    from,
    to,
    relation: rawRelation,
    ...(familyXref !== undefined ? { family_xref: familyXref } : {}),
    symmetric,
  };
}

function toHygieneKinship(record: LooseRecord): KinshipEdge | null {
  const from = typeof record['from'] === 'string' ? record['from'].trim() : '';
  const to = typeof record['to'] === 'string' ? record['to'].trim() : '';
  const rawRelation = typeof record['relation'] === 'string' ? record['relation'].trim() : '';
  if (!from || !to || !isKinshipRelation(rawRelation)) {
    return null;
  }
  return {
    from,
    to,
    relation: rawRelation,
    ...(typeof record['family_xref'] === 'string'
      ? { family_xref: record['family_xref'] }
      : record['family_xref'] === null
        ? { family_xref: null }
        : {}),
  };
}

interface ParsedPatchScope {
  touchedPersonIds: Set<string>;
  touchedEventIds: Set<string>;
  patchEventIds: Set<string>;
  stagedPeople: Array<{ id: string; raw: LooseRecord }>;
  stagedEvents: Array<{
    id: string;
    raw: LooseRecord;
    incomingParticipants: RawEvent['participants'];
  }>;
  removeEventIds: string[];
  removeKinshipEntries: RemoveKinshipEntry[];
  stagedKinshipEdges: KinshipEdge[];
}

function collectPatchScope(personId: string, patch: LooseRecord): ParsedPatchScope {
  const touchedPersonIds = new Set<string>([personId]);
  const touchedEventIds = new Set<string>();
  const patchEventIds = new Set<string>();

  const stagedPeople: Array<{ id: string; raw: LooseRecord }> = [];
  for (const rawPerson of Array.isArray(patch['people']) ? patch['people'] : []) {
    if (!isPlainRecord(rawPerson) || typeof rawPerson['id'] !== 'string' || !rawPerson['id'].trim()) {
      continue;
    }
    const stagedId = rawPerson['id'].trim();
    touchedPersonIds.add(stagedId);
    stagedPeople.push({ id: stagedId, raw: rawPerson });
  }

  const stagedEvents: Array<{
    id: string;
    raw: LooseRecord;
    incomingParticipants: RawEvent['participants'];
  }> = [];
  for (const rawEv of Array.isArray(patch['events']) ? patch['events'] : []) {
    if (!isPlainRecord(rawEv) || typeof rawEv['id'] !== 'string' || !rawEv['id'].trim()) {
      continue;
    }
    const evId = rawEv['id'].trim();
    touchedEventIds.add(evId);
    patchEventIds.add(evId);
    const incomingParticipants = extractHygieneParticipants(rawEv['participants']);
    for (const participant of incomingParticipants) {
      touchedPersonIds.add(participant.person_id);
    }
    stagedEvents.push({ id: evId, raw: rawEv, incomingParticipants });
  }

  const removeEventIds: string[] = [];
  for (const rawId of Array.isArray(patch['remove_event_ids']) ? patch['remove_event_ids'] : []) {
    if (typeof rawId === 'string' && rawId.trim()) {
      const trimmed = rawId.trim();
      touchedEventIds.add(trimmed);
      removeEventIds.push(trimmed);
    }
  }

  const removeKinshipEntries: RemoveKinshipEntry[] = [];
  for (const rawEntry of Array.isArray(patch['remove_kinship']) ? patch['remove_kinship'] : []) {
    if (!isPlainRecord(rawEntry)) {
      continue;
    }
    const entry = toHygieneRemoveKinship(rawEntry);
    if (!entry) {
      continue;
    }
    touchedPersonIds.add(entry.from);
    touchedPersonIds.add(entry.to);
    removeKinshipEntries.push(entry);
  }

  const stagedKinshipEdges: KinshipEdge[] = [];
  for (const rawEdge of Array.isArray(patch['kinship']) ? patch['kinship'] : []) {
    if (!isPlainRecord(rawEdge)) {
      continue;
    }
    const edge = toHygieneKinship(rawEdge);
    if (!edge) {
      continue;
    }
    touchedPersonIds.add(edge.from);
    touchedPersonIds.add(edge.to);
    stagedKinshipEdges.push(edge);
  }

  return {
    touchedPersonIds,
    touchedEventIds,
    patchEventIds,
    stagedPeople,
    stagedEvents,
    removeEventIds,
    removeKinshipEntries,
    stagedKinshipEdges,
  };
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function addMarriageParticipantsToScope(event: RawEvent, scopedPersonIds: Set<string>): boolean {
  if (event.participants.length <= 1 || !isMarriageEvent(event)) {
    return false;
  }
  let added = false;
  for (const participant of event.participants) {
    if (!scopedPersonIds.has(participant.person_id)) {
      scopedPersonIds.add(participant.person_id);
      added = true;
    }
  }
  return added;
}

function collectUntypedEventParticipantIds(rawParticipants: unknown, target: Set<string>): void {
  if (!Array.isArray(rawParticipants)) {
    return;
  }
  for (const item of rawParticipants) {
    if (!isPlainRecord(item)) {
      continue;
    }
    const personId = trimmedString(item['person_id']);
    if (personId) {
      target.add(personId);
    }
  }
}

function classifyUntypedParticipants(
  rawParticipants: unknown,
  scopedPersonIds: ReadonlySet<string>,
  touchedPersonIds: ReadonlySet<string>
): { touchesScoped: boolean; touchesTouched: boolean } {
  let touchesScoped = false;
  if (!Array.isArray(rawParticipants)) {
    return { touchesScoped: false, touchesTouched: false };
  }
  for (const item of rawParticipants) {
    if (!isPlainRecord(item)) {
      continue;
    }
    const personId = trimmedString(item['person_id']);
    if (!personId || !scopedPersonIds.has(personId)) {
      continue;
    }
    touchesScoped = true;
    if (touchedPersonIds.has(personId)) {
      return { touchesScoped: true, touchesTouched: true };
    }
  }
  return { touchesScoped, touchesTouched: false };
}

function buildScopedTypedNeighborhood(input: {
  people: readonly RawPerson[];
  events: readonly RawEvent[];
  kinship: readonly KinshipEdge[];
  touchedPersonIds: Set<string>;
  touchedEventIds: ReadonlySet<string>;
  patchEventIds: ReadonlySet<string>;
}): {
  prePeople: RawPerson[];
  preEvents: RawEvent[];
  preKinship: KinshipEdge[];
} {
  const { people, events, kinship, touchedPersonIds, touchedEventIds, patchEventIds } = input;

  if (patchEventIds.size > 0) {
    for (const event of events) {
      if (!patchEventIds.has(event.id)) {
        continue;
      }
      for (const participant of event.participants) {
        touchedPersonIds.add(participant.person_id);
      }
    }
  }

  const candidateChildIds = new Set<string>(touchedPersonIds);
  for (const edge of kinship) {
    if (edge.relation === 'parent' && touchedPersonIds.has(edge.from)) {
      candidateChildIds.add(edge.to);
    } else if (edge.relation === 'child' && touchedPersonIds.has(edge.to)) {
      candidateChildIds.add(edge.from);
    }
  }

  const scopedPersonIds = new Set<string>(touchedPersonIds);
  const preKinship: KinshipEdge[] = [];
  for (const edge of kinship) {
    if (
      (edge.relation === 'parent' && candidateChildIds.has(edge.to)) ||
      (edge.relation === 'child' && candidateChildIds.has(edge.from))
    ) {
      preKinship.push(edge);
      scopedPersonIds.add(edge.from);
      scopedPersonIds.add(edge.to);
    }
  }

  let preEvents: RawEvent[] = [];
  let addedMarriageSpouse = false;
  for (const event of events) {
    let touchesTouched = touchedEventIds.has(event.id);
    let touchesScoped = touchesTouched;
    if (!touchesTouched) {
      for (const participant of event.participants) {
        const pid = participant.person_id;
        if (scopedPersonIds.has(pid)) {
          touchesScoped = true;
          if (touchedPersonIds.has(pid)) {
            touchesTouched = true;
            break;
          }
        }
      }
    }
    if (touchesScoped) {
      preEvents.push(event);
      if (touchesTouched && addMarriageParticipantsToScope(event, scopedPersonIds)) {
        addedMarriageSpouse = true;
      }
    }
  }

  if (addedMarriageSpouse) {
    preEvents = [];
    for (const event of events) {
      let include = touchedEventIds.has(event.id);
      if (!include) {
        for (const participant of event.participants) {
          if (scopedPersonIds.has(participant.person_id)) {
            include = true;
            break;
          }
        }
      }
      if (include) {
        preEvents.push(event);
      }
    }
  }

  const prePeople: RawPerson[] = [];
  for (const person of people) {
    if (scopedPersonIds.has(person.id)) {
      prePeople.push(person);
    }
  }

  return { prePeople, preEvents, preKinship };
}

function buildScopedUntypedNeighborhood(input: {
  livePeople: readonly LooseRecord[];
  liveEvents: readonly LooseRecord[];
  liveKinship: readonly LooseRecord[];
  touchedPersonIds: Set<string>;
  touchedEventIds: ReadonlySet<string>;
  patchEventIds: ReadonlySet<string>;
}): {
  prePeople: RawPerson[];
  preEvents: RawEvent[];
  preKinship: KinshipEdge[];
} {
  const { livePeople, liveEvents, liveKinship, touchedPersonIds, touchedEventIds, patchEventIds } = input;

  if (patchEventIds.size > 0) {
    for (const raw of liveEvents) {
      const evId = trimmedString(raw['id']);
      if (evId && patchEventIds.has(evId)) {
        collectUntypedEventParticipantIds(raw['participants'], touchedPersonIds);
      }
    }
  }

  const candidateChildIds = new Set<string>(touchedPersonIds);
  for (const raw of liveKinship) {
    const from = trimmedString(raw['from']);
    const to = trimmedString(raw['to']);
    const relation = trimmedString(raw['relation']);
    if (!from || !to) continue;
    if (relation === 'parent' && touchedPersonIds.has(from)) {
      candidateChildIds.add(to);
    } else if (relation === 'child' && touchedPersonIds.has(to)) {
      candidateChildIds.add(from);
    }
  }

  const scopedPersonIds = new Set<string>(touchedPersonIds);
  const preKinship: KinshipEdge[] = [];
  for (const raw of liveKinship) {
    const from = trimmedString(raw['from']);
    const to = trimmedString(raw['to']);
    const relation = trimmedString(raw['relation']);
    if (!from || !to) continue;
    if (
      (relation === 'parent' && candidateChildIds.has(to)) ||
      (relation === 'child' && candidateChildIds.has(from))
    ) {
      const edge = toHygieneKinship(raw);
      if (edge) {
        preKinship.push(edge);
        scopedPersonIds.add(edge.from);
        scopedPersonIds.add(edge.to);
      }
    }
  }

  let preEvents: RawEvent[] = [];
  let addedMarriageSpouse = false;
  for (const raw of liveEvents) {
    const evId = trimmedString(raw['id']);
    if (!evId) {
      continue;
    }
    let touchesTouched = touchedEventIds.has(evId);
    let touchesScoped = touchesTouched;
    if (!touchesTouched) {
      const match = classifyUntypedParticipants(raw['participants'], scopedPersonIds, touchedPersonIds);
      touchesScoped = match.touchesScoped;
      touchesTouched = match.touchesTouched;
    }
    if (touchesScoped) {
      const event = toHygieneEvent(raw);
      if (event) {
        preEvents.push(event);
        if (touchesTouched && addMarriageParticipantsToScope(event, scopedPersonIds)) {
          addedMarriageSpouse = true;
        }
      }
    }
  }

  if (addedMarriageSpouse) {
    preEvents = [];
    for (const raw of liveEvents) {
      const evId = trimmedString(raw['id']);
      if (!evId) {
        continue;
      }
      if (
        touchedEventIds.has(evId) ||
        classifyUntypedParticipants(raw['participants'], scopedPersonIds, scopedPersonIds).touchesScoped
      ) {
        const event = toHygieneEvent(raw);
        if (event) {
          preEvents.push(event);
        }
      }
    }
  }

  const prePeople: RawPerson[] = [];
  for (const raw of livePeople) {
    const pid = trimmedString(raw['id']);
    if (!pid || !scopedPersonIds.has(pid)) {
      continue;
    }
    const person = toHygienePerson(raw);
    if (person) {
      prePeople.push(person);
    }
  }

  return { prePeople, preEvents, preKinship };
}

export function runAuditHygieneRegressionCheck(input: {
  personId: string;
  patch: LooseRecord;
  livePeople: readonly LooseRecord[];
  liveEvents: readonly LooseRecord[];
  liveKinship: readonly LooseRecord[];
  typedLive?: {
    readonly people: readonly RawPerson[];
    readonly events: readonly RawEvent[];
    readonly kinship: readonly KinshipEdge[];
  };
}): TreeHygieneWarning[] {
  const {
    touchedPersonIds,
    touchedEventIds,
    patchEventIds,
    stagedPeople,
    stagedEvents,
    removeEventIds,
    removeKinshipEntries,
    stagedKinshipEdges,
  } = collectPatchScope(input.personId, input.patch);

  const { prePeople, preEvents, preKinship } = input.typedLive
    ? buildScopedTypedNeighborhood({
        people: input.typedLive.people,
        events: input.typedLive.events,
        kinship: input.typedLive.kinship,
        touchedPersonIds,
        touchedEventIds,
        patchEventIds,
      })
    : buildScopedUntypedNeighborhood({
        livePeople: input.livePeople,
        liveEvents: input.liveEvents,
        liveKinship: input.liveKinship,
        touchedPersonIds,
        touchedEventIds,
        patchEventIds,
      });

  const postPeopleMap = new Map<string, RawPerson>();
  for (let i = 0; i < prePeople.length; i += 1) {
    const person = prePeople[i];
    if (person === undefined) continue;
    postPeopleMap.set(person.id, person);
  }
  for (const { id: stagedId, raw: rawPerson } of stagedPeople) {
    const existing = postPeopleMap.get(stagedId);
    if (existing) {
      if (!existing.is_living) {
        postPeopleMap.set(stagedId, applyPersonFieldsForHygiene(existing, rawPerson));
      }
    } else {
      const created = toHygienePerson(rawPerson);
      if (created) {
        postPeopleMap.set(stagedId, created);
      }
    }
  }
  const updates = isPlainRecord(input.patch['person_updates']) ? input.patch['person_updates'] : null;
  if (updates) {
    const existingTarget = postPeopleMap.get(input.personId);
    if (existingTarget && !existingTarget.is_living) {
      postPeopleMap.set(input.personId, applyPersonFieldsForHygiene(existingTarget, updates));
    }
  }

  const postEventsMap = new Map<string, RawEvent>();
  for (let i = 0; i < preEvents.length; i += 1) {
    const event = preEvents[i];
    if (event === undefined) continue;
    postEventsMap.set(event.id, event);
  }
  for (const { id: evId, raw: rawEv, incomingParticipants } of stagedEvents) {
    const existing = postEventsMap.get(evId);
    if (existing) {
      const mergedParticipants = mergeHygieneParticipants(existing.participants, incomingParticipants);
      for (const participant of mergedParticipants) {
        touchedPersonIds.add(participant.person_id);
      }
      postEventsMap.set(evId, {
        ...existing,
        ...(typeof rawEv['title'] === 'string' ? { title: rawEv['title'] } : {}),
        ...(rawEv['edtf_date'] !== undefined ? { edtf_date: asString(rawEv['edtf_date']).trim() } : {}),
        ...(typeof rawEv['category'] === 'string' || rawEv['category'] === null
          ? { category: rawEv['category'] }
          : {}),
        participants: mergedParticipants,
      });
    } else {
      const created = toHygieneEvent(rawEv);
      if (created) {
        postEventsMap.set(evId, created);
      }
    }
  }
  for (const removedId of removeEventIds) {
    postEventsMap.delete(removedId);
  }

  let postKinship: readonly KinshipEdge[];
  if (removeKinshipEntries.length === 0 && stagedKinshipEdges.length === 0) {
    postKinship = preKinship;
  } else {
    const { remaining: kinshipAfterRemovals } = applyKinshipRemovals(
      preKinship,
      removeKinshipEntries,
      stagedKinshipEdges
    );
    const postKinshipMap = new Map<string, KinshipEdge>();
    for (let i = 0; i < kinshipAfterRemovals.length; i += 1) {
      const edge = kinshipAfterRemovals[i];
      if (edge === undefined) continue;
      postKinshipMap.set(`${edge.from}|${edge.to}|${edge.relation}`, edge);
    }
    for (const edge of stagedKinshipEdges) {
      const key = `${edge.from}|${edge.to}|${edge.relation}`;
      const existing = postKinshipMap.get(key);
      postKinshipMap.set(key, {
        ...(existing ?? edge),
        ...edge,
        family_xref: edge.family_xref !== undefined ? edge.family_xref : existing?.family_xref,
      });
    }
    postKinship = [...postKinshipMap.values()];
  }

  const preHygiene = analyzeTreeHygiene({
    people: prePeople,
    events: preEvents,
    kinship: preKinship,
  });
  const postHygiene = analyzeTreeHygiene({
    people: [...postPeopleMap.values()],
    events: [...postEventsMap.values()],
    kinship: postKinship,
  });

  return diffTreeHygieneWarnings({
    preWarnings: preHygiene.warnings,
    postWarnings: postHygiene.warnings,
    touchedPersonIds,
    touchedEventIds,
  });
}

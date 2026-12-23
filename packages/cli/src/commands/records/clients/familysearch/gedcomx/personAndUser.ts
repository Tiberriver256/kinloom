import { readNonEmptyString, readRecord, readRecordArray } from '../identifiers.js';
import { upsertSpouseSummary } from '../normalizerResultHelpers.js';
import { buildPersonWebUrl } from '../searchQuery.js';
import {
  FAMILYSEARCH_LIVING_WARNING,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchUserSummary,
  type FsPersonResult,
  type FsRelatedPerson,
  type FsSpouseSummary,
} from '../types.js';
import { extractFacts, extractVital, selectMostSpecificFactPlace } from './facts.js';
import { extractPersonGender, extractPersonName, extractResourceId } from './primitives.js';

export function isExplicitlySignedOutUserPayload(payload: unknown): boolean {
  const root = readRecord(payload);
  if (!root) {
    return false;
  }
  const data = readRecord(root['data']);
  for (const container of [root, data]) {
    if (!container) {
      continue;
    }
    if (
      container['authenticated'] === false ||
      container['loggedIn'] === false ||
      container['isLoggedIn'] === false
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeCurrentUser(payload: unknown): FamilySearchUserSummary {
  const root = readRecord(payload);
  if (!root) {
    return {};
  }
  const users = readRecordArray(root['users']);
  const data = readRecord(root['data']);
  const first = users[0] ?? readRecord(data?.['user']) ?? data ?? readRecord(root['user']) ?? root;
  const id =
    readNonEmptyString(first['id']) ??
    readNonEmptyString(first['cisId']) ??
    readNonEmptyString(first['treeUserId']) ??
    undefined;
  const contactName =
    readNonEmptyString(first['contactName']) ?? readNonEmptyString(first['displayName']) ?? undefined;
  const personId =
    readNonEmptyString(first['personId'])?.toUpperCase() ??
    readNonEmptyString(first['treePersonId'])?.toUpperCase() ??
    undefined;
  if (id || contactName || personId) {
    return {
      id,
      contact_name: contactName,
      person_id: personId,
    };
  }
  const persons = readRecordArray(root['persons']);
  const firstPerson = persons[0];
  if (firstPerson) {
    const display = readRecord(firstPerson['display']);
    return {
      id: undefined,
      contact_name:
        (display ? readNonEmptyString(display['name']) : null) ??
        readNonEmptyString(firstPerson['name']) ??
        undefined,
      person_id: readNonEmptyString(firstPerson['id'])?.toUpperCase() ?? undefined,
    };
  }
  return {};
}

function extractCoupleMarriage(rel: Record<string, unknown>): {
  readonly date: string | null;
  readonly place: string | null;
} {
  const facts = extractFacts(rel);
  const marriageFacts = facts.filter((fact) => fact.type.toLowerCase() === 'marriage');
  const date = marriageFacts.find((fact) => fact.date !== null)?.date ?? null;
  const place = selectMostSpecificFactPlace(marriageFacts);
  return { date, place };
}

export function normalizePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  if (persons.length === 0) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const relativeMetaByPid = new Map<
    string,
    { readonly name: string; readonly living: boolean | null; readonly lifespan: string | null }
  >();
  for (const p of persons) {
    const id = readNonEmptyString(p['id'])?.toUpperCase();
    if (id) {
      const pDisplay = readRecord(p['display']);
      relativeMetaByPid.set(id, {
        name: extractPersonName(p),
        living: typeof p['living'] === 'boolean' ? p['living'] : null,
        lifespan: pDisplay ? readNonEmptyString(pDisplay['lifespan']) : null,
      });
    }
  }

  const target = persons.find((p) => readNonEmptyString(p['id'])?.toUpperCase() === pid) ?? persons[0];
  if (!target) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const targetPid = readNonEmptyString(target['id'])?.toUpperCase() ?? pid;
  const display = readRecord(target['display']);
  const living = target['living'] === true;
  const facts = extractFacts(target);
  const birth = extractVital(target, facts, 'birth');
  const death = extractVital(target, facts, 'death');

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsSpouseSummary>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  const addRel = (
    map: Map<string, FsRelatedPerson>,
    relPid: string | null,
    relationship: 'parent' | 'child'
  ): void => {
    if (!relPid || relPid === targetPid || map.has(relPid)) {
      return;
    }
    const meta = relativeMetaByPid.get(relPid);
    map.set(relPid, {
      pid: relPid,
      name: meta?.name ?? null,
      relationship,
      living: meta?.living ?? null,
      lifespan: meta?.lifespan ?? null,
    });
  };

  const addSpouse = (
    relPid: string | null,
    marriage: { readonly date: string | null; readonly place: string | null }
  ): void => {
    if (!relPid || relPid === targetPid) {
      return;
    }
    const meta = relativeMetaByPid.get(relPid);
    upsertSpouseSummary(
      spousesMap,
      {
        pid: relPid,
        name: meta?.name ?? null,
        living: meta?.living ?? null,
        lifespan: meta?.lifespan ?? null,
      },
      marriage
    );
  };

  for (const rel of root ? readRecordArray(root['childAndParentsRelationships']) : []) {
    const childPid = extractResourceId(rel['child']);
    const parent1Pid = extractResourceId(rel['parent1']) ?? extractResourceId(rel['father']);
    const parent2Pid = extractResourceId(rel['parent2']) ?? extractResourceId(rel['mother']);
    if (childPid === targetPid) {
      addRel(parentsMap, parent1Pid, 'parent');
      addRel(parentsMap, parent2Pid, 'parent');
    }
    if (parent1Pid === targetPid || parent2Pid === targetPid) {
      addRel(childrenMap, childPid, 'child');
    }
  }

  for (const rel of root ? readRecordArray(root['relationships']) : []) {
    const type = (readNonEmptyString(rel['type']) ?? '').toLowerCase();
    const p1 = extractResourceId(rel['person1']);
    const p2 = extractResourceId(rel['person2']);
    if (type.includes('couple')) {
      const marriage = extractCoupleMarriage(rel);
      if (p1 === targetPid) addSpouse(p2, marriage);
      if (p2 === targetPid) addSpouse(p1, marriage);
    } else if (type.includes('parentchild')) {
      if (p2 === targetPid) addRel(parentsMap, p1, 'parent');
      if (p1 === targetPid) addRel(childrenMap, p2, 'child');
    }
  }

  return {
    ok: true,
    id: targetPid,
    pid: targetPid,
    name: extractPersonName(target),
    gender: extractPersonGender(target),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan: display ? readNonEmptyString(display['lifespan']) : null,
    birth,
    death,
    facts,
    parents: [...parentsMap.values()],
    spouses: [...spousesMap.values()],
    children: [...childrenMap.values()],
    url: buildPersonWebUrl(env, targetPid),
    transport,
  };
}

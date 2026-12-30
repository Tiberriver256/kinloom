import type { ArchiveBundle, Person } from '@kinloom/core';
import {
  type ArchivalTreeModel,
  findCollapsedUnionForPerson,
  isRedactedLivingPlaceholder,
} from '../archivalTreeModel.js';

export interface TreeKinshipPathHighlight {
  readonly people: readonly Person[];
  readonly personIds: ReadonlySet<string>;
  readonly hubUnionIds: ReadonlySet<string>;
  readonly busUnionIds: ReadonlySet<string>;
  readonly collapsedUnionIds: readonly string[];
  readonly hasPersonOutsideModel: boolean;
}

export function parseTreeKinshipPathParam(raw: string | null): readonly string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      tokens.push(trimmed);
    }
  }
  return tokens;
}

export function resolveTreeKinshipPath(params: {
  readonly tokens: readonly string[];
  readonly bundle: ArchiveBundle | null;
  readonly model: ArchivalTreeModel;
}): TreeKinshipPathHighlight | null {
  const { tokens, bundle, model } = params;
  if (!bundle || tokens.length < 2) {
    return null;
  }

  const byId = new Map<string, Person>();
  const bySlug = new Map<string, Person>();
  for (const person of bundle.people) {
    if (isRedactedLivingPlaceholder(person)) {
      continue;
    }
    byId.set(person.id, person);
    bySlug.set(person.slug, person);
  }

  const seenIds = new Set<string>();
  const people: Person[] = [];
  for (const token of tokens) {
    const person = byId.get(token) ?? bySlug.get(token);
    if (person && !seenIds.has(person.id)) {
      seenIds.add(person.id);
      people.push(person);
    }
  }

  if (people.length < 2) {
    return null;
  }

  const hubUnionIds = new Set<string>();
  const busUnionIds = new Set<string>();
  for (let i = 0; i < people.length - 1; i += 1) {
    const aId = people[i]?.id;
    const bId = people[i + 1]?.id;
    if (!aId || !bId) {
      continue;
    }
    for (const union of model.unions) {
      const aPartner = union.partnerIds.includes(aId);
      const bPartner = union.partnerIds.includes(bId);
      if (aPartner && bPartner) {
        hubUnionIds.add(union.id);
        continue;
      }
      if ((aPartner && union.allChildIds.includes(bId)) || (bPartner && union.allChildIds.includes(aId))) {
        hubUnionIds.add(union.id);
        busUnionIds.add(union.id);
      }
    }
  }

  const collapsedSet = new Set<string>();
  let hasPersonOutsideModel = false;
  for (const person of people) {
    if (!model.peopleById.has(person.id)) {
      hasPersonOutsideModel = true;
      continue;
    }
    const collapsedUnion = findCollapsedUnionForPerson(person.id, model);
    if (collapsedUnion) {
      collapsedSet.add(collapsedUnion.id);
    }
  }

  return {
    people,
    personIds: seenIds,
    hubUnionIds,
    busUnionIds,
    collapsedUnionIds: [...collapsedSet],
    hasPersonOutsideModel,
  };
}

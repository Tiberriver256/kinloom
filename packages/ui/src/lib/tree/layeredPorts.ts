import {
  ARCHIVAL_NODE_W,
  ARCHIVAL_SPOUSE_GAP,
  type ArchivalTreeModel,
  type TreeFamilyUnit,
} from './types.js';

export interface UnionPortSlot {
  readonly unionId: string;
  readonly slotIndex: number;
  readonly totalSlots: number;
  readonly relativeX: number;
  readonly normalizedOffset: number;
  readonly isCouple: boolean;
  readonly leftPartnerId: string;
  readonly rightPartnerId: string | null;
  readonly leftRelX: number;
  readonly rightRelX: number;
}

const PORT_COLLISION_STEP_PX = 16;

interface RawPortEntry {
  readonly unionId: string;
  readonly marriageOrder: number;
  relativeX: number;
  readonly isCouple: boolean;
  readonly leftPartnerId: string;
  readonly rightPartnerId: string | null;
  readonly leftRelX: number;
  readonly rightRelX: number;
}

const EMPTY_UNION_PORT_SLOTS: readonly UnionPortSlot[] = [];
const CARD_STRIDE = ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP;

function findMemberIndex(members: readonly string[], targetId: string): number {
  const len = members.length;
  if (len === 0) return -1;
  if (members[0] === targetId) return 0;
  if (len === 1) return -1;
  if (members[1] === targetId) return 1;
  if (len === 2) return -1;
  for (let i = 2; i < len; i += 1) {
    if (members[i] === targetId) return i;
  }
  return -1;
}

/**
 * Fast path for the overwhelmingly common single-union unit, returning the sole port slot
 * directly without wrapping it in a single-element array.
 */
export function resolveSingleUnitUnionPort(
  model: ArchivalTreeModel,
  unit: TreeFamilyUnit
): UnionPortSlot | null {
  const union = model.unionsById.get(unit.unionIds[0] as string);
  if (!union) {
    return null;
  }
  const members = unit.orderedMemberIds;
  const primaryIdx = findMemberIndex(members, union.primaryPartnerId);
  if (primaryIdx < 0) {
    return null;
  }
  const primaryX = primaryIdx * CARD_STRIDE;
  const secondaryId = union.secondaryPartnerId;
  const secondaryIdx = secondaryId ? findMemberIndex(members, secondaryId) : -1;

  if (secondaryId && secondaryIdx >= 0 && secondaryIdx !== primaryIdx) {
    const secondaryX = secondaryIdx * CARD_STRIDE;
    const isPrimaryLeft = primaryIdx < secondaryIdx;
    const leftPartnerId = isPrimaryLeft ? union.primaryPartnerId : secondaryId;
    const rightPartnerId = isPrimaryLeft ? secondaryId : union.primaryPartnerId;
    const leftRelX = (isPrimaryLeft ? primaryX : secondaryX) + ARCHIVAL_NODE_W;
    const rightRelX = isPrimaryLeft ? secondaryX : primaryX;

    let relativeX: number;
    if (Math.abs(secondaryIdx - primaryIdx) === 1) {
      relativeX = Math.round((leftRelX + rightRelX) / 2);
    } else if (secondaryIdx > primaryIdx) {
      relativeX = Math.round(secondaryX - ARCHIVAL_SPOUSE_GAP / 2);
    } else {
      relativeX = Math.round(secondaryX + ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP / 2);
    }

    return {
      unionId: union.id,
      slotIndex: 0,
      totalSlots: 1,
      relativeX,
      normalizedOffset: 0,
      isCouple: true,
      leftPartnerId,
      rightPartnerId,
      leftRelX,
      rightRelX,
    };
  }

  const centerX = Math.round(primaryX + ARCHIVAL_NODE_W / 2);
  return {
    unionId: union.id,
    slotIndex: 0,
    totalSlots: 1,
    relativeX: centerX,
    normalizedOffset: 0,
    isCouple: false,
    leftPartnerId: union.primaryPartnerId,
    rightPartnerId: null,
    leftRelX: centerX,
    rightRelX: centerX,
  };
}

/**
 * Computes deterministic left-to-right FIXED_ORDER marriage port slots for a family unit.
 * Adjacent couples sit at their shared midpoint; 3+ marriage hubs place each additional union
 * in the inter-card gap immediately beside that spouse so outgoing stems never pass through
 * an intermediate spouse card and never cross immediately below a shared parent.
 */
export function resolveUnitUnionPorts(
  model: ArchivalTreeModel,
  unit: TreeFamilyUnit
): readonly UnionPortSlot[] {
  const unionCount = unit.unionIds.length;
  if (unionCount === 0) {
    return EMPTY_UNION_PORT_SLOTS;
  }

  if (unionCount === 1) {
    const single = resolveSingleUnitUnionPort(model, unit);
    return single ? [single] : EMPTY_UNION_PORT_SLOTS;
  }

  const rawEntries: RawPortEntry[] = [];
  const members = unit.orderedMemberIds;

  for (let uIdx = 0; uIdx < unionCount; uIdx += 1) {
    const union = model.unionsById.get(unit.unionIds[uIdx] as string);
    if (!union) {
      continue;
    }
    const primaryIdx = findMemberIndex(members, union.primaryPartnerId);
    if (primaryIdx < 0) {
      continue;
    }
    const primaryX = primaryIdx * CARD_STRIDE;
    const secondaryId = union.secondaryPartnerId;
    const secondaryIdx = secondaryId ? findMemberIndex(members, secondaryId) : -1;

    if (secondaryId && secondaryIdx >= 0 && secondaryIdx !== primaryIdx) {
      const secondaryX = secondaryIdx * CARD_STRIDE;
      const isPrimaryLeft = primaryIdx < secondaryIdx;
      const leftPartnerId = isPrimaryLeft ? union.primaryPartnerId : secondaryId;
      const rightPartnerId = isPrimaryLeft ? secondaryId : union.primaryPartnerId;
      const leftRelX = Math.min(primaryX, secondaryX) + ARCHIVAL_NODE_W;
      const rightRelX = Math.max(primaryX, secondaryX);

      let relativeX: number;
      if (Math.abs(secondaryIdx - primaryIdx) === 1) {
        relativeX = Math.round((leftRelX + rightRelX) / 2);
      } else if (secondaryIdx > primaryIdx) {
        relativeX = Math.round(secondaryX - ARCHIVAL_SPOUSE_GAP / 2);
      } else {
        relativeX = Math.round(secondaryX + ARCHIVAL_NODE_W + ARCHIVAL_SPOUSE_GAP / 2);
      }

      rawEntries.push({
        unionId: union.id,
        marriageOrder: union.marriageOrder,
        relativeX,
        isCouple: true,
        leftPartnerId,
        rightPartnerId,
        leftRelX,
        rightRelX,
      });
    } else {
      const centerX = Math.round(primaryX + ARCHIVAL_NODE_W / 2);
      rawEntries.push({
        unionId: union.id,
        marriageOrder: union.marriageOrder,
        relativeX: centerX,
        isCouple: false,
        leftPartnerId: union.primaryPartnerId,
        rightPartnerId: null,
        leftRelX: centerX,
        rightRelX: centerX,
      });
    }
  }

  rawEntries.sort((a, b) => {
    if (a.relativeX !== b.relativeX) {
      return a.relativeX - b.relativeX;
    }
    if (a.marriageOrder !== b.marriageOrder) {
      return a.marriageOrder - b.marriageOrder;
    }
    return a.unionId.localeCompare(b.unionId);
  });

  // Separate any coincident port X positions symmetrically so stems stay distinct.
  let runStart = 0;
  while (runStart < rawEntries.length) {
    const startEntry = rawEntries[runStart];
    if (!startEntry) {
      break;
    }
    let runEnd = runStart + 1;
    while (runEnd < rawEntries.length && rawEntries[runEnd]?.relativeX === startEntry.relativeX) {
      runEnd += 1;
    }
    const runLen = runEnd - runStart;
    if (runLen > 1) {
      const baseCenter = startEntry.relativeX;
      const halfSpan = ((runLen - 1) * PORT_COLLISION_STEP_PX) / 2;
      for (let k = 0; k < runLen; k += 1) {
        const target = rawEntries[runStart + k];
        if (target) {
          target.relativeX = Math.round(baseCenter - halfSpan + k * PORT_COLLISION_STEP_PX);
        }
      }
    }
    runStart = runEnd;
  }

  const totalSlots = rawEntries.length;
  const slots: UnionPortSlot[] = rawEntries.map((entry, i) => {
    const normalizedOffset = totalSlots <= 1 ? 0 : (i / (totalSlots - 1) - 0.5) * 0.8;
    return {
      unionId: entry.unionId,
      slotIndex: i,
      totalSlots,
      relativeX: entry.relativeX,
      normalizedOffset,
      isCouple: entry.isCouple,
      leftPartnerId: entry.leftPartnerId,
      rightPartnerId: entry.rightPartnerId,
      leftRelX: entry.leftRelX,
      rightRelX: entry.rightRelX,
    };
  });
  return slots;
}

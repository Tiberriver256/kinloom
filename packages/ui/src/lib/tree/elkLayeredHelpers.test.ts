import type { KinshipEdge, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { buildArchivalTreeModel, computeArchivalDiagramLayout } from '../archivalTreeModel.js';
import { assignBrandesKopfX, minItemSeparation } from './brandesKopf.js';
import {
  assignBusTracksWithConstraintGraph,
  BUS_LANE_SPACING,
  type BusConstraintInput,
  countBusOrderCrossings,
} from './busConstraintRouting.js';
import {
  buildLayeredGraphWithDummyChannels,
  DUMMY_CHANNEL_WIDTH,
  DUMMY_TO_DUMMY_GAP,
  DUMMY_TO_UNIT_GAP,
  type LayeredGraph,
  type LayerItem,
  minimizeLayeredCrossings,
} from './layeredChannels.js';
import { resolveUnitUnionPorts } from './layeredPorts.js';
import { ARCHIVAL_UNIT_GAP, type TreeFamilyUnit } from './types.js';

function must<T>(val: T | undefined, label = 'value'): T {
  if (val === undefined) throw new Error(`Expected ${label}`);
  return val;
}

function makePerson(
  id: string,
  fullName: string,
  birthYear: number,
  lineageGroup: Person['lineage_group'] = 'collateral'
): Person {
  const parts = fullName.split(' ');
  return {
    id,
    slug: id.replaceAll('_', '-'),
    full_name: fullName,
    given_name: parts[0] ?? fullName,
    surname: parts.at(-1) ?? '',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: lineageGroup,
    branch: 'alder_line',
    birth_edtf: String(birthYear),
    death_edtf: String(birthYear + 68),
    birth_year: birthYear,
    death_year: birthYear + 68,
    portrait_url: null,
    event_count: 1,
    primary_place_id: null,
  };
}

describe('elk.layered pure TypeScript port helpers (#83)', () => {
  it('assigns deterministic strictly ordered left-to-right ports on 2-marriage, 3-marriage, and coincident single-parent hubs', () => {
    const people: Person[] = [
      makePerson('p_anchor', 'Arthur Alder', 1780, 'pivot_ancestor'),
      makePerson('p_sp1', 'Clara Mercer', 1782, 'ancestor'),
      makePerson('p_sp2', 'Beatrice Vance', 1790, 'descendant_spouse'),
      makePerson('p_sp3', 'Dorothea Hale', 1798, 'descendant_spouse'),
      makePerson('p_c1', 'ChildOne Alder', 1805, 'descendant'),
      makePerson('p_c2', 'ChildTwo Alder', 1814, 'collateral'),
      makePerson('p_c3', 'ChildThree Alder', 1822, 'collateral'),
    ];
    const kinship: KinshipEdge[] = [
      { from: 'p_anchor', to: 'p_sp1', relation: 'spouse' },
      { from: 'p_anchor', to: 'p_sp2', relation: 'spouse' },
      { from: 'p_anchor', to: 'p_sp3', relation: 'spouse' },
      { from: 'p_anchor', to: 'p_c1', relation: 'parent' },
      { from: 'p_sp1', to: 'p_c1', relation: 'parent' },
      { from: 'p_anchor', to: 'p_c2', relation: 'parent' },
      { from: 'p_sp2', to: 'p_c2', relation: 'parent' },
      { from: 'p_anchor', to: 'p_c3', relation: 'parent' },
      { from: 'p_sp3', to: 'p_c3', relation: 'parent' },
    ];
    const model = buildArchivalTreeModel({ people, kinship, mode: 'full' });
    const unit = must(model.generations[0]?.units[0]);
    const ports = resolveUnitUnionPorts(model, unit);
    expect(ports).toHaveLength(3);
    expect(must(ports[0]).relativeX).toBeLessThan(must(ports[1]).relativeX);
    expect(must(ports[1]).relativeX).toBeLessThan(must(ports[2]).relativeX);
    expect(must(ports[0]).normalizedOffset).toBeLessThan(must(ports[1]).normalizedOffset);
    expect(must(ports[1]).normalizedOffset).toBeLessThan(must(ports[2]).normalizedOffset);

    const layout = computeArchivalDiagramLayout(model);
    const hubs = layout.hubs.toSorted((a, b) => a.x - b.x);
    expect(hubs).toHaveLength(3);
    expect(must(hubs[0]).x).toBeLessThan(must(hubs[1]).x);
    expect(must(hubs[1]).x).toBeLessThan(must(hubs[2]).x);

    // Child subtrees align left-to-right matching marriage port order (zero immediate stem crossings).
    const c1 = layout.byId.get('p_c1')!;
    const c2 = layout.byId.get('p_c2')!;
    const c3 = layout.byId.get('p_c3')!;
    expect(c1.x).toBeLessThan(c2.x);
    expect(c2.x).toBeLessThan(c3.x);

    // Non-adjacent spouse positioned to the left of primary (secondaryIdx < primaryIdx - 1) and empty union unit.
    const reversedUnit: TreeFamilyUnit = {
      id: 'rev',
      gen: 0,
      anchorId: 'p_anchor',
      orderedMemberIds: ['p_sp3', 'p_sp2', 'p_sp1', 'p_anchor'],
      unionIds: unit.unionIds,
      isDirect: true,
    };
    const revPorts = resolveUnitUnionPorts(model, reversedUnit);
    expect(revPorts).toHaveLength(3);
    expect(must(revPorts[0]).relativeX).toBeLessThan(must(revPorts[1]).relativeX);
    expect(must(revPorts[1]).relativeX).toBeLessThan(must(revPorts[2]).relativeX);

    const emptyUnit: TreeFamilyUnit = {
      id: 'empty',
      gen: 0,
      anchorId: 'p_anchor',
      orderedMemberIds: ['p_anchor'],
      unionIds: [],
      isDirect: false,
    };
    expect(resolveUnitUnionPorts(model, emptyUnit)).toEqual([]);

    // Coincident ports on a single member (including equal marriageOrder unionId tie-break) get symmetrically separated.
    const syntheticSingleUnionsModel = {
      ...model,
      unionsById: new Map([
        ['u2', { ...must(model.unions[0]), id: 'u2', secondaryPartnerId: null, marriageOrder: 1 }],
        ['u1', { ...must(model.unions[0]), id: 'u1', secondaryPartnerId: null, marriageOrder: 1 }],
        ['u3', { ...must(model.unions[0]), id: 'u3', secondaryPartnerId: null, marriageOrder: 2 }],
      ]),
    };
    const coincidentPorts = resolveUnitUnionPorts(syntheticSingleUnionsModel, {
      id: 'coinc',
      gen: 0,
      anchorId: 'p_anchor',
      orderedMemberIds: ['p_anchor'],
      unionIds: ['u2', 'u1', 'u3'],
      isDirect: false,
    });
    expect(coincidentPorts).toHaveLength(3);
    expect(coincidentPorts.map((p) => p.unionId)).toEqual(['u1', 'u2', 'u3']);
    expect(must(coincidentPorts[1]).relativeX - must(coincidentPorts[0]).relativeX).toBe(16);
    expect(must(coincidentPorts[2]).relativeX - must(coincidentPorts[1]).relativeX).toBe(16);
  });

  it('inserts multi-generation dummy channels and resolves Type-1 conflicts cleanly in Brandes-Kopf', () => {
    const unitStub: TreeFamilyUnit = {
      id: 'u',
      gen: 0,
      anchorId: 'a',
      orderedMemberIds: ['a'],
      unionIds: [],
      isDirect: false,
    };
    const mkUnit = (id: string, layerIndex: number): LayerItem => ({
      kind: 'unit',
      id,
      layerIndex,
      unit: { ...unitStub, id, gen: layerIndex },
      width: 196,
      memberOffsetX: 0,
    });
    const mkDummy = (id: string, layerIndex: number): LayerItem => ({
      kind: 'dummy',
      id,
      layerIndex,
      width: DUMMY_CHANNEL_WIDTH,
      unionId: 'u_long',
      childId: 'c_long',
      sourceUnitId: 'u0a',
      targetUnitId: 'u3b',
    });

    expect(minItemSeparation(mkDummy('d1', 1), mkDummy('d2', 1))).toBe(DUMMY_TO_DUMMY_GAP);
    expect(minItemSeparation(mkDummy('d1', 1), mkUnit('u1', 1))).toBe(DUMMY_TO_UNIT_GAP);
    expect(minItemSeparation(mkUnit('u1', 1), mkUnit('u2', 1))).toBe(ARCHIVAL_UNIT_GAP);

    // Graph with inner dummy segment (d1 -> d2) crossed by a non-inner edge (u1b -> u2a), exercising Type-1 conflict marking.
    const graph: LayeredGraph = {
      layers: [
        [mkUnit('u0a', 0), mkUnit('u0b', 0)],
        [mkDummy('d1', 1), mkUnit('u1a', 1), mkUnit('u1b', 1)],
        [mkUnit('u2a', 2), mkDummy('d2', 2), mkUnit('u2b', 2)],
        [mkUnit('u3a', 3), mkUnit('u3b', 3)],
      ],
      edges: [
        {
          sourceId: 'u0a',
          targetId: 'd1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 12,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'd1',
          targetId: 'd2',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 12,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: true,
          isDirect: true,
        },
        {
          sourceId: 'u1b',
          targetId: 'u2a',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'd2',
          targetId: 'u3b',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u0b',
          targetId: 'u1a',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'u1a',
          targetId: 'u2b',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'u2a',
          targetId: 'u3a',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const rawCoords = assignBrandesKopfX(graph, 148);
    expect(rawCoords.size).toBe(10);
    // Inner segment d1 -> d2 aligns vertically with zero horizontal drift.
    expect(rawCoords.get('d1')).toBe(rawCoords.get('d2'));

    const minimized = minimizeLayeredCrossings(graph);
    const minCoords = assignBrandesKopfX(minimized, 148);
    for (const layer of minimized.layers) {
      for (let i = 1; i < layer.length; i += 1) {
        const prev = layer[i - 1];
        const cur = layer[i];
        if (!prev || !cur) continue;
        expect(must(minCoords.get(cur.id))).toBeGreaterThanOrEqual(
          must(minCoords.get(prev.id)) + prev.width + minItemSeparation(prev, cur)
        );
      }
    }

    // Empty graph edge cases
    const emptyGraph: LayeredGraph = {
      layers: [],
      edges: [],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    expect(minimizeLayeredCrossings(emptyGraph)).toBe(emptyGraph);
    expect(assignBrandesKopfX(emptyGraph, 148).size).toBe(0);

    // End-to-end multi-gen dummy channel build check (G0 -> G3)
    const spanPeople: Person[] = [
      makePerson('s0', 'Root Alder', 1750, 'pivot_ancestor'),
      makePerson('s1', 'GenOne Alder', 1780, 'collateral'),
      makePerson('s2', 'GenTwo Alder', 1810, 'collateral'),
      makePerson('s3', 'GenThree Alder', 1840, 'descendant'),
    ];
    const spanKinship: KinshipEdge[] = [
      { from: 's0', to: 's1', relation: 'parent' },
      { from: 's1', to: 's2', relation: 'parent' },
      { from: 's0', to: 's3', relation: 'parent' },
      { from: 's2', to: 's3', relation: 'parent' },
    ];
    const spanModel = buildArchivalTreeModel({ people: spanPeople, kinship: spanKinship, mode: 'full' });
    const layered = buildLayeredGraphWithDummyChannels(spanModel, () => ({ width: 196, memberOffsetX: 0 }));
    expect(layered.dummyChainsByEdgeKey.size).toBe(1);
    const [chain] = layered.dummyChainsByEdgeKey.values();
    expect(chain).toHaveLength(2);
    expect(must(chain).map((e) => e.layerIndex)).toEqual([1, 2]);
  });

  it('breaks cycles cleanly in the vertical constraint graph and preserves >= 14px bus spacing', () => {
    expect(assignBusTracksWithConstraintGraph([])).toEqual([]);
    expect(
      assignBusTracksWithConstraintGraph([
        { id: 'only', hubX: 100, dropXs: [100], railMinX: 100, railMaxX: 100 },
      ])
    ).toEqual([{ id: 'only', trackIndex: 0 }]);

    // Directed 3-cycle in the vertical constraint graph: B -> A (w=3), C -> B (w=2), A -> C (w=1)
    const cyclicBuses: BusConstraintInput[] = [
      { id: 'bus_a', hubX: 100, dropXs: [250, 260], railMinX: 100, railMaxX: 260 },
      { id: 'bus_b', hubX: 200, dropXs: [450, 460], railMinX: 200, railMaxX: 460 },
      { id: 'bus_c', hubX: 550, dropXs: [150, 160, 170], railMinX: 150, railMaxX: 550 },
    ];
    expect(countBusOrderCrossings(must(cyclicBuses[1]), must(cyclicBuses[0]))).toBeLessThan(
      countBusOrderCrossings(must(cyclicBuses[0]), must(cyclicBuses[1]))
    );
    expect(countBusOrderCrossings(must(cyclicBuses[2]), must(cyclicBuses[1]))).toBeLessThan(
      countBusOrderCrossings(must(cyclicBuses[1]), must(cyclicBuses[2]))
    );
    expect(countBusOrderCrossings(must(cyclicBuses[0]), must(cyclicBuses[2]))).toBeLessThan(
      countBusOrderCrossings(must(cyclicBuses[2]), must(cyclicBuses[0]))
    );

    const assigned = assignBusTracksWithConstraintGraph(cyclicBuses);
    expect(assigned).toHaveLength(3);
    expect(assigned.map((a) => a.trackIndex)).toEqual([0, 1, 2]);
    expect(new Set(assigned.map((a) => a.id)).size).toBe(3);
    expect(BUS_LANE_SPACING).toBe(14);

    // Tied inWeight 3-cycle exercises net-weight and span/hub tie-breakers cleanly.
    const symmetricCycle: BusConstraintInput[] = [
      { id: 'sym_a', hubX: 100, dropXs: [250, 260], railMinX: 100, railMaxX: 260 },
      { id: 'sym_b', hubX: 200, dropXs: [450, 460], railMinX: 200, railMaxX: 460 },
      { id: 'sym_c', hubX: 550, dropXs: [150, 160, 170, 180], railMinX: 150, railMaxX: 550 },
      { id: 'sym_d', hubX: 200, dropXs: [450, 460], railMinX: 200, railMaxX: 460 },
    ];
    const symAssigned = assignBusTracksWithConstraintGraph(symmetricCycle);
    expect(symAssigned).toHaveLength(4);
    expect(symAssigned.map((a) => a.trackIndex)).toEqual([0, 1, 2, 3]);

    // Equal-inWeight cycles exercising net-weight selection, tie-breaker selection, and post-cycle adjacent swap polish.
    const netWeightAndPolishCycle: BusConstraintInput[] = [
      { id: 'b0', hubX: 20, dropXs: [70, 70, 40], railMinX: 20, railMaxX: 70 },
      { id: 'b1', hubX: 30, dropXs: [40, 80, 70], railMinX: 30, railMaxX: 80 },
      { id: 'b2', hubX: 100, dropXs: [40], railMinX: 40, railMaxX: 100 },
      { id: 'b3', hubX: 70, dropXs: [40], railMinX: 40, railMaxX: 70 },
    ];
    const netAssigned = assignBusTracksWithConstraintGraph(netWeightAndPolishCycle);
    expect(netAssigned).toHaveLength(4);
    expect(netAssigned.map((a) => a.trackIndex)).toEqual([0, 1, 2, 3]);

    const tieBreakCycle: BusConstraintInput[] = [
      { id: 'tb0', hubX: 20, dropXs: [40], railMinX: 20, railMaxX: 40 },
      { id: 'tb1', hubX: 30, dropXs: [0, 50, 70], railMinX: 0, railMaxX: 70 },
      { id: 'tb2', hubX: 10, dropXs: [100, 80, 30], railMinX: 10, railMaxX: 100 },
      { id: 'tb3', hubX: 100, dropXs: [60, 30, 80], railMinX: 30, railMaxX: 100 },
    ];
    const tbAssigned = assignBusTracksWithConstraintGraph(tieBreakCycle);
    expect(tbAssigned).toHaveLength(4);
    expect(tbAssigned.map((a) => a.trackIndex)).toEqual([0, 1, 2, 3]);
  });

  it('handles dangling edges, empty middle layers, wide >64-item sifting layers, and multi-gen obstacle-avoiding child drops', () => {
    const unitStub: TreeFamilyUnit = {
      id: 'u',
      gen: 0,
      anchorId: 'a',
      orderedMemberIds: ['a'],
      unionIds: [],
      isDirect: false,
    };
    const mkUnit = (id: string, layerIndex: number): LayerItem => ({
      kind: 'unit',
      id,
      layerIndex,
      unit: { ...unitStub, id, gen: layerIndex },
      width: 196,
      memberOffsetX: 0,
    });

    // Dangling edges and an empty intermediate layer are safely ignored in crossing minimization & Brandes-Kopf.
    const sparseGraph: LayeredGraph = {
      layers: [[mkUnit('top_0', 0)], [], [mkUnit('bot_0', 2)]],
      edges: [
        {
          sourceId: 'missing_src',
          targetId: 'bot_0',
          sourceLayer: 0,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    const sparseMin = minimizeLayeredCrossings(sparseGraph);
    expect(sparseMin.layers).toHaveLength(3);
    expect(assignBrandesKopfX(sparseMin, 148).size).toBe(2);

    // Wide layer (> 64 items) with crossing edges exercises incremental sifting buffer expansion & non-adjacent moves.
    const wideTop: LayerItem[] = [];
    const wideMid: LayerItem[] = [];
    const wideBot: LayerItem[] = [];
    const wideEdges: LayeredGraph['edges'][number][] = [];
    for (let i = 0; i < 66; i += 1) {
      wideTop.push(mkUnit(`wt_${i}`, 0));
      wideMid.push(mkUnit(`wm_${i}`, 1));
      wideBot.push(mkUnit(`wb_${i}`, 2));
    }
    // Reverse connections on a subset so sifting must relocate nodes across multiple slots to reduce crossings.
    for (let i = 0; i < 12; i += 1) {
      const targetIdx = 11 - i;
      wideEdges.push(
        {
          sourceId: `wt_${i}`,
          targetId: `wm_${targetIdx}`,
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: `wm_${targetIdx}`,
          targetId: `wb_${i}`,
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        }
      );
    }
    const wideGraph: LayeredGraph = {
      layers: [wideTop, wideMid, wideBot],
      edges: wideEdges,
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };
    const wideMin = minimizeLayeredCrossings(wideGraph);
    expect(wideMin.layers[1]).toHaveLength(66);
    const wideCoords = assignBrandesKopfX(wideMin, 148);
    expect(wideCoords.size).toBe(198);

    // Multi-generation family with several children in G1 and G2 where G0->G2 skips G1, routing drops cleanly around cards.
    const multiGenPeople: Person[] = [
      makePerson('mg_root', 'Root Alder', 1740, 'pivot_ancestor'),
      makePerson('mg_sp', 'Spouse Mercer', 1744, 'ancestor'),
      makePerson('mg_g1a', 'First Child', 1768, 'collateral'),
      makePerson('mg_g1b', 'Second Child', 1770, 'collateral'),
      makePerson('mg_g1c', 'Third Child', 1772, 'collateral'),
      makePerson('mg_g2a', 'Grandchild A', 1796, 'descendant'),
      makePerson('mg_g2b', 'Grandchild B', 1799, 'descendant'),
      makePerson('mg_g3a', 'GreatGrandchild', 1826, 'descendant'),
    ];
    const multiGenKinship: KinshipEdge[] = [
      { from: 'mg_root', to: 'mg_sp', relation: 'spouse' },
      { from: 'mg_root', to: 'mg_g1a', relation: 'parent' },
      { from: 'mg_sp', to: 'mg_g1a', relation: 'parent' },
      { from: 'mg_root', to: 'mg_g1b', relation: 'parent' },
      { from: 'mg_sp', to: 'mg_g1b', relation: 'parent' },
      { from: 'mg_root', to: 'mg_g1c', relation: 'parent' },
      { from: 'mg_sp', to: 'mg_g1c', relation: 'parent' },
      { from: 'mg_g1a', to: 'mg_g2a', relation: 'parent' },
      { from: 'mg_g1b', to: 'mg_g2b', relation: 'parent' },
      { from: 'mg_g2b', to: 'mg_g3a', relation: 'parent' },
      // Cross-generation link from root union directly to G3 descendant.
      { from: 'mg_root', to: 'mg_g3a', relation: 'parent' },
    ];
    const multiGenModel = buildArchivalTreeModel({
      people: multiGenPeople,
      kinship: multiGenKinship,
      mode: 'full',
    });
    const multiGenLayout = computeArchivalDiagramLayout(multiGenModel);
    expect(multiGenLayout.nodes).toHaveLength(multiGenPeople.length);
    expect(multiGenLayout.buses.length).toBeGreaterThanOrEqual(2);
    for (const bus of multiGenLayout.buses) {
      for (const drop of bus.childDrops) {
        expect(drop.points.length).toBeGreaterThanOrEqual(2);
        for (const pt of drop.points) {
          expect(Number.isFinite(pt.x)).toBe(true);
          expect(Number.isFinite(pt.y)).toBe(true);
        }
      }
    }
  });

  it('preserves deterministic parity for multi-generation dummies, Type-1 conflicts, mirrored multi-edge ties, and sifting span ties', () => {
    const unitStub: TreeFamilyUnit = {
      id: 'u',
      gen: 0,
      anchorId: 'a',
      orderedMemberIds: ['a'],
      unionIds: [],
      isDirect: false,
    };
    const mkUnit = (id: string, layerIndex: number, width = 196): LayerItem => ({
      kind: 'unit',
      id,
      layerIndex,
      unit: { ...unitStub, id, gen: layerIndex },
      width,
      memberOffsetX: 0,
    });
    const mkDummy = (id: string, layerIndex: number): LayerItem => ({
      kind: 'dummy',
      id,
      layerIndex,
      width: DUMMY_CHANNEL_WIDTH,
      unionId: 'u_span',
      childId: 'c_span',
      sourceUnitId: 'u0_a',
      targetUnitId: 'u3_b',
    });

    // Sifting tie-breaking + zero-degree nodes: m_tie has equal crossings across multiple slots
    // and must settle deterministically by normalized span alongside zero-degree placeholders.
    const siftTieGraph: LayeredGraph = {
      layers: [
        [mkUnit('t0', 0), mkUnit('t1', 0), mkUnit('t2', 0), mkUnit('t3', 0)],
        [mkUnit('m_iso0', 1), mkUnit('m_a', 1), mkUnit('m_tie', 1), mkUnit('m_iso1', 1), mkUnit('m_b', 1)],
        [mkUnit('b0', 2), mkUnit('b1', 2), mkUnit('b2', 2), mkUnit('b3', 2)],
      ],
      edges: [
        {
          sourceId: 't0',
          targetId: 'm_a',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 't3',
          targetId: 'm_b',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 't2',
          targetId: 'm_tie',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'm_a',
          targetId: 'b0',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'm_tie',
          targetId: 'b2',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'm_b',
          targetId: 'b3',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const siftFirst = minimizeLayeredCrossings(siftTieGraph);
    const siftSecond = minimizeLayeredCrossings(siftTieGraph);
    expect(siftFirst.layers.map((row) => row.map((item) => item.id))).toEqual(
      siftSecond.layers.map((row) => row.map((item) => item.id))
    );
    // m_tie sits between m_a and m_b with zero crossings and closer to its layer-2/layer-0 neighbors.
    const midIds = must(siftFirst.layers[1]).map((item) => item.id);
    expect(midIds.indexOf('m_a')).toBeLessThan(midIds.indexOf('m_tie'));
    expect(midIds.indexOf('m_tie')).toBeLessThan(midIds.indexOf('m_b'));

    // Multi-generation dummy inner segment + Type-1 conflict + multi-edges with identical
    // (neighborIdx, neighborPortX) but distinct selfPortX to exercise mirrored BK tie-break order.
    const bkParityGraph: LayeredGraph = {
      layers: [
        [mkUnit('u0_a', 0, 220), mkUnit('u0_b', 0, 196)],
        [mkDummy('d1', 1), mkUnit('u1_multi', 1, 260), mkUnit('u1_cross', 1, 196)],
        [mkUnit('u2_left', 2, 196), mkDummy('d2', 2), mkUnit('u2_right', 2, 220)],
        [mkUnit('u3_a', 3, 196), mkUnit('u3_b', 3, 196)],
      ],
      edges: [
        {
          sourceId: 'u0_a',
          targetId: 'd1',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 110,
          targetPortOffsetX: 12,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        // Two multi-edges from u0_b (same neighborPortX=98) to distinct ports on u1_multi.
        {
          sourceId: 'u0_b',
          targetId: 'u1_multi',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 60,
          sourcePortNorm: 0,
          targetPortNorm: -0.25,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'u0_b',
          targetId: 'u1_multi',
          sourceLayer: 0,
          targetLayer: 1,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 200,
          sourcePortNorm: 0,
          targetPortNorm: 0.25,
          isInnerSegment: false,
          isDirect: false,
        },
        // Inner dummy segment crossed by non-inner edge u1_cross -> u2_left (Type-1 conflict).
        {
          sourceId: 'd1',
          targetId: 'd2',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 12,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: true,
          isDirect: true,
        },
        {
          sourceId: 'u1_cross',
          targetId: 'u2_left',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'u1_multi',
          targetId: 'u2_right',
          sourceLayer: 1,
          targetLayer: 2,
          sourcePortOffsetX: 130,
          targetPortOffsetX: 110,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
        {
          sourceId: 'd2',
          targetId: 'u3_b',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 12,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: true,
        },
        {
          sourceId: 'u2_left',
          targetId: 'u3_a',
          sourceLayer: 2,
          targetLayer: 3,
          sourcePortOffsetX: 98,
          targetPortOffsetX: 98,
          sourcePortNorm: 0,
          targetPortNorm: 0,
          isInnerSegment: false,
          isDirect: false,
        },
      ],
      dummyChainsByEdgeKey: new Map(),
      portsByUnitId: new Map(),
    };

    const coordsA = assignBrandesKopfX(bkParityGraph, 148);
    const coordsB = assignBrandesKopfX(bkParityGraph, 148);
    expect(Array.from(coordsA.entries())).toEqual(Array.from(coordsB.entries()));
    // Inner segment aligns vertically with zero drift despite Type-1 conflict.
    expect(coordsA.get('d1')).toBe(coordsA.get('d2'));
    for (const layer of bkParityGraph.layers) {
      for (let i = 1; i < layer.length; i += 1) {
        const prev = must(layer[i - 1]);
        const cur = must(layer[i]);
        expect(must(coordsA.get(cur.id))).toBeGreaterThanOrEqual(
          must(coordsA.get(prev.id)) + prev.width + minItemSeparation(prev, cur)
        );
      }
    }
  });

  it('straightens multi-rank dummy corridors over child targets, compacts twin ancestor towers, untangles multi-marriage children, and orients couples toward parents', () => {
    const mkP = (id: string, given: string, surname: string, sex: 'M' | 'F', birth: number): Person =>
      ({
        id,
        slug: id,
        full_name: `${given} ${surname}`,
        given_name: given,
        surname,
        alt_names: [],
        sex,
        is_living: false,
        birth_year: birth,
        birth_edtf: String(birth),
        death_year: birth + 70,
        death_edtf: String(birth + 70),
        lineage_group: 'ancestor',
        portrait_url: null,
      }) as unknown as Person;

    // 1. Multi-marriage anchor (Clara Mercer + Henry Alder + Nora Vance) with interleaved input children
    const peopleMulti: Person[] = [
      mkP('alder_anchor', 'Henry', 'Alder', 'M', 1820),
      mkP('mercer_sp1', 'Clara', 'Mercer', 'F', 1822),
      mkP('vance_sp2', 'Nora', 'Vance', 'F', 1830),
      // Deliberately interleave children from Marriage 1 and Marriage 2 by birth year / order
      mkP('c_m2_a', 'Bram', 'Alder', 'M', 1850),
      mkP('c_m1_a', 'Alice', 'Alder', 'F', 1844),
      mkP('c_m2_b', 'Cora', 'Alder', 'F', 1854),
      mkP('c_m1_b', 'Arthur', 'Alder', 'M', 1846),
      mkP('c_m2_c', 'Dean', 'Alder', 'M', 1858),
      mkP('c_m1_c', 'Edith', 'Alder', 'F', 1848),
      // Give each child a leaf descendant so single-layer sifting alone would deadlock
      mkP('gc_m1_a', 'Owen', 'Alder', 'M', 1872),
      mkP('gc_m2_a', 'Ruth', 'Alder', 'F', 1878),
    ];
    const kinshipMulti: KinshipEdge[] = [
      { from: 'alder_anchor', to: 'mercer_sp1', relation: 'spouse' },
      { from: 'alder_anchor', to: 'vance_sp2', relation: 'spouse' },
      ...['c_m1_a', 'c_m1_b', 'c_m1_c'].flatMap((cid) => [
        { from: 'alder_anchor', to: cid, relation: 'parent' as const },
        { from: 'mercer_sp1', to: cid, relation: 'parent' as const },
      ]),
      ...['c_m2_a', 'c_m2_b', 'c_m2_c'].flatMap((cid) => [
        { from: 'alder_anchor', to: cid, relation: 'parent' as const },
        { from: 'vance_sp2', to: cid, relation: 'parent' as const },
      ]),
      { from: 'c_m1_a', to: 'gc_m1_a', relation: 'parent' },
      { from: 'c_m2_a', to: 'gc_m2_a', relation: 'parent' },
    ];
    const multiModel = buildArchivalTreeModel({
      people: peopleMulti,
      kinship: kinshipMulti,
      branchFilter: null,
      mode: 'full',
    });
    const multiLayout = computeArchivalDiagramLayout(multiModel);
    const m1MaxX = Math.max(...['c_m1_a', 'c_m1_b', 'c_m1_c'].map((id) => must(multiLayout.byId.get(id)).x));
    const m2MinX = Math.min(...['c_m2_a', 'c_m2_b', 'c_m2_c'].map((id) => must(multiLayout.byId.get(id)).x));
    // Marriage 1 children sit strictly left of Marriage 2 children with zero interleaved crossings.
    expect(m1MaxX).toBeLessThan(m2MinX);

    // 2. Twin upper ancestor towers (Alder + Thorne) merging above a wide 12-child descendant row + multi-gen dummy drop
    const peopleTowers: Person[] = [
      // Tower A (Alder): 4 gens tall
      mkP('tA_g0', 'Thomas', 'Alder', 'M', 1740),
      mkP('tA_g1', 'Samuel', 'Alder', 'M', 1770),
      mkP('tA_g2', 'Edward', 'Alder', 'M', 1800),
      mkP('tA_g3', 'George', 'Alder', 'M', 1830),
      // Tower B (Thorne): 4 gens tall
      mkP('tB_g0', 'Martin', 'Thorne', 'M', 1742),
      mkP('tB_g1', 'Walter', 'Thorne', 'M', 1772),
      mkP('tB_g2', 'Albert', 'Thorne', 'M', 1802),
      mkP('tB_g3', 'Martha', 'Thorne', 'F', 1832),
      // Multi-generation skip child from tA_g1 directly to gen 3 (creates dummy corridor on gen 2)
      mkP('skip_child', 'Elias', 'Alder', 'M', 1828),
      // Wide descendant fan-out under George Alder + Martha Thorne (12 children)
      ...Array.from({ length: 12 }, (_, idx) =>
        mkP(`desc_${idx}`, `Child${idx}`, 'Alder', idx % 2 === 0 ? 'M' : 'F', 1855 + idx)
      ),
    ];
    const kinshipTowers: KinshipEdge[] = [
      { from: 'tA_g0', to: 'tA_g1', relation: 'parent' },
      { from: 'tA_g1', to: 'tA_g2', relation: 'parent' },
      { from: 'tA_g2', to: 'tA_g3', relation: 'parent' },
      { from: 'tB_g0', to: 'tB_g1', relation: 'parent' },
      { from: 'tB_g1', to: 'tB_g2', relation: 'parent' },
      { from: 'tB_g2', to: 'tB_g3', relation: 'parent' },
      { from: 'tA_g3', to: 'tB_g3', relation: 'spouse' },
      { from: 'tA_g1', to: 'skip_child', relation: 'parent' },
      ...Array.from({ length: 12 }, (_, idx) => [
        { from: 'tA_g3', to: `desc_${idx}`, relation: 'parent' as const },
        { from: 'tB_g3', to: `desc_${idx}`, relation: 'parent' as const },
      ]).flat(),
    ];
    const towerModel = buildArchivalTreeModel({
      people: peopleTowers,
      kinship: kinshipTowers,
      branchFilter: null,
      mode: 'full',
    });
    const towerLayout = computeArchivalDiagramLayout(towerModel);

    // Zero overlaps across all placed nodes
    for (let i = 0; i < towerLayout.nodes.length; i += 1) {
      const a = must(towerLayout.nodes[i]);
      for (let j = i + 1; j < towerLayout.nodes.length; j += 1) {
        const b = must(towerLayout.nodes[j]);
        const overlaps =
          a.x < b.x + b.width - 1 &&
          a.x + a.width > b.x + 1 &&
          a.y < b.y + b.height - 1 &&
          a.y + a.height > b.y + 1;
        expect(overlaps).toBe(false);
      }
    }

    // Twin upper towers stay compactly paired above their merged couple instead of tearing a wide chasm
    const g0Alder = must(towerLayout.byId.get('tA_g0'));
    const g0Thorne = must(towerLayout.byId.get('tB_g0'));
    const towerGap = Math.abs(g0Thorne.x - g0Alder.x) - g0Alder.width;
    expect(towerGap).toBeLessThan(600);

    // Multi-gen dummy drop to skip_child descends straight with zero large dog-leg jump
    let maxSkipDogLeg = 0;
    for (const bus of towerLayout.buses) {
      for (const drop of bus.childDrops) {
        if (drop.childId !== 'skip_child') continue;
        for (let i = 0; i < drop.points.length - 1; i += 1) {
          const p1 = must(drop.points[i]);
          const p2 = must(drop.points[i + 1]);
          maxSkipDogLeg = Math.max(maxSkipDogLeg, Math.abs(p2.x - p1.x));
        }
      }
    }
    expect(maxSkipDogLeg).toBeLessThanOrEqual(4);

    // Couple spouse orientation aligns partners with their respective upper parent towers
    const pGeorge = must(towerLayout.byId.get('tA_g3'));
    const pMartha = must(towerLayout.byId.get('tB_g3'));
    const g2Alder = must(towerLayout.byId.get('tA_g2'));
    const g2Thorne = must(towerLayout.byId.get('tB_g2'));
    expect(Math.sign(pMartha.x - pGeorge.x)).toBe(Math.sign(g2Thorne.x - g2Alder.x));
  });
});

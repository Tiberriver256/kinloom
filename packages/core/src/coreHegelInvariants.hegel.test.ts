import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { CORE_SCHEMA, load as loadJsYaml } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { compileArchive } from './compileArchive.js';
import { computeLifeOverlap, describeKinshipSteps, findKinshipPath } from './domain/kinshipFinder.js';
import {
  daysSinceEpoch,
  edtfSortKey,
  edtfToBounds,
  edtfYear,
  edtfYearBounds,
  formatEdtfDisplay,
  getCompiledEdtfMeta,
  intervalsOverlap,
  lastDayOfMonth,
  parseEdtfInterval,
  parseGedcomDateToEdtf,
  toJulianDayNumber,
} from './edtf.js';
import { buildFilteredGedcom7, escapeGedcomValue, formatEdtfToGedcomDate } from './gedcom/export.js';
import { parseGedcomText, unescapeGedcomValue } from './gedcom/parse.js';
import { sliceGedcom } from './gedcom/slice.js';
import { type BundlePatchMutation, patchCompiledBundle } from './patchArchive.js';
import {
  applyPrivacyFilter,
  assertMediaAllowedForPrivacy,
  isPersonLivingPublic,
  PrivacyViolationError,
  redactSinglePerson,
  sanitizeEventForWrite,
  sanitizePersonForWrite,
  validateMediaForPrivacy,
} from './privacy.js';
import { buildPlaceAncestors } from './residenceSpans.js';
import { parseKinloomConfig } from './schemas/config.js';
import type {
  ArchiveEvent,
  BuildMode,
  KinshipEdge,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from './schemas/entities.js';
import { deriveKinshipEdgeId } from './schemas/revisions.js';
import {
  parseEventsYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  parseYaml,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from './yaml.js';
import { emitCanonicalYaml, parseYamlFast } from './yamlCodec.js';

const HEGEL_OPTS = {
  database: hegel.Database.disabled,
  derandomize: true,
  testCases: 60,
} as const;

const FIXED_GENERATED_AT = '2026-12-03T00:00:00.000Z';

const TEST_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Valley Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_VALLEY_ARCHIVE',
  },
  defaultBranchId: 'alder_main',
  branches: [
    {
      id: 'alder_main',
      label: 'Alder Main',
      surnames: ['Alder'],
      lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
    },
    {
      id: 'mercer_side',
      label: 'Mercer Side',
      surnames: ['Mercer'],
      lineageGroups: ['spouse_line'],
    },
  ],
  privacy: {
    livingCutoffYears: 101,
    referenceYear: 2026,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
});

const ALPHA_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ALPHA_LOWER = 'abcdefghijklmnopqrstuvwxyz';
const ALNUM_LOWER = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SAFE_TEXT_ALPHABET = `${ALPHA_UPPER}${ALPHA_LOWER}0123456789 ,.-()`;

const safeWordGen = gs
  .tuples(
    gs.text({ alphabet: ALPHA_UPPER, minSize: 1, maxSize: 1 }),
    gs.text({ alphabet: ALPHA_LOWER, minSize: 2, maxSize: 8 })
  )
  .map(([head, tail]) => `${head}${tail}`);

const safeIdGen = gs
  .tuples(
    gs.text({ alphabet: ALPHA_LOWER, minSize: 1, maxSize: 1 }),
    gs.text({ alphabet: ALNUM_LOWER, minSize: 2, maxSize: 10 })
  )
  .map(([head, tail]) => `${head}${tail}`);

const safeProseGen = gs
  .text({ alphabet: SAFE_TEXT_ALPHABET, minSize: 1, maxSize: 40 })
  .map((s) => s.trim() || 'Archival record');

const validDateTripleGen = gs
  .record({
    year: gs.integers({ minValue: 1600, maxValue: 2099 }),
    month: gs.integers({ minValue: 1, maxValue: 12 }),
    daySeed: gs.integers({ minValue: 1, maxValue: 31 }),
  })
  .map(({ year, month, daySeed }) => ({
    year,
    month,
    day: Math.min(daySeed, lastDayOfMonth(year, month)),
  }));

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function stripNonPrintableYaml12(s: string): string {
  // Strip C1 controls (U+0080..U+009F) and BOM/noncharacters (U+FFFE..U+FFFF)
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if ((c >= 0x80 && c <= 0x9f) || c === 0xfffe || c === 0xffff) {
      continue;
    }
    out += s[i];
  }
  return out;
}

function makePlace(id: string, name: string, parentId: string | null = null, lat = 40.1, lng = -83.1): Place {
  return {
    id,
    slug: id.replaceAll('_', '-'),
    name,
    full_name: `${name}, Ohio, USA`,
    place_type: 'town',
    parent_id: parentId,
    lat,
    lng,
  };
}

function makeRawPerson(
  idx: number,
  opts: {
    given?: string;
    surname?: string;
    sex?: 'M' | 'F' | 'U';
    isLiving?: boolean;
    birthYear?: number;
    deathYear?: number | null;
  } = {}
): RawPerson {
  const given = opts.given ?? `Giv${idx}`;
  const surname = opts.surname ?? `Sur${idx}`;
  const birthYear = opts.birthYear ?? 1860 + idx * 5;
  const isLiving = opts.isLiving ?? false;
  const deathEdtf = isLiving
    ? ''
    : opts.deathYear !== undefined
      ? opts.deathYear !== null
        ? String(opts.deathYear)
        : ''
      : String(Math.min(birthYear + 65, 1990));
  return {
    id: `per_${idx}`,
    slug: `person-${idx}`,
    full_name: `${given} ${surname}`,
    given_name: given,
    surname,
    alt_names: [],
    sex: opts.sex ?? (idx % 2 === 0 ? 'M' : 'F'),
    is_living: isLiving,
    lineage_group: idx === 0 ? 'ancestor' : 'descendant',
    branch: 'alder_main',
    birth_edtf: `${birthYear}-04-12`,
    death_edtf: deathEdtf,
    portrait_url: null,
  };
}

// ============================================================================
// 1. Kinship & Graph Traversal Invariants
// ============================================================================

describe('Hegel invariants: Kinship & graph traversal', () => {
  it('findKinshipPath is reflexive for every person and unknown ID', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 1, maxValue: 8 }));
      const people = Array.from({ length: count }, (_, i) => makeRawPerson(i));
      const places = [makePlace('plc_1', 'Riverdale')];
      const { bundle } = compileArchive({
        people,
        events: [],
        places,
        sources: [],
        kinship: [],
        siteConfig: TEST_SITE_CONFIG,
        mode: 'private',
        generatedAt: FIXED_GENERATED_AT,
      });
      const placesById = new Map(bundle.places.map((p) => [p.id, p]));

      const targetId = tc.draw(gs.sampledFrom([...people.map((p) => p.id), 'per_missing']));
      const res = findKinshipPath({
        fromId: targetId,
        toId: targetId,
        bundle,
        placesById,
        referenceYear: 2026,
      });

      expect(res.connected).toBe(true);
      expect(res.steps).toEqual([]);
      expect(res.personIds).toEqual([targetId]);
      expect(res.relationshipLabel).toBe('Same person');
    }, HEGEL_OPTS);
  });

  it('findKinshipPath is symmetric on symmetric kinship graphs (connectivity, distance, overlap, shared places)', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 2, maxValue: 10 }));
      const birthYears = tc.draw(
        gs.arrays(gs.integers({ minValue: 1800, maxValue: 1920 }), { minSize: count, maxSize: count })
      );
      const rawEdges = tc.draw(
        gs.arrays(
          gs.record({
            u: gs.integers({ minValue: 0, maxValue: count - 1 }),
            v: gs.integers({ minValue: 0, maxValue: count - 1 }),
            rel: gs.sampledFrom<'parent' | 'spouse'>(['parent', 'spouse']),
          }),
          { minSize: 0, maxSize: count * 2 }
        )
      );

      const people = Array.from({ length: count }, (_, i) =>
        makeRawPerson(i, {
          ...(birthYears[i] !== undefined ? { birthYear: birthYears[i] } : {}),
          deathYear: Math.min((birthYears[i] ?? 1850) + 65, 1995),
        })
      );
      const places = [makePlace('plc_1', 'Riverdale'), makePlace('plc_2', 'Cedarville', null, 41.2, -82.5)];
      const events: RawEvent[] = Array.from({ length: count }, (_, i) => ({
        id: `evt_${i}`,
        title: `Residence ${i}`,
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: `${(birthYears[i] ?? 1850) + 20}`,
        place_id: i % 2 === 0 ? 'plc_1' : 'plc_2',
        summary: 'Record',
        participants: [{ person_id: `per_${i}`, role: 'subject' }],
        sources: [],
      }));

      // Build symmetric kinship graph: parent<->child, spouse<->spouse
      const kinship: KinshipEdge[] = [];
      const seen = new Set<string>();
      const pushEdge = (from: string, to: string, relation: KinshipEdge['relation']) => {
        const key = `${from}|${to}|${relation}`;
        if (!seen.has(key)) {
          seen.add(key);
          kinship.push({ from, to, relation });
        }
      };

      for (const e of rawEdges) {
        if (e.u === e.v) continue;
        const from = `per_${e.u}`;
        const to = `per_${e.v}`;
        if (e.rel === 'spouse') {
          pushEdge(from, to, 'spouse');
          pushEdge(to, from, 'spouse');
        } else {
          pushEdge(from, to, 'parent');
          pushEdge(to, from, 'child');
        }
      }

      const { bundle } = compileArchive({
        people,
        events,
        places,
        sources: [],
        kinship,
        siteConfig: TEST_SITE_CONFIG,
        mode: 'private',
        generatedAt: FIXED_GENERATED_AT,
      });
      const placesById = new Map(bundle.places.map((p) => [p.id, p]));

      const aIdx = tc.draw(gs.integers({ minValue: 0, maxValue: count - 1 }));
      const bIdx = tc.draw(gs.integers({ minValue: 0, maxValue: count - 1 }));
      const fromId = `per_${aIdx}`;
      const toId = `per_${bIdx}`;

      const ab = findKinshipPath({ fromId, toId, bundle, placesById, referenceYear: 2026 });
      const ba = findKinshipPath({ fromId: toId, toId: fromId, bundle, placesById, referenceYear: 2026 });

      expect(ab.connected).toBe(ba.connected);
      expect(ab.steps.length).toBe(ba.steps.length);
      expect(ab.overlapYears).toEqual(ba.overlapYears);
      expect(ab.sharedPlaces.map((s) => s.place.id).toSorted()).toEqual(
        ba.sharedPlaces.map((s) => s.place.id).toSorted()
      );

      const personA = bundle.people.find((p) => p.id === fromId);
      const personB = bundle.people.find((p) => p.id === toId);
      if (personA && personB) {
        expect(computeLifeOverlap(personA, personB, 2026)).toEqual(
          computeLifeOverlap(personB, personA, 2026)
        );
      }
    }, HEGEL_OPTS);
  });

  it('findKinshipPath terminates without infinite loops on arbitrary cyclic directed graphs and produces valid simple paths', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 2, maxValue: 12 }));
      const rawEdges = tc.draw(
        gs.arrays(
          gs.record({
            u: gs.integers({ minValue: 0, maxValue: count + 1 }), // includes dangling node IDs
            v: gs.integers({ minValue: 0, maxValue: count + 1 }),
            relation: gs.sampledFrom<'parent' | 'child' | 'spouse'>(['parent', 'child', 'spouse']),
          }),
          { minSize: 0, maxSize: count * 3 }
        )
      );

      const people = Array.from({ length: count }, (_, i) => makeRawPerson(i));
      const kinship: KinshipEdge[] = rawEdges.map((e) => ({
        from: `per_${e.u}`,
        to: `per_${e.v}`,
        relation: e.relation,
      }));
      const edgeSet = new Set<string>();
      for (const e of kinship) {
        edgeSet.add(`${e.from}|${e.to}|${e.relation}`);
        const inv = e.relation === 'parent' ? 'child' : e.relation === 'child' ? 'parent' : 'spouse';
        edgeSet.add(`${e.to}|${e.from}|${inv}`);
      }

      const { bundle } = compileArchive({
        people,
        events: [],
        places: [],
        sources: [],
        kinship,
        siteConfig: TEST_SITE_CONFIG,
        mode: 'private',
        generatedAt: FIXED_GENERATED_AT,
      });
      const placesById = new Map(bundle.places.map((p) => [p.id, p]));

      const fromId = `per_${tc.draw(gs.integers({ minValue: 0, maxValue: count + 1 }))}`;
      const toId = `per_${tc.draw(gs.integers({ minValue: 0, maxValue: count + 1 }))}`;
      const res = findKinshipPath({ fromId, toId, bundle, placesById, referenceYear: 2026 });

      expect(res.relationshipLabel.length).toBeGreaterThan(0);
      if (res.connected && fromId !== toId) {
        expect(res.personIds[0]).toBe(fromId);
        expect(res.personIds.at(-1)).toBe(toId);
        expect(res.personIds.length).toBe(res.steps.length + 1);
        expect(new Set(res.personIds).size).toBe(res.personIds.length); // simple path, no cycle
        for (const [idx, step] of res.steps.entries()) {
          expect(step.fromId).toBe(res.personIds[idx]);
          expect(step.toId).toBe(res.personIds[idx + 1]);
          expect(edgeSet.has(`${step.fromId}|${step.toId}|${step.relation}`)).toBe(true);
        }
        expect(describeKinshipSteps(res.steps).length).toBeGreaterThan(0);
      }
    }, HEGEL_OPTS);
  });

  it('buildPlaceAncestors terminates on arbitrary cyclic parent_id graphs without duplicate ancestors', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 1, maxValue: 12 }));
      const parentIndices = tc.draw(
        gs.arrays(gs.integers({ minValue: -1, maxValue: count + 1 }), { minSize: count, maxSize: count })
      );
      const placesById = new Map<string, Place>();
      for (let i = 0; i < count; i += 1) {
        const pIdx = parentIndices[i] ?? -1;
        const parentId = pIdx < 0 ? null : `plc_${pIdx}`;
        placesById.set(`plc_${i}`, makePlace(`plc_${i}`, `Place ${i}`, parentId));
      }

      const ancestors = buildPlaceAncestors(placesById);
      expect(Object.keys(ancestors).length).toBe(count);
      for (let i = 0; i < count; i += 1) {
        const pid = `plc_${i}`;
        const chain = ancestors[pid] ?? [];
        expect(chain[0]).toBe(pid);
        expect(new Set(chain).size).toBe(chain.length);
        expect(chain.length).toBeLessThanOrEqual(count);
        for (const ancestorId of chain) {
          expect(placesById.has(ancestorId)).toBe(true);
        }
      }
    }, HEGEL_OPTS);
  });

  it('sliceGedcom terminates cleanly on cyclic GEDCOM FAM/INDI graphs', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 2, maxValue: 8 }));
      const famSpecs = tc.draw(
        gs.arrays(
          gs.record({
            husb: gs.integers({ minValue: 1, maxValue: count }),
            wife: gs.integers({ minValue: 1, maxValue: count }),
            child: gs.integers({ minValue: 1, maxValue: count }),
          }),
          { minSize: 1, maxSize: count + 2 }
        )
      );

      const famcByIndi = new Map<number, string[]>();
      const famsByIndi = new Map<number, string[]>();
      const famLines: string[] = [];

      famSpecs.forEach((f, idx) => {
        const fXref = `@F${idx + 1}@`;
        famLines.push(`0 ${fXref} FAM`);
        famLines.push(`1 HUSB @I${f.husb}@`);
        if (f.wife !== f.husb) {
          famLines.push(`1 WIFE @I${f.wife}@`);
        }
        famLines.push(`1 CHIL @I${f.child}@`);

        famsByIndi.set(f.husb, [...(famsByIndi.get(f.husb) ?? []), fXref]);
        famsByIndi.set(f.wife, [...(famsByIndi.get(f.wife) ?? []), fXref]);
        famcByIndi.set(f.child, [...(famcByIndi.get(f.child) ?? []), fXref]);
      });

      const lines = ['0 HEAD', '1 GEDC', '2 VERS 7.0'];
      for (let i = 1; i <= count; i += 1) {
        lines.push(`0 @I${i}@ INDI`);
        lines.push(`1 NAME Person${i} /Alder/`);
        lines.push(`1 SEX ${i % 2 === 0 ? 'F' : 'M'}`);
        lines.push('1 BIRT');
        lines.push(`2 DATE ${1850 + i * 5}`);
        lines.push('1 DEAT');
        lines.push(`2 DATE ${1920 + i * 5}`);
        for (const f of new Set(famsByIndi.get(i) ?? [])) {
          lines.push(`1 FAMS ${f}`);
        }
        for (const f of new Set(famcByIndi.get(i) ?? [])) {
          lines.push(`1 FAMC ${f}`);
        }
      }
      lines.push(...famLines, '0 TRLR');

      const result = sliceGedcom(lines.join('\n'), {
        rootXref: '@I1@',
        expandSpouseAncestors: true,
        referenceYear: 2026,
      });

      expect(result.rootXref).toBe('@I1@');
      expect(result.people.length).toBeGreaterThanOrEqual(1);
      expect(result.people.length).toBeLessThanOrEqual(count);
      const ids = result.people.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
    }, HEGEL_OPTS);
  });
});

// ============================================================================
// 2. GEDCOM 7 Export / Import Round-Trip & Fuzz Resilience
// ============================================================================

describe('Hegel invariants: GEDCOM 7 export/import & fuzz resilience', () => {
  it('escapeGedcomValue and unescapeGedcomValue round-trip strings without internal @@ or CR', () => {
    hegel.test((tc) => {
      const input = tc
        .draw(gs.text({ minSize: 0, maxSize: 60 }))
        .replaceAll('\r', '')
        .replaceAll('@@', '@');
      const escaped = escapeGedcomValue(input);
      expect(unescapeGedcomValue(escaped)).toBe(input.trim());
    }, HEGEL_OPTS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // packages/core/src/gedcom/exportFormat.ts:18-21 (`escapeGedcomValue`) only doubles a leading `@`
  // (GEDCOM 7.0 rule), whereas packages/core/src/gedcom/parse.ts:83-85 (`unescapeGedcomValue`) calls
  // `value.replaceAll('@@', '@')`, corrupting any string containing internal `@@` (e.g. `"a@@"` -> `"a@"`
  // or `"@@"` -> `"@"` via `"@@@"` -> `"@@"` / `"@@@"` -> `"@@@@"` -> `"@@"`).
  it('escapeGedcomValue -> unescapeGedcomValue round-trips arbitrary strings containing @', () => {
    hegel.test((tc) => {
      const input = tc.draw(gs.text({ alphabet: 'ab@ ', minSize: 0, maxSize: 20 }));
      const escaped = escapeGedcomValue(input);
      expect(unescapeGedcomValue(escaped)).toBe(input.trim());
    }, HEGEL_OPTS);
  });

  it('buildFilteredGedcom7 -> parseGedcomText round-trips people, names, sexes, families, and RESN CONFIDENTIAL', () => {
    hegel.test((tc) => {
      const specs = tc.draw(
        gs.arrays(
          gs.record({
            given: safeWordGen,
            surname: safeWordGen,
            sex: gs.sampledFrom<'M' | 'F' | 'U'>(['M', 'F', 'U']),
            isLiving: gs.booleans(),
            birthYear: gs.integers({ minValue: 1840, maxValue: 1995 }),
          }),
          { minSize: 1, maxSize: 8 }
        )
      );

      const places = [makePlace('plc_1', 'Oakton')];
      const sources: SourceRecord[] = [
        { id: 'src_1', citation: 'County Vital Register 1900', source_type: 'vital_record' },
      ];

      const people: RawPerson[] = specs.map((s, idx) => {
        const living = s.isLiving || s.birthYear > 1925;
        return makeRawPerson(idx, {
          given: s.given,
          surname: s.surname,
          sex: s.sex,
          isLiving: living,
          birthYear: s.birthYear,
          deathYear: living ? null : Math.min(s.birthYear + 60, 1985),
        });
      });

      const kinship: KinshipEdge[] = [];
      if (people.length >= 2) {
        kinship.push({ from: 'per_0', to: 'per_1', relation: 'spouse' });
        kinship.push({ from: 'per_1', to: 'per_0', relation: 'spouse' });
      }
      if (people.length >= 3) {
        kinship.push({ from: 'per_0', to: 'per_2', relation: 'parent' });
        kinship.push({ from: 'per_1', to: 'per_2', relation: 'parent' });
      }

      const { bundle } = compileArchive({
        people,
        events: [],
        places,
        sources,
        kinship,
        siteConfig: TEST_SITE_CONFIG,
        mode: 'private',
        generatedAt: FIXED_GENERATED_AT,
      });

      const gedcomText = buildFilteredGedcom7({
        people: bundle.people,
        bundle,
        placesById: new Map(bundle.places.map((p) => [p.id, p])),
        sourcesById: new Map(bundle.sources.map((s) => [s.id, s])),
        siteConfig: TEST_SITE_CONFIG,
        exportDate: new Date(FIXED_GENERATED_AT),
      });

      expect(gedcomText.startsWith('0 HEAD\n')).toBe(true);
      expect(gedcomText.trimEnd().endsWith('0 TRLR')).toBe(true);

      const parsed = parseGedcomText(gedcomText);
      expect(parsed.indis.size).toBe(bundle.people.length);
      if (people.length >= 2) {
        expect(parsed.fams.size).toBeGreaterThanOrEqual(1);
      }

      for (const [idx, person] of bundle.people.entries()) {
        const indi = parsed.indis.get(`@I${idx + 1}@`);
        expect(indi).toBeDefined();
        expect(indi?.givenName).toBe(person.given_name);
        expect(indi?.surname).toBe(person.surname);
        expect(indi?.sex).toBe(person.sex);
        if (person.is_living) {
          expect(indi?.resn).toBe('CONFIDENTIAL');
        } else {
          expect(indi?.resn).toBeUndefined();
        }
      }
    }, HEGEL_OPTS);
  });

  it('parseGedcomText never crashes on arbitrary or corrupted UTF-8 GEDCOM strings', () => {
    hegel.test((tc) => {
      const rawText = tc.draw(gs.text({ minSize: 0, maxSize: 300 }));
      const res1 = parseGedcomText(rawText);
      expect(res1.indis).toBeInstanceOf(Map);
      expect(res1.fams).toBeInstanceOf(Map);
      expect(res1.sours).toBeInstanceOf(Map);
      expect(res1.repos).toBeInstanceOf(Map);
      expect(res1.objes).toBeInstanceOf(Map);

      // Also fuzz semi-structured malformed GEDCOM lines with BOM / CRLF / random levels & tags
      const lineCount = tc.draw(gs.integers({ minValue: 1, maxValue: 15 }));
      const pieces: string[] = [];
      for (let i = 0; i < lineCount; i += 1) {
        const lvl = tc.draw(gs.integers({ minValue: 0, maxValue: 5 }));
        const hasXref = tc.draw(gs.booleans());
        const tag = tc.draw(
          gs.sampledFrom([
            'HEAD',
            'INDI',
            'FAM',
            'SOUR',
            'REPO',
            'OBJE',
            'NAME',
            'SEX',
            'BIRT',
            'DEAT',
            'DATE',
            'PLAC',
            'PAGE',
            'HUSB',
            'WIFE',
            'CHIL',
            'CONT',
            'TRLR',
          ])
        );
        const val = tc.draw(gs.text({ minSize: 0, maxSize: 30 }));
        const xref = hasXref ? `@X${i}@ ` : '';
        pieces.push(`${lvl} ${xref}${tag} ${val}`);
      }
      const sep = tc.draw(gs.sampledFrom(['\n', '\r\n']));
      const bom = tc.draw(gs.booleans()) ? '\uFEFF' : '';
      const res2 = parseGedcomText(`${bom}${pieces.join(sep)}`);
      expect(res2.indis).toBeInstanceOf(Map);
      expect(res2.fams).toBeInstanceOf(Map);
    }, HEGEL_OPTS);
  });

  it('formatEdtfToGedcomDate -> parseGedcomDateToEdtf preserves canonical dates and never crashes on arbitrary strings', () => {
    hegel.test((tc) => {
      const d = tc.draw(validDateTripleGen);
      const ymd = formatYmd(d.year, d.month, d.day);
      const gedYmd = formatEdtfToGedcomDate(ymd);
      expect(parseGedcomDateToEdtf(gedYmd)).toBe(ymd);

      const ym = `${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}`;
      expect(parseGedcomDateToEdtf(formatEdtfToGedcomDate(ym))).toBe(ym);

      const yStr = String(d.year).padStart(4, '0');
      expect(parseGedcomDateToEdtf(formatEdtfToGedcomDate(yStr))).toBe(yStr);
      expect(parseGedcomDateToEdtf(formatEdtfToGedcomDate(`${yStr}~`))).toBe(`${yStr}~`);

      const junk = tc.draw(gs.text({ minSize: 0, maxSize: 80 }));
      expect(typeof formatEdtfToGedcomDate(junk)).toBe('string');
      expect(typeof parseGedcomDateToEdtf(junk)).toBe('string');
    }, HEGEL_OPTS);
  });
});

// ============================================================================
// 3. EDTF Parsing, Formatting & Total-Order Comparison Invariants
// ============================================================================

describe('Hegel invariants: EDTF parsing, formatting & total-order comparison', () => {
  it('lastDayOfMonth, toJulianDayNumber, and daysSinceEpoch obey Gregorian calendar monotonicity', () => {
    hegel.test((tc) => {
      const a = tc.draw(validDateTripleGen);
      const b = tc.draw(validDateTripleGen);

      const lastA = lastDayOfMonth(a.year, a.month);
      if (a.month === 2) {
        const isLeap = (a.year % 4 === 0 && a.year % 100 !== 0) || a.year % 400 === 0;
        expect(lastA).toBe(isLeap ? 29 : 28);
      } else if ([4, 6, 9, 11].includes(a.month)) {
        expect(lastA).toBe(30);
      } else {
        expect(lastA).toBe(31);
      }

      const jdnA = toJulianDayNumber(a.year, a.month, a.day);
      const jdnB = toJulianDayNumber(b.year, b.month, b.day);
      const daysA = daysSinceEpoch(a.year, a.month, a.day);
      const daysB = daysSinceEpoch(b.year, b.month, b.day);
      const cmp = a.year - b.year || a.month - b.month || a.day - b.day;

      if (cmp < 0) {
        expect(jdnA).toBeLessThan(jdnB);
        expect(daysA).toBeLessThan(daysB);
      } else if (cmp > 0) {
        expect(jdnA).toBeGreaterThan(jdnB);
        expect(daysA).toBeGreaterThan(daysB);
      } else {
        expect(jdnA).toBe(jdnB);
        expect(daysA).toBe(daysB);
      }
    }, HEGEL_OPTS);
  });

  it('edtfSortKey defines a total order (no NaN, reflexive, transitive) over valid EDTF and arbitrary UTF-8 strings', () => {
    const validEdtfGen = gs.oneOf(
      validDateTripleGen.map((d) => formatYmd(d.year, d.month, d.day)),
      validDateTripleGen.map((d) => `${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}`),
      gs.integers({ minValue: 1600, maxValue: 2099 }).map((y) => String(y)),
      gs.integers({ minValue: 160, maxValue: 209 }).map((dec) => `${dec}X`),
      gs.text({ minSize: 0, maxSize: 40 })
    );

    hegel.test((tc) => {
      const a = tc.draw(validEdtfGen);
      const b = tc.draw(validEdtfGen);
      const c = tc.draw(validEdtfGen);

      const ka = edtfSortKey(a);
      const kb = edtfSortKey(b);
      const kc = edtfSortKey(c);

      expect(Number.isNaN(ka)).toBe(false);
      expect(Number.isNaN(kb)).toBe(false);
      expect(Number.isNaN(kc)).toBe(false);

      // Reflexivity
      expect(ka).toBe(edtfSortKey(a));

      // Transitivity of <=
      if (ka <= kb && kb <= kc) {
        expect(ka).toBeLessThanOrEqual(kc);
      }
    }, HEGEL_OPTS);
  });

  it('EDTF parsers and formatters never crash on arbitrary UTF-8 strings and keep bounds well-ordered', () => {
    hegel.test((tc) => {
      const raw = tc.draw(gs.text({ minSize: 0, maxSize: 100 }));

      const bounds = edtfToBounds(raw);
      if (bounds !== null) {
        expect(Number.isFinite(bounds[0])).toBe(true);
        expect(Number.isFinite(bounds[1])).toBe(true);
        expect(bounds[0]).toBeLessThanOrEqual(bounds[1]);
      }

      const yearBounds = edtfYearBounds(raw);
      if (yearBounds !== null) {
        expect(Number.isFinite(yearBounds[0])).toBe(true);
        expect(Number.isFinite(yearBounds[1])).toBe(true);
        expect(yearBounds[0]).toBeLessThanOrEqual(yearBounds[1]);
      }

      const interval = parseEdtfInterval(raw);
      if (interval !== null) {
        expect(Number.isNaN(interval.startMs)).toBe(false);
        expect(Number.isNaN(interval.endMs)).toBe(false);
        expect(interval.startMs).toBeLessThanOrEqual(interval.endMs);
      }

      const year = edtfYear(raw);
      if (year !== null) {
        expect(year).toBeGreaterThanOrEqual(1400);
        expect(year).toBeLessThanOrEqual(2099);
      }

      const display = formatEdtfDisplay(raw);
      expect(typeof display).toBe('string');
      expect(display.length).toBeGreaterThan(0);

      const meta = getCompiledEdtfMeta(raw);
      expect(meta.displayDate).toBe(display);
      expect(meta.year).toBe(year);
      if (meta.timeMin !== null && meta.timeMax !== null) {
        expect(meta.timeMin).toBeLessThanOrEqual(meta.timeMax);
      }
    }, HEGEL_OPTS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // packages/core/src/edtf.ts:213 & 232 (`parseClosedEdtfPoint`) check `mo >= 0` instead of
  // `mo >= 1 && mo <= 12`, so invalid months such as `"2000-00-01"` or `"2000-13"` are accepted
  // and silently rolled into adjacent years via `Date.UTC(y, mo - 1, d)` instead of returning `null`.
  it('parseEdtfInterval rejects out-of-range calendar months (00 or 13..99)', () => {
    hegel.test((tc) => {
      const year = tc.draw(gs.integers({ minValue: 1600, maxValue: 2099 }));
      const badMonth = tc.draw(gs.oneOf(gs.just(0), gs.integers({ minValue: 13, maxValue: 99 })));
      const raw = `${String(year).padStart(4, '0')}-${String(badMonth).padStart(2, '0')}-01`;
      expect(parseEdtfInterval(raw)).toBeNull();
    }, HEGEL_OPTS);
  });

  it('intervalsOverlap is symmetric and reflexive for valid bounded intervals', () => {
    hegel.test((tc) => {
      const a1 = tc.draw(gs.integers({ minValue: -100000, maxValue: 100000 }));
      const a2 = tc.draw(gs.integers({ minValue: -100000, maxValue: 100000 }));
      const b1 = tc.draw(gs.integers({ minValue: -100000, maxValue: 100000 }));
      const b2 = tc.draw(gs.integers({ minValue: -100000, maxValue: 100000 }));
      const pad = tc.draw(gs.integers({ minValue: 0, maxValue: 5000 }));

      const aMin = Math.min(a1, a2);
      const aMax = Math.max(a1, a2);
      const bMin = Math.min(b1, b2);
      const bMax = Math.max(b1, b2);

      expect(intervalsOverlap(aMin, aMax, aMin, aMax, pad)).toBe(true);
      expect(intervalsOverlap(aMin, aMax, bMin, bMax, pad)).toBe(
        intervalsOverlap(bMin, bMax, aMin, aMax, pad)
      );
      expect(intervalsOverlap(null, aMax, bMin, bMax, pad)).toBe(false);
    }, HEGEL_OPTS);
  });
});

// ============================================================================
// 4. YAML Codec Round-Trip & Corrupted-Input Resilience
// ============================================================================

describe('Hegel invariants: YAML codec round-trip & corrupted-input resilience', () => {
  const trickyYamlStringGen = gs.oneOf(
    gs.sampledFrom([
      '',
      ' ',
      'null',
      'Null',
      'NULL',
      '~',
      'true',
      'True',
      'TRUE',
      'false',
      'False',
      'FALSE',
      '.nan',
      '.inf',
      '-.inf',
      '0',
      '-42',
      '3.14',
      '0x10',
      '0o17',
      '1e5',
      'a: b',
      'a # comment',
      '- item',
      '[1, 2]',
      '{a: 1}',
      'line1\nline2',
      'quote"and\'single\\slash',
    ]),
    gs.text({ minSize: 0, maxSize: 60 }).map(stripNonPrintableYaml12)
  );

  const yamlScalarGen = gs.oneOf<string | number | boolean | null>(
    trickyYamlStringGen,
    gs.integers({ minValue: -1000000, maxValue: 1000000 }),
    gs.booleans(),
    gs.just(null)
  );

  it('emitCanonicalYaml -> parseYamlFast round-trips arbitrary printable objects/arrays and matches js-yaml', () => {
    hegel.test((tc) => {
      const items = tc.draw(
        gs.arrays(
          gs.record({
            id: safeIdGen,
            title: trickyYamlStringGen,
            count: gs.integers({ minValue: -10000, maxValue: 10000 }),
            active: gs.booleans(),
            note: gs.oneOf(trickyYamlStringGen, gs.just(null)),
            tags: gs.arrays(yamlScalarGen, { minSize: 0, maxSize: 4 }),
            nested: gs.record({
              a: trickyYamlStringGen,
              b: gs.oneOf(gs.integers({ minValue: -100, maxValue: 100 }), gs.just(null)),
            }),
          }),
          { minSize: 0, maxSize: 5 }
        )
      );

      const yaml1 = emitCanonicalYaml(items);
      const parsedFast = parseYamlFast(yaml1);
      const parsedRef = loadJsYaml(yaml1, { schema: CORE_SCHEMA }) ?? null;

      expect(parsedFast).toEqual(items);
      expect(parsedFast).toEqual(parsedRef);

      // Idempotence: second emission is byte-identical
      const yaml2 = emitCanonicalYaml(parsedFast);
      expect(yaml2).toBe(yaml1);
    }, HEGEL_OPTS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // packages/core/src/yamlCodec.ts:106-123 (`isSafeUnquotedString`) checks `c < 32 || c === 127`
  // for control characters, but omits C1 control characters (`0x80`–`0x9F`). As a result,
  // `emitCanonicalYaml({ a: "\u0080" })` emits an unquoted non-printable character (`a: \u0080`),
  // which violates YAML 1.2 Section 5.1 and causes `js-yaml` (`CORE_SCHEMA`) to throw
  // `YAMLException: the stream contains non-printable characters`.
  it('emitCanonicalYaml produces valid YAML 1.2 accepted by js-yaml for arbitrary UTF-8 including C1 controls', () => {
    hegel.test((tc) => {
      const raw = tc.draw(gs.text({ minSize: 0, maxSize: 40 }));
      const doc = { a: raw };
      const emitted = emitCanonicalYaml(doc);
      const parsedRef = loadJsYaml(emitted, { schema: CORE_SCHEMA }) ?? null;
      expect(parsedRef).toEqual(doc);
    }, HEGEL_OPTS);
  });

  it('round-trips all 7 domain entity YAML codecs idempotently', () => {
    hegel.test((tc) => {
      const id = tc.draw(safeIdGen);
      const given = tc.draw(safeWordGen);
      const surname = tc.draw(safeWordGen);
      const prose = tc.draw(safeProseGen);

      const people: RawPerson[] = [makeRawPerson(1, { given, surname })];
      const yp = serializePeopleYaml(people, { sortById: true });
      expect(parsePeopleYaml(yp)).toEqual(people);
      expect(serializePeopleYaml(parsePeopleYaml(yp), { sortById: true })).toBe(yp);

      const places: Place[] = [{ ...makePlace(`plc_${id}`, given), summary: prose }];
      const ypl = serializePlacesYaml(places, { sortById: true });
      expect(parsePlacesYaml(ypl)).toEqual(places);
      expect(serializePlacesYaml(parsePlacesYaml(ypl), { sortById: true })).toBe(ypl);

      const sources: SourceRecord[] = [{ id: `src_${id}`, citation: prose, source_type: 'census' }];
      const ys = serializeSourcesYaml(sources, { sortById: true });
      expect(parseSourcesYaml(ys)).toEqual(sources);
      expect(serializeSourcesYaml(parseSourcesYaml(ys), { sortById: true })).toBe(ys);

      const events: RawEvent[] = [
        {
          id: `evt_${id}`,
          title: prose,
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1900',
          place_id: `plc_${id}`,
          summary: prose,
          participants: [{ person_id: 'per_1', role: 'subject' }],
          sources: [{ source_id: `src_${id}`, confidence: 'high' }],
        },
      ];
      const ye = serializeEventsYaml(events, { sortById: true });
      expect(parseEventsYaml(ye)).toEqual(events);
      expect(serializeEventsYaml(parseEventsYaml(ye), { sortById: true })).toBe(ye);

      const kinship: KinshipEdge[] = [{ from: `per_${id}`, to: 'per_1', relation: 'parent' }];
      const yk = serializeKinshipYaml(kinship, { sortDeterministic: true });
      expect(parseKinshipYaml(yk)).toEqual(kinship);
      expect(serializeKinshipYaml(parseKinshipYaml(yk), { sortDeterministic: true })).toBe(yk);

      const media: MediaItem[] = [
        {
          id: `med_${id}`,
          kind: 'document_scan',
          person_id: 'per_1',
          file: `/media/${id}.jpg`,
          caption: prose,
        },
      ];
      const ym = serializeMediaYaml(media, { sortById: true });
      expect(parseMediaYaml(ym)).toEqual(media);
      expect(serializeMediaYaml(parseMediaYaml(ym), { sortById: true })).toBe(ym);

      const narratives: Narrative[] = [
        {
          id: `nar_${id}`,
          slug: `nar-${id}`,
          kind: 'biography',
          subject_person_id: 'per_1',
          title: prose,
          summary: prose,
          person_ids: ['per_1'],
          place_ids: [`plc_${id}`],
          event_ids: [`evt_${id}`],
          source_ids: [`src_${id}`],
          body_md: `Notes about ${given} ${surname}.`,
        },
      ];
      const yn = serializeNarrativesYaml(narratives, { sortById: true });
      expect(parseNarrativesYaml(yn)).toEqual(narratives);
      expect(serializeNarrativesYaml(parseNarrativesYaml(yn), { sortById: true })).toBe(yn);
    }, HEGEL_OPTS);
  });

  it('parseYaml, parseYamlFast, and parsePeopleYaml handle arbitrary corrupted UTF-8 inputs cleanly (value or Error)', () => {
    hegel.test((tc) => {
      const corrupted = tc.draw(gs.text({ minSize: 0, maxSize: 200 }));

      try {
        parseYaml(corrupted);
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }

      try {
        parseYamlFast(corrupted);
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }

      try {
        const parsed = parsePeopleYaml(corrupted);
        expect(Array.isArray(parsed)).toBe(true);
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }
    }, HEGEL_OPTS);
  });
});

// ============================================================================
// 5. Archive Compilation & Incremental Patching Invariants
// ============================================================================

describe('Hegel invariants: Archive compilation & incremental patching', () => {
  it('patchCompiledBundle matches full compileArchive parity and never mutates previousBundle', () => {
    hegel.test((tc) => {
      const mode = tc.draw(gs.sampledFrom<BuildMode>(['public', 'private']));
      const basePlaces: Place[] = [
        makePlace('plc_usa', 'USA', null, 39.8, -98.5),
        makePlace('plc_town', 'Riverdale', 'plc_usa', 40.1, -83.1),
      ];
      const baseSources: SourceRecord[] = [
        { id: 'src_1', citation: '1880 Federal Census', source_type: 'census' },
      ];
      const basePeople: RawPerson[] = [
        makeRawPerson(0, { given: 'Henry', surname: 'Alder', birthYear: 1855, deathYear: 1930 }),
        makeRawPerson(1, { given: 'Clara', surname: 'Mercer', birthYear: 1860, deathYear: 1940 }),
        makeRawPerson(2, { given: 'Alice', surname: 'Alder', birthYear: 1985, isLiving: true }),
      ];
      const baseEvents: RawEvent[] = [
        {
          id: 'evt_0',
          title: 'Henry Census 1880',
          scope: 'personal',
          event_kind: 'residence_anchor',
          edtf_date: '1880',
          place_id: 'plc_town',
          summary: 'Lived in Riverdale',
          participants: [{ person_id: 'per_0', role: 'subject' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ];
      const baseKinship: KinshipEdge[] = [{ from: 'per_0', to: 'per_1', relation: 'spouse' }];
      const baseMedia: MediaItem[] = [
        {
          id: 'med_0',
          kind: 'portrait',
          person_id: 'per_0',
          person_ids: ['per_0'],
          file: '/media/henry.jpg',
          caption: 'Henry',
        },
      ];
      const baseNarratives: Narrative[] = [
        {
          id: 'nar_0',
          slug: 'henry-bio',
          kind: 'biography',
          subject_person_id: 'per_0',
          title: 'Henry Alder',
          summary: 'Short bio',
          person_ids: ['per_0'],
          place_ids: ['plc_town'],
          event_ids: ['evt_0'],
          source_ids: ['src_1'],
          body_md: 'Henry lived in Riverdale.',
        },
      ];

      const { bundle: initialBundle } = compileArchive({
        people: basePeople,
        events: baseEvents,
        places: basePlaces,
        sources: baseSources,
        kinship: baseKinship,
        media: baseMedia,
        narratives: baseNarratives,
        siteConfig: TEST_SITE_CONFIG,
        mode,
        generatedAt: FIXED_GENERATED_AT,
      });
      const initialSnapshot = structuredClone(initialBundle);

      // Generate a small batch of mutations
      const newGiven = tc.draw(safeWordGen);
      const newLiving = tc.draw(gs.booleans());
      const flipClaraLiving = tc.draw(gs.booleans());
      const addKinship = tc.draw(gs.booleans());
      const addEvent = tc.draw(gs.booleans());

      const nextPeople = structuredClone(basePeople);
      const nextEvents = structuredClone(baseEvents);
      const nextKinship = structuredClone(baseKinship);
      const mutations: BundlePatchMutation[] = [];
      let rev = 1;

      const createdPerson = makeRawPerson(3, {
        given: newGiven,
        surname: 'Alder',
        birthYear: newLiving ? 1990 : 1890,
        deathYear: newLiving ? null : 1965,
        isLiving: newLiving,
      });
      nextPeople.push(createdPerson);
      mutations.push({
        entity_type: 'person',
        entity_id: createdPerson.id,
        action: 'create',
        after_json: createdPerson,
        revision_id: rev++,
      });

      if (flipClaraLiving) {
        const beforeClara = structuredClone(nextPeople[1]!);
        const updatedClara: RawPerson = {
          ...beforeClara,
          is_living: true,
          birth_edtf: '1988-03-14',
          death_edtf: '',
        };
        nextPeople[1] = updatedClara;
        mutations.push({
          entity_type: 'person',
          entity_id: updatedClara.id,
          action: 'update',
          before_json: beforeClara,
          after_json: updatedClara,
          revision_id: rev++,
        });
      }

      if (addKinship) {
        const edge: KinshipEdge = { from: 'per_0', to: 'per_3', relation: 'parent' };
        nextKinship.push(edge);
        mutations.push({
          entity_type: 'kinship_edge',
          entity_id: deriveKinshipEdgeId(edge),
          action: 'create',
          after_json: edge,
          revision_id: rev++,
        });
      }

      if (addEvent) {
        const ev: RawEvent = {
          id: 'evt_1',
          title: 'Henry Census 1890',
          scope: 'personal',
          event_kind: 'residence_anchor',
          edtf_date: '1890',
          place_id: 'plc_town',
          summary: 'Still in Riverdale',
          participants: [{ person_id: 'per_0', role: 'subject' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        };
        nextEvents.push(ev);
        mutations.push({
          entity_type: 'event',
          entity_id: ev.id,
          action: 'create',
          after_json: ev,
          revision_id: rev++,
        });
      }

      const patched = patchCompiledBundle(initialBundle, mutations, TEST_SITE_CONFIG, mode, {
        generatedAt: FIXED_GENERATED_AT,
        referenceYear: 2026,
      });

      // previousBundle must never be mutated
      expect(initialBundle).toEqual(initialSnapshot);

      const { bundle: recompiled } = compileArchive({
        people: nextPeople,
        events: nextEvents,
        places: basePlaces,
        sources: baseSources,
        kinship: nextKinship,
        media: baseMedia,
        narratives: baseNarratives,
        siteConfig: TEST_SITE_CONFIG,
        mode,
        generatedAt: FIXED_GENERATED_AT,
      });

      expect(patched.meta.counts).toEqual(recompiled.meta.counts);
      expect(patched.people).toEqual(recompiled.people);
      expect(patched.events).toEqual(recompiled.events);
      expect(patched.kinship).toEqual(recompiled.kinship);
      expect(patched.residence_spans).toEqual(recompiled.residence_spans);
      expect(patched.media).toEqual(recompiled.media);
      expect(patched.narratives).toEqual(recompiled.narratives);
    }, HEGEL_OPTS);
  });
});

// ============================================================================
// 6. Privacy Redaction Invariants
// ============================================================================

describe('Hegel invariants: Privacy redaction', () => {
  it('living people never leak restricted fields across arbitrary archive structures in public mode', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 2, maxValue: 8 }));
      const livingFlags = tc.draw(gs.arrays(gs.booleans(), { minSize: count, maxSize: count }));
      const birthYears = tc.draw(
        gs.arrays(gs.integers({ minValue: 1820, maxValue: 2015 }), { minSize: count, maxSize: count })
      );
      const rawEdges = tc.draw(
        gs.arrays(
          gs.record({
            u: gs.integers({ minValue: 0, maxValue: count - 1 }),
            v: gs.integers({ minValue: 0, maxValue: count - 1 }),
            relation: gs.sampledFrom<'parent' | 'child' | 'spouse'>(['parent', 'child', 'spouse']),
          }),
          { minSize: 0, maxSize: count * 2 }
        )
      );
      const eventSpecs = tc.draw(
        gs.arrays(
          gs.record({
            p1: gs.integers({ minValue: 0, maxValue: count - 1 }),
            p2: gs.integers({ minValue: 0, maxValue: count - 1 }),
            mentionIdx: gs.integers({ minValue: 0, maxValue: count - 1 }),
            year: gs.integers({ minValue: 1850, maxValue: 2024 }),
            kind: gs.sampledFrom<'point_event' | 'residence_anchor'>(['point_event', 'residence_anchor']),
          }),
          { minSize: 1, maxSize: 10 }
        )
      );

      const places = [makePlace('plc_riverdale', 'Riverdale')];
      const people: RawPerson[] = Array.from({ length: count }, (_, idx) => {
        const by = birthYears[idx] ?? 1900;
        const isLiving = Boolean(livingFlags[idx]) || by > 1925;
        const uniqueGiven = `Qzxv${idx}Alder`;
        const uniqueSur = `Klm${idx}Test`;
        return {
          id: `per_${idx}`,
          slug: `person-${idx}`,
          full_name: `${uniqueGiven} ${uniqueSur}`,
          given_name: uniqueGiven,
          surname: uniqueSur,
          alt_names: [`AltQzxv${idx}`],
          sex: idx % 2 === 0 ? 'M' : 'F',
          is_living: isLiving,
          lineage_group: idx === 0 ? 'ancestor' : 'descendant',
          branch: 'alder_main',
          birth_edtf: `${by}-04-12`,
          death_edtf: isLiving ? '' : `${Math.min(by + 65, 1990)}`,
          portrait_url: `/media/portrait-${idx}.jpg`,
          thumb_url: `/media/thumb-${idx}.jpg`,
          pronunciation: { phonetic: `QZ-${idx}` },
        };
      });

      const livingPeople = people.filter((p) => p.is_living);
      const livingIds = new Set(livingPeople.map((p) => p.id));
      const livingTokens = livingPeople.flatMap((p) => [p.full_name, ...p.alt_names]);

      const sources: SourceRecord[] = [
        {
          id: 'src_vital',
          citation: livingPeople[0]
            ? `Vital Register mentioning ${livingPeople[0].full_name}`
            : 'Cedar County Vital Register',
          source_type: 'vital_record',
        },
      ];

      const kinship: KinshipEdge[] = [];
      const seenEdge = new Set<string>();
      for (const e of rawEdges) {
        if (e.u === e.v) continue;
        const k = `${e.u}|${e.v}|${e.relation}`;
        if (seenEdge.has(k)) continue;
        seenEdge.add(k);
        kinship.push({ from: `per_${e.u}`, to: `per_${e.v}`, relation: e.relation });
      }

      const events: RawEvent[] = eventSpecs.map((spec, idx) => {
        const mentioned = people[spec.mentionIdx]!;
        const participantIds = [...new Set([`per_${spec.p1}`, `per_${spec.p2}`])];
        return {
          id: `evt_${idx}`,
          title: `Gathering for ${mentioned.full_name}`,
          scope: 'family',
          event_kind: spec.kind,
          edtf_date: `${spec.year}-06-15`,
          place_id: 'plc_riverdale',
          summary: `Recorded with ${mentioned.full_name} (${mentioned.alt_names[0]}).`,
          photo_url: `/media/event-${idx}.jpg`,
          participants: participantIds.map((pid) => ({ person_id: pid, role: 'participant' })),
          sources: [
            {
              source_id: 'src_vital',
              confidence: 'high',
              citation_detail: `Page mentioning ${mentioned.full_name}`,
              scan_url: `/media/scan-${idx}.jpg`,
            },
          ],
        };
      });

      const media: MediaItem[] = people.map((p, idx) => ({
        id: `med_${idx}`,
        kind: 'portrait',
        person_id: p.id,
        person_ids: [p.id],
        event_id: events[idx % events.length]?.id ?? null,
        file: `/media/photo-${idx}.jpg`,
        caption: `Portrait of ${p.full_name}`,
      }));

      const narratives: Narrative[] = people.map((p, idx) => ({
        id: `nar_${idx}`,
        slug: `story-${idx}`,
        kind: 'biography',
        subject_person_id: p.id,
        title: `Biography of ${p.full_name}`,
        summary: `Life notes for ${p.full_name}`,
        person_ids: [p.id],
        place_ids: ['plc_riverdale'],
        event_ids: [],
        source_ids: ['src_vital'],
        body_md: `Detailed story mentioning ${p.full_name}.`,
      }));

      const { bundle } = compileArchive({
        people,
        events,
        places,
        sources,
        kinship,
        media,
        narratives,
        siteConfig: TEST_SITE_CONFIG,
        mode: 'public',
        generatedAt: FIXED_GENERATED_AT,
      });

      // 1. Living people have all restricted fields redacted
      for (const bp of bundle.people) {
        if (livingIds.has(bp.id)) {
          expect(bp.is_living).toBe(true);
          expect(bp.full_name).toBe('Living');
          expect(bp.given_name).toBe('Living');
          expect(bp.surname).toBe('');
          expect(bp.alt_names).toEqual([]);
          expect(bp.birth_edtf).toBe('');
          expect(bp.death_edtf).toBe('');
          expect(bp.birth_year).toBeNull();
          expect(bp.portrait_url).toBeNull();
          expect(bp.thumb_url).toBeNull();
          expect(bp.pronunciation).toBeUndefined();
        }
      }

      // 2. No living-only event survives; mixed events strip place, photo, scans, and living names
      for (const ev of bundle.events) {
        if (ev.participants.length > 0) {
          expect(ev.participants.every((pt) => livingIds.has(pt.person_id))).toBe(false);
        }
        const anyLiving = ev.participants.some((pt) => livingIds.has(pt.person_id));
        if (anyLiving) {
          expect(ev.place_id).toBeNull();
          expect(ev.photo_url).toBeUndefined();
          for (const src of ev.sources) {
            expect(src.citation_detail).toBeUndefined();
            expect(src.scan_url).toBeUndefined();
          }
          for (const token of livingTokens) {
            expect(ev.title).not.toContain(token);
            expect(ev.summary).not.toContain(token);
          }
        }
      }

      // 3. No living residence spans survive
      for (const span of bundle.residence_spans) {
        expect(livingIds.has(span.person_id)).toBe(false);
      }

      // 4. No living-linked media survives
      for (const m of bundle.media ?? []) {
        if (m.person_id) {
          expect(livingIds.has(m.person_id)).toBe(false);
        }
        for (const pid of m.person_ids ?? []) {
          expect(livingIds.has(pid)).toBe(false);
        }
      }

      // 5. No narrative retains a living subject or person_id, and linked narratives scrub living names
      for (const n of bundle.narratives ?? []) {
        if (n.subject_person_id) {
          expect(livingIds.has(n.subject_person_id)).toBe(false);
        }
        for (const pid of n.person_ids) {
          expect(livingIds.has(pid)).toBe(false);
        }
      }

      // 6. Sources scrub living full names
      for (const s of bundle.sources) {
        for (const lp of livingPeople) {
          expect(s.citation).not.toContain(lp.full_name);
        }
      }
    }, HEGEL_OPTS);
  });

  it('isPersonLivingPublic, redactSinglePerson, sanitizeForWrite, and validateMediaForPrivacy enforce privacy invariants', () => {
    hegel.test((tc) => {
      const refYear = tc.draw(gs.integers({ minValue: 2000, maxValue: 2050 }));
      const cutoff = tc.draw(gs.integers({ minValue: 80, maxValue: 120 }));
      const birthYear = tc.draw(gs.integers({ minValue: 1850, maxValue: 2040 }));
      const mode = tc.draw(gs.sampledFrom<BuildMode>(['public', 'private']));
      const given = tc.draw(safeWordGen);
      const surname = tc.draw(safeWordGen);

      // Undated record with no death is conservatively living
      expect(
        isPersonLivingPublic({
          explicitLiving: false,
          hasDeathOrBurial: false,
          birthYear: null,
          earliestEventYear: null,
          referenceYear: refYear,
          livingCutoffYears: cutoff,
        })
      ).toBe(true);

      // Explicit death overrides age cutoff when explicitLiving is false
      expect(
        isPersonLivingPublic({
          explicitLiving: false,
          hasDeathOrBurial: true,
          birthYear,
          earliestEventYear: birthYear,
          referenceYear: refYear,
          livingCutoffYears: cutoff,
        })
      ).toBe(false);

      // Explicit living always wins
      expect(
        isPersonLivingPublic({
          explicitLiving: true,
          hasDeathOrBurial: true,
          birthYear: 1850,
          earliestEventYear: 1850,
          referenceYear: refYear,
          livingCutoffYears: cutoff,
        })
      ).toBe(true);

      // Monotonicity: if born in year Y is living, born in Y+1 is also living
      const livingY = isPersonLivingPublic({
        explicitLiving: false,
        hasDeathOrBurial: false,
        birthYear,
        earliestEventYear: null,
        referenceYear: refYear,
        livingCutoffYears: cutoff,
      });
      const livingYPlus1 = isPersonLivingPublic({
        explicitLiving: false,
        hasDeathOrBurial: false,
        birthYear: birthYear + 1,
        earliestEventYear: null,
        referenceYear: refYear,
        livingCutoffYears: cutoff,
      });
      if (livingY) {
        expect(livingYPlus1).toBe(true);
      }

      // Single-person redaction and write sanitization
      const livingPerson: RawPerson = {
        ...makeRawPerson(0, { given, surname, birthYear: 1985, isLiving: true }),
        alt_names: [`${given} Alt`],
        birth_edtf: '1985-08-22',
        portrait_url: '/media/secret.jpg',
        thumb_url: '/media/secret-thumb.jpg',
        pronunciation: { phonetic: 'SECRET' },
      };

      const redacted = redactSinglePerson(livingPerson, mode, { privacy: TEST_SITE_CONFIG.privacy });
      expect(redacted.portrait_url).toBeNull();
      expect(redacted.thumb_url).toBeNull();
      expect(redacted.pronunciation).toBeUndefined();
      if (mode === 'public') {
        expect(redacted.full_name).toBe('Living');
        expect(redacted.birth_edtf).toBe('');
      } else {
        expect(redacted.birth_edtf).toBe('1985');
      }

      const sanitizedPerson = sanitizePersonForWrite(livingPerson, TEST_SITE_CONFIG.privacy, 2026);
      expect(sanitizedPerson.birth_edtf).toBe('1985');
      expect(sanitizedPerson.portrait_url).toBeNull();

      const livingEvent: RawEvent = {
        id: 'evt_living',
        title: 'Birth',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1985-08-22',
        place_id: 'plc_1',
        summary: 'Secret hospital address',
        photo_url: '/media/secret-ev.jpg',
        participants: [{ person_id: livingPerson.id, role: 'subject' }],
        sources: [
          { source_id: 'src_1', confidence: 'high', citation_detail: 'Private cert', scan_url: '/x.jpg' },
        ],
      };
      const livingIdSet = new Set([livingPerson.id]);
      const sanitizedEvent = sanitizeEventForWrite(livingEvent, livingIdSet, TEST_SITE_CONFIG.privacy);
      expect(sanitizedEvent.edtf_date).toBe('1985');
      expect(sanitizedEvent.place_id).toBeNull();
      expect(sanitizedEvent.photo_url).toBeUndefined();
      expect(sanitizedEvent.sources[0]?.citation_detail).toBeUndefined();
      expect(sanitizedEvent.sources[0]?.scan_url).toBeUndefined();

      // Media linked to living person is always rejected
      const mediaCheck = validateMediaForPrivacy(
        { id: 'med_bad', person_id: livingPerson.id, person_ids: [livingPerson.id], event_id: null },
        livingIdSet
      );
      expect(mediaCheck.ok).toBe(false);
      expect(() =>
        assertMediaAllowedForPrivacy(
          { id: 'med_bad', person_id: null, person_ids: [], event_id: livingEvent.id },
          livingIdSet,
          new Map([[livingEvent.id, livingEvent]])
        )
      ).toThrow(PrivacyViolationError);

      const filtered = applyPrivacyFilter(
        [livingPerson],
        [
          {
            ...livingEvent,
            time_min: 5712,
            time_max: 5712,
            year: 1985,
            display_date: 'Aug 22, 1985',
            place_ancestors: ['plc_1'],
          } as ArchiveEvent,
        ],
        [],
        mode,
        { privacy: TEST_SITE_CONFIG.privacy }
      );
      expect(filtered.people[0]?.portrait_url).toBeNull();
      if (mode === 'public') {
        expect(filtered.events).toEqual([]);
      } else {
        expect(filtered.events[0]?.place_id).toBeNull();
        expect(filtered.events[0]?.edtf_date).toBe('1985');
      }
    }, HEGEL_OPTS);
  });
});

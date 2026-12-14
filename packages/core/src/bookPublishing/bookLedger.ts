import { z } from 'zod';

export const BOOK_LEDGER_SCHEMA_VERSION = 2 as const;

export const BOOK_LEDGER_EDITION_TIERS = ['public', 'private'] as const;
export const BookLedgerEditionTierSchema = z.enum(BOOK_LEDGER_EDITION_TIERS);
export type BookLedgerEditionTier = z.infer<typeof BookLedgerEditionTierSchema>;

export const BOOK_LEDGER_NUMBERING_SYSTEMS = ['ngsq-modified-register'] as const;
export const BookLedgerNumberingSystemSchema = z.enum(BOOK_LEDGER_NUMBERING_SYSTEMS);
export type BookLedgerNumberingSystem = z.infer<typeof BookLedgerNumberingSystemSchema>;

export const BOOK_LEDGER_STATUSES_AT_PRINT = [
  'full_dossier',
  'living_minimal',
  'living_child_listed',
  'living_spouse_listed',
] as const;
export const BookLedgerStatusAtPrintSchema = z.enum(BOOK_LEDGER_STATUSES_AT_PRINT);
export type BookLedgerStatusAtPrint = z.infer<typeof BookLedgerStatusAtPrintSchema>;

/**
 * Valid NGSQ Modified Register number:
 * - Main descendant sequence: `1`, `45`, `45a`, `45b`, `45aa`
 * - Omitted-sibling addenda (never collides with spouse letters): `45.1`, `45.1a`, `A-12.1`
 * - Prefixed ancestral/unplaced tracks: `A-1`, `A-1a`, `B-12`, `U-1`
 * - NEHGS backward pre-progenitor generation superscripts: `A1`, `B1`, `R-A1`, `R-B2a`
 */
export const BOOK_REGISTER_NUMBER_PATTERN =
  /^(?:[A-Z][A-Z0-9]*-)?(?:[A-Z]+)?[1-9][0-9]*(?:\.[1-9][0-9]*)?[a-z]*$/;

export const BookRegisterNumberSchema = z
  .string()
  .min(1)
  .regex(
    BOOK_REGISTER_NUMBER_PATTERN,
    'Register number must follow NGSQ Modified Register notation (for example 1, 1a, 45.1, A-1, R-A1, or U-1).'
  );

export const BookSpouseSuffixSchema = z
  .string()
  .regex(/^[a-z]+$/, 'Spouse suffix must be lowercase ASCII letters (a, b, c, ...).');

export const BookLedgerFrozenVolumeSchema = z
  .object({
    volumeNumber: z.number().int().min(1),
    editionYear: z.number().int().min(1800).max(3000),
    sections: z.array(z.string().min(1)).min(1),
    entryCount: z.number().int().min(0),
  })
  .strict();
export type BookLedgerFrozenVolume = z.infer<typeof BookLedgerFrozenVolumeSchema>;

export const BookLedgerAppearanceSchema = z
  .object({
    volumeNumber: z.number().int().min(1),
    editionYear: z.number().int().min(1800).max(3000),
    sectionId: z.string().min(1),
    generation: z.number().int(),
    statusAtPrint: BookLedgerStatusAtPrintSchema,
  })
  .strict();
export type BookLedgerAppearance = z.infer<typeof BookLedgerAppearanceSchema>;

export const BookLedgerPrintedFactsSchema = z
  .object({
    displayName: z.string().min(1),
    birthYear: z.number().int().min(1).max(3000).nullable(),
    deathYear: z.number().int().min(1).max(3000).nullable(),
  })
  .strict();
export type BookLedgerPrintedFacts = z.infer<typeof BookLedgerPrintedFactsSchema>;

export const BookLedgerPersonEntrySchema = z
  .object({
    registerNumber: BookRegisterNumberSchema.nullable(),
    listedUnderRegisterNumber: BookRegisterNumberSchema.optional(),
    highestSpouseSuffix: BookSpouseSuffixSchema.nullable(),
    appearances: z.array(BookLedgerAppearanceSchema).min(1),
    statusAtPrint: BookLedgerStatusAtPrintSchema,
    printedFacts: BookLedgerPrintedFactsSchema,
  })
  .strict()
  .superRefine((entry, ctx) => {
    if (entry.statusAtPrint !== 'living_child_listed' && entry.registerNumber === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['registerNumber'],
        message: `Entry with statusAtPrint="${entry.statusAtPrint}" must carry a non-null registerNumber.`,
      });
    }
    if (
      entry.statusAtPrint === 'living_child_listed' &&
      entry.registerNumber === null &&
      !entry.listedUnderRegisterNumber
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['listedUnderRegisterNumber'],
        message: 'Unnumbered living_child_listed entries must record listedUnderRegisterNumber.',
      });
    }
  });
export type BookLedgerPersonEntry = z.infer<typeof BookLedgerPersonEntrySchema>;

export const BookLedgerV2Schema = z
  .object({
    schemaVersion: z.literal(BOOK_LEDGER_SCHEMA_VERSION),
    editionTier: BookLedgerEditionTierSchema,
    numberingSystem: BookLedgerNumberingSystemSchema,
    sequences: z.record(z.string(), z.number().int().min(1)),
    frozenVolumes: z.array(BookLedgerFrozenVolumeSchema),
    people: z.record(z.string(), BookLedgerPersonEntrySchema),
    aliases: z.record(z.string(), z.string().min(1)),
  })
  .strict()
  .superRefine((ledger, ctx) => {
    const seenVolumes = new Set<number>();
    ledger.frozenVolumes.forEach((vol, idx) => {
      if (seenVolumes.has(vol.volumeNumber)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['frozenVolumes', idx, 'volumeNumber'],
          message: `Duplicate frozen volume number ${vol.volumeNumber}.`,
        });
      }
      seenVolumes.add(vol.volumeNumber);
    });

    const seenRegisterNumbers = new Map<string, string>();
    for (const [personId, entry] of Object.entries(ledger.people)) {
      if (ledger.editionTier === 'public') {
        if (entry.statusAtPrint !== 'full_dossier') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['people', personId, 'statusAtPrint'],
            message: `Tier 1 public ledger cannot store living status "${entry.statusAtPrint}" for "${personId}".`,
          });
        }
        entry.appearances.forEach((app, appIdx) => {
          if (app.statusAtPrint !== 'full_dossier') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['people', personId, 'appearances', appIdx, 'statusAtPrint'],
              message: `Tier 1 public ledger cannot store living appearance "${app.statusAtPrint}" for "${personId}".`,
            });
          }
        });
      }

      if (entry.registerNumber !== null) {
        const owner = seenRegisterNumbers.get(entry.registerNumber);
        if (owner !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['people', personId, 'registerNumber'],
            message: `Duplicate registerNumber "${entry.registerNumber}" shared by "${owner}" and "${personId}".`,
          });
        } else {
          seenRegisterNumbers.set(entry.registerNumber, personId);
        }
      }
    }

    for (const [oldId, canonicalId] of Object.entries(ledger.aliases)) {
      if (oldId === canonicalId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['aliases', oldId],
          message: `Alias "${oldId}" cannot point to itself.`,
        });
      }
    }
  });
export type BookLedgerV2 = z.infer<typeof BookLedgerV2Schema>;

export class BookLedgerEditionMismatchError extends Error {
  readonly ledgerEdition: BookLedgerEditionTier;
  readonly requestedEdition: BookLedgerEditionTier;

  constructor(ledgerEdition: BookLedgerEditionTier, requestedEdition: BookLedgerEditionTier) {
    super(
      `Book ledger edition mismatch: cannot apply a "${ledgerEdition}" ledger to a "${requestedEdition}" build.`
    );
    this.name = 'BookLedgerEditionMismatchError';
    this.ledgerEdition = ledgerEdition;
    this.requestedEdition = requestedEdition;
  }
}

export function parseBookLedgerV2(input: unknown): BookLedgerV2 {
  return BookLedgerV2Schema.parse(input);
}

export function createEmptyBookLedgerV2(editionTier: BookLedgerEditionTier): BookLedgerV2 {
  return {
    schemaVersion: BOOK_LEDGER_SCHEMA_VERSION,
    editionTier,
    numberingSystem: 'ngsq-modified-register',
    sequences: { '': 1 },
    frozenVolumes: [],
    people: {},
    aliases: {},
  };
}

export function assertLedgerEditionMatches(
  ledger: BookLedgerV2,
  requestedEdition: BookLedgerEditionTier
): void {
  if (ledger.editionTier !== requestedEdition) {
    throw new BookLedgerEditionMismatchError(ledger.editionTier, requestedEdition);
  }
}

/**
 * Resolves an old or merged person ID through the append-only `aliases` map with cycle protection.
 */
export function resolveCanonicalPersonId(
  aliases: Readonly<Record<string, string>>,
  personId: string
): string {
  let current = personId;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    const next = Object.hasOwn(aliases, current) ? aliases[current] : undefined;
    if (!next) {
      break;
    }
    current = next;
  }
  return current;
}

/**
 * Normalizes a track prefix: `""` for main sequence, or uppercase `"<CODE>-"` (for example `"A-"`).
 */
export function normalizeTrackPrefix(rawPrefix?: string | null): string {
  const trimmed = (rawPrefix ?? '').trim().toUpperCase();
  if (!trimmed) {
    return '';
  }
  const clean = trimmed.replace(/-+$/, '');
  return `${clean}-`;
}

/**
 * Computes the next sequential lowercase alphabetic spouse suffix (`null -> "a"`, `"a" -> "b"`, `"z" -> "aa"`).
 */
export function nextSpouseSuffix(currentHighest: string | null): string {
  if (!currentHighest) {
    return 'a';
  }
  const lower = currentHighest.toLowerCase();
  const chars = lower.split('');
  let carry = 1;
  for (let i = chars.length - 1; i >= 0 && carry > 0; i -= 1) {
    const code = lower.charCodeAt(i) - 97 + carry;
    if (code >= 26) {
      chars[i] = 'a';
      carry = 1;
    } else {
      chars[i] = String.fromCharCode(97 + code);
      carry = 0;
    }
  }
  if (carry > 0) {
    chars.unshift('a');
  }
  return chars.join('');
}

/**
 * Converts a 1-based pre-progenitor step count (`1 = parent of #1`, `2 = grandparent`, `3 = great-grandparent`)
 * into NEHGS backward generation letters (`A`, `B`, `C`, ..., `AA`).
 */
export function formatPreProgenitorLetter(stepsAboveProgenitor: number): string {
  if (!Number.isInteger(stepsAboveProgenitor) || stepsAboveProgenitor < 1) {
    throw new RangeError(
      `stepsAboveProgenitor must be a positive integer, received ${stepsAboveProgenitor}.`
    );
  }
  let n = stepsAboveProgenitor;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Formats an NEHGS backward pre-progenitor register number (for example `"A1"`, `"B1"`, `"R-A1"`).
 */
export function formatPreProgenitorRegisterNumber(
  trackPrefix: string,
  stepsAboveProgenitor: number,
  ordinal = 1,
  spouseSuffix?: string
): string {
  if (!Number.isInteger(ordinal) || ordinal < 1) {
    throw new RangeError(`Pre-progenitor ordinal must be a positive integer, received ${ordinal}.`);
  }
  const normPrefix = normalizeTrackPrefix(trackPrefix);
  const letter = formatPreProgenitorLetter(stepsAboveProgenitor);
  const suffix = spouseSuffix ? spouseSuffix.toLowerCase() : '';
  return `${normPrefix}${letter}${ordinal}${suffix}`;
}

/**
 * Formats an omitted-sibling addendum register number (`"45"` + `1` -> `"45.1"`).
 * Strips any spouse letter from the base so omitted-sibling addenda NEVER collide with spouse letters `a`, `b`, `c`.
 */
export function formatOmittedSiblingRegisterNumber(
  baseRegisterNumber: string,
  addendumOrdinal: number,
  spouseSuffix?: string
): string {
  if (!Number.isInteger(addendumOrdinal) || addendumOrdinal < 1) {
    throw new RangeError(`addendumOrdinal must be a positive integer, received ${addendumOrdinal}.`);
  }
  const baseWithoutSpouse = baseRegisterNumber.replace(/[a-z]+$/, '');
  const baseWithoutAddendum = baseWithoutSpouse.replace(/\.[0-9]+$/, '');
  const suffix = spouseSuffix ? spouseSuffix.toLowerCase() : '';
  return `${baseWithoutAddendum}.${addendumOrdinal}${suffix}`;
}

const ROMAN_VALUES: readonly (readonly [number, string])[] = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

export function formatVolumeRoman(volumeNumber: number): string {
  if (!Number.isInteger(volumeNumber) || volumeNumber < 1) {
    return String(volumeNumber);
  }
  let rem = volumeNumber;
  let out = '';
  for (const [val, sym] of ROMAN_VALUES) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

/**
 * Formats a format-independent cross-volume continuation citation using Volume + Register Number.
 * Never embeds a format-coupled scalar page number.
 */
export function formatContinuationCitation(volumeNumber: number, registerNumber: string): string {
  return `Continued from Vol. ${formatVolumeRoman(volumeNumber)}, no. ${registerNumber}`;
}

export interface BookLedgerErratumChange {
  readonly field: 'displayName' | 'birthYear' | 'deathYear';
  readonly previousValue: string;
  readonly currentValue: string;
  readonly summary: string;
}

/**
 * Compares frozen `printedFacts` against current archive facts to generate Additions & Corrections notes.
 * Excludes the expected living-to-deceased deathYear addition when `ignoreLivingToDeceased` is true
 * (those belong in Section 1 Biographical Completions rather than errata).
 */
export function detectPrintedFactsErrata(
  prior: BookLedgerPrintedFacts,
  current: BookLedgerPrintedFacts,
  options?: { readonly ignoreLivingToDeceased?: boolean | undefined }
): readonly BookLedgerErratumChange[] {
  const changes: BookLedgerErratumChange[] = [];
  if (prior.displayName !== current.displayName) {
    changes.push({
      field: 'displayName',
      previousValue: prior.displayName,
      currentValue: current.displayName,
      summary: `Name corrected from "${prior.displayName}" to "${current.displayName}"`,
    });
  }
  if (prior.birthYear !== current.birthYear) {
    const prev = prior.birthYear !== null ? String(prior.birthYear) : 'unknown';
    const curr = current.birthYear !== null ? String(current.birthYear) : 'unknown';
    changes.push({
      field: 'birthYear',
      previousValue: prev,
      currentValue: curr,
      summary: `Birth year corrected from ${prev} to ${curr}`,
    });
  }
  if (prior.deathYear !== current.deathYear) {
    const isExpectedDeceasedTransition =
      options?.ignoreLivingToDeceased === true && prior.deathYear === null && current.deathYear !== null;
    if (!isExpectedDeceasedTransition) {
      const prev = prior.deathYear !== null ? String(prior.deathYear) : 'unknown';
      const curr = current.deathYear !== null ? String(current.deathYear) : 'unknown';
      changes.push({
        field: 'deathYear',
        previousValue: prev,
        currentValue: curr,
        summary: `Death year corrected from ${prev} to ${curr}`,
      });
    }
  }
  return changes;
}

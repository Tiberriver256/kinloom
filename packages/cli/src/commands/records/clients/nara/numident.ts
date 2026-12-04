export interface NumidentFileUnitSpec {
  readonly code: string;
  readonly fileUnit: string;
  readonly label: string;
}

export interface NumidentTableSpec {
  readonly dt: string;
  readonly fileUnit: string;
  readonly fileUnitCode: 'numident-apps' | 'numident-deaths' | 'numident-claims';
  readonly rangeLabel: string;
  readonly label: string;
}

export interface AadNumidentParents {
  readonly father: string | null;
  readonly mother: string | null;
}

export interface AadNumidentRecord {
  readonly name: string | null;
  readonly first_name: string | null;
  readonly middle_name: string | null;
  readonly last_name: string | null;
  readonly birth_date: string | null;
  readonly death_date: string | null;
  readonly birthplace: string | null;
  readonly residence_zip: string | null;
  readonly parents: AadNumidentParents | null;
  readonly record_group: 'RG 47';
  readonly series: '5057';
  readonly file_unit: string | null;
  readonly table_id: string | null;
  readonly source_url: string;
  readonly citation: string;
}

export const NUMIDENT_RECORD_GROUP = 'RG 47' as const;
export const NUMIDENT_SERIES = '5057' as const;

export const NUMIDENT_FILE_UNITS: Readonly<Record<string, NumidentFileUnitSpec>> = {
  '5138': {
    code: 'numident-apps',
    fileUnit: '5138',
    label: 'Application (SS-5) Files, 1936–2007',
  },
  '5158': {
    code: 'numident-claims',
    fileUnit: '5158',
    label: 'Claim Files, 1936–2007',
  },
  '5058': {
    code: 'numident-deaths',
    fileUnit: '5058',
    label: 'Death Files, 1936–2007',
  },
};

function makeTable(
  dt: string,
  fileUnit: '5138' | '5058' | '5158',
  fileUnitCode: 'numident-apps' | 'numident-deaths' | 'numident-claims',
  fileUnitName: string,
  rangeLabel: string
): readonly [string, NumidentTableSpec] {
  return [
    dt,
    {
      dt,
      fileUnit,
      fileUnitCode,
      rangeLabel,
      label: `${fileUnitName} (Last Names ${rangeLabel})`,
    },
  ];
}

export const NUMIDENT_TABLES: Readonly<Record<string, NumidentTableSpec>> = Object.fromEntries([
  // Application (SS-5) Files, f=5138
  makeTable('3446', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'A through B'),
  makeTable('3447', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'C through D'),
  makeTable('3428', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'E through G'),
  makeTable('3429', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'H through J'),
  makeTable('3430', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'K through L'),
  makeTable('3432', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'M through N'),
  makeTable('3433', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'O through R'),
  makeTable('3434', '5138', 'numident-apps', 'Application (SS-5) Files, 1936–2007', 'S through T'),
  makeTable(
    '3435',
    '5138',
    'numident-apps',
    'Application (SS-5) Files, 1936–2007',
    'U through Z and non-alphabetic'
  ),
  // Death Files, f=5058
  makeTable('3400', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'A through B'),
  makeTable('3401', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'C through D'),
  makeTable('3402', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'E through G'),
  makeTable('3403', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'H through J'),
  makeTable('3404', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'K through L'),
  makeTable('3405', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'M through O'),
  makeTable('3406', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'P through R'),
  makeTable('3407', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'S through T'),
  makeTable('3408', '5058', 'numident-deaths', 'Death Files, 1936–2007', 'U through Z and non-alphabetic'),
  // Claim Files, f=5158
  makeTable('3440', '5158', 'numident-claims', 'Claim Files, 1936–2007', 'A through C'),
  makeTable('3441', '5158', 'numident-claims', 'Claim Files, 1936–2007', 'D through G'),
  makeTable('3442', '5158', 'numident-claims', 'Claim Files, 1936–2007', 'H through L'),
  makeTable('3443', '5158', 'numident-claims', 'Claim Files, 1936–2007', 'M through Q'),
  makeTable('3444', '5158', 'numident-claims', 'Claim Files, 1936–2007', 'R through T'),
  makeTable('3445', '5158', 'numident-claims', 'Claim Files, 1936–2007', 'U through Z'),
]);

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, string>> = {
  january: '01',
  jan: '01',
  february: '02',
  feb: '02',
  march: '03',
  mar: '03',
  april: '04',
  apr: '04',
  may: '05',
  june: '06',
  jun: '06',
  july: '07',
  jul: '07',
  august: '08',
  aug: '08',
  september: '09',
  sep: '09',
  sept: '09',
  october: '10',
  oct: '10',
  november: '11',
  nov: '11',
  december: '12',
  dec: '12',
};

const NUMIDENT_DB_CODES = new Set([
  'numident',
  'numident-apps',
  'numident-claims',
  'numident-deaths',
  '5057',
  '5138',
  '5158',
  '5058',
]);

export function isNumidentDatabase(database: string | null | undefined): boolean {
  if (!database) {
    return false;
  }
  return NUMIDENT_DB_CODES.has(database.trim().toLowerCase());
}

export function isNumidentTable(tableId: string | null | undefined): boolean {
  if (!tableId) {
    return false;
  }
  return Object.hasOwn(NUMIDENT_TABLES, tableId.trim());
}

export function resolveNumidentFileUnit(
  database: string | null | undefined,
  tableId: string | null | undefined
): string | null {
  if (tableId) {
    const spec = NUMIDENT_TABLES[tableId.trim()];
    if (spec) {
      return spec.fileUnit;
    }
  }
  if (!database) {
    return null;
  }
  const lower = database.trim().toLowerCase();
  if (lower === 'numident-apps' || lower === '5138') return '5138';
  if (lower === 'numident-claims' || lower === '5158') return '5158';
  if (lower === 'numident-deaths' || lower === '5058') return '5058';
  return null;
}

function normalizeFieldKey(key: string): string {
  return key
    .toUpperCase()
    .replaceAll('\u2019', "'")
    .replace(/[^A-Z0-9'() ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildNormalizedFieldMap(fields: Readonly<Record<string, string>>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(fields)) {
    const cleanVal = v
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanVal) {
      continue;
    }
    const normKey = normalizeFieldKey(k);
    if (normKey && !map.has(normKey)) {
      map.set(normKey, cleanVal);
    }
  }
  return map;
}

function pickField(map: ReadonlyMap<string, string>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = map.get(key);
    if (val) {
      return val;
    }
  }
  return null;
}

function joinParts(parts: readonly (string | null | undefined)[], sep = ' '): string | null {
  const filtered = parts.map((p) => p?.trim() ?? '').filter((p) => p.length > 0);
  return filtered.length > 0 ? filtered.join(sep) : null;
}

function parseMonthToken(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw.trim().toLowerCase();
  const named = MONTH_NAME_TO_NUMBER[cleaned];
  if (named) {
    return named;
  }
  const numMatch = /^(\d{1,2})\b/.exec(cleaned);
  if (numMatch?.[1]) {
    const num = Number.parseInt(numMatch[1], 10);
    if (num >= 1 && num <= 12) {
      return String(num).padStart(2, '0');
    }
  }
  return null;
}

function parseDayToken(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const numMatch = /^(\d{1,2})$/.exec(raw.trim());
  if (!numMatch?.[1]) {
    return null;
  }
  const num = Number.parseInt(numMatch[1], 10);
  if (num >= 1 && num <= 31) {
    return String(num).padStart(2, '0');
  }
  return null;
}

function parseYearToken(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const yearMatch = /\b(\d{4})\b/.exec(raw.trim());
  return yearMatch?.[1] ?? null;
}

export function formatNumidentDate(parts: {
  readonly year: string | null;
  readonly month: string | null;
  readonly day: string | null;
  readonly fallback: string | null;
}): string | null {
  const year = parseYearToken(parts.year);
  const month = parseMonthToken(parts.month);
  const day = parseDayToken(parts.day);

  if (year && month && day) {
    return `${year}-${month}-${day}`;
  }
  if (year && month) {
    return `${year}-${month}`;
  }
  if (year) {
    return year;
  }
  const fallback = parts.fallback?.trim() ?? '';
  return fallback.length > 0 ? fallback : null;
}

export function buildNumidentCitation(options: {
  readonly fileUnit: string | null;
  readonly tableId: string | null;
  readonly recordId: string | null;
  readonly sourceUrl: string;
}): string {
  const tableSpec = options.tableId ? NUMIDENT_TABLES[options.tableId] : undefined;
  const resolvedFileUnit = options.fileUnit ?? tableSpec?.fileUnit ?? null;
  const fileUnitSpec = resolvedFileUnit ? NUMIDENT_FILE_UNITS[resolvedFileUnit] : undefined;

  const segments: string[] = [
    'Social Security Administration, Numerical Identification Files (NUMIDENT), 1936–2007',
    `${NUMIDENT_RECORD_GROUP}, Series ${NUMIDENT_SERIES}`,
  ];
  if (tableSpec) {
    segments.push(tableSpec.label);
  } else if (fileUnitSpec) {
    segments.push(fileUnitSpec.label);
  }
  if (options.tableId) {
    segments.push(`Table dt=${options.tableId}`);
  }
  if (options.recordId) {
    segments.push(`record ${options.recordId}`);
  }
  return `${segments.join(', ')}; National Archives and Records Administration, Access to Archival Databases (${options.sourceUrl}).`;
}

export function hasNumidentFieldSignals(fields: Readonly<Record<string, string>>): boolean {
  const map = buildNormalizedFieldMap(fields);
  return (
    map.has('SOCIAL SECURITY NUMBER') ||
    map.has('DATE OF BIRTH (YEAR)') ||
    map.has('DATE OF DEATH (YEAR)') ||
    map.has('PLACE OF BIRTH CITY') ||
    map.has('STATE OR FOREIGN COUNTRY OF BIRTH') ||
    map.has("MOTHER'S LAST NAME") ||
    map.has("FATHER'S LAST NAME")
  );
}

export function parseNumidentFields(
  fields: Readonly<Record<string, string>>,
  meta: {
    readonly database: string | null;
    readonly tableId: string | null;
    readonly recordId: string | null;
    readonly sourceUrl: string;
  }
): AadNumidentRecord {
  const map = buildNormalizedFieldMap(fields);

  const firstName = joinParts([
    pickField(map, ['FIRST NAME', 'GIVEN NAME']),
    pickField(map, ['FIRST NAME OVERFLOW']),
  ]);
  const middleName = joinParts([pickField(map, ['MIDDLE NAME']), pickField(map, ['MIDDLE NAME OVERFLOW'])]);
  const lastName = joinParts([
    pickField(map, ['LAST NAME', 'SURNAME']),
    pickField(map, ['LAST NAME OVERFLOW']),
  ]);
  const suffix = pickField(map, ['SUFFIX NAME', 'SUFFIX']);
  const combinedName =
    joinParts([firstName, middleName, lastName, suffix]) ?? pickField(map, ['NAME', 'FULL NAME']);

  const birthDate = formatNumidentDate({
    year: pickField(map, ['DATE OF BIRTH (YEAR)', 'BIRTH YEAR']),
    month: pickField(map, ['DATE OF BIRTH (MONTH)', 'BIRTH MONTH']),
    day: pickField(map, ['DATE OF BIRTH (DAY)', 'BIRTH DAY']),
    fallback: pickField(map, ['DATE OF BIRTH', 'BIRTH DATE']),
  });

  const deathDate = formatNumidentDate({
    year: pickField(map, ['DATE OF DEATH (YEAR)', 'DEATH YEAR']),
    month: pickField(map, ['DATE OF DEATH (MONTH)', 'DEATH MONTH']),
    day: pickField(map, ['DATE OF DEATH (DAY)', 'DEATH DAY']),
    fallback: pickField(map, ['DATE OF DEATH', 'DEATH DATE']),
  });

  const birthCity = joinParts([
    pickField(map, ['PLACE OF BIRTH CITY', 'BIRTH CITY']),
    pickField(map, ['PLACE OF BIRTH CITY OVERFLOW']),
  ]);
  const birthState = pickField(map, [
    'STATE OR FOREIGN COUNTRY OF BIRTH',
    'PLACE OF BIRTH STATE',
    'BIRTH STATE',
  ]);
  const birthplace =
    joinParts([birthCity, birthState], ', ') ?? pickField(map, ['PLACE OF BIRTH', 'BIRTHPLACE']);

  const residenceZip = pickField(map, ['RESIDENCE ZIP CODE', 'ZIP CODE']);

  const fatherName =
    joinParts([
      pickField(map, ["FATHER'S FIRST NAME", 'FATHER FIRST NAME']),
      pickField(map, ["FATHER'S MIDDLE NAME", 'FATHER MIDDLE NAME']),
      pickField(map, ["FATHER'S LAST NAME", 'FATHER LAST NAME']),
      pickField(map, ["FATHER'S SUFFIX NAME"]),
    ]) ?? pickField(map, ["FATHER'S NAME", 'FATHER']);

  const motherName =
    joinParts([
      pickField(map, ["MOTHER'S FIRST NAME", 'MOTHER FIRST NAME']),
      pickField(map, ["MOTHER'S MIDDLE NAME", 'MOTHER MIDDLE NAME']),
      pickField(map, ["MOTHER'S LAST NAME", 'MOTHER LAST NAME']),
      pickField(map, ["MOTHER'S SUFFIX NAME"]),
    ]) ?? pickField(map, ["MOTHER'S NAME", 'MOTHER']);

  const parents: AadNumidentParents | null =
    fatherName || motherName ? { father: fatherName, mother: motherName } : null;

  const fileUnit = resolveNumidentFileUnit(meta.database, meta.tableId);
  const citation = buildNumidentCitation({
    fileUnit,
    tableId: meta.tableId,
    recordId: meta.recordId,
    sourceUrl: meta.sourceUrl,
  });

  return {
    name: combinedName,
    first_name: firstName,
    middle_name: middleName,
    last_name: lastName,
    birth_date: birthDate,
    death_date: deathDate,
    birthplace,
    residence_zip: residenceZip,
    parents,
    record_group: NUMIDENT_RECORD_GROUP,
    series: NUMIDENT_SERIES,
    file_unit: fileUnit,
    table_id: meta.tableId,
    source_url: meta.sourceUrl,
    citation,
  };
}

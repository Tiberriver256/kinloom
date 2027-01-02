import { redactSensitiveCitationDetail } from './citations.js';

export interface GedcomSourMeta {
  xref: string;
  title: string;
  author: string;
  publisher: string;
  repoXref: string;
}

export interface GedcomObje {
  xref: string;
  title: string;
  form: string;
  mtype: string;
  width: number | null;
  height: number | null;
  date: string;
}

export interface GedcomEvent {
  tag: string;
  date: string;
  place: string;
  notes: string[];
  sources: { sourXref: string; page: string }[];
}

export interface GedcomNameEntry {
  raw: string;
  fullName: string;
  givenName: string;
  surname: string;
  nameType?: string | undefined;
}

export interface GedcomSnote {
  xref: string;
  text: string;
  sources: string[];
}

export interface GedcomIndi {
  xref: string;
  fullName: string;
  givenName: string;
  surname: string;
  altNames: string[];
  nameEntries: GedcomNameEntry[];
  sex: string;
  famc: string[];
  fams: string[];
  events: GedcomEvent[];
  sources: string[];
  objes: string[];
  snotes: string[];
  notes: string[];
  resn?: string | undefined;
}

export interface GedcomFam {
  xref: string;
  husb: string;
  wife: string;
  children: string[];
  marr?: GedcomEvent | undefined;
  events: GedcomEvent[];
  sources: string[];
  snotes: string[];
  notes: string[];
}

/**
 * Parsed GEDCOM 5.5.1 or 7.0 records keyed by cross-reference identifier (such as `@I1@`).
 */
export interface GedcomParseResult {
  repos: Map<string, string>;
  sours: Map<string, GedcomSourMeta>;
  objes: Map<string, GedcomObje>;
  indis: Map<string, GedcomIndi>;
  fams: Map<string, GedcomFam>;
  snotes: Map<string, GedcomSnote>;
  eventPages: Map<string, string[]>;
  indiObjes: Map<string, Set<string>>;
}

/**
 * Unescapes doubled GEDCOM `@` sequences (`@@` -> `@`) in a tag value.
 *
 * @param value - Raw GEDCOM tag value.
 * @returns Unescaped string value.
 */
export function unescapeGedcomValue(value: string): string {
  return value.includes('@@') ? value.replaceAll('@@', '@') : value;
}

function collapseAsciiSpacesTrim(s: string): string {
  const len = s.length;
  let start = 0;
  while (start < len && s.charCodeAt(start) <= 32) {
    start += 1;
  }
  let end = len;
  while (end > start && s.charCodeAt(end - 1) <= 32) {
    end -= 1;
  }
  if (start >= end) {
    return '';
  }
  let needsCollapse = false;
  for (let i = start; i < end; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 32 || (c === 32 && i + 1 < end && s.charCodeAt(i + 1) <= 32)) {
      needsCollapse = true;
      break;
    }
  }
  const sub = start === 0 && end === len ? s : s.slice(start, end);
  return needsCollapse ? sub.replaceAll(/\s+/g, ' ') : sub;
}

/**
 * Splits a GEDCOM `NAME` payload (for example, `'Sidney /Jones/'`) into given and surname parts.
 *
 * @param rawVal - Raw GEDCOM `NAME` tag payload.
 * @returns Parsed {@link GedcomNameEntry} with `fullName`, `givenName`, and `surname`.
 */
export function parseGedcomNameValue(rawVal: string): GedcomNameEntry {
  const unescaped = unescapeGedcomValue(rawVal);
  const firstSlash = unescaped.indexOf('/');
  if (firstSlash === -1) {
    const clean = collapseAsciiSpacesTrim(unescaped);
    return {
      raw: unescaped,
      fullName: clean,
      givenName: clean,
      surname: '',
    };
  }
  const secondSlash = unescaped.indexOf('/', firstSlash + 1);
  if (secondSlash === -1) {
    const cleanName = collapseAsciiSpacesTrim(unescaped.replaceAll('/', ''));
    return {
      raw: unescaped,
      fullName: cleanName,
      givenName: cleanName,
      surname: '',
    };
  }
  // Fast common case: exactly two slashes "Given /Surname/" or "Given /Surname/ Suffix"
  if (unescaped.indexOf('/', secondSlash + 1) === -1) {
    const surname = unescaped.slice(firstSlash + 1, secondSlash).trim();
    const before = unescaped.slice(0, firstSlash);
    const after = unescaped.slice(secondSlash + 1);
    const givenName = collapseAsciiSpacesTrim(after.length === 0 ? before : `${before}${after}`);
    const fullName = collapseAsciiSpacesTrim(
      after.length === 0 ? `${before}${surname}` : `${before}${surname}${after}`
    );
    return {
      raw: unescaped,
      fullName,
      givenName: givenName || fullName,
      surname,
    };
  }
  const cleanName = unescaped.replaceAll('/', '').replaceAll(/\s+/g, ' ').trim();
  const surMatch = /\/([^/]+)\//.exec(unescaped);
  const surname = surMatch?.[1]?.trim() ?? '';
  const givenName = unescaped
    .replace(/\/[^/]*\//, '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  return {
    raw: unescaped,
    fullName: cleanName,
    givenName: givenName || cleanName,
    surname,
  };
}

export function applyIndiName(ind: GedcomIndi, val: string): GedcomNameEntry {
  const entry = parseGedcomNameValue(val);
  ind.nameEntries.push(entry);
  if (!ind.fullName) {
    ind.fullName = entry.fullName;
    ind.givenName = entry.givenName;
    ind.surname = entry.surname;
  } else if (entry.fullName && entry.fullName !== ind.fullName && !ind.altNames.includes(entry.fullName)) {
    ind.altNames.push(entry.fullName);
  }
  return entry;
}

export function attachPageToLastSource(curEvent: GedcomEvent, curSourRef: string, cleanPage: string): void {
  if (curEvent.sources.length === 0) {
    return;
  }
  const last = curEvent.sources[curEvent.sources.length - 1];
  if (!last) {
    return;
  }
  if (last.sourXref === curSourRef && !last.page) {
    last.page = cleanPage;
  }
}

export function recordIndiPage(
  curXref: string,
  curSubTag: string,
  curSourRef: string,
  val: string,
  eventPages: Map<string, string[]>,
  curEvent: GedcomEvent | null
): void {
  const cleanPage = redactSensitiveCitationDetail(val);
  if (!cleanPage) {
    return;
  }
  const key = `${curXref}|${curSubTag}|${curSourRef}`;
  let arr = eventPages.get(key);
  if (!arr) {
    arr = [cleanPage];
    eventPages.set(key, arr);
  } else if (!arr.includes(cleanPage)) {
    arr.push(cleanPage);
  }
  if (curEvent) {
    attachPageToLastSource(curEvent, curSourRef, cleanPage);
  }
}

const INDI_EVENT_TAGS = new Set([
  'BIRT',
  'DEAT',
  'BURI',
  'RESI',
  'CHR',
  'BAPM',
  'IMMI',
  'EMIG',
  'OCCU',
  'MILI',
  'EVEN',
  'CENS',
]);

const FAM_EVENT_TAGS = new Set(['MARR', 'DIV', 'EVEN']);

function isXrefPointer(value: string): boolean {
  const len = value.length;
  if (len < 3 || value.charCodeAt(0) !== 64 || value.charCodeAt(len - 1) !== 64 || value === '@VOID@') {
    return false;
  }
  for (let i = 1; i < len - 1; i += 1) {
    const c = value.charCodeAt(i);
    if (c === 64 || c <= 32) {
      return false;
    }
  }
  return true;
}

function unescapeGedcom7LineValue(value: string): string {
  return value.length >= 2 && value.charCodeAt(0) === 64 && value.charCodeAt(1) === 64
    ? value.slice(1)
    : value;
}

function isGedcomWs(c: number): boolean {
  return c === 32 || c === 9 || c === 11 || c === 12 || c === 160;
}

function isGedcomTagChar(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;
}

function trimSpan(text: string, start: number, end: number): string {
  let s = start;
  let e = end;
  while (s < e && text.charCodeAt(s) <= 32) {
    s += 1;
  }
  while (e > s && text.charCodeAt(e - 1) <= 32) {
    e -= 1;
  }
  return s >= e ? '' : text.slice(s, e);
}

/**
 * Parses a UTF-8 GEDCOM 5.5.1 or 7.0 text stream into individuals, families, sources, shared notes, and media.
 *
 * @remarks
 * Strips an optional leading UTF-8 BOM (`U+FEFF`), unescapes `@@` sequences, preserves
 * `RESN` restriction tags, parses `SNOTE` and `NOTE` records with `CONT` continuations, and
 * redacts SSN patterns found inside `PAGE` citation details.
 * Callers reading legacy ANSEL or CP1252 GEDCOM 5.5.1 files must transcode to UTF-8 first.
 *
 * @param text - UTF-8 GEDCOM document text.
 * @returns {@link GedcomParseResult} maps for `indis`, `fams`, `sours`, `snotes`, `repos`, and `objes`.
 */
export function parseGedcomText(text: string): GedcomParseResult {
  const len = text.length;
  let pos = len > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const repos = new Map<string, string>();
  const sours = new Map<string, GedcomSourMeta>();
  const objes = new Map<string, GedcomObje>();
  const indis = new Map<string, GedcomIndi>();
  const fams = new Map<string, GedcomFam>();
  const snotes = new Map<string, GedcomSnote>();
  const eventPages = new Map<string, string[]>();
  const indiObjes = new Map<string, Set<string>>();

  let curType = '';
  let curXref = '';
  let curIndi: GedcomIndi | null = null;
  let curFam: GedcomFam | null = null;
  let curSour: GedcomSourMeta | null = null;
  let curObje: GedcomObje | null = null;
  let curSnote: GedcomSnote | null = null;
  let curSubTag = '';
  let curEvent: GedcomEvent | null = null;
  let curNameEntry: GedcomNameEntry | null = null;
  let curSourRef = '';
  let curSnoteHasText = false;
  let curSnoteIsGedcom7 = false;
  let curInlineNoteTarget: string[] | null = null;
  let curInlineNoteHasText = false;

  // Detect whether text contains bare '\r' without '\n' (classic Mac line endings) once up-front
  let hasCR = text.indexOf('\r', pos) !== -1;

  while (pos < len) {
    let lineEnd: number;
    let nextPos: number;
    if (!hasCR) {
      const lf = text.indexOf('\n', pos);
      if (lf === -1) {
        lineEnd = len;
        nextPos = len;
      } else {
        lineEnd = lf;
        nextPos = lf + 1;
      }
    } else {
      const lf = text.indexOf('\n', pos);
      const cr = text.indexOf('\r', pos);
      if (cr === -1) {
        hasCR = false;
        if (lf === -1) {
          lineEnd = len;
          nextPos = len;
        } else {
          lineEnd = lf;
          nextPos = lf + 1;
        }
      } else if (lf !== -1 && lf < cr) {
        lineEnd = lf;
        nextPos = lf + 1;
      } else if (cr + 1 === lf) {
        lineEnd = cr;
        nextPos = lf + 1;
      } else {
        lineEnd = cr;
        nextPos = cr + 1;
      }
    }

    const lineStart = pos;
    pos = nextPos;

    if (lineStart >= lineEnd) {
      continue;
    }

    // Parse level: ^(\d+)
    let p = lineStart;
    const d0 = text.charCodeAt(p);
    if (d0 < 48 || d0 > 57) {
      continue;
    }
    let level = d0 - 48;
    p += 1;
    while (p < lineEnd) {
      const dc = text.charCodeAt(p);
      if (dc < 48 || dc > 57) {
        break;
      }
      level = level * 10 + (dc - 48);
      p += 1;
    }

    // Require \s+
    const wsStart = p;
    while (p < lineEnd && isGedcomWs(text.charCodeAt(p))) {
      p += 1;
    }
    if (p === wsStart || p >= lineEnd) {
      continue;
    }

    // Optional (@[^@]+@)\s+
    let xref = '';
    if (text.charCodeAt(p) === 64) {
      const closeAt = text.indexOf('@', p + 1);
      if (closeAt !== -1 && closeAt < lineEnd && closeAt > p + 1) {
        let afterXref = closeAt + 1;
        while (afterXref < lineEnd && isGedcomWs(text.charCodeAt(afterXref))) {
          afterXref += 1;
        }
        if (afterXref > closeAt + 1 && afterXref < lineEnd) {
          xref = text.slice(p, closeAt + 1);
          p = afterXref;
        } else {
          continue;
        }
      } else {
        continue;
      }
    }

    // Parse tag: ([A-Z0-9_]+)
    const tagStart = p;
    while (p < lineEnd && isGedcomTagChar(text.charCodeAt(p))) {
      p += 1;
    }
    if (p === tagStart) {
      continue;
    }
    // Tail check: if tail has chars, must start with whitespace
    if (p < lineEnd && !isGedcomWs(text.charCodeAt(p))) {
      continue;
    }
    const tag = text.slice(tagStart, p);
    const tailStart = p;
    const rawPayloadStart =
      tailStart < lineEnd && text.charCodeAt(tailStart) === 32 ? tailStart + 1 : tailStart;

    if (level === 0) {
      curType = tag;
      curXref = xref;
      curIndi = null;
      curFam = null;
      curSour = null;
      curObje = null;
      curSnote = null;
      curSubTag = '';
      curEvent = null;
      curNameEntry = null;
      curSourRef = '';
      curSnoteHasText = false;
      curSnoteIsGedcom7 = false;
      curInlineNoteTarget = null;
      curInlineNoteHasText = false;
      if (tag === 'INDI' && xref) {
        curIndi = {
          xref,
          fullName: '',
          givenName: '',
          surname: '',
          altNames: [],
          nameEntries: [],
          sex: 'U',
          famc: [],
          fams: [],
          events: [],
          sources: [],
          objes: [],
          snotes: [],
          notes: [],
        };
        indis.set(xref, curIndi);
      } else if (tag === 'FAM' && xref) {
        curFam = {
          xref,
          husb: '',
          wife: '',
          children: [],
          events: [],
          sources: [],
          snotes: [],
          notes: [],
        };
        fams.set(xref, curFam);
      } else if (tag === 'SOUR' && xref) {
        curSour = { xref, title: '', author: '', publisher: '', repoXref: '' };
        sours.set(xref, curSour);
      } else if (tag === 'OBJE' && xref) {
        curObje = {
          xref,
          title: '',
          form: '',
          mtype: '',
          width: null,
          height: null,
          date: '',
        };
        objes.set(xref, curObje);
      } else if ((tag === 'SNOTE' || tag === 'NOTE') && xref) {
        curType = 'SNOTE';
        curSnoteIsGedcom7 = tag === 'SNOTE';
        const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
        curSnoteHasText = rawPayload.length > 0;
        curSnote = {
          xref,
          text: curSnoteIsGedcom7 ? unescapeGedcom7LineValue(rawPayload) : unescapeGedcomValue(rawPayload),
          sources: [],
        };
        snotes.set(xref, curSnote);
      }
      continue;
    }

    if (curIndi !== null) {
      if (level === 1) {
        curSubTag = tag;
        curEvent = null;
        curNameEntry = null;
        curSourRef = '';
        curInlineNoteTarget = null;
        curInlineNoteHasText = false;
        if (tag === 'NAME') {
          curNameEntry = applyIndiName(curIndi, trimSpan(text, tailStart, lineEnd));
        } else if (tag === 'SEX') {
          curIndi.sex = trimSpan(text, tailStart, lineEnd) || 'U';
        } else if (tag === 'RESN') {
          curIndi.resn = trimSpan(text, tailStart, lineEnd);
        } else if (tag === 'FAMC') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val && !curIndi.famc.includes(val)) {
            curIndi.famc.push(val);
          }
        } else if (tag === 'FAMS') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val && !curIndi.fams.includes(val)) {
            curIndi.fams.push(val);
          }
        } else if (tag === 'SNOTE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (isXrefPointer(val) && !curIndi.snotes.includes(val)) {
            curIndi.snotes.push(val);
          }
        } else if (tag === 'NOTE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (isXrefPointer(val)) {
            if (!curIndi.snotes.includes(val)) {
              curIndi.snotes.push(val);
            }
          } else {
            const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
            curIndi.notes.push(unescapeGedcomValue(rawPayload));
            curInlineNoteTarget = curIndi.notes;
            curInlineNoteHasText = rawPayload.length > 0;
          }
        } else if (tag === 'SOUR') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val.charCodeAt(0) === 64 && !curIndi.sources.includes(val)) {
            curIndi.sources.push(val);
          }
        } else if (INDI_EVENT_TAGS.has(tag)) {
          curEvent = { tag, date: '', place: '', notes: [], sources: [] };
          curIndi.events.push(curEvent);
        } else if (tag === 'OBJE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val.charCodeAt(0) === 64) {
            curIndi.objes.push(val);
            let set = indiObjes.get(curXref);
            if (!set) {
              set = new Set<string>();
              indiObjes.set(curXref, set);
            }
            set.add(val);
          }
        }
      } else if (level === 2) {
        if (curInlineNoteTarget && tag === 'CONT' && curInlineNoteTarget.length > 0) {
          const lastIdx = curInlineNoteTarget.length - 1;
          const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
          const contText = unescapeGedcomValue(rawPayload);
          if (!curInlineNoteHasText) {
            curInlineNoteTarget[lastIdx] = contText;
            curInlineNoteHasText = true;
          } else {
            curInlineNoteTarget[lastIdx] = `${curInlineNoteTarget[lastIdx]}\n${contText}`;
          }
        } else if (curInlineNoteTarget && tag === 'CONC' && curInlineNoteTarget.length > 0) {
          const lastIdx = curInlineNoteTarget.length - 1;
          const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
          const concText = unescapeGedcomValue(rawPayload);
          curInlineNoteTarget[lastIdx] = `${curInlineNoteTarget[lastIdx]}${concText}`;
          if (concText.length > 0) {
            curInlineNoteHasText = true;
          }
        } else if (curEvent !== null && tag === 'DATE') {
          if (!curEvent.date) {
            curEvent.date = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
          }
        } else if (curEvent !== null && tag === 'PLAC') {
          if (!curEvent.place) {
            curEvent.place = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
          }
        } else if (curNameEntry !== null && tag === 'GIVN') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val) {
            curNameEntry.givenName = unescapeGedcomValue(val);
          }
        } else if (curNameEntry !== null && tag === 'SURN') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val) {
            curNameEntry.surname = unescapeGedcomValue(val);
          }
        } else if (curNameEntry !== null && tag === 'TYPE') {
          curNameEntry.nameType = trimSpan(text, tailStart, lineEnd).toLowerCase();
        } else if (curEvent !== null && tag === 'NOTE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val) {
            curEvent.notes.push(unescapeGedcomValue(val));
          }
        } else if (tag === 'SOUR') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val.charCodeAt(0) === 64) {
            curSourRef = val;
            curEvent?.sources.push({ sourXref: val, page: '' });
            if (!curIndi.sources.includes(val)) {
              curIndi.sources.push(val);
            }
          }
        } else if (tag === 'OBJE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val.charCodeAt(0) === 64) {
            curIndi.objes.push(val);
            let set = indiObjes.get(curXref);
            if (!set) {
              set = new Set<string>();
              indiObjes.set(curXref, set);
            }
            set.add(val);
          }
        }
      } else if (level === 3 && tag === 'PAGE' && curSourRef) {
        recordIndiPage(
          curXref,
          curSubTag,
          curSourRef,
          trimSpan(text, tailStart, lineEnd),
          eventPages,
          curEvent
        );
      }
    } else if (curFam !== null) {
      if (level === 1) {
        curSubTag = tag;
        curEvent = null;
        curSourRef = '';
        curInlineNoteTarget = null;
        curInlineNoteHasText = false;
        if (tag === 'HUSB') {
          curFam.husb = trimSpan(text, tailStart, lineEnd);
        } else if (tag === 'WIFE') {
          curFam.wife = trimSpan(text, tailStart, lineEnd);
        } else if (tag === 'CHIL') {
          curFam.children.push(trimSpan(text, tailStart, lineEnd));
        } else if (tag === 'SNOTE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (isXrefPointer(val) && !curFam.snotes.includes(val)) {
            curFam.snotes.push(val);
          }
        } else if (tag === 'NOTE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (isXrefPointer(val)) {
            if (!curFam.snotes.includes(val)) {
              curFam.snotes.push(val);
            }
          } else {
            const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
            curFam.notes.push(unescapeGedcomValue(rawPayload));
            curInlineNoteTarget = curFam.notes;
            curInlineNoteHasText = rawPayload.length > 0;
          }
        } else if (tag === 'SOUR') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val.charCodeAt(0) === 64 && !curFam.sources.includes(val)) {
            curFam.sources.push(val);
          }
        } else if (FAM_EVENT_TAGS.has(tag)) {
          curEvent = { tag, date: '', place: '', notes: [], sources: [] };
          curFam.events.push(curEvent);
          if (tag === 'MARR' && !curFam.marr) {
            curFam.marr = curEvent;
          }
        }
      } else if (level === 2 && curInlineNoteTarget && tag === 'CONT' && curInlineNoteTarget.length > 0) {
        const lastIdx = curInlineNoteTarget.length - 1;
        const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
        const contText = unescapeGedcomValue(rawPayload);
        if (!curInlineNoteHasText) {
          curInlineNoteTarget[lastIdx] = contText;
          curInlineNoteHasText = true;
        } else {
          curInlineNoteTarget[lastIdx] = `${curInlineNoteTarget[lastIdx]}\n${contText}`;
        }
      } else if (level === 2 && curInlineNoteTarget && tag === 'CONC' && curInlineNoteTarget.length > 0) {
        const lastIdx = curInlineNoteTarget.length - 1;
        const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
        const concText = unescapeGedcomValue(rawPayload);
        curInlineNoteTarget[lastIdx] = `${curInlineNoteTarget[lastIdx]}${concText}`;
        if (concText.length > 0) {
          curInlineNoteHasText = true;
        }
      } else if (level === 2 && curEvent !== null) {
        if (tag === 'DATE' && !curEvent.date) {
          curEvent.date = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
        } else if (tag === 'PLAC' && !curEvent.place) {
          curEvent.place = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
        } else if (tag === 'NOTE') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val) {
            curEvent.notes.push(unescapeGedcomValue(val));
          }
        } else if (tag === 'SOUR') {
          const val = trimSpan(text, tailStart, lineEnd);
          if (val.charCodeAt(0) === 64) {
            curSourRef = val;
            curEvent.sources.push({ sourXref: val, page: '' });
            if (!curFam.sources.includes(val)) {
              curFam.sources.push(val);
            }
          }
        }
      } else if (level === 3 && curEvent !== null && tag === 'PAGE' && curSourRef) {
        const cleanPage = redactSensitiveCitationDetail(trimSpan(text, tailStart, lineEnd));
        if (cleanPage) {
          attachPageToLastSource(curEvent, curSourRef, cleanPage);
        }
      }
    } else if (curType === 'REPO' && level === 1 && tag === 'NAME') {
      repos.set(curXref, unescapeGedcomValue(trimSpan(text, tailStart, lineEnd)));
    } else if (curSnote !== null) {
      if (level === 1 && tag === 'CONT') {
        const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
        const contText = curSnoteIsGedcom7
          ? unescapeGedcom7LineValue(rawPayload)
          : unescapeGedcomValue(rawPayload);
        if (!curSnoteHasText) {
          curSnote.text = contText;
          curSnoteHasText = true;
        } else {
          curSnote.text = `${curSnote.text}\n${contText}`;
        }
      } else if (level === 1 && tag === 'CONC') {
        const rawPayload = rawPayloadStart < lineEnd ? text.slice(rawPayloadStart, lineEnd) : '';
        const concText = curSnoteIsGedcom7
          ? unescapeGedcom7LineValue(rawPayload)
          : unescapeGedcomValue(rawPayload);
        curSnote.text = `${curSnote.text}${concText}`;
        if (concText.length > 0) {
          curSnoteHasText = true;
        }
      } else if (level === 1 && tag === 'SOUR') {
        const val = trimSpan(text, tailStart, lineEnd);
        if (isXrefPointer(val) && !curSnote.sources.includes(val)) {
          curSnote.sources.push(val);
        }
      }
    } else if (curSour !== null) {
      if (level === 1 && tag === 'TITL') {
        curSour.title = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
      } else if (level === 1 && tag === 'AUTH') {
        curSour.author = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
      } else if (level === 1 && tag === 'PUBL') {
        curSour.publisher = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
      } else if (level === 1 && tag === 'REPO') {
        curSour.repoXref = trimSpan(text, tailStart, lineEnd);
      } else if (level === 2 && tag === 'CONT' && curSubTag === 'PUBL') {
        curSour.publisher += ` ${unescapeGedcomValue(trimSpan(text, tailStart, lineEnd))}`;
      }
      if (level === 1) {
        curSubTag = tag;
      }
    } else if (curObje !== null) {
      if (tag === 'TITL' && !curObje.title) {
        curObje.title = unescapeGedcomValue(trimSpan(text, tailStart, lineEnd));
      } else if (tag === 'FORM' && !curObje.form) {
        curObje.form = trimSpan(text, tailStart, lineEnd);
      } else if (tag === '_MTYPE') {
        curObje.mtype = trimSpan(text, tailStart, lineEnd);
      } else if (tag === '_WDTH') {
        curObje.width = Number(trimSpan(text, tailStart, lineEnd)) || null;
      } else if (tag === '_HGHT') {
        curObje.height = Number(trimSpan(text, tailStart, lineEnd)) || null;
      } else if (tag === 'DATE' && !curObje.date) {
        curObje.date = trimSpan(text, tailStart, lineEnd);
      }
    }
  }

  return { repos, sours, objes, indis, fams, snotes, eventPages, indiObjes };
}

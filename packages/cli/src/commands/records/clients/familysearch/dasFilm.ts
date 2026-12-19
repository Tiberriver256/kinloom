import {
  ARK_RE,
  assertAllowedFamilySearchUrl,
  DGS_CHILD_NAME_RE,
  extractAllIdentifierStrings,
  extractArkFromText,
  extractImageArkFromCandidate,
  extractImageArkFromSourceDescription,
  normalizeDgsNumber,
  readFiniteNumber,
  readLinkHref,
  readNonEmptyString,
  readRecord,
  readRecordArray,
} from './identifiers.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FsFilmFrame,
  type FsFilmResult,
} from './types.js';

export type ParsedMemoryDownloadTarget =
  | { readonly kind: 'memory_id'; readonly memoryId: string }
  | { readonly kind: 'memory_ark'; readonly ark: string }
  | { readonly kind: 'record_image_ark'; readonly ark: string; readonly imageId: string }
  | {
      readonly kind: 'das_frame_locator';
      readonly locator: string;
      readonly dgsNumber: string;
      readonly frameName: string;
    }
  | { readonly kind: 'das_apid'; readonly apid: string }
  | { readonly kind: 'artifact_url'; readonly url: string };

export type ParsedFilmTarget =
  | { readonly kind: 'dgs'; readonly dgsNumber: string }
  | { readonly kind: 'image_ark'; readonly ark: string; readonly imageId: string }
  | { readonly kind: 'das_apid'; readonly apid: string };

export type DasApidNodeClassification =
  | {
      readonly kind: 'film_container';
      readonly dgsNumber: string;
      readonly filmNode: DasFilmNodeInfo;
    }
  | {
      readonly kind: 'apid_container';
      readonly filmApid: string;
      readonly totalImages: number;
      readonly restricted: boolean | null;
    }
  | {
      readonly kind: 'frame_with_dgs';
      readonly dgsNumber: string;
      readonly imageNumber: number | null;
      readonly currentImageArk: string | null;
    }
  | {
      readonly kind: 'needs_parent_lookup';
      readonly currentImageArk: string | null;
    };

export interface RecordImageNavigation {
  readonly apid: string | null;
  readonly prev_image_ark: string | null;
  readonly next_image_ark: string | null;
  readonly waypoint_image_index: number | null;
  readonly waypoint_image_count: number | null;
}

export interface DasParentDgsInfo {
  readonly dgs_number: string;
  readonly film_apid: string | null;
  readonly child_name: string;
  readonly image_number: number | null;
}

export interface DasFilmNodeInfo {
  readonly dgs_number: string;
  readonly film_apid: string | null;
  readonly total_images: number;
  readonly restricted: boolean | null;
}

export interface DasFrameIdentity {
  readonly dgs_number: string | null;
  readonly image_number: number | null;
}

const DAS_APID_RE = /^TH-\d+-\d+-\d+-\d+$/i;

const DAS_FRAME_LOCATOR_RE =
  /^dgs:(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)[.:]([A-Za-z0-9][A-Za-z0-9._-]*)$/i;

const BARE_DGS_PREFIX_RE = /^dgs:(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)$/i;

const DGS_BARE_RE = /^(?:dgs:(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)|(\d{5,12})(?:_[A-Za-z0-9-]+)*)$/i;

const BARE_DOWNLOAD_ARK_RE = /^(3:[12]:[A-Za-z0-9._-]+)$/;

const BARE_IMAGE_ARK_RE = /^(3:1:[A-Za-z0-9._-]+)$/;

const DGS_CHILD_PREFIX_RE = /^(\d{1,12})_(\d+)(.*)$/;

const DAS_URL_APID_RE = /\/das\/v2\/([^/?#]+)(?:\/|$)/i;

function normalizeDasFrameName(dgsNumber: string, rawFrameName: string): string {
  const trimmed = rawFrameName.trim();
  if (/^\d+$/.test(trimmed)) {
    const paddedFrame = trimmed.length < 5 ? trimmed.padStart(5, '0') : trimmed;
    return `${dgsNumber}_${paddedFrame}`;
  }
  const prefixed = DGS_CHILD_PREFIX_RE.exec(trimmed);
  if (prefixed?.[1] && prefixed[2]) {
    if (normalizeDgsNumber(prefixed[1]) === dgsNumber) {
      const paddedFrame = prefixed[2].length < 5 ? prefixed[2].padStart(5, '0') : prefixed[2];
      return `${dgsNumber}_${paddedFrame}${prefixed[3] ?? ''}`;
    }
  }
  return trimmed;
}

export function extractDasFrameIdentityFromName(rawName: string | null | undefined): DasFrameIdentity {
  const trimmed = rawName?.trim();
  if (!trimmed) {
    return { dgs_number: null, image_number: null };
  }
  const match = DGS_CHILD_NAME_RE.exec(trimmed);
  if (!match?.[1]) {
    return { dgs_number: null, image_number: null };
  }
  const parsedImageNum = match[2] ? Number.parseInt(match[2], 10) : Number.NaN;
  return {
    dgs_number: normalizeDgsNumber(match[1]),
    image_number: Number.isInteger(parsedImageNum) && parsedImageNum >= 1 ? parsedImageNum : null,
  };
}

function normalizeOptionalDgs(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? normalizeDgsNumber(trimmed) : null;
}

function normalizeOptionalPositiveInt(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

export function extractDasFrameIdentityFromNode(
  payload: unknown,
  fallback?: DasFrameIdentity
): DasFrameIdentity {
  const root = readRecord(payload);
  const name = root ? readNonEmptyString(root['name']) : null;
  const fromName = extractDasFrameIdentityFromName(name);
  const fromOrder = normalizeOptionalPositiveInt(root ? readFiniteNumber(root['order']) : null);
  const fallbackDgs = normalizeOptionalDgs(fallback?.dgs_number);
  const fallbackImage = normalizeOptionalPositiveInt(fallback?.image_number);
  return {
    dgs_number: fallbackDgs ?? fromName.dgs_number ?? null,
    image_number: fromName.image_number ?? fallbackImage ?? fromOrder ?? null,
  };
}

export function resolveDownloadFrameIdentity(
  downloaded: { readonly dgsNumber: string | null; readonly imageNumber: number | null },
  fallback?: DasFrameIdentity
): DasFrameIdentity {
  return {
    dgs_number: normalizeOptionalDgs(downloaded.dgsNumber) ?? normalizeOptionalDgs(fallback?.dgs_number),
    image_number:
      normalizeOptionalPositiveInt(downloaded.imageNumber) ??
      normalizeOptionalPositiveInt(fallback?.image_number),
  };
}

export type RecordImageResolution =
  | { readonly status: 'available'; readonly apid: string | null; readonly distUrl: string }
  | { readonly status: 'restricted'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string };

function decodePathMemoryId(rawSegment: string, originalInput: string): string {
  let decoded = rawSegment;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    decoded = rawSegment;
  }
  const trimmed = decoded.trim();
  if (!trimmed || /[/\\?#\s]/.test(trimmed) || trimmed.includes('..')) {
    throw new FamilySearchError('INVALID_IDENTIFIER', `Invalid FamilySearch memory id '${originalInput}'.`, {
      exitCode: 2,
    });
  }
  return trimmed;
}

function classifyArkDownloadTarget(rawArk: string): ParsedMemoryDownloadTarget {
  const imageMatch = /^ark:\/61903\/(3:1:[A-Za-z0-9._-]+)$/i.exec(rawArk);
  if (imageMatch?.[1]) {
    const imageId = imageMatch[1];
    return {
      kind: 'record_image_ark',
      ark: `ark:/61903/${imageId}`,
      imageId,
    };
  }
  return { kind: 'memory_ark', ark: rawArk };
}

function invalidDownloadTargetError(raw: string): FamilySearchError {
  return new FamilySearchError(
    'INVALID_ARGUMENT',
    `Invalid FamilySearch download target '${raw}'. Expected a DGS frame locator (for example, dgs:005157315.742, dgs:005157315:742, or dgs:005157315 --image 742), a record image or memory ARK (for example, ark:/61903/3:1:... or 3:1:...), a DAS APID (TH-...), a memory ID, or a FamilySearch URL.`,
    { exitCode: 2 }
  );
}

const MAX_DOWNLOAD_IMAGE_INDEX = 100_000;

const SINGLE_IMAGE_TOKEN_RE = /^(\d+)$/;

const RANGE_IMAGE_TOKEN_RE = /^(\d+)\s*(?:-|\.\.)\s*(\d+)$/;

function parsePositiveImageIndex(raw: string, rawSpec: string): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_DOWNLOAD_IMAGE_INDEX) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--images' value '${rawSpec}'. Frame numbers must be integers between 1 and ${MAX_DOWNLOAD_IMAGE_INDEX}.`,
      { exitCode: 2 }
    );
  }
  return value;
}

export function parseDownloadImageSpec(
  rawSpec: string,
  maxTargets: number = FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE
): readonly number[] {
  const trimmed = rawSpec.trim();
  if (!trimmed) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--images' value '${rawSpec}'. Expected comma-separated 1-based integers and/or inclusive ranges (for example, 10,12,15-18 or 10..15).`,
      { exitCode: 2 }
    );
  }

  const seen = new Set<number>();
  const ordered: number[] = [];
  const addFrame = (frame: number): void => {
    if (seen.has(frame)) {
      return;
    }
    if (ordered.length >= maxTargets) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Too many frames in '--images' ('${rawSpec}'). Maximum download batch size is ${maxTargets}.`,
        { exitCode: 2 }
      );
    }
    seen.add(frame);
    ordered.push(frame);
  };

  for (const rawToken of trimmed.split(',')) {
    const token = rawToken.trim();
    if (!token) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Invalid '--images' value '${rawSpec}'. Empty entry found; expected 1-based integers or inclusive ranges (for example, 10,12,15-18).`,
        { exitCode: 2 }
      );
    }
    const singleMatch = SINGLE_IMAGE_TOKEN_RE.exec(token);
    if (singleMatch?.[1]) {
      addFrame(parsePositiveImageIndex(singleMatch[1], rawSpec));
      continue;
    }
    const rangeMatch = RANGE_IMAGE_TOKEN_RE.exec(token);
    if (rangeMatch?.[1] && rangeMatch[2]) {
      const start = parsePositiveImageIndex(rangeMatch[1], rawSpec);
      const end = parsePositiveImageIndex(rangeMatch[2], rawSpec);
      if (start > end) {
        throw new FamilySearchError(
          'INVALID_ARGUMENT',
          `Invalid '--images' range '${token}' in '${rawSpec}'. Range start (${start}) must be <= end (${end}).`,
          { exitCode: 2 }
        );
      }
      if (end - start + 1 > maxTargets) {
        throw new FamilySearchError(
          'INVALID_ARGUMENT',
          `Range '${token}' in '--images' requests ${end - start + 1} frames, exceeding the maximum download batch size of ${maxTargets}.`,
          { exitCode: 2 }
        );
      }
      for (let frame = start; frame <= end; frame += 1) {
        addFrame(frame);
      }
      continue;
    }
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--images' entry '${token}' in '${rawSpec}'. Expected 1-based integers and/or inclusive ranges (for example, 10,12,15-18 or 10..15).`,
      { exitCode: 2 }
    );
  }

  return ordered;
}

export function resolveDownloadTargetsWithImages(
  rawTarget: string,
  rawSpec: string,
  maxTargets: number = FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE
): readonly { readonly target: string; readonly parsed: ParsedMemoryDownloadTarget }[] {
  const trimmed = rawTarget.trim();
  const bareDgsMatch = BARE_DGS_PREFIX_RE.exec(trimmed);
  const bareDgsDigits = bareDgsMatch?.[1] ?? bareDgsMatch?.[2];
  if (!bareDgsDigits) {
    if (DAS_FRAME_LOCATOR_RE.test(trimmed)) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Cannot combine '--images' with target '${rawTarget}' because it already specifies a film frame. Pass a bare DGS target such as '--dgs 009999999 --images 10,12,15-18'.`,
        { exitCode: 2 }
      );
    }
    if (/^dgs:/i.test(trimmed)) {
      throw invalidDownloadTargetError(rawTarget);
    }
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Option '--images' is only supported for bare DGS targets (for example, '--dgs 009999999 --images 10,12,15-18' or 'dgs:009999999 --images 10..15').`,
      { exitCode: 2 }
    );
  }
  const normalizedDgs = normalizeDgsNumber(bareDgsDigits);
  const frames = parseDownloadImageSpec(rawSpec, maxTargets);
  return frames.map((frame) => {
    const resolvedTarget = `dgs:${normalizedDgs}:${frame}`;
    return { target: resolvedTarget, parsed: parseMemoryDownloadTarget(resolvedTarget) };
  });
}

export function resolveDownloadTargetWithImage(
  rawTarget: string,
  image?: number
): { readonly target: string; readonly parsed: ParsedMemoryDownloadTarget } {
  const trimmed = rawTarget.trim();
  if (image === undefined) {
    return { target: trimmed, parsed: parseMemoryDownloadTarget(trimmed) };
  }
  if (!Number.isInteger(image) || image < 1) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--image' value '${String(image)}'. Expected a positive 1-based integer frame index.`,
      { exitCode: 2 }
    );
  }
  const bareDgsMatch = BARE_DGS_PREFIX_RE.exec(trimmed);
  const bareDgsDigits = bareDgsMatch?.[1] ?? bareDgsMatch?.[2];
  if (bareDgsDigits) {
    const resolvedTarget = `dgs:${normalizeDgsNumber(bareDgsDigits)}:${image}`;
    return { target: resolvedTarget, parsed: parseMemoryDownloadTarget(resolvedTarget) };
  }
  if (DAS_FRAME_LOCATOR_RE.test(trimmed)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--image' with target '${rawTarget}' because it already specifies a film frame. Pass either 'dgs:<DGS> --image <N>' or 'dgs:<DGS>:<N>'.`,
      { exitCode: 2 }
    );
  }
  if (/^dgs:/i.test(trimmed)) {
    throw invalidDownloadTargetError(rawTarget);
  }
  throw new FamilySearchError(
    'INVALID_ARGUMENT',
    `Option '--image' is only supported for bare DGS targets (for example, 'dgs:001122334 --image 5').`,
    { exitCode: 2 }
  );
}

export function parseMemoryDownloadTarget(raw: string): ParsedMemoryDownloadTarget {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new FamilySearchError('INVALID_IDENTIFIER', `Invalid FamilySearch memory id '${raw}'.`, {
      exitCode: 2,
    });
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const platformMatch = /^\/platform\/memories\/memories\/([^/?#]+)(?:\/.*)?$/i.exec(parsed.pathname);
    if (platformMatch?.[1]) {
      return { kind: 'memory_id', memoryId: decodePathMemoryId(platformMatch[1], raw) };
    }
    const webMatch = /^\/memories\/memory\/([^/?#]+)(?:\/.*)?$/i.exec(parsed.pathname);
    if (webMatch?.[1]) {
      return { kind: 'memory_id', memoryId: decodePathMemoryId(webMatch[1], raw) };
    }
    const arkMatch = /^(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)$/i.exec(
      parsed.pathname.replace(/^\/+|\/+$/g, '')
    );
    if (arkMatch?.[1]) {
      return classifyArkDownloadTarget(arkMatch[1]);
    }
    return { kind: 'artifact_url', url: parsed.toString() };
  }

  if (/^\/?ark:/i.test(trimmed)) {
    const normalized = trimmed.replace(/^\/+/, '');
    if (!ARK_RE.test(normalized) || normalized.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    return classifyArkDownloadTarget(normalized);
  }

  if (/^3:[12]:/.test(trimmed)) {
    const bareMatch = BARE_DOWNLOAD_ARK_RE.exec(trimmed);
    if (!bareMatch?.[1] || trimmed.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    return classifyArkDownloadTarget(`ark:/61903/${bareMatch[1]}`);
  }

  if (/^dgs:/i.test(trimmed)) {
    const dasLocatorMatch = DAS_FRAME_LOCATOR_RE.exec(trimmed);
    const locatorDgsDigits = dasLocatorMatch?.[1] ?? dasLocatorMatch?.[2];
    const locatorFrame = dasLocatorMatch?.[3];
    if (!locatorDgsDigits || !locatorFrame || locatorFrame.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    const normalizedDgs = normalizeDgsNumber(locatorDgsDigits);
    const normalizedFrame = normalizeDasFrameName(normalizedDgs, locatorFrame);
    return {
      kind: 'das_frame_locator',
      locator: `dgs:${normalizedDgs}.${normalizedFrame}`,
      dgsNumber: normalizedDgs,
      frameName: normalizedFrame,
    };
  }

  if (DAS_APID_RE.test(trimmed)) {
    return { kind: 'das_apid', apid: trimmed.toUpperCase() };
  }

  if (/^memory:/i.test(trimmed)) {
    const stripped = trimmed.slice('memory:'.length).trim();
    if (!stripped || /[/\\?#\s:]/.test(stripped) || stripped.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    return { kind: 'memory_id', memoryId: stripped };
  }

  if (/[/\\?#\s]/.test(trimmed) || trimmed.includes('..')) {
    throw new FamilySearchError('INVALID_IDENTIFIER', `Invalid FamilySearch memory id '${raw}'.`, {
      exitCode: 2,
    });
  }

  return { kind: 'memory_id', memoryId: trimmed };
}

export function buildFilmViewerUrl(env: FamilySearchEnv, dgsNumber: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/en/records/images/search-results?imageGroupNumbers=${encodeURIComponent(dgsNumber)}`;
}

export function buildFilmFrameViewerUrl(
  env: FamilySearchEnv,
  dgsNumber: string,
  imageNumber: number
): string {
  const normalizedDgs = normalizeDgsNumber(dgsNumber);
  const frameIndex = Number.isInteger(imageNumber) && imageNumber >= 1 ? imageNumber - 1 : 0;
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/search/film/${encodeURIComponent(normalizedDgs)}?i=${frameIndex}`;
}

export function buildRmsFilmViewerUrl(env: FamilySearchEnv, apid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/records/images/image-details?rmsId=${encodeURIComponent(apid)}`;
}

export function buildRmsFilmFrameViewerUrl(env: FamilySearchEnv, apid: string, imageNumber: number): string {
  const frameIndex = Number.isInteger(imageNumber) && imageNumber >= 1 ? imageNumber - 1 : 0;
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/records/images/image-details?rmsId=${encodeURIComponent(apid)}&imageIndex=${frameIndex}`;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function assertAllowedFamilySearchOrigin(rawOrigin: string, label: string): string {
  const trimmed = rawOrigin.trim();
  if (!trimmed || hasControlCharacter(rawOrigin)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch ${label} '${rawOrigin}'. Expected an https://*.familysearch.org origin.`,
      { exitCode: 2 }
    );
  }
  const parsed = assertAllowedFamilySearchUrl(trimmed);
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch ${label} '${rawOrigin}'. Expected an https://*.familysearch.org origin without credentials, path, query, or fragment.`,
      { exitCode: 2 }
    );
  }
  return parsed.origin;
}

export function parseFilmTarget(raw: string, _env: FamilySearchEnv = 'production'): ParsedFilmTarget {
  const trimmed = raw.trim();
  if (!trimmed || hasControlCharacter(trimmed)) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 007621645), dgs:<DGS>, a 3:1 image ARK (ark:/61903/3:1:... or 3:1:...), or a DAS APID (TH-...).`,
      { exitCode: 2 }
    );
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const dgsParam =
      parsed.searchParams.get('imageGroupNumbers') ??
      parsed.searchParams.get('dgs') ??
      parsed.searchParams.get('filmNumber');
    if (dgsParam) {
      const firstDgs = dgsParam.split(',')[0]?.trim() ?? '';
      const dgsMatch = DGS_BARE_RE.exec(firstDgs);
      const matchedDgs = dgsMatch?.[1] ?? dgsMatch?.[2] ?? dgsMatch?.[3];
      if (matchedDgs) {
        return { kind: 'dgs', dgsNumber: normalizeDgsNumber(matchedDgs) };
      }
    }
    const rmsIdParam = (parsed.searchParams.get('rmsId') ?? parsed.searchParams.get('rmsid'))?.trim();
    if (rmsIdParam && DAS_APID_RE.test(rmsIdParam)) {
      return { kind: 'das_apid', apid: rmsIdParam.toUpperCase() };
    }
    const filmPathMatch = /\/(?:search\/)?film\/(\d{5,12})(?:_[A-Za-z0-9-]+)*(?:\/|$)/i.exec(parsed.pathname);
    if (filmPathMatch?.[1]) {
      return { kind: 'dgs', dgsNumber: normalizeDgsNumber(filmPathMatch[1]) };
    }
    const dasUrlMatch = DAS_URL_APID_RE.exec(parsed.pathname);
    if (dasUrlMatch?.[1] && DAS_APID_RE.test(dasUrlMatch[1])) {
      return { kind: 'das_apid', apid: dasUrlMatch[1].toUpperCase() };
    }
    const stripped = parsed.pathname.replace(/^\/+/, '');
    const imgMatch = /^ark:\/61903\/(3:1:[A-Za-z0-9._-]+)$/i.exec(stripped);
    if (imgMatch?.[1] && !stripped.includes('..')) {
      return {
        kind: 'image_ark',
        ark: `ark:/61903/${imgMatch[1]}`,
        imageId: imgMatch[1],
      };
    }
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `URL '${raw}' is not a FamilySearch DGS film URL, rmsId=TH-... URL, or 3:1 image ARK URL.`,
      { exitCode: 2 }
    );
  }

  if (/^\/?ark:/i.test(trimmed)) {
    const normalized = trimmed.replace(/^\/+/, '');
    if (!ARK_RE.test(normalized) || normalized.includes('..')) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 005157315 or dgs:005157315) or a 3:1 image ARK (for example, ark:/61903/3:1:... or 3:1:...).`,
        { exitCode: 2 }
      );
    }
    const imgMatch = /^ark:\/61903\/(3:1:[A-Za-z0-9._-]+)$/i.exec(normalized);
    if (!imgMatch?.[1]) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Unsupported ARK '${normalized}' for 'film'. Pass a digitized image ARK (ark:/61903/3:1:... or 3:1:...) or a DGS number (for example, 007621645).`,
        { exitCode: 2 }
      );
    }
    return {
      kind: 'image_ark',
      ark: `ark:/61903/${imgMatch[1]}`,
      imageId: imgMatch[1],
    };
  }

  if (/^3:[12]:/.test(trimmed)) {
    const bareImgMatch = BARE_IMAGE_ARK_RE.exec(trimmed);
    if (bareImgMatch?.[1] && !trimmed.includes('..')) {
      return {
        kind: 'image_ark',
        ark: `ark:/61903/${bareImgMatch[1]}`,
        imageId: bareImgMatch[1],
      };
    }
    if (BARE_DOWNLOAD_ARK_RE.test(trimmed) && !trimmed.includes('..')) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Unsupported ARK 'ark:/61903/${trimmed}' for 'film'. Pass a digitized image ARK (ark:/61903/3:1:... or 3:1:...) or a DGS number (for example, 007621645).`,
        { exitCode: 2 }
      );
    }
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 005157315 or dgs:005157315) or a 3:1 image ARK (for example, ark:/61903/3:1:... or 3:1:...).`,
      { exitCode: 2 }
    );
  }

  if (DAS_APID_RE.test(trimmed)) {
    return { kind: 'das_apid', apid: trimmed.toUpperCase() };
  }

  const dgsMatch = DGS_BARE_RE.exec(trimmed);
  const matchedDgs = dgsMatch?.[1] ?? dgsMatch?.[2] ?? dgsMatch?.[3];
  if (matchedDgs) {
    return { kind: 'dgs', dgsNumber: normalizeDgsNumber(matchedDgs) };
  }

  if (/^dgs:/i.test(trimmed)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch film target '${raw}'. Expected a DGS film number (for example, 005157315 or dgs:005157315), a 3:1 image ARK (for example, ark:/61903/3:1:... or 3:1:...), or a DAS APID (TH-...). For a specific frame locator such as dgs:005157315.742 or dgs:005157315:742, use 'kinloom familysearch download'.`,
      { exitCode: 2 }
    );
  }

  throw new FamilySearchError(
    'INVALID_IDENTIFIER',
    `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 007621645), dgs:<DGS>, a 3:1 image ARK (ark:/61903/3:1:... or 3:1:...), or a DAS APID (TH-...).`,
    { exitCode: 2 }
  );
}

const NAV_PREV_LINK_RELS = ['prev', 'previous', 'prev-image', 'previous-image'] as const;

const NAV_NEXT_LINK_RELS = ['next', 'next-image'] as const;

const NAV_PREV_ARK_KEYS = [
  'prevImageArk',
  'prev_image_ark',
  'previousImageArk',
  'prevArk',
  'prev_ark',
] as const;

const NAV_NEXT_ARK_KEYS = ['nextImageArk', 'next_image_ark', 'nextArk', 'next_ark'] as const;

const NAV_NESTED_KEYS = ['filmState', 'imageData', 'metadata', 'data'] as const;

const LINK_VALUE_KEYS = ['href', 'uri', 'url', 'template', 'ark'] as const;

function extractNavArkCandidate(raw: unknown): string | null {
  const text = readNonEmptyString(raw);
  if (!text) {
    return null;
  }
  const extracted = extractImageArkFromCandidate(text);
  if (extracted) {
    return extracted;
  }
  const bare = BARE_IMAGE_ARK_RE.exec(text);
  return bare?.[1] ? `ark:/61903/${bare[1]}` : null;
}

function extractNavLinkArk(
  root: Record<string, unknown>,
  rels: readonly string[],
  arkKeys: readonly string[]
): string | null {
  const relSet = new Set(rels);
  const inspectEntry = (entry: unknown): string | null => {
    const rec = readRecord(entry);
    if (!rec) {
      return extractNavArkCandidate(entry);
    }
    for (const key of LINK_VALUE_KEYS) {
      const found = extractNavArkCandidate(rec[key]);
      if (found) {
        return found;
      }
    }
    return null;
  };

  const rawLinks = root['links'];
  if (Array.isArray(rawLinks)) {
    for (const item of readRecordArray(rawLinks)) {
      const rel = readNonEmptyString(item['rel'])?.toLowerCase();
      if (rel && relSet.has(rel)) {
        const found = inspectEntry(item);
        if (found) {
          return found;
        }
      }
    }
  } else {
    const links = readRecord(rawLinks);
    if (links) {
      for (const rel of rels) {
        const found = inspectEntry(links[rel]);
        if (found) {
          return found;
        }
      }
    }
  }

  for (const item of readRecordArray(root['link'])) {
    const rel = readNonEmptyString(item['rel'])?.toLowerCase();
    if (rel && relSet.has(rel)) {
      const found = inspectEntry(item);
      if (found) {
        return found;
      }
    }
  }

  const containers: Record<string, unknown>[] = [root];
  for (const nestedKey of NAV_NESTED_KEYS) {
    const nested = readRecord(root[nestedKey]);
    if (nested) {
      containers.push(nested);
    }
  }
  for (const container of containers) {
    for (const key of arkKeys) {
      const found = extractNavArkCandidate(container[key]);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

export const MAX_DIRECT_OFFSET_LINK_HOPS = 5;

export async function resolveAdjacentRecordImageArkByLinks(options: {
  readonly initialArk: string;
  readonly initialNav: RecordImageNavigation;
  readonly offset: number;
  readonly fetchImageMeta: (ark: string) => Promise<unknown>;
}): Promise<string | null> {
  const steps = Math.abs(options.offset);
  if (steps === 0 || steps > MAX_DIRECT_OFFSET_LINK_HOPS) {
    return null;
  }
  const pickNext = (nav: RecordImageNavigation): string | null =>
    options.offset > 0 ? nav.next_image_ark : nav.prev_image_ark;
  let currentArk = pickNext(options.initialNav);
  if (!currentArk || currentArk === options.initialArk) {
    return null;
  }
  const visited = new Set<string>([options.initialArk, currentArk]);
  for (let hop = 1; hop < steps; hop += 1) {
    let stepMeta: unknown;
    try {
      stepMeta = await options.fetchImageMeta(currentArk);
    } catch (err: unknown) {
      if (
        err instanceof FamilySearchError &&
        (err.errorCode === 'ANTI_BOT_CHALLENGE' || err.errorCode === 'SESSION_EXPIRED')
      ) {
        throw err;
      }
      return null;
    }
    const nextArk = pickNext(extractRecordImageNavigation(stepMeta));
    if (!nextArk || visited.has(nextArk)) {
      return null;
    }
    visited.add(nextArk);
    currentArk = nextArk;
  }
  return currentArk;
}

export function extractRecordImageNavigation(payload: unknown): RecordImageNavigation {
  const root = readRecord(payload);
  if (!root) {
    return {
      apid: null,
      prev_image_ark: null,
      next_image_ark: null,
      waypoint_image_index: null,
      waypoint_image_count: null,
    };
  }

  const links = readRecord(root['links']);
  const selfLink = links ? readRecord(links['self']) : null;
  const rawOffset = selfLink ? readFiniteNumber(selfLink['offset']) : null;
  const rawResults = selfLink ? readFiniteNumber(selfLink['results']) : null;

  let apid = readNonEmptyString(root['apid']);
  if (!apid && links) {
    for (const rel of [
      'image-parents',
      'image-node',
      'image-stream-image-dist',
      'stream-image-dist',
      'image-dist',
    ]) {
      const href = readLinkHref(links, rel);
      const match = href ? DAS_URL_APID_RE.exec(href) : null;
      if (match?.[1]) {
        apid = match[1];
        break;
      }
    }
  }
  if (!apid) {
    for (const linkItem of readRecordArray(root['link'])) {
      const href = readNonEmptyString(linkItem['href']);
      const match = href ? DAS_URL_APID_RE.exec(href) : null;
      if (match?.[1]) {
        apid = match[1];
        break;
      }
    }
  }

  return {
    apid,
    prev_image_ark: extractNavLinkArk(root, NAV_PREV_LINK_RELS, NAV_PREV_ARK_KEYS),
    next_image_ark: extractNavLinkArk(root, NAV_NEXT_LINK_RELS, NAV_NEXT_ARK_KEYS),
    waypoint_image_index:
      rawOffset !== null && Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : null,
    waypoint_image_count:
      rawResults !== null && Number.isInteger(rawResults) && rawResults >= 0 ? rawResults : null,
  };
}

export function parseDasParentsResponse(payload: unknown): DasParentDgsInfo | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  const parents = readRecordArray(root['parents']);
  const dgsParent =
    parents.find((entry) => (readNonEmptyString(entry['nameSpace']) ?? '').toLowerCase() === 'dgs') ??
    parents[0];
  if (!dgsParent) {
    return null;
  }
  const childName = readNonEmptyString(dgsParent['childName']);
  if (!childName) {
    return null;
  }
  const match = DGS_CHILD_NAME_RE.exec(childName);
  if (!match?.[1]) {
    return null;
  }
  const parsedImageNum = match[2] ? Number.parseInt(match[2], 10) : Number.NaN;
  return {
    dgs_number: normalizeDgsNumber(match[1]),
    film_apid: readNonEmptyString(dgsParent['parentApid']),
    child_name: childName,
    image_number: Number.isInteger(parsedImageNum) && parsedImageNum >= 1 ? parsedImageNum : null,
  };
}

export function parseDasFilmNodeResponse(payload: unknown, fallbackDgs: string): DasFilmNodeInfo {
  const root = readRecord(payload);
  const name = root ? readNonEmptyString(root['name']) : null;
  const filmApid = root ? readNonEmptyString(root['apid']) : null;
  const childCount = root ? readFiniteNumber(root['childCount']) : null;
  const dgsNumber = normalizeDgsNumber(name && /^\d{1,12}$/.test(name) ? name : fallbackDgs);
  const accessStatus = parseDasAccessControlStatus(payload, `DGS film ${dgsNumber}`);
  const restricted =
    accessStatus.state === 'restricted' ? true : accessStatus.state === 'unrestricted' ? false : null;
  return {
    dgs_number: dgsNumber,
    film_apid: filmApid,
    total_images: childCount !== null && Number.isInteger(childCount) && childCount >= 0 ? childCount : 0,
    restricted,
  };
}

export function classifyDasApidNode(payload: unknown, apid: string): DasApidNodeClassification {
  const root = readRecord(payload);
  if (!root || Object.keys(root).length === 0) {
    return { kind: 'needs_parent_lookup', currentImageArk: null };
  }
  const name = readNonEmptyString(root['name']);
  const childCount = readFiniteNumber(root['childCount']);
  const resolvedApid = readNonEmptyString(root['apid']) ?? apid;
  if (name && /^\d{1,12}$/.test(name)) {
    const dgsNumber = normalizeDgsNumber(name);
    const parsedNode = parseDasFilmNodeResponse(payload, dgsNumber);
    return {
      kind: 'film_container',
      dgsNumber: parsedNode.dgs_number,
      filmNode: {
        ...parsedNode,
        film_apid: parsedNode.film_apid ?? resolvedApid,
      },
    };
  }
  if (childCount !== null && Number.isInteger(childCount) && childCount > 0) {
    const accessStatus = parseDasAccessControlStatus(payload, `DAS film ${resolvedApid}`);
    const restricted =
      accessStatus.state === 'restricted' ? true : accessStatus.state === 'unrestricted' ? false : null;
    return {
      kind: 'apid_container',
      filmApid: resolvedApid,
      totalImages: childCount,
      restricted,
    };
  }
  const currentImageArk = extractDasNodeArk(payload);
  const frameIdentity = extractDasFrameIdentityFromNode(payload);
  if (frameIdentity.dgs_number) {
    return {
      kind: 'frame_with_dgs',
      dgsNumber: frameIdentity.dgs_number,
      imageNumber: frameIdentity.image_number,
      currentImageArk,
    };
  }
  return { kind: 'needs_parent_lookup', currentImageArk };
}

export function extractDgsNumberFromDasChildren(payload: unknown): string | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  for (const child of readRecordArray(root['children'])) {
    const fromName = extractDasFrameIdentityFromName(readNonEmptyString(child['name'])).dgs_number;
    if (fromName) {
      return fromName;
    }
    const rawLocator = readNonEmptyString(child['locator']);
    if (rawLocator) {
      const locatorMatch = DAS_FRAME_LOCATOR_RE.exec(rawLocator);
      const locatorDgs = locatorMatch?.[1] ?? locatorMatch?.[2];
      if (locatorDgs) {
        return normalizeDgsNumber(locatorDgs);
      }
    }
  }
  return null;
}

export function buildDasApidUnresolvableError(apid: string): FamilySearchError {
  return new FamilySearchError(
    'IMAGE_UNAVAILABLE',
    `DAS APID '${apid}' did not expose a parent DGS film or browsable film children in FamilySearch DAS metadata.`,
    {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: `Download this image directly with 'kinloom familysearch download ${apid} --out <PATH>' or locate its parent DGS film with 'kinloom familysearch catalog'.`,
    }
  );
}

const DAS_ARK_EXPLICIT_KEYS = [
  'ark',
  'imageArk',
  'image_ark',
  'frameArk',
  'frame_ark',
  'arkName',
  'arkId',
  'ark_id',
  'digitalArtifactArk',
  'digital_artifact_ark',
  'currentImageArk',
  'current_image_ark',
  'pal',
  'persistentIdentifier',
  'persistentId',
  'id',
  'imageId',
  'image_id',
] as const;

const DAS_ARK_URL_KEYS = ['about', 'uri', 'url', 'webUrl', 'viewerUrl', 'href', 'resource'] as const;

const DAS_ARK_NESTED_KEYS = [
  'metadata',
  'properties',
  'artifact',
  'image',
  'node',
  'data',
  'filmState',
  'imageData',
  'imageMetadata',
  'imageMeta',
  'filmGroup',
  'digitalArtifact',
  'digital_artifact',
  'sourceDescription',
] as const;

const DAS_ARK_SKIP_LINK_RELS = new Set([
  'prev',
  'previous',
  'prev-image',
  'previous-image',
  'next',
  'next-image',
  'parent',
  'parents',
  'first',
  'last',
]);

export function extractDasNodeArk(payload: unknown): string | null {
  let fallbackArk: string | null = null;

  const inspectString = (raw: unknown, allowBareImageArk: boolean): string | null => {
    const text = readNonEmptyString(raw);
    if (!text) {
      return null;
    }
    const imageArk = extractImageArkFromCandidate(text);
    if (imageArk) {
      return imageArk;
    }
    if (allowBareImageArk) {
      const bare = BARE_IMAGE_ARK_RE.exec(text);
      if (bare?.[1]) {
        return `ark:/61903/${bare[1]}`;
      }
    }
    if (!fallbackArk) {
      fallbackArk = extractArkFromText(text);
    }
    return null;
  };

  const inspectLinkEntry = (entry: unknown, rel?: string): string | null => {
    if (rel && DAS_ARK_SKIP_LINK_RELS.has(rel.toLowerCase())) {
      return null;
    }
    const linkObj = readRecord(entry);
    if (!linkObj) {
      return inspectString(entry, false);
    }
    const entryRel = readNonEmptyString(linkObj['rel']);
    if (entryRel && DAS_ARK_SKIP_LINK_RELS.has(entryRel.toLowerCase())) {
      return null;
    }
    for (const key of LINK_VALUE_KEYS) {
      const found = inspectString(linkObj[key], key === 'ark');
      if (found) {
        return found;
      }
    }
    return null;
  };

  const inspectRecord = (record: Record<string, unknown>, depth: number): string | null => {
    for (const key of DAS_ARK_EXPLICIT_KEYS) {
      const found = inspectString(record[key], true);
      if (found) {
        return found;
      }
    }
    for (const key of DAS_ARK_URL_KEYS) {
      const found = inspectString(record[key], false);
      if (found) {
        return found;
      }
    }

    const rawLinks = record['links'];
    if (Array.isArray(rawLinks)) {
      for (const linkItem of rawLinks) {
        const found = inspectLinkEntry(linkItem);
        if (found) {
          return found;
        }
      }
    } else {
      const links = readRecord(rawLinks);
      if (links) {
        for (const [rel, val] of Object.entries(links)) {
          const found = inspectLinkEntry(val, rel);
          if (found) {
            return found;
          }
        }
      }
    }

    for (const linkItem of readRecordArray(record['link'])) {
      const found = inspectLinkEntry(linkItem);
      if (found) {
        return found;
      }
    }

    const rawIdentifiers = record['identifiers'];
    if (Array.isArray(rawIdentifiers)) {
      for (const item of rawIdentifiers) {
        if (typeof item === 'string') {
          const found = inspectString(item, true);
          if (found) {
            return found;
          }
        } else {
          const itemRec = readRecord(item);
          if (itemRec) {
            for (const key of ['value', 'uri', 'href', 'resource', 'ark']) {
              const found = inspectString(itemRec[key], true);
              if (found) {
                return found;
              }
            }
          }
        }
      }
    } else {
      for (const idStr of extractAllIdentifierStrings(record)) {
        const found = inspectString(idStr, true);
        if (found) {
          return found;
        }
      }
    }

    for (const desc of readRecordArray(record['sourceDescriptions'])) {
      const found = extractImageArkFromSourceDescription(desc) ?? inspectString(desc['about'], false);
      if (found) {
        return found;
      }
    }

    if (depth < 3) {
      for (const key of DAS_ARK_NESTED_KEYS) {
        const nested = readRecord(record[key]);
        if (nested) {
          const found = inspectRecord(nested, depth + 1);
          if (found) {
            return found;
          }
        }
      }
    }

    return null;
  };

  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  return inspectRecord(root, 0) ?? fallbackArk;
}

export function parseDasFilmChildrenResponse(
  payload: unknown,
  dgsNumber: string | null,
  env: FamilySearchEnv,
  options?: {
    readonly parentRestricted?: boolean | null | undefined;
    readonly filmApid?: string | null | undefined;
  }
): FsFilmFrame[] {
  const root = readRecord(payload);
  if (!root) {
    return [];
  }
  const normalizedDgs = dgsNumber ? normalizeDgsNumber(dgsNumber) : null;
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const frames: FsFilmFrame[] = [];
  for (const child of readRecordArray(root['children'])) {
    const apid = readNonEmptyString(child['apid']);
    const name = readNonEmptyString(child['name']);
    if (!apid || !name) {
      continue;
    }
    const locator =
      readNonEmptyString(child['locator']) ?? (normalizedDgs ? `dgs:${normalizedDgs}.${name}` : apid);
    const orderRaw = readFiniteNumber(child['order']);
    let imageNumber: number | null =
      orderRaw !== null && Number.isInteger(orderRaw) && orderRaw >= 1 ? orderRaw : null;
    if (imageNumber === null) {
      const childMatch = DGS_CHILD_NAME_RE.exec(name);
      if (childMatch?.[2]) {
        const parsedNum = Number.parseInt(childMatch[2], 10);
        if (Number.isInteger(parsedNum) && parsedNum >= 1) {
          imageNumber = parsedNum;
        }
      }
    }
    if (imageNumber === null) {
      imageNumber = frames.length + 1;
    }
    const frameArk = extractDasNodeArk(child);
    const frameRestricted = parseDasFrameRestricted(child, locator);
    const restricted =
      frameRestricted !== null ? frameRestricted : options?.parentRestricted === false ? false : null;
    frames.push({
      image_number: imageNumber,
      name,
      apid,
      locator,
      ark: frameArk,
      viewer_url: frameArk
        ? `${webOrigin}/${frameArk}`
        : normalizedDgs
          ? buildFilmFrameViewerUrl(env, normalizedDgs, imageNumber)
          : buildRmsFilmFrameViewerUrl(env, options?.filmApid ?? apid, imageNumber),
      restricted,
    });
  }
  return frames;
}

export function resolveDasNodeDownload(payload: unknown, targetLabel: string): RecordImageResolution {
  const root = readRecord(payload);
  if (!root || Object.keys(root).length === 0) {
    return {
      status: 'unavailable',
      reason: `No DAS image node metadata returned for '${targetLabel}'.`,
    };
  }
  const classified = classifyDasErrorPayload(root, targetLabel);
  if (classified) {
    return {
      status: classified.errorCode === 'IMAGE_RESTRICTED' ? 'restricted' : 'unavailable',
      reason: classified.message,
    };
  }
  return resolveRecordImageDownload(root, targetLabel);
}

export function assembleFilmResult(options: {
  readonly dgsNumber: string | null;
  readonly filmApid: string | null;
  readonly totalImages: number;
  readonly start: number;
  readonly limit: number;
  readonly fetchedFrames: readonly FsFilmFrame[];
  readonly filmRestricted?: boolean | null | undefined;
  readonly currentImageNumber: number | null;
  readonly currentImageArk: string | null;
  readonly prevImageArk: string | null;
  readonly nextImageArk: string | null;
  readonly waypointImageIndex: number | null;
  readonly waypointImageCount: number | null;
  readonly env: FamilySearchEnv;
  readonly transport: FamilySearchAuthMode;
}): FsFilmResult {
  const normalizedDgs =
    options.dgsNumber && options.dgsNumber.trim().length > 0 ? normalizeDgsNumber(options.dgsNumber) : null;
  const filmViewerUrl = normalizedDgs
    ? buildFilmViewerUrl(options.env, normalizedDgs)
    : buildRmsFilmViewerUrl(options.env, options.filmApid ?? '');
  const webOrigin = FAMILYSEARCH_ENDPOINTS[options.env].webOrigin;
  const annotateFrame = (frame: FsFilmFrame): FsFilmFrame => {
    if (options.currentImageNumber === null) {
      return frame;
    }
    let assignedArk: string | null = null;
    if (frame.image_number === options.currentImageNumber && options.currentImageArk) {
      assignedArk = options.currentImageArk;
    } else if (frame.image_number === options.currentImageNumber - 1 && options.prevImageArk) {
      assignedArk = options.prevImageArk;
    } else if (frame.image_number === options.currentImageNumber + 1 && options.nextImageArk) {
      assignedArk = options.nextImageArk;
    }
    if (!assignedArk) {
      return frame;
    }
    const frameFallbackViewerUrl = normalizedDgs
      ? buildFilmFrameViewerUrl(options.env, normalizedDgs, frame.image_number)
      : buildRmsFilmFrameViewerUrl(options.env, options.filmApid ?? frame.apid, frame.image_number);
    return {
      ...frame,
      ark: assignedArk,
      viewer_url:
        frame.viewer_url === filmViewerUrl || frame.viewer_url === frameFallbackViewerUrl
          ? `${webOrigin}/${assignedArk}`
          : frame.viewer_url,
    };
  };

  const currentImageNumber = options.currentImageNumber;
  const annotatedAll = options.fetchedFrames.map(annotateFrame);
  const frames = annotatedAll.slice(0, options.limit);
  const prevFrame =
    currentImageNumber !== null && currentImageNumber > 1
      ? (annotatedAll.find((f) => f.image_number === currentImageNumber - 1) ?? null)
      : null;
  const nextFrame =
    currentImageNumber !== null
      ? (annotatedAll.find((f) => f.image_number === currentImageNumber + 1) ?? null)
      : null;
  const totalImages = Math.max(
    options.totalImages,
    frames.length > 0 ? (frames[frames.length - 1]?.image_number ?? 0) : 0
  );
  const lastReturned = frames.length > 0 ? (frames[frames.length - 1]?.image_number ?? 0) : 0;
  const restrictedCount = frames.filter((frame) => frame.restricted === true).length;
  const restricted: boolean | null =
    restrictedCount > 0 || options.filmRestricted === true
      ? true
      : frames.length > 0 || options.filmRestricted === false
        ? false
        : null;
  const warnings: string[] =
    restrictedCount > 0
      ? [
          `DAS manifest is readable, but ${restrictedCount} of ${frames.length} returned frame(s) report restricted access. Raw DGS frame downloads may fail with IMAGE_RESTRICTED (HTTP 403) and require a FamilySearch Center, affiliate library, or partner authorization.`,
        ]
      : options.filmRestricted === true
        ? [
            'DAS manifest reports restricted access on this film. Raw DGS frame downloads may fail with IMAGE_RESTRICTED (HTTP 403) and require a FamilySearch Center, affiliate library, or partner authorization.',
          ]
        : [];

  return {
    ok: true,
    dgs_number: normalizedDgs,
    film_apid: options.filmApid,
    total_images: totalImages,
    start: options.start,
    limit: options.limit,
    returned: frames.length,
    truncated: totalImages > 0 && lastReturned < totalImages,
    restricted,
    warnings,
    current_image_number: options.currentImageNumber,
    current_image_ark: options.currentImageArk,
    prev_image_ark: options.prevImageArk ?? prevFrame?.ark ?? null,
    next_image_ark: options.nextImageArk ?? nextFrame?.ark ?? null,
    prev_frame: prevFrame,
    next_frame: nextFrame,
    waypoint_image_index: options.waypointImageIndex,
    waypoint_image_count: options.waypointImageCount,
    frames,
    url: filmViewerUrl,
    transport: options.transport,
  };
}

export interface ResolveFamilySearchFilmJsonRequest {
  readonly url: string;
  readonly accept: string;
  readonly resourceLabel: string;
}

export async function resolveFamilySearchFilm(options: {
  readonly parsedTarget: ParsedFilmTarget;
  readonly filmOptions: { readonly start?: number | undefined; readonly limit: number };
  readonly env: FamilySearchEnv;
  readonly transport: FamilySearchAuthMode;
  readonly imageMetaOrigin: string;
  readonly dasOrigin: string;
  readonly imageMetaAccept: string;
  readonly dasAccept: string;
  readonly fetchJson: (request: ResolveFamilySearchFilmJsonRequest) => Promise<unknown>;
}): Promise<FsFilmResult> {
  const {
    parsedTarget,
    filmOptions,
    env,
    transport,
    imageMetaOrigin,
    dasOrigin,
    imageMetaAccept,
    dasAccept,
    fetchJson,
  } = options;

  const safeImageMetaOrigin = assertAllowedFamilySearchOrigin(imageMetaOrigin, 'imageMetaOrigin');
  const safeDasOrigin = assertAllowedFamilySearchOrigin(dasOrigin, 'dasOrigin');
  if (!Number.isInteger(filmOptions.limit) || filmOptions.limit < 1) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid film limit '${String(filmOptions.limit)}'. Expected a positive integer.`,
      { exitCode: 2 }
    );
  }
  if (filmOptions.start !== undefined && (!Number.isInteger(filmOptions.start) || filmOptions.start < 1)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid film start '${String(filmOptions.start)}'. Expected a positive integer.`,
      { exitCode: 2 }
    );
  }

  let dgsNumber: string;
  let preloadedFilmNode: DasFilmNodeInfo | null = null;
  let filmApid: string | null = null;
  let currentImageNumber: number | null = null;
  let currentImageArk: string | null = null;
  let prevImageArk: string | null = null;
  let nextImageArk: string | null = null;
  let waypointImageIndex: number | null = null;
  let waypointImageCount: number | null = null;

  switch (parsedTarget.kind) {
    case 'dgs': {
      if (!/^\d{1,12}$/.test(parsedTarget.dgsNumber)) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch DGS number '${parsedTarget.dgsNumber}'.`,
          { exitCode: 2 }
        );
      }
      dgsNumber = parsedTarget.dgsNumber;
      break;
    }
    case 'image_ark': {
      if (!/^ark:\/61903\/3:1:[A-Za-z0-9._-]+$/i.test(parsedTarget.ark) || parsedTarget.ark.includes('..')) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch image ARK '${parsedTarget.ark}'.`,
          { exitCode: 2 }
        );
      }
      currentImageArk = parsedTarget.ark;
      const imgMeta = await fetchJson({
        url: `${safeImageMetaOrigin}/${parsedTarget.ark}`,
        accept: imageMetaAccept,
        resourceLabel: parsedTarget.ark,
      });
      const resolution = resolveRecordImageDownload(imgMeta, parsedTarget.ark);
      if (resolution.status === 'restricted') {
        throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      const nav = extractRecordImageNavigation(imgMeta);
      prevImageArk = nav.prev_image_ark;
      nextImageArk = nav.next_image_ark;
      waypointImageIndex = nav.waypoint_image_index;
      waypointImageCount = nav.waypoint_image_count;
      if (!nav.apid) {
        throw new FamilySearchError(
          'IMAGE_UNAVAILABLE',
          `Image '${parsedTarget.ark}' did not expose a DAS APID to resolve its parent DGS film.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      const parentsData = await fetchJson({
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(nav.apid)}/parents`,
        accept: dasAccept,
        resourceLabel: parsedTarget.ark,
      });
      const parentInfo = parseDasParentsResponse(parentsData);
      if (!parentInfo) {
        throw new FamilySearchError(
          'IMAGE_UNAVAILABLE',
          `Image '${parsedTarget.ark}' did not expose a parent DGS film in DAS metadata.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      dgsNumber = parentInfo.dgs_number;
      filmApid = parentInfo.film_apid;
      currentImageNumber = parentInfo.image_number;
      break;
    }
    case 'das_apid': {
      if (!DAS_APID_RE.test(parsedTarget.apid)) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch DAS APID '${parsedTarget.apid}'.`,
          { exitCode: 2 }
        );
      }
      const apidNodeData = await fetchJson({
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}`,
        accept: dasAccept,
        resourceLabel: parsedTarget.apid,
      });
      const apidError = classifyDasErrorPayload(apidNodeData, parsedTarget.apid);
      if (apidError) {
        throw new FamilySearchError(apidError.errorCode, apidError.message, {
          exitCode: 1,
          requiresInteractiveHuman: false,
          hint: apidError.hint,
          ...(apidError.status !== undefined ? { status: apidError.status } : {}),
        });
      }
      const classification = classifyDasApidNode(apidNodeData, parsedTarget.apid);
      switch (classification.kind) {
        case 'film_container': {
          dgsNumber = classification.dgsNumber;
          preloadedFilmNode = classification.filmNode;
          filmApid = classification.filmNode.film_apid;
          break;
        }
        case 'apid_container': {
          const start = filmOptions.start ?? 1;
          const childrenData = await fetchJson({
            url: `${safeDasOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/children?pos=${start - 1}&count=${filmOptions.limit}`,
            accept: dasAccept,
            resourceLabel: parsedTarget.apid,
          });
          const discoveredDgs = extractDgsNumberFromDasChildren(childrenData);
          const fetchedFrames = parseDasFilmChildrenResponse(childrenData, discoveredDgs, env, {
            parentRestricted: classification.restricted,
            filmApid: classification.filmApid,
          });
          assertDasFilmFramesAvailable({
            dgsNumber: discoveredDgs,
            filmApid: classification.filmApid,
            totalImages: classification.totalImages,
            start,
            fetchedFrames,
            childrenData,
          });
          return assembleFilmResult({
            dgsNumber: discoveredDgs,
            filmApid: classification.filmApid,
            totalImages: classification.totalImages,
            start,
            limit: filmOptions.limit,
            fetchedFrames,
            filmRestricted: classification.restricted,
            currentImageNumber: null,
            currentImageArk: null,
            prevImageArk: null,
            nextImageArk: null,
            waypointImageIndex: null,
            waypointImageCount: null,
            env,
            transport,
          });
        }
        case 'frame_with_dgs': {
          dgsNumber = classification.dgsNumber;
          currentImageNumber = classification.imageNumber;
          currentImageArk = classification.currentImageArk;
          break;
        }
        case 'needs_parent_lookup': {
          currentImageArk = classification.currentImageArk;
          const parentsData = await fetchJson({
            url: `${safeDasOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/parents`,
            accept: dasAccept,
            resourceLabel: parsedTarget.apid,
          });
          const parentInfo = parseDasParentsResponse(parentsData);
          if (!parentInfo) {
            throw buildDasApidUnresolvableError(parsedTarget.apid);
          }
          dgsNumber = parentInfo.dgs_number;
          filmApid = parentInfo.film_apid;
          currentImageNumber = parentInfo.image_number;
          break;
        }
        default: {
          const _exhaustiveClassification: never = classification;
          throw new Error(`Unhandled DAS APID classification: ${String(_exhaustiveClassification)}`);
        }
      }
      break;
    }
    default: {
      const _exhaustiveTarget: never = parsedTarget;
      throw new Error(`Unhandled film target: ${String(_exhaustiveTarget)}`);
    }
  }

  const encodedDgs = encodeURIComponent(`dgs:${dgsNumber}`);
  const dgsLabel = `dgs:${dgsNumber}`;
  let filmNode: DasFilmNodeInfo;
  if (preloadedFilmNode) {
    filmNode = preloadedFilmNode;
  } else {
    const nodeData = await fetchJson({
      url: `${safeDasOrigin}/das/v2/${encodedDgs}`,
      accept: dasAccept,
      resourceLabel: dgsLabel,
    });
    assertDasFilmNodeAccessible(nodeData, dgsNumber);
    filmNode = parseDasFilmNodeResponse(nodeData, dgsNumber);
  }
  const start = filmOptions.start ?? (currentImageNumber !== null ? Math.max(1, currentImageNumber - 1) : 1);
  const fetchCount =
    currentImageNumber !== null && filmOptions.start === undefined
      ? Math.max(filmOptions.limit, 3)
      : filmOptions.limit;
  const childrenData = await fetchJson({
    url: `${safeDasOrigin}/das/v2/${encodedDgs}/children?pos=${start - 1}&count=${fetchCount}`,
    accept: dasAccept,
    resourceLabel: dgsLabel,
  });
  const fetchedFrames = parseDasFilmChildrenResponse(childrenData, filmNode.dgs_number, env, {
    parentRestricted: filmNode.restricted,
  });
  assertDasFilmFramesAvailable({
    dgsNumber: filmNode.dgs_number,
    filmApid: filmNode.film_apid ?? filmApid,
    totalImages: filmNode.total_images,
    start,
    fetchedFrames,
    childrenData,
  });

  return assembleFilmResult({
    dgsNumber: filmNode.dgs_number,
    filmApid: filmNode.film_apid ?? filmApid,
    totalImages: filmNode.total_images,
    start,
    limit: filmOptions.limit,
    fetchedFrames,
    filmRestricted: filmNode.restricted,
    currentImageNumber,
    currentImageArk,
    prevImageArk,
    nextImageArk,
    waypointImageIndex,
    waypointImageCount,
    env,
    transport,
  });
}

export function buildRecordImageDirectDownloadUrl(
  webOrigin: string,
  apid: string | null,
  imageId: string
): string {
  const dasId = apid?.trim() || imageId;
  return `${webOrigin}/das/v2/${encodeURIComponent(dasId)}/dist.jpg?redirect=false`;
}

type DasAccessControlStatus =
  | { readonly state: 'restricted'; readonly reason: string }
  | { readonly state: 'unrestricted' }
  | { readonly state: 'unknown' };

function inspectAccessFlags(obj: Record<string, unknown>, label: string): DasAccessControlStatus {
  if (obj['authorized'] === false) {
    return {
      state: 'restricted',
      reason: `'${label}' is restricted by FamilySearch access controls (authorized=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
    };
  }
  if (obj['allowDownload'] === false) {
    return {
      state: 'restricted',
      reason: `'${label}' does not permit download under FamilySearch access controls (allowDownload=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
    };
  }
  if (obj['restricted'] === true && obj['authorized'] !== true) {
    return {
      state: 'restricted',
      reason: `'${label}' is restricted by FamilySearch rights or partner controls (restricted=true). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
    };
  }
  if (obj['authorized'] === true || obj['restricted'] === false) {
    return { state: 'unrestricted' };
  }
  return { state: 'unknown' };
}

function parseDasAccessControlStatus(payload: unknown, label: string): DasAccessControlStatus {
  const root = readRecord(payload);
  if (!root) {
    return { state: 'unknown' };
  }

  const rightsList: string[] = [];
  const collectRights = (value: unknown): void => {
    if (typeof value === 'string') {
      const cleaned = readNonEmptyString(value);
      if (cleaned) rightsList.push(cleaned);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        const cleaned = readNonEmptyString(item);
        if (cleaned) rightsList.push(cleaned);
      }
    }
  };
  collectRights(root['rights']);
  for (const desc of readRecordArray(root['sourceDescriptions'])) {
    collectRights(desc['rights']);
  }

  let sawUnrestricted = false;
  for (const rightsUri of rightsList) {
    if (!rightsUri.toLowerCase().includes('accesscontrol')) {
      continue;
    }
    let parsedRights: URL;
    try {
      parsedRights = new URL(rightsUri);
    } catch {
      continue;
    }
    const authorized = parsedRights.searchParams.get('authorized')?.toLowerCase();
    const allowDownload = parsedRights.searchParams.get('allowDownload')?.toLowerCase();
    const restricted = parsedRights.searchParams.get('restricted')?.toLowerCase();
    if (authorized === 'false') {
      return {
        state: 'restricted',
        reason: `'${label}' is restricted by FamilySearch access controls (authorized=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      };
    }
    if (allowDownload === 'false') {
      return {
        state: 'restricted',
        reason: `'${label}' does not permit download under FamilySearch access controls (allowDownload=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      };
    }
    if (restricted === 'true' && authorized !== 'true') {
      return {
        state: 'restricted',
        reason: `'${label}' is restricted by FamilySearch rights or partner controls (restricted=true). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      };
    }
    if (authorized === 'true' || restricted === 'false') {
      sawUnrestricted = true;
    }
  }

  const accessControl = readRecord(root['accessControl']);
  if (accessControl) {
    const acStatus = inspectAccessFlags(accessControl, label);
    if (acStatus.state === 'restricted') {
      return acStatus;
    }
    if (acStatus.state === 'unrestricted') {
      sawUnrestricted = true;
    }
  }

  const readPermissionField = (value: unknown): string | null => {
    const direct = readNonEmptyString(value);
    if (direct) {
      return direct;
    }
    if (Array.isArray(value)) {
      const joined = value
        .map((entry) => readNonEmptyString(entry))
        .filter((entry): entry is string => entry !== null)
        .join(':');
      return joined || null;
    }
    return null;
  };
  const rawPermission = readPermissionField(root['permission']) ?? readPermissionField(root['permissions']);
  if (rawPermission) {
    const permClassified = classifyDasPermissionString(rawPermission, label);
    if (permClassified) {
      return { state: 'restricted', reason: permClassified.message };
    }
    const permTokens = rawPermission
      .split(/[:,\s]+/)
      .map((token) => token.trim())
      .filter(Boolean);
    if (permTokens.some((token) => /^ThemisPrmAnyone$/i.test(token))) {
      sawUnrestricted = true;
    }
  }

  const directStatus = inspectAccessFlags(root, label);
  if (directStatus.state === 'restricted') {
    return directStatus;
  }
  if (directStatus.state === 'unrestricted' || sawUnrestricted) {
    return { state: 'unrestricted' };
  }

  return { state: 'unknown' };
}

function parseDasFrameRestricted(child: Record<string, unknown>, label: string): boolean | null {
  const status = parseDasAccessControlStatus(child, label);
  if (status.state === 'restricted') {
    return true;
  }
  return status.state === 'unrestricted' ? false : null;
}

export function extractAccessControlRestriction(payload: unknown, label: string): string | null {
  const status = parseDasAccessControlStatus(payload, label);
  return status.state === 'restricted' ? status.reason : null;
}

export interface DasErrorClassification {
  readonly errorCode: 'IMAGE_RESTRICTED' | 'NOT_FOUND' | 'IMAGE_UNAVAILABLE';
  readonly message: string;
  readonly hint: string;
  readonly status?: number | undefined;
}

const DAS_FORBIDDEN_TEXT_RE =
  /\b(?:forbidden|access\s+to\s+artifact\s+denied|access\s+denied|not\s+authorized|unauthorized|restricted)\b/i;

const DAS_NOT_FOUND_TEXT_RE = /\b(?:not\s+found|does\s+not\s+exist|no\s+such\s+artifact|retired|gone)\b/i;

function extractDgsNumberFromLabel(label: string): string | null {
  const match = /\b(?:dgs(?:\s+film)?[:\s]+)?(\d{5,12})(?:_[A-Za-z0-9-]+)*(?!\d)/i.exec(label);
  return match?.[1] ? normalizeDgsNumber(match[1]) : null;
}

export function buildDasFilmErrorHint(
  errorCode: 'IMAGE_RESTRICTED' | 'NOT_FOUND' | 'IMAGE_UNAVAILABLE',
  dgsOrLabel: string,
  detail?: string
): string {
  const dgs = extractDgsNumberFromLabel(dgsOrLabel);
  const dgsRef = dgs ?? dgsOrLabel;
  if (errorCode === 'IMAGE_RESTRICTED') {
    const mentionsAffiliateOrFhc = Boolean(detail && /ThemisPrmAffiliate|ThemisPrmFhlc/i.test(detail));
    const accessRequirement = mentionsAffiliateOrFhc
      ? 'This film requires a FamilySearch affiliate library or FamilySearch Center (ThemisPrmAffiliate/ThemisPrmFhlc).'
      : 'Catalog available_online: true only means the film is digitized; viewing raw DAS images requires a FamilySearch Center, affiliate library, or partner authorization.';
    return dgs
      ? `${accessRequirement} Search indexed transcripts with 'kinloom familysearch search --scope records --dgs ${dgs}' or open the viewer URL at an authorized location.`
      : `${accessRequirement} Open the viewer URL at an authorized location or search indexed transcripts by collection and name.`;
  }
  if (errorCode === 'NOT_FOUND') {
    if (detail && /exceeds total images/i.test(detail)) {
      return `Retry 'kinloom familysearch film ${dgsRef}' with a --start value within the reported total_images range.`;
    }
    if (DAS_APID_RE.test(dgsOrLabel.trim())) {
      const normalizedApid = dgsOrLabel.trim().toUpperCase();
      return `DAS APID '${normalizedApid}' was not found as a film node. Try 'kinloom familysearch download ${normalizedApid} --out <PATH>' or locate the DGS with 'kinloom familysearch catalog'.`;
    }
    return `Verify the DGS number with 'kinloom familysearch catalog --id <ID>' or check whether the reel is microfilm-only (available_online: false) and not digitized in DAS.`;
  }
  return dgs
    ? `DAS did not return browsable frames for DGS ${dgs}. Inspect 'kinloom familysearch catalog --id <ID>' for film rights and holdings, or search indexed records with 'kinloom familysearch search --scope records --dgs ${dgs}'.`
    : `DAS did not return browsable frames for '${dgsRef}'. Inspect 'kinloom familysearch catalog --id <ID>' for film rights and holdings.`;
}

function classifyDasPermissionString(rawPermission: string, label: string): DasErrorClassification | null {
  const tokens = rawPermission
    .split(/[:,\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }
  const hasPublicGrant = tokens.some((token) => /^ThemisPrmAnyone$/i.test(token));
  if (hasPublicGrant) {
    return null;
  }
  const hasAffiliate = tokens.some((token) => /^ThemisPrmAffiliate$/i.test(token));
  const hasFhlc = tokens.some((token) => /^ThemisPrmFhlc$/i.test(token));
  const hasNoAccess = tokens.some((token) => /^(?:ThemisPrmNoAccess|CdsPrmNoAccess)$/i.test(token));
  if (hasAffiliate || hasFhlc || hasNoAccess) {
    const scopeText =
      hasAffiliate && hasFhlc
        ? 'a FamilySearch affiliate library or FamilySearch Center'
        : hasAffiliate
          ? 'a FamilySearch affiliate library'
          : hasFhlc
            ? 'a FamilySearch Center'
            : 'authorized FamilySearch or partner access';
    return {
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
      message: `'${label}' is restricted by FamilySearch DAS permissions (${rawPermission}). Viewing requires ${scopeText}.`,
      hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, rawPermission),
    };
  }
  return null;
}

export function classifyDasErrorPayload(payload: unknown, label: string): DasErrorClassification | null {
  if (typeof payload === 'string') {
    return classifyDasPermissionString(payload, label);
  }
  const root = readRecord(payload);
  if (!root) {
    return null;
  }

  const restrictedReason = extractAccessControlRestriction(root, label);
  if (restrictedReason) {
    return {
      errorCode: 'IMAGE_RESTRICTED',
      message: restrictedReason,
      hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, restrictedReason),
    };
  }

  const readPermissionField = (value: unknown): string | null => {
    const direct = readNonEmptyString(value);
    if (direct) {
      return direct;
    }
    if (Array.isArray(value)) {
      const joined = value
        .map((entry) => readNonEmptyString(entry))
        .filter((entry): entry is string => entry !== null)
        .join(':');
      return joined || null;
    }
    return null;
  };
  const rawPermission = readPermissionField(root['permission']) ?? readPermissionField(root['permissions']);
  if (rawPermission) {
    const permClassification = classifyDasPermissionString(rawPermission, label);
    if (permClassification) {
      return permClassification;
    }
  }

  const statusNum = readFiniteNumber(root['status'] ?? root['statusCode']);
  const errorName = readNonEmptyString(root['error'] ?? root['errorCode']);
  const errorMsg = readNonEmptyString(root['message'] ?? root['errorMessage'] ?? root['detail']);
  const combined = [errorName, errorMsg].filter(Boolean).join(': ');

  if (statusNum === 403 || (combined && DAS_FORBIDDEN_TEXT_RE.test(combined))) {
    return {
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
      message: `'${label}' is restricted by FamilySearch DAS (${combined || 'HTTP 403 Forbidden'}). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, combined),
    };
  }

  if (statusNum === 404 || statusNum === 410 || (combined && DAS_NOT_FOUND_TEXT_RE.test(combined))) {
    const code = statusNum === 410 ? 410 : 404;
    return {
      errorCode: 'NOT_FOUND',
      status: code,
      message: `'${label}' was not found or is not digitized online in FamilySearch DAS (${combined || `HTTP ${code}`}).`,
      hint: buildDasFilmErrorHint('NOT_FOUND', label, combined),
    };
  }

  if (errorName || (statusNum !== null && statusNum >= 400)) {
    const statusSuffix = statusNum !== null ? ` (status ${statusNum})` : '';
    const detailSuffix = combined ? `: ${combined}` : '';
    return {
      errorCode: 'IMAGE_UNAVAILABLE',
      ...(statusNum !== null ? { status: statusNum } : {}),
      message: `FamilySearch DAS returned an error for '${label}'${statusSuffix}${detailSuffix}.`,
      hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', label, combined),
    };
  }

  return null;
}

export function assertDasFilmNodeAccessible(nodeData: unknown, dgsNumber: string): void {
  const label = `DGS film ${dgsNumber}`;
  const classified = classifyDasErrorPayload(nodeData, label);
  if (classified) {
    throw new FamilySearchError(classified.errorCode, classified.message, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: classified.hint,
      ...(classified.status !== undefined ? { status: classified.status } : {}),
    });
  }
  const root = readRecord(nodeData);
  if (!root || Object.keys(root).length === 0) {
    throw new FamilySearchError(
      'IMAGE_UNAVAILABLE',
      `DGS film '${dgsNumber}' returned an empty DAS manifest (0 digitized frames); the reel may be undigitized, unavailable online, or restricted to a FamilySearch Center or affiliate library.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', dgsNumber),
      }
    );
  }
}

export function assertDasFilmFramesAvailable(options: {
  readonly dgsNumber: string | null;
  readonly filmApid?: string | null | undefined;
  readonly totalImages: number;
  readonly start: number;
  readonly fetchedFrames: readonly FsFilmFrame[];
  readonly childrenData: unknown;
}): void {
  const ref = options.dgsNumber ?? options.filmApid ?? '(unknown)';
  const label = options.dgsNumber ? `DGS film ${options.dgsNumber}` : `DAS film ${ref}`;
  const targetDesc = options.dgsNumber ? `DGS film '${options.dgsNumber}'` : `DAS film '${ref}'`;
  const classified = classifyDasErrorPayload(options.childrenData, label);
  if (classified) {
    throw new FamilySearchError(classified.errorCode, classified.message, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: classified.hint,
      ...(classified.status !== undefined ? { status: classified.status } : {}),
    });
  }
  if (options.fetchedFrames.length > 0) {
    return;
  }
  if (options.totalImages > 0 && options.start > options.totalImages) {
    const message = `Requested start image ${options.start} exceeds total images (${options.totalImages}) for ${targetDesc}.`;
    throw new FamilySearchError('NOT_FOUND', message, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: buildDasFilmErrorHint('NOT_FOUND', ref, message),
    });
  }
  if (options.totalImages > 0) {
    throw new FamilySearchError(
      'IMAGE_UNAVAILABLE',
      `${targetDesc} reported ${options.totalImages} image(s) in DAS metadata but returned 0 frames starting at image ${options.start}; frames are unavailable online or restricted to a FamilySearch Center or affiliate library.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', ref),
      }
    );
  }
  throw new FamilySearchError(
    'IMAGE_UNAVAILABLE',
    `${targetDesc} returned 0 digitized frames from FamilySearch DAS; the reel may be undigitized, unavailable online, or restricted to a FamilySearch Center or affiliate library.`,
    {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', ref),
    }
  );
}

export function resolveRecordImageDownload(payload: unknown, ark: string): RecordImageResolution {
  const root = readRecord(payload);
  if (!root) {
    return {
      status: 'unavailable',
      reason: `No image metadata payload returned for '${ark}'.`,
    };
  }

  const restrictedReason = extractAccessControlRestriction(root, ark);
  if (restrictedReason) {
    return {
      status: 'restricted',
      reason: restrictedReason,
    };
  }

  let candidateDistUrl: string | null = null;
  const linksMap = readRecord(root['links']);
  if (linksMap) {
    candidateDistUrl =
      readLinkHref(linksMap, 'image-stream-image-dist') ??
      readLinkHref(linksMap, 'stream-image-dist') ??
      readLinkHref(linksMap, 'image-dist');
  }
  if (!candidateDistUrl) {
    for (const linkItem of readRecordArray(root['link'])) {
      const rel = (readNonEmptyString(linkItem['rel']) ?? '').toLowerCase();
      const href = readNonEmptyString(linkItem['href']);
      if (
        href &&
        (rel === 'stream-image-dist' ||
          rel === 'image-stream-image-dist' ||
          rel === 'image-dist' ||
          /\/dist\.jpg(?:[?#]|$)/i.test(href))
      ) {
        candidateDistUrl = href;
        break;
      }
    }
  }

  if (!candidateDistUrl) {
    return {
      status: 'unavailable',
      reason: `No downloadable image stream (dist.jpg) is exposed for '${ark}'. The scan may be partner-restricted or unavailable for direct download.`,
    };
  }

  const safeDistUrl = assertAllowedFamilySearchUrl(candidateDistUrl).toString();
  const apidFromRoot = readNonEmptyString(root['apid']);
  const apidFromUrl = /\/das\/v2\/([^/?#]+)\/dist\.jpg(?:[?#]|$)/i.exec(safeDistUrl)?.[1] ?? null;
  return {
    status: 'available',
    apid: apidFromRoot ?? apidFromUrl,
    distUrl: safeDistUrl,
  };
}

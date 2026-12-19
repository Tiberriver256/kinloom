import {
  assertAllowedFamilySearchOrigin,
  type DasFrameIdentity,
  extractDasFrameIdentityFromName,
  extractDasFrameIdentityFromNode,
  extractDasNodeArk,
  extractRecordImageNavigation,
  parseDasFilmChildrenResponse,
  parseDasParentsResponse,
  parseMemoryDownloadTarget,
  resolveAdjacentRecordImageArkByLinks,
  resolveDasNodeDownload,
  resolveRecordImageDownload,
} from './dasFilm.js';
import { extractArtifactUrlFromMemoryPayload } from './gedcomxNormalizers.js';
import { assertAllowedFamilySearchUrl, extractArkFromText } from './identifiers.js';
import { type FamilySearchEnv, FamilySearchError } from './types.js';

export interface FamilySearchDownloadBytesResult {
  readonly sourceUrl: string;
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly ark: string | null;
  readonly dgsNumber: string | null;
  readonly imageNumber: number | null;
}

export interface FamilySearchDownloadMetaRequest {
  readonly url: string;
  readonly accept: string;
  readonly resourceLabel: string;
}

export interface FamilySearchVerifiedImageDownloadRequest {
  readonly apidOrId: string;
  readonly fallbackId: string;
  readonly label: string;
  readonly distUrl: string;
  readonly ark: string | null;
  readonly frameIdentity: DasFrameIdentity;
}

export interface FamilySearchArtifactUrlDownloadRequest {
  readonly url: string;
  readonly ark: string | null;
}

export interface RunFamilySearchDownloadWorkflowOptions<TContext> {
  readonly memoryIdOrUrl: string;
  readonly downloadOptions?: { readonly offset?: number | undefined } | undefined;
  readonly env: FamilySearchEnv;
  readonly imageMetaOrigin: string;
  readonly dasOrigin: string;
  readonly memoryMetaOrigin: string;
  readonly imageMetaAccept: string;
  readonly dasAccept: string;
  readonly memoryMetaAccept: string;
  readonly tryDownloadDirectArtifactUrl?: (
    request: FamilySearchArtifactUrlDownloadRequest
  ) => Promise<FamilySearchDownloadBytesResult | null>;
  readonly withContext: <T>(fn: (context: TContext) => Promise<T>) => Promise<T>;
  readonly fetchImageMetaJson: (
    context: TContext,
    request: FamilySearchDownloadMetaRequest
  ) => Promise<unknown>;
  readonly fetchMemoryMetaJson: (
    context: TContext,
    request: FamilySearchDownloadMetaRequest
  ) => Promise<unknown>;
  readonly downloadVerifiedImage: (
    context: TContext,
    request: FamilySearchVerifiedImageDownloadRequest
  ) => Promise<FamilySearchDownloadBytesResult>;
  readonly downloadArtifactUrl: (
    context: TContext,
    request: FamilySearchArtifactUrlDownloadRequest
  ) => Promise<FamilySearchDownloadBytesResult>;
}

export async function runFamilySearchDownloadWorkflow<TContext>(
  options: RunFamilySearchDownloadWorkflowOptions<TContext>
): Promise<FamilySearchDownloadBytesResult> {
  const {
    memoryIdOrUrl,
    downloadOptions,
    env,
    imageMetaAccept,
    dasAccept,
    memoryMetaAccept,
    tryDownloadDirectArtifactUrl,
    withContext,
    fetchImageMetaJson,
    fetchMemoryMetaJson,
    downloadVerifiedImage,
    downloadArtifactUrl,
  } = options;

  const target = parseMemoryDownloadTarget(memoryIdOrUrl);
  const offset = downloadOptions?.offset ?? 0;
  if (offset !== 0 && target.kind !== 'record_image_ark') {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Option '--offset' is only supported for historical record image ARKs (ark:/61903/3:1:*).`,
      { exitCode: 2 }
    );
  }

  const safeImageMetaOrigin = assertAllowedFamilySearchOrigin(options.imageMetaOrigin, 'imageMetaOrigin');
  const safeDasOrigin = assertAllowedFamilySearchOrigin(options.dasOrigin, 'dasOrigin');
  const safeMemoryMetaOrigin = assertAllowedFamilySearchOrigin(options.memoryMetaOrigin, 'memoryMetaOrigin');

  const resolvedArk =
    target.kind === 'record_image_ark' || target.kind === 'memory_ark'
      ? target.ark
      : target.kind === 'artifact_url'
        ? extractArkFromText(target.url)
        : null;

  if (target.kind === 'artifact_url' && tryDownloadDirectArtifactUrl) {
    const directResult = await tryDownloadDirectArtifactUrl({
      url: target.url,
      ark: resolvedArk,
    });
    if (directResult !== null) {
      return directResult;
    }
  }

  return withContext(async (context) => {
    const tryResolveDasParentIdentity = async (
      apid: string | null,
      label: string
    ): Promise<DasFrameIdentity> => {
      if (!apid) {
        return { dgs_number: null, image_number: null };
      }
      try {
        const parentsJson = await fetchImageMetaJson(context, {
          url: `${safeDasOrigin}/das/v2/${encodeURIComponent(apid)}/parents`,
          accept: dasAccept,
          resourceLabel: label,
        });
        const parentInfo = parseDasParentsResponse(parentsJson);
        if (parentInfo) {
          return {
            dgs_number: parentInfo.dgs_number,
            image_number: parentInfo.image_number,
          };
        }
      } catch (err: unknown) {
        if (
          err instanceof FamilySearchError &&
          (err.errorCode === 'ANTI_BOT_CHALLENGE' || err.errorCode === 'SESSION_EXPIRED')
        ) {
          throw err;
        }
      }
      return { dgs_number: null, image_number: null };
    };

    const downloadVerifiedRecordImageArk = async (
      ark: string,
      imageId: string
    ): Promise<FamilySearchDownloadBytesResult> => {
      const metaJson = await fetchImageMetaJson(context, {
        url: `${safeImageMetaOrigin}/${ark}`,
        accept: imageMetaAccept,
        resourceLabel: ark,
      });
      const resolution = resolveRecordImageDownload(metaJson, ark);
      if (resolution.status === 'restricted') {
        throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      if (resolution.status === 'unavailable') {
        throw new FamilySearchError('IMAGE_UNAVAILABLE', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      const nav = extractRecordImageNavigation(metaJson);
      const resolvedApid = resolution.apid ?? nav.apid;
      const frameIdentity = await tryResolveDasParentIdentity(resolvedApid, ark);
      return downloadVerifiedImage(context, {
        apidOrId: resolvedApid ?? imageId,
        fallbackId: imageId,
        label: ark,
        distUrl: resolution.distUrl,
        ark,
        frameIdentity,
      });
    };

    const downloadVerifiedDasTarget = async (
      dasId: string,
      label: string,
      fallbackIdentity?: DasFrameIdentity,
      ark: string | null = null
    ): Promise<FamilySearchDownloadBytesResult> => {
      const nodeJson = await fetchImageMetaJson(context, {
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(dasId)}`,
        accept: dasAccept,
        resourceLabel: label,
      });
      const resolution = resolveDasNodeDownload(nodeJson, label);
      if (resolution.status === 'restricted') {
        throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      if (resolution.status === 'unavailable') {
        throw new FamilySearchError('IMAGE_UNAVAILABLE', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      let frameIdentity = extractDasFrameIdentityFromNode(nodeJson, fallbackIdentity);
      if (frameIdentity.dgs_number === null || frameIdentity.image_number === null) {
        const parentIdentity = await tryResolveDasParentIdentity(resolution.apid ?? dasId, label);
        frameIdentity = {
          dgs_number: frameIdentity.dgs_number ?? parentIdentity.dgs_number,
          image_number: frameIdentity.image_number ?? parentIdentity.image_number,
        };
      }
      const resolvedDasArk = ark ?? extractDasNodeArk(nodeJson);
      return downloadVerifiedImage(context, {
        apidOrId: resolution.apid ?? dasId,
        fallbackId: dasId,
        label,
        distUrl: resolution.distUrl,
        ark: resolvedDasArk,
        frameIdentity,
      });
    };

    if (target.kind === 'das_frame_locator') {
      const parsedIdentity = extractDasFrameIdentityFromName(target.frameName);
      return downloadVerifiedDasTarget(target.locator, target.locator, {
        dgs_number: target.dgsNumber,
        image_number: parsedIdentity.image_number,
      });
    }

    if (target.kind === 'das_apid') {
      return downloadVerifiedDasTarget(target.apid, target.apid);
    }

    if (target.kind === 'record_image_ark') {
      if (offset === 0) {
        return downloadVerifiedRecordImageArk(target.ark, target.imageId);
      }
      const metaJson = await fetchImageMetaJson(context, {
        url: `${safeImageMetaOrigin}/${target.ark}`,
        accept: imageMetaAccept,
        resourceLabel: target.ark,
      });
      const resolution = resolveRecordImageDownload(metaJson, target.ark);
      if (resolution.status === 'restricted') {
        throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      if (resolution.status === 'unavailable') {
        throw new FamilySearchError('IMAGE_UNAVAILABLE', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      const nav = extractRecordImageNavigation(metaJson);
      const directAdjacentArk = await resolveAdjacentRecordImageArkByLinks({
        initialArk: target.ark,
        initialNav: nav,
        offset,
        fetchImageMeta: (ark) =>
          fetchImageMetaJson(context, {
            url: `${safeImageMetaOrigin}/${ark}`,
            accept: imageMetaAccept,
            resourceLabel: ark,
          }),
      });
      if (directAdjacentArk) {
        const adjImageId = directAdjacentArk.replace(/^ark:\/61903\//i, '');
        return downloadVerifiedRecordImageArk(directAdjacentArk, adjImageId);
      }

      const sourceApid = resolution.apid ?? nav.apid;
      if (!sourceApid) {
        throw new FamilySearchError(
          'IMAGE_UNAVAILABLE',
          `Cannot resolve adjacent frame (offset ${offset}) for '${target.ark}': image metadata did not expose a DAS APID or prev/next link.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      const parentsJson = await fetchImageMetaJson(context, {
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(sourceApid)}/parents`,
        accept: dasAccept,
        resourceLabel: target.ark,
      });
      const parentInfo = parseDasParentsResponse(parentsJson);
      if (!parentInfo || parentInfo.image_number === null) {
        throw new FamilySearchError(
          'IMAGE_UNAVAILABLE',
          `Cannot resolve adjacent frame (offset ${offset}) for '${target.ark}': image has no DGS film parent metadata.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      const targetImageNumber = parentInfo.image_number + offset;
      if (targetImageNumber < 1) {
        throw new FamilySearchError(
          'NOT_FOUND',
          `Adjacent frame offset ${offset} from image ${parentInfo.image_number} on DGS ${parentInfo.dgs_number} is before frame 1.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      const childrenJson = await fetchImageMetaJson(context, {
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(`dgs:${parentInfo.dgs_number}`)}/children?pos=${targetImageNumber - 1}&count=1`,
        accept: dasAccept,
        resourceLabel: `dgs:${parentInfo.dgs_number}`,
      });
      const targetFrame = parseDasFilmChildrenResponse(childrenJson, parentInfo.dgs_number, env)[0];
      if (!targetFrame) {
        throw new FamilySearchError(
          'NOT_FOUND',
          `Frame ${targetImageNumber} (offset ${offset} from image ${parentInfo.image_number}) does not exist on DGS ${parentInfo.dgs_number}.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      return downloadVerifiedDasTarget(
        targetFrame.apid,
        targetFrame.locator,
        {
          dgs_number: parentInfo.dgs_number,
          image_number: targetFrame.image_number,
        },
        targetFrame.ark
      );
    }

    let artifactUrl: string;
    if (target.kind === 'artifact_url') {
      artifactUrl = target.url;
    } else {
      const metaUrl =
        target.kind === 'memory_id'
          ? `${safeMemoryMetaOrigin}/platform/memories/memories/${encodeURIComponent(target.memoryId)}`
          : `${safeMemoryMetaOrigin}/${target.ark}`;
      const label = target.kind === 'memory_id' ? target.memoryId : target.ark;
      const meta = await fetchMemoryMetaJson(context, {
        url: metaUrl,
        accept: memoryMetaAccept,
        resourceLabel: label,
      });
      const discovered = extractArtifactUrlFromMemoryPayload(meta);
      if (!discovered) {
        throw new FamilySearchError('NOT_FOUND', `No downloadable artifact URL found for memory '${label}'.`);
      }
      artifactUrl = assertAllowedFamilySearchUrl(discovered).toString();
    }

    return downloadArtifactUrl(context, {
      url: artifactUrl,
      ark: resolvedArk,
    });
  });
}

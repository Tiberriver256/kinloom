import type { ArchiveBundle, BookIntermediateRepresentation, KinloomSiteConfig } from '@kinloom/core';
import { type CompileBookIrOptions, createBookIrCompileContext } from './irCompiler/context.js';
import { buildBookIrChapters } from './irCompiler/dossierBuilder.js';
import { buildBookIrVisualsAndBackMatter } from './irCompiler/visualsAndBackMatter.js';
import { assembleBookIrVolumesAndResult } from './irCompiler/volumePartitioner.js';

export type { CompileBookIrOptions };

/**
 * Single canonical Book Intermediate Representation (Book IR) compiler.
 * Feeds Portrait PDF (Typst), Landscape PDF (Typst), and EPUB 3.0 from one
 * unified, privacy-gated data model with 100% archival feature richness and
 * zero arbitrary biography length limits.
 *
 * @remarks
 * Living-person privacy state: enforces {@link runBookPrivacyGate} before emitting dossiers,
 * plates, and back matter, and truncates `digitalArchive.url` to the bare origin on `private`
 * editions (stripping credentials, query strings, fragments, and subpaths).
 */
export async function compileBookIr(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: CompileBookIrOptions | undefined;
}): Promise<BookIntermediateRepresentation> {
  const ctx = await createBookIrCompileContext(params);
  const { chapters, clusterIdByPersonId } = buildBookIrChapters(ctx);
  const backMatter = buildBookIrVisualsAndBackMatter(ctx);
  return assembleBookIrVolumesAndResult(ctx, chapters, clusterIdByPersonId, backMatter);
}

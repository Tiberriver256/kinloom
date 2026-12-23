import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { emitHtmlBackMatterAndFinalize } from './htmlCompiler/backMatter.js';
import { createHtmlBookCompileContext } from './htmlCompiler/context.js';
import { emitHtmlFrontMatter } from './htmlCompiler/frontMatter.js';
import { emitHtmlLineageChapters } from './htmlCompiler/lineageChapters.js';
import type { BookCompileOptions, CompiledBookDocument } from './types.js';

export { renderBookCoverHtml } from './bookStyles.js';

export interface CompileArchivalBookParams {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: BookCompileOptions;
}

/**
 * Compiles a Kinloom ArchiveBundle into a museum-quality hardcover book document
 * (CMOS 17th Ed. anatomy, Bringhurst typography, Müller-Brockmann modular grids,
 * NGSQ/Evidence Explained dossiers & citations, Birdsall exhibition photo plates,
 * Tufte cartography & lineage plates, and Lulu/IngramSpark prepress compliance).
 *
 * Living-person privacy state: delegates archive preparation to {@link prepareBookArchive},
 * which enforces {@link runBookPrivacyGate} before emitting front matter, dossiers, plates,
 * and back matter.
 */
export function compileArchivalBook(params: CompileArchivalBookParams): CompiledBookDocument {
  const ctx = createHtmlBookCompileContext(params);
  const frontMatter = emitHtmlFrontMatter(ctx);
  emitHtmlLineageChapters(ctx);
  return emitHtmlBackMatterAndFinalize(ctx, frontMatter);
}

import { type ResolvedBrandSpec, renderOgCardSvg } from '@kinloom/core';
import type { ResolvedOgCardSvg } from './ogPathAndCache.js';

export type BrandedOgCardOptions = Omit<
  Parameters<typeof renderOgCardSvg>[0],
  'footerCredit' | 'surface' | 'accent'
>;

export type BrandedOgCardWithVignetteOptions = Omit<
  BrandedOgCardOptions,
  'vignetteDataUri' | 'vignetteAlign'
> & {
  readonly vignetteDataUri?: string | null | undefined;
  readonly vignetteAlign?: 'top' | 'center' | undefined;
};

export function renderBrandedOgCardSvg(spec: ResolvedBrandSpec, options: BrandedOgCardOptions): string {
  return renderOgCardSvg({
    ...options,
    metadataLine: options.metadataLine ?? spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

export function renderBrandedOgCardWithVignette(
  spec: ResolvedBrandSpec,
  options: BrandedOgCardWithVignetteOptions
): ResolvedOgCardSvg {
  const { vignetteDataUri, vignetteAlign = 'center', ...rest } = options;
  const baseCardOptions: BrandedOgCardOptions = {
    ...rest,
    vignetteAlign,
  };
  return {
    svg: renderBrandedOgCardSvg(spec, {
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderBrandedOgCardSvg(spec, baseCardOptions) : null,
  };
}

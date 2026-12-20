import defaultMdxComponents from 'fumadocs-ui/mdx';
import type { MDXComponents } from 'mdx/types';
import type React from 'react';
import { withBasePath } from '../lib/basePath.js';
import { GuideCallout } from './GuideCallout.js';
import { OptionalFeature } from './OptionalFeature.js';

function resolveGuideAssetSrc(src: string | undefined): string | undefined {
  if (!src) {
    return src;
  }
  if (src.startsWith('/images/') || src.startsWith('/kinloom-') || src.startsWith('/demo')) {
    return withBasePath(src);
  }
  return src;
}

const GuideFigureImage: React.FC<React.ImgHTMLAttributes<HTMLImageElement>> = ({
  src,
  alt = '',
  className,
  ...rest
}) => (
  <span className="kl-guide-figure">
    <img
      {...rest}
      src={resolveGuideAssetSrc(src)}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className ? `kl-guide-screenshot ${className}` : 'kl-guide-screenshot'}
    />
  </span>
);

const GuideAnchor: React.FC<React.AnchorHTMLAttributes<HTMLAnchorElement>> = ({
  href,
  children,
  ...rest
}) => {
  if (href && (href.startsWith('/demo') || href.startsWith('/kinloom-'))) {
    return (
      <a {...rest} href={withBasePath(href)}>
        {children}
      </a>
    );
  }
  const BaseLink = defaultMdxComponents.a;
  if (BaseLink) {
    return (
      <BaseLink {...rest} href={href}>
        {children}
      </BaseLink>
    );
  }
  return (
    <a {...rest} href={href}>
      {children}
    </a>
  );
};

export function getGuideMdxComponents(): MDXComponents {
  return {
    ...defaultMdxComponents,
    // Page H1 is rendered once by <DocsTitle> from frontmatter.title so MDX files remain standalone Markdown.
    h1: () => null,
    a: GuideAnchor,
    img: GuideFigureImage,
    Callout: GuideCallout,
    OptionalFeature,
  };
}

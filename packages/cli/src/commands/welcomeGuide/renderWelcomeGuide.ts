import { DEFAULT_ANNOTATION_ACCENT } from './annotateScreenshot.js';
import type { CapturedScreenArtifact, CapturedStepArtifact } from './types.js';

export interface RenderWelcomeGuideInput {
  readonly archiveTitle: string;
  readonly familyName?: string | undefined;
  readonly siteUrl?: string | null | undefined;
  readonly steward?: string | null | undefined;
  readonly accentColor?: string | undefined;
  readonly steps: readonly CapturedStepArtifact[];
}

export interface OfflinePrivacyValidationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly livingLeaks: readonly string[];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeDisplayUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

function renderScreenFigure(screen: CapturedScreenArtifact, showCaption: boolean): string {
  const legendItems = screen.callouts
    .map(
      (callout) => `
          <li class="wg-legend-item">
            <span class="wg-badge" aria-hidden="true">${callout.number}</span>
            <div class="wg-legend-copy">
              <strong class="wg-legend-label">${escapeHtml(callout.label)}</strong>
              <span class="wg-legend-detail">${escapeHtml(callout.detail)}</span>
            </div>
          </li>`
    )
    .join('');

  const captionHtml = showCaption ? `<div class="wg-screen-caption">${escapeHtml(screen.caption)}</div>` : '';

  return `
      <figure class="wg-figure">
        ${captionHtml}
        <div class="wg-frame">
          <img
            src="${screen.imageDataUri}"
            alt="${escapeHtml(screen.caption)}"
            width="${screen.imageWidth}"
            height="${screen.imageHeight}"
          />
        </div>
        <ol class="wg-legend">${legendItems}
        </ol>
      </figure>`;
}

function renderStepCard(step: CapturedStepArtifact): string {
  const showCaptions = step.screens.length > 1;
  const screensHtml = step.screens.map((screen) => renderScreenFigure(screen, showCaptions)).join('\n');
  const multiClass = step.screens.length > 1 ? ' wg-step-multi' : '';

  return `
    <section class="wg-step${multiClass}" id="step-${step.stepNumber}" aria-labelledby="step-title-${step.stepNumber}">
      <header class="wg-step-header">
        <span class="wg-step-pill">Step ${step.stepNumber}</span>
        <div class="wg-step-heading-block">
          <h2 class="wg-step-title" id="step-title-${step.stepNumber}">${escapeHtml(step.title)}</h2>
          <p class="wg-step-summary">${escapeHtml(step.summary)}</p>
        </div>
      </header>
      <div class="wg-screens">${screensHtml}
      </div>
    </section>`;
}

/**
 * Renders a 100% self-contained, offline-ready single-file HTML Family Welcome Guide
 * designed for crisp screen reading and clean multi-page US Letter PDF printing.
 */
export function renderWelcomeGuideHtml(input: RenderWelcomeGuideInput): string {
  const safeTitle = input.archiveTitle.trim() || 'Family Archive';
  const safeDisplayUrl = sanitizeDisplayUrl(input.siteUrl);
  const safeSteward = input.steward?.trim() || null;
  const safeAccent =
    input.accentColor && /^#[0-9a-fA-F]{6}$/.test(input.accentColor)
      ? input.accentColor
      : DEFAULT_ANNOTATION_ACCENT;

  const stepsHtml = input.steps.map(renderStepCard).join('\n');
  const urlRowHtml = safeDisplayUrl
    ? `<p class="wg-site-pill">Archive address: <code>${escapeHtml(safeDisplayUrl)}</code></p>`
    : '';
  const stewardNoteHtml = safeSteward
    ? `Ask <strong>${escapeHtml(safeSteward)}</strong> if you need a fresh invitation link or help opening your email.`
    : 'Ask the family member who sent your invitation if you need a fresh link or help opening your email.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(safeTitle)} — Family Welcome Guide</title>
  <style>
    @page {
      size: letter;
      margin: 0.36in 0.44in;
    }

    :root {
      --wg-bg: #FAF8F4;
      --wg-card: #FFFFFF;
      --wg-ink: #1C1B18;
      --wg-muted: #52504A;
      --wg-border: #E4DDD0;
      --wg-frame-border: #D6CEC0;
      --wg-accent: ${safeAccent};
      --wg-accent-soft: #FBECE9;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      background: var(--wg-bg);
      color: var(--wg-ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "DejaVu Sans", Helvetica, Arial, sans-serif;
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    .wg-page {
      max-width: 820px;
      margin: 0 auto;
      padding: 28px 22px 40px;
    }

    .wg-hero {
      padding: 0 0 18px;
      margin-bottom: 18px;
      border-bottom: 1px solid var(--wg-border);
    }

    .wg-kicker {
      display: inline-block;
      margin: 0 0 8px;
      padding: 3px 10px;
      border-radius: 999px;
      background: var(--wg-accent-soft);
      color: var(--wg-accent);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }

    .wg-title {
      margin: 0 0 6px;
      font-family: Georgia, "Times New Roman", "DejaVu Serif", serif;
      font-size: 26px;
      line-height: 1.2;
      font-weight: 700;
      color: var(--wg-ink);
    }

    .wg-lead {
      margin: 0;
      color: var(--wg-muted);
      font-size: 14.5px;
      max-width: 64ch;
    }

    .wg-site-pill {
      margin: 10px 0 0;
      font-size: 12.5px;
      color: var(--wg-muted);
    }

    .wg-site-pill code {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      background: #F1ECE2;
      color: var(--wg-ink);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace;
      font-size: 12px;
    }

    .wg-step {
      background: var(--wg-card);
      border: 1px solid var(--wg-border);
      border-radius: 14px;
      padding: 16px 18px 18px;
      margin-bottom: 16px;
      box-shadow: 0 2px 8px rgba(28, 27, 24, 0.04);
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .wg-step-multi {
      break-inside: auto;
      page-break-inside: auto;
    }

    .wg-step-header {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      margin-bottom: 12px;
      break-after: avoid;
      page-break-after: avoid;
    }

    .wg-step-pill {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 4px 11px;
      border-radius: 999px;
      background: var(--wg-ink);
      color: #FFFFFF;
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.03em;
      margin-top: 2px;
    }

    .wg-step-heading-block {
      min-width: 0;
      flex: 1;
    }

    .wg-step-title {
      margin: 0 0 3px;
      font-size: 17px;
      line-height: 1.25;
      font-weight: 700;
      color: var(--wg-ink);
    }

    .wg-step-summary {
      margin: 0;
      color: var(--wg-muted);
      font-size: 13.5px;
      line-height: 1.45;
    }

    .wg-screens {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .wg-figure {
      margin: 0;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .wg-screen-caption {
      font-size: 12px;
      font-weight: 700;
      color: var(--wg-muted);
      letter-spacing: 0.02em;
      margin: 0 0 6px;
    }

    .wg-frame {
      width: fit-content;
      max-width: 100%;
      margin: 0 auto;
      border: 1px solid var(--wg-frame-border);
      border-radius: 10px;
      overflow: hidden;
      background: #F5F1E9;
      box-shadow: 0 1px 4px rgba(28, 27, 24, 0.06);
    }

    .wg-frame img {
      display: block;
      max-width: 100%;
      height: auto;
    }

    .wg-legend {
      list-style: none;
      margin: 10px 0 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 8px 14px;
    }

    .wg-legend-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 7px 10px;
      border-radius: 9px;
      background: #FAF8F4;
      border: 1px solid #ECE6DA;
    }

    .wg-badge {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 999px;
      background: var(--wg-accent);
      color: #FFFFFF;
      font-size: 12px;
      font-weight: 700;
      margin-top: 1px;
    }

    .wg-legend-copy {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    .wg-legend-label {
      font-size: 12.5px;
      line-height: 1.3;
      color: var(--wg-ink);
    }

    .wg-legend-detail {
      font-size: 12px;
      line-height: 1.35;
      color: var(--wg-muted);
    }

    .wg-footer {
      margin-top: 16px;
      padding: 14px 18px;
      border-radius: 12px;
      background: #F4EFE6;
      border: 1px solid var(--wg-border);
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .wg-footer-title {
      margin: 0 0 4px;
      font-size: 14px;
      font-weight: 700;
      color: var(--wg-ink);
    }

    .wg-footer p {
      margin: 0;
      font-size: 12.5px;
      color: var(--wg-muted);
    }

    .wg-footer p + p {
      margin-top: 4px;
    }

    @media print {
      html, body {
        background: #FFFFFF;
        font-size: 12px;
      }

      .wg-page {
        max-width: none;
        padding: 0;
      }

      .wg-hero {
        padding-bottom: 8px;
        margin-bottom: 10px;
      }

      .wg-kicker {
        margin-bottom: 4px;
        font-size: 10px;
      }

      .wg-title {
        font-size: 19px;
        margin-bottom: 3px;
      }

      .wg-lead {
        font-size: 12px;
      }

      .wg-site-pill {
        margin-top: 5px;
        font-size: 11px;
      }

      .wg-step {
        box-shadow: none;
        padding: 10px 12px;
        margin-bottom: 10px;
        border-radius: 10px;
      }

      .wg-step-header {
        margin-bottom: 8px;
      }

      .wg-step-title {
        font-size: 14px;
      }

      .wg-step-summary {
        font-size: 11.5px;
        line-height: 1.38;
      }

      .wg-screens {
        gap: 10px;
      }

      .wg-frame {
        box-shadow: none;
      }

      .wg-frame img {
        width: auto;
        max-width: 100%;
        max-height: 2.65in;
        height: auto;
      }

      .wg-step-multi {
        break-before: page;
        page-break-before: always;
      }

      .wg-legend {
        margin-top: 6px;
        gap: 5px 8px;
      }

      .wg-legend-item {
        padding: 4px 7px;
      }

      .wg-legend-label {
        font-size: 11.5px;
      }

      .wg-legend-detail {
        font-size: 11px;
      }

      .wg-footer {
        margin-top: 8px;
        padding: 8px 12px;
      }
    }
  </style>
</head>
<body>
  <main class="wg-page">
    <header class="wg-hero">
      <p class="wg-kicker">Family Welcome Guide</p>
      <h1 class="wg-title">${escapeHtml(safeTitle)}</h1>
      <p class="wg-lead">Five short steps to open your family archive, sign in without a password, and explore family stories, trees, and books.</p>
      ${urlRowHtml}
    </header>
${stepsHtml}
    <footer class="wg-footer" aria-labelledby="wg-help-heading">
      <h2 class="wg-footer-title" id="wg-help-heading">Need help?</h2>
      <p>${stewardNoteHtml}</p>
      <p>You can save, forward, or print this guide. Every screenshot is built in, so it opens offline with no internet connection needed.</p>
    </footer>
  </main>
</body>
</html>
`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verifies the rendered HTML is 100% offline-self-contained (zero scripts, zero external asset URLs,
 * only data-URI images) and contains zero living-person full names.
 */
export function validateOfflineAndPrivacySafety(
  html: string,
  livingNames: readonly string[]
): OfflinePrivacyValidationResult {
  const violations: string[] = [];
  const livingLeaks: string[] = [];

  if (/<script\b/i.test(html)) {
    violations.push('Rendered welcome guide must not contain any <script> tags.');
  }

  if (/\b(?:src|poster)\s*=\s*["']\s*(?:https?:|\/\/)/i.test(html)) {
    violations.push('Rendered welcome guide contains an external src/poster URL.');
  }

  if (/url\(\s*["']?\s*(?:https?:|\/\/)/i.test(html) || /@import\b/i.test(html)) {
    violations.push('Rendered welcome guide CSS references an external URL or @import.');
  }

  const imgSrcMatches = [...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)];
  if (imgSrcMatches.length === 0) {
    violations.push('Rendered welcome guide contains zero embedded <img> screenshots.');
  }
  for (const match of imgSrcMatches) {
    const src = match[1] ?? '';
    if (!/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(src)) {
      violations.push(`Image src must be a base64 data URI; found "${src.slice(0, 48)}".`);
    }
  }

  // Strip base64 data URIs before scanning visible document text for living-person names.
  const textWithoutDataUris = html.replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/gi, '');
  const seenLeaks = new Set<string>();
  for (const rawName of livingNames) {
    const trimmed = rawName.trim();
    if (trimmed.length < 3) {
      continue;
    }
    const re = new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, 'i');
    if (re.test(textWithoutDataUris) && !seenLeaks.has(trimmed)) {
      seenLeaks.add(trimmed);
      livingLeaks.push(trimmed);
    }
  }

  return {
    ok: violations.length === 0 && livingLeaks.length === 0,
    violations,
    livingLeaks,
  };
}

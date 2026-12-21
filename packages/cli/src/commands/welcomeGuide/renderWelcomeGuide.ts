import { QR_MAX_UTF8_BYTES, renderQrCodeSvg } from '@kinloom/core';
import { CliValidationError } from '../../errors.js';
import { DEFAULT_ANNOTATION_ACCENT } from './annotateScreenshot.js';
import type { CapturedScreenArtifact, CapturedStepArtifact } from './types.js';

const UTF8_URL_ENCODER = new TextEncoder();

export interface RenderWelcomeGuideInput {
  readonly archiveTitle: string;
  readonly familyName?: string | undefined;
  readonly siteUrl?: string | null | undefined;
  readonly inviteUrl?: string | null | undefined;
  readonly includeQr?: boolean | undefined;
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

export function sanitizeDisplayUrl(rawUrl: string | null | undefined): string | null {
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
    if (parsed.username || parsed.password) {
      return null;
    }
    const rawNormalized = parsed.toString();
    const normalized = rawNormalized.endsWith('/') ? rawNormalized.slice(0, -1) : rawNormalized;
    if (UTF8_URL_ENCODER.encode(normalized).byteLength > QR_MAX_UTF8_BYTES) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

export function validateWelcomeGuideUrl(rawUrl: string | null | undefined, flagName: string): string | null {
  if (rawUrl === undefined || rawUrl === null) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new CliValidationError(`Option \`${flagName}\` must be a valid http:// or https:// URL.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CliValidationError(`Option \`${flagName}\` must be a valid http:// or https:// URL.`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CliValidationError(
      `Option \`${flagName}\` must use the http:// or https:// scheme (received "${parsed.protocol}").`
    );
  }
  if (parsed.username || parsed.password) {
    throw new CliValidationError(`Option \`${flagName}\` must not include embedded credentials.`);
  }
  const rawNormalized = parsed.toString();
  const normalized = rawNormalized.endsWith('/') ? rawNormalized.slice(0, -1) : rawNormalized;
  const byteLength = UTF8_URL_ENCODER.encode(normalized).byteLength;
  if (byteLength > QR_MAX_UTF8_BYTES) {
    throw new CliValidationError(
      `Option \`${flagName}\` exceeds the maximum supported QR URL length (${byteLength} UTF-8 bytes; max ${QR_MAX_UTF8_BYTES} bytes).`
    );
  }
  return normalized;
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
  const isPair = step.screens.length > 1;
  const screensHtml = step.screens.map((screen) => renderScreenFigure(screen, isPair)).join('\n');
  const stepClasses = ['wg-step', isPair ? 'wg-step-pair' : '', step.pageBreakBefore ? 'wg-page-break' : '']
    .filter(Boolean)
    .join(' ');
  const screensClass = isPair ? 'wg-screens wg-screens-pair' : 'wg-screens';

  return `
    <section class="${stepClasses}" id="${escapeHtml(step.id)}" aria-labelledby="step-title-${step.stepNumber}">
      <header class="wg-step-header">
        <span class="wg-step-pill">${escapeHtml(step.badgeLabel)}</span>
        <div class="wg-step-heading-block">
          <h2 class="wg-step-title" id="step-title-${step.stepNumber}">${escapeHtml(step.title)}</h2>
          <p class="wg-step-summary">${escapeHtml(step.summary)}</p>
        </div>
      </header>
      <div class="${screensClass}">${screensHtml}
      </div>
    </section>`;
}

/**
 * Renders a 100% self-contained, offline-ready single-file HTML Account Sign-Up Guide
 * formatted for crisp screen reading and a balanced 2-page US Letter PDF printout.
 */
export function renderWelcomeGuideHtml(input: RenderWelcomeGuideInput): string {
  const safeTitle = input.archiveTitle.trim() || 'Family Archive';
  const safeDisplayUrl = sanitizeDisplayUrl(input.siteUrl);
  const safeInviteUrl = sanitizeDisplayUrl(input.inviteUrl);
  const includeQr = input.includeQr !== false;
  const qrTargetUrl = includeQr ? (safeInviteUrl ?? safeDisplayUrl) : null;
  const safeSteward = input.steward?.trim() || null;
  const safeAccent =
    input.accentColor && /^#[0-9a-fA-F]{6}$/.test(input.accentColor)
      ? input.accentColor
      : DEFAULT_ANNOTATION_ACCENT;

  const stepsHtml = input.steps.map(renderStepCard).join('\n');
  const urlRowHtml = safeDisplayUrl
    ? `<p class="wg-site-pill"><a class="wg-site-link" href="${escapeHtml(safeDisplayUrl)}" target="_blank" rel="noopener noreferrer"><code>${escapeHtml(safeDisplayUrl)}</code></a></p>`
    : '';
  const inviteRowHtml = safeInviteUrl
    ? `<p class="wg-invite-row"><span class="wg-invite-label">Private invitation link:</span> <a class="wg-invite-link" href="${escapeHtml(safeInviteUrl)}" target="_blank" rel="noopener noreferrer"><code>${escapeHtml(safeInviteUrl)}</code></a></p>`
    : '';
  const qrLabel = safeInviteUrl ? 'Scan invitation link' : 'Scan to open archive';
  const qrCardHtml = qrTargetUrl
    ? `<aside class="wg-qr-card" aria-label="${qrLabel}"><div class="wg-qr-svg" aria-hidden="true">${renderQrCodeSvg(
        qrTargetUrl,
        {
          darkColor: '#1C1B18',
          lightColor: '#FFFFFF',
        }
      )}</div><p class="wg-qr-caption">${qrLabel}</p></aside>`
    : '';
  const stewardNoteHtml = safeSteward
    ? `Ask <strong>${escapeHtml(safeSteward)}</strong> if you need a fresh invitation link, or check your spam or junk folder if the sign-in email does not arrive within a minute. You can save or print this 2-page guide to view offline.`
    : 'Ask the family member who sent your invitation if you need a fresh invitation link, or check your spam or junk folder if the sign-in email does not arrive within a minute. You can save or print this 2-page guide to view offline.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(safeTitle)} — Account Sign-Up Guide</title>
  <style>
    @page {
      size: letter;
      margin: 0.34in 0.42in;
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
      line-height: 1.48;
      -webkit-font-smoothing: antialiased;
    }

    .wg-page {
      max-width: 820px;
      margin: 0 auto;
      padding: 26px 22px 36px;
    }

    .wg-hero {
      padding: 0 0 14px;
      margin-bottom: 16px;
      border-bottom: 1px solid var(--wg-border);
    }

    .wg-hero-with-qr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }

    .wg-hero-main {
      min-width: 0;
      flex: 1;
    }

    .wg-hero-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      margin-bottom: 6px;
    }

    .wg-kicker {
      display: inline-block;
      margin: 0;
      padding: 3px 10px;
      border-radius: 999px;
      background: var(--wg-accent-soft);
      color: var(--wg-accent);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }

    .wg-site-pill {
      margin: 0;
      font-size: 12px;
      color: var(--wg-muted);
    }

    .wg-site-link {
      color: inherit;
      text-decoration: none;
    }

    .wg-site-link:hover code,
    .wg-site-link:focus-visible code {
      border-color: var(--wg-accent);
      color: var(--wg-accent);
      text-decoration: underline;
    }

    .wg-site-pill code {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      background: #F1ECE2;
      border: 1px solid var(--wg-border);
      color: var(--wg-ink);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace;
      font-size: 11.5px;
      overflow-wrap: anywhere;
    }

    .wg-invite-row {
      margin: 7px 0 0;
      font-size: 12.5px;
      line-height: 1.38;
      color: var(--wg-ink);
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 3px 6px;
    }

    .wg-invite-label {
      font-weight: 700;
      color: var(--wg-accent);
      white-space: nowrap;
    }

    .wg-invite-link {
      color: var(--wg-ink);
      text-decoration: underline;
      text-underline-offset: 2px;
      min-width: 0;
    }

    .wg-invite-link:hover,
    .wg-invite-link:focus-visible {
      color: var(--wg-accent);
    }

    .wg-invite-link code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace;
      font-size: 11.5px;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    .wg-qr-card {
      flex: 0 0 auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      padding: 6px;
      border-radius: 10px;
      background: var(--wg-card);
      border: 1px solid var(--wg-border);
    }

    .wg-qr-svg {
      width: 78px;
      height: 78px;
      display: block;
    }

    .wg-qr-svg svg {
      display: block;
      width: 100%;
      height: 100%;
    }

    .wg-qr-caption {
      margin: 0;
      font-size: 9.5px;
      font-weight: 600;
      line-height: 1.2;
      color: var(--wg-muted);
      text-align: center;
      max-width: 86px;
    }

    @media (max-width: 640px) {
      .wg-hero-with-qr {
        flex-direction: column;
        align-items: flex-start;
      }
    }

    .wg-title {
      margin: 0 0 4px;
      font-family: Georgia, "Times New Roman", "DejaVu Serif", serif;
      font-size: 25px;
      line-height: 1.2;
      font-weight: 700;
      color: var(--wg-ink);
    }

    .wg-lead {
      margin: 0;
      color: var(--wg-muted);
      font-size: 14px;
      max-width: none;
    }

    .wg-step {
      background: var(--wg-card);
      border: 1px solid var(--wg-border);
      border-radius: 14px;
      padding: 15px 17px 16px;
      margin-bottom: 14px;
      box-shadow: 0 2px 8px rgba(28, 27, 24, 0.04);
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .wg-step-header {
      display: flex;
      align-items: flex-start;
      gap: 11px;
      margin-bottom: 11px;
      break-after: avoid;
      page-break-after: avoid;
    }

    .wg-step-pill {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--wg-ink);
      color: #FFFFFF;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.03em;
      margin-top: 2px;
      white-space: nowrap;
    }

    .wg-step-heading-block {
      min-width: 0;
      flex: 1;
    }

    .wg-step-title {
      margin: 0 0 2px;
      font-size: 16.5px;
      line-height: 1.25;
      font-weight: 700;
      color: var(--wg-ink);
    }

    .wg-step-summary {
      margin: 0;
      color: var(--wg-muted);
      font-size: 13px;
      line-height: 1.44;
    }

    .wg-screens {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .wg-screens-pair {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      align-items: start;
    }

    @media (max-width: 640px) {
      .wg-screens-pair {
        grid-template-columns: 1fr;
      }
    }

    .wg-figure {
      margin: 0;
      min-width: 0;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .wg-screen-caption {
      font-size: 11.5px;
      font-weight: 700;
      color: var(--wg-muted);
      letter-spacing: 0.02em;
      margin: 0 0 5px;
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
      margin: 9px 0 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 7px 12px;
    }

    .wg-screens-pair .wg-legend {
      grid-template-columns: 1fr;
    }

    .wg-legend-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 6px 9px;
      border-radius: 9px;
      background: #FAF8F4;
      border: 1px solid #ECE6DA;
    }

    .wg-badge {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 21px;
      height: 21px;
      border-radius: 999px;
      background: var(--wg-accent);
      color: #FFFFFF;
      font-size: 11.5px;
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
      font-size: 12px;
      line-height: 1.3;
      color: var(--wg-ink);
    }

    .wg-legend-detail {
      font-size: 11.5px;
      line-height: 1.35;
      color: var(--wg-muted);
    }

    .wg-footer {
      margin-top: 12px;
      padding: 12px 16px;
      border-radius: 12px;
      background: #F4EFE6;
      border: 1px solid var(--wg-border);
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .wg-footer-title {
      margin: 0 0 3px;
      font-size: 13px;
      font-weight: 700;
      color: var(--wg-ink);
    }

    .wg-footer p {
      margin: 0;
      font-size: 12px;
      line-height: 1.44;
      color: var(--wg-muted);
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
        padding-bottom: 9px;
        margin-bottom: 11px;
      }

      .wg-hero-with-qr {
        flex-direction: row;
        align-items: center;
        gap: 12px;
      }

      .wg-hero-top {
        margin-bottom: 4px;
      }

      .wg-kicker {
        font-size: 9.5px;
        padding: 2px 9px;
      }

      .wg-site-pill code {
        font-size: 10.5px;
        padding: 2px 8px;
      }

      .wg-invite-row {
        margin-top: 4px;
        font-size: 10.5px;
        line-height: 1.3;
      }

      .wg-invite-link code {
        font-size: 10px;
      }

      .wg-qr-card {
        padding: 4px;
        border-radius: 8px;
        gap: 3px;
      }

      .wg-qr-svg {
        width: 0.68in;
        height: 0.68in;
      }

      .wg-qr-caption {
        font-size: 8px;
        max-width: 0.78in;
      }

      .wg-title {
        font-size: 20px;
        margin-bottom: 3px;
      }

      .wg-lead {
        font-size: 12px;
      }

      .wg-step {
        box-shadow: none;
        padding: 11px 13px 12px;
        margin-bottom: 11px;
        border-radius: 11px;
      }

      .wg-page-break {
        break-before: page;
        page-break-before: always;
      }

      .wg-step-header {
        margin-bottom: 8px;
        gap: 9px;
      }

      .wg-step-pill {
        font-size: 10px;
        padding: 3px 9px;
      }

      .wg-step-title {
        font-size: 14px;
      }

      .wg-step-summary {
        font-size: 11.5px;
        line-height: 1.38;
      }

      .wg-screens-pair {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }

      .wg-screen-caption {
        font-size: 10.5px;
        margin-bottom: 4px;
      }

      .wg-frame {
        box-shadow: none;
      }

      .wg-frame img {
        width: auto;
        max-width: 100%;
        max-height: 2.72in;
        height: auto;
      }

      .wg-screens-pair .wg-frame img {
        width: 100%;
        max-height: 2.75in;
        object-fit: contain;
      }

      .wg-legend {
        margin-top: 7px;
        gap: 6px 9px;
      }

      .wg-legend-item {
        padding: 5px 8px;
      }

      .wg-badge {
        width: 19px;
        height: 19px;
        font-size: 10.5px;
      }

      .wg-legend-label {
        font-size: 11px;
      }

      .wg-legend-detail {
        font-size: 10.5px;
      }

      .wg-footer {
        margin-top: 10px;
        padding: 9px 13px;
      }

      .wg-footer-title {
        font-size: 11.5px;
      }

      .wg-footer p {
        font-size: 11px;
        line-height: 1.4;
      }
    }
  </style>
</head>
<body>
  <main class="wg-page">
    <header class="wg-hero${qrCardHtml ? ' wg-hero-with-qr' : ''}">
      <div class="wg-hero-main">
        <div class="wg-hero-top">
          <p class="wg-kicker">Account Sign-Up Guide</p>
          ${urlRowHtml}
        </div>
        <h1 class="wg-title">${escapeHtml(safeTitle)}</h1>
        <p class="wg-lead">Create your lasting family account in under a minute — no password to invent or remember.</p>
        ${inviteRowHtml}
      </div>
      ${qrCardHtml}
    </header>
${stepsHtml}
    <footer class="wg-footer" aria-labelledby="wg-help-heading">
      <h2 class="wg-footer-title" id="wg-help-heading">Need help?</h2>
      <p>${stewardNoteHtml}</p>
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

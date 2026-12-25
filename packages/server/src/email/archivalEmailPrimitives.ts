/**
 * Shared archival email HTML/CSS primitives and bare email address validation
 * used across `@kinloom/server` and `@kinloom/worker`.
 */

const BARE_ADDR_SPEC_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicit control character rejection for header/email safety.
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const DATA_ATTR_NAME_RE = /^data-[a-z0-9-]+$/i;

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function isValidBareEmailAddress(raw: string): boolean {
  if (!raw || raw.length > 254 || CONTROL_CHAR_RE.test(raw)) {
    return false;
  }
  if (raw.includes('<') || raw.includes('>') || raw.includes('"') || /\s/.test(raw)) {
    return false;
  }
  return BARE_ADDR_SPEC_RE.test(raw);
}

/**
 * Shared Light/Dark and Outlook (`[data-ogsb]`/`[data-ogsc]`) archival email stylesheet.
 */
export const ARCHIVAL_EMAIL_STYLES = [
  ':root{color-scheme:light dark;supported-color-schemes:light dark;}',
  'body,table,td,p,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}',
  'img{-ms-interpolation-mode:bicubic;}',
  'a[x-apple-data-detectors]{color:inherit !important;text-decoration:none !important;font-size:inherit !important;font-family:inherit !important;font-weight:inherit !important;line-height:inherit !important;}',
  '.kl-link{color:#1D4E89;text-decoration:underline;}',
  '@media (prefers-color-scheme: dark){',
  '.kl-canvas{background-color:#171614 !important;color:#E4DDD0 !important;}',
  '.kl-card{background-color:#1F1D1A !important;color:#E4DDD0 !important;border-color:#3A3630 !important;}',
  '.kl-heading,.kl-ink{color:#E4DDD0 !important;}',
  '.kl-muted{color:#D7CEC0 !important;}',
  '.kl-divider{border-color:#3A3630 !important;}',
  '.kl-note{background-color:#2A2723 !important;color:#E4DDD0 !important;border-color:#3A3630 !important;}',
  '.kl-thumb-frame{background-color:#2A2723 !important;border-color:#3A3630 !important;}',
  '.kl-link{color:#F6D191 !important;}',
  '.kl-cta,.kl-cta-cell{background-color:#F6D191 !important;color:#171614 !important;border-color:#F6D191 !important;}',
  '}',
  '[data-ogsb] .kl-canvas{background-color:#171614 !important;}',
  '[data-ogsb] .kl-card{background-color:#1F1D1A !important;border-color:#3A3630 !important;}',
  '[data-ogsb] .kl-note{background-color:#2A2723 !important;border-color:#3A3630 !important;}',
  '[data-ogsb] .kl-thumb-frame{background-color:#2A2723 !important;border-color:#3A3630 !important;}',
  '[data-ogsb] .kl-cta,[data-ogsb] .kl-cta-cell{background-color:#F6D191 !important;}',
  '[data-ogsc] .kl-canvas,[data-ogsc] .kl-card,[data-ogsc] .kl-heading,[data-ogsc] .kl-ink,[data-ogsc] .kl-note{color:#E4DDD0 !important;}',
  '[data-ogsc] .kl-muted{color:#D7CEC0 !important;}',
  '[data-ogsc] .kl-link{color:#F6D191 !important;}',
  '[data-ogsc] .kl-cta{color:#171614 !important;}',
].join('');

function renderDataAttributes(attrs?: Readonly<Record<string, string>>): string {
  if (!attrs) {
    return '';
  }
  let out = '';
  for (const [key, value] of Object.entries(attrs)) {
    if (DATA_ATTR_NAME_RE.test(key)) {
      out += ` ${key}="${escapeHtml(value)}"`;
    }
  }
  return out;
}

export interface ArchivalNoticeBoxOptions {
  /** Plain-text notice copy (HTML-escaped automatically). */
  readonly message: string;
  /** CSS margin shorthand for the outer table (defaults to `'4px 0 18px 0'`). */
  readonly margin?: string | undefined;
  /** Font size in px (defaults to `16`). */
  readonly fontSizePx?: number | undefined;
  /** CSS line-height (defaults to `'1.65'`). */
  readonly lineHeight?: string | undefined;
  /** Optional `data-*` attributes applied to the `.kl-note` cell. */
  readonly dataAttributes?: Readonly<Record<string, string>> | undefined;
}

/**
 * Renders the warm parchment archival notice box (e.g. private-archive sign-in notice or link expiry note).
 */
export function renderArchivalNoticeBoxHtml(options: ArchivalNoticeBoxOptions): string {
  const margin = options.margin ?? '4px 0 18px 0';
  const fontSizePx = options.fontSizePx ?? 16;
  const lineHeight = options.lineHeight ?? '1.65';
  const dataAttrs = renderDataAttributes(options.dataAttributes);

  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:${margin};">`,
    '<tr>',
    `<td class="kl-note"${dataAttrs} style="padding:14px 16px;background-color:#F5EFE2;border:1px solid #EAE1CE;border-radius:6px;font-size:${fontSizePx}px;line-height:${lineHeight};mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(options.message)}</td>`,
    '</tr>',
    '</table>',
  ].join('');
}

export interface ArchivalCtaButtonOptions {
  /** Destination URL (HTML-escaped automatically). */
  readonly url: string;
  /** Button label text (HTML-escaped automatically). */
  readonly label: string;
  /** Outlook VML button width in px (defaults to `280`). */
  readonly vmlWidthPx?: number | undefined;
  /** Button label font size in px (defaults to `17`). */
  readonly fontSizePx?: number | undefined;
  /** Outer top margin in px (defaults to `8`). */
  readonly marginTopPx?: number | undefined;
}

/**
 * Renders the bulletproof 48px primary CTA button with Outlook MSO VML roundrect fallback.
 */
export function renderArchivalCtaButtonHtml(options: ArchivalCtaButtonOptions): string {
  const escapedUrl = escapeHtml(options.url);
  const escapedLabel = escapeHtml(options.label);
  const vmlWidthPx = options.vmlWidthPx ?? 280;
  const fontSizePx = options.fontSizePx ?? 17;
  const marginTopPx = options.marginTopPx ?? 8;

  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:${marginTopPx}px 0 24px 0;">`,
    '<tr>',
    '<td align="center" style="padding:0;">',
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapedUrl}" style="height:48px;v-text-anchor:middle;width:${vmlWidthPx}px;" arcsize="10%" strokecolor="#1B2A41" fillcolor="#1B2A41"><w:anchorlock/><center style="color:#FCF9F2;font-family:Arial,sans-serif;font-size:${fontSizePx}px;font-weight:bold;">${escapedLabel}</center></v:roundrect><![endif]-->`,
    '<!--[if !mso]><!-->',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">',
    '<tr>',
    '<td class="kl-cta-cell" align="center" bgcolor="#1B2A41" style="background-color:#1B2A41;border-radius:6px;">',
    `<a class="kl-cta" href="${escapedUrl}" style="display:inline-block;min-height:48px;line-height:48px;padding:0 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:${fontSizePx}px;font-weight:700;color:#FCF9F2;background-color:#1B2A41;text-decoration:none;border-radius:6px;mso-line-height-rule:exactly;">${escapedLabel}</a>`,
    '</td>',
    '</tr>',
    '</table>',
    '<!--<![endif]-->',
    '</td>',
    '</tr>',
    '</table>',
  ].join('');
}

export interface ArchivalEmailDocumentOptions {
  /** HTML `<title>` text (HTML-escaped automatically). */
  readonly title: string;
  /** Hidden inbox preview preheader text (HTML-escaped automatically). */
  readonly preheader: string;
  /** Pre-rendered inner HTML placed inside the 580px card body cell. */
  readonly bodyHtml: string;
  /** Pre-rendered inner HTML placed inside the card footer cell. */
  readonly footerHtml: string;
  /** Padding CSS shorthand for the card body cell (defaults to `'28px 24px 20px 24px'`). */
  readonly cardBodyPadding?: string | undefined;
  /** Padding CSS shorthand for the footer cell (defaults to `'20px 24px 26px 24px'`). */
  readonly footerPadding?: string | undefined;
  /** Footer cell font size in px (defaults to `14`). */
  readonly footerFontSizePx?: number | undefined;
  /** Footer cell line-height (defaults to `'1.65'`). */
  readonly footerLineHeight?: string | undefined;
  /** Optional `data-*` attributes applied to the hidden preheader `<div>`. */
  readonly preheaderDataAttributes?: Readonly<Record<string, string>> | undefined;
  /** Optional `data-*` attributes applied to the footer `<td>`. */
  readonly footerDataAttributes?: Readonly<Record<string, string>> | undefined;
}

/**
 * Renders the 580px archival email HTML document shell with Light/Dark support,
 * Outlook 96 DPI XML scaling guard, and `-webkit-text-size-adjust:100%`.
 */
export function renderArchivalEmailDocument(options: ArchivalEmailDocumentOptions): string {
  const cardBodyPadding = options.cardBodyPadding ?? '28px 24px 20px 24px';
  const footerPadding = options.footerPadding ?? '20px 24px 26px 24px';
  const footerFontSizePx = options.footerFontSizePx ?? 14;
  const footerLineHeight = options.footerLineHeight ?? '1.65';
  const preheaderAttrs = renderDataAttributes(options.preheaderDataAttributes);
  const footerAttrs = renderDataAttributes(options.footerDataAttributes);

  return [
    '<!DOCTYPE html>',
    '<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta http-equiv="X-UA-Compatible" content="IE=edge">',
    '<meta name="x-apple-disable-message-reformatting">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    `<title>${escapeHtml(options.title)}</title>`,
    '<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->',
    `<style>${ARCHIVAL_EMAIL_STYLES}</style>`,
    '</head>',
    '<body class="kl-canvas" style="margin:0;padding:0;background-color:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;-webkit-text-size-adjust:100%;">',
    `<div${preheaderAttrs} style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:14px;line-height:1.4;color:#F5EFE2;">${escapeHtml(options.preheader)}</div>`,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="kl-canvas" style="width:100%;border-collapse:collapse;background-color:#F5EFE2;">',
    '<tr>',
    '<td align="center" style="padding:24px 12px;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="580" class="kl-card" style="width:100%;max-width:580px;border-collapse:collapse;background-color:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px;">',
    '<tr>',
    `<td style="padding:${cardBodyPadding};">`,
    options.bodyHtml,
    '</td>',
    '</tr>',
    '<tr>',
    `<td class="kl-divider"${footerAttrs} style="padding:${footerPadding};border-top:1px solid #EAE1CE;font-size:${footerFontSizePx}px;line-height:${footerLineHeight};mso-line-height-rule:exactly;color:#4E4A42;">`,
    options.footerHtml,
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}

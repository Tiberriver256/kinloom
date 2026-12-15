import { KINLOOM_OG_DIMENSIONS } from '../packages/core/dist/index.js';

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function renderGridOverlaySvg(card) {
  const { width, height, safeX, safeY, safeWidth, safeHeight } = KINLOOM_OG_DIMENSIONS;
  const rp = card.lint.metrics.rightPanel;
  const textBoxRects = card.lint.metrics.textBoxes
    .map((box) => {
      const stroke = box.collidesWithFrame ? '#DC2626' : '#0284C7';
      const fill = box.collidesWithFrame ? 'rgba(220, 38, 38, 0.16)' : 'rgba(2, 132, 199, 0.08)';
      return `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-dasharray="${box.collidesWithFrame ? '6 4' : 'none'}"/>`;
    })
    .join('\n      ');

  return `<svg class="grid-overlay" viewBox="0 0 ${width} ${height}" aria-hidden="true">
      <rect x="${safeX}" y="${safeY}" width="${safeWidth}" height="${safeHeight}" fill="none" stroke="#16A34A" stroke-width="2" stroke-dasharray="10 6"/>
      <line x1="80" y1="0" x2="80" y2="${height}" stroke="#2563EB" stroke-width="2" stroke-dasharray="6 6"/>
      <line x1="740" y1="0" x2="740" y2="${height}" stroke="#D97706" stroke-width="2" stroke-dasharray="6 6"/>
      <rect x="${rp.x}" y="${rp.y}" width="${rp.width}" height="${rp.height}" fill="none" stroke="#DC2626" stroke-width="2.5" stroke-dasharray="8 4"/>
      <line x1="${rp.x}" y1="0" x2="${rp.x}" y2="${height}" stroke="#DC2626" stroke-width="2" stroke-dasharray="4 4"/>
      ${textBoxRects}
      <text x="86" y="34" fill="#2563EB" font-family="ui-monospace, monospace" font-size="18" font-weight="700">x=80</text>
      <text x="680" y="34" fill="#D97706" font-family="ui-monospace, monospace" font-size="18" font-weight="700">x=740</text>
      <text x="${rp.x + 6}" y="34" fill="#DC2626" font-family="ui-monospace, monospace" font-size="18" font-weight="700">frame x=${rp.x}</text>
    </svg>`;
}

function renderCardHtml(card) {
  const domain = escapeHtml(card.domain);
  const ogTitle = escapeHtml(card.meta.title);
  const ogDesc = escapeHtml(card.meta.description);
  const imgSrc = escapeHtml(card.pngRelativePath);
  const statusClass = card.lint.ok ? 'badge-pass' : 'badge-fail';
  const statusLabel = card.lint.ok
    ? card.lint.warnings.length > 0
      ? `PASS (${card.lint.warnings.length} warn)`
      : 'PASS'
    : `FAIL (${card.lint.errors.length} err)`;

  const findingsHtml =
    card.lint.errors.length === 0 && card.lint.warnings.length === 0
      ? '<p class="finding-ok">No layout or metadata defects detected.</p>'
      : `<ul class="findings-list">
          ${card.lint.errors.map((e) => `<li class="finding-err"><strong>${escapeHtml(e.code)}</strong> ${escapeHtml(e.message)}</li>`).join('\n          ')}
          ${card.lint.warnings.map((w) => `<li class="finding-warn"><strong>${escapeHtml(w.code)}</strong> ${escapeHtml(w.message)}</li>`).join('\n          ')}
        </ul>`;

  const metaTagsText = [
    `<meta property="og:site_name" content="${card.siteTitle}" />`,
    `<meta property="og:title" content="${card.meta.title}" />`,
    `<meta property="og:description" content="${card.meta.description}" />`,
    `<meta property="og:type" content="${card.meta.ogType}" />`,
    `<meta property="og:image" content="${card.meta.absoluteImageUrl}" />`,
    `<meta property="og:image:width" content="${KINLOOM_OG_DIMENSIONS.width}" />`,
    `<meta property="og:image:height" content="${KINLOOM_OG_DIMENSIONS.height}" />`,
    `<meta property="og:image:alt" content="${card.meta.imageAlt}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${card.meta.title}" />`,
    `<meta name="twitter:description" content="${card.meta.description}" />`,
  ].join('\n');

  return `<article class="og-card" data-category="${escapeHtml(card.category)}" data-has-defects="${card.lint.ok ? 'false' : 'true'}">
    <header class="card-header">
      <div class="card-title-group">
        <h2>${escapeHtml(card.label)}</h2>
        <p class="card-meta-line">
          <code>${escapeHtml(card.id)}</code>
          <span>${escapeHtml(card.routePath)}</span>
          <span>${card.lint.metrics.width}x${card.lint.metrics.height}</span>
          <span>${formatKb(card.lint.metrics.pngBytes)}</span>
          <span>max left text x=${card.lint.metrics.maxLeftTextRightX}px</span>
        </p>
      </div>
      <div class="badge-row">
        <span class="badge badge-cat">${escapeHtml(card.category)}</span>
        <span class="badge ${statusClass}">${escapeHtml(statusLabel)}</span>
      </div>
    </header>

    <div class="raw-stage">
      <div class="raw-frame">
        <img src="${imgSrc}" width="${KINLOOM_OG_DIMENSIONS.width}" height="${KINLOOM_OG_DIMENSIONS.height}" alt="${escapeHtml(card.meta.imageAlt)}" loading="lazy" />
        ${renderGridOverlaySvg(card)}
      </div>
    </div>

    ${findingsHtml}

    <section class="unfurl-grid" aria-label="Simulated messaging and social unfurl cards">
      <div class="unfurl-slot">
        <h3>iMessage / SMS</h3>
        <div class="imessage-card">
          <div class="imessage-img-wrap">
            <img src="${imgSrc}" alt="" loading="lazy" />
          </div>
          <div class="imessage-footer">
            <p class="imessage-title">${ogTitle}</p>
            <p class="imessage-domain">${domain}</p>
          </div>
        </div>
      </div>

      <div class="unfurl-slot">
        <h3>Slack</h3>
        <div class="slack-card">
          <p class="slack-site">${escapeHtml(card.siteTitle)}</p>
          <p class="slack-title">${ogTitle}</p>
          <p class="slack-desc">${ogDesc}</p>
          <div class="slack-img-wrap">
            <img src="${imgSrc}" alt="" loading="lazy" />
          </div>
        </div>
      </div>

      <div class="unfurl-slot">
        <h3>X / Twitter (summary_large_image)</h3>
        <div class="twitter-card">
          <div class="twitter-img-wrap">
            <img src="${imgSrc}" alt="" loading="lazy" />
            <span class="twitter-pill">${ogTitle}</span>
          </div>
          <p class="twitter-domain">From ${domain}</p>
        </div>
      </div>
    </section>

    <details class="meta-details">
      <summary>Open Graph &amp; Twitter meta tags</summary>
      <pre><code>${escapeHtml(metaTagsText)}</code></pre>
    </details>
  </article>`;
}

export function renderWorkbenchHtml(params) {
  const { cards, lintReport, generatedAt, liveReload = false, contactSheets = [] } = params;
  const categories = [...new Set(cards.map((c) => c.category))];

  const sheetLinksHtml =
    contactSheets.length > 0
      ? `<nav class="sheet-bar" aria-label="Contact sheets">
          <span class="sheet-label">Contact sheets (&lt; 60 KB JPEG):</span>
          ${contactSheets.map((s) => `<a href="${escapeHtml(s.relativePath)}" target="_blank" rel="noopener">${escapeHtml(s.name)} (${formatKb(s.bytes)})</a>`).join('\n          ')}
        </nav>`
      : '';

  const liveReloadScript = liveReload
    ? `
    try {
      const es = new EventSource('/__events');
      es.addEventListener('reload', () => window.location.reload());
    } catch {
      // Ignore SSE errors when opened statically from disk.
    }`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kinloom OG Card Visual Workbench</title>
  <style>
    :root {
      --bg: #f5f2eb;
      --surface: #ffffff;
      --surface-alt: #faf8f3;
      --ink: #1e242b;
      --muted: #57534a;
      --border: #dad2c2;
      --accent: #7a4612;
      --pass-bg: #dcfce7;
      --pass-fg: #166534;
      --fail-bg: #fee2e2;
      --fail-fg: #991b1b;
      --warn-bg: #fef3c7;
      --warn-fg: #92400e;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding-block: 1.5rem 4rem;
      padding-inline: clamp(1rem, 2.5vw, 2rem);
      background: var(--bg);
      color: var(--ink);
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      line-height: 1.45;
    }

    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: safe center;
      justify-content: space-between;
      gap: 1rem;
      padding: 1rem 1.25rem;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      margin-block-end: 1.25rem;
    }

    .topbar h1 {
      margin: 0;
      font-size: 1.35rem;
    }

    .summary-stats {
      margin: 0.25rem 0 0;
      font-size: 0.9rem;
      color: var(--muted);
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: safe center;
      gap: 0.75rem 1.25rem;
    }

    .toggle-label {
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      font-size: 0.9rem;
      font-weight: 500;
      cursor: pointer;
    }

    input[type="checkbox"][switch] {
      accent-color: var(--accent);
      margin: 0;
      cursor: pointer;
    }

    input[type="checkbox"][switch]:focus-visible,
    .filter-btn:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }

    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-block-end: 1rem;
    }

    .filter-btn {
      padding: 0.4rem 0.8rem;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--surface);
      color: var(--ink);
      font-size: 0.85rem;
      font-weight: 600;
      cursor: pointer;
    }

    .filter-btn[aria-pressed="true"] {
      background: var(--ink);
      color: #ffffff;
      border-color: var(--ink);
    }

    .sheet-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.9rem;
      padding: 0.65rem 1rem;
      margin-block-end: 1.25rem;
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 8px;
      font-size: 0.85rem;
    }

    .sheet-bar a {
      color: var(--accent);
      font-weight: 600;
    }

    .deck {
      display: grid;
      grid-template-columns: 1fr;
      gap: 1.5rem;
    }

    .og-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1.25rem;
      display: grid;
      gap: 1rem;
    }

    .og-card[hidden] {
      display: none;
    }

    .card-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 0.75rem;
    }

    .card-header h2 {
      margin: 0;
      font-size: 1.1rem;
    }

    .card-meta-line {
      margin: 0.25rem 0 0;
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem 0.85rem;
      font-size: 0.82rem;
      color: var(--muted);
    }

    .badge-row {
      display: flex;
      gap: 0.45rem;
      flex-wrap: wrap;
    }

    .badge {
      padding: 0.2rem 0.55rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      text-transform: uppercase;
    }

    .badge-cat {
      background: #efeae0;
      color: #463f33;
    }

    .badge-pass {
      background: var(--pass-bg);
      color: var(--pass-fg);
    }

    .badge-fail {
      background: var(--fail-bg);
      color: var(--fail-fg);
    }

    .raw-frame {
      position: relative;
      inline-size: 100%;
      max-inline-size: 860px;
      aspect-ratio: 1200 / 630;
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow: clip;
      background: #ece7dc;
    }

    .raw-frame img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: contain;
    }

    .grid-overlay {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      pointer-events: none;
      display: none;
    }

    body.show-grid .grid-overlay {
      display: block;
    }

    .finding-ok {
      margin: 0;
      font-size: 0.85rem;
      color: var(--pass-fg);
    }

    .findings-list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 0.4rem;
    }

    .findings-list li {
      padding: 0.45rem 0.7rem;
      border-radius: 6px;
      font-size: 0.84rem;
    }

    .finding-err {
      background: var(--fail-bg);
      color: var(--fail-fg);
    }

    .finding-warn {
      background: var(--warn-bg);
      color: var(--warn-fg);
    }

    .unfurl-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 1rem;
      padding-block-start: 0.75rem;
      border-top: 1px solid var(--border);
    }

    body.hide-unfurls .unfurl-grid {
      display: none;
    }

    .unfurl-slot h3 {
      margin: 0 0 0.5rem;
      font-size: 0.8rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
    }

    /* iMessage / SMS narrow bubble */
    .imessage-card {
      inline-size: min(100%, 280px);
      border-radius: 16px;
      overflow: clip;
      border: 1px solid #d1d5db;
      background: #e9e9eb;
    }

    .imessage-img-wrap {
      aspect-ratio: 1200 / 630;
      background: #d8d4ca;
    }

    .imessage-img-wrap img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }

    .imessage-footer {
      padding: 0.6rem 0.75rem;
      background: #f2f2f7;
    }

    .imessage-title {
      margin: 0;
      font-size: 0.82rem;
      font-weight: 700;
      color: #111827;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      line-clamp: 2;
      overflow: clip;
    }

    .imessage-domain {
      margin: 0.2rem 0 0;
      font-size: 0.73rem;
      color: #6b7280;
    }

    /* Slack unfurl */
    .slack-card {
      inline-size: min(100%, 360px);
      padding-inline-start: 0.75rem;
      border-inline-start: 4px solid #cbd5e1;
      display: grid;
      gap: 0.25rem;
    }

    .slack-site {
      margin: 0;
      font-size: 0.76rem;
      font-weight: 700;
      color: #374151;
    }

    .slack-title {
      margin: 0;
      font-size: 0.86rem;
      font-weight: 700;
      color: #1264a3;
    }

    .slack-desc {
      margin: 0;
      font-size: 0.8rem;
      color: #4b5563;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      line-clamp: 2;
      overflow: clip;
    }

    .slack-img-wrap {
      margin-block-start: 0.35rem;
      aspect-ratio: 1200 / 630;
      border-radius: 8px;
      border: 1px solid #e5e7eb;
      overflow: clip;
    }

    .slack-img-wrap img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }

    /* X / Twitter summary_large_image */
    .twitter-card {
      inline-size: min(100%, 360px);
      display: grid;
      gap: 0.3rem;
    }

    .twitter-img-wrap {
      position: relative;
      aspect-ratio: 1200 / 630;
      border-radius: 14px;
      border: 1px solid #cfd9de;
      overflow: clip;
    }

    .twitter-img-wrap img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }

    .twitter-pill {
      position: absolute;
      inset-inline-start: 10px;
      inset-block-end: 10px;
      max-inline-size: calc(100% - 20px);
      padding: 0.15rem 0.45rem;
      border-radius: 4px;
      background: rgba(15, 20, 25, 0.78);
      color: #ffffff;
      font-size: 0.72rem;
      white-space: nowrap;
      overflow: clip;
      text-overflow: ellipsis;
    }

    .twitter-domain {
      margin: 0;
      font-size: 0.76rem;
      color: #536471;
    }

    .meta-details summary {
      cursor: pointer;
      font-size: 0.84rem;
      font-weight: 600;
      color: var(--accent);
    }

    .meta-details pre {
      margin: 0.5rem 0 0;
      padding: 0.75rem;
      border-radius: 8px;
      background: #171614;
      color: #f5efe2;
      font-size: 0.76rem;
      overflow-x: auto;
    }
  </style>
</head>
<body class="show-grid">
  <header class="topbar">
    <div>
      <h1>Kinloom OG Card Visual Workbench</h1>
      <p class="summary-stats">
        ${lintReport.totalCards} cards rendered · ${lintReport.failedCards} with lint errors (${lintReport.errorCount} errors, ${lintReport.warningCount} warnings) · generated ${escapeHtml(generatedAt)}
      </p>
    </div>
    <div class="controls">
      <label class="toggle-label">
        <input id="toggle-grid" type="checkbox" switch checked />
        Safe-zone &amp; column grid
      </label>
      <label class="toggle-label">
        <input id="toggle-unfurls" type="checkbox" switch checked />
        Unfurl frames
      </label>
    </div>
  </header>

  <div class="filter-bar" role="toolbar" aria-label="Filter cards by category">
    <button class="filter-btn" type="button" data-filter="all" aria-pressed="true">All (${cards.length})</button>
    <button class="filter-btn" type="button" data-filter="defects" aria-pressed="false">Defects Only (${lintReport.failedCards})</button>
    ${categories.map((cat) => `<button class="filter-btn" type="button" data-filter="${escapeHtml(cat)}" aria-pressed="false">${escapeHtml(cat)}</button>`).join('\n    ')}
  </div>

  ${sheetLinksHtml}

  <main class="deck">
    ${cards.map(renderCardHtml).join('\n    ')}
  </main>

  <script>
    const gridToggle = document.getElementById('toggle-grid');
    const unfurlsToggle = document.getElementById('toggle-unfurls');
    gridToggle?.addEventListener('change', () => {
      document.body.classList.toggle('show-grid', gridToggle.checked);
    });
    unfurlsToggle?.addEventListener('change', () => {
      document.body.classList.toggle('hide-unfurls', !unfurlsToggle.checked);
    });

    const buttons = [...document.querySelectorAll('.filter-btn')];
    const cards = [...document.querySelectorAll('.og-card')];
    for (const btn of buttons) {
      btn.addEventListener('click', () => {
        const filter = btn.dataset.filter;
        for (const other of buttons) {
          other.setAttribute('aria-pressed', String(other === btn));
        }
        for (const card of cards) {
          if (filter === 'all') {
            card.hidden = false;
          } else if (filter === 'defects') {
            card.hidden = card.dataset.hasDefects !== 'true';
          } else {
            card.hidden = card.dataset.category !== filter;
          }
        }
      });
    }
${liveReloadScript}
  </script>
</body>
</html>
`;
}

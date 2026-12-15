function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderBookWorkbenchHtml({ editions, epubReport, generatedAt, liveReload, contactSheets }) {
  const totalErrors =
    editions.reduce((s, e) => s + e.scorecard.errorCount, 0) + (epubReport?.errorCount ?? 0);
  const totalWarnings =
    editions.reduce((s, e) => s + e.scorecard.warningCount, 0) + (epubReport?.warningCount ?? 0);
  const totalPages = editions.reduce((s, e) => s + e.scorecard.totalPages, 0);
  const statusClass = totalErrors === 0 ? 'pass' : 'fail';
  const statusLabel = totalErrors === 0 ? 'PASS (0 errors)' : `FAIL (${totalErrors} errors)`;

  const sheetCards = contactSheets
    .map(
      (s) => `<figure class="sheet-card">
      <figcaption><strong>${escapeHtml(s.name)}</strong> · ${(s.bytes / 1024).toFixed(1)} KB</figcaption>
      <a href="${escapeHtml(s.relativePath)}" target="_blank" rel="noreferrer">
        <img src="${escapeHtml(s.relativePath)}" alt="${escapeHtml(s.name)}" loading="lazy"/>
      </a>
    </figure>`
    )
    .join('\n');

  const editionSections = editions
    .map((ed) => {
      const sc = ed.scorecard;
      const violationsByPage = new Map();
      for (const v of sc.violations) {
        const list = violationsByPage.get(v.physicalPage) ?? [];
        list.push(v);
        violationsByPage.set(v.physicalPage, list);
      }

      const violationList =
        sc.violations.length === 0
          ? '<p class="ok-note">Zero layout linter violations detected.</p>'
          : `<ul class="viol-list">${sc.violations
              .map(
                (v) =>
                  `<li class="viol-${escapeHtml(v.severity)}"><code>${escapeHtml(v.code)}</code> p.${v.physicalPage}: ${escapeHtml(v.message)}</li>`
              )
              .join('')}</ul>`;

      const pageTiles = ed.renderedPages
        .map((pg) => {
          const pViols = violationsByPage.get(pg.physicalPage) ?? [];
          const badge =
            pViols.length > 0
              ? `<span class="badge fail">${pViols.length} error${pViols.length === 1 ? '' : 's'}</span>`
              : '<span class="badge pass">PASS</span>';
          const metricNote = pg.metric
            ? `fill ${(pg.metric.verticalFillRatio * 100).toFixed(0)}% · ${escapeHtml(pg.metric.role)}`
            : escapeHtml(pg.label);
          return `<figure class="page-card ${pViols.length > 0 ? 'has-error' : ''}">
            <figcaption>
              <div><strong>${escapeHtml(pg.label)}</strong> ${badge}</div>
              <div class="meta">${metricNote}</div>
            </figcaption>
            <a href="${escapeHtml(pg.relativePath)}" target="_blank" rel="noreferrer">
              <img src="${escapeHtml(pg.relativePath)}" alt="${escapeHtml(pg.label)}" loading="lazy"/>
            </a>
          </figure>`;
        })
        .join('\n');

      return `<section class="edition">
        <header class="edition-head">
          <h2>${escapeHtml(ed.label)} <code>${escapeHtml(ed.trimPreset)}</code></h2>
          <div class="edition-stats">
            <span>Pages: <strong>${sc.totalPages}</strong></span>
            <span>Errors: <strong>${sc.errorCount}</strong></span>
            <span>Opener Spills: <strong>${sc.openerSpills}</strong></span>
            <span>Underfill: <strong>${sc.openerUnderfillWastes}</strong></span>
            <span>Col-1 Orphans: <strong>${sc.orphanedColumnHeadings}</strong></span>
            <span>Col Imbalance: <strong>${sc.columnImbalances}</strong></span>
            <span>Gutter Bleed: <strong>${sc.gutterBleeds ?? 0}</strong></span>
            <span>Hyphen Ladders: <strong>${sc.hyphenLadders ?? 0}</strong></span>
            <span>Loose Lines: <strong>${sc.looseJustifiedLines ?? 0}</strong></span>
            <span>Widows: <strong>${sc.columnWidowLines ?? 0}</strong></span>
            <span>Fig Order: <strong>${sc.figureOrderViolations ?? 0}</strong></span>
            <span>Table Orphans: <strong>${sc.tableOrphanRows ?? 0}</strong></span>
            <span>Title Punct: <strong>${sc.titleLeadingPunctuation}</strong></span>
            <span>Title Collide: <strong>${sc.titleLineCollisions}</strong></span>
          </div>
        </header>
        ${violationList}
        <div class="page-grid">${pageTiles}</div>
      </section>`;
    })
    .join('\n');

  const liveReloadScript = liveReload
    ? `<script>
      const es = new EventSource('/__events');
      es.addEventListener('reload', () => window.location.reload());
    </script>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Kinloom Book Preview & Layout Linter Workbench</title>
  <style>
    :root { color-scheme: light; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f6f2e8; color: #1b2430; }
    .topbar { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; padding: 16px 24px; background: #1b2a4a; color: #f8f4ea; }
    .topbar h1 { margin: 0; font-size: 18px; letter-spacing: 0.03em; }
    .pill { padding: 4px 10px; border-radius: 999px; font-weight: 700; font-size: 12px; }
    .pill.pass { background: #14532d; color: #dcfce7; }
    .pill.fail { background: #7f1d1d; color: #fee2e2; }
    main { max-width: 1440px; margin: 0 auto; padding: 20px 24px 48px; }
    .sheets { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 16px; margin-bottom: 28px; }
    .sheet-card, .page-card { margin: 0; background: #fffdf8; border: 1px solid #d7cbb8; border-radius: 6px; padding: 10px; }
    .page-card.has-error { border-color: #b91c1c; background: #fff5f5; }
    figure img { width: 100%; height: auto; display: block; border: 1px solid #e5dccb; margin-top: 8px; }
    figcaption { font-size: 13px; }
    .meta { color: #5c5549; font-size: 11px; margin-top: 2px; }
    .edition { margin-top: 28px; }
    .edition-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; border-bottom: 1px solid #cbbda6; padding-bottom: 8px; }
    .edition-head h2 { margin: 0; font-size: 17px; }
    .edition-stats { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: #47423a; }
    .viol-list { background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; padding: 10px 14px 10px 28px; font-size: 13px; color: #7f1d1d; }
    .ok-note { color: #166534; font-size: 13px; font-weight: 600; }
    .page-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; margin-top: 12px; }
    .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; margin-left: 6px; }
    .badge.pass { background: #dcfce7; color: #166534; }
    .badge.fail { background: #fee2e2; color: #991b1b; }
  </style>
</head>
<body>
  <header class="topbar">
    <div>
      <h1>Kinloom Archival Book Preview & Layout Linter Workbench</h1>
      <div style="font-size:12px;opacity:0.8;">Generated ${escapeHtml(generatedAt)} · ${editions.length} edition(s) · ${totalPages} pages · ${totalWarnings} warnings</div>
    </div>
    <span class="pill ${statusClass}">${escapeHtml(statusLabel)}</span>
  </header>
  <main>
    <section>
      <h2 style="margin-top:0;font-size:16px;">Baseline JPEG Contact Sheets (&lt; 60 KB each)</h2>
      <div class="sheets">${sheetCards}</div>
    </section>
    ${editionSections}
    ${
      epubReport
        ? `<section class="edition">
      <header class="edition-head">
        <h2>EPUB 3.0 Fragmentation Check</h2>
        <div class="edition-stats">
          <span>Spine: <strong>${epubReport.spineCount}</strong></span>
          <span>Checked Chapters: <strong>${epubReport.checkedChapters.length}</strong></span>
          <span>Errors: <strong>${epubReport.errorCount}</strong></span>
          <span>Warnings: <strong>${epubReport.warningCount}</strong></span>
        </div>
      </header>
      ${
        epubReport.violations.length === 0
          ? '<p class="ok-note">Zero EPUB 3.0 structural or multi-viewport fragmentation violations detected.</p>'
          : `<ul class="viol-list">${epubReport.violations
              .map(
                (v) =>
                  `<li class="viol-${escapeHtml(v.severity)}"><code>${escapeHtml(v.code)}</code> ${escapeHtml(v.file)}${v.viewport ? ` @ ${escapeHtml(v.viewport)}` : ''}: ${escapeHtml(v.message)}</li>`
              )
              .join('')}</ul>`
      }
    </section>`
        : ''
    }
  </main>
  ${liveReloadScript}
</body>
</html>`;
}

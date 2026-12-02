import {
  type ContextAuditBundle,
  type ContextRelativeListItem,
  type ContextYamlLocation,
  type PersonContextPayload,
  REDACTED_RELATIVE_LABEL,
} from './types.js';
import { asNonEmptyString, formatLifespan } from './yamlScanner.js';

const LARGE_SCAN_TIP_BYTE_THRESHOLD = 500_000;
const LARGE_SCAN_TIP_EXISTING_COUNT_THRESHOLD = 4;

export const LARGE_SCAN_PREP_SCAN_TIP =
  'Tip: For dense high-resolution scans, use ./node_modules/.bin/kinloom prep-scan to inspect dimensions or build zoomed row strips.';

function shouldShowPrepScanTip(mediaResolution: ContextAuditBundle['mediaResolution']): boolean {
  if (mediaResolution.existingCount === 0) {
    return false;
  }
  if (mediaResolution.existingCount >= LARGE_SCAN_TIP_EXISTING_COUNT_THRESHOLD) {
    return true;
  }
  return mediaResolution.items.some(
    (item) => item.exists && (item.byteSize ?? 0) > LARGE_SCAN_TIP_BYTE_THRESHOLD
  );
}

function formatLocation(loc: ContextYamlLocation | null | undefined): string {
  if (!loc) {
    return '(location unavailable)';
  }
  return loc.line === loc.endLine ? `${loc.file}:${loc.line}` : `${loc.file}:${loc.line}-${loc.endLine}`;
}

function statusBadge(ok: boolean): string {
  return ok ? 'PASS' : 'FAIL';
}

function appendRelativeGroup(
  lines: string[],
  label: string,
  items: readonly ContextRelativeListItem[]
): void {
  lines.push(`### ${label} (${items.length})`);
  if (items.length === 0) {
    lines.push('- None');
    return;
  }
  for (const rel of items) {
    if (rel === REDACTED_RELATIVE_LABEL) {
      lines.push(`- ${REDACTED_RELATIVE_LABEL}`);
    } else {
      lines.push(
        `- \`${rel.id}\` ${rel.full_name} (${rel.lifespan})${rel.gedcom_xref ? ` [xref: \`${rel.gedcom_xref}\`]` : ''}`
      );
    }
  }
}

export function formatPersonContextAuditMarkdown(
  ctx: PersonContextPayload,
  audit: ContextAuditBundle
): string {
  const lines: string[] = [];
  const p = ctx.person;
  const personId = asNonEmptyString(p['id']);

  lines.push(`# Profile Audit Bundle: ${asNonEmptyString(p['full_name'])} (\`${personId}\`)`);
  lines.push('');
  lines.push(`- Overall Audit Status: **${statusBadge(audit.ok)}**`);
  lines.push(`- Repo: \`${ctx.repoDir}\``);
  lines.push(`- YAML Location: \`${formatLocation(audit.locations.person)}\``);
  lines.push(
    `- Slug: \`${asNonEmptyString(p['slug'])}\` | GEDCOM xref: \`${asNonEmptyString(p['gedcom_xref']) || 'none'}\` | Lifespan: \`${formatLifespan(p)}\` (${audit.chronology.lifespan.label})`
  );
  lines.push('');

  lines.push('## Audit Scorecard');
  lines.push('| Check | Status | Summary |');
  lines.push('| --- | --- | --- |');
  lines.push(
    `| Name & Suffix Hygiene | ${statusBadge(audit.nameHygiene.ok)} | ${audit.nameHygiene.issues.length} issue(s) |`
  );
  const dupMediaCount = audit.mediaResolution.duplicateMediaWarnings?.length ?? 0;
  const dupMediaSuffix = dupMediaCount > 0 ? `, ${dupMediaCount} duplicate SHA-256 warning(s)` : '';
  lines.push(
    `| Local Media Resolution | ${statusBadge(audit.mediaResolution.ok)} | ${audit.mediaResolution.existingCount}/${audit.mediaResolution.total} resolved (${audit.mediaResolution.missingCount} missing${dupMediaSuffix}) |`
  );
  lines.push(
    `| Chronology & Math | ${statusBadge(audit.chronology.ok)} | ${audit.chronology.anomalies.length} anomaly(ies), ${audit.chronology.eventAges.length} dated event(s) |`
  );
  lines.push(
    `| Living-Person Privacy Scan | ${statusBadge(audit.privacyScan.ok)} | ${audit.privacyScan.hitCount} hit(s) across ${audit.privacyScan.livingPeopleChecked} living person(s) checked |`
  );
  lines.push(
    `| Scoped Style Audit | ${statusBadge(audit.styleAudit.ok)} | ${audit.styleAudit.counts.error} error(s), ${audit.styleAudit.counts.warning} warning(s) |`
  );
  lines.push('');

  lines.push('## 1. Name & Suffix Hygiene');
  if (audit.nameHygiene.issues.length === 0) {
    lines.push('- No issues.');
  } else {
    for (const issue of audit.nameHygiene.issues) {
      lines.push(`- [${issue.code}] \`${issue.field}\`=\`${issue.value}\`: ${issue.message}`);
    }
  }
  lines.push('');

  lines.push(
    `## 2. Local Media Paths (${audit.mediaResolution.existingCount}/${audit.mediaResolution.total} resolved)`
  );
  if (audit.mediaResolution.items.length === 0) {
    lines.push('- None');
  } else {
    for (const item of audit.mediaResolution.items) {
      const status = item.exists
        ? `OK (${item.byteSize ?? 0} bytes)`
        : `MISSING (${item.reason ?? 'not found'})`;
      const resolved = item.resolvedPath ? ` -> \`${item.resolvedPath}\`` : '';
      lines.push(`- [${item.kind}] \`${item.id}\` \`${item.url}\`: ${status}${resolved}`);
    }
    for (const warning of audit.mediaResolution.duplicateMediaWarnings ?? []) {
      lines.push(`- [WARN] (${warning.code}/${warning.kind}) ${warning.message}`);
    }
    if (shouldShowPrepScanTip(audit.mediaResolution)) {
      lines.push(`- ${LARGE_SCAN_PREP_SCAN_TIP}`);
    }
  }
  lines.push('');

  lines.push('## 3. Chronology & Lifespan Arithmetic');
  lines.push(`- Lifespan: ${audit.chronology.lifespan.label}`);
  if (audit.chronology.anomalies.length === 0) {
    lines.push('- Anomalies: None');
  } else {
    lines.push(`- Anomalies (${audit.chronology.anomalies.length}):`);
    for (const anomaly of audit.chronology.anomalies) {
      const locTag =
        anomaly.file && anomaly.line !== undefined
          ? ` \`${anomaly.file}:${anomaly.line}\``
          : anomaly.file
            ? ` \`${anomaly.file}\``
            : '';
      lines.push(`  - [${anomaly.severity.toUpperCase()}] (${anomaly.kind})${locTag}: ${anomaly.message}`);
    }
  }
  if (audit.chronology.eventAges.length > 0) {
    lines.push(`- Event Ages (${audit.chronology.eventAges.length}):`);
    for (const entry of audit.chronology.eventAges) {
      const locStr = entry.line !== null ? ` \`data/events.yaml:${entry.line}\`` : '';
      lines.push(`  - \`${entry.edtfDate}\` \`${entry.eventId}\`${locStr} — ${entry.label} — ${entry.title}`);
    }
  }
  lines.push('');

  lines.push('## 4. Living-Person Privacy Scan (Raw Pre-Scrub)');
  lines.push(
    `- Living people checked: ${audit.privacyScan.livingPeopleChecked} | Hits: ${audit.privacyScan.hitCount}`
  );
  if (audit.privacyScan.hits.length === 0) {
    lines.push('- No living-person name leaks detected in attached public text.');
  } else {
    for (const hit of audit.privacyScan.hits) {
      lines.push(
        `- \`${hit.location}\`: matched \`${hit.matchedName}\` (living person \`${hit.livingPersonId}\`) — "${hit.excerpt}"`
      );
    }
  }
  lines.push('');

  lines.push(
    `## 5. Scoped Style Audit (${audit.styleAudit.counts.error} errors, ${audit.styleAudit.counts.warning} warnings)`
  );
  if (audit.styleAudit.findings.length === 0) {
    lines.push('- No style-audit findings.');
  } else {
    for (const f of audit.styleAudit.findings) {
      const col = f.column !== undefined ? `:${f.column}` : '';
      const field = f.fieldPath ? ` (${f.fieldPath})` : '';
      lines.push(
        `- [${f.severity.toUpperCase()}] \`${f.file}:${f.line}${col}\`${field} \`${f.rule}\`: ${f.message}`
      );
    }
  }
  lines.push('');

  lines.push(`## 6. People Record (\`${formatLocation(audit.locations.person)}\`)`);
  lines.push('```json');
  lines.push(JSON.stringify(p, null, 2));
  lines.push('```');
  lines.push('');

  lines.push('## 7. Immediate Family (`data/kinship.yaml`)');
  appendRelativeGroup(lines, 'Parents', ctx.relatives.parents);
  appendRelativeGroup(lines, 'Spouses', ctx.relatives.spouses);
  appendRelativeGroup(lines, 'Children', ctx.relatives.children);
  appendRelativeGroup(lines, 'Siblings', ctx.relatives.siblings ?? []);
  lines.push('');

  lines.push(`## 8. Linked Events (${ctx.events.length})`);
  if (ctx.events.length === 0) {
    lines.push('- None');
  } else {
    for (const ev of ctx.events) {
      const evId = asNonEmptyString(ev['id']);
      const evLoc = formatLocation(audit.locations.events[evId]);
      lines.push(`### \`${evId}\` (\`${evLoc}\`): ${asNonEmptyString(ev['title'])}`);
      lines.push('```json');
      lines.push(JSON.stringify(ev, null, 2));
      lines.push('```');
    }
  }
  lines.push('');

  lines.push(`## 9. Referenced Places (${ctx.places.length})`);
  if (ctx.places.length === 0) {
    lines.push('- None');
  } else {
    for (const pl of ctx.places) {
      const plId = asNonEmptyString(pl['id']);
      const plLoc = formatLocation(audit.locations.places[plId]);
      lines.push(`### \`${plId}\` (\`${plLoc}\`): ${asNonEmptyString(pl['name'])}`);
      lines.push('```json');
      lines.push(JSON.stringify(pl, null, 2));
      lines.push('```');
    }
  }
  lines.push('');

  lines.push(`## 10. Referenced Sources (${ctx.sources.length})`);
  if (ctx.sources.length === 0) {
    lines.push('- None');
  } else {
    for (const src of ctx.sources) {
      const srcId = asNonEmptyString(src['id']);
      const srcLoc = formatLocation(audit.locations.sources[srcId]);
      lines.push(`### \`${srcId}\` (\`${srcLoc}\`): ${asNonEmptyString(src['title'])}`);
      lines.push('```json');
      lines.push(JSON.stringify(src, null, 2));
      lines.push('```');
    }
  }
  lines.push('');

  lines.push(`## 11. Linked Media (${ctx.media.length})`);
  if (ctx.media.length === 0) {
    lines.push('- None');
  } else {
    for (const med of ctx.media) {
      const medId = asNonEmptyString(med['id']);
      const medLoc = formatLocation(audit.locations.media[medId]);
      lines.push(`### \`${medId}\` (\`${medLoc}\`): ${asNonEmptyString(med['file'])}`);
      lines.push('```json');
      lines.push(JSON.stringify(med, null, 2));
      lines.push('```');
    }
  }
  lines.push('');

  lines.push(`## 12. Linked Narratives (${ctx.narratives.length})`);
  if (ctx.narratives.length === 0) {
    lines.push('- None');
  } else {
    for (const nar of ctx.narratives) {
      const narId = asNonEmptyString(nar['id']);
      const narKind = asNonEmptyString(nar['kind']) || 'narrative';
      const narTitle = asNonEmptyString(nar['title']);
      const narLoc = formatLocation(audit.locations.narratives[narId]);
      const narSources = Array.isArray(nar['source_ids']) ? nar['source_ids'].length : 0;
      const bodyMd = typeof nar['body_md'] === 'string' ? nar['body_md'] : '';
      lines.push(`### \`${narId}\` (${narKind}, \`${narLoc}\`): ${narTitle}`);
      lines.push(
        `- slug: \`${asNonEmptyString(nar['slug'])}\` | subject_person_id: \`${asNonEmptyString(nar['subject_person_id'])}\` | sources: ${narSources} | body_chars: ${bodyMd.length}`
      );
      if (typeof nar['summary'] === 'string' && nar['summary']) {
        lines.push(`- summary: ${nar['summary']}`);
      }
      if (bodyMd) {
        lines.push('');
        lines.push(bodyMd);
      }
      lines.push('');
    }
  }

  return `${lines.join('\n')}\n`;
}

import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
} from '../../runtime/args.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  ANCESTRY_OPTIONS,
  ANCESTRY_SPEC,
  DOSSIER_OPTIONS,
  DOSSIER_SPEC,
  MEMORIES_OPTIONS,
  MEMORIES_SPEC,
  PERSON_OPTIONS,
  PERSON_SPEC,
  parseFamilySearchArgs,
  SOURCES_OPTIONS,
  SOURCES_SPEC,
} from './commandArgs.js';
import {
  isFatalBatchError,
  isFatalDossierError,
  resolveAuthenticatedTransport,
  resolvePidTargets,
  withTransportSession,
} from './commandRuntime.js';
import { computeDossierPrivacyWarning, computeDossierSourceMemoryIds } from './gedcomxNormalizers.js';
import { validatePid } from './identifiers.js';
import { redactFamilySearchSecrets } from './session.js';
import {
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_MAX_BATCH_SIZE,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchOverrides,
  type FamilySearchResolveMode,
  type FsAncestryResult,
  type FsDossierResult,
  type FsDossierSection,
  type FsDossierWarning,
  type FsMemoriesBatchItem,
  type FsMemoriesBatchResult,
  type FsMemoriesResult,
  type FsPersonBatchItem,
  type FsPersonBatchResult,
  type FsPersonResult,
  type FsSourcesBatchItem,
  type FsSourcesBatchResult,
  type FsSourcesResult,
  type FsSpouseSummary,
} from './types.js';

export async function runDossierSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, DOSSIER_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch dossier <PID> | --pid <PID> [--generations 1-8] [--source-limit|--sources-limit N] [--memory-limit N] [--cdp-url URL|auto] [--mode auto|oauth|browser] [--json]',
          summary: 'Fetch person, sources, ancestry, and memories for a FamilySearch PID in one command.',
          options: DOSSIER_OPTIONS,
          notes: [
            'JSON output shape (--json):',
            '  { ok: true, pid, living, living_warning, privacy_warning, person: { ..., parents[], spouses[], children[] }, sources: { total, truncated, sources[] }, ancestry: { generations, ancestors[] }, memories: { total, truncated, memories[] }, source_memory_ids[], warnings[], transport } (sources and memories nest under sources.sources[] and memories.memories[], unlike search hits[] or catalog items[]).',
          ],
        })
      ),
    };
  }

  const [pid] = resolvePidTargets(parsed, 1);
  const generations = getNumberOption(parsed, 'generations') as number;
  const sourceLimit = getNumberOption(parsed, 'sourceLimit') as number;
  const memoryLimit = getNumberOption(parsed, 'memoryLimit') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');

  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  const warnings: FsDossierWarning[] = [];
  let firstNonFatalError: unknown;

  const fetchSection = async <T>(section: FsDossierSection, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err: unknown) {
      if (isFatalDossierError(err)) {
        throw err;
      }
      if (firstNonFatalError === undefined) {
        firstNonFatalError = err;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      warnings.push({
        section,
        error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
        message: redactFamilySearchSecrets(rawMessage),
      });
      return null;
    }
  };

  const { person, sources, ancestry, memories, effectivePid } = await withTransportSession(
    transport,
    async () => {
      const personRes: FsPersonResult | null = await fetchSection('person', () => transport.getPerson(pid));
      const resolvedPid = personRes?.pid && personRes.pid !== pid ? personRes.pid : pid;
      const sourcesRes: FsSourcesResult | null = await fetchSection('sources', () =>
        transport.getSources(resolvedPid, sourceLimit)
      );
      const ancestryRes: FsAncestryResult | null = await fetchSection('ancestry', () =>
        transport.getAncestry(resolvedPid, generations)
      );
      const memoriesRes: FsMemoriesResult | null = await fetchSection('memories', () =>
        transport.getMemories(resolvedPid, 'all', memoryLimit)
      );
      return {
        person: personRes,
        sources: sourcesRes,
        ancestry: ancestryRes,
        memories: memoriesRes,
        effectivePid: resolvedPid,
      };
    }
  );

  if (person === null && sources === null && ancestry === null && memories === null && firstNonFatalError) {
    throw firstNonFatalError;
  }

  if (sources?.truncated) {
    const suggestedLimit = Math.min(sources.total, 200);
    warnings.push({
      section: 'sources',
      error_code: 'TRUNCATED',
      message: `Sources list truncated at ${sources.sources.length} of ${sources.total} items; run 'kinloom familysearch sources ${effectivePid} --limit ${suggestedLimit}' to fetch all.`,
    });
  }
  if (memories?.truncated) {
    const suggestedLimit = Math.min(memories.total, 100);
    warnings.push({
      section: 'memories',
      error_code: 'TRUNCATED',
      message: `Memories list truncated at ${memories.memories.length} of ${memories.total} items; run 'kinloom familysearch memories ${effectivePid} --limit ${suggestedLimit}' to fetch all.`,
    });
  }

  const living = Boolean(person?.living || ancestry?.contains_living);
  const livingWarning = living ? FAMILYSEARCH_LIVING_WARNING : null;
  const privacyWarning = computeDossierPrivacyWarning({
    person,
    ancestry,
    currentYear: new Date(ctx.nowMs()).getUTCFullYear(),
  });

  const sourceMemoryIds = computeDossierSourceMemoryIds(sources, memories);
  const redirected = effectivePid !== pid;

  const result: FsDossierResult = {
    ok: true,
    pid: effectivePid,
    ...(redirected ? { requested_pid: pid, redirected_from: pid } : {}),
    living,
    living_warning: livingWarning,
    privacy_warning: privacyWarning,
    person,
    sources,
    ancestry,
    memories,
    source_memory_ids: sourceMemoryIds,
    warnings,
    transport: transport.mode,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const headerName = person
    ? `${person.name}${person.lifespan ? ` (${person.lifespan})` : ''}`
    : 'unavailable';
  const redirectNote = redirected ? ` (redirected from ${pid})` : '';
  const lines: string[] = [`Dossier for ${effectivePid}${redirectNote}: ${headerName}`];
  if (livingWarning) {
    lines.push(`WARNING: ${livingWarning}`);
  } else if (privacyWarning) {
    lines.push(`PRIVACY WARNING: ${privacyWarning}`);
  }
  if (person) {
    lines.push(
      `Person: living=${person.living ? 'yes' : 'no'}, parents=${person.parents.length}, spouses=${person.spouses.length}, children=${person.children.length}`
    );
  }
  if (sources) {
    lines.push(`Sources: ${sources.total} attached (showing ${sources.sources.length})`);
  }
  if (ancestry) {
    lines.push(`Ancestry: ${ancestry.generations} generations (${ancestry.ancestors.length} person(s))`);
  }
  if (memories) {
    lines.push(`Memories: ${memories.total} total (showing ${memories.memories.length})`);
  }
  if (sourceMemoryIds.length > 0) {
    lines.push(`Source-only memory IDs: ${sourceMemoryIds.join(', ')}`);
  }
  for (const warning of warnings) {
    lines.push(`Warning [${warning.section}]: ${warning.message}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatPersonLines(result: FsPersonResult): string[] {
  const lines: string[] = [
    `${result.name} [${result.pid}]${result.lifespan ? ` (${result.lifespan})` : ''}`,
    ...(result.redirected_from ? [`Redirected from: ${result.redirected_from}`] : []),
    `Living: ${result.living ? 'yes' : 'no'}`,
  ];
  if (result.living_warning) {
    lines.push(`WARNING: ${result.living_warning}`);
  }
  if (result.gender) lines.push(`Gender: ${result.gender}`);
  if (result.birth.date || result.birth.place) {
    lines.push(`Birth: ${[result.birth.date, result.birth.place].filter(Boolean).join(' | ')}`);
  }
  if (result.death.date || result.death.place) {
    lines.push(`Death: ${[result.death.date, result.death.place].filter(Boolean).join(' | ')}`);
  }
  const formatRelativeLine = (p: FsPersonResult['parents'][number]): string =>
    `${p.name ?? p.pid} [${p.pid}]${p.lifespan ? ` (${p.lifespan})` : ''}${p.living === true ? ' [LIVING]' : ''}`;
  const formatSpouseLine = (s: FsSpouseSummary): string => {
    const base = formatRelativeLine(s);
    const marriage = [s.marriage_date, s.marriage_place].filter(Boolean).join(' | ');
    return marriage ? `${base} [m. ${marriage}]` : base;
  };
  if (result.parents.length > 0) {
    lines.push(`Parents: ${result.parents.map(formatRelativeLine).join('; ')}`);
  }
  if (result.spouses.length > 0) {
    lines.push(`Spouses: ${result.spouses.map(formatSpouseLine).join('; ')}`);
  }
  if (result.children.length > 0) {
    lines.push(`Children: ${result.children.map(formatRelativeLine).join('; ')}`);
  }
  lines.push(`URL: ${result.url}`);
  return lines;
}

export async function runPersonSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, PERSON_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch person <PID> [PID2 ...] [--pid <PID> ...] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary: 'Read one FamilySearch Tree person profile and relatives, or a batch of up to 50 PIDs.',
          options: PERSON_OPTIONS,
          notes: [
            'JSON output shapes (--json):',
            '  Single PID (1 arg): top-level person fields: { ok: true, id, pid, name, gender, living, living_warning, lifespan, birth, death, facts, parents, spouses, children, url, transport }',
            '  Batch mode (2..50 args): each person nested under results[i].result: { ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const pids = resolvePidTargets(parsed, FAMILYSEARCH_MAX_BATCH_SIZE);
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (pids.length === 1) {
    const result = await transport.getPerson(pids[0]);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatPersonLines(result).join('\n')) };
  }

  const batchItems: FsPersonBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const pid of pids) {
      try {
        const result = await transport.getPerson(pid);
        batchItems.push({ target: pid, pid, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: pid,
          pid,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsPersonBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: pids.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Person batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatPersonLines(item.result));
    } else {
      lines.push('', `Person ${item.pid}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatSourcesLines(result: FsSourcesResult): string[] {
  const truncatedNote = result.truncated ? '; truncated, pass a higher --limit' : '';
  const lines: string[] = [
    `Sources for ${result.pid}: ${result.total} attached (showing ${result.sources.length}${truncatedNote})`,
  ];
  for (const src of result.sources) {
    lines.push(`- [${src.id}] ${src.title}`);
    if (src.citation) lines.push(`  Citation: ${src.citation}`);
    if (src.url) lines.push(`  URL: ${src.url}`);
    if (src.memory_id) lines.push(`  Memory ID: ${src.memory_id}`);
  }
  return lines;
}

export async function runSourcesSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, SOURCES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch sources <PID> [PID2 ...] [--pid <PID> ...] [--limit N] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'List attached source citations for one FamilySearch Tree PID or a batch of up to 50 PIDs.',
          options: SOURCES_OPTIONS,
          notes: [
            'JSON output shapes (--json):',
            '  Single PID (1 arg): { ok: true, pid, total, truncated, sources: [{ id, title, citation, url, ark, memory_id, notes, modified }], url, transport }',
            '  Batch mode (2..50 args): { ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const pids = resolvePidTargets(parsed, FAMILYSEARCH_MAX_BATCH_SIZE);
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const limit = getNumberOption(parsed, 'limit') as number;
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (pids.length === 1) {
    const result = await transport.getSources(pids[0], limit);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatSourcesLines(result).join('\n')) };
  }

  const batchItems: FsSourcesBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const pid of pids) {
      try {
        const result = await transport.getSources(pid, limit);
        batchItems.push({ target: pid, pid, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: pid,
          pid,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsSourcesBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: pids.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Sources batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatSourcesLines(item.result));
    } else {
      lines.push('', `Sources for ${item.pid}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runAncestrySubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, ANCESTRY_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch ancestry <PID> [--generations 1-8] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary: 'Read 1-8 generations of ancestors for a FamilySearch Tree person.',
          options: ANCESTRY_OPTIONS,
        })
      ),
    };
  }

  const pid = validatePid(parsed.positionals[0] as string);
  const generations = getNumberOption(parsed, 'generations') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });
  const result = await transport.getAncestry(pid, generations);

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines: string[] = [
    `Ancestry for ${result.pid} (${result.generations} generations, ${result.ancestors.length} person(s)):`,
  ];
  if (result.living_warning) {
    lines.push(`WARNING: ${result.living_warning}`);
  }
  for (const anc of result.ancestors) {
    const livingTag = anc.living ? ' [LIVING]' : '';
    lines.push(`- G${anc.generation} #${anc.ascendancy_number} [${anc.pid}] ${anc.name}${livingTag}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function formatMemoriesLines(result: FsMemoriesResult): string[] {
  const truncatedNote = result.truncated ? ', truncated' : '';
  const lines: string[] = [
    `Memories for ${result.pid} (filter=${result.filter_type}, total=${result.total}, showing=${result.memories.length}${truncatedNote}):`,
  ];
  for (const mem of result.memories) {
    lines.push(`- [${mem.id}] (${mem.media_type}) ${mem.title}`);
    if (mem.artifact_url) lines.push(`  Artifact: ${mem.artifact_url}`);
  }
  return lines;
}

export async function runMemoriesSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, MEMORIES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch memories <PID> [PID2 ...] [--pid <PID> ...] [--type photo|document|story|audio|all] [--limit N] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'List attached memories (photos, documents, stories, audio) for one PID or a batch of up to 50 PIDs.',
          options: MEMORIES_OPTIONS,
          notes: [
            'JSON output shapes (--json):',
            '  Single PID (1 arg): { ok: true, pid, filter_type, total, truncated, memories, url, transport }',
            '  Batch mode (2..50 args): { ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const pids = resolvePidTargets(parsed, FAMILYSEARCH_MAX_BATCH_SIZE);
  const filterType = getStringOption(parsed, 'type') as FamilySearchMemoryFilter;
  const limit = getNumberOption(parsed, 'limit') as number;
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (pids.length === 1) {
    const result = await transport.getMemories(pids[0], filterType, limit);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, formatMemoriesLines(result).join('\n')) };
  }

  const batchItems: FsMemoriesBatchItem[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const pid of pids) {
      try {
        const result = await transport.getMemories(pid, filterType, limit);
        batchItems.push({ target: pid, pid, ok: true, result });
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push({
          target: pid,
          pid,
          ok: false,
          error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
          message: redactFamilySearchSecrets(rawMessage),
        });
        failed += 1;
      }
    }
  });

  const batchResult: FsMemoriesBatchResult = {
    ok: succeeded > 0,
    batch: true,
    requested: pids.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Memories batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatMemoriesLines(item.result));
    } else {
      lines.push('', `Memories for ${item.pid}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

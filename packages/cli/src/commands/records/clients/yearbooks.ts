import { CliValidationError } from '../../../errors.js';
import { resolveSubcommandAlias } from '../runtime/args.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitStdout, type RecordCommandOutcome, type RecordHandler } from '../runtime/types.js';
import { renderRootHelp } from './yearbooks/cliSpecs.js';
import { runCheck, runDirectory, runFulltext, runSearch, runUrls } from './yearbooks/commands.js';

export {
  ancestorHuntStateUrl,
  buildIaYearbookQuery,
  buildTexasYearbookQuery,
  buildYearbookUrls,
  classifyArchiveHost,
  computeHighSchoolWindow,
  evaluateYearbookCandidate,
  extractFourDigitYear,
  findJurisdiction,
  IA_YEARBOOK_SCOPE,
  JURISDICTIONS,
  resolveJurisdiction,
  resolveYearBounds,
} from './yearbooks/domain.js';
export {
  filterDirectoryEntries,
  filterFulltextHits,
  isTexasYearbookRecord,
  type ParsedYearbookLocation,
  parseAncestorHuntIndexHtml,
  parseAncestorHuntStateHtml,
  parseIaFulltextResponse,
  parseIaSearchResponse,
  parseTexasOpenSearchResponse,
  parseYearbookLocation,
  resolveYearbookVolumeYear,
} from './yearbooks/parsers.js';
export {
  ANCESTOR_HUNT_BASE,
  ANCESTOR_HUNT_DIRECTORY_URL,
  type ArchiveHostCategory,
  BERKELEY_YEARBOOKS_DATASET_URL,
  CALIFORNIA_REVEALED_IA_URL,
  CALIFORNIA_REVEALED_URL,
  CALISPHERE_URL,
  type CheckFindingCode,
  type CheckFindingSeverity,
  type CheckVerdict,
  CLASSMATES_YEARBOOKS_URL,
  CYNDIS_LIST_YEARBOOKS_URL,
  DEFAULT_CACHE_TTL_HOURS,
  DEFAULT_IA_FULLTEXT_COLLECTION,
  DIGITALNC_YEARBOOKS_URL,
  type DirectoryEntry,
  type DirectoryStateIndexEntry,
  FAMILYSEARCH_BOOKS_URL,
  IA_ADVANCED_SEARCH,
  IA_FULLTEXT_SEARCH,
  IA_YEARBOOKS_COLLECTION_URL,
  TEXAS_PORTAL_BASE,
  TEXAS_PORTAL_OPENSEARCH,
  type YearbookAttendanceWindow,
  type YearbookCheckFinding,
  type YearbookCheckInput,
  type YearbookCheckResult,
  type YearbookFulltextHit,
  type YearbookJurisdiction,
  type YearbookRole,
  type YearbookSearchHit,
  type YearbookUrlsResult,
} from './yearbooks/types.js';

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  dir: 'directory',
  index: 'directory',
  ft: 'fulltext',
  validate: 'check',
  url: 'urls',
};

export const runYearbooksCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'directory':
        return await runDirectory(rest, ctx);
      case 'search':
        return await runSearch(rest, ctx);
      case 'fulltext':
        return await runFulltext(rest, ctx);
      case 'check':
        return runCheck(rest, ctx);
      case 'urls':
        return runUrls(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom yearbooks --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};

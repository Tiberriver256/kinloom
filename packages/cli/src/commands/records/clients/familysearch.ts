import { CliValidationError } from '../../../errors.js';
import { getCliPackageVersion, parseVersionInvocation } from '../../../version.js';
import { isBrokenPipeError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';
import {
  runBridgeSubcommand,
  runDisconnectSubcommand,
  runLoginSubcommand,
  runLogoutSubcommand,
  runStatusSubcommand,
} from './familysearch/authCommands.js';
import { renderFamilySearchRootHelp } from './familysearch/commandArgs.js';
import { runDownloadSubcommand } from './familysearch/downloadCommand.js';
import {
  runCatalogSubcommand,
  runFilmSubcommand,
  runRecordSubcommand,
  runSearchSubcommand,
} from './familysearch/recordCommands.js';
import { collectSecretsFromEnv, redactFamilySearchSecrets } from './familysearch/session.js';
import {
  runAncestrySubcommand,
  runDossierSubcommand,
  runMemoriesSubcommand,
  runPersonSubcommand,
  runSourcesSubcommand,
} from './familysearch/treeCommands.js';
import {
  FamilySearchError,
  type FamilySearchOverrides,
  normalizeNonZeroExitCode,
} from './familysearch/types.js';

export type { FamilySearchOverrides } from './familysearch/types.js';

export function createFamilySearchCommand(overrides?: FamilySearchOverrides): RecordHandler {
  return async (args, ctx): Promise<RecordCommandOutcome> => {
    const trackedSecrets = new Set<string>(collectSecretsFromEnv(ctx.env));
    const trackSecret = (secret: string | undefined): void => {
      const trimmed = secret?.trim();
      if (trimmed) {
        trackedSecrets.add(trimmed);
      }
    };
    const wantsJson = args.includes('--json');
    const stdoutErrors = new WeakSet<object>();
    const scopedCtx = {
      ...ctx,
      io: {
        stdout: (line: string): void => {
          try {
            ctx.io.stdout(line);
          } catch (err: unknown) {
            if (typeof err === 'object' && err !== null) {
              stdoutErrors.add(err);
            }
            throw err;
          }
        },
        stderr: (line: string): void => {
          ctx.io.stderr(line);
        },
      },
    };

    try {
      if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
        return { exitCode: 0, bytesOut: emitStdout(scopedCtx.io, renderFamilySearchRootHelp()) };
      }

      const versionInvocation = parseVersionInvocation(args);
      if (versionInvocation.matched) {
        if (!versionInvocation.ok) {
          throw new CliValidationError(
            `Unknown option '${versionInvocation.invalidArg}' for --version. Run 'kinloom familysearch --version [--json]' or 'kinloom familysearch --help'.`
          );
        }
        const version = getCliPackageVersion();
        const output = versionInvocation.asJson ? JSON.stringify({ version }) : version;
        return { exitCode: 0, bytesOut: emitStdout(scopedCtx.io, output) };
      }

      const [rawSubcmd = '', ...rest] = args;
      const subcmd = rawSubcmd.trim().toLowerCase();

      switch (subcmd) {
        case 'login':
          return await runLoginSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'status':
          return await runStatusSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'logout':
          return await runLogoutSubcommand(rest, scopedCtx);
        case 'disconnect':
          return await runDisconnectSubcommand(rest, scopedCtx);
        case '_bridge':
          return await runBridgeSubcommand(rest, scopedCtx, overrides);
        case 'dossier':
          return await runDossierSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'person':
          return await runPersonSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'sources':
          return await runSourcesSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'ancestry':
          return await runAncestrySubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'memories':
          return await runMemoriesSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'download':
          return await runDownloadSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'film':
          return await runFilmSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'search':
          return await runSearchSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'record':
          return await runRecordSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'catalog':
          return await runCatalogSubcommand(rest, scopedCtx, overrides, trackSecret);
        default:
          throw new CliValidationError(
            `No such command '${rawSubcmd}'. Run 'kinloom familysearch --script-help'.`
          );
      }
    } catch (err: unknown) {
      if (
        !(err instanceof RecordRuntimeError) &&
        typeof err === 'object' &&
        err !== null &&
        stdoutErrors.has(err) &&
        isBrokenPipeError(err)
      ) {
        return { exitCode: 0, bytesOut: 0 };
      }
      const secretList = [...trackedSecrets];
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = redactFamilySearchSecrets(rawMessage, secretList);

      if (err instanceof FamilySearchError) {
        const exitCode = normalizeNonZeroExitCode(err.exitCode, 1);
        const safeHint = err.hint ? redactFamilySearchSecrets(err.hint, secretList) : undefined;
        const errorPayload = {
          ok: false as const,
          error_code: err.errorCode,
          requires_interactive_human: err.requiresInteractiveHuman,
          message: safeMessage,
          ...(safeHint ? { hint: safeHint } : {}),
          ...(err.actionRequired ? { action_required: err.actionRequired } : {}),
          ...(err.status !== undefined ? { status: err.status } : {}),
        };
        if (wantsJson) {
          const bytesOut = emitJsonStdout(ctx.io, errorPayload);
          return { exitCode, bytesOut };
        }
        if (err.errorCode === 'INTERACTIVE_HUMAN_AUTH_REQUIRED') {
          ctx.io.stderr(JSON.stringify(errorPayload));
          return { exitCode, bytesOut: 0 };
        }
        ctx.io.stderr(
          safeHint
            ? `Error [${err.errorCode}]: ${safeMessage}\nHint: ${safeHint}`
            : `Error [${err.errorCode}]: ${safeMessage}`
        );
        return { exitCode, bytesOut: 0 };
      }

      if (err instanceof CliValidationError) {
        if (wantsJson) {
          const bytesOut = emitJsonStdout(ctx.io, {
            ok: false,
            error_code: 'INVALID_ARGUMENT',
            requires_interactive_human: false,
            message: safeMessage,
          });
          return { exitCode: 2, bytesOut };
        }
        ctx.io.stderr(`Error: ${safeMessage}`);
        return { exitCode: 2, bytesOut: 0 };
      }

      if (err instanceof RecordRuntimeError) {
        const exitCode = normalizeNonZeroExitCode(err.exitCode, 1);
        if (wantsJson) {
          const bytesOut = emitJsonStdout(ctx.io, {
            ok: false,
            error_code: 'TRANSPORT_ERROR',
            requires_interactive_human: false,
            message: safeMessage,
          });
          return { exitCode, bytesOut };
        }
        ctx.io.stderr(`Error: ${safeMessage}`);
        return { exitCode, bytesOut: 0 };
      }

      if (wantsJson) {
        const bytesOut = emitJsonStdout(ctx.io, {
          ok: false,
          error_code: 'TRANSPORT_ERROR',
          requires_interactive_human: false,
          message: safeMessage,
        });
        return { exitCode: 1, bytesOut };
      }
      ctx.io.stderr(`Error: ${safeMessage}`);
      return { exitCode: 1, bytesOut: 0 };
    }
  };
}

export const runFamilySearchCommand: RecordHandler = createFamilySearchCommand();
